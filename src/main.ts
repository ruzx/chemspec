import { App, Plugin, PluginSettingTab, Setting, normalizePath, Notice, ItemView, WorkspaceLeaf, FileView, TFile, Menu, DataAdapter } from 'obsidian';

interface ChemSpecSettings {
    canvasHeight: number;
    lineColor: string;
    integralColor: string;
    multipletColor: string;
    peakColor: string;
    lineWidth: number;
    numTicks: number;
    ppmDecimals: number;
    showMetadata: boolean;
    showSolventLines: boolean;
    pdataSubpath: string;
    saveFolder: string;
    hotkeyPan: string;
    hotkeyZoom: string;
    hotkeyIntegrate: string;
    hotkeyMultiplet: string;
    hotkeyPeak: string;
}

const DEFAULT_SETTINGS: ChemSpecSettings = {
    canvasHeight: 450,
    lineColor: '#ef4444',
    integralColor: '#22c55e',
    multipletColor: '#3b82f6',
    peakColor: '#eab308',
    lineWidth: 1.2,
    numTicks: 10,
    ppmDecimals: 2,
    showMetadata: true,
    showSolventLines: true,
    pdataSubpath: 'pdata/1',
    saveFolder: '',
    hotkeyPan: 'p',
    hotkeyZoom: 'z',
    hotkeyIntegrate: 'i',
    hotkeyMultiplet: 'm',
    hotkeyPeak: 'k'
};

const SOLVENT_PEAKS: Record<string, number> = {
    'CDCl3': 7.26, 'DMSO': 2.50, 'CD3OD': 3.31, 'CD3CN': 1.94, 'Acetone': 2.05, 'D2O': 4.79, 'Benzene': 7.16
};

const VIEW_TYPE_CHEMSPEC_APP = "chemspec-standalone-view";
const VIEW_TYPE_CHEMSPEC_FILE = "chemspec-file-view";

interface UserMultiplet {
    startPpm: number; endPpm: number;
    peaks: { ppm: number, intensity: number, index: number }[];
    centerPpm: number; multiplicity: string; jCouplings: number[];
    integral: number; normalizedIntegral: number;
    lIndex: number; rIndex: number;
}

interface UserIntegral {
    startPpm: number; endPpm: number; lIdx: number; rIdx: number; sum: number; norm: number;
}

interface SpecData {
    type: string;
    title?: string;
    nucleus?: string;
    solvent?: string;
    sf?: number;
    sw_p?: number;
    offset?: number;
    rawPpms?: Float64Array;
    intensities?: Float64Array;
    pointsToRead?: number;
    maxInt?: number;
    minInt?: number;
    xs?: Float64Array;
    ys?: Float64Array;
    npoints?: number;
}

interface SavedState {
    ppmShift?: number;
    multiplets?: UserMultiplet[];
    integrals?: UserIntegral[];
    peaks?: number[];
    viewOffsetPpm?: number;
    viewWidthPpm?: number;
    yScale?: number;
    baselineOffset?: number;
    phase0?: number;
    phase1?: number;
    baselineFlattened?: boolean;
}

interface NmrParsedData {
    nucleus?: string;
    solvent?: string;
    sf?: number;
    sw_p?: number;
    offset?: number;
    rawPpms?: number[];
    intensities?: number[];
    maxInt?: number;
    ppmShift?: number;
    multiplets?: UserMultiplet[];
    integrals?: UserIntegral[];
    peaks?: number[];
    viewOffsetPpm?: number;
    viewWidthPpm?: number;
    yScale?: number;
    baselineOffset?: number;
    phase0?: number;
    phase1?: number;
    baselineFlattened?: boolean;
}

export default class ChemSpecPlugin extends Plugin {
    settings!: ChemSpecSettings;
    observer: MutationObserver | null = null;

    async onload() {
        await this.loadSettings();
        this.addSettingTab(new ChemSpecSettingTab(this.app, this));

        this.registerView(VIEW_TYPE_CHEMSPEC_APP, (leaf) => new ChemSpecStandaloneView(leaf, this));
        this.addRibbonIcon('activity', 'Open ChemSpec Viewer', () => { this.activateAppView(); });

        this.registerView(VIEW_TYPE_CHEMSPEC_FILE, (leaf) => new ChemSpecFileEmbedView(leaf, this));
        this.registerExtensions(['nmr', 'jdx', 'jcamp', 'csv', 'txt'], VIEW_TYPE_CHEMSPEC_FILE);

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
                const specData = this.simulateSpectrumFromText(source);
                this.renderNMR(container, specData, null, "", "Simulated PubNMR");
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
        if (['nmr', 'jdx', 'jcamp', 'csv', 'txt'].includes(ext)) {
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

    async resolveAndRenderSpectrum(query: string, container: HTMLElement, statusEl: HTMLElement | null = null) {
        const adapter = this.app.vault.adapter;
        let resolvedPath = normalizePath(query);
        let specData: SpecData | null = null, savedState: SavedState | null = null, saveTarget = "";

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
            
            const newSpecData: SpecData = {
                type: 'NMR',
                nucleus: data.nucleus || "1H", 
                solvent: data.solvent || "Unknown", 
                sf: data.sf || 400,
                sw_p: data.sw_p || 10, 
                offset: data.offset || 10,
                rawPpms: new Float64Array(data.rawPpms || []), 
                intensities: new Float64Array(data.intensities || []),
                pointsToRead: pToRead, 
                maxInt: data.maxInt || 1
            };
            specData = newSpecData;
            
            const newSavedState: SavedState = { 
                ppmShift: data.ppmShift, 
                multiplets: data.multiplets, 
                integrals: data.integrals, 
                peaks: data.peaks,
                viewOffsetPpm: data.viewOffsetPpm, 
                viewWidthPpm: data.viewWidthPpm, 
                yScale: data.yScale, 
                baselineOffset: data.baselineOffset,
                phase0: data.phase0, 
                phase1: data.phase1, 
                baselineFlattened: data.baselineFlattened
            };
            savedState = newSavedState;
            saveTarget = fileObj.path; 
        } 
        else if ((query.toLowerCase().endsWith('.jdx') || query.toLowerCase().endsWith('.jcamp')) && fileObj instanceof TFile) {
            const content = await this.app.vault.read(fileObj);
            specData = this.parseSimpleJDX(content);
            specData.title = fileObj.name;
            saveTarget = await determineSaveTarget(fileObj.name.replace(/\.(jdx|jcamp)$/i, ''), fileObj.parent?.path || "");
        } 
        else if ((query.toLowerCase().endsWith('.csv') || query.toLowerCase().endsWith('.txt')) && fileObj instanceof TFile) {
            const content = await this.app.vault.read(fileObj);
            specData = this.parseCSV(content);
            specData.title = fileObj.name;
            saveTarget = await determineSaveTarget(fileObj.name.replace(/\.(csv|txt)$/i, ''), fileObj.parent?.path || "");
        }
        else {
            let folderPath = resolvedPath;
            const folderExists = await adapter.exists(folderPath);
            const stat = folderExists ? await adapter.stat(folderPath) : null;
            
            if (!stat || stat.type !== 'folder') {
                const allFiles = this.app.vault.getFiles();
                const matchingFile = allFiles.find(f => f.path.toLowerCase().includes(query.toLowerCase()) && f.name === 'acqus');
                if (matchingFile && matchingFile.parent) folderPath = matchingFile.parent.path;
                else throw new Error(`Could not find dataset matching "${query}".`);
            }
            const subpath = this.settings.pdataSubpath.replace(/^\/+|\/+$/g, '');
            const acqusPath = normalizePath(`${folderPath}/acqus`);
            const procsPath = normalizePath(`${folderPath}/${subpath}/procs`);
            const r1Path = normalizePath(`${folderPath}/${subpath}/1r`);

            const acqusExists = await adapter.exists(acqusPath);
            const r1Exists = await adapter.exists(r1Path);

            if (!acqusExists || !r1Exists) throw new Error(`Missing Bruker files.`);

            specData = await this.parseBrukerFiles(acqusPath, procsPath, r1Path, adapter);
            saveTarget = await determineSaveTarget(folderPath.split('/').filter(p=>p).pop() || 'dataset', folderPath);
        }

        if (statusEl) statusEl.remove();

        if (specData.type === 'IR') {
            this.renderIR(container, specData);
        } else if (specData.type === 'CV') {
            this.renderCV(container, specData);
        } else {
            this.renderNMR(container, specData, savedState, saveTarget, resolvedPath);
        }
    }

    async parseBrukerFiles(acqusPath: string, procsPath: string, r1Path: string, adapter: DataAdapter): Promise<SpecData> {
        const acqusString = await adapter.read(acqusPath);
        const procsString = await adapter.read(procsPath);
        const binary1r = await adapter.readBinary(r1Path);

        const getParam = (text: string, param: string) => {
            const match = text.match(new RegExp(`##\\$${param}\\s*=\\s*([-\\d.]+)`, 'i'));
            return match ? parseFloat(match[1]) : 0;
        };

        const nucleusMatch = acqusString.match(/##\$NUC1=\s*<([^>]+)>/i);
        const solventMatch = acqusString.match(/##\$SOLVENT=\s*<([^>]+)>/i);
        const sf = getParam(procsString, "SF");           
        let sw_p = getParam(procsString, "SW_p");       
        if (sw_p > 1000 || sw_p === 0) sw_p = (getParam(acqusString, "SW_h") > 0) ? getParam(acqusString, "SW_h") / sf : getParam(acqusString, "SW") / sf;

        const dataView = new DataView(binary1r);
        const pointsToRead = Math.min(getParam(procsString, "SI"), Math.floor(binary1r.byteLength / 4));
        const intensities = new Float64Array(pointsToRead);
        const rawPpms = new Float64Array(pointsToRead);
        
        let maxInt = 1;
        const offset = getParam(procsString, "OFFSET");
        const littleEndian = (getParam(procsString, "BYTORDP") === 0);

        for (let i = 0; i < pointsToRead; i++) {
            const val = dataView.getInt32(i * 4, littleEndian);
            intensities[i] = val;
            rawPpms[i] = offset - (i / (pointsToRead - 1)) * sw_p;
            if (val > maxInt) maxInt = val;
        }
        
        const result: SpecData = { 
            type: 'NMR', 
            nucleus: nucleusMatch ? nucleusMatch[1] : "1H", 
            solvent: solventMatch ? solventMatch[1] : "Unknown", 
            sf, 
            sw_p, 
            offset, 
            rawPpms, 
            intensities, 
            pointsToRead, 
            maxInt 
        };
        return result;
    }

    parseSimpleJDX(content: string): SpecData {
        const getTag = (tag: string) => { const match = content.match(new RegExp(`##${tag}=([^\\n]+)`, 'i')); return match ? match[1].trim() : ""; };
        
        const title = getTag("TITLE") || "Imported JDX";
        const firstX = parseFloat(getTag("FIRSTX")) || 10;
        const lastX = parseFloat(getTag("LASTX")) || 0;
        const npoints = parseInt(getTag("NPOINTS")) || 1000;
        
        const dataStart = content.search(/##XYDATA=/i);
        if (dataStart === -1) throw new Error("Could not find valid ##XYDATA block.");
        const dataBlock = content.substring(content.indexOf('\n', dataStart)).split(/##END=/i)[0];
        
        const ys = new Float64Array(npoints);
        const xs = new Float64Array(npoints);
        let maxInt = -Infinity; let minInt = Infinity; let dataIdx = 0; let lastY = 0;
        
        const dataLines = dataBlock.split('\n');
        for (let line of dataLines) {
            line = line.trim();
            if (!line || line.startsWith('##')) continue;
            
            let expanded = line
                .replace(/@/g, ' 0')
                .replace(/[A-I]/g, m => ' ' + (m.charCodeAt(0) - 64))
                .replace(/[a-i]/g, m => ' -' + (m.charCodeAt(0) - 96))
                .replace(/%/g, ' D0')
                .replace(/[J-R]/g, m => ' D' + (m.charCodeAt(0) - 73))
                .replace(/[j-r]/g, m => ' D-' + (m.charCodeAt(0) - 105))
                .replace(/(?<![eE\sD])([+-])/g, ' $1'); 
                
            const tokens = expanded.split(/\s+/).filter(t => t);
            if (tokens.length > 1) { 
                for (let j = 1; j < tokens.length; j++) {
                    if (dataIdx < npoints) {
                        let token = tokens[j];
                        let isDif = false;
                        if (token.startsWith('D')) { isDif = true; token = token.substring(1); }
                        
                        let val = parseFloat(token);
                        if (!isNaN(val)) {
                            if (isDif) val = lastY + val;
                            ys[dataIdx] = val;
                            lastY = val;
                            if (val > maxInt) maxInt = val;
                            if (val < minInt) minInt = val;
                            dataIdx++;
                        }
                    }
                }
            }
        }

        const isIR = /DATA TYPE=\s*(INFRARED|IR)/i.test(content) || /YUNITS=\s*(TRANSMITTANCE|ABSORBANCE)/i.test(content);

        if (isIR) {
            for (let i = 0; i < npoints; i++) xs[i] = firstX + (i / (npoints - 1)) * (lastX - firstX);
            const irResult: SpecData = { type: 'IR', title, xs, ys, npoints, minInt, maxInt };
            return irResult;
        } else {
            const sw_p = Math.abs(firstX - lastX) || 10;
            for (let i = 0; i < npoints; i++) xs[i] = firstX - (i / (npoints - 1)) * sw_p;
            const nmrResult: SpecData = { type: 'NMR', nucleus: "1H", solvent: title, sf: 400, sw_p, offset: firstX, rawPpms: xs, intensities: ys, pointsToRead: npoints, maxInt };
            return nmrResult;
        }
    }

    parseCSV(content: string): SpecData {
        const lines = content.trim().split('\n').filter(l => l.trim().length > 0);
        const npoints = lines.length;
        const xs = new Float64Array(npoints);
        const ys = new Float64Array(npoints);
        let maxInt = -Infinity; let minInt = Infinity;

        for (let i = 0; i < npoints; i++) {
            const parts = lines[i].replace(/,/g, '\t').split('\t').map(s => parseFloat(s.trim())).filter(n => !isNaN(n));
            if (parts.length >= 2) {
                xs[i] = parts[0]; ys[i] = parts[1];
                if (parts[1] > maxInt) maxInt = parts[1];
                if (parts[1] < minInt) minInt = parts[1];
            }
        }
        
        const result: SpecData = { type: 'CV', title: "Exported CSV", xs, ys, npoints, minInt, maxInt };
        return result;
    }

    simulateSpectrumFromText(text: string): SpecData {
        const headerMatch = text.match(/^(\d+[A-Za-z]+)\s*NMR\s*\(([^,]+),\s*([^)]+)\)/i);
        let nucleus = "1H", sf = 400, solvent = "CDCl3";
        if (headerMatch) { nucleus = headerMatch[1]; sf = parseFloat(headerMatch[2]) || 400; solvent = headerMatch[3]; }

        const peakRegex = /([\d.]+(?:\s*[-–]\s*[\d.]+)?)\s*\(([^)]+)\)/g;
        let match; const peaks = [];
        
        while ((match = peakRegex.exec(text)) !== null) {
            const shiftStr = match[1]; const details = match[2];
            let shift = 0, isRange = false, width = 0.005;

            if (shiftStr.includes('-') || shiftStr.includes('–')) {
                const parts = shiftStr.split(/[-–]/).map(s => parseFloat(s.trim()));
                shift = (parts[0] + parts[1]) / 2;
                width = Math.abs(parts[0] - parts[1]) / 2;
                isRange = true;
            } else { shift = parseFloat(shiftStr); }

            const multMatch = details.match(/^[a-zA-Z]+/);
            const mult = multMatch ? multMatch[0].toLowerCase() : 'm';
            const intMatch = details.match(/(\d+(?:\.\d+)?)\s*H/i);
            const integral = intMatch ? parseFloat(intMatch[1]) : 1;
            const jMatch = details.match(/J\s*=\s*([\d.,]+)/i);
            const jHz = jMatch ? parseFloat(jMatch[1].replace(',', '.')) : 0;

            peaks.push({ shift, mult, integral, jHz, isRange, width });
        }

        const npoints = 16384;
        let maxShift = peaks.length > 0 ? Math.max(...peaks.map(p => p.shift)) + 1 : 10;
        let minShift = peaks.length > 0 ? Math.min(...peaks.map(p => p.shift)) - 1 : 0;
        const offset = maxShift < 10 ? 10 : maxShift;
        const sw_p = offset - (minShift > 0 ? 0 : minShift);

        const intensities = new Float64Array(npoints);
        const rawPpms = new Float64Array(npoints);

        for (let i = 0; i < npoints; i++) {
            rawPpms[i] = offset - (i / (npoints - 1)) * sw_p;
            intensities[i] = (Math.random() - 0.5) * 0.05; 
        }

        peaks.forEach(p => {
            const jPpm = p.jHz / sf; const baseW = p.isRange ? p.width : 0.002;
            let subPeaks: {ppm: number, int: number}[] = [];

            if (p.mult.includes('s')) subPeaks = [{ppm: p.shift, int: 1}];
            else if (p.mult.includes('d')) subPeaks = [{ppm: p.shift - jPpm/2, int: 1}, {ppm: p.shift + jPpm/2, int: 1}];
            else if (p.mult.includes('t')) subPeaks = [{ppm: p.shift - jPpm, int: 1}, {ppm: p.shift, int: 2}, {ppm: p.shift + jPpm, int: 1}];
            else if (p.mult.includes('q')) subPeaks = [{ppm: p.shift - 1.5*jPpm, int: 1}, {ppm: p.shift - 0.5*jPpm, int: 3}, {ppm: p.shift + 0.5*jPpm, int: 3}, {ppm: p.shift + 1.5*jPpm, int: 1}];
            else { for(let i=0; i<5; i++) subPeaks.push({ppm: p.shift + (Math.random()-0.5)*(p.isRange ? p.width*2 : 0.05), int: Math.random()}); }

            const totalSubInt = subPeaks.reduce((sum, sp) => sum + sp.int, 0);
            subPeaks.forEach(sp => {
                const normInt = (sp.int / totalSubInt) * p.integral * 100;
                for (let i = 0; i < npoints; i++) {
                    const dx = rawPpms[i] - sp.ppm;
                    intensities[i] += normInt * (baseW*baseW) / (dx*dx + baseW*baseW);
                }
            });
        });

        let maxInt = -Infinity;
        for (let i = 0; i < intensities.length; i++) {
            if (intensities[i] > maxInt) maxInt = intensities[i];
        }

        const result: SpecData = { type: 'NMR', nucleus, solvent, sf, sw_p, offset, rawPpms, intensities, pointsToRead: npoints, maxInt };
        return result;
    }

    renderIR(container: HTMLElement, data: SpecData) {
        const xs = data.xs || new Float64Array();
        const ys = data.ys || new Float64Array();
        const npoints = data.npoints || 0;
        const title = data.title || "";
        
        let viewMaxX = Math.max(xs[0], xs[npoints-1]); 
        let viewMinX = Math.min(xs[0], xs[npoints-1]); 
        
        let initialMaxY = -Infinity, initialMinY = Infinity;
        for (let i = 0; i < ys.length; i++) {
            if (ys[i] > initialMaxY) initialMaxY = ys[i];
            if (ys[i] < initialMinY) initialMinY = ys[i];
        }
        
        let viewMaxY = data.maxInt || initialMaxY;
        let viewMinY = data.minInt || initialMinY;

        const header = container.createDiv();
        const titleSpan = header.createSpan();
        header.setCssStyles({
            padding: "8px 14px", background: "var(--background-secondary)",
            borderBottom: "1px solid var(--background-modifier-border)",
            fontSize: "0.85em", display: "flex", justifyContent: "space-between"
        });
        
        titleSpan.empty();
        titleSpan.createSpan({ text: "FT-IR SPECTRUM" }).setCssStyles({ fontWeight: "600", color: "var(--text-accent)" });
        titleSpan.createSpan({ text: " | " }).setCssStyles({ color: "var(--text-muted)" });
        titleSpan.createSpan({ text: title });
        
        const toolsContainer = header.createDiv();
        toolsContainer.setCssStyles({ display: "flex", gap: "6px" });
        const resetBtn = toolsContainer.createEl("button", { text: "Reset View" });
        resetBtn.setCssStyles({ padding: "2px 6px", fontSize: "0.75em" });

        const canvasContainer = container.createDiv();
        canvasContainer.setCssStyles({ flexGrow: "1", position: "relative", cursor: "grab" });
        
        const canvas = canvasContainer.createEl("canvas");
        canvas.setCssStyles({ width: "100%", height: "100%", display: "block" });

        const draw = () => {
            const rect = canvasContainer.getBoundingClientRect();
            if (rect.width === 0 || rect.height === 0) return; 
            canvas.width = rect.width * window.devicePixelRatio; canvas.height = rect.height * window.devicePixelRatio;
            const ctx = canvas.getContext("2d"); if (!ctx) return;
            ctx.scale(window.devicePixelRatio, window.devicePixelRatio);
            
            const w = rect.width; const h = rect.height;
            const padBottom = 25; const padTop = 15;
            ctx.clearRect(0, 0, w, h);

            ctx.beginPath(); ctx.moveTo(0, h - padBottom); ctx.lineTo(w, h - padBottom);
            ctx.strokeStyle = "var(--background-modifier-border)"; ctx.lineWidth = 1.5; ctx.stroke();

            ctx.beginPath(); ctx.strokeStyle = this.settings.lineColor;
            ctx.lineWidth = this.settings.lineWidth; ctx.lineJoin = "round";

            const getX = (val: number) => ((viewMaxX - val) / (viewMaxX - viewMinX)) * w;
            const getY = (val: number) => h - padBottom - ((val - viewMinY) / (viewMaxY - viewMinY)) * (h - padBottom - padTop);

            let started = false;
            const step = Math.max(1, Math.floor(npoints / (w * 4)));
            for (let i = 0; i < npoints; i+=step) {
                const x = getX(xs[i]); const y = getY(ys[i]);
                if (x < -20 || x > w + 20) continue;
                if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
            }
            ctx.stroke();

            ctx.fillStyle = "var(--text-normal)"; ctx.font = "11px sans-serif"; ctx.textAlign = "center";
            const ticks = 8;
            for (let i = 0; i < ticks; i++) {
                const fraction = i / (ticks - 1);
                const xPos = fraction * w;
                const currentWn = viewMaxX - fraction * (viewMaxX - viewMinX);
                ctx.beginPath(); ctx.moveTo(xPos, h - padBottom); ctx.lineTo(xPos, h - padBottom + 6);
                ctx.strokeStyle = "var(--text-muted)"; ctx.stroke();
                ctx.fillText(currentWn.toFixed(0), xPos, h - padBottom + 20);
            }
        };

        resetBtn.onclick = () => {
            viewMaxX = Math.max(xs[0], xs[npoints-1]); viewMinX = Math.min(xs[0], xs[npoints-1]);
            window.requestAnimationFrame(draw);
        };

        let isDragging = false; let dragStartX = 0; let dragStartMax = 0; let dragStartMin = 0;
        canvasContainer.addEventListener("pointerdown", (e) => {
            canvasContainer.setPointerCapture(e.pointerId);
            isDragging = true; dragStartX = e.clientX; 
            dragStartMax = viewMaxX; dragStartMin = viewMinX;
            canvasContainer.setCssStyles({ cursor: "grabbing" });
        });
        canvasContainer.addEventListener("pointermove", (e) => {
            if (isDragging) {
                const deltaX = e.clientX - dragStartX;
                const range = dragStartMax - dragStartMin;
                const shift = (deltaX / canvasContainer.getBoundingClientRect().width) * range;
                viewMaxX = dragStartMax + shift; viewMinX = dragStartMin + shift;
                window.requestAnimationFrame(draw);
            }
        });
        canvasContainer.addEventListener("pointerup", (e) => {
            canvasContainer.releasePointerCapture(e.pointerId);
            isDragging = false; canvasContainer.setCssStyles({ cursor: "grab" });
        });
        
        canvasContainer.addEventListener("wheel", (e) => {
            e.preventDefault();
            const rect = canvasContainer.getBoundingClientRect();
            const mouseX = e.clientX - rect.left;
            const zoomFactor = (e.deltaY < 0) ? 0.8 : 1.25;
            const mouseWn = viewMaxX - (mouseX / rect.width) * (viewMaxX - viewMinX);
            const range = (viewMaxX - viewMinX) * zoomFactor;
            viewMaxX = mouseWn + (mouseX / rect.width) * range;
            viewMinX = viewMaxX - range;
            window.requestAnimationFrame(draw);
        });
        
        canvasContainer.addEventListener("dblclick", () => {
            viewMaxX = Math.max(xs[0], xs[npoints-1]); viewMinX = Math.min(xs[0], xs[npoints-1]);
            window.requestAnimationFrame(draw);
        });

        const resizeObserver = new ResizeObserver(() => window.requestAnimationFrame(draw));
        resizeObserver.observe(canvasContainer);
        window.setTimeout(draw, 100);
    }

    renderCV(container: HTMLElement, data: SpecData) {
        const xs = data.xs || new Float64Array();
        const ys = data.ys || new Float64Array();
        const npoints = data.npoints || 0;
        const title = data.title || "";
        
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        for (let i = 0; i < xs.length; i++) {
            if (xs[i] > maxX) maxX = xs[i]; if (xs[i] < minX) minX = xs[i];
            if (ys[i] > maxY) maxY = ys[i]; if (ys[i] < minY) minY = ys[i];
        }

        let viewMinX = minX; let viewMaxX = maxX;
        let viewMinY = minY; let viewMaxY = maxY;

        const header = container.createDiv();
        const titleSpan = header.createSpan();
        header.setCssStyles({
            padding: "8px 14px", background: "var(--background-secondary)",
            borderBottom: "1px solid var(--background-modifier-border)",
            fontSize: "0.85em", display: "flex", justifyContent: "space-between"
        });
        
        titleSpan.empty();
        titleSpan.createSpan({ text: "CYCLIC VOLTAMMOGRAM" }).setCssStyles({ fontWeight: "600", color: "var(--text-accent)" });
        titleSpan.createSpan({ text: " | " }).setCssStyles({ color: "var(--text-muted)" });
        titleSpan.createSpan({ text: title });
        
        const toolsContainer = header.createDiv();
        toolsContainer.setCssStyles({ display: "flex", gap: "6px" });
        const resetBtn = toolsContainer.createEl("button", { text: "Reset View" });
        resetBtn.setCssStyles({ padding: "2px 6px", fontSize: "0.75em" });

        const canvasContainer = container.createDiv();
        canvasContainer.setCssStyles({ flexGrow: "1", position: "relative", cursor: "grab" });
        
        const canvas = canvasContainer.createEl("canvas");
        canvas.setCssStyles({ width: "100%", height: "100%", display: "block" });

        const draw = () => {
            const rect = canvasContainer.getBoundingClientRect();
            if (rect.width === 0 || rect.height === 0) return; 
            canvas.width = rect.width * window.devicePixelRatio; canvas.height = rect.height * window.devicePixelRatio;
            const ctx = canvas.getContext("2d"); if (!ctx) return;
            ctx.scale(window.devicePixelRatio, window.devicePixelRatio);
            
            const w = rect.width; const h = rect.height;
            const padX = 30; const padY = 25;
            ctx.clearRect(0, 0, w, h);

            const getX = (val: number) => padX + ((val - viewMinX) / (viewMaxX - viewMinX)) * (w - padX * 2);
            const getY = (val: number) => h - padY - ((val - viewMinY) / (viewMaxY - viewMinY)) * (h - padY * 2);

            ctx.beginPath(); ctx.strokeStyle = "var(--background-modifier-border)"; ctx.lineWidth = 1.0;
            const zeroX = getX(0); const zeroY = getY(0);
            if (zeroX > 0 && zeroX < w) { ctx.moveTo(zeroX, 0); ctx.lineTo(zeroX, h); }
            if (zeroY > 0 && zeroY < h) { ctx.moveTo(0, zeroY); ctx.lineTo(w, zeroY); }
            ctx.stroke();

            ctx.beginPath(); ctx.strokeStyle = this.settings.lineColor;
            ctx.lineWidth = this.settings.lineWidth; ctx.lineJoin = "round";
            
            let started = false;
            for (let i = 0; i < npoints; i++) {
                const x = getX(xs[i]); const y = getY(ys[i]);
                if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
            }
            ctx.stroke();
        };

        resetBtn.onclick = () => {
            viewMinX = minX; viewMaxX = maxX; viewMinY = minY; viewMaxY = maxY;
            window.requestAnimationFrame(draw);
        };

        let isDragging = false; let dragStartX = 0; let dragStartY = 0; 
        let dStartMinX = 0; let dStartMaxX = 0; let dStartMinY = 0; let dStartMaxY = 0;
        
        canvasContainer.addEventListener("pointerdown", (e) => {
            canvasContainer.setPointerCapture(e.pointerId);
            isDragging = true; dragStartX = e.clientX; dragStartY = e.clientY;
            dStartMinX = viewMinX; dStartMaxX = viewMaxX;
            dStartMinY = viewMinY; dStartMaxY = viewMaxY;
            canvasContainer.setCssStyles({ cursor: "grabbing" });
        });
        canvasContainer.addEventListener("pointermove", (e) => {
            if (isDragging) {
                const dX = e.clientX - dragStartX; const dY = e.clientY - dragStartY;
                const rect = canvasContainer.getBoundingClientRect();
                const shiftX = (dX / rect.width) * (dStartMaxX - dStartMinX);
                const shiftY = (dY / rect.height) * (dStartMaxY - dStartMinY);
                viewMinX = dStartMinX - shiftX; viewMaxX = dStartMaxX - shiftX;
                viewMinY = dStartMinY + shiftY; viewMaxY = dStartMaxY + shiftY;
                window.requestAnimationFrame(draw);
            }
        });
        canvasContainer.addEventListener("pointerup", (e) => {
            canvasContainer.releasePointerCapture(e.pointerId);
            isDragging = false; canvasContainer.setCssStyles({ cursor: "grab" });
        });
        
        canvasContainer.addEventListener("wheel", (e) => {
            e.preventDefault();
            const zoomFactor = (e.deltaY < 0) ? 0.8 : 1.25;
            const rX = (viewMaxX - viewMinX) * zoomFactor; const rY = (viewMaxY - viewMinY) * zoomFactor;
            const cX = (viewMaxX + viewMinX) / 2; const cY = (viewMaxY + viewMinY) / 2;
            viewMinX = cX - rX/2; viewMaxX = cX + rX/2; viewMinY = cY - rY/2; viewMaxY = cY + rY/2;
            window.requestAnimationFrame(draw);
        });
        canvasContainer.addEventListener("dblclick", () => {
            viewMinX = minX; viewMaxX = maxX; viewMinY = minY; viewMaxY = maxY;
            window.requestAnimationFrame(draw);
        });

        const resizeObserver = new ResizeObserver(() => window.requestAnimationFrame(draw));
        resizeObserver.observe(canvasContainer);
        window.setTimeout(draw, 100);
    }

    renderNMR(container: HTMLElement, specData: SpecData, savedState: SavedState | null, saveTarget: string, originalPath: string) {
        const nucleus = specData.nucleus || "1H";
        const solvent = specData.solvent || "Unknown";
        const sf = specData.sf || 400;
        const sw_p = specData.sw_p || 10;
        const rawPpms = specData.rawPpms || new Float64Array();
        const intensities = specData.intensities || new Float64Array();
        const pointsToRead = specData.pointsToRead || 0;
        const maxInt = specData.maxInt || 1;
        
        let ppmShiftCorrection = savedState?.ppmShift || 0;
        let phase0 = savedState?.phase0 || 0, phase1 = savedState?.phase1 || 0, baselineFlattened = savedState?.baselineFlattened || false;
        
        let userMultiplets: UserMultiplet[] = savedState?.multiplets || [];
        let userIntegrals: UserIntegral[] = savedState?.integrals || [];
        let userPeaks: number[] = savedState?.peaks || [];
        const stateHistory: { multiplets: UserMultiplet[]; integrals: UserIntegral[]; peaks: number[] }[] = [];

        let viewOffsetPpm = savedState?.viewOffsetPpm ?? (rawPpms[0] + ppmShiftCorrection);
        let viewWidthPpm = savedState?.viewWidthPpm ?? sw_p;
        let yScale = savedState?.yScale ?? 1.0;
        let baselineOffset = savedState?.baselineOffset ?? 0;

        const getProcessedIntensities = () => {
            const processed = new Float64Array(pointsToRead);
            const p0Rad = (phase0 * Math.PI) / 180;
            for (let i = 0; i < pointsToRead; i++) {
                let val = intensities[i];
                if (baselineFlattened) val -= (maxInt * 0.002); 
                processed[i] = val * Math.cos(p0Rad + ((i / pointsToRead) * phase1 * Math.PI) / 180);
            }
            return processed;
        };

        const getCorrectedPpms = () => {
            const corrected = new Float64Array(pointsToRead);
            for (let i = 0; i < pointsToRead; i++) corrected[i] = rawPpms[i] + ppmShiftCorrection;
            return corrected;
        };
        
        const saveStateToHistory = () => {
            const snapshotData = JSON.stringify({ multiplets: userMultiplets, integrals: userIntegrals, peaks: userPeaks });
            const snapshotParsed = JSON.parse(snapshotData) as typeof stateHistory[0];
            stateHistory.push(snapshotParsed);
        };

        let activeMode = 'Pan', isDragging = false, isBoxDragging = false;
        let dragStartX = 0, dragStartY = 0, dragStartOffset = 0, dragStartBaseline = 0;
        let boxStartX = -1, boxEndX = -1, boxEndY = -1;

        const header = container.createDiv();
        const titleSpan = header.createSpan();
        header.setCssStyles({
            padding: "8px 14px", background: "var(--background-secondary)",
            borderBottom: "1px solid var(--background-modifier-border)",
            fontSize: "0.85em", display: "flex",
            justifyContent: "space-between", alignItems: "center",
            flexWrap: "wrap", gap: "10px"
        });
        
        titleSpan.empty();
        titleSpan.createSpan({ text: `${nucleus} NMR` }).setCssStyles({ fontWeight: "600", color: "var(--text-accent)" });
        titleSpan.createSpan({ text: " | " }).setCssStyles({ color: "var(--text-muted)" });
        titleSpan.createSpan({ text: `${solvent} (${sf.toFixed(1)} MHz)` });
        
        const toolsContainer = header.createDiv();
        toolsContainer.setCssStyles({
            display: "flex", gap: "6px", alignItems: "center", flexWrap: "wrap"
        });

        const canvasContainer = container.createDiv();
        canvasContainer.setCssStyles({
            flexGrow: "1", position: "relative",
            outline: "none", cursor: "grab"
        });
        canvasContainer.tabIndex = 0; 
        
        const canvas = canvasContainer.createEl("canvas");
        canvas.setCssStyles({ width: "100%", height: "100%", display: "block" });

        const getCursorSvg = (letter: string, color: string) => {
            const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path d="M12 2v20M2 12h20" stroke="rgba(150,150,150,0.6)" stroke-width="1.5"/><text x="14" y="22" font-family="sans-serif" font-weight="bold" font-size="14" fill="${color}">${letter}</text></svg>`;
            return `url('data:image/svg+xml,${encodeURIComponent(svg)}') 12 12, crosshair`;
        };

        const updateCursor = () => {
            if (activeMode === 'Pan') canvasContainer.setCssStyles({ cursor: 'grab' });
            else if (activeMode === 'Zoom') canvasContainer.setCssStyles({ cursor: 'zoom-in' });
            else if (activeMode === 'Integrate') canvasContainer.setCssStyles({ cursor: getCursorSvg('∫', this.settings.integralColor) });
            else if (activeMode === 'Multiplet') canvasContainer.setCssStyles({ cursor: getCursorSvg('m', this.settings.multipletColor) });
            else if (activeMode === 'Peak') canvasContainer.setCssStyles({ cursor: getCursorSvg('p', this.settings.peakColor) });
        };

        const modes = ['Pan', 'Zoom', 'Integrate', 'Multiplet', 'Peak'];
        const modeBtns: Record<string, HTMLElement> = {};

        modes.forEach(m => {
            const btn = toolsContainer.createEl("button", { text: m });
            btn.setCssStyles({ padding: "2px 6px", fontSize: "0.75em" });
            btn.onclick = () => {
                activeMode = m;
                Object.values(modeBtns).forEach(b => { b.setCssStyles({ background: "transparent", color: "var(--text-normal)" }); });
                btn.setCssStyles({ background: "var(--interactive-accent)", color: "var(--text-on-accent)" });
                updateCursor();
            };
            modeBtns[m] = btn;
        });
        modeBtns['Pan'].click();

        if (saveTarget) {
            const saveNativeBtn = toolsContainer.createEl("button", { text: "Save Edits", cls: "mod-cta" });
            saveNativeBtn.setCssStyles({ padding: "2px 6px", fontSize: "0.75em" });
            saveNativeBtn.onclick = () => {
                void (async () => {
                    const stateData: SavedState = {
                        ppmShift: ppmShiftCorrection, multiplets: userMultiplets, integrals: userIntegrals, peaks: userPeaks,
                        viewOffsetPpm, viewWidthPpm, yScale, baselineOffset, phase0, phase1, baselineFlattened
                    };
                    const exportData = {
                        nucleus, solvent, sf, sw_p, offset: rawPpms[0], maxInt,
                        rawPpms: Array.from(rawPpms), intensities: Array.from(intensities),
                        ...stateData
                    };
                    await this.app.vault.adapter.write(saveTarget, JSON.stringify(exportData, null, 2));
                    new Notice(`Saved state to ${saveTarget}`);
                })();
            };
        }

        const triggerDownload = (filename: string, content: string, type: string) => {
            const blob = new Blob([content], { type });
            const url = URL.createObjectURL(blob);
            const a = document.body.createEl("a");
            a.href = url; a.download = filename;
            a.click();
            a.remove(); URL.revokeObjectURL(url);
        };

        const moreBtn = toolsContainer.createEl("button", { text: "More ▾" });
        moreBtn.setCssStyles({ padding: "2px 6px", fontSize: "0.75em" });
        moreBtn.onclick = (e) => {
            const menu = new Menu();
            
            menu.addItem((item) => item.setTitle("Copy Draft Text").setIcon("documents").onClick(() => {
                if (userMultiplets.length === 0) {
                    new Notice("Select multiplets first to copy draft text.");
                    return;
                }
                const dataParts = userMultiplets.sort((a,b) => b.centerPpm - a.centerPpm).map(m => {
                    const shift = m.centerPpm.toFixed(2);
                    const jStr = m.jCouplings.length > 0 ? `, J = ${m.jCouplings.map(j => j.toFixed(1)).join(', ')} Hz` : '';
                    return `${shift} (${m.multiplicity}${jStr}, ${Math.round(m.normalizedIntegral)}H)`;
                });
                const acsText = `${nucleus} NMR (${sf.toFixed(0)} MHz, ${solvent}) δ ${dataParts.join(", ")};`;
                void navigator.clipboard.writeText(acsText);
                new Notice("Draft text copied to clipboard!");
            }));

            if (originalPath) {
                menu.addItem((item) => item.setTitle("Copy Embed Block").setIcon("code").onClick(() => {
                    void navigator.clipboard.writeText(`\`\`\`nmr\n${originalPath}\n\`\`\``);
                    new Notice("Embed block copied to clipboard!");
                }));
            }

