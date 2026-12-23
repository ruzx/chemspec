// ─────────────────────────────────────────────────────────────
//  ChemSpec workspace – desktop-style analysis application
// ─────────────────────────────────────────────────────────────
import { ItemView, Menu, Notice, Platform, Scope, ViewStateResult, WorkspaceLeaf, setIcon } from 'obsidian';
import type ChemSpecPlugin from './main';
import { KIND_LABEL, nmrLabel, SOLVENTS, SpecDoc } from './types';
import { Tool, TOOL_INFO, Viewer, CursorInfo } from './viewer';
import { OVERLAY_COLORS, isNMR } from './scene';
import { integralValues, nmrReport, peakReport, peaksCSV, splitPage, toCSV, toJcamp } from './docio';
import { signalHint } from './reference';
import { parseFormula } from './chem/mol';
const parseFormulaSafe = (f: string) => parseFormula(f);
import { HelpModal, OpenSpectrumModal, StructureFileModal } from './modals';
import { chromAutoIntegrate, ensureMol, hrmsCheck, makeStructure, patternDoc, standalonePrediction } from './analysis';
import { avgMass, composition, dbe, exactMass, hillFormula, looksLikeSmiles } from './chem/mol';
import { ADDUCTS, adductByName } from './chem/mass';
import { chemEdit, editStructure } from './chem/chemedit';
import { SvgPainter, makeTheme } from './scene';
import { drawStructure } from './structdraw';
import { newDoc } from './docio';
import { LocalSource } from './source';
import { valueAt } from './processing';

export const VIEW_TYPE_WORKSPACE = 'chemspec-standalone-view';

type RightTab = 'proc' | 'signals' | 'structure' | 'info';
interface WsState { files?: string[]; active?: string; }
interface Btn { icon: string; title: string; label?: string; cls?: string; run: (e: HTMLElement) => void; on?: () => boolean; enabled?: () => boolean; }

export function download(name: string, data: BlobPart, type: string) {
    const url = URL.createObjectURL(new Blob([data], { type }));
    const a = activeDocument.body.createEl('a', { href: url }); a.download = name; a.click(); a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export const safeName = (s: string) => s.replace(/[\\/:*?"<>|]+/g, '_').replace(/\s+/g, '_').substring(0, 80) || 'spectrum';

export class WorkspaceView extends ItemView {
    docs: SpecDoc[] = [];
    active: SpecDoc | null = null;
    overlay = new Set<string>();
    viewer!: Viewer;
    private rightTab: RightTab = 'signals';
    private closed = new Set<string>(['Peaks', 'Integrals', 'Peak shape and transform']);
    private showLeft = !Platform.isMobile;
    private showRight = !Platform.isMobile;
    private narrow = false;
    private sizer: ResizeObserver | null = null;
    private root!: HTMLElement;
    private toolbar!: HTMLElement;
    private left!: HTMLElement;
    private docList!: HTMLElement;
    private stackBtn!: HTMLElement;
    private right!: HTMLElement;
    private rightBody!: HTMLElement;
    private center!: HTMLElement;
    private docBar!: HTMLElement;
    private empty!: HTMLElement;
    private status!: { tool: HTMLElement; cur: HTMLElement; range: HTMLElement; mod: HTMLElement };
    private btnRefresh: (() => void)[] = [];
    private pendingState: WsState | null = null;

    constructor(leaf: WorkspaceLeaf, private plugin: ChemSpecPlugin) { super(leaf); }
    getViewType() { return VIEW_TYPE_WORKSPACE; }
    getDisplayText() { return this.active ? `ChemSpec – ${this.active.spec.title}` : 'ChemSpec'; }
    getIcon() { return 'activity'; }

    getState(): Record<string, unknown> {
        const files = this.docs.map((d) => d.spec.source).filter((p) => p && !p.startsWith('local:') && p !== 'pubnmr');
        return { files, active: this.active?.spec.source };
    }

    async setState(state: unknown, result: ViewStateResult) {
        const s = (state || {}) as WsState;
        if (s.files && s.files.length && !this.docs.length) {
            if (!this.viewer) this.pendingState = s; else await this.restore(s);
        }
        await super.setState(state, result);
    }

    private async restore(s: WsState) {
        // read a file with several spectra once, then keep the ones that were open
        const want = new Map<string, Set<string>>();
        for (const f of s.files || []) { const k = splitPage(f).file; if (!want.has(k)) want.set(k, new Set()); want.get(k)?.add(f); }
        for (const [file, set] of want) {
            const docs = await this.plugin.loadDocs(set.size > 1 ? file : [...set][0]).catch(() => [] as SpecDoc[]);
            for (const d of docs) if (docs.length === 1 || set.has(d.spec.source)) this.addDoc(d);
        }
        const act = this.docs.find((d) => d.spec.source === s.active); if (act) this.activate(act);
    }

    // ── layout ─────────────────────────────────────────
    async onOpen() {
        const host = this.containerEl.children[1] as HTMLElement;
        host.empty(); host.addClass('cs-host');
        this.root = host.createDiv({ cls: 'cs-app' });
        this.toolbar = this.root.createDiv({ cls: 'cs-toolbar' });
        const body = this.root.createDiv({ cls: 'cs-body' });
        this.left = body.createDiv({ cls: 'cs-side cs-left' });
        const lh = this.left.createDiv({ cls: 'cs-side-head' });
        lh.createSpan({ text: 'Spectra' });
        lh.createDiv({ cls: 'cs-menu-spacer' });
        this.stackBtn = lh.createDiv({ cls: 'cs-icon-btn', attr: { 'aria-label': 'Show all together' } }); setIcon(this.stackBtn, 'layers');
        this.stackBtn.onclick = () => this.toggleAll();
        const add = lh.createDiv({ cls: 'cs-icon-btn', attr: { 'aria-label': 'Open spectrum' } }); setIcon(add, 'plus');
        add.onclick = () => this.openFromVault();
        this.docList = this.left.createDiv({ cls: 'cs-doclist' });

        this.center = body.createDiv({ cls: 'cs-center' });
        this.docBar = this.center.createDiv({ cls: 'cs-docbar' });
        const plotWrap = this.center.createDiv({ cls: 'cs-plotwrap' });
        this.viewer = new Viewer(plotWrap, {
            settings: this.plugin.settings,
            prompt: (t, v) => this.plugin.prompt(t, v),
            onChange: (w) => this.onViewerChange(w),
            onCursor: (i) => this.onCursor(i),
            editStructure: () => void this.drawStructure(),
            onAssign: () => { this.rightTab = 'structure'; this.refresh(); },
            extraMenu: (m) => { m.addSeparator(); this.reportItems(m); },
        });
        this.empty = plotWrap.createDiv({ cls: 'cs-welcome' });
        this.buildWelcome();

        this.right = body.createDiv({ cls: 'cs-side cs-right' });
        const tabs = this.right.createDiv({ cls: 'cs-tabs' });
        const defs: [RightTab, string][] = [['signals', 'Signals'], ['proc', 'Process'], ['structure', 'Structure'], ['info', 'Info']];
        for (const [id, label] of defs) {
            const t = tabs.createDiv({ cls: 'cs-tab', attr: { 'aria-label': label, 'data-tab': id } });
            t.createSpan({ cls: 'cs-tab-label', text: label });
            t.onclick = () => { this.rightTab = id; this.renderRight(); };
        }
        this.rightBody = this.right.createDiv({ cls: 'cs-panel' });

        const sb = this.root.createDiv({ cls: 'cs-statusbar' });
        this.status = { tool: sb.createDiv({ cls: 'cs-sb-tool' }), cur: sb.createDiv({ cls: 'cs-sb-cur' }), range: sb.createDiv({ cls: 'cs-sb-range' }), mod: sb.createDiv({ cls: 'cs-sb-mod' }) };

        this.buildToolbar();
        this.bindDrop(this.root, plotWrap);
        this.root.addEventListener('paste', (e) => {
            const t = e.target as HTMLElement | null;
            if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
            const txt = e.clipboardData?.getData('text/plain') || '';
            if (/V2000|V3000/.test(txt) || looksLikeSmiles(txt)) { e.preventDefault(); void this.attachStructure(txt); }
        });
        this.scope = new Scope(this.app.scope);
        this.scope.register(['Mod'], 's', (e) => { e.preventDefault(); void this.save(); return false; });
        this.scope.register(['Mod'], 'o', (e) => { e.preventDefault(); this.openFromVault(); return false; });
        // in a narrow pane the side panels lie over the plot, so they start closed
        this.sizer = new ResizeObserver(() => {
            const w = this.root.clientWidth; if (!w || (w < 860) === this.narrow) return;
            this.narrow = w < 860; this.root.toggleClass('is-narrow', this.narrow);
            this.showLeft = this.showRight = !this.narrow; this.refresh();
        });
        this.sizer.observe(this.root);
        this.refresh();
        if (this.pendingState) { const s = this.pendingState; this.pendingState = null; await this.restore(s); }
    }

    async onClose() { this.sizer?.disconnect(); this.viewer?.destroy(); }

    private buildWelcome() {
        const w = this.empty; w.empty();
        const card = w.createDiv({ cls: 'cs-welcome-card' });
        card.createEl('h2', { text: 'Open a spectrum' });
        card.createDiv({ cls: 'cs-muted', text: 'Drop a file or a Bruker folder here, or choose one.' });
        const row = card.createDiv({ cls: 'cs-welcome-actions' });
        const b = (icon: string, text: string, fn: () => void, cta = false) => { const e = row.createEl('button', { cls: cta ? 'mod-cta' : '' }); setIcon(e.createSpan(), icon); e.createSpan({ text }); e.onclick = fn; };
        b('folder-open', 'From vault', () => this.openFromVault(), true);
        b('upload', 'File from computer', () => this.openFromComputer(false));
        if (!Platform.isMobile) b('folder-input', 'Bruker or Varian folder', () => this.openFromComputer(true));
        const rec = this.plugin.settings.recentFiles.filter((p) => !!this.app.vault.getAbstractFileByPath(splitPage(p).file));
        if (rec.length) {
            card.createDiv({ cls: 'cs-recent-head', text: 'Recent' });
            const ul = card.createDiv({ cls: 'cs-recent' });
            for (const p of rec.slice(0, 6)) { const it = ul.createDiv({ cls: 'cs-recent-item' }); setIcon(it.createSpan(), 'file'); it.createSpan({ text: p }); it.onclick = () => void this.openPath(p); }
        }
        card.createDiv({ cls: 'cs-muted cs-small cs-formats', text: 'NMR: Bruker, Varian, JCAMP-DX, .mnova (view), NMReDATA · IR, Raman, UV-Vis, MS, XRD: JCAMP-DX, SPC, CSV · HPLC, GC, CV: CSV and text' });
    }

    // ── menus ──────────────────────────────────────────
    private popup(at: HTMLElement, fill: (m: Menu) => void) {
        const m = new Menu(); fill(m); const r = at.getBoundingClientRect(); m.showAtPosition({ x: r.left, y: r.bottom + 2 });
    }

    /** Everything that is not needed every time, grouped. */
    private moreMenu(at: HTMLElement) {
        const groups: [string, string, (m: Menu) => void][] = [
            ['View…', 'eye', (m) => this.viewMenu(m)], ['Processing…', 'sliders-horizontal', (m) => this.procMenu(m)], ['Peaks and signals…', 'mountain', (m) => this.analysisMenu(m)],
            ['Structure and prediction…', 'hexagon', (m) => this.structureMenu(m)], ['Clear…', 'eraser', (m) => this.editMenu(m)],
        ];
        this.popup(at, (m) => {
            for (const [title, icon, fill] of groups) m.addItem((i) => i.setTitle(title).setIcon(icon).setDisabled(!this.has() && icon !== 'hexagon').onClick(() => window.setTimeout(() => this.popup(at, fill), 0)));
            m.addSeparator();
            this.fileMenu(m); m.addSeparator(); this.helpMenu(m);
        });
    }

    private has() { return !!this.active; }
    private nmr() { return !!this.active && isNMR(this.active); }

    private fileMenu(m: Menu) {
        m.addItem((i) => i.setTitle('Save (.nmr)   Ctrl+S').setIcon('save').setDisabled(!this.nmr()).onClick(() => void this.save()));
        m.addItem((i) => i.setTitle('Save as…').setIcon('save').setDisabled(!this.nmr()).onClick(() => void this.save(true)));
        m.addItem((i) => i.setTitle('Auto-process & write report').setIcon('wand-2').setDisabled(!this.active?.originPath).onClick(() => { const p = this.active?.originPath; if (p) void this.plugin.watcher.processOne(p, true); }));
        m.addSeparator();
        m.addItem((i) => i.setTitle('Copy embed code').setIcon('code').setDisabled(!this.active?.spec.source).onClick(() => this.copyEmbed()));
        m.addItem((i) => i.setTitle('Close document').setIcon('x').setDisabled(!this.has()).onClick(() => this.active && this.closeDoc(this.active)));
        m.addItem((i) => i.setTitle('Close all').setIcon('x-circle').setDisabled(!this.docs.length).onClick(() => { [...this.docs].forEach((d) => this.closeDoc(d, true)); this.refresh(); }));
    }

    private openMenu(m: Menu) {
        m.addItem((i) => i.setTitle('From vault…   Ctrl+O').setIcon('folder-open').onClick(() => this.openFromVault()));
        m.addItem((i) => i.setTitle('File from computer…').setIcon('upload').onClick(() => this.openFromComputer(false)));
        if (!Platform.isMobile) m.addItem((i) => i.setTitle('Bruker or Varian folder from computer…').setIcon('folder-input').onClick(() => this.openFromComputer(true)));
        m.addItem((i) => i.setTitle('Predicted spectrum of a structure…').setIcon('sparkles').onClick(() => void this.newPredicted()));
    }

    private editMenu(m: Menu) {
        const v = this.viewer;
        m.addItem((i) => i.setTitle('Clear peaks').setIcon('trash-2').setDisabled(!this.has()).onClick(() => v.clear('peaks')));
        m.addItem((i) => i.setTitle('Clear integrals').setIcon('trash-2').setDisabled(!this.nmr()).onClick(() => v.clear('integrals')));
        m.addItem((i) => i.setTitle('Clear multiplets').setIcon('trash-2').setDisabled(!this.nmr()).onClick(() => v.clear('multiplets')));
        m.addItem((i) => i.setTitle('Clear all annotations').setIcon('trash').setDisabled(!this.has()).onClick(() => v.clear('all')));
    }

    private viewMenu(m: Menu) {
        const v = this.viewer, f = v.flags; const has = this.has();
        m.addItem((i) => i.setTitle('Full spectrum   F').setIcon('maximize-2').setDisabled(!has).onClick(() => v.fullView()));
        m.addItem((i) => i.setTitle('Default view   H').setIcon('home').setDisabled(!has).onClick(() => v.resetView()));
        m.addItem((i) => i.setTitle('Previous zoom   ⌫').setIcon('undo-2').setDisabled(!has).onClick(() => v.prevZoom()));
        m.addItem((i) => i.setTitle('Set x range…').setIcon('ruler').setDisabled(!has).onClick(() => void this.setRange()));
        m.addItem((i) => i.setTitle('Fit height to view').setIcon('move-vertical').setDisabled(!has).onClick(() => v.fitY()));
        m.addSeparator();
        const t = (title: string, key: 'peakLabels' | 'integrals' | 'multiplets' | 'grid' | 'legend') => m.addItem((i) => i.setTitle(title).setChecked(f[key]).onClick(() => { f[key] = !f[key]; v.requestDraw(); this.refresh(); }));
        t('Peak labels', 'peakLabels'); t('Integrals', 'integrals'); t('Multiplets', 'multiplets'); t('Grid', 'grid'); t('Legend', 'legend');
        m.addSeparator();
        m.addItem((i) => i.setTitle('Overlays: stacked').setChecked(f.stack === 'stack').onClick(() => { f.stack = 'stack'; v.requestDraw(); }));
        m.addItem((i) => i.setTitle('Overlays: superimposed').setChecked(f.stack === 'overlay').onClick(() => { f.stack = 'overlay'; v.requestDraw(); }));
        m.addSeparator();
        m.addItem((i) => i.setTitle('Plot style: paper (white)').setChecked(this.plugin.settings.plotStyle === 'paper').onClick(() => { this.plugin.settings.plotStyle = this.plugin.settings.plotStyle === 'paper' ? 'auto' : 'paper'; void this.plugin.saveSettings(); v.requestDraw(); }));
        m.addItem((i) => i.setTitle('Documents panel').setChecked(this.showLeft).onClick(() => { this.showLeft = !this.showLeft; this.refresh(); }));
        m.addItem((i) => i.setTitle('Analysis panel').setChecked(this.showRight).onClick(() => { this.showRight = !this.showRight; this.refresh(); }));
    }

    private procMenu(m: Menu) {
        const v = this.viewer; const n = this.nmr(); const d = this.active;
        if (d?.spec.fid && d.spec.y.length) {
            m.addItem((i) => i.setTitle('Use spectrometer-processed data (1r)').setChecked(!d.useFid).onClick(() => v.setUseFid(false)));
            m.addItem((i) => i.setTitle('Process raw FID').setChecked(d.useFid).onClick(() => v.setUseFid(true)));
            m.addSeparator();
        }
        m.addItem((i) => i.setTitle('Auto phase correction').setIcon('wand-2').setDisabled(!n).onClick(() => v.autoPhase()));
        m.addItem((i) => i.setTitle('Manual phase correction tool').setIcon('rotate-cw').setDisabled(!n).onClick(() => this.setTool('phase')));
        m.addItem((i) => i.setTitle('Reset phase').setIcon('rotate-ccw').setDisabled(!n).onClick(() => v.setProc({ ph0: 0, ph1: 0 })));
        m.addSeparator();
        m.addItem((i) => i.setTitle('Baseline correction (polynomial, order 3)').setIcon('activity').setDisabled(!n).onClick(() => v.setProc({ baseline: 3 })));
        m.addItem((i) => i.setTitle('Remove baseline correction').setDisabled(!n || !d?.proc.baseline).onClick(() => v.setProc({ baseline: 0 })));
        m.addSeparator();
        m.addItem((i) => i.setTitle(`Reference to solvent${d?.spec.solvent ? ` (${d.spec.solvent})` : ''}`).setIcon('target').setDisabled(!n).onClick(() => v.referenceSolvent()));
        m.addItem((i) => i.setTitle('Reference tool (click a peak)').setIcon('crosshair').setDisabled(!n).onClick(() => this.setTool('reference')));
        m.addItem((i) => i.setTitle('Remove referencing').setDisabled(!n || !d?.proc.ref).onClick(() => v.setProc({ ref: 0 })));
        if (d?.spec.kind === 'CV') {
            m.addSeparator();
            m.addItem((i) => i.setTitle('Reference potentials to Fc⁺/Fc (E½ → 0 V)').setIcon('target').onClick(() => v.cvFindPeaks(true)));
            m.addItem((i) => i.setTitle('Reset potential shift').onClick(() => v.setProc({ ref: 0 })));
        }
    }

    private analysisMenu(m: Menu) {
        const v = this.viewer; const n = this.nmr(); const has = this.has();
        m.addItem((i) => i.setTitle('Peak picking tool   K').setIcon('mountain').setDisabled(!has).onClick(() => this.setTool('peak')));
        m.addItem((i) => i.setTitle('Automatic peak picking (visible region)').setIcon('wand-2').setDisabled(!has).onClick(() => v.autoPeaks()));
        m.addSeparator();
        m.addItem((i) => i.setTitle('Integration tool   I').setIcon('sigma').setDisabled(!n).onClick(() => this.setTool('integrate')));
        m.addItem((i) => i.setTitle('Automatic integration').setIcon('wand-2').setDisabled(!n).onClick(() => v.autoIntegrate()));
        m.addSeparator();
        m.addItem((i) => i.setTitle('Multiplet analysis tool   M').setIcon('brackets').setDisabled(!n).onClick(() => this.setTool('multiplet')));
        m.addItem((i) => i.setTitle('Automatic multiplet analysis').setIcon('wand-2').setDisabled(!n).onClick(() => v.autoMultiplets()));
        if (this.active?.spec.kind === 'CV') {
            m.addSeparator();
            m.addItem((i) => i.setTitle('Find Epa / Epc').setIcon('mountain').onClick(() => v.cvFindPeaks(false)));
        }
    }

    reportItems(m: Menu) {
        const d = this.active ?? this.viewer.doc; if (!d) return;
        if (isNMR(d)) m.addItem((i) => i.setTitle('Copy multiplet report (ACS style)').setIcon('clipboard-copy').setDisabled(!d.ann.multiplets.length).onClick(() => { void navigator.clipboard.writeText(nmrReport(d)); new Notice('NMR report copied'); }));
        m.addItem((i) => i.setTitle('Copy peak list').setIcon('clipboard-copy').setDisabled(!d.ann.peaks.length).onClick(() => { void navigator.clipboard.writeText(peakReport(d, this.plugin.settings.peakDecimals)); new Notice('Peak list copied'); }));
        if (isNMR(d) && d.ann.integrals.length) m.addItem((i) => i.setTitle('Copy integral table').setIcon('clipboard-copy').onClick(() => {
            const v = integralValues(d).ints; void navigator.clipboard.writeText(d.ann.integrals.map((r, k) => `${r.from.toFixed(3)}–${r.to.toFixed(3)}\t${v[k].toFixed(2)}`).join('\n')); new Notice('Integrals copied');
        }));
    }

    private helpMenu(m: Menu) {
        m.addItem((i) => i.setTitle('Mouse & keyboard shortcuts').setIcon('keyboard').onClick(() => new HelpModal(this.app).open()));
        m.addItem((i) => i.setTitle('Settings').setIcon('settings').onClick(() => this.plugin.openSettings()));
        m.addItem((i) => i.setTitle('Report an issue on GitHub').setIcon('github').onClick(() => window.open('https://github.com/ruzx/chemspec/issues')));
    }

    // ── toolbar ────────────────────────────────────────
    private buildToolbar() {
        const tb = this.toolbar; tb.empty(); this.btnRefresh = [];
        const v = this.viewer;
        const tool = (t: Tool): Btn => ({ icon: TOOL_INFO[t].icon, title: TOOL_INFO[t].label, run: () => this.setTool(t), on: () => v.tool === t, enabled: () => this.has() && (isNMR(v.doc) || (t === 'integrate' && v.doc.spec.kind === 'CHROM') || !['phase', 'reference', 'integrate', 'multiplet'].includes(t)) });
        const groups: (Btn[] | 'space')[] = [
            [{ icon: 'panel-left', title: 'Show or hide the list of spectra', run: () => { this.showLeft = !this.showLeft; if (this.narrow && this.showLeft) this.showRight = false; }, on: () => this.showLeft },
             { icon: 'folder-open', label: 'Open', title: 'Open a spectrum', run: (e) => this.popup(e, (m) => this.openMenu(m)) }],
            [tool('zoom'), tool('pan'), tool('peak'), tool('integrate'), tool('multiplet')],
            [{ icon: 'wand-2', label: 'Analyse', cls: 'is-cta', title: 'Phase (raw data), reference, find signals and count protons', run: () => { v.analyze(); this.rightTab = 'signals'; }, enabled: () => this.has() }],
            'space',
            [{ icon: 'undo-2', title: 'Undo (Ctrl+Z)', run: () => v.undo(), enabled: () => v.canUndo },
             { icon: 'redo-2', title: 'Redo (Ctrl+Y)', run: () => v.redo(), enabled: () => v.canRedo },
             { icon: 'maximize-2', title: 'Default view (H)', run: () => v.resetView(), enabled: () => this.has() }],
            [{ icon: 'share', label: 'Export', title: 'Figure, report or data', run: (e) => this.exportMenu(e), enabled: () => this.has() },
             { icon: 'more-horizontal', title: 'More', run: (e) => this.moreMenu(e) },
             { icon: 'panel-right', title: 'Show or hide the side panel', run: () => { this.showRight = !this.showRight; if (this.narrow && this.showRight) this.showLeft = false; }, on: () => this.showRight }],
        ];
        for (const g of groups) {
            if (g === 'space') { tb.createDiv({ cls: 'cs-menu-spacer' }); continue; }
            const ge = tb.createDiv({ cls: 'cs-tb-group' });
            for (const b of g) {
                const e = ge.createDiv({ cls: 'cs-tb-btn' + (b.label ? ' has-label' : '') + (b.cls ? ' ' + b.cls : ''), attr: { 'aria-label': b.title } });
                setIcon(e.createSpan({ cls: 'cs-tb-icon' }), b.icon);
                if (b.label) e.createSpan({ cls: 'cs-tb-label', text: b.label });
                e.onclick = () => { if (!e.hasClass('is-disabled')) { b.run(e); this.refresh(); } };
                this.btnRefresh.push(() => { e.toggleClass('is-active', !!b.on?.()); e.toggleClass('is-disabled', b.enabled ? !b.enabled() : false); });
            }
        }
    }

    private exportMenu(at: HTMLElement) {
        const m = new Menu();
        this.reportItems(m); m.addSeparator();
        m.addItem((i) => i.setTitle('Figure as SVG (vector)').setIcon('image').onClick(() => this.exportSVG()));
        m.addItem((i) => i.setTitle('Figure as PNG (300 dpi)').setIcon('image').onClick(() => void this.exportPNG()));
        m.addItem((i) => i.setTitle('Figure into the vault').setIcon('image-plus').onClick(() => void this.exportSVGToVault()));
        m.addItem((i) => i.setTitle('Data as CSV').setIcon('table').onClick(() => this.active && download(safeName(this.active.spec.title) + '.csv', toCSV(this.active), 'text/csv')));
        m.addItem((i) => i.setTitle('Data as JCAMP-DX').setIcon('file-code').onClick(() => this.active && download(safeName(this.active.spec.title) + '.jdx', toJcamp(this.active), 'chemical/x-jcamp-dx')));
        m.addItem((i) => i.setTitle('Peak list as CSV').setIcon('list').setDisabled(!this.active?.ann.peaks.length).onClick(() => this.active && download(safeName(this.active.spec.title) + '_peaks.csv', peaksCSV(this.active), 'text/csv')));
        const r = at.getBoundingClientRect(); m.showAtPosition({ x: r.left, y: r.bottom + 2 });
    }

    private setTool(t: Tool) { this.viewer.setTool(t); this.refresh(); }

    // ── documents ──────────────────────────────────────
    openFromVault() { new OpenSpectrumModal(this.app, (p) => void this.openPath(p)).open(); }

    openFromComputer(folder: boolean) {
        const inp = activeDocument.body.createEl('input', { type: 'file' });
        inp.multiple = true;
        if (folder) inp.setAttribute('webkitdirectory', '');
        inp.addClass('cs-hidden');
        inp.onchange = async () => {
            const files = Array.from(inp.files || []); inp.remove();
            if (!files.length) return;
            const src = new LocalSource(files);
            if (folder) {
                const root = src.paths[0].split('/')[0];
                await this.openLocal(src, root);
            } else for (const f of files) await this.openLocal(src, f.name);
        };
        inp.click();
    }

    async openLocal(src: LocalSource, path: string, asOverlay = false) {
        try {
            const docs = await this.plugin.loadDocs(path, src);
            for (const d of docs) d.spec.source = 'local:' + (docs.length > 1 ? d.spec.source : path);
            this.addDocs(docs, asOverlay);
        } catch (e) { new Notice('ChemSpec: ' + (e instanceof Error ? e.message : String(e))); }
    }

    async openPath(path: string, asOverlay = false, quiet = false): Promise<SpecDoc | null> {
        const existing = this.docs.find((d) => d.spec.source === path || d.originPath === path || splitPage(d.spec.source).file === path);
        if (existing && !asOverlay) { this.activate(existing); return existing; }
        try {
            const docs = await this.plugin.loadDocs(path);
            this.plugin.addRecent(path);
            this.addDocs(docs, asOverlay);
            return docs[0];
        } catch (e) { if (!quiet) new Notice('ChemSpec: ' + (e instanceof Error ? e.message : String(e)), 10000); return null; }
    }

    /** Spectra of one file: the first becomes active, others of the same kind are shown with it. */
    private addDocs(docs: SpecDoc[], asOverlay: boolean) {
        docs.forEach((d, i) => {
            if (i === 0 || asOverlay) { this.addDoc(d, asOverlay, docs.length > 1); return; }
            d.color = OVERLAY_COLORS[(this.docs.length + OVERLAY_COLORS.length - 1) % OVERLAY_COLORS.length]; this.docs.push(d);
            if (this.comparable(docs[0], d) && docs.length <= 8) this.overlay.add(d.id);
        });
        if (docs.length > 1) {
            this.syncOverlays(); this.refresh();
            const bare = docs.filter((d) => d.spec.stick && isNMR(d)).length;
            new Notice(`${docs.length} spectra opened` + (bare ? `. For ${bare} of them the raw data were not found, so only the peak list is shown. Set “NMR data folders” in the settings.` : ''), bare ? 12000 : 4000);
        } else if (docs[0].spec.stick && isNMR(docs[0])) new Notice('The raw data were not found, so only the peak list is shown. Set “NMR data folders” in the settings.', 12000);
        this.app.workspace.requestSaveLayout();
    }

    private comparable(a: SpecDoc, b: SpecDoc) { return a.spec.kind === b.spec.kind && a.spec.nucleus === b.spec.nucleus; }

    /** Show every comparable spectrum with the active one, or only the active one. */
    private toggleAll() {
        const act = this.active; if (!act) return;
        if (this.overlay.size) this.overlay.clear();
        else for (const d of this.docs) if (d !== act && this.comparable(act, d)) this.overlay.add(d.id);
        this.syncOverlays(); this.refresh();
    }

    addDoc(doc: SpecDoc, asOverlay = false, quiet = false) {
        doc.color = OVERLAY_COLORS[(this.docs.length + OVERLAY_COLORS.length - 1) % OVERLAY_COLORS.length];
        this.docs.push(doc);
        if (asOverlay && this.active) { this.overlay.add(doc.id); this.syncOverlays(); if (!quiet) new Notice(`Overlaid: ${doc.spec.title}`); this.refresh(); }
        else this.activate(doc);
    }

    activate(doc: SpecDoc) {
        if (this.active) this.active.view = { ...this.viewer.view };
        // switching inside a stack keeps the previous spectrum in it
        if (this.active && this.overlay.has(doc.id)) this.overlay.add(this.active.id);
        this.active = doc; this.overlay.delete(doc.id);
        this.viewer.setDoc(doc);
        this.syncOverlays();
        this.refresh();
        this.app.workspace.requestSaveLayout();
    }

    closeDoc(doc: SpecDoc, quiet = false) {
        if (doc.dirty && !quiet) new Notice(`Closed “${doc.spec.title}” without saving`);
        this.docs = this.docs.filter((d) => d !== doc); this.overlay.delete(doc.id);
        if (this.active === doc) { this.active = null; const n = this.docs[this.docs.length - 1]; if (n) this.activate(n); }
        this.syncOverlays(); this.refresh(); this.app.workspace.requestSaveLayout();
    }

    private syncOverlays() { this.viewer.setOverlays(this.docs.filter((d) => this.overlay.has(d.id) && d !== this.active)); }

    async save(as = false) {
        const d = this.active; if (!d || !isNMR(d)) return;
        let target = d.saveTarget;
        if (as || !target) {
            const base = (this.plugin.settings.saveFolder ? this.plugin.settings.saveFolder + '/' : '') + safeName(d.spec.title) + '_processed.nmr';
            const v = await this.plugin.prompt('Save processed spectrum as (vault path)', target || base);
            if (!v) return; target = v.endsWith('.nmr') ? v : v + '.nmr';
        }
        try { d.saveTarget = target; await this.plugin.saveDoc(d); this.refresh(); }
        catch (e) { new Notice('Save failed: ' + (e instanceof Error ? e.message : String(e))); }
    }

    private exportSVG() { if (this.active) download(safeName(this.active.spec.title) + '.svg', this.viewer.exportSVG(), 'image/svg+xml'); }
    private async exportPNG() { if (!this.active) return; const b = await this.viewer.exportPNG(); if (b) download(safeName(this.active.spec.title) + '.png', b, 'image/png'); }
    private async exportSVGToVault() {
        const d = this.active; if (!d) return;
        const dir = d.spec.source && !d.spec.source.startsWith('local:') ? (d.spec.source.includes('/') ? d.spec.source.substring(0, d.spec.source.lastIndexOf('/')) : '') : '';
        const path = await this.plugin.prompt('Save SVG figure to (vault path)', (dir ? dir + '/' : '') + safeName(d.spec.title) + '.svg');
        if (!path) return;
        await this.app.vault.adapter.write(path, this.viewer.exportSVG());
        void navigator.clipboard.writeText(`![[${path}]]`);
        new Notice(`Figure saved to ${path} — embed link copied`);
    }

    private copyEmbed() {
        const d = this.active; if (!d) return;
        const p = d.saveTarget && !d.dirty ? d.saveTarget : d.spec.source;
        void navigator.clipboard.writeText(/\.(nmr|jdx|jcamp|dx|spc|csv|xy|mnova|nmredata)(#\d+)?$/i.test(p) ? `![[${p}]]` : '```nmr\n' + p + '\n```');
        new Notice('Embed code copied');
    }

    private async setRange() {
        const v = this.viewer.view;
        const r = await this.plugin.prompt('Visible x range (from, to)', `${v.x0.toFixed(3)}, ${v.x1.toFixed(3)}`);
        if (!r) return;
        const [a, b] = r.replace(/;/g, ',').split(/[,\s]+/).filter((s) => s).map((s) => parseFloat(s));
        if (!isNaN(a) && !isNaN(b) && a !== b) this.viewer.setRange(a, b);
    }

    // ── drag & drop ────────────────────────────────────
    private bindDrop(root: HTMLElement, plot: HTMLElement) {
        const pathFrom = (e: DragEvent): string | null => {
            const dm = (this.app as unknown as { dragManager?: { draggable?: { type?: string; file?: { path: string } } } }).dragManager;
            const dr = dm?.draggable;
            if (dr && dr.file) return dr.file.path;
            let t = e.dataTransfer?.getData('application/vnd.obsidian.file-path') || e.dataTransfer?.getData('text/plain') || '';
            if (!t) return null;
            if (t.includes('obsidian://')) { try { const u = new URL(t.split('\n')[0]); const f = u.searchParams.get('file'); if (f) t = decodeURIComponent(f); } catch { /* ignore */ } }
            t = t.replace(/^\[\[|\]\]$/g, '').trim();
            if (!this.app.vault.getAbstractFileByPath(t)) { const f = this.app.metadataCache.getFirstLinkpathDest(t, ''); if (f) t = f.path; }
            return t || null;
        };
        const over = (e: DragEvent) => { e.preventDefault(); root.addClass('is-dragover'); };
        root.addEventListener('dragover', over);
        root.addEventListener('dragleave', (e) => { if (e.target === root) root.removeClass('is-dragover'); });
        root.addEventListener('drop', (e) => {
            e.preventDefault(); root.removeClass('is-dragover');
            const onPlot = plot.contains(e.target as Node) && !!this.active;
            const files = Array.from(e.dataTransfer?.files || []);
            if (files.length && !(e.dataTransfer?.getData('text/plain') || '').startsWith('obsidian://')) {
                const src = new LocalSource(files);
                void (async () => { for (const f of files) await this.openLocal(src, f.name, onPlot); })();
                return;
            }
            const p = pathFrom(e);
            if (p) void this.openPath(p, onPlot);
            else new Notice('Drag a file or folder from the Obsidian file explorer, or a file from your computer.');
        });
    }

    // ── refresh ────────────────────────────────────────
    private onViewerChange(w: 'ann' | 'proc' | 'view' | 'tool' | 'doc') {
        if (w === 'view') { this.updateStatus(); return; }
        if (w === 'tool') { this.refresh(); return; }
        this.refresh(w === 'proc' ? 'proc' : 'ann');
    }

    private onCursor(i: CursorInfo | null) {
        if (!i || !this.active) { this.status.cur.setText(''); return; }
        const s = this.active.spec; const dec = s.kind === 'NMR' ? 4 : s.kind === 'CV' ? 4 : 2;
        let t = `x: ${i.x.toFixed(dec)} ${i.unit}`;
        if (i.hz !== undefined) t += `   ${i.hz.toFixed(2)} Hz`;
        t += `   y: ${Math.abs(i.y) > 1e4 || (Math.abs(i.y) < 1e-2 && i.y !== 0) ? i.y.toExponential(3) : i.y.toFixed(3)}`;
        if (i.dx !== undefined) t += `   Δ: ${i.dx.toFixed(dec)}${i.dhz !== undefined ? ` (${i.dhz.toFixed(2)} Hz)` : ''}`;
        this.status.cur.setText(t);
    }

    private updateStatus() {
        const v = this.viewer; const d = this.active;
        const ti = TOOL_INFO[v.tool];
        this.status.tool.empty();
        this.status.tool.createSpan({ cls: 'cs-sb-chip', text: ti.label });
        this.status.tool.createSpan({ cls: 'cs-muted', text: ' ' + ti.hint });
        if (!d) { this.status.range.setText(''); this.status.mod.setText(''); return; }
        const dec = isNMR(d) ? 2 : 1;
        this.status.range.setText(`${v.view.x0.toFixed(dec)} to ${v.view.x1.toFixed(dec)}${isNMR(d) ? ' ppm' : ''}`);
        this.status.mod.setText(d.dirty ? 'not saved' : '');
        this.status.mod.toggleClass('is-dirty', d.dirty);
    }

    refresh(part: 'all' | 'ann' | 'proc' = 'all') {
        if (!this.root) return;
        this.root.toggleClass('hide-left', !this.showLeft);
        this.root.toggleClass('hide-right', !this.showRight || !this.active);
        this.empty.toggle(!this.active);
        this.viewer.el.toggle(!!this.active);
        this.btnRefresh.forEach((f) => f());
        this.renderDocList();
        this.renderDocBar();
        if (part !== 'all' || this.active) this.renderRight();
        if (!this.active) this.buildWelcome();
        this.updateStatus();
        (this.leaf as WorkspaceLeaf & { updateHeader?: () => void }).updateHeader?.();
    }

    private renderDocBar() {
        const b = this.docBar; b.empty(); const d = this.active;
        b.toggle(!!d); if (!d) return;
        const s = d.spec;
        b.createSpan({ cls: 'cs-docbar-title', text: s.title });
        const meta: string[] = [];
        if (isNMR(d)) meta.push(nmrLabel(s)); else meta.push(KIND_LABEL[s.kind]);
        if (d.useFid) meta.push('from raw FID');
        if (isNMR(d) && s.stick) meta.push('peak list only');
        b.createSpan({ cls: 'cs-muted', text: meta.join(' · ') });
    }

    private renderDocList() {
        const l = this.docList; l.empty();
        this.stackBtn.toggle(this.docs.length > 1); this.stackBtn.toggleClass('is-on', this.overlay.size > 0);
        this.stackBtn.setAttribute('aria-label', this.overlay.size ? 'Show only the active spectrum' : 'Show all together');
        if (!this.docs.length) { l.createDiv({ cls: 'cs-muted cs-pad', text: 'Drop files or Bruker folders here.' }); return; }
        for (const d of this.docs) {
            const act = d === this.active; const ov = this.overlay.has(d.id);
            const row = l.createDiv({ cls: 'cs-doc' + (act ? ' is-active' : '') });
            const dot = row.createSpan({ cls: 'cs-dot' }); dot.setCssProps({ '--cs-dot-bg': act ? 'var(--text-normal)' : ov ? (d.color || '#888') : 'transparent', '--cs-dot-border': act ? 'var(--text-normal)' : d.color || '#888' });
            const tx = row.createDiv({ cls: 'cs-doc-text' });
            tx.createDiv({ cls: 'cs-doc-title', text: d.spec.title + (d.dirty ? ' •' : '') });
                        tx.createDiv({ cls: 'cs-doc-sub', text: isNMR(d) ? nmrLabel(d.spec, false) + (d.spec.stick ? ' · peaks only' : '') : KIND_LABEL[d.spec.kind] });
            if (!act) {
                const eye = row.createDiv({ cls: 'cs-icon-btn' + (ov ? ' is-on' : ''), attr: { 'aria-label': ov ? 'Remove overlay' : 'Overlay on active spectrum' } });
                setIcon(eye, ov ? 'eye' : 'eye-off');
                eye.onclick = (e) => { e.stopPropagation(); if (ov) this.overlay.delete(d.id); else this.overlay.add(d.id); this.syncOverlays(); this.refresh(); };
            }
            const x = row.createDiv({ cls: 'cs-icon-btn', attr: { 'aria-label': 'Close' } }); setIcon(x, 'x');
            x.onclick = (e) => { e.stopPropagation(); this.closeDoc(d); };
            row.onclick = () => this.activate(d);
            row.oncontextmenu = (e) => {
                e.preventDefault(); const m = new Menu();
                m.addItem((i) => i.setTitle('Activate').onClick(() => this.activate(d)));
                if (!act) m.addItem((i) => i.setTitle(ov ? 'Remove overlay' : 'Overlay on active').onClick(() => { if (ov) this.overlay.delete(d.id); else this.overlay.add(d.id); this.syncOverlays(); this.refresh(); }));
                m.addItem((i) => i.setTitle('Close').onClick(() => this.closeDoc(d)));
                m.showAtMouseEvent(e);
            };
        }
    }

    // ── right-hand panels ──────────────────────────────
    private renderRight() {
        this.right.querySelectorAll('.cs-tab').forEach((t) => (t as HTMLElement).toggleClass('is-active', (t as HTMLElement).dataset.tab === this.rightTab));
        const b = this.rightBody; const scroll = b.scrollTop; b.empty();
        const d = this.active; if (!d) return;
        if (this.rightTab === 'info') this.panelInfo(b, d);
        else if (this.rightTab === 'proc') this.panelProc(b, d);
        else if (this.rightTab === 'signals') this.panelSignals(b, d);
        else this.panelStructure(b, d);
        b.scrollTop = scroll;
    }

    /** Collapsible group; remembers whether it was closed. */
    private section(b: HTMLElement, title: string, count?: number) {
        const s = b.createEl('details', { cls: 'cs-section' }); s.open = !this.closed.has(title);
        const h = s.createEl('summary', { cls: 'cs-section-head' }); h.createSpan({ text: title });
        if (count) h.createSpan({ cls: 'cs-count', text: String(count) });
        s.addEventListener('toggle', () => { if (s.open) this.closed.delete(title); else this.closed.add(title); });
        return s.createDiv({ cls: 'cs-section-body' });
    }

    /** The document is readable but its raw data are not: say where they were and let the user allow that place. */
    private missingRaw(b: HTMLElement, d: SpecDoc) {
        const n = b.createDiv({ cls: 'cs-note' });
        n.createDiv({ text: 'Only the peak list stored in the .mnova document is shown. The original Bruker folder was not found.' });
        // every spectrum of the document may come from another folder; the user sees each one before allowing it
        const file = splitPage(d.originPath).file;
        const roots = [...new Set(this.docs.filter((q) => q.spec.stick && splitPage(q.originPath).file === file)
            .map((q) => q.spec.meta.find(([k]) => k === 'Recorded location')?.[1] || '').filter((p) => p.includes('/')).map((p) => p.split('/').slice(0, -2).join('/')))];
        for (const p of roots) n.createDiv({ cls: 'cs-small cs-mono cs-wrap', text: p });
        const listed = this.plugin.settings.nmrDataFolders.split(/[\n;,]/).map((q) => q.trim());
        const r = n.createDiv({ cls: 'cs-btnrow' });
        const add = roots.filter((p) => p.startsWith('//') && !listed.includes(p));
        if (add.length && !Platform.isMobile) this.btn(r, add.length > 1 ? 'Allow these folders and reload' : 'Allow this folder and reload', () => void this.allowFolders(add, d), 'folder-open', true);
        else this.btn(r, 'Choose data folders…', () => this.plugin.openSettings(), 'settings');
    }

    private async allowFolders(roots: string[], d: SpecDoc) {
        const st = this.plugin.settings; st.nmrDataFolders = [st.nmrDataFolders.trim(), ...roots].filter((q) => q).join('\n'); await this.plugin.saveSettings();
        const file = splitPage(d.originPath).file;
        for (const q of this.docs.filter((z) => splitPage(z.originPath).file === file)) this.closeDoc(q, true);
        if (d.spec.source.startsWith('local:')) new Notice('Folder added. Open the document again to load the spectra.'); else await this.openPath(file);
    }

    private panelSignals(b: HTMLElement, d: SpecDoc) {
        if (isNMR(d) && d.spec.stick) this.missingRaw(b, d);
        if (isNMR(d) && !d.spec.stick) {
            if (!d.ann.multiplets.length && !d.ann.integrals.length && !d.ann.peaks.length) b.createDiv({ cls: 'cs-note', text: 'Press Analyse to reference the spectrum and list its signals, or drag across a signal with the multiplet tool (M).' });
            if (!/13C/i.test(d.spec.nucleus || '')) this.panelMultiplets(this.section(b, 'Multiplets', d.ann.multiplets.length), d);
            this.panelIntegrals(this.section(b, 'Integrals', d.ann.integrals.length), d);
        }
        if (d.spec.kind === 'CHROM') this.panelIntegrals(this.section(b, 'Chromatogram peaks', d.ann.integrals.length), d);
        // the peak list is the main result everywhere except in ¹H spectra
        if (d.spec.kind !== 'CHROM') this.panelPeaks(this.section(b, isNMR(d) && !/13C/i.test(d.spec.nucleus || '') ? 'Peaks' : 'Peak list', d.ann.peaks.length), d);
    }

    private row(p: HTMLElement, label: string) { const r = p.createDiv({ cls: 'cs-row' }); r.createDiv({ cls: 'cs-row-label', text: label }); return r.createDiv({ cls: 'cs-row-ctl' }); }

    private numInput(p: HTMLElement, value: number, step: number, onSet: (v: number) => void, slider?: [number, number]) {
        const v = this.viewer;
        let sl: HTMLInputElement | null = null;
        if (slider) {
            sl = p.createEl('input', { type: 'range', cls: 'cs-slider' });
            sl.min = String(slider[0]); sl.max = String(slider[1]); sl.step = String(step); sl.value = String(value);
            sl.addEventListener('pointerdown', () => v.pushUndo());
            sl.addEventListener('input', () => { const n = parseFloat(sl!.value); inp.value = String(n); onSet(n); });
            sl.addEventListener('change', () => this.refresh('proc'));
        }
        const inp = p.createEl('input', { type: 'number', cls: 'cs-num' });
        inp.step = String(step); inp.value = String(+value.toFixed(4));
        inp.addEventListener('change', () => { const n = parseFloat(inp.value); if (!isNaN(n)) { v.pushUndo(); onSet(n); if (sl) sl.value = String(n); this.refresh('proc'); } });
        return inp;
    }

    private btn(p: HTMLElement, text: string, fn: () => void, icon?: string, cta = false) {
        const b = p.createEl('button', { cls: 'cs-btn' + (cta ? ' mod-cta' : '') });
        if (icon) setIcon(b.createSpan(), icon);
        b.createSpan({ text }); b.onclick = () => { fn(); this.refresh(); }; return b;
    }

    private panelProc(b: HTMLElement, d: SpecDoc) {
        const v = this.viewer; const p = d.proc; const s = d.spec;
        if (isNMR(d)) {
            const sec = this.section(b, 'Data');
            if (s.fid && s.y.length) {
                const seg = sec.createDiv({ cls: 'cs-seg' });
                const o1 = seg.createDiv({ cls: 'cs-seg-opt' + (!d.useFid ? ' is-on' : ''), text: 'Processed (1r)' });
                const o2 = seg.createDiv({ cls: 'cs-seg-opt' + (d.useFid ? ' is-on' : ''), text: 'Raw FID' });
                o1.onclick = () => { v.setUseFid(false); this.refresh(); }; o2.onclick = () => { v.setUseFid(true); this.refresh(); };
            } else sec.createDiv({ cls: 'cs-muted cs-small', text: d.useFid ? 'Raw FID, transformed in ChemSpec' : s.format });
            if (d.useFid && s.fid) {
                const ft = this.section(b, 'Peak shape and transform');
                this.numInput(this.row(ft, 'Line broadening (Hz)'), p.lb, 0.1, (n) => v.setProc({ lb: Math.max(0, n) }, false), [0, 5]);
                const zr = this.row(ft, 'Zero filling');
                const sel = zr.createEl('select', { cls: 'dropdown' });
                for (const z of [1, 2, 4, 8]) { const o = sel.createEl('option', { text: z === 1 ? 'none' : `×${z}  (${(this.nextPow(s.fid.re.length) * z / 1024).toFixed(0)}k)`, value: String(z) }); if (z === p.zf) o.selected = true; }
                sel.onchange = () => { v.setProc({ zf: parseInt(sel.value) }); this.refresh(); };
                ft.createDiv({ cls: 'cs-muted cs-small', text: `${s.fid.re.length.toLocaleString()} complex points · SW ${s.fid.swHz.toFixed(0)} Hz · digital filter ${s.fid.grpdly.toFixed(2)} pts` });
            }
            const ph = this.section(b, 'Phase');
            this.numInput(this.row(ph, 'PH0 (°)'), p.ph0, 0.5, (n) => v.setProc({ ph0: n }, false), [-180, 180]);
            this.numInput(this.row(ph, 'PH1 (°)'), p.ph1, 1, (n) => v.setProc({ ph1: n }, false), [-360, 360]);
            this.numInput(this.row(ph, 'Pivot (ppm)'), isNaN(p.pivot) ? 0 : p.pivot, 0.01, (n) => v.setProc({ pivot: n }, false));
            const pr = ph.createDiv({ cls: 'cs-btnrow' });
            this.btn(pr, 'Auto', () => v.autoPhase());
            this.btn(pr, 'By mouse', () => this.setTool('phase'));
            this.btn(pr, 'Reset', () => v.setProc({ ph0: 0, ph1: 0 }));
            if (!s.yi && !d.useFid) ph.createDiv({ cls: 'cs-muted cs-small', text: 'No imaginary data: phasing uses a Hilbert-reconstructed imaginary part.' });

            const bl = this.section(b, 'Baseline');
            const br = this.row(bl, 'Method');
            const bs = br.createEl('select', { cls: 'dropdown' });
            [['0', 'Off'], ['1', 'Linear'], ['2', 'Polynomial, order 2'], ['3', 'Polynomial, order 3'], ['4', 'Polynomial, order 4'], ['5', 'Polynomial, order 5']].forEach(([val, t]) => { const o = bs.createEl('option', { text: t, value: val }); if (Number(val) === p.baseline) o.selected = true; });
            bs.onchange = () => { v.setProc({ baseline: parseInt(bs.value) }); this.refresh(); };

            const rf = this.section(b, 'Reference');
            this.row(rf, 'Applied shift').createSpan({ text: `${p.ref >= 0 ? '+' : ''}${p.ref.toFixed(4)} ppm` });
            const sr = this.row(rf, 'Solvent');
            const ss = sr.createEl('select', { cls: 'dropdown' });
            const is13 = /13C/i.test(s.nucleus || '');
            const guess = SOLVENTS.find((q) => q.aliases.some((a) => (s.solvent || '').toLowerCase().includes(a)));
            for (const q of SOLVENTS) { const vals = is13 ? q.c : q.h; if (!vals.length) continue; const o = ss.createEl('option', { text: `${q.name}  δ ${vals[0].toFixed(2)}`, value: q.name }); if (q === guess) o.selected = true; }
            const rr = rf.createDiv({ cls: 'cs-btnrow' });
            this.btn(rr, 'Auto', () => v.referenceSolvent());
            this.btn(rr, 'To this solvent', () => v.referenceSolvent(ss.value));
            this.btn(rr, 'Click a peak', () => this.setTool('reference'));
            this.btn(rr, 'Reset', () => v.setProc({ ref: 0 }));
        } else if (s.kind === 'CHROM') {
            const tr = this.section(b, 'Traces');
            if (s.channels && s.channels.length > 1) {
                const sel = this.row(tr, 'Detector').createEl('select', { cls: 'dropdown' });
                s.channels.forEach((c, i) => { const o = sel.createEl('option', { text: c.name, value: String(i) }); if (i === p.channel) o.selected = true; });
                sel.onchange = () => { v.setProc({ channel: parseInt(sel.value) }); v.resetView(); this.refresh(); };
                const r0 = tr.createDiv({ cls: 'cs-btnrow' });
                this.btn(r0, 'Stack all traces', () => this.stackChannels(d), 'layers');
            } else tr.createDiv({ cls: 'cs-muted', text: s.channels?.[0]?.name || s.yLabel });
            const ig = this.section(b, 'Peak integration');
            const r1 = ig.createDiv({ cls: 'cs-btnrow' });
            this.btn(r1, 'Auto integrate', () => v.autoIntegrate(), 'wand-2', true);
            this.btn(r1, 'Tool', () => this.setTool('integrate'), 'sigma');
            ig.createDiv({ cls: 'cs-muted cs-small', text: 'Areas are measured above a straight baseline between the limits; values are area %.' });
        } else if (s.kind === 'CV') {
            const cy = this.section(b, 'Cycles');
            const br = s.cycleBreaks || [];
            const n = Math.max(1, Math.floor((br.length - 1) / 2));
            const sel = this.row(cy, 'Show').createEl('select', { cls: 'dropdown' });
            sel.createEl('option', { text: 'All cycles', value: '0' });
            for (let i = 1; i <= n; i++) { const o = sel.createEl('option', { text: `Cycle ${i}`, value: String(i) }); if (p.cycle === i) o.selected = true; }
            sel.onchange = () => { v.setProc({ cycle: parseInt(sel.value) }); v.resetView(); this.refresh(); };
            const sh = this.section(b, 'Potential referencing');
            this.numInput(this.row(sh, 'Shift (V)'), p.ref, 0.001, (x) => v.setProc({ ref: x }, false));
            const r1 = sh.createDiv({ cls: 'cs-btnrow' });
            this.btn(r1, 'Find Epa / Epc', () => v.cvFindPeaks(false), 'mountain');
            this.btn(r1, 'Fc⁺/Fc → 0 V', () => v.cvFindPeaks(true), 'target', true);
            for (const m of d.ann.marks) sh.createDiv({ cls: 'cs-small', text: m.label });
        } else {
            const sec = this.section(b, 'Spectrum');
            sec.createDiv({ cls: 'cs-muted', text: `${KIND_LABEL[s.kind]} · ${s.format} · ${d.px.length.toLocaleString()} points` });
            const r = sec.createDiv({ cls: 'cs-btnrow' });
            this.btn(r, 'Auto peak picking', () => v.autoPeaks(), 'wand-2', true);
            this.btn(r, 'Fit height', () => v.fitY(), 'move-vertical');
        }
    }

    private nextPow(n: number) { let p = 1; while (p < n) p <<= 1; return p; }

    private table(b: HTMLElement, head: string[]) {
        const t = b.createEl('table', { cls: 'cs-table' });
        const tr = t.createEl('thead').createEl('tr'); head.forEach((h) => tr.createEl('th', { text: h }));
        return t.createEl('tbody');
    }

    private delCell(tr: HTMLElement, fn: () => void) {
        const td = tr.createEl('td', { cls: 'cs-del' }); const x = td.createDiv({ cls: 'cs-icon-btn', attr: { 'aria-label': 'Delete' } }); setIcon(x, 'x');
        x.onclick = (e) => { e.stopPropagation(); fn(); this.refresh(); };
    }

    private zoomTo(a: number, b: number) {
        const w = Math.abs(a - b); const pad = Math.max(w * 1.5, isNMR(this.viewer.doc) ? 0.05 : 5);
        this.viewer.setRange(Math.max(a, b) + pad, Math.min(a, b) - pad);
    }

    private panelPeaks(b: HTMLElement, d: SpecDoc) {
        const v = this.viewer; const s = d.spec;
        const bar = b.createDiv({ cls: 'cs-btnrow' });
        this.btn(bar, 'Find peaks', () => v.autoPeaks());
        this.btn(bar, 'Copy', () => { void navigator.clipboard.writeText(peakReport(d, this.plugin.settings.peakDecimals)); new Notice('Peak list copied'); });
        if (d.ann.peaks.length) this.btn(bar, 'Clear', () => v.clear('peaks'));
        if (!d.ann.peaks.length) { b.createDiv({ cls: 'cs-muted cs-small', text: 'Click a peak with the peak tool (K), or drag a box whose height sets the threshold.' }); return; }
        const nm = isNMR(d);
        const tb = this.table(b, nm ? ['#', 'δ (ppm)', 'ν (Hz)', 'Intensity', ''] : ['#', s.xLabel, s.yLabel.split(' ')[0], '']);
        const order = d.ann.peaks.map((p, i) => ({ p, i })).sort((x, y) => (s.xReversed ? y.p - x.p : x.p - y.p));
        const maxY = d.yMaxAbs || 1;
        order.forEach(({ p, i }, k) => {
            const tr = tb.createEl('tr');
            tr.createEl('td', { text: String(k + 1), cls: 'cs-muted' });
            tr.createEl('td', { text: p.toFixed(nm ? 4 : 2), cls: 'cs-mono' });
            const y = valueAt(d.px, d.py, p);
            if (nm) { tr.createEl('td', { text: (p * (s.sf || 400)).toFixed(2), cls: 'cs-mono' }); tr.createEl('td', { text: (100 * y / maxY).toFixed(1), cls: 'cs-mono' }); }
            else tr.createEl('td', { text: Math.abs(y) < 0.01 || Math.abs(y) > 1e5 ? y.toExponential(3) : y.toFixed(3), cls: 'cs-mono' });
            this.delCell(tr, () => v.removeAt('peak', i));
            tr.onclick = () => this.zoomTo(p, p);
        });
    }

    private panelIntegrals(b: HTMLElement, d: SpecDoc) {
        const v = this.viewer;
        if (d.spec.kind === 'CHROM') { this.panelChromIntegrals(b, d); return; }
        if (!isNMR(d)) { b.createDiv({ cls: 'cs-muted cs-pad', text: 'Integration is available for NMR spectra and chromatograms.' }); return; }
        const bar = b.createDiv({ cls: 'cs-btnrow' });
        this.btn(bar, 'Find', () => v.autoIntegrate());
        if (d.ann.integrals.length) this.btn(bar, 'Clear', () => v.clear('integrals'));
        if (!d.ann.integrals.length) { b.createDiv({ cls: 'cs-muted cs-small', text: 'Drag across a signal with the integration tool (I).' }); return; }
        const vals = integralValues(d).ints;
        const tb = this.table(b, ['#', 'From', 'To', 'Value', '']);
        d.ann.integrals.forEach((r, i) => {
            const tr = tb.createEl('tr');
            tr.createEl('td', { text: String(i + 1), cls: 'cs-muted' });
            tr.createEl('td', { text: r.from.toFixed(3), cls: 'cs-mono' }); tr.createEl('td', { text: r.to.toFixed(3), cls: 'cs-mono' });
            const isRef = d.ann.intRef?.kind === 'int' && d.ann.intRef.index === i;
            const td = tr.createEl('td', { cls: 'cs-mono cs-edit' + (isRef ? ' is-ref' : ''), text: vals[i].toFixed(2), attr: { 'aria-label': 'Click to set this value (normalises all integrals)' } });
            td.onclick = async (e) => { e.stopPropagation(); const s = await this.plugin.prompt('Integral value', vals[i].toFixed(2)); const n = s ? parseFloat(s.replace(',', '.')) : NaN; if (!isNaN(n)) { v.setNormalization('int', i, n); this.refresh(); } };
            this.delCell(tr, () => v.removeAt('int', i));
            tr.onclick = () => this.zoomTo(r.from, r.to);
        });
    }

    private panelMultiplets(b: HTMLElement, d: SpecDoc) {
        const v = this.viewer;
        if (!isNMR(d)) { b.createDiv({ cls: 'cs-muted cs-pad', text: 'Multiplet analysis is available for NMR spectra.' }); return; }
        const bar = b.createDiv({ cls: 'cs-btnrow' });
        this.btn(bar, 'Find', () => v.autoMultiplets());
        this.btn(bar, 'Copy report', () => { void navigator.clipboard.writeText(nmrReport(d)); new Notice('NMR report copied'); });
        if (d.ann.multiplets.length) this.btn(bar, 'Clear', () => v.clear('multiplets'));
        if (!d.ann.multiplets.length) { b.createDiv({ cls: 'cs-muted cs-small', text: 'Drag across a signal with the multiplet tool (M).' }); return; }
        const vals = integralValues(d).mults;
        const tb = this.table(b, ['δ (ppm)', 'Mult.', 'J (Hz)', 'nH', '']);
        const order = d.ann.multiplets.map((m, i) => ({ m, i })).sort((x, y) => y.m.center - x.m.center);
        for (const { m, i } of order) {
            const tr = tb.createEl('tr');
            tr.createEl('td', { cls: 'cs-mono', text: m.mult === 'm' ? `${m.from.toFixed(2)}–${m.to.toFixed(2)}` : m.center.toFixed(2) }).createDiv({ cls: 'cs-hint', text: (Math.abs(m.from - m.to) < 0.12 && signalHint(d, m.center)) || '' });
            const mt = tr.createEl('td', { cls: 'cs-edit', text: m.mult, attr: { 'aria-label': 'Click to change multiplicity' } });
            mt.onclick = (e) => {
                e.stopPropagation(); const menu = new Menu();
                for (const k of ['s', 'br s', 'd', 't', 'q', 'p', 'hept', 'dd', 'dt', 'td', 'ddd', 'qd', 'm']) menu.addItem((it) => it.setTitle(k).setChecked(m.mult === k).onClick(() => { v.updateMultiplet(i, { mult: k }); this.refresh(); }));
                menu.showAtMouseEvent(e);
            };
            const jt = tr.createEl('td', { cls: 'cs-mono cs-edit', text: m.J.length ? m.J.map((j) => j.toFixed(1)).join(', ') : '—', attr: { 'aria-label': 'Click to edit coupling constants' } });
            jt.onclick = async (e) => { e.stopPropagation(); const s = await this.plugin.prompt('Coupling constants J (Hz), comma separated', m.J.join(', ')); if (s === null) return; v.updateMultiplet(i, { J: s.split(/[,;\s]+/).map((q) => parseFloat(q)).filter((q) => !isNaN(q)).sort((a, c) => c - a) }); this.refresh(); };
            const isRef = d.ann.intRef?.kind === 'mult' && d.ann.intRef.index === i;
            const ht = tr.createEl('td', { cls: 'cs-mono cs-edit' + (isRef ? ' is-ref' : ''), text: vals[i].toFixed(2), attr: { 'aria-label': 'Click to set the number of nuclei (normalises all)' } });
            ht.onclick = async (e) => { e.stopPropagation(); const s = await this.plugin.prompt('Number of nuclei', String(Math.round(vals[i]))); const n = s ? parseFloat(s.replace(',', '.')) : NaN; if (!isNaN(n)) { v.setNormalization('mult', i, n); this.refresh(); } };
            this.delCell(tr, () => v.removeAt('mult', i));
            tr.onclick = () => this.zoomTo(m.from, m.to);
        }
        const rep = b.createDiv({ cls: 'cs-report' });
        rep.createDiv({ cls: 'cs-report-text', text: nmrReport(d) });
    }

    private panelInfo(b: HTMLElement, d: SpecDoc) {
        const t = b.createEl('table', { cls: 'cs-table cs-kv' });
        for (const [k, val] of d.spec.meta) { const tr = t.createEl('tr'); tr.createEl('td', { text: k, cls: 'cs-muted' }); tr.createEl('td', { text: val }); }
        const p = d.proc;
        if (isNMR(d)) {
            const sec = this.section(b, 'Applied processing');
            const lines = [d.useFid ? `FT: LB ${p.lb} Hz, ZF ×${p.zf}` : 'Spectrometer-processed data', `Phase: ${p.ph0.toFixed(1)}° / ${p.ph1.toFixed(1)}°`, `Baseline: ${p.baseline ? 'polynomial ' + p.baseline : 'none'}`, `Reference shift: ${p.ref.toFixed(4)} ppm`];
            lines.forEach((l) => sec.createDiv({ cls: 'cs-small', text: l }));
        }
        const src = this.section(b, 'Source');
        src.createDiv({ cls: 'cs-small cs-mono cs-wrap', text: d.spec.source.replace(/^local:/, 'computer: ') });
        if (d.saveTarget) src.createDiv({ cls: 'cs-small cs-mono cs-wrap cs-muted', text: 'Saves to: ' + d.saveTarget });
    }

    // ── structures ─────────────────────────────────────
    private structureMenu(m: Menu) {
        const d = this.active; const v = this.viewer; const ce = !!chemEdit();
        m.addItem((i) => i.setTitle('Paste structure (SMILES / molfile)   Ctrl+V').setIcon('clipboard-paste').onClick(() => void this.pasteStructure()));
        m.addItem((i) => i.setTitle(ce ? (d?.structure ? 'Edit structure in ChemEdit…' : 'Draw structure in ChemEdit…') : 'Draw structure… (needs ChemEdit)').setIcon('pencil').onClick(() => void this.drawStructure()));
        m.addItem((i) => i.setTitle('Enter SMILES…').setIcon('type').onClick(() => void this.enterSmiles()));
        m.addItem((i) => i.setTitle('Load structure file from vault…').setIcon('file').onClick(() => this.structureFromVault()));
        m.addItem((i) => i.setTitle('Remove structure').setIcon('trash-2').setDisabled(!d?.structure).onClick(() => v.removeStructure()));
        m.addSeparator();
        m.addItem((i) => i.setTitle('Show structure in plot').setChecked(v.showStructure).setDisabled(!d?.structure).onClick(() => { v.showStructure = !v.showStructure; v.requestDraw(); }));
        m.addItem((i) => i.setTitle('Atom numbers').setChecked(!!d?.structure?.numbers).setDisabled(!d?.structure).onClick(() => { if (d?.structure) { d.structure.numbers = !d.structure.numbers; v.requestDraw(); } }));
        m.addSeparator();
        m.addItem((i) => i.setTitle('Predicted spectrum overlay').setIcon('sparkles').setChecked(!!v.predOverlay).setDisabled(!d?.structure).onClick(() => v.togglePrediction()));
        m.addItem((i) => i.setTitle('Automatic assignment').setIcon('link').setDisabled(!d?.structure).onClick(() => v.runAssign()));
        if (d && (d.spec.kind === 'IR' || d.spec.kind === 'RAMAN')) m.addItem((i) => i.setTitle('Label IR bands (correlation table)').setIcon('tag').onClick(() => v.labelIR()));
        m.addItem((i) => i.setTitle('Clear assignments').setIcon('eraser').setDisabled(!d?.ann.assign.length).onClick(() => v.clearAssign()));
        m.addSeparator();
        m.addItem((i) => i.setTitle('New predicted ¹H spectrum…').setIcon('file-plus').onClick(() => void this.newPredicted('1H')));
        m.addItem((i) => i.setTitle('New predicted ¹³C spectrum…').setIcon('file-plus').onClick(() => void this.newPredicted('13C')));
    }

    private async pasteStructure() {
        let t = '';
        try { t = await navigator.clipboard.readText(); } catch { /* permission */ }
        if (!t.trim()) { new Notice('Clipboard is empty — copy a SMILES or molfile (e.g. from ChemEdit).'); return; }
        await this.attachStructure(t);
    }

    private async enterSmiles() {
        const v = await this.plugin.prompt('SMILES', this.active?.structure && !/V2000|V3000/.test(this.active.structure.data) ? this.active.structure.data : '');
        if (v) await this.attachStructure(v);
    }

    async drawStructure() {
        const cur = this.active?.structure; const init = cur ? (cur.molfile || cur.data) : '';
        const p = editStructure(init);
        if (!p) { new Notice('Install / enable the ChemEdit plugin to draw structures. You can still paste or type a SMILES.'); void this.enterSmiles(); return; }
        const data = await p; if (data) await this.attachStructure(data);
    }

    private structureFromVault() {
        new StructureFileModal(this.app, (path) => void (async () => {
            let t = await this.app.vault.adapter.read(path);
            if (/\.sdf$/i.test(path)) t = t.split('$$$$')[0];
            if (/\.(smi|smiles)$/i.test(path)) t = t.trim().split(/\s+/)[0];
            await this.attachStructure(t, path.split('/').pop()?.replace(/\.[^.]+$/, ''));
        })()).open();
    }

    async attachStructure(text: string, name?: string) {
        try {
            const { info, mol } = await makeStructure(text, name);
            if (!this.active) { this.addDoc(standalonePrediction(mol, info, '1H', 400, this.plugin.settings)); }
            else this.viewer.setStructure(info, mol);
            this.rightTab = 'structure'; this.refresh();
            const c = composition(mol);
            new Notice(`Structure attached: ${hillFormula(c)}${chemEdit() ? '' : ' (install ChemEdit for nicer 2D layouts)'}`);
        } catch (e) { new Notice('Could not read structure: ' + (e instanceof Error ? e.message : String(e))); }
    }

    private async newPredicted(nucleus?: '1H' | '13C') {
        let data = this.active?.structure?.molfile || this.active?.structure?.data || '';
        if (!data) {
            const ed = editStructure('');
            if (ed) data = await ed; else data = (await this.plugin.prompt('SMILES of the compound to predict', '')) || '';
        }
        if (!data) return;
        try {
            const { info, mol } = await makeStructure(data, this.active?.structure?.name);
            const sf = this.active?.spec.sf || 400;
            for (const nuc of nucleus ? [nucleus] : ['1H', '13C']) this.addDoc(standalonePrediction(mol, { ...info, pos: { ...info.pos } }, nuc, nuc === '13C' ? Math.round(sf / 3.977) : sf, this.plugin.settings));
            this.rightTab = 'structure'; this.refresh();
        } catch (e) { new Notice('Could not read structure: ' + (e instanceof Error ? e.message : String(e))); }
    }

    private stackChannels(d: SpecDoc) {
        const ch = d.spec.channels; if (!ch) return;
        ch.forEach((c, i) => {
            if (i === d.proc.channel) return;
            const o = newDoc({ ...d.spec, y: c.y, channels: undefined, title: `${d.spec.title} · ${c.name}` }, this.plugin.settings);
            this.docs.push(o); o.color = OVERLAY_COLORS[i % OVERLAY_COLORS.length]; this.overlay.add(o.id);
        });
        this.viewer.flags.stack = 'stack'; this.syncOverlays(); this.refresh();
    }

    private panelChromIntegrals(b: HTMLElement, d: SpecDoc) {
        const v = this.viewer;
        const bar = b.createDiv({ cls: 'cs-btnrow' });
        this.btn(bar, 'Auto integrate', () => { v.pushUndo(); chromAutoIntegrate(d, v.view.x0, v.view.x1); v.touched('ann'); }, 'wand-2', true);
        this.btn(bar, 'Copy table', () => { const vals = integralValues(d).ints; void navigator.clipboard.writeText(['RT (min)\tFrom\tTo\tArea %', ...d.ann.integrals.map((r, k) => `${this.apex(d, r).toFixed(3)}\t${r.from.toFixed(3)}\t${r.to.toFixed(3)}\t${vals[k].toFixed(2)}`)].join('\n')); new Notice('Peak table copied'); }, 'copy');
        if (d.ann.integrals.length) this.btn(bar, 'Clear', () => v.clear('integrals'));
        if (!d.ann.integrals.length) { b.createDiv({ cls: 'cs-muted cs-pad', text: 'No peaks integrated. Use “Auto integrate” or drag across a peak with the integration tool (I).' }); return; }
        const vals = integralValues(d).ints;
        const tb = this.table(b, ['#', 'RT (min)', 'From', 'To', 'Area %', '']);
        d.ann.integrals.map((r, i) => ({ r, i })).sort((p, q) => this.apex(d, p.r) - this.apex(d, q.r)).forEach(({ r, i }, k) => {
            const tr = tb.createEl('tr');
            tr.createEl('td', { text: String(k + 1), cls: 'cs-muted' });
            tr.createEl('td', { text: this.apex(d, r).toFixed(3), cls: 'cs-mono' });
            tr.createEl('td', { text: r.from.toFixed(3), cls: 'cs-mono' }); tr.createEl('td', { text: r.to.toFixed(3), cls: 'cs-mono' });
            tr.createEl('td', { text: vals[i].toFixed(2), cls: 'cs-mono' });
            this.delCell(tr, () => v.removeAt('int', i));
            tr.onclick = () => this.zoomTo(r.from, r.to);
        });
        const purity = Math.max(...vals);
        b.createDiv({ cls: 'cs-report' }).createDiv({ cls: 'cs-report-text', text: `Main peak: ${purity.toFixed(1)} area % (${d.ann.integrals.length} peaks).` });
    }

    private apex(d: SpecDoc, r: { from: number; to: number }) {
        let best = -1; for (let i = 0; i < d.px.length; i++) if (d.px[i] >= Math.min(r.from, r.to) && d.px[i] <= Math.max(r.from, r.to) && (best < 0 || d.py[i] > d.py[best])) best = i;
        return best >= 0 ? d.px[best] : (r.from + r.to) / 2;
    }

    private panelStructure(b: HTMLElement, d: SpecDoc) {
        const v = this.viewer; const ce = !!chemEdit();
        const sec = this.section(b, 'Structure');
        if (!d.structure) {
            sec.createDiv({ cls: 'cs-muted cs-small', text: 'Attach the structure of the compound to predict its spectrum and assign signals to atoms. Paste a SMILES or molfile (Ctrl+V), or draw it in ChemEdit.' });
            const r = sec.createDiv({ cls: 'cs-btnrow' });
            this.btn(r, 'Paste', () => void this.pasteStructure(), 'clipboard-paste', true);
            this.btn(r, ce ? 'Draw (ChemEdit)' : 'Draw…', () => void this.drawStructure(), 'pencil');
            this.btn(r, 'SMILES…', () => void this.enterSmiles(), 'type');
            this.btn(r, 'From file…', () => this.structureFromVault(), 'file');
            if (!ce) sec.createDiv({ cls: 'cs-muted cs-small', text: 'Tip: with the ChemEdit plugin installed you can draw and edit structures here, and layouts match ChemEdit.' });
            if (d.spec.kind === 'MS') this.hrmsSection(b, d, null);
            return;
        }
        const mol = ensureMol(d);
        const box = sec.createDiv({ cls: 'cs-struct-preview' });
        if (mol) {
            const W = 290, H = 190; const sp = new SvgPainter(W, H);
            const T = makeTheme(this.root, this.plugin.settings, false);
            const assigned = new Map<number, string>(); for (const q of d.ann.assign) for (const a of q.atoms) assigned.set(a, q.kind === 'mult' ? T.multiplet : T.peak);
            drawStructure(sp, mol, { x: 0, y: 0, w: W, h: H }, T, { numbers: true, hl: v.hl?.atoms || new Set(), hlColor: '#7c3aed', assigned, frame: false });
            const el = new DOMParser().parseFromString(sp.toString(), 'image/svg+xml').documentElement;
            box.appendChild(activeDocument.importNode(el, true));
            box.ondblclick = () => void this.drawStructure();
            const c = composition(mol);
            const t = sec.createEl('table', { cls: 'cs-table cs-kv' });
            const kv = (k: string, val: string) => { const tr = t.createEl('tr'); tr.createEl('td', { text: k, cls: 'cs-muted' }); tr.createEl('td', { text: val, cls: 'cs-mono' }); };
            kv('Formula', hillFormula(c)); kv('MW', avgMass(c).toFixed(2) + ' g/mol'); kv('Exact mass', exactMass(c).toFixed(4));
            kv('[M+H]⁺ / [M+Na]⁺', `${(exactMass(c) + 1.007276).toFixed(4)} / ${(exactMass(c) + 22.989218).toFixed(4)}`); kv('DBE', String(dbe(c)));
            if (!mol.hasCoords && !d.structure.molfile) sec.createDiv({ cls: 'cs-muted cs-small', text: 'Layout generated by ChemSpec. Install ChemEdit for publication-quality layouts.' });
        } else sec.createDiv({ cls: 'cs-card-msg is-error', text: 'Structure could not be read.' });
        const r = sec.createDiv({ cls: 'cs-btnrow' });
        this.btn(r, ce ? 'Edit (ChemEdit)' : 'Replace…', () => void (ce ? this.drawStructure() : this.enterSmiles()), 'pencil');
        this.btn(r, 'Paste', () => void this.pasteStructure(), 'clipboard-paste');
        this.btn(r, 'Copy SMILES', () => { void navigator.clipboard.writeText(d.structure!.data); new Notice('Copied'); }, 'copy');
        this.btn(r, 'Remove', () => v.removeStructure(), 'trash-2');

        if (d.spec.kind === 'MS') { this.hrmsSection(b, d, mol ? composition(mol) : null); return; }
        const pa = this.section(b, d.spec.kind === 'IR' ? 'Functional groups & bands' : 'Prediction & assignment');
        const r2 = pa.createDiv({ cls: 'cs-btnrow' });
        this.btn(r2, v.predOverlay ? 'Hide prediction' : 'Show prediction', () => v.togglePrediction(), 'sparkles');
        this.btn(r2, 'Auto-assign', () => v.runAssign(), 'link', true);
        if (d.ann.assign.length) this.btn(r2, 'Clear', () => v.clearAssign(), 'eraser');
        const res = v.lastAssign;
        if (res) {
            const q = pa.createDiv({ cls: 'cs-assign-summary is-' + res.quality });
            q.createSpan({ cls: 'cs-badge', text: res.quality === 'good' ? '✓ consistent' : res.quality === 'fair' ? '≈ partly consistent' : '✗ check structure' });
            q.createSpan({ text: ` ${res.assigned}/${res.total} ${d.spec.kind === 'IR' ? 'expected bands found' : 'signals assigned'}` + (!Number.isNaN(res.mad) ? ` · mean |Δδ| ${res.mad.toFixed(/13C/i.test(d.spec.nucleus || '') ? 1 : 2)} ppm` : '') });
            const ir = d.spec.kind === 'IR' || d.spec.kind === 'RAMAN';
            const tb = this.table(pa, ir ? ['Band', 'Range (cm⁻¹)', 'Found'] : ['Atoms', 'δ pred', isNMR(d) && !/13C/i.test(d.spec.nucleus || '') ? 'Mult. pred' : 'n', 'δ exp', 'Δ']);
            for (const row of res.rows) {
                const tr = tb.createEl('tr');
                if (ir) { tr.createEl('td', { text: row.label }); tr.createEl('td', { text: row.predMult || '', cls: 'cs-mono' }); tr.createEl('td', { text: row.exp !== null ? Math.round(row.exp) + ' ✓' : '—', cls: row.exp !== null ? 'cs-ok' : 'cs-bad' }); continue; }
                tr.createEl('td', { text: row.label + (row.exch ? ' (exch.)' : '') });
                tr.createEl('td', { text: row.pred.toFixed(/13C/i.test(d.spec.nucleus || '') ? 1 : 2), cls: 'cs-mono' });
                tr.createEl('td', { text: row.predMult ?? String(row.n), cls: 'cs-small' });
                tr.createEl('td', { text: row.exp !== null ? row.exp.toFixed(/13C/i.test(d.spec.nucleus || '') ? 1 : 2) : '—', cls: 'cs-mono' });
                const tol = /13C/i.test(d.spec.nucleus || '') ? 3 : 0.2;
                const dv = row.dev; tr.createEl('td', { text: dv !== null ? (dv >= 0 ? '+' : '') + dv.toFixed(2) : '—', cls: 'cs-mono ' + (dv === null ? 'cs-muted' : Math.abs(dv) <= tol ? 'cs-ok' : Math.abs(dv) <= tol * 2 ? 'cs-warn' : 'cs-bad') });
                tr.onmouseenter = () => { v.hl = { atoms: new Set(row.atoms), xs: row.exp !== null ? [row.exp] : [] }; v.requestDraw(); };
                tr.onmouseleave = () => { v.hl = null; v.requestDraw(); };
                tr.onclick = () => { if (row.exp !== null) this.zoomTo(row.exp + 0.15, row.exp - 0.15); };
            }
        } else if (d.ann.assign.length) {
            const tb = this.table(pa, ['δ', 'Assignment']);
            for (const q of [...d.ann.assign].sort((x, y) => y.x - x.x)) { const tr = tb.createEl('tr'); tr.createEl('td', { text: q.x.toFixed(isNMR(d) ? 2 : 0), cls: 'cs-mono' }); tr.createEl('td', { text: q.label }); tr.onmouseenter = () => { v.hl = { atoms: new Set(q.atoms), xs: [q.x] }; v.requestDraw(); }; tr.onmouseleave = () => { v.hl = null; v.requestDraw(); }; }
        } else pa.createDiv({ cls: 'cs-muted cs-small', text: isNMR(d) ? 'Auto-assign detects multiplets (if needed), predicts shifts from the structure and matches them, using shift, multiplicity and proton count. Hover a signal or an atom to see the link; right-click a multiplet to assign it by hand.' : 'Auto-assign labels picked bands with the functional groups of the structure and checks that the expected bands are present.' });
        pa.createDiv({ cls: 'cs-muted cs-small', text: 'Predictions use additive increment rules (typ. ±0.2 ppm ¹H, ±3 ppm ¹³C) — a guide, not a replacement for 2D NMR.' });
    }

    private hrmsSection(b: HTMLElement, d: SpecDoc, comp: Record<string, number> | null) {
        const sec = this.section(b, 'HRMS / isotope pattern');
        const r = this.row(sec, 'Formula');
        const fin = r.createEl('input', { type: 'text', cls: 'cs-num', value: comp ? hillFormula(comp) : '' }); fin.addClass('cs-full-width');
        const ar = this.row(sec, 'Adduct');
        const sel = ar.createEl('select', { cls: 'dropdown' }); ADDUCTS.forEach((a) => sel.createEl('option', { text: a.name, value: a.name }));
        const out = sec.createDiv();
        const run = () => {
            out.empty();
            try {
                const c = fin.value.trim() ? parseFormulaSafe(fin.value) : null; if (!c) return;
                const res = hrmsCheck(c, adductByName(sel.value), d);
                const t = out.createEl('table', { cls: 'cs-table cs-kv' });
                const kv = (k: string, val: string, cls = '') => { const tr = t.createEl('tr'); tr.createEl('td', { text: k, cls: 'cs-muted' }); tr.createEl('td', { text: val, cls: 'cs-mono ' + cls }); };
                kv('Ion', `${res.formula} ${res.adduct}`); kv('Calculated m/z', res.mz.toFixed(4));
                kv('Found m/z', res.observed !== null ? res.observed.toFixed(4) : 'not found (±20 ppm)');
                if (res.ppm !== null) kv('Error', `${res.ppm >= 0 ? '+' : ''}${res.ppm.toFixed(2)} ppm`, Math.abs(res.ppm) <= 5 ? 'cs-ok' : 'cs-bad');
                const pt = this.table(out, ['m/z', 'calc. %', 'found %']);
                for (const p of res.pattern) { const tr = pt.createEl('tr'); tr.createEl('td', { text: p.mz.toFixed(4), cls: 'cs-mono' }); tr.createEl('td', { text: p.rel.toFixed(1), cls: 'cs-mono' }); tr.createEl('td', { text: p.obs !== undefined ? p.obs.toFixed(1) : '—', cls: 'cs-mono' }); }
                const br = out.createDiv({ cls: 'cs-btnrow' });
                this.btn(br, 'Overlay calculated pattern', () => { const o = patternDoc(res, this.plugin.settings); this.viewer.predOverlay = o; this.viewer.setRange(res.mz - 2, res.mz + 6); }, 'sparkles', true);
                this.btn(br, 'Copy HRMS line', () => { void navigator.clipboard.writeText(`HRMS (ESI) m/z: ${res.adduct} calcd for ${res.ion} ${res.mz.toFixed(4)}; found ${res.observed !== null ? res.observed.toFixed(4) : '—'}.`); new Notice('HRMS line copied'); }, 'copy');
            } catch (e) { out.createDiv({ cls: 'cs-card-msg is-error', text: e instanceof Error ? e.message : String(e) }); }
        };
        fin.onchange = run; sel.onchange = run; run();
    }

}
