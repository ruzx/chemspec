// ─────────────────────────────────────────────────────────────
//  Interactive spectrum viewer (shared by workspace and embeds)
// ─────────────────────────────────────────────────────────────
import { Menu, Notice } from 'obsidian';
import { ChemSpecSettings, Multiplet, ProcParams, SpecDoc, ViewState } from './types';
import { findReference } from './reference';
import { analyzeDoc, autoPhaseDoc, referenceDoc } from './pipeline';
import {
    CanvasPainter, Layout, Scene, SceneFlags, SvgPainter, computeLayout, cvScale, defaultView, isNMR, makeTheme,
    pxToX, renderScene, segmentRange, yMap,
} from './scene';
import {
    analyzeMultiplet, autoPhase, estimateNoise, findRegions, indexOf, integrate, nearestMax, phaseInput, pickPeaks,
    processDoc, prominentPeaks, range, valueAt,
} from './processing';
import { integralValues } from './docio';
import { AssignResult, autoAssign, chromAutoIntegrate, ensureMol, labelIRGeneric, predictedDoc } from './analysis';
import type { Mol } from './chem/mol';
import type { AtomPos } from './structdraw';
import { StructureInfo } from './types';

export type Tool = 'zoom' | 'pan' | 'peak' | 'integrate' | 'multiplet' | 'phase' | 'reference' | 'cursor';

export const TOOL_INFO: Record<Tool, { label: string; icon: string; hint: string }> = {
    zoom: { label: 'Zoom', icon: 'zoom-in', hint: 'Drag to zoom a region · double-click: full view' },
    pan: { label: 'Pan', icon: 'hand', hint: 'Drag to move the spectrum' },
    cursor: { label: 'Cursor', icon: 'crosshair', hint: 'Read values under the cursor' },
    peak: { label: 'Peak picking', icon: 'mountain', hint: 'Click a peak, or drag a box: its height sets the threshold' },
    integrate: { label: 'Integration', icon: 'sigma', hint: 'Drag across a signal to integrate it' },
    multiplet: { label: 'Multiplet analysis', icon: 'brackets', hint: 'Drag across a signal to analyse the multiplet' },
    phase: { label: 'Phase correction', icon: 'rotate-cw', hint: 'Drag up/down: PH0 · Shift-drag: PH1 · Alt-click: set pivot' },
    reference: { label: 'Reference', icon: 'crosshair', hint: 'Click a peak and enter its true chemical shift' },
};

export interface CursorInfo { x: number; y: number; hz?: number; dx?: number; dhz?: number; unit: string; }

export interface ViewerHost {
    settings: ChemSpecSettings;
    prompt(title: string, value: string): Promise<string | null>;
    onChange?(what: 'ann' | 'proc' | 'view' | 'tool' | 'doc'): void;
    onCursor?(info: CursorInfo | null): void;
    extraMenu?(menu: Menu): void;
    onAssign?(r: AssignResult | null): void;
    editStructure?(): void;
}

interface Snapshot { ann: string; proc: string; }

type Drag =
    | { kind: 'pan'; sx: number; sy: number; v: ViewState }
    | { kind: 'box'; tool: Tool; sx: number; sy: number; ex: number; ey: number }
    | { kind: 'phase'; sy: number; ph0: number; ph1: number; shift: boolean }
    | { kind: 'inset'; sx: number; sy: number; pos: StructureInfo['pos']; resize: boolean };

export class Viewer {
    readonly el: HTMLElement;
    private canvas: HTMLCanvasElement;
    private readout: HTMLElement;
    doc!: SpecDoc;
    overlays: SpecDoc[] = [];
    view!: ViewState;
    tool: Tool = 'zoom';
    flags: SceneFlags;
    private undoStack: Snapshot[] = [];
    private redoStack: Snapshot[] = [];
    private zoomStack: ViewState[] = [];
    private L: Layout | null = null;
    private drag: Drag | null = null;
    private hover: { x: number; y: number } | null = null;
    private pending = false;
    private active = false;
    private pointers = new Map<number, { x: number; y: number }>();
    private pinch: { d: number; v: ViewState; cx: number } | null = null;
    private ro: ResizeObserver;
    private lastAtoms: AtomPos[] = [];
    private lastInset: { x: number; y: number; w: number; h: number } | null = null;
    hl: { atoms: Set<number>; xs: number[] } | null = null;
    predOverlay: SpecDoc | null = null;
    showStructure = true;
    lastAssign: AssignResult | null = null;

    constructor(parent: HTMLElement, private host: ViewerHost, private compact = false) {
        const st = host.settings;
        this.flags = { peakLabels: st.showPeakLabels, integrals: st.showIntegrals, multiplets: st.showMultiplets, grid: st.showGrid, legend: st.showLegend, stack: 'stack' };
        this.el = parent.createDiv({ cls: 'cs-plot' });
        this.el.tabIndex = 0;
        this.canvas = this.el.createEl('canvas');
        this.readout = this.el.createDiv({ cls: 'cs-readout' });
        this.ro = new ResizeObserver(() => this.requestDraw());
        this.ro.observe(this.el);
        this.bind();
    }

    destroy() { this.ro.disconnect(); }

    // ── document ───────────────────────────────────────
    setDoc(doc: SpecDoc, keepView = false) {
        const prev = this.doc;
        this.doc = doc;
        if (prev !== doc) { this.predOverlay = null; this.hl = null; this.lastAssign = null; }
        if (!keepView || !prev || prev.spec.kind !== doc.spec.kind) this.view = doc.view ? { ...doc.view } : defaultView(doc, this.host.settings);
        this.undoStack = []; this.redoStack = []; this.zoomStack = [];
        if (doc.spec.kind !== 'NMR' && ['phase', 'reference', 'multiplet'].includes(this.tool)) this.tool = 'zoom';
        this.updateCursor();
        this.requestDraw();
    }

    setOverlays(o: SpecDoc[]) { this.overlays = o.filter((d) => d !== this.doc); this.requestDraw(); }

    setTool(t: Tool) {
        if (this.doc && !isNMR(this.doc) && (t === 'phase' || t === 'multiplet' || t === 'reference')) { new Notice('This tool is only available for NMR spectra.'); return; }
        this.tool = t;
        if (t === 'phase' && this.doc && isNaN(this.doc.proc.pivot)) {
            // pivot on the tallest signal
            let k = 0; for (let i = 0; i < this.doc.py.length; i++) if (Math.abs(this.doc.py[i]) > Math.abs(this.doc.py[k])) k = i;
            this.doc.proc.pivot = this.doc.px[k];
        }
        this.updateCursor();
        this.host.onChange?.('tool');
        this.requestDraw();
    }

