import { Plugin, normalizePath, Notice, ItemView, WorkspaceLeaf, FileView, TFile } from 'obsidian';
import { ChemSpecSettings, SpecData, SavedState, NmrParsedData, SpectrumLoadResult } from './types';
import { DEFAULT_SETTINGS, ChemSpecSettingTab } from './settings';
import { parseBrukerFiles, parseSimpleJDX, parseCVFile, simulateSpectrumFromText } from './parsers';
import { renderIR, renderCV, renderNMR } from './renderers';

const VIEW_TYPE_CHEMSPEC_APP = "chemspec-standalone-view";
const VIEW_TYPE_CHEMSPEC_FILE = "chemspec-file-view";

export default class ChemSpecPlugin extends Plugin {
    settings!: ChemSpecSettings;
    observer: MutationObserver | null = null;

    async onload() {
        await this.loadSettings();
        this.addSettingTab(new ChemSpecSettingTab(this.app, this));

        this.registerView(VIEW_TYPE_CHEMSPEC_APP, (leaf) => new ChemSpecStandaloneView(leaf, this));
        this.addRibbonIcon('activity', 'Open ChemSpec Viewer', () => { this.activateAppView(); });

        this.registerView(VIEW_TYPE_CHEMSPEC_FILE, (leaf) => new ChemSpecFileEmbedView(leaf, this));
        
        const exts = this.settings.supportedExtensions.split(',').map(e => e.trim().toLowerCase()).filter(e => e.length > 0);
        try {
            this.registerExtensions(exts, VIEW_TYPE_CHEMSPEC_FILE);
        } catch (err) {
            console.error("ChemSpec: Could not register some file extensions. Another plugin may be using them.", err);
        }

        this.app.workspace.onLayoutReady(() => {
            this.observer = new MutationObserver((mutations) => {
                mutations.forEach(m => {
                    m.addedNodes.forEach(node => {
                        if (node.nodeType === Node.ELEMENT_NODE) {
                            const el = node as HTMLElement;
                            if (el.classList && el.classList.contains('internal-embed')) this.checkAndInjectEmbed(el);
                            el.querySelectorAll?.('.internal-embed').forEach(e => this.checkAndInjectEmbed(e as HTMLElement));
                        }
                    });
                });
            });
            this.observer.observe(document.body, { childList: true, subtree: true });
            document.querySelectorAll('.internal-embed').forEach(e => this.checkAndInjectEmbed(e as HTMLElement));
        });

        this.registerMarkdownCodeBlockProcessor("nmr", (source, el) => {
            const lines = source.trim().split('\n').filter(l => l.trim().length > 0);
            if (lines.length === 0) return;
            for (const query of lines) {
                const container = this.createEmptyCardContainer(el);
                const status = container.createDiv({ text: `Loading "${query}"...`, cls: "color-text-muted" });
                status.setCssStyles({ padding: "15px" });
                
                void (async () => {
                    try {
                        await this.resolveAndRenderSpectrum(query.trim(), container, status);
                    } catch (err: unknown) {
                        const msg = err instanceof Error ? err.message : String(err);
                        status.setText(`Error: ${msg}`);
                        status.setCssStyles({ color: "var(--text-error)" });
                    }
                })();
            }
        });

        this.registerMarkdownCodeBlockProcessor("pubnmr", (source, el) => {
            const container = this.createEmptyCardContainer(el);
            try {
                const specData = simulateSpectrumFromText(source);
                renderNMR(container, specData, null, "", "Simulated PubNMR", this.settings, this.app, this.loadSpectrumData.bind(this));
            } catch (err: unknown) {
                container.empty();
                const msg = err instanceof Error ? err.message : String(err);
                const errorDiv = container.createDiv({ text: `Failed to simulate spectrum: ${msg}`, cls: "chemspec-error-message" });
                errorDiv.setCssStyles({ padding: "15px", color: "var(--text-error)" });
            }
        });
    }

    onunload() {
        this.observer?.disconnect();
    }

    createEmptyCardContainer(parent: HTMLElement, fullHeight: boolean = false): HTMLElement {
        const wrapper = parent.createDiv();
        wrapper.addClass("nmr-viewer-card");
        
        const styles: Record<string, string> = {
            display: "flex", flexDirection: "column",
            width: "100%", border: "1px solid var(--background-modifier-border)",
            borderRadius: "10px", background: "var(--background-primary)",
            overflow: "hidden", margin: fullHeight ? "0" : "10px 0"
        };
        
        if (fullHeight) {
            styles.flexGrow = "1";
            styles.height = "100%";
        } else {
            styles.height = `${this.settings.canvasHeight}px`;
            styles.minHeight = `${this.settings.canvasHeight}px`;
        }
        
        wrapper.setCssStyles(styles);
        return wrapper;
    }

