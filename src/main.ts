import { FileView, MarkdownPostProcessorContext, MarkdownRenderChild, Notice, Plugin, TFile, TFolder, WorkspaceLeaf, normalizePath } from 'obsidian';
import { hrmsBlock, predictIrBlock, predictMsBlock, predictNmrBlock, tlcBlock } from './blocks';
import { ChemSpecSettings, SpecDoc } from './types';
import { DEFAULT_SETTINGS, ChemSpecSettingTab, OLD_COLORS } from './settings';
import { FileSource, VaultSource, joinPath } from './source';
import { LoadOptions, loadDocuments, newId, serializeDoc, simulateFromText, splitPage } from './docio';
import { processDoc } from './processing';
import { CardOptions, SpectrumCard } from './embed';
import { VIEW_TYPE_WORKSPACE, WorkspaceView } from './workspace';
import { OpenSpectrumModal, promptModal } from './modals';
import { isHoseTable, setHoseTable } from './chem/hose';
import { inflate } from './mnova';
import { AutoWatcher } from './autowatch';

const VIEW_TYPE_FILE = 'chemspec-file-view';
type Settings = ChemSpecSettings & { recentFiles: string[] };

export default class ChemSpecPlugin extends Plugin {
    settings!: Settings;
    private observer: MutationObserver | null = null;
    private vault!: VaultSource;
    watcher!: AutoWatcher;
    shiftTableName = '';

    async onload() {
        await this.loadSettings();
        this.vault = new VaultSource(this.app.vault.adapter);
        this.watcher = new AutoWatcher(this);
        this.addSettingTab(new ChemSpecSettingTab(this.app, this));

        this.registerView(VIEW_TYPE_WORKSPACE, (leaf) => new WorkspaceView(leaf, this));
        this.registerView(VIEW_TYPE_FILE, (leaf) => new ChemSpecFileView(leaf, this));
        this.addRibbonIcon('activity', 'Open ChemSpec workspace', () => void this.openWorkspace());

        this.addCommand({ id: 'open-workspace', name: 'Open workspace', callback: () => void this.openWorkspace() });
        this.addCommand({ id: 'open-spectrum', name: 'Open spectrum from vault…', callback: () => new OpenSpectrumModal(this.app, (p) => void this.openWorkspace().then((ws) => ws.openPath(p))).open() });
        this.addCommand({ id: 'open-from-computer', name: 'Open spectrum file from computer…', callback: () => void this.openWorkspace().then((ws) => ws.openFromComputer(false)) });

        this.addCommand({ id: 'process-new', name: 'Process new datasets in watched folders now', callback: () => void this.watcher.processAll(false) });
        this.addCommand({ id: 'process-all', name: 'Process all datasets in watched folders (re-run)', callback: () => void this.watcher.processAll(true) });
        this.addCommand({ id: 'toggle-auto', name: 'Toggle automatic processing of new datasets', callback: async () => { this.settings.autoProcess = !this.settings.autoProcess; if (this.settings.autoProcess && !this.settings.autoBaselineDone) await this.watcher.baseline(); await this.saveSettings(); new Notice(`ChemSpec auto-processing ${this.settings.autoProcess ? 'ON for ' + this.settings.autoWatchFolders : 'OFF'}`); } });
        this.app.workspace.onLayoutReady(() => this.watcher.start());
        this.app.workspace.onLayoutReady(() => void this.loadShiftTable());
        this.addCommand({ id: 'load-shift-table', name: 'Reload 13C shift table', callback: () => void this.loadShiftTable(true) });

        const exts = this.extList(this.settings.supportedExtensions);
        try { this.registerExtensions(exts, VIEW_TYPE_FILE); }
        catch (err) { console.error('ChemSpec: could not register some file extensions (another plugin may use them).', err); }

        this.registerEvent(this.app.workspace.on('file-menu', (menu, file) => {
            const isData = file instanceof TFile ? this.extList(this.settings.embedExtensions + ',' + this.settings.supportedExtensions).includes(file.extension.toLowerCase()) : true;
            if (!isData) return;
            menu.addItem((i) => i.setTitle('Open in ChemSpec').setIcon('activity').onClick(() => void this.openWorkspace().then((ws) => ws.openPath(file.path))));
            menu.addItem((i) => i.setTitle('ChemSpec: process & write report').setIcon('wand-2').onClick(async () => {
                if (file instanceof TFile) { await this.watcher.processOne(file.path, true); return; }
                const ds = await this.watcher.datasets(file.path);
                if (!ds.length) { new Notice('No NMR dataset found in this folder.'); return; }
                for (const d of ds) await this.watcher.processOne(d, true);
            }));
        }));

        // ![[embeds]] – reading view and live preview
        this.registerMarkdownPostProcessor((el) => { el.querySelectorAll('.internal-embed').forEach((e) => this.checkEmbed(e as HTMLElement)); });
        this.app.workspace.onLayoutReady(() => {
            this.observer = new MutationObserver((muts) => {
                for (const m of muts) m.addedNodes.forEach((n) => {
                    if (n.nodeType !== Node.ELEMENT_NODE) return;
                    const el = n as HTMLElement;
                    if (el.classList?.contains('internal-embed')) this.checkEmbed(el);
                    el.querySelectorAll?.('.internal-embed').forEach((e) => this.checkEmbed(e as HTMLElement));
                });
            });
            this.observer.observe(activeDocument.body, { childList: true, subtree: true });
            activeDocument.querySelectorAll('.internal-embed').forEach((e) => this.checkEmbed(e as HTMLElement));
        });

        // ```nmr  one dataset per line; options: overlay|stack, range: a, b, height: px, labels: off
        this.registerMarkdownCodeBlockProcessor('nmr', (source, el, ctx) => {
            const opts: CardOptions = {}; const paths: string[] = []; let combine = false;
            let structure = '', predict = false, assign = false;
            for (const raw of source.split('\n')) {
                const l = raw.trim(); if (!l || l.startsWith('#') || l.startsWith('//')) continue;
                const sk = l.match(/^(smiles|structure|mol|predict|assign)\s*:\s*(.+)$/i);
                if (sk) { const k = sk[1].toLowerCase(); if (k === 'predict') predict = !/no|off|false/i.test(sk[2]); else if (k === 'assign') assign = !/no|off|false/i.test(sk[2]); else structure = sk[2].trim(); continue; }
                const kv = l.match(/^(range|height|mode|labels)\s*:\s*(.+)$/i);
                if (kv) {
                    const k = kv[1].toLowerCase(), val = kv[2].trim();
                    if (k === 'range') { const r = val.split(/[,\s]+/).map(parseFloat); if (r.length >= 2 && !r.some(isNaN)) opts.range = [r[0], r[1]]; }
                    else if (k === 'height') opts.height = parseInt(val) || undefined;
                    else if (k === 'mode') { combine = true; opts.stack = /overlay|super/i.test(val) ? 'overlay' : 'stack'; }
                    else if (k === 'labels') opts.labels = !/off|false|no/i.test(val);
                    continue;
                }
                if (/^(overlay|stack)$/i.test(l)) { combine = true; opts.stack = /overlay/i.test(l) ? 'overlay' : 'stack'; continue; }
                paths.push(l.replace(/^!?\[\[|\]\]$/g, ''));
            }
            if (!paths.length) return;
            const groups = combine ? [paths] : paths.map((p) => [p]);
            for (const g of groups) {
                const card = new SpectrumCard(el, this, opts);
                ctx.addChild(new CardChild(card));
                void card.load(async () => (await Promise.all(g.map((p) => this.loadDocs(this.resolve(p, ctx.sourcePath))))).flat()).then(async () => {
                    if (!structure || !card.viewer) return;
                    let t = structure;
                    if (/\.(mol|sdf|smi|smiles|chemedit|ket)$/i.test(t)) { const f = this.app.metadataCache.getFirstLinkpathDest(t.replace(/^\[\[|\]\]$/g, ''), ctx.sourcePath); if (f) { t = await this.app.vault.read(f); if (f.extension === 'sdf') t = t.split('$$$$')[0]; if (/smi/.test(f.extension)) t = t.trim().split(/\s+/)[0]; } }
                    await card.attachStructure(t, undefined, { predict, assign });
                });
            }
        });

        // prediction, HRMS and TLC blocks
        const reg = (lang: string, fn: (src: string, el: HTMLElement, ctx: MarkdownPostProcessorContext) => void) => {
            try { this.registerMarkdownCodeBlockProcessor(lang, fn); } catch { console.warn(`ChemSpec: \`\`\`${lang} is already handled by another plugin.`); }
        };
        const child = (ctx: MarkdownPostProcessorContext) => (c: SpectrumCard) => ctx.addChild(new CardChild(c));
        reg('predict-nmr', (src, el, ctx) => predictNmrBlock(this, src, el, ctx, child(ctx)));
        reg('predict-ir', (src, el, ctx) => predictIrBlock(this, src, el, ctx, child(ctx)));
        reg('predict-ms', (src, el, ctx) => predictMsBlock(this, src, el, ctx, child(ctx)));
        reg('hrms', (src, el, ctx) => hrmsBlock(this, src, el, ctx));
        reg('tlc', (src, el) => tlcBlock(src, el));

        // ```pubnmr  ACS-style text → simulated spectrum with multiplets
        this.registerMarkdownCodeBlockProcessor('pubnmr', (source, el, ctx) => {
            const card = new SpectrumCard(el, this);
            ctx.addChild(new CardChild(card));
            void card.load(async () => { const d = simulateFromText(source.trim(), this.settings); d.spec.source = 'pubnmr'; return [d]; });
        });
    }

    onunload() { this.observer?.disconnect(); }

    extList(s: string) { return s.split(',').map((e) => e.trim().toLowerCase().replace(/^\./, '')).filter((e) => e); }

    resolvePath(p: string, from: string) { return this.resolve(p, from); }

    private resolve(p: string, from: string): string {
        const { file, page } = splitPage(p); if (page) return `${this.resolve(file, from)}#${page}`;
        const n = normalizePath(p);
        if (this.app.vault.getAbstractFileByPath(n)) return n;
        const f = this.app.metadataCache.getFirstLinkpathDest(p, from);
        return f ? f.path : n;
    }

    private checkEmbed(embed: HTMLElement) {
        const src = embed.getAttribute('src');
        if (!src || embed.hasAttribute('data-chemspec')) return;
        const file = this.app.metadataCache.getFirstLinkpathDest(src.split('#')[0], '');
        if (!file || !this.extList(this.settings.embedExtensions).includes(file.extension.toLowerCase())) return;
        embed.setAttribute('data-chemspec', '1');
        embed.empty(); embed.addClass('cs-embed');
        const card = new SpectrumCard(embed, this);
        const page = src.match(/#(\d+)$/)?.[1];
        window.requestAnimationFrame(() => void card.load(() => this.loadDocs(file.path + (page ? `#${page}` : ''))));
    }

    // ── documents ──────────────────────────────────────
    private loadOptions(): LoadOptions {
        return {
            settings: this.settings,
            saveDir: async (base, sourceDir) => joinPath(this.settings.saveFolder ? normalizePath(this.settings.saveFolder) : sourceDir, `${base}_processed.nmr`),
            vaultFolders: () => this.app.vault.getAllLoadedFiles().filter((f) => f instanceof TFolder).map((f) => f.path),
        };
    }
    /** Every spectrum in a file; "file.jdx#2" gives only the second. */
    async loadDocs(path: string, src?: FileSource): Promise<SpecDoc[]> { return loadDocuments(src || this.vault, path, this.loadOptions()); }
    async loadDoc(path: string, src?: FileSource): Promise<SpecDoc> { return (await this.loadDocs(path, src))[0]; }

    async saveDoc(doc: SpecDoc) {
        const target = normalizePath(doc.saveTarget);
        const dir = target.includes('/') ? target.substring(0, target.lastIndexOf('/')) : '';
        if (dir && !(await this.app.vault.adapter.exists(dir))) await this.app.vault.adapter.mkdir(dir);
        await this.app.vault.adapter.write(target, serializeDoc(doc));
        doc.dirty = false;
        if (!doc.spec.source || doc.spec.source === 'pubnmr') doc.spec.source = target;
        this.addRecent(target);
        new Notice(`Saved ${target}`);
    }

    prompt(title: string, value: string) { return promptModal(this.app, title, value); }

    addRecent(p: string) {
        const r = this.settings.recentFiles.filter((x) => x !== p); r.unshift(p);
        this.settings.recentFiles = r.slice(0, 12); void this.saveSettings();
    }

    openSettings() {
        const s = (this.app as unknown as { setting?: { open(): void; openTabById(id: string): void } }).setting;
        s?.open(); s?.openTabById(this.manifest.id);
    }

    async openWorkspace(): Promise<WorkspaceView> {
        const { workspace } = this.app;
        let leaf: WorkspaceLeaf | null = workspace.getLeavesOfType(VIEW_TYPE_WORKSPACE)[0] || null;
        if (!leaf) { leaf = workspace.getLeaf('tab'); await leaf.setViewState({ type: VIEW_TYPE_WORKSPACE, active: true }); }
        await workspace.revealLeaf(leaf);
        workspace.setActiveLeaf(leaf, { focus: true });
        return leaf.view as WorkspaceView;
    }

    async openInWorkspace(docs: SpecDoc[]) {
        const ws = await this.openWorkspace();
        let first: SpecDoc | null = null;
        for (const [k, d] of docs.entries()) {
            const vaultPath = d.spec.source && d.spec.source !== 'pubnmr' && !d.spec.source.startsWith('local:') ? (d.saveTarget && !d.dirty && d.saveTarget.endsWith('.nmr') && (await this.app.vault.adapter.exists(d.saveTarget)) ? d.saveTarget : d.spec.source) : '';
            if (vaultPath && !d.dirty) { const o = await ws.openPath(vaultPath, k > 0); if (!first) first = o; continue; }
            const c: SpecDoc = { ...d, id: newId(), proc: { ...d.proc }, ann: JSON.parse(JSON.stringify(d.ann)) as SpecDoc['ann'], cache: {}, view: d.view ? { ...d.view } : undefined };
            processDoc(c); ws.addDoc(c, k > 0); if (!first) first = c;
        }
    }

    /** Load the optional 13C environment table from the vault. */
    async loadShiftTable(notify = false) {
        setHoseTable(null); this.shiftTableName = '';
        // the settings path first, then the plugin's own folder
        const candidates = [this.settings.shiftTablePath, this.manifest.dir ? `${this.manifest.dir}/chemspec-hose-13c.json.gz` : '']
            .filter((p): p is string => !!p).map((p) => normalizePath(p));
        let path = '';
        for (const c of candidates) if (await this.app.vault.adapter.exists(c)) { path = c; break; }
        if (!path) { if (notify) new Notice(`ChemSpec: no shift table found (${candidates.join(' or ') || 'no path set'}).`); return; }
        try {
            let bytes: Uint8Array = new Uint8Array(await this.app.vault.adapter.readBinary(path));
            if (/\.gz$/i.test(path)) { const out = await inflate(bytes, 'gzip', 256 << 20); if (!out) throw new Error('could not decompress'); bytes = out; }
            const t: unknown = JSON.parse(new TextDecoder().decode(bytes));
            if (!isHoseTable(t)) throw new Error('not a ChemSpec shift table');
            setHoseTable(t); this.shiftTableName = t.source;
            if (notify) new Notice(`ChemSpec: 13C shift table loaded (${t.source}).`);
        } catch (e) { new Notice(`ChemSpec: shift table not loaded: ${e instanceof Error ? e.message : String(e)}`); }
    }

    shiftTableInfo(): string { return this.shiftTableName ? `Loaded: ${this.shiftTableName}.` : 'Not loaded.'; }

    async loadSettings() {
        const saved: unknown = await this.loadData();
        const parsed = typeof saved === 'object' && saved !== null ? (saved as Partial<Settings>) : {};
        this.settings = Object.assign({}, DEFAULT_SETTINGS, parsed);
        if (!Array.isArray(this.settings.recentFiles)) this.settings.recentFiles = [];
        if (!Array.isArray(this.settings.autoSeen)) this.settings.autoSeen = [];
        // migrate saved extension lists (added .mnova / .nmredata in 1.4)
        if ((this.settings.settingsVersion || 0) < 3) {
            for (const k of ['supportedExtensions', 'embedExtensions'] as const) {
                const l = this.extList(this.settings[k]);
                for (const e of ['mnova', 'nmredata']) if (!l.includes(e)) l.push(e);
                this.settings[k] = l.join(', ');
            }
            this.settings.settingsVersion = 3;
        }
        // calmer default colours in 1.3; colours chosen by the user are kept
        if (this.settings.settingsVersion < 4) {
            const c = [this.settings.lineColor, this.settings.integralColor, this.settings.multipletColor, this.settings.peakColor].map((q) => q.toLowerCase());
            if (OLD_COLORS.some((o) => o.every((v, i) => v === c[i]))) {
                for (const k of ['lineColor', 'integralColor', 'multipletColor', 'peakColor'] as const) this.settings[k] = DEFAULT_SETTINGS[k];
                if (this.settings.lineWidth === 1.1 || this.settings.lineWidth === 1.2) this.settings.lineWidth = DEFAULT_SETTINGS.lineWidth;
            }
            this.settings.settingsVersion = 4; await this.saveSettings();
        }
    }
    async saveSettings() { await this.saveData(this.settings); }
}

class CardChild extends MarkdownRenderChild {
    constructor(private card: SpectrumCard) { super(card.el); }
    onunload() { this.card.destroy(); }
}

class ChemSpecFileView extends FileView {
    private card: SpectrumCard | null = null;
    constructor(leaf: WorkspaceLeaf, private plugin: ChemSpecPlugin) { super(leaf); }
    getViewType() { return VIEW_TYPE_FILE; }
    getDisplayText() { return this.file ? this.file.name : 'ChemSpec'; }
    getIcon() { return 'activity'; }
    async onLoadFile(file: TFile) {
        this.card?.destroy();
        this.contentEl.empty(); this.contentEl.addClass('cs-fileview');
        this.card = new SpectrumCard(this.contentEl, this.plugin, { height: 'fill' });
        await this.card.load(() => this.plugin.loadDocs(file.path));
    }
    async onUnloadFile() { this.card?.destroy(); this.card = null; }
}