    private updateCursor() {
        this.el.removeClass('is-grabbing');
        this.el.dataset.tool = this.tool;
    }

    // ── drawing ────────────────────────────────────────
    requestDraw() {
        if (this.pending) return; this.pending = true;
        window.requestAnimationFrame(() => { this.pending = false; this.draw(); });
    }

    scene(paper = false, title?: string): Scene {
        const ov = this.predOverlay ? [...this.overlays, this.predOverlay] : this.overlays;
        return { doc: this.doc, overlays: ov, view: this.view, st: this.host.settings, theme: makeTheme(this.el, this.host.settings, paper), flags: this.flags, compact: this.compact, pivot: this.tool === 'phase' ? this.doc.proc.pivot : undefined, title,
            mol: ensureMol(this.doc), res: paper ? undefined : window.devicePixelRatio || 1, structure: this.doc.structure, showStructure: this.showStructure, hl: paper ? undefined : this.hl || undefined };
    }

    draw() {
        if (!this.doc) return;
        const r = this.el.getBoundingClientRect(); if (r.width < 10 || r.height < 10) return;
        const dpr = window.devicePixelRatio || 1;
        const W = Math.round(r.width * dpr), H = Math.round(r.height * dpr);
        if (this.canvas.width !== W || this.canvas.height !== H) { this.canvas.width = W; this.canvas.height = H; }
        const ctx = this.canvas.getContext('2d'); if (!ctx) return;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        const sc = this.scene();
        const L = computeLayout(sc, r.width, r.height); this.L = L;
        const p = new CanvasPainter(ctx);
        const res = renderScene(p, sc, L); this.lastAtoms = res.atoms; this.lastInset = res.inset;
        if (res.inset && this.hover && this.inInset(this.hover.x, this.hover.y)) { const b = res.inset; p.rect(b.x, b.y, b.w, b.h, undefined, sc.theme.grid, 1); p.segs([b.x + b.w - 9, b.y + b.h - 3, b.x + b.w - 3, b.y + b.h - 9, b.x + b.w - 6, b.y + b.h - 3, b.x + b.w - 3, b.y + b.h - 6], sc.theme.muted, 1); }
        this.drawInteraction(p, sc, L);
    }

    private drawInteraction(p: CanvasPainter, sc: Scene, L: Layout) {
        const T = sc.theme; const d = this.drag;
        if (d && d.kind === 'box') {
            const x1 = Math.min(d.sx, d.ex), w = Math.abs(d.ex - d.sx);
            if (d.tool === 'zoom') {
                const free = !isNMR(this.doc) && Math.abs(d.ey - d.sy) > 8;
                const y1 = free ? Math.min(d.sy, d.ey) : L.t, h = free ? Math.abs(d.ey - d.sy) : L.b - L.t;
                p.rect(x1, y1, w, h, 'rgba(37,99,235,0.10)', 'rgba(37,99,235,0.7)', 1);
            } else if (d.tool === 'peak') {
                const yy = Math.max(L.t, Math.min(L.b, d.ey));
                p.rect(x1, this.doc.spec.peaksDown ? yy : L.t, w, this.doc.spec.peaksDown ? L.b - yy : yy - L.t, 'rgba(234,179,8,0.12)');
                p.segs([x1, yy, x1 + w, yy], T.peak, 1.2, [4, 3]);
            } else {
                const col = d.tool === 'integrate' ? T.integral : T.multiplet;
                p.rect(x1, L.t, w, L.b - L.t, col + '22');
                p.segs([x1, L.t, x1, L.b, x1 + w, L.t, x1 + w, L.b], col, 1);
                if (isNMR(this.doc)) {
                    const a = pxToX(L, this.view, d.sx), b = pxToX(L, this.view, d.ex);
                    p.text(`${Math.abs(a - b).toFixed(3)} ppm · ${(Math.abs(a - b) * (this.doc.spec.sf || 400)).toFixed(1)} Hz`, x1 + w / 2, L.t + 12, { color: col, size: 10.5, align: 'center', base: 'middle', weight: 600 });
                }
            }
        }
        if (this.hover && !this.drag && this.tool !== 'pan') {
            const hx = this.hover.x;
            if (hx >= L.l && hx <= L.r) p.segs([hx, L.t, hx, L.b], T.muted, 0.7, [2, 3], 0.8);
            if (!isNMR(this.doc) && this.hover.y >= L.t && this.hover.y <= L.b) p.segs([L.l, this.hover.y, L.r, this.hover.y], T.muted, 0.7, [2, 3], 0.6);
        }
    }

    // ── geometry helpers ───────────────────────────────
    private loc(e: { clientX: number; clientY: number }) { const r = this.el.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }
    private xAt(px: number) { return this.L ? pxToX(this.L, this.view, px) : 0; }
    private ppmPerPx() { return this.L ? Math.abs(this.view.x1 - this.view.x0) / (this.L.r - this.L.l) : 0; }

    cursorInfo(px: number, py: number): CursorInfo | null {
        if (!this.L || !this.doc) return null;
        const x = this.xAt(px); const s = this.doc.spec;
        let y: number;
        if (isNMR(this.doc) || s.stick) y = valueAt(this.doc.px, this.doc.py, x);
        else y = yMap(this.scene(), this.L, this.doc, 0).fromPx(py);
        const cv = cvScale(this.doc);
        const info: CursorInfo = { x, y: y * cv.f, unit: s.kind === 'NMR' ? 'ppm' : s.kind === 'CV' ? 'V' : '' };
        if (isNMR(this.doc)) info.hz = x * (s.sf || 400);
        const d = this.drag;
        if (d && d.kind === 'box') { const a = this.xAt(d.sx), b = this.xAt(d.ex); info.dx = Math.abs(a - b); if (isNMR(this.doc)) info.dhz = info.dx * (s.sf || 400); }
        return info;
    }

    private showReadout(px: number, py: number) {
        const info = this.cursorInfo(px, py);
        this.host.onCursor?.(info);
        if (!this.compact || !info) { this.readout.hide(); return; }
        const s = this.doc.spec;
        const dec = s.kind === 'NMR' ? 3 : s.kind === 'CV' ? 3 : 1;
        let t = `${info.x.toFixed(dec)} ${info.unit}`;
        if (info.hz !== undefined) t += ` · ${info.hz.toFixed(1)} Hz`;
        if (info.dx !== undefined) t += ` · Δ ${info.dx.toFixed(dec)}${info.dhz !== undefined ? ` (${info.dhz.toFixed(1)} Hz)` : ''}`;
        this.readout.setText(t); this.readout.show();
    }

    // ── undo / redo ────────────────────────────────────
    private snap(): Snapshot { return { ann: JSON.stringify(this.doc.ann), proc: JSON.stringify(this.doc.proc) }; }
    pushUndo() { this.undoStack.push(this.snap()); if (this.undoStack.length > 100) this.undoStack.shift(); this.redoStack = []; }
    private restore(s: Snapshot) {
        const procChanged = s.proc !== JSON.stringify(this.doc.proc);
        this.doc.ann = JSON.parse(s.ann) as SpecDoc['ann']; this.doc.proc = JSON.parse(s.proc) as SpecDoc['proc'];
        if (this.doc.proc.pivot === null) this.doc.proc.pivot = NaN;
        if (procChanged) processDoc(this.doc);
        this.touched(procChanged ? 'proc' : 'ann');
    }
    undo() { const s = this.undoStack.pop(); if (!s) { new Notice('Nothing to undo'); return; } this.redoStack.push(this.snap()); this.restore(s); }
    redo() { const s = this.redoStack.pop(); if (!s) return; this.undoStack.push(this.snap()); this.restore(s); }
    get canUndo() { return this.undoStack.length > 0; }
    get canRedo() { return this.redoStack.length > 0; }

    touched(what: 'ann' | 'proc' | 'view') {
        if (what !== 'view') this.doc.dirty = true;
        this.doc.view = { ...this.view };
        this.host.onChange?.(what);
        this.requestDraw();
    }

    // ── view commands ──────────────────────────────────
    private pushZoom() { this.zoomStack.push({ ...this.view }); if (this.zoomStack.length > 50) this.zoomStack.shift(); }
    fullView() { this.pushZoom(); const v = defaultView(this.doc, this.host.settings); if (isNMR(this.doc)) { let lo = Infinity, hi = -Infinity; for (const x of [this.doc.px[0], this.doc.px[this.doc.px.length - 1]]) { lo = Math.min(lo, x); hi = Math.max(hi, x); } v.x0 = hi; v.x1 = lo; v.ys = this.view.ys; } this.view = v; this.touched('view'); }
    resetView() { this.pushZoom(); this.view = defaultView(this.doc, this.host.settings); this.touched('view'); }
    prevZoom() { const v = this.zoomStack.pop(); if (v) { this.view = v; this.touched('view'); } }
    zoomX(f: number, centrePx?: number) {
        if (!this.L) return;
        const c = centrePx !== undefined ? this.xAt(centrePx) : (this.view.x0 + this.view.x1) / 2;
        this.view.x0 = c + (this.view.x0 - c) * f; this.view.x1 = c + (this.view.x1 - c) * f; this.touched('view');
    }
    zoomY(f: number, centrePy?: number) {
        if (isNMR(this.doc)) { this.view.ys *= 1 / f; this.touched('view'); return; }
        if (!this.L) return;
        const ym = yMap(this.scene(), this.L, this.doc, 0);
        const c = centrePy !== undefined ? ym.fromPx(centrePy) : (this.view.yMin + this.view.yMax) / 2;
        this.view.yMin = c + (this.view.yMin - c) * f; this.view.yMax = c + (this.view.yMax - c) * f; this.touched('view');
    }
    setRange(a: number, b: number) { this.pushZoom(); const rev = this.doc.spec.xReversed; this.view.x0 = rev ? Math.max(a, b) : Math.min(a, b); this.view.x1 = rev ? Math.min(a, b) : Math.max(a, b); this.touched('view'); }
    fitY() {
        if (!this.L) return;
        const x = this.doc.px, y = this.doc.py;
        let i0 = indexOf(x, this.view.x0), i1 = indexOf(x, this.view.x1); if (i0 > i1) [i0, i1] = [i1, i0];
        const [mn, mx] = range(y, i0, i1);
        if (isNMR(this.doc)) { this.view.ys = (this.doc.yDisp / Math.max(Math.abs(mx), 1e-30)); this.view.yOff = 0; }
        else { const pad = (mx - mn) * 0.06 || 1; this.view.yMin = mn - pad; this.view.yMax = mx + pad; }
        this.touched('view');
    }

    // ── processing ─────────────────────────────────────
    setProc(p: Partial<ProcParams>, undoable = true) {
        if (undoable) this.pushUndo();
        const oldRef = this.doc.proc.ref;
        Object.assign(this.doc.proc, p);
        if (p.ref !== undefined && p.ref !== oldRef) this.shiftAnnotations(p.ref - oldRef);
        processDoc(this.doc);
        this.touched('proc');
    }
    setUseFid(on: boolean) { if (!this.doc.spec.fid) return; this.pushUndo(); this.doc.useFid = on; this.doc.cache = {}; processDoc(this.doc); this.fitY(); this.touched('proc'); }

    private shiftAnnotations(d: number) {
        const a = this.doc.ann;
        a.peaks = a.peaks.map((p) => p + d);
        a.integrals.forEach((i) => { i.from += d; i.to += d; });
        a.multiplets.forEach((m) => { m.from += d; m.to += d; m.center += d; m.peaks = m.peaks.map((p) => p + d); });
        a.marks.forEach((m) => { m.x += d; });
        this.view.x0 += d; this.view.x1 += d;
        if (!isNaN(this.doc.proc.pivot)) this.doc.proc.pivot += d;
    }

    autoPhase() {
        if (!isNMR(this.doc)) return;
        const inp = phaseInput(this.doc); if (!inp) return;
        const pv = this.doc.proc.pivot;
        const frac = isNaN(pv) ? 0.5 : indexOf(inp.x, pv - this.doc.proc.ref) / (inp.x.length - 1);
        const r = autoPhase(inp.re, inp.im, frac);
        this.setProc({ ph0: r.ph0, ph1: r.ph1 });
        new Notice(`Auto phase: PH0 = ${r.ph0.toFixed(1)}°, PH1 = ${r.ph1.toFixed(1)}°`);
    }

    referenceSolvent(name?: string) {
        const h = findReference(this.doc, name);
        if (!h) { new Notice(name ? `No ${name} signal found near its expected position.` : 'No clear solvent or TMS signal, so the axis is left as recorded. To set it yourself, use “Click a peak”.'); return; }
        const d = h.target - h.pos;
        this.setProc({ ref: this.doc.proc.ref + d });
        new Notice(`Referenced to ${h.label}, δ ${h.target.toFixed(2)} (${d >= 0 ? '+' : ''}${d.toFixed(4)} ppm)${h.warning ? '\n' + h.warning : ''}`, h.warning ? 9000 : 4000);
    }

    /** One click: phase (FID data), reference, then signals. A single undo step. */
    analyze() {
        const d = this.doc; if (d.spec.stick && isNMR(d)) { new Notice('Only a peak list is available for this spectrum.'); return; }
        if (d.spec.kind === 'CV') { this.cvFindPeaks(false); return; }
        if (d.spec.kind === 'CHROM') { this.autoIntegrate(); return; }
        this.pushUndo(); const note: string[] = [];
        if (isNMR(d)) {
            if (d.useFid) { autoPhaseDoc(d); note.push('phased'); }
            const before = d.proc.ref; const r = referenceDoc(d);
            if (r) { this.shiftAnnotations(d.proc.ref - before); note.push(`referenced to ${r.text}`); if (r.warning) note.push(r.warning); }
            else note.push('no clear solvent signal, axis left as recorded');
        }
        analyzeDoc(d, this.host.settings);
        note.push(d.ann.multiplets.length ? `${d.ann.multiplets.length} signals` : `${d.ann.peaks.length} peaks`);
        new Notice(`Analysed: ${note.join(' · ')}`, 6000);
        this.touched('proc');
    }

    // ── analysis ───────────────────────────────────────
    private viewRange(): [number, number] { return [this.view.x0, this.view.x1]; }

    autoPeaks() {
        const d = this.doc; const [a, b] = this.viewRange();
        const st = this.host.settings;
        this.pushUndo();
        let peaks: number[];
        if (isNMR(d)) {
            const noise = estimateNoise(d.py);
            peaks = prominentPeaks(d.px, d.py, a, b, noise * st.peakSensitivity * 0.5, noise * st.peakSensitivity);
        } else {
            let i0 = indexOf(d.px, a), i1 = indexOf(d.px, b); if (i0 > i1) [i0, i1] = [i1, i0];
            const [mn, mx] = range(d.py, i0, i1);
            const down = !!d.spec.peaksDown;
            const prom = (mx - mn) * (d.spec.stick ? 0.02 : 0.04);
            const minH = down ? mx - (mx - mn) * 0.04 : mn + (mx - mn) * (d.spec.stick ? 0.02 : 0.05);
            peaks = prominentPeaks(d.px, d.py, a, b, prom, minH, down);
        }
        const lo = Math.min(a, b), hi = Math.max(a, b);
        d.ann.peaks = d.ann.peaks.filter((p) => p < lo || p > hi).concat(peaks);
        new Notice(`${peaks.length} peaks picked`);
        this.touched('ann');
    }

    autoIntegrate() {
        const d = this.doc;
        if (d.spec.kind === 'CHROM') { this.pushUndo(); chromAutoIntegrate(d, this.view.x0, this.view.x1); new Notice(`${d.ann.integrals.length} chromatographic peaks integrated`); this.touched('ann'); return; }
        if (!isNMR(d)) return;
        const lo = Math.min(...this.viewRange()), hi = Math.max(...this.viewRange());
        const regs = findRegions(d.px, d.py, d.spec.sf || 400, this.host.settings.peakSensitivity).filter(([f, t]) => Math.min(f, t) >= lo && Math.max(f, t) <= hi);
        this.pushUndo();
        d.ann.integrals = regs.map(([f, t]) => ({ from: Math.max(f, t), to: Math.min(f, t) }));
        this.autoRef('int');
        new Notice(`${regs.length} integral regions`);
        this.touched('ann');
    }

    autoMultiplets() {
        const d = this.doc; if (!isNMR(d)) return;
        const lo = Math.min(...this.viewRange()), hi = Math.max(...this.viewRange());
        const sf = d.spec.sf || 400; const noise = estimateNoise(d.py);
        const regs = findRegions(d.px, d.py, sf, this.host.settings.peakSensitivity).filter(([f, t]) => Math.min(f, t) >= lo && Math.max(f, t) <= hi);
        this.pushUndo();
        d.ann.multiplets = regs.map(([f, t]) => analyzeMultiplet(d.px, d.py, f, t, sf, noise));
        d.ann.intRef = null; this.autoRef('mult');
        new Notice(`${regs.length} multiplets detected`);
        this.touched('ann');
    }

    /** Smallest region becomes 1H so all other values read as proton counts. */
    private autoRef(kind: 'int' | 'mult') {
        const d = this.doc; const list = kind === 'int' ? d.ann.integrals : d.ann.multiplets;
        if (!list.length) return;
        const raw = list.map((r) => integrate(d.px, d.py, r.from, r.to));
        let k = 0; raw.forEach((v, i) => { if (v > 0 && (raw[k] <= 0 || v < raw[k])) k = i; });
        // choose the smallest whole number for that region that makes all ratios near-integer
        let best = 1, bestErr = Infinity;
        for (let n = 1; n <= 4; n++) {
            const f = n / raw[k];
            const err = raw.reduce((s, v) => s + Math.abs(v * f - Math.round(v * f)), 0) / raw.length;
            if (err < bestErr - 0.03) { bestErr = err; best = n; }
            if (err < 0.1) break;
        }
        d.ann.intRef = { kind, index: k, value: best };
    }

    addIntegral(a: number, b: number) { this.pushUndo(); this.doc.ann.integrals.push({ from: Math.max(a, b), to: Math.min(a, b) }); this.touched('ann'); }
    addMultiplet(a: number, b: number) {
        const d = this.doc; this.pushUndo();
        // use manually picked peaks inside the range if any
        const m = analyzeMultiplet(d.px, d.py, a, b, d.spec.sf || 400, estimateNoise(d.py));
        d.ann.multiplets.push(m);
        this.touched('ann');
    }

    clear(what: 'peaks' | 'integrals' | 'multiplets' | 'marks' | 'all') {
        this.pushUndo(); const a = this.doc.ann;
        if (what === 'peaks' || what === 'all') a.peaks = [];
        if (what === 'integrals' || what === 'all') a.integrals = [];
        if (what === 'multiplets' || what === 'all') a.multiplets = [];
        if (what === 'marks' || what === 'all') a.marks = [];
        if (what === 'all' || (!a.integrals.length && !a.multiplets.length)) a.intRef = null;
        this.touched('ann');
    }

    removeAt(kind: 'peak' | 'int' | 'mult', i: number) {
        this.pushUndo(); const a = this.doc.ann;
        if (kind === 'peak') a.peaks.splice(i, 1);
        else {
            if (kind === 'int') a.integrals.splice(i, 1); else a.multiplets.splice(i, 1);
            if (a.intRef && a.intRef.kind === kind) { if (a.intRef.index === i) a.intRef = null; else if (a.intRef.index > i) a.intRef.index--; }
        }
        this.touched('ann');
    }

    setNormalization(kind: 'int' | 'mult', i: number, value: number) { this.pushUndo(); this.doc.ann.intRef = { kind, index: i, value }; this.touched('ann'); }
    updateMultiplet(i: number, p: Partial<Multiplet>) { this.pushUndo(); Object.assign(this.doc.ann.multiplets[i], p); this.touched('ann'); }

    cvFindPeaks(applyShift = false) {
        const d = this.doc; if (d.spec.kind !== 'CV') return;
        const [s, e] = segmentRange(d); const n = e - s + 1;
        if (n < 10) { new Notice('Not enough data to find peaks.'); return; }
        const sm = new Float64Array(n);
        for (let i = 0; i < n; i++) { let t = 0, c = 0; for (let j = Math.max(0, i - 2); j <= Math.min(n - 1, i + 2); j++) { t += d.py[s + j]; c++; } sm[i] = t / c; }
        const m = Math.floor(n * 0.05);
        let ia = m, ic = m;
        for (let i = m; i < n - m; i++) { if (sm[i] > sm[ia]) ia = i; if (sm[i] < sm[ic]) ic = i; }
        const epa = d.px[s + ia], epc = d.px[s + ic];
        this.pushUndo();
        const half = (epa + epc) / 2, dE = Math.abs(epa - epc) * 1000;
        if (applyShift) {
            d.ann.marks = [];
            this.doc.proc.ref -= half; this.shiftAnnotations(-half); processDoc(d);
            new Notice(`Fc⁺/Fc reference: E½ = ${half.toFixed(4)} V, ΔEp = ${dE.toFixed(1)} mV — potentials shifted`);
        } else {
            d.ann.marks = [{ x: epa, y: d.py[s + ia], label: `Epa ${epa.toFixed(3)} V` }, { x: epc, y: d.py[s + ic], label: `Epc ${epc.toFixed(3)} V` }];
            new Notice(`E½ = ${half.toFixed(4)} V · ΔEp = ${dE.toFixed(1)} mV`);
        }
        this.touched(applyShift ? 'proc' : 'ann');
    }

    // ── structure / prediction / assignment ────────────
    private inInset(x: number, y: number) { const b = this.lastInset; return !!b && x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h; }

    private updateHighlight(x: number, y: number) {
        const prev = this.hl; let next: { atoms: Set<number>; xs: number[] } | null = null;
        const a = this.doc?.ann; if (!a) return;
        const mol: Mol | null = ensureMol(this.doc);
        if (mol && this.lastInset && this.inInset(x, y)) {
            const hit = this.lastAtoms.findIndex((p) => Math.hypot(p.x - x, p.y - y) <= p.r);
            if (hit >= 0) {
                const atoms = new Set<number>([hit]);
                mol.atoms.forEach((_, k) => { if (mol.sym[k] === mol.sym[hit]) atoms.add(k); });
                const xs = a.assign.filter((q) => q.atoms.some((t) => atoms.has(t))).map((q) => q.x);
                next = { atoms, xs };
            }
        } else if (this.L && x >= this.L.l && x <= this.L.r && y >= this.L.t - 80) {
            const v = this.xAt(x); const tol = this.ppmPerPx() * 6;
            const mu = a.multiplets.find((m) => v <= Math.max(m.from, m.to) && v >= Math.min(m.from, m.to));
            const pk = mu ? null : a.assign.find((q) => q.kind === 'peak' && Math.abs(q.x - v) < tol);
            const asg = mu ? a.assign.find((q) => q.kind === 'mult' && Math.abs(q.x - mu.center) < 1e-6) : pk;
            if (asg && asg.atoms.length) next = { atoms: new Set(asg.atoms), xs: [asg.x] };
            else if (mu) next = { atoms: new Set(), xs: [mu.center] };
        }
        const key = (h: typeof next) => h ? [...h.atoms].sort().join(',') + '|' + h.xs.join(',') : '';
        if (key(prev) !== key(next)) { this.hl = next; this.host.onChange?.('view'); }
    }

    setStructure(info: StructureInfo, mol: Mol) {
        this.pushUndo();
        if (this.doc.structure) info.pos = this.doc.structure.pos; else info.pos = this.bestInsetPos(info.pos.fw);
        this.doc.structure = info; this.doc.mol = mol; this.doc.ann.assign = []; this.predOverlay = null; this.lastAssign = null;
        this.touched('ann');
    }
    /** Place the structure where the visible spectrum is lowest. */
    private bestInsetPos(fw: number): StructureInfo['pos'] {
        const d = this.doc, v = this.view; const x = d.px, y = d.py;
        if (!x.length) return { fx: 0.02, fy: 0.03, fw };
        const nb = 40; const col = new Float64Array(nb);
        const lo = Math.min(v.x0, v.x1), hi = Math.max(v.x0, v.x1);
        let ymin = Infinity, ymax = -Infinity; for (let i = 0; i < y.length; i++) { if (x[i] < lo || x[i] > hi) continue; ymin = Math.min(ymin, y[i]); ymax = Math.max(ymax, y[i]); }
        const span = ymax - ymin || 1; const down = !!d.spec.peaksDown;
        for (let i = 0; i < x.length; i++) { if (x[i] < lo || x[i] > hi) continue; const f = (x[i] - v.x0) / (v.x1 - v.x0); const b = Math.min(nb - 1, Math.max(0, Math.floor(f * nb))); const h = down ? (ymax - y[i]) / span : (y[i] - ymin) / span; col[b] = Math.max(col[b], h); }
        const w = Math.max(2, Math.round(fw * nb)); let best = 0, bc = Infinity;
        for (let s = 0; s + w <= nb; s++) { let c = 0; for (let k = s; k < s + w; k++) c = Math.max(c, col[k]); c += Math.abs(s / nb - 0.05) * 0.05; if (c < bc) { bc = c; best = s; } }
        return { fx: best / nb, fy: 0.03, fw };
    }

    removeStructure() { this.pushUndo(); this.doc.structure = undefined; this.doc.mol = undefined; this.doc.ann.assign = []; this.predOverlay = null; this.lastAssign = null; this.touched('ann'); }

    togglePrediction(on?: boolean) {
        const want = on ?? !this.predOverlay;
        if (!want) { this.predOverlay = null; this.requestDraw(); this.host.onChange?.('doc'); return; }
        if (!ensureMol(this.doc)) { new Notice('Attach a structure first (Structure ▸ Paste / Draw).'); return; }
        const d = predictedDoc(this.doc, this.host.settings);
        if (!d) { new Notice('Prediction is available for ¹H/¹³C NMR and IR spectra.'); return; }
        this.predOverlay = d; this.requestDraw(); this.host.onChange?.('doc');
    }

    runAssign(): AssignResult | null {
        const d = this.doc;
        if (!ensureMol(d)) { new Notice('Attach a structure first (Structure ▸ Paste / Draw).'); return null; }
        if (isNMR(d) && !/13C/i.test(d.spec.nucleus || '') && !d.ann.multiplets.length) this.autoMultiplets();
        if ((d.spec.kind === 'IR' || d.spec.kind === 'RAMAN') && !d.ann.peaks.length) this.autoPeaks();
        this.pushUndo();
        const r = autoAssign(d, this.host.settings);
        this.lastAssign = r;
        if (r) new Notice(!Number.isNaN(r.mad) ? `Assigned ${r.assigned}/${r.total} signals · mean |Δδ| ${r.mad.toFixed(/13C/i.test(d.spec.nucleus || '') ? 1 : 2)} ppm · ${r.quality}` : `IR: ${r.assigned}/${r.total} expected bands found · ${r.quality}`);
        else new Notice('Automatic assignment is available for ¹H, ¹³C and IR spectra.');
        this.host.onAssign?.(r);
        this.touched('ann');
        return r;
    }

    labelIR() { this.pushUndo(); if (!this.doc.ann.peaks.length) this.autoPeaks(); labelIRGeneric(this.doc); this.touched('ann'); }
    clearAssign() { this.pushUndo(); this.doc.ann.assign = []; this.lastAssign = null; this.touched('ann'); }

    async assignManually(kind: 'mult' | 'peak', x: number) {
        const cur = this.doc.ann.assign.find((q) => q.kind === kind && Math.abs(q.x - x) < 1e-6);
        const v = await this.host.prompt('Atom numbers (e.g. 3,5) — empty to clear', cur ? cur.atoms.map((a) => a + 1).join(',') : '');
        if (v === null) return;
        this.pushUndo();
        const atoms = v.split(/[,;\s]+/).map((t) => parseInt(t) - 1).filter((t) => !isNaN(t) && t >= 0);
        this.doc.ann.assign = this.doc.ann.assign.filter((q) => q !== cur);
        if (atoms.length) this.doc.ann.assign.push({ x, atoms, label: (isNMR(this.doc) && !/13C/i.test(this.doc.spec.nucleus || '') ? 'H-' : 'C-') + atoms.map((a) => a + 1).join(','), kind });
        this.touched('ann');
    }

    // ── export ─────────────────────────────────────────
    exportSVG(w = 1200, h = 600): string {
        const sc = this.scene(true, this.doc.spec.title);
        const p = new SvgPainter(w, h);
        renderScene(p, sc, computeLayout(sc, w, h));
        return p.toString();
    }

    exportPNG(w = 1200, h = 600, scale = 3): Promise<Blob | null> {
        const c = createEl('canvas'); c.width = w * scale; c.height = h * scale;
        const ctx = c.getContext('2d'); if (!ctx) return Promise.resolve(null);
        ctx.scale(scale, scale);
        const sc = this.scene(true, this.doc.spec.title); sc.res = scale;
        renderScene(new CanvasPainter(ctx), sc, computeLayout(sc, w, h));
        return new Promise((res) => c.toBlob((b) => res(b), 'image/png'));
    }

    // ── events ─────────────────────────────────────────
    private bind() {
        const el = this.el;
        el.addEventListener('pointerdown', (e) => this.onDown(e));
        el.addEventListener('pointermove', (e) => this.onMove(e));
        el.addEventListener('pointerup', (e) => void this.onUp(e));
        el.addEventListener('pointercancel', (e) => { this.pointers.delete(e.pointerId); this.drag = null; this.pinch = null; this.requestDraw(); });
        el.addEventListener('pointerleave', () => { this.hover = null; this.host.onCursor?.(null); this.readout.hide(); if (this.compact) this.active = false; this.requestDraw(); });
        el.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
        el.addEventListener('dblclick', (e) => { e.preventDefault(); e.stopPropagation(); const q = this.loc(e); if (this.lastInset && this.inInset(q.x, q.y)) { this.host.editStructure?.(); return; } this.resetView(); });
        el.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); this.contextMenu(e); });
        el.addEventListener('keydown', (e) => this.onKey(e));
        el.addEventListener('click', (e) => { e.stopPropagation(); });
    }

    private onDown(e: PointerEvent) {
        if (e.button === 2) return;
        e.preventDefault(); e.stopPropagation();
        this.el.focus({ preventScroll: true }); this.active = true;
        this.el.setPointerCapture(e.pointerId);
        const q = this.loc(e);
        this.pointers.set(e.pointerId, q);
        if (this.pointers.size === 2) {
            const [a, b] = [...this.pointers.values()];
            this.drag = null; this.pinch = { d: Math.abs(a.x - b.x) || 1, v: { ...this.view }, cx: (a.x + b.x) / 2 };
            return;
        }
        if (e.button === 0 && this.lastInset && this.inInset(q.x, q.y) && this.tool !== 'phase' && this.doc.structure) {
            const b = this.lastInset; const resize = q.x > b.x + b.w - 14 && q.y > b.y + b.h - 14;
            this.drag = { kind: 'inset', sx: q.x, sy: q.y, pos: { ...this.doc.structure.pos }, resize }; return;
        }
        if (e.button === 1 || this.tool === 'pan' || this.tool === 'cursor' && e.pointerType === 'touch') { this.drag = { kind: 'pan', sx: q.x, sy: q.y, v: { ...this.view } }; this.el.addClass('is-grabbing'); return; }
        if (this.tool === 'phase') {
            if (e.altKey) { this.doc.proc.pivot = this.xAt(q.x); this.setProc({}, false); return; }
            this.pushUndo();
            this.drag = { kind: 'phase', sy: q.y, ph0: this.doc.proc.ph0, ph1: this.doc.proc.ph1, shift: e.shiftKey }; return;
        }
        if (this.tool === 'cursor' || this.tool === 'reference') return;
        this.drag = { kind: 'box', tool: this.tool, sx: q.x, sy: q.y, ex: q.x, ey: q.y };
    }

    private onMove(e: PointerEvent) {
        const q = this.loc(e);
        if (this.pointers.has(e.pointerId)) this.pointers.set(e.pointerId, q);
        if (this.pinch && this.pointers.size === 2 && this.L) {
            const [a, b] = [...this.pointers.values()];
            const f = this.pinch.d / (Math.abs(a.x - b.x) || 1);
            const v0 = this.pinch.v; const c = v0.x0 + ((this.pinch.cx - this.L.l) / (this.L.r - this.L.l)) * (v0.x1 - v0.x0);
            this.view.x0 = c + (v0.x0 - c) * f; this.view.x1 = c + (v0.x1 - c) * f; this.requestDraw(); return;
        }
        this.hover = q;
        const d = this.drag;
        if (d && this.L) {
            if (d.kind === 'pan') {
                const dxv = ((q.x - d.sx) / (this.L.r - this.L.l)) * (d.v.x1 - d.v.x0);
                this.view.x0 = d.v.x0 - dxv; this.view.x1 = d.v.x1 - dxv;
                if (isNMR(this.doc)) this.view.yOff = d.v.yOff + (q.y - d.sy);
                else { const dyv = ((q.y - d.sy) / (this.L.b - this.L.t)) * (d.v.yMax - d.v.yMin); this.view.yMin = d.v.yMin + dyv; this.view.yMax = d.v.yMax + dyv; }
            } else if (d.kind === 'box') { d.ex = Math.max(this.L.l, Math.min(this.L.r, q.x)); d.ey = q.y; }
            else if (d.kind === 'inset' && this.doc.structure) {
                const pw = this.L.r - this.L.l, ph = this.L.b - this.L.t; const ps = this.doc.structure.pos;
                if (d.resize) ps.fw = Math.max(0.1, Math.min(0.6, d.pos.fw + (q.x - d.sx) / pw));
                else { ps.fx = Math.max(0, Math.min(0.95, d.pos.fx + (q.x - d.sx) / pw)); ps.fy = Math.max(0, Math.min(0.9, d.pos.fy + (q.y - d.sy) / ph)); }
            }
            else if (d.kind === 'phase') {
                const dy = d.sy - q.y;
                if (d.shift || e.shiftKey) this.doc.proc.ph1 = Math.round((d.ph1 + dy * 1.5) * 10) / 10;
                else this.doc.proc.ph0 = Math.round((d.ph0 + dy * 0.4) * 10) / 10;
                processDoc(this.doc); this.host.onChange?.('proc');
            }
        }
        if (!d) this.updateHighlight(q.x, q.y);
        this.showReadout(q.x, q.y);
        this.requestDraw();
    }

    private async onUp(e: PointerEvent) {
        this.pointers.delete(e.pointerId);
        if (this.el.hasPointerCapture(e.pointerId)) this.el.releasePointerCapture(e.pointerId);
        if (this.pinch) { if (this.pointers.size < 2) { this.pinch = null; this.touched('view'); } return; }
        const d = this.drag; this.drag = null; this.updateCursor();
        const q = this.loc(e);
        if (this.tool === 'reference' && isNMR(this.doc) && this.L && !d) {
            const x = this.xAt(q.x);
            const pk = nearestMax(this.doc.px, this.doc.py, x, this.ppmPerPx() * 12);
            if (pk === null) { new Notice('No peak near the click.'); return; }
            const v = await this.host.prompt(`Set chemical shift of the peak at ${pk.toFixed(4)} ppm`, pk.toFixed(3));
            const t = v === null ? NaN : parseFloat(v.replace(',', '.'));
            if (!isNaN(t)) this.setProc({ ref: this.doc.proc.ref + (t - pk) });
            return;
        }
        if (!d) return;
        if (d.kind === 'pan') { this.touched('view'); return; }
        if (d.kind === 'inset') { if (Math.abs(q.x - d.sx) + Math.abs(q.y - d.sy) > 2) { this.doc.dirty = true; this.host.onChange?.('ann'); } else this.host.editStructure && this.lastInset && this.inInset(q.x, q.y) && e.detail >= 2 && this.host.editStructure(); return; }
        if (d.kind === 'phase') { this.touched('proc'); return; }
        if (!this.L) return;
        const a = this.xAt(d.sx), b = this.xAt(d.ex);
        const w = Math.abs(d.ex - d.sx);
        if (d.tool === 'peak') {
            if (w < 4) {
                const pk = nearestMax(this.doc.px, this.doc.py, a, this.ppmPerPx() * 10, !!this.doc.spec.peaksDown);
                if (pk !== null) { this.pushUndo(); this.doc.ann.peaks.push(pk); this.touched('ann'); }
                return;
            }
            const ym = yMap(this.scene(), this.L, this.doc, 0);
            const thr = ym.fromPx(Math.max(this.L.t, Math.min(this.L.b, d.ey)));
            const down = !!this.doc.spec.peaksDown;
            const found = pickPeaks(this.doc.px, this.doc.py, a, b, thr, down);
            this.pushUndo();
            const lo = Math.min(a, b), hi = Math.max(a, b);
            this.doc.ann.peaks = this.doc.ann.peaks.filter((p) => p < lo || p > hi).concat(found);
            this.touched('ann'); return;
        }
        if (w < 5) return;
        if (d.tool === 'zoom') {
            this.pushZoom();
            const rev = (this.view.x1 < this.view.x0);
            this.view.x0 = rev ? Math.max(a, b) : Math.min(a, b); this.view.x1 = rev ? Math.min(a, b) : Math.max(a, b);
            if (!isNMR(this.doc) && Math.abs(d.ey - d.sy) > 8) {
                const ym = yMap(this.scene(), this.L, this.doc, 0);
                const y1 = ym.fromPx(d.sy), y2 = ym.fromPx(d.ey);
                this.view.yMin = Math.min(y1, y2); this.view.yMax = Math.max(y1, y2);
            }
            this.touched('view');
        } else if (d.tool === 'integrate') this.addIntegral(a, b);
        else if (d.tool === 'multiplet') this.addMultiplet(a, b);
    }

    private onWheel(e: WheelEvent) {
        if (this.compact && !this.active && !(e.ctrlKey || e.metaKey || e.altKey)) return; // let notes scroll
        e.preventDefault(); e.stopPropagation();
        const q = this.loc(e);
        if (Math.abs(e.deltaX) > Math.abs(e.deltaY) && !e.shiftKey) {
            if (!this.L) return;
            const dxv = (e.deltaX / (this.L.r - this.L.l)) * (this.view.x1 - this.view.x0);
            this.view.x0 += dxv; this.view.x1 += dxv; this.touched('view'); return;
        }
        const f = e.deltaY < 0 ? 0.85 : 1 / 0.85;
        if (e.ctrlKey || e.metaKey || e.shiftKey) this.zoomX(f, q.x);
        else this.zoomY(f, q.y);
    }

    private onKey(e: KeyboardEvent) {
        const k = e.key.toLowerCase(); const st = this.host.settings;
        const mod = e.ctrlKey || e.metaKey;
        if (mod && k === 'z') { e.preventDefault(); if (e.shiftKey) this.redo(); else this.undo(); return; }
        if (mod && k === 'y') { e.preventDefault(); this.redo(); return; }
        if (mod) return;
        const map: Record<string, () => void> = {
            [st.hotkeyPan]: () => this.setTool('pan'), [st.hotkeyZoom]: () => this.setTool('zoom'),
            [st.hotkeyIntegrate]: () => this.setTool('integrate'), [st.hotkeyMultiplet]: () => this.setTool('multiplet'),
            [st.hotkeyPeak]: () => this.setTool('peak'), c: () => this.setTool('cursor'),
            f: () => this.fullView(), h: () => this.resetView(), backspace: () => this.prevZoom(),
            '+': () => this.zoomY(0.8), '=': () => this.zoomY(0.8), '-': () => this.zoomY(1.25),
            escape: () => { this.drag = null; this.requestDraw(); },
        };
        const fn = map[k];
        if (k === 'arrowleft' || k === 'arrowright') {
            if (!this.L) return; const sh = (this.view.x1 - this.view.x0) * 0.1 * (k === 'arrowleft' ? -1 : 1);
            this.view.x0 += sh; this.view.x1 += sh; this.touched('view'); e.preventDefault(); return;
        }
        if (fn) { e.preventDefault(); e.stopPropagation(); fn(); }
    }

    private contextMenu(e: MouseEvent) {
        const menu = new Menu();
        const q = this.loc(e); const L = this.L; const d = this.doc;
        if (L && d) {
            const x = this.xAt(q.x); const tol = this.ppmPerPx() * 6;
            const pi = d.ann.peaks.findIndex((p) => Math.abs(p - x) < tol);
            if (pi >= 0) menu.addItem((i) => i.setTitle(`Delete peak ${d.ann.peaks[pi].toFixed(3)}`).setIcon('trash-2').onClick(() => this.removeAt('peak', pi)));
            const lo = (r: { from: number; to: number }) => Math.min(r.from, r.to), hi = (r: { from: number; to: number }) => Math.max(r.from, r.to);
            const ii = d.ann.integrals.findIndex((r) => x >= lo(r) && x <= hi(r));
            if (ii >= 0) {
                menu.addItem((i) => i.setTitle('Delete integral').setIcon('trash-2').onClick(() => this.removeAt('int', ii)));
                menu.addItem((i) => i.setTitle('Set integral value…').setIcon('hash').onClick(async () => { const v = await this.host.prompt('Integral value', integralValues(d).ints[ii].toFixed(2)); const n = v ? parseFloat(v) : NaN; if (!isNaN(n)) this.setNormalization('int', ii, n); }));
            }
            const mi = d.ann.multiplets.findIndex((r) => x >= lo(r) && x <= hi(r));
            if (mi >= 0) {
                menu.addItem((i) => i.setTitle('Delete multiplet').setIcon('trash-2').onClick(() => this.removeAt('mult', mi)));
                menu.addItem((i) => i.setTitle('Set number of nuclei…').setIcon('hash').onClick(async () => { const v = await this.host.prompt('Number of nuclei (H)', integralValues(d).mults[mi].toFixed(0)); const n = v ? parseFloat(v) : NaN; if (!isNaN(n)) this.setNormalization('mult', mi, n); }));
            }
            if (mi >= 0) menu.addItem((i) => i.setTitle('Assign atoms…').setIcon('hexagon').onClick(() => void this.assignManually('mult', d.ann.multiplets[mi].center)));
            if (pi >= 0 && d.structure) menu.addItem((i) => i.setTitle('Assign atoms to peak…').setIcon('hexagon').onClick(() => void this.assignManually('peak', d.ann.peaks[pi])));
            if (pi >= 0 || ii >= 0 || mi >= 0) menu.addSeparator();
            if (d.structure) {
                menu.addItem((i) => i.setTitle('Edit structure').setIcon('hexagon').onClick(() => this.host.editStructure?.()));
                menu.addItem((i) => i.setTitle(this.predOverlay ? 'Hide predicted spectrum' : 'Show predicted spectrum').setIcon('sparkles').onClick(() => this.togglePrediction()));
                menu.addItem((i) => i.setTitle('Auto-assign').setIcon('link').onClick(() => this.runAssign()));
                menu.addSeparator();
            }
        }
        menu.addItem((i) => i.setTitle('Full spectrum').setIcon('maximize-2').onClick(() => this.fullView()));
        menu.addItem((i) => i.setTitle('Default view').setIcon('home').onClick(() => this.resetView()));
        menu.addItem((i) => i.setTitle('Previous zoom').setIcon('undo-2').onClick(() => this.prevZoom()));
        menu.addItem((i) => i.setTitle('Fit height to view').setIcon('move-vertical').onClick(() => this.fitY()));
        menu.addSeparator();
        this.toolItems(menu);
        this.host.extraMenu?.(menu);
        menu.showAtMouseEvent(e);
    }

    toolItems(menu: Menu) {
        const tools: Tool[] = isNMR(this.doc) ? ['zoom', 'pan', 'cursor', 'peak', 'integrate', 'multiplet', 'phase', 'reference'] : ['zoom', 'pan', 'cursor', 'peak'];
        for (const t of tools) menu.addItem((i) => i.setTitle(TOOL_INFO[t].label).setIcon(TOOL_INFO[t].icon).setChecked(this.tool === t).onClick(() => this.setTool(t)));
    }
}