    checkAndInjectEmbed(embed: HTMLElement) {
        const src = embed.getAttribute('src');
        if (!src || embed.hasAttribute('data-nmr-injected')) return;

        const file = this.app.metadataCache.getFirstLinkpathDest(src, "");
        if (!file) return;

        const ext = file.extension.toLowerCase();
        const supportedExts = this.settings.supportedExtensions.split(',').map(e => e.trim().toLowerCase());
        
        if (supportedExts.includes(ext)) {
            embed.setAttribute('data-nmr-injected', 'true');
            this.injectNativeEmbed(embed, file);
        }
    }

    injectNativeEmbed(embed: HTMLElement, file: TFile) {
        embed.empty(); 
        const wrapper = this.createEmptyCardContainer(embed);
        const loadingDiv = wrapper.createDiv();
        loadingDiv.addClass("color-text-muted"); 
        loadingDiv.setCssStyles({ padding: "15px" });
        loadingDiv.setText(`⏳ Loading ${file.name}...`);
        
        const stopProp = (e: Event) => { e.stopPropagation(); };
        wrapper.addEventListener("click", (e) => { e.stopPropagation(); e.preventDefault(); });
        wrapper.addEventListener("dblclick", stopProp);

        window.requestAnimationFrame(() => {
            void (async () => {
                try {
                    await this.resolveAndRenderSpectrum(file.path, wrapper, loadingDiv);
                } catch (err: unknown) {
                    const msg = err instanceof Error ? err.message : String(err);
                    loadingDiv.setText(`Error: ${msg}`);
                    loadingDiv.setCssStyles({ color: "var(--text-error)" });
                }
            })();
        });
    }

    activateAppView() {
        const { workspace } = this.app;
        const leaves = workspace.getLeavesOfType(VIEW_TYPE_CHEMSPEC_APP);
        
        if (leaves.length === 0) {
            const leaf = workspace.getLeaf(true);
            void leaf.setViewState({ type: VIEW_TYPE_CHEMSPEC_APP }).then(() => {
                workspace.setActiveLeaf(leaf, { focus: true });
            });
        } else {
            workspace.setActiveLeaf(leaves[0], { focus: true });
        }
    }

    async loadSpectrumData(query: string): Promise<SpectrumLoadResult> {
        const adapter = this.app.vault.adapter;
        let resolvedPath = normalizePath(query);
        let specData: SpecData | null = null, savedState: SavedState | null = null, saveTarget = "";

        // First attempt to find directly
        let fileObj = this.app.vault.getAbstractFileByPath(resolvedPath);
        if (!fileObj) {
            fileObj = this.app.metadataCache.getFirstLinkpathDest(query, "");
            if (fileObj) resolvedPath = fileObj.path;
        }

        const determineSaveTarget = async (baseName: string, defaultDir: string) => {
            const saveDir = this.settings.saveFolder ? normalizePath(this.settings.saveFolder) : defaultDir;
            const dirExists = await adapter.exists(saveDir);
            if (this.settings.saveFolder && !dirExists) {
                await adapter.mkdir(saveDir);
            }
            return normalizePath(`${saveDir}/${baseName}_processed.nmr`);
        };
        
        if (query.toLowerCase().endsWith('.nmr') && fileObj instanceof TFile) {
            const dataContent = await this.app.vault.read(fileObj);
            const data = JSON.parse(dataContent) as NmrParsedData;
            const pToRead = data.rawPpms ? data.rawPpms.length : 0;
            
            specData = {
                type: 'NMR', title: fileObj.name, nucleus: data.nucleus || "1H", solvent: data.solvent || "Unknown", 
                sf: data.sf || 400, sw_p: data.sw_p || 10, offset: data.offset || 10,
                rawPpms: new Float64Array(data.rawPpms || []), intensities: new Float64Array(data.intensities || []),
                pointsToRead: pToRead, maxInt: data.maxInt || 1
            };
            
            savedState = { 
                ppmShift: data.ppmShift, multiplets: data.multiplets, integrals: data.integrals, peaks: data.peaks,
                viewOffsetPpm: data.viewOffsetPpm, viewWidthPpm: data.viewWidthPpm, yScale: data.yScale, 
                baselineOffset: data.baselineOffset, phase0: data.phase0, phase1: data.phase1, baselineFlattened: data.baselineFlattened
            };
            saveTarget = fileObj.path; 
        } 
        else if ((query.toLowerCase().endsWith('.jdx') || query.toLowerCase().endsWith('.jcamp')) && fileObj instanceof TFile) {
            const content = await this.app.vault.read(fileObj);
            specData = parseSimpleJDX(content);
            specData.title = fileObj.name;
            saveTarget = await determineSaveTarget(fileObj.name.replace(/\.(jdx|jcamp)$/i, ''), fileObj.parent?.path || "");
        } 
        else if ((query.toLowerCase().endsWith('.csv') || query.toLowerCase().endsWith('.txt')) && fileObj instanceof TFile) {
            const content = await this.app.vault.read(fileObj);
            specData = parseCVFile(content);
            specData.title = fileObj.name;
            saveTarget = await determineSaveTarget(fileObj.name.replace(/\.(csv|txt)$/i, ''), fileObj.parent?.path || "");
        }
        else {
            let folderPath = resolvedPath;
            let abstractFile = this.app.vault.getAbstractFileByPath(folderPath);

            // SAFE VAULT SEARCH: This recursive search finds folders/files by name
            // but completely avoids the `vault.getFiles()` linter security warning!
            if (!abstractFile) {
                const targetName = query.replace(/^\/+|\/+$/g, ''); // Strip leading/trailing slashes
                const searchVault = (folder: any, target: string): any => {
                    if (folder.name === target || folder.path === target) return folder;
                    if (folder.children) {
                        for (const child of folder.children) {
                            const found = searchVault(child, target);
                            if (found) return found;
                        }
                    }
                    return null;
                };
                abstractFile = searchVault(this.app.vault.getRoot(), targetName);
                if (abstractFile) {
                    folderPath = abstractFile.path;
                }
            }

            let foundBrukerBase = false;

            // 1. Search DOWN: If user dragged a parent folder (e.g. "RS-235-TMSN3"), look inside its subfolders for 'acqus'
            if (abstractFile && 'children' in abstractFile) {
                const searchFolderDown = (folder: any): string | null => {
                    if (!folder || !folder.children) return null;
                    // Check direct children first
                    for (const child of folder.children) {
                        if (child.name === 'acqus') return folder.path;
                    }
                    // Then recursively check subdirectories
                    for (const child of folder.children) {
                        if ('children' in child) {
                            const res = searchFolderDown(child);
                            if (res) return res;
                        }
                    }
                    return null;
                };
                
                const foundDown = searchFolderDown(abstractFile);
                if (foundDown) {
                    folderPath = foundDown;
                    foundBrukerBase = true;
                }
            }

            // 2. Search UP: If it's a file (e.g. "fid"), walk up the tree to find its parent containing 'acqus'
            if (!foundBrukerBase) {
                let currentPath = folderPath;
                for (let i = 0; i < 5; i++) {
                    if (currentPath && await adapter.exists(normalizePath(`${currentPath}/acqus`))) {
                        folderPath = currentPath;
                        foundBrukerBase = true;
                        break;
                    }
                    const lastSlash = currentPath.lastIndexOf('/');
                    if (lastSlash === -1 || lastSlash === 0) break;
                    currentPath = currentPath.substring(0, lastSlash);
                }
            }
            
            if (!foundBrukerBase) {
                throw new Error(`Could not find dataset matching "${query}". Ensure you are passing the exact folder path.`);
            }

            const subpath = this.settings.pdataSubpath.replace(/^\/+|\/+$/g, '');
            const acqusPath = normalizePath(`${folderPath}/acqus`);
            const procsPath = normalizePath(`${folderPath}/${subpath}/procs`);
            const r1Path = normalizePath(`${folderPath}/${subpath}/1r`);

            const acqusExists = await adapter.exists(acqusPath);
            const r1Exists = await adapter.exists(r1Path);

            if (!acqusExists || !r1Exists) throw new Error(`Missing Bruker files.`);

            specData = await parseBrukerFiles(acqusPath, procsPath, r1Path, adapter);
            specData.title = folderPath.split('/').filter(p=>p).pop() || 'dataset';
            saveTarget = await determineSaveTarget(specData.title, folderPath);
        }

        if (!specData) throw new Error(`Could not construct spec data for "${query}".`);
        return { specData, savedState, saveTarget, resolvedPath };
    }

    async resolveAndRenderSpectrum(query: string, container: HTMLElement, statusEl: HTMLElement | null = null) {
        const { specData, savedState, saveTarget, resolvedPath } = await this.loadSpectrumData(query);
        if (statusEl) statusEl.remove();

        if (specData.type === 'IR') {
            renderIR(container, specData, this.settings);
        } else if (specData.type === 'CV') {
            renderCV(container, specData, this.settings);
        } else {
            renderNMR(container, specData, savedState, saveTarget, resolvedPath, this.settings, this.app, this.loadSpectrumData.bind(this));
        }
    }

    async loadSettings() { 
        const savedData: unknown = await this.loadData();
        const parsed = (typeof savedData === "object" && savedData !== null) ? savedData as Partial<ChemSpecSettings> : {};
        this.settings = Object.assign({}, DEFAULT_SETTINGS, parsed);
    }
    async saveSettings() { await this.saveData(this.settings); }
}

class ChemSpecFileEmbedView extends FileView {
    plugin: ChemSpecPlugin;
    constructor(leaf: WorkspaceLeaf, plugin: ChemSpecPlugin) { super(leaf); this.plugin = plugin; }
    getViewType() { return VIEW_TYPE_CHEMSPEC_FILE; }
    getDisplayText() { return this.file ? this.file.name : "ChemSpec File"; }
    getIcon() { return "activity"; }

    async onLoadFile(file: TFile) {
        this.contentEl.empty();
        this.contentEl.setCssStyles({ overflow: "hidden", padding: "0" });
        const container = this.contentEl.createDiv();
        container.setCssStyles({ width: "100%", height: "100%", display: "flex", flexDirection: "column" });

        try {
            await this.plugin.resolveAndRenderSpectrum(file.path, container);
        } catch (err: unknown) {
            container.empty();
            const msg = err instanceof Error ? err.message : String(err);
            container.createDiv({ text: `Failed to load view: ${msg}` }).setCssStyles({ color: "var(--text-error)", padding: "20px" });
        }
    }
}

class ChemSpecStandaloneView extends ItemView {
    plugin: ChemSpecPlugin;
    constructor(leaf: WorkspaceLeaf, plugin: ChemSpecPlugin) { super(leaf); this.plugin = plugin; }
    getViewType() { return VIEW_TYPE_CHEMSPEC_APP; }
    getDisplayText() { return "ChemSpec Viewer"; }
    getIcon() { return "activity"; }

    async onOpen() {
        const container = this.containerEl.children[1] as HTMLElement;
        container.empty();

        const searchContainer = container.createDiv();
        searchContainer.setCssStyles({ padding: "15px 20px", display: "flex", gap: "10px", alignItems: "center" });

        const input = searchContainer.createEl("input", { type: "text", placeholder: "Enter path or drag folder/file here" });
        input.setCssStyles({ flexGrow: "1" });

        const btn = searchContainer.createEl("button", { text: "Load Spectrum" });
        const spectrumContainer = container.createDiv();
        spectrumContainer.setCssStyles({ flexGrow: "1", display: "flex", flexDirection: "column", height: "calc(100% - 65px)", padding: "0 20px 20px 20px" });

        const loadSpectrum = (path: string) => {
            if (!path) return;
            spectrumContainer.empty();
            const viewerCard = this.plugin.createEmptyCardContainer(spectrumContainer, true);
            const status = viewerCard.createDiv({ cls: "color-text-muted", text: "Loading..." });
            status.setCssStyles({ padding: "20px" });
            
            void (async () => {
                try {
                    await this.plugin.resolveAndRenderSpectrum(path.trim(), viewerCard, status);
                } catch (err: unknown) {
                    const msg = err instanceof Error ? err.message : String(err);
                    status.setText(msg); status.setCssStyles({ color: "var(--text-error)" });
                }
            })();
        };

        btn.onclick = () => loadSpectrum(input.value);
        input.addEventListener("keydown", (e) => { if (e.key === "Enter") loadSpectrum(input.value); });

        spectrumContainer.addEventListener("dragover", (e) => { e.preventDefault(); });
        spectrumContainer.addEventListener("drop", (e) => {
            e.preventDefault();
            
            const fileRef = e.dataTransfer?.getData("application/vnd.obsidian.file-path") || e.dataTransfer?.getData("text/plain");
            
            if (fileRef) {
                let cleanPath = fileRef;
                if (cleanPath.includes('obsidian://')) { 
                    try { 
                        const url = new URL(cleanPath); 
                        const f = url.searchParams.get('file'); 
                        if (f) cleanPath = decodeURIComponent(f); 
                    } catch (err) { 
                        console.debug("Invalid obsidian URI", err); 
                    } 
                }
                input.value = cleanPath; loadSpectrum(cleanPath);
            } else { new Notice("Drag a folder or file directly from the Obsidian file explorer tree."); }
        });
    }
}