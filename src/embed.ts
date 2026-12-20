// ─────────────────────────────────────────────────────────────
//  Compact spectrum card for notes (embeds, code blocks, file view)
// ─────────────────────────────────────────────────────────────
import { Menu, Notice, setIcon } from 'obsidian';
import type ChemSpecPlugin from './main';
import { KIND_LABEL, SpecDoc } from './types';
import { Tool, TOOL_INFO, Viewer } from './viewer';
import { isNMR } from './scene';
import { nmrReport, peakReport } from './docio';
import { download, safeName } from './workspace';
import { makeStructure } from './analysis';
import { chemEdit, editStructure } from './chem/chemedit';

export interface CardOptions { height?: number | 'fill'; stack?: 'stack' | 'overlay'; range?: [number, number]; labels?: boolean; }

export class SpectrumCard {
    readonly el: HTMLElement;
    private head: HTMLElement;
    private body: HTMLElement;
    viewer: Viewer | null = null;
    private docs: SpecDoc[] = [];
    private toolBtns = new Map<Tool, HTMLElement>();
    private saveBtn: HTMLElement | null = null;

    constructor(parent: HTMLElement, private plugin: ChemSpecPlugin, private opts: CardOptions = {}) {
        this.el = parent.createDiv({ cls: 'cs-card' });
        if (opts.height === 'fill') this.el.addClass('is-fill');
        else { this.el.addClass('has-height'); this.el.setCssProps({ '--cs-card-height': `${opts.height || plugin.settings.canvasHeight}px` }); }
        this.head = this.el.createDiv({ cls: 'cs-card-head' });
        this.body = this.el.createDiv({ cls: 'cs-card-body' });
        this.body.createDiv({ cls: 'cs-card-msg', text: 'Loading spectrum…' });
        // keep Live Preview from entering edit mode when interacting
        for (const ev of ['click', 'mousedown', 'dblclick']) this.el.addEventListener(ev, (e) => e.stopPropagation());
    }

    async load(fn: () => Promise<SpecDoc[]>) {
        try { this.show(await fn()); }
        catch (e) { this.error(e instanceof Error ? e.message : String(e)); }
    }

    error(msg: string) {
        this.body.empty(); this.head.empty();
        const m = this.body.createDiv({ cls: 'cs-card-msg is-error' });
        setIcon(m.createSpan(), 'alert-triangle'); m.createSpan({ text: ' ' + msg });
    }

    show(docs: SpecDoc[]) {
        if (!docs.length) { this.error('Nothing to display'); return; }
        this.docs = docs; const doc = docs[0];
        this.body.empty();
        const v = new Viewer(this.body, {
            settings: this.plugin.settings,
            prompt: (t, val) => this.plugin.prompt(t, val),
            onChange: () => this.refresh(),
            extraMenu: (m) => this.moreItems(m),
            editStructure: () => void this.editStructure(),
        }, true);
        this.viewer = v;
        if (this.opts.stack) v.flags.stack = this.opts.stack;
        if (this.opts.labels === false) v.flags.peakLabels = false;
        v.setDoc(doc);
        v.setOverlays(docs.slice(1));
        if (this.opts.range) v.setRange(this.opts.range[0], this.opts.range[1]);
        this.buildHead();
        this.refresh();
    }

    destroy() { this.viewer?.destroy(); }

    async attachStructure(text: string, name?: string, opts: { predict?: boolean; assign?: boolean } = {}) {
        const v = this.viewer; if (!v) return;
        try {
            const { info, mol } = await makeStructure(text, name);
            v.setStructure(info, mol); v.doc.dirty = false;
            if (opts.assign) v.runAssign();
            if (opts.predict) v.togglePrediction(true);
            this.refresh();
        } catch (e) { new Notice('ChemSpec structure: ' + (e instanceof Error ? e.message : String(e))); }
    }

    private async editStructure() {
        const v = this.viewer; if (!v) return;
        const cur = v.doc.structure;
        const p = editStructure(cur ? (cur.molfile || cur.data) : '');
        if (!p) {
            const t = await this.plugin.prompt('SMILES (install ChemEdit to draw structures)', cur && !cur.molfile ? cur.data : '');
            if (t) await this.attachStructure(t);
            return;
        }
        const data = await p; if (data) await this.attachStructure(data, cur?.name);
    }

    private buildHead() {
        const h = this.head; h.empty(); const v = this.viewer; if (!v) return;
        const d = v.doc; const s = d.spec;
        const t = h.createDiv({ cls: 'cs-card-title' });
        t.createSpan({ cls: `cs-badge kind-${s.kind.toLowerCase()}`, text: KIND_LABEL[s.kind] + (isNMR(d) && s.nucleus ? ` ${s.nucleus}` : '') });
        t.createSpan({ cls: 'cs-card-name', text: this.docs.length > 1 ? `${s.title} + ${this.docs.length - 1}` : s.title });
        if (isNMR(d)) t.createSpan({ cls: 'cs-muted cs-card-meta', text: `${(s.sf || 0).toFixed(0)} MHz · ${s.solvent || ''}` });
        const tools = h.createDiv({ cls: 'cs-card-tools' });
        const list: Tool[] = isNMR(d) ? ['zoom', 'pan', 'peak', 'integrate', 'multiplet'] : ['zoom', 'pan', 'peak'];
        this.toolBtns.clear();
        for (const tl of list) {
            const b = tools.createDiv({ cls: 'cs-tb-btn', attr: { 'aria-label': TOOL_INFO[tl].label } });
            setIcon(b, TOOL_INFO[tl].icon); b.onclick = () => { v.setTool(tl); this.refresh(); };
            this.toolBtns.set(tl, b);
        }
        tools.createDiv({ cls: 'cs-tb-sep' });
        const full = tools.createDiv({ cls: 'cs-tb-btn', attr: { 'aria-label': 'Default view' } }); setIcon(full, 'maximize-2'); full.onclick = () => v.resetView();
        const undo = tools.createDiv({ cls: 'cs-tb-btn', attr: { 'aria-label': 'Undo' } }); setIcon(undo, 'undo-2'); undo.onclick = () => v.undo();
        const more = tools.createDiv({ cls: 'cs-tb-btn', attr: { 'aria-label': 'More' } }); setIcon(more, 'more-horizontal');
        more.onclick = (e) => { const m = new Menu(); this.moreItems(m); m.showAtMouseEvent(e); };
        if (isNMR(d) && (d.saveTarget || d.spec.source)) {
            this.saveBtn = tools.createDiv({ cls: 'cs-tb-btn cs-save', attr: { 'aria-label': 'Save processing (.nmr)' } }); setIcon(this.saveBtn, 'save');
            this.saveBtn.onclick = () => void this.save();
        }
        const open = tools.createDiv({ cls: 'cs-tb-btn', attr: { 'aria-label': 'Open in ChemSpec workspace' } }); setIcon(open, 'external-link');
        open.onclick = () => void this.plugin.openInWorkspace(this.docs);
    }

    private async save() {
        const d = this.viewer?.doc; if (!d) return;
        if (!d.saveTarget) { new Notice('This spectrum cannot be saved from here — open it in the workspace.'); return; }
        await this.plugin.saveDoc(d); this.refresh();
    }

    private moreItems(m: Menu) {
        const v = this.viewer; if (!v) return; const d = v.doc; const n = isNMR(d);
        m.addItem((i) => i.setTitle('Auto peak picking').setIcon('wand-2').onClick(() => v.autoPeaks()));
        if (n) {
            m.addItem((i) => i.setTitle('Auto multiplet analysis').setIcon('wand-2').onClick(() => v.autoMultiplets()));
            m.addItem((i) => i.setTitle('Auto integration').setIcon('sigma').onClick(() => v.autoIntegrate()));
            m.addItem((i) => i.setTitle('Auto phase').setIcon('rotate-cw').onClick(() => v.autoPhase()));
            m.addItem((i) => i.setTitle('Baseline correction').setIcon('activity').setChecked(!!d.proc.baseline).onClick(() => v.setProc({ baseline: d.proc.baseline ? 0 : 3 })));
            m.addItem((i) => i.setTitle('Reference to solvent').setIcon('target').onClick(() => v.referenceSolvent()));
        }
        if (d.spec.kind === 'CV') {
            m.addItem((i) => i.setTitle('Find Epa / Epc').setIcon('mountain').onClick(() => v.cvFindPeaks(false)));
            m.addItem((i) => i.setTitle('Reference to Fc⁺/Fc').setIcon('target').onClick(() => v.cvFindPeaks(true)));
        }
        m.addSeparator();
        m.addItem((i) => i.setTitle(d.structure ? (chemEdit() ? 'Edit structure (ChemEdit)' : 'Replace structure…') : (chemEdit() ? 'Draw structure (ChemEdit)…' : 'Add structure (SMILES)…')).setIcon('hexagon').onClick(() => void this.editStructure()));
        m.addItem((i) => i.setTitle('Paste structure').setIcon('clipboard-paste').onClick(async () => { try { const t = await navigator.clipboard.readText(); if (t.trim()) await this.attachStructure(t); } catch { new Notice('Clipboard not available'); } }));
        if (d.structure) {
            m.addItem((i) => i.setTitle(v.predOverlay ? 'Hide predicted spectrum' : 'Show predicted spectrum').setIcon('sparkles').onClick(() => v.togglePrediction()));
            m.addItem((i) => i.setTitle('Auto-assign').setIcon('link').onClick(() => v.runAssign()));
            m.addItem((i) => i.setTitle('Remove structure').setIcon('trash-2').onClick(() => v.removeStructure()));
        }
        m.addSeparator();
        m.addItem((i) => i.setTitle('Peak labels').setChecked(v.flags.peakLabels).onClick(() => { v.flags.peakLabels = !v.flags.peakLabels; v.requestDraw(); }));
        if (n) m.addItem((i) => i.setTitle('Integrals').setChecked(v.flags.integrals).onClick(() => { v.flags.integrals = !v.flags.integrals; v.requestDraw(); }));
        if (n) m.addItem((i) => i.setTitle('Multiplets').setChecked(v.flags.multiplets).onClick(() => { v.flags.multiplets = !v.flags.multiplets; v.requestDraw(); }));
        if (this.docs.length > 1) m.addItem((i) => i.setTitle(v.flags.stack === 'stack' ? 'Superimpose spectra' : 'Stack spectra').setIcon('layers').onClick(() => { v.flags.stack = v.flags.stack === 'stack' ? 'overlay' : 'stack'; v.requestDraw(); }));
        m.addSeparator();
        if (n) m.addItem((i) => i.setTitle('Copy NMR report').setIcon('clipboard-copy').setDisabled(!d.ann.multiplets.length).onClick(() => { void navigator.clipboard.writeText(nmrReport(d)); new Notice('NMR report copied'); }));
        m.addItem((i) => i.setTitle('Copy peak list').setIcon('clipboard-copy').setDisabled(!d.ann.peaks.length).onClick(() => { void navigator.clipboard.writeText(peakReport(d, this.plugin.settings.peakDecimals)); new Notice('Peak list copied'); }));
        m.addItem((i) => i.setTitle('Export SVG').setIcon('image').onClick(() => download(safeName(d.spec.title) + '.svg', v.exportSVG(), 'image/svg+xml')));
        m.addItem((i) => i.setTitle('Export PNG').setIcon('image').onClick(async () => { const b = await v.exportPNG(); if (b) download(safeName(d.spec.title) + '.png', b, 'image/png'); }));
        m.addSeparator();
        m.addItem((i) => i.setTitle('Clear annotations').setIcon('trash-2').onClick(() => v.clear('all')));
    }

    private refresh() {
        const v = this.viewer; if (!v) return;
        for (const [t, b] of this.toolBtns) b.toggleClass('is-active', v.tool === t);
        if (this.saveBtn) this.saveBtn.toggleClass('is-dirty', v.doc.dirty);
    }
}