            menu.addSeparator();

            menu.addItem((item) => item.setTitle("Undo").setIcon("undo").onClick(() => {
                const prevState = stateHistory.pop();
                if (prevState) {
                    userMultiplets = prevState.multiplets; userIntegrals = prevState.integrals; userPeaks = prevState.peaks;
                    window.requestAnimationFrame(draw);
                }
            }));
            menu.addItem((item) => item.setTitle("Clear All").setIcon("trash").onClick(() => {
                saveStateToHistory();
                userMultiplets = []; userIntegrals = []; userPeaks = [];
                window.requestAnimationFrame(draw);
            }));
            menu.addSeparator();

            menu.addItem((item) => item.setTitle("Calibrate Solvent").setIcon("target").onClick(() => {
                const solventKey = Object.keys(SOLVENT_PEAKS).find(s => solvent.toLowerCase().includes(s.toLowerCase()));
                if (!solventKey) {
                    new Notice(`No reference for ${solvent}`);
                    return;
                }
                
                const targetPpm = SOLVENT_PEAKS[solventKey];
                if (targetPpm === undefined) {
                    return;
                }
                
                const currentPpms = getCorrectedPpms();
                const procInt = getProcessedIntensities();
                const threshold = maxInt * 0.02;
                const currentPeaks = [];
                for(let i = 2; i < pointsToRead - 2; i++) {
                    if (procInt[i] > threshold && procInt[i] > procInt[i-1] && procInt[i] > procInt[i+1]) {
                        currentPeaks.push(currentPpms[i]);
                    }
                }
                if (currentPeaks.length === 0) {
                    new Notice("No peaks found to calibrate.");
                    return;
                }
                
                let closest = currentPeaks[0];
                let minDist = Math.abs(closest - targetPpm);
                for (const p of currentPeaks) {
                    if (Math.abs(p - targetPpm) < minDist) { minDist = Math.abs(p - targetPpm); closest = p; }
                }
                ppmShiftCorrection += (targetPpm - closest);
                viewOffsetPpm += (targetPpm - closest);
                userMultiplets = []; userIntegrals = []; userPeaks = [];
                window.requestAnimationFrame(draw);
                new Notice(`Calibrated ${solvent} to ${targetPpm} ppm`);
            }));

            menu.addItem((item) => item.setTitle(baselineFlattened ? "Reset Baseline" : "Flatten Baseline").setIcon("activity").onClick(() => {
                baselineFlattened = !baselineFlattened;
                window.requestAnimationFrame(draw);
                new Notice(baselineFlattened ? "Baseline flattened" : "Baseline reset");
            }));

            menu.addItem((item) => item.setTitle("Phase +15°").setIcon("rotate-cw").onClick(() => {
                phase0 = (phase0 + 15) % 360; window.requestAnimationFrame(draw);
            }));
            
            menu.addItem((item) => item.setTitle("Phase -15°").setIcon("rotate-ccw").onClick(() => {
                phase0 = (phase0 - 15) % 360; window.requestAnimationFrame(draw);
            }));

            menu.addSeparator();

            menu.addItem((item) => item.setTitle("Export as SVG").setIcon("image").onClick(() => {
                const w = 1200; const h = 600; const axisY = h - 40; const spectrumBaseY = axisY + baselineOffset;
                const currentPpms = getCorrectedPpms(); const procInt = getProcessedIntensities();
                const maxDrawHeight = (h * 0.82);
                let svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}">`;
                svg += `<rect width="100%" height="100%" fill="none" />`;
                svg += `<line x1="0" y1="${axisY}" x2="${w}" y2="${axisY}" stroke="black" stroke-width="1.5" />`;
                
                const ticks = Math.max(2, this.settings.numTicks);
                for (let i = 0; i < ticks; i++) {
                    const fraction = i / (ticks - 1); const xPos = fraction * w;
                    const currentPpm = viewOffsetPpm - (fraction * viewWidthPpm);
                    svg += `<line x1="${xPos}" y1="${axisY}" x2="${xPos}" y2="${axisY+8}" stroke="black" stroke-width="1" />`;
                    svg += `<text x="${xPos}" y="${axisY+25}" font-family="sans-serif" font-size="14" text-anchor="middle" fill="black">${currentPpm.toFixed(this.settings.ppmDecimals)}</text>`;
                }
                let d = ""; let started = false;
                const step = Math.max(1, Math.floor(pointsToRead / (w * 2)));
                for (let i = 0; i < pointsToRead; i += step) {
                    const x = ((viewOffsetPpm - currentPpms[i]) / viewWidthPpm) * w;
                    const y = spectrumBaseY - ((procInt[i] / maxInt) * maxDrawHeight * yScale);
                    if (x < -20 || x > w + 20) continue;
                    if (!started) { d += `M ${x} ${y} `; started = true; } else d += `L ${x} ${y} `;
                }
                svg += `<path d="${d}" stroke="${this.settings.lineColor}" stroke-width="${this.settings.lineWidth}" fill="none" stroke-linejoin="round" />`;
                svg += `</svg>`;
                triggerDownload('spectrum_publication.svg', svg, 'image/svg+xml');
            }));

            menu.addItem((item) => item.setTitle("Export as JDX").setIcon("download").onClick(() => {
                const currentPpms = getCorrectedPpms();
                const procInt = getProcessedIntensities();
                let jdx = `##TITLE=Exported Spectrum\n##JCAMP-DX=5.01\n##DATA TYPE=NMR SPECTRUM\n##ORIGINAL SCANS=1\n`;
                jdx += `##XUNITS=PPM\n##YUNITS=ARBITRARY UNITS\n`;
                jdx += `##FIRSTX=${currentPpms[0]}\n##LASTX=${currentPpms[pointsToRead-1]}\n`;
                jdx += `##NPOINTS=${pointsToRead}\n##XYDATA=(X++(Y..Y))\n`;
                for (let i = 0; i < pointsToRead; i+=5) {
                    jdx += `${currentPpms[i].toFixed(4)} `;
                    for(let j=0; j<5 && i+j < pointsToRead; j++) jdx += `${Math.round(procInt[i+j])} `;
                    jdx += `\n`;
                }
                jdx += `##END=\n`;
                triggerDownload('spectrum.jdx', jdx, 'text/plain');
            }));

            menu.showAtMouseEvent(e);
        };

        const draw = () => {
            const rect = canvasContainer.getBoundingClientRect();
            if (rect.width === 0 || rect.height === 0) return; 

            canvas.width = rect.width * window.devicePixelRatio;
            canvas.height = rect.height * window.devicePixelRatio;
            const ctx = canvas.getContext("2d");
            if (!ctx) return;
            
            ctx.scale(window.devicePixelRatio, window.devicePixelRatio);
            const w = rect.width; const h = rect.height;
            ctx.clearRect(0, 0, w, h);

            const axisY = h - 25; 
            const spectrumBaseY = axisY + baselineOffset; 
            const currentPpms = getCorrectedPpms();
            const procInt = getProcessedIntensities();
            const maxDrawHeight = (h * 0.82); 

            ctx.beginPath(); ctx.moveTo(0, axisY); ctx.lineTo(w, axisY);
            ctx.strokeStyle = "var(--background-modifier-border)"; ctx.lineWidth = 1.5; ctx.stroke();

            ctx.beginPath(); ctx.strokeStyle = this.settings.lineColor;
            ctx.lineWidth = this.settings.lineWidth; ctx.lineJoin = "round";

            const step = Math.max(1, Math.floor(pointsToRead / (w * 4)));
            let started = false;
            
            for (let i = 0; i < pointsToRead; i += step) {
                const x = ((viewOffsetPpm - currentPpms[i]) / viewWidthPpm) * w;
                const normalizedY = (procInt[i] / maxInt) * maxDrawHeight * yScale;
                const y = spectrumBaseY - normalizedY;
                if (x < -20 || x > w + 20) continue;
                if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
            }
            ctx.stroke();

            ctx.save();
            ctx.strokeStyle = this.settings.peakColor; ctx.fillStyle = this.settings.peakColor;
            ctx.lineWidth = 1.0; ctx.font = "11px sans-serif"; 
            ctx.textAlign = "left"; ctx.textBaseline = "middle";

            const sortedPeaks = [...userPeaks].sort((a, b) => b - a);
            const levelXs = Array(10).fill(-999);
            const minSpacing = 16; 
            const levelDrop = 14;

            sortedPeaks.forEach(ppm => {
                if (ppm < viewOffsetPpm - viewWidthPpm || ppm > viewOffsetPpm) return;
                const cX = ((viewOffsetPpm - ppm) / viewWidthPpm) * w;
                
                let pInt = 0; let bDiff = Infinity;
                for(let i=0; i<pointsToRead; i++) {
                    const d = Math.abs(currentPpms[i] - ppm);
                    if(d < bDiff) { bDiff = d; pInt = procInt[i]; }
                }

                let level = 0;
                for (let l = 0; l < levelXs.length; l++) {
                    if (cX - levelXs[l] > minSpacing) {
                        level = l;
                        break;
                    }
                }
                if (level >= levelXs.length) level = levelXs.length - 1; 
                levelXs[level] = cX;

                const peakY = spectrumBaseY - (pInt / maxInt) * maxDrawHeight * yScale;
                const topY = spectrumBaseY - maxDrawHeight * 0.95 + (level * levelDrop);

                ctx.beginPath(); ctx.moveTo(cX, peakY - 4); ctx.lineTo(cX, topY); ctx.stroke();
                
                ctx.save();
                ctx.translate(cX, topY - 4);
                ctx.rotate(-Math.PI / 2);
                ctx.fillText(ppm.toFixed(3), 0, 0);
                ctx.restore();
            });
            ctx.restore();

            const intColor = this.settings.integralColor;
            const multColor = this.settings.multipletColor;
            ctx.strokeStyle = intColor; ctx.fillStyle = intColor;
            ctx.lineWidth = 1.5; ctx.font = "11px sans-serif"; ctx.textAlign = "center";
            
            userIntegrals.forEach(intg => {
                if (Math.max(intg.startPpm, intg.endPpm) < viewOffsetPpm - viewWidthPpm || Math.min(intg.startPpm, intg.endPpm) > viewOffsetPpm) return;
                let runningSum = 0; ctx.beginPath(); let intStarted = false;
                for (let i = intg.lIdx; i <= intg.rIdx; i+=step) {
                    runningSum += procInt[i];
                    const x = ((viewOffsetPpm - currentPpms[i]) / viewWidthPpm) * w;
                    const y = spectrumBaseY - Math.abs((runningSum / intg.sum) * 50);
                    if (!intStarted) { ctx.moveTo(x, y); intStarted = true; } else ctx.lineTo(x, y);
                }
                ctx.stroke();
                const cX = ((viewOffsetPpm - ((intg.startPpm + intg.endPpm)/2)) / viewWidthPpm) * w;
                ctx.fillText(intg.norm.toFixed(2), cX, axisY - 8);
            });

            ctx.strokeStyle = multColor; ctx.fillStyle = multColor;
            userMultiplets.forEach(m => {
                if (Math.max(m.startPpm, m.endPpm) < viewOffsetPpm - viewWidthPpm || Math.min(m.startPpm, m.endPpm) > viewOffsetPpm) return;
                const cX = ((viewOffsetPpm - m.centerPpm) / viewWidthPpm) * w;
                const localMax = m.peaks.length > 0 ? Math.max(...m.peaks.map(p=>p.intensity)) : maxInt*0.1;
                const bracketY = spectrumBaseY - ((localMax / maxInt) * maxDrawHeight * yScale) - 15;
                const wX = Math.abs(m.startPpm - m.endPpm) / viewWidthPpm * w / 2;

                ctx.beginPath();
                ctx.moveTo(cX - wX, bracketY + 4); ctx.lineTo(cX - wX, bracketY);
                ctx.lineTo(cX + wX, bracketY); ctx.lineTo(cX + wX, bracketY + 4); ctx.stroke();

                const jStr = m.jCouplings.length > 0 ? `, ${m.jCouplings[0].toFixed(1)}` : '';
                ctx.fillText(`${m.multiplicity}${jStr}`, cX, bracketY - 6);
                
                ctx.beginPath();
                let rSum = 0, iStarted = false;
                for (let i = m.lIndex; i <= m.rIndex; i+=step) {
                    rSum += procInt[i];
                    const x = ((viewOffsetPpm - currentPpms[i]) / viewWidthPpm) * w;
                    const y = spectrumBaseY - Math.abs((rSum / m.integral) * 50);
                    if (!iStarted) { ctx.moveTo(x, y); iStarted = true; } else ctx.lineTo(x, y);
                }
                ctx.strokeStyle = intColor; ctx.stroke(); ctx.fillStyle = intColor;
                ctx.fillText(m.normalizedIntegral.toFixed(2), cX, axisY - 8);
            });

            if (isBoxDragging && boxStartX !== -1 && boxEndX !== -1) {
                ctx.fillStyle = activeMode === 'Peak' ? 'rgba(234, 179, 8, 0.15)' : 'rgba(59, 130, 246, 0.2)';
                const startX = Math.min(boxStartX, boxEndX); const bWidth = Math.abs(boxStartX - boxEndX);
                
                if (activeMode === 'Peak' && boxEndY !== -1) {
                    ctx.fillRect(startX, 0, bWidth, boxEndY);
                    ctx.beginPath(); ctx.moveTo(startX, boxEndY); ctx.lineTo(startX + bWidth, boxEndY);
                    ctx.strokeStyle = this.settings.peakColor; ctx.lineWidth = 1; ctx.stroke();
                } else {
                    ctx.fillRect(startX, 0, bWidth, h);
                    ctx.strokeStyle = 'rgba(59, 130, 246, 0.6)'; ctx.strokeRect(startX, 0, bWidth, h);
                }
            }

            ctx.fillStyle = "var(--text-normal)"; ctx.font = "11px sans-serif"; ctx.textAlign = "center";
            const ticks = Math.max(2, this.settings.numTicks);
            for (let i = 0; i < ticks; i++) {
                const fraction = i / (ticks - 1);
                const xPos = fraction * w;
                const currentPpm = viewOffsetPpm - (fraction * viewWidthPpm);
                ctx.beginPath(); ctx.moveTo(xPos, axisY); ctx.lineTo(xPos, axisY + 6);
                ctx.strokeStyle = "var(--text-muted)"; ctx.stroke();
                ctx.fillText(currentPpm.toFixed(this.settings.ppmDecimals), xPos, axisY + 20);
            }
        };

        canvasContainer.addEventListener('mouseenter', () => canvasContainer.focus());
        canvasContainer.addEventListener('keydown', (e) => {
            const k = e.key.toLowerCase();
            const s = this.settings;
            if (k === s.hotkeyPan) modeBtns['Pan'].click();
            if (k === s.hotkeyZoom) modeBtns['Zoom'].click();
            if (k === s.hotkeyIntegrate) modeBtns['Integrate'].click();
            if (k === s.hotkeyMultiplet) modeBtns['Multiplet'].click();
            if (k === s.hotkeyPeak) modeBtns['Peak'].click();
        });

        canvasContainer.addEventListener("pointerdown", (e) => {
            canvasContainer.setPointerCapture(e.pointerId);
            const rect = canvasContainer.getBoundingClientRect();
            const x = e.clientX - rect.left;
            if (activeMode === 'Pan') {
                isDragging = true; dragStartX = e.clientX; dragStartY = e.clientY;
                dragStartOffset = viewOffsetPpm; dragStartBaseline = baselineOffset;
                canvasContainer.setCssStyles({ cursor: "grabbing" });
            } else {
                isBoxDragging = true; boxStartX = x; boxEndX = x; boxEndY = e.clientY - rect.top;
            }
        });

        canvasContainer.addEventListener("pointermove", (e) => {
            const rect = canvasContainer.getBoundingClientRect();
            const x = e.clientX - rect.left;
            if (isDragging && activeMode === 'Pan') {
                const deltaX = e.clientX - dragStartX; const deltaY = e.clientY - dragStartY;
                viewOffsetPpm = dragStartOffset + (deltaX * (viewWidthPpm / rect.width));
                baselineOffset = dragStartBaseline + deltaY; 
                window.requestAnimationFrame(draw);
            } else if (isBoxDragging) {
                boxEndX = Math.max(0, Math.min(rect.width, x)); 
                boxEndY = e.clientY - rect.top;
                window.requestAnimationFrame(draw);
            }
        });

        canvasContainer.addEventListener("pointerup", (e) => {
            canvasContainer.releasePointerCapture(e.pointerId);
            if (isDragging) { 
                isDragging = false; 
                updateCursor(); 
            }
            if (isBoxDragging) {
                isBoxDragging = false;
                const rect = canvasContainer.getBoundingClientRect();
                if (Math.abs(boxStartX - boxEndX) > 5) {
                    saveStateToHistory();
                    const p1 = viewOffsetPpm - (boxStartX / rect.width) * viewWidthPpm;
                    const p2 = viewOffsetPpm - (boxEndX / rect.width) * viewWidthPpm;
                    const sPpm = Math.max(p1, p2); const ePpm = Math.min(p1, p2);
                    const currentPpms = getCorrectedPpms();
                    const procInt = getProcessedIntensities();

                    let lIdx = 0, rIdx = pointsToRead - 1;
                    for(let i=0; i<pointsToRead; i++) if (currentPpms[i] <= sPpm) { lIdx = i; break; }
                    for(let i=pointsToRead-1; i>=0; i--) if (currentPpms[i] >= ePpm) { rIdx = i; break; }
                    const minIdx = Math.min(lIdx, rIdx); const maxIdx = Math.max(lIdx, rIdx);

                    if (activeMode === 'Zoom') { viewOffsetPpm = sPpm; viewWidthPpm = sPpm - ePpm; } 
                    else if (activeMode === 'Integrate') {
                        let sum = 0; for (let i = minIdx; i <= maxIdx; i++) sum += procInt[i];
                        userIntegrals.push({ startPpm: sPpm, endPpm: ePpm, lIdx: minIdx, rIdx: maxIdx, sum, norm: 1 });
                        const ref = userIntegrals[0].sum;
                        userIntegrals.forEach(i => i.norm = Math.abs(i.sum / ref));
                    } 
                    else if (activeMode === 'Multiplet') {
                        let sum = 0; for (let i = minIdx; i <= maxIdx; i++) sum += procInt[i];
                        
                        const regPeaks: { ppm: number; intensity: number; index: number }[] = [];
                        userPeaks.filter(p => p <= sPpm && p >= ePpm).forEach(ppm => {
                            let idx = 0; let bestDiff = Infinity;
                            for(let i=minIdx; i<=maxIdx; i++) {
                                const d = Math.abs(currentPpms[i] - ppm);
                                if(d < bestDiff) { bestDiff = d; idx = i; }
                            }
                            regPeaks.push({ ppm, intensity: procInt[idx], index: idx });
                        });

                        if (regPeaks.length === 0) {
                            let localMax = 0;
                            for(let i=minIdx; i<=maxIdx; i++) if(procInt[i] > localMax) localMax = procInt[i];
                            const localThreshold = localMax * 0.05; 
                            for(let i=minIdx; i<=maxIdx; i++) {
                                if (procInt[i] > localThreshold && procInt[i] > procInt[i-1] && procInt[i] > procInt[i+1]) {
                                    regPeaks.push({ ppm: currentPpms[i], intensity: procInt[i], index: i });
                                }
                            }
                        }

                        regPeaks.sort((a,b) => b.ppm - a.ppm);

                        if (regPeaks.length > 0) {
                            const center = regPeaks.reduce((s, p) => s + p.ppm, 0) / regPeaks.length;
                            let mult = 'm'; let J: number[] = [];
                            if (regPeaks.length === 1) mult = 's';
                            if (regPeaks.length === 2) { mult = 'd'; J = [Math.abs(regPeaks[0].ppm - regPeaks[1].ppm) * sf]; }
                            if (regPeaks.length === 3) { mult = 't'; J = [Math.abs(regPeaks[0].ppm - regPeaks[2].ppm) / 2 * sf]; } 
                            if (regPeaks.length === 4) { mult = 'q'; J = [Math.abs(regPeaks[0].ppm - regPeaks[3].ppm) / 3 * sf]; }

                            userMultiplets.push({ startPpm: sPpm, endPpm: ePpm, peaks: regPeaks, centerPpm: center, multiplicity: mult, jCouplings: J, integral: sum, normalizedIntegral: 1, lIndex: minIdx, rIndex: maxIdx });
                            const ref = userMultiplets[0].integral;
                            userMultiplets.forEach(m => m.normalizedIntegral = Math.abs(m.integral / ref));
                        }
                    }
                    else if (activeMode === 'Peak') {
                        const maxDrawHeight = (rect.height * 0.82);
                        const spectrumBaseY = (rect.height - 25) + baselineOffset;
                        const thresholdIntensity = Math.max(0, (spectrumBaseY - boxEndY) * maxInt / (maxDrawHeight * yScale));
                        
                        const newPeaks: number[] = [];
                        for (let i = minIdx; i <= maxIdx; i++) {
                            if (procInt[i] >= thresholdIntensity && procInt[i] > procInt[i-1] && procInt[i] > procInt[i+1]) {
                                newPeaks.push(currentPpms[i]);
                            }
                        }
                        userPeaks = userPeaks.filter(p => p > sPpm || p < ePpm);
                        userPeaks.push(...newPeaks);
                    }
                }
                boxStartX = -1; boxEndX = -1; boxEndY = -1; window.requestAnimationFrame(draw);
            }
        });

        canvasContainer.addEventListener("wheel", (e) => {
            e.preventDefault();
            const rect = canvasContainer.getBoundingClientRect();
            if (e.shiftKey || e.ctrlKey || e.metaKey) {
                const mouseX = e.clientX - rect.left;
                const zoomFactor = (e.deltaY < 0) ? 0.8 : 1.25;
                const mousePpm = viewOffsetPpm - (mouseX / rect.width) * viewWidthPpm;
                viewWidthPpm *= zoomFactor;
                viewOffsetPpm = mousePpm + (mouseX / rect.width) * viewWidthPpm;
            } else { yScale *= (e.deltaY < 0) ? 1.2 : 0.8; }
            window.requestAnimationFrame(draw);
        });

        const resizeObserver = new ResizeObserver(() => window.requestAnimationFrame(draw));
        resizeObserver.observe(canvasContainer);
        window.setTimeout(draw, 100);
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

    constructor(leaf: WorkspaceLeaf, plugin: ChemSpecPlugin) {
        super(leaf);
        this.plugin = plugin;
    }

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

    constructor(leaf: WorkspaceLeaf, plugin: ChemSpecPlugin) {
        super(leaf);
        this.plugin = plugin;
    }

    getViewType() { return VIEW_TYPE_CHEMSPEC_APP; }
    getDisplayText() { return "ChemSpec Viewer"; }
    getIcon() { return "activity"; }

    async onOpen() {
        const container = this.containerEl.children[1];
        container.empty();

        const searchContainer = container.createDiv();
        searchContainer.setCssStyles({ padding: "15px 20px", display: "flex", gap: "10px", alignItems: "center" });

        const input = searchContainer.createEl("input", { type: "text", placeholder: "Enter path or drag folder/file here" });
        input.setCssStyles({ flexGrow: "1" });

        const btn = searchContainer.createEl("button", { text: "Load Spectrum" });
        const spectrumContainer = container.createDiv();
        spectrumContainer.setCssStyles({
            flexGrow: "1", display: "flex", flexDirection: "column",
            height: "calc(100% - 65px)", padding: "0 20px 20px 20px"
        });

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
                    status.setText(msg);
                    status.setCssStyles({ color: "var(--text-error)" });
                }
            })();
        };

        btn.onclick = () => loadSpectrum(input.value);
        input.addEventListener("keydown", (e) => { if (e.key === "Enter") loadSpectrum(input.value); });

        spectrumContainer.addEventListener("dragover", (e) => { e.preventDefault(); });
        spectrumContainer.addEventListener("drop", (e) => {
            e.preventDefault();
            const fileRef = e.dataTransfer?.getData("text/plain") || e.dataTransfer?.getData("application/vnd.obsidian.file-path");
            if (fileRef) {
                let cleanPath = fileRef;
                if (cleanPath.includes('obsidian://')) {
                    try {
                        const url = new URL(cleanPath);
                        const f = url.searchParams.get('file');
                        if (f) cleanPath = decodeURIComponent(f);
                    } catch { /* ignore */ }
                }
                input.value = cleanPath;
                loadSpectrum(cleanPath);
            } else {
                new Notice("Drag a folder or file directly from the Obsidian file explorer tree.");
            }
        });
    }
}

class ChemSpecSettingTab extends PluginSettingTab {
    plugin: ChemSpecPlugin;

    constructor(app: App, plugin: ChemSpecPlugin) {
        super(app, plugin);
        this.plugin = plugin;
    }

    public getSettingDefinitions() {
        return []; 
    }

    display(): void {
        const { containerEl } = this;
        containerEl.empty();

        new Setting(containerEl)
            .setName('Default save folder')
            .setDesc('Folder where .nmr files save. Leave empty to save next to the original file.')
            .addText(text => text.setValue(this.plugin.settings.saveFolder).onChange(v => { this.plugin.settings.saveFolder = v; void this.plugin.saveSettings(); }));

        new Setting(containerEl)
            .setName('Spectrum line color')
            .addText(text => text.setValue(this.plugin.settings.lineColor).onChange(v => { this.plugin.settings.lineColor = v; void this.plugin.saveSettings(); }));

        new Setting(containerEl)
            .setName('Integral curve color')
            .addText(text => text.setValue(this.plugin.settings.integralColor).onChange(v => { this.plugin.settings.integralColor = v; void this.plugin.saveSettings(); }));

        new Setting(containerEl)
            .setName('Multiplet bracket color')
            .addText(text => text.setValue(this.plugin.settings.multipletColor).onChange(v => { this.plugin.settings.multipletColor = v; void this.plugin.saveSettings(); }));

        new Setting(containerEl)
            .setName('Peak picking color')
            .addText(text => text.setValue(this.plugin.settings.peakColor).onChange(v => { this.plugin.settings.peakColor = v; void this.plugin.saveSettings(); }));

        new Setting(containerEl)
            .setName('Viewer height (px)')
            .setDesc('Default height for the NMR viewer panel')
            .addText(text => text.setValue(this.plugin.settings.canvasHeight.toString()).onChange(v => { 
                const num = parseInt(v); this.plugin.settings.canvasHeight = isNaN(num) ? 450 : num; void this.plugin.saveSettings(); 
            }));

        new Setting(containerEl).setName('Custom hotkeys').setHeading();
        new Setting(containerEl).setName('Pan mode key').addText(text => text.setValue(this.plugin.settings.hotkeyPan).onChange(v => { this.plugin.settings.hotkeyPan = v.toLowerCase(); void this.plugin.saveSettings(); }));
        new Setting(containerEl).setName('Zoom mode key').addText(text => text.setValue(this.plugin.settings.hotkeyZoom).onChange(v => { this.plugin.settings.hotkeyZoom = v.toLowerCase(); void this.plugin.saveSettings(); }));
        new Setting(containerEl).setName('Integrate mode key').addText(text => text.setValue(this.plugin.settings.hotkeyIntegrate).onChange(v => { this.plugin.settings.hotkeyIntegrate = v.toLowerCase(); void this.plugin.saveSettings(); }));
        new Setting(containerEl).setName('Multiplet mode key').addText(text => text.setValue(this.plugin.settings.hotkeyMultiplet).onChange(v => { this.plugin.settings.hotkeyMultiplet = v.toLowerCase(); void this.plugin.saveSettings(); }));
        new Setting(containerEl).setName('Peak mode key').addText(text => text.setValue(this.plugin.settings.hotkeyPeak).onChange(v => { this.plugin.settings.hotkeyPeak = v.toLowerCase(); void this.plugin.saveSettings(); }));
    }
}