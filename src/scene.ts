// ─────────────────────────────────────────────────────────────
//  Scene rendering – one code path for screen, PNG and SVG
// ─────────────────────────────────────────────────────────────
import { ChemSpecSettings, SpecDoc, StructureInfo, ViewState } from './types';
import type { Mol } from './chem/mol';
import { AtomPos, drawStructure } from './structdraw';
import { indexOf, isMonotonic, niceTicks, valueAt } from './processing';
import { integralValues } from './docio';

// ── painter abstraction ──────────────────────────────────────
export interface TextOpts { color: string; size: number; align?: 'left' | 'center' | 'right'; base?: 'top' | 'middle' | 'bottom' | 'alphabetic'; rot?: number; weight?: number; italic?: boolean; }

export interface Painter {
    rect(x: number, y: number, w: number, h: number, fill?: string, stroke?: string, lw?: number): void;
    poly(pts: number[], stroke: string, lw: number, dash?: number[], alpha?: number): void;
    segs(s: number[], stroke: string, lw: number, dash?: number[], alpha?: number): void;
    circle(x: number, y: number, r: number, fill: string): void;
    fillPoly(pts: number[], fill: string): void;
    text(s: string, x: number, y: number, o: TextOpts): void;
    measure(s: string, size: number, weight?: number): number;
    clip(x: number, y: number, w: number, h: number): void;
    unclip(): void;
}

export const FONT = 'Inter, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';

export class CanvasPainter implements Painter {
    constructor(private c: CanvasRenderingContext2D) {}
    rect(x: number, y: number, w: number, h: number, fill?: string, stroke?: string, lw = 1) {
        if (fill) { this.c.fillStyle = fill; this.c.fillRect(x, y, w, h); }
        if (stroke) { this.c.strokeStyle = stroke; this.c.lineWidth = lw; this.c.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1); }
    }
    poly(p: number[], stroke: string, lw: number, dash: number[] = [], alpha = 1) {
        if (p.length < 4) return;
        const c = this.c; c.save(); c.globalAlpha = alpha; c.beginPath(); c.moveTo(p[0], p[1]);
        for (let i = 2; i < p.length; i += 2) c.lineTo(p[i], p[i + 1]);
        c.strokeStyle = stroke; c.lineWidth = lw; c.lineJoin = 'round'; c.setLineDash(dash); c.stroke(); c.restore();
    }
    segs(s: number[], stroke: string, lw: number, dash: number[] = [], alpha = 1) {
        const c = this.c; c.save(); c.globalAlpha = alpha; c.beginPath();
        for (let i = 0; i + 3 < s.length; i += 4) { c.moveTo(s[i], s[i + 1]); c.lineTo(s[i + 2], s[i + 3]); }
        c.strokeStyle = stroke; c.lineWidth = lw; c.setLineDash(dash); c.stroke(); c.restore();
    }
    circle(x: number, y: number, r: number, fill: string) { const c = this.c; c.beginPath(); c.arc(x, y, r, 0, Math.PI * 2); c.fillStyle = fill; c.fill(); }
    fillPoly(p: number[], fill: string) { if (p.length < 6) return; const c = this.c; c.beginPath(); c.moveTo(p[0], p[1]); for (let i = 2; i < p.length; i += 2) c.lineTo(p[i], p[i + 1]); c.closePath(); c.fillStyle = fill; c.fill(); }
    text(s: string, x: number, y: number, o: TextOpts) {
        const c = this.c; c.save();
        c.font = `${o.italic ? 'italic ' : ''}${o.weight || 400} ${o.size}px ${FONT}`;
        c.fillStyle = o.color; c.textAlign = o.align || 'left'; c.textBaseline = o.base || 'alphabetic';
        c.translate(x, y); if (o.rot) c.rotate((o.rot * Math.PI) / 180); c.fillText(s, 0, 0); c.restore();
    }
    measure(s: string, size: number, weight = 400) { this.c.font = `${weight} ${size}px ${FONT}`; return this.c.measureText(s).width; }
    clip(x: number, y: number, w: number, h: number) { this.c.save(); this.c.beginPath(); this.c.rect(x, y, w, h); this.c.clip(); }
    unclip() { this.c.restore(); }
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const f2 = (v: number) => (Math.round(v * 100) / 100).toString();
const f1 = (v: number) => (Math.round(v * 10) / 10).toString();
// #rrggbbaa → separate opacity for SVG viewers that dislike 8-digit hex
const svgCol = (c: string) => /^#[0-9a-f]{8}$/i.test(c) ? c.substring(0, 7) : c;
const svgOp = (c: string) => /^#[0-9a-f]{8}$/i.test(c) ? ` fill-opacity="${(parseInt(c.substring(7), 16) / 255).toFixed(2)}"` : '';

export class SvgPainter implements Painter {
    out: string[] = [];
    private clipN = 0; private open = 0;
    private mctx: CanvasRenderingContext2D | null;
    constructor(public w: number, public h: number) { this.mctx = createEl('canvas').getContext('2d'); }
    rect(x: number, y: number, w: number, h: number, fill?: string, stroke?: string, lw = 1) {
        this.out.push(`<rect x="${f1(x)}" y="${f1(y)}" width="${f1(w)}" height="${f1(h)}" fill="${fill ? svgCol(fill) : 'none'}"${fill ? svgOp(fill) : ''}${stroke ? ` stroke="${stroke}" stroke-width="${lw}"` : ''}/>`);
    }
    poly(p: number[], stroke: string, lw: number, dash: number[] = [], alpha = 1) {
        if (p.length < 4) return;
        let d = `M${f2(p[0])} ${f2(p[1])}`; for (let i = 2; i < p.length; i += 2) d += `L${f2(p[i])} ${f2(p[i + 1])}`;
        this.out.push(`<path d="${d}" fill="none" stroke="${stroke}" stroke-width="${lw}" stroke-linejoin="round"${dash.length ? ` stroke-dasharray="${dash.join(' ')}"` : ''}${alpha < 1 ? ` stroke-opacity="${alpha}"` : ''}/>`);
    }
    segs(s: number[], stroke: string, lw: number, dash: number[] = [], alpha = 1) {
        if (!s.length) return;
        let d = ''; for (let i = 0; i + 3 < s.length; i += 4) d += `M${f1(s[i])} ${f1(s[i + 1])}L${f1(s[i + 2])} ${f1(s[i + 3])}`;
        this.out.push(`<path d="${d}" fill="none" stroke="${stroke}" stroke-width="${lw}"${dash.length ? ` stroke-dasharray="${dash.join(' ')}"` : ''}${alpha < 1 ? ` stroke-opacity="${alpha}"` : ''}/>`);
    }
    circle(x: number, y: number, r: number, fill: string) { this.out.push(`<circle cx="${f1(x)}" cy="${f1(y)}" r="${f1(r)}" fill="${svgCol(fill)}"${svgOp(fill)}/>`); }
    fillPoly(p: number[], fill: string) { if (p.length < 6) return; let d = `M${f1(p[0])} ${f1(p[1])}`; for (let i = 2; i < p.length; i += 2) d += `L${f1(p[i])} ${f1(p[i + 1])}`; this.out.push(`<path d="${d}Z" fill="${svgCol(fill)}"${svgOp(fill)}/>`); }
    text(s: string, x: number, y: number, o: TextOpts) {
        const anchor = o.align === 'center' ? 'middle' : o.align === 'right' ? 'end' : 'start';
        const base = o.base === 'top' ? 'hanging' : o.base === 'middle' ? 'central' : o.base === 'bottom' ? 'text-after-edge' : 'alphabetic';
        this.out.push(`<text x="${f1(x)}" y="${f1(y)}" font-family='${FONT}' font-size="${o.size}" font-weight="${o.weight || 400}"${o.italic ? ' font-style="italic"' : ''} fill="${o.color}" text-anchor="${anchor}" dominant-baseline="${base}"${o.rot ? ` transform="rotate(${o.rot} ${f1(x)} ${f1(y)})"` : ''}>${esc(s)}</text>`);
    }
    measure(s: string, size: number, weight = 400) { if (!this.mctx) return s.length * size * 0.55; this.mctx.font = `${weight} ${size}px ${FONT}`; return this.mctx.measureText(s).width; }
    clip(x: number, y: number, w: number, h: number) {
        const id = `c${this.clipN++}`;
        this.out.push(`<clipPath id="${id}"><rect x="${f1(x)}" y="${f1(y)}" width="${f1(w)}" height="${f1(h)}"/></clipPath><g clip-path="url(#${id})">`); this.open++;
    }
    unclip() { if (this.open > 0) { this.out.push('</g>'); this.open--; } }
    toString() { return `<svg xmlns="http://www.w3.org/2000/svg" width="${this.w}" height="${this.h}" viewBox="0 0 ${this.w} ${this.h}">${this.out.join('')}</svg>`; }
}

// ── theme ────────────────────────────────────────────────────
export interface Theme { bg: string; fg: string; muted: string; grid: string; accent: string; line: string; integral: string; multiplet: string; peak: string; overlay: string[]; }
export const OVERLAY_COLORS = ['#1d6fb8', '#2f7d4f', '#b4342c', '#8a4fbf', '#b8650b', '#0f7f8c', '#a8327e', '#5b6b1f'];

const rgb = (c: string): number[] | null => {
    const h = c.trim().match(/^#([0-9a-f]{6})/i); if (h) return [0, 2, 4].map((i) => parseInt(h[1].substring(i, i + 2), 16));
    const s = c.trim().match(/^#([0-9a-f])([0-9a-f])([0-9a-f])$/i); if (s) return [s[1], s[2], s[3]].map((v) => parseInt(v + v, 16));
    const r = c.match(/^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i); return r ? [r[1], r[2], r[3]].map(Number) : null;
};
const lum = (c: number[]) => { const f = c.map((v) => { const q = v / 255; return q <= 0.03928 ? q / 12.92 : Math.pow((q + 0.055) / 1.055, 2.4); }); return 0.2126 * f[0] + 0.7152 * f[1] + 0.0722 * f[2]; };

/** The colour itself, or a lighter / darker version of it when it would disappear on this background. */
export function readable(col: string, bg: string, min: number): string {
    const c = rgb(col), b = rgb(bg); if (!c || !b) return col;
    const lb = lum(b); const to = lb > 0.4 ? 0 : 255;
    for (let k = 0; k <= 20; k++) {
        const m = c.map((v) => Math.round(v + (to - v) * (k / 20))); const l = lum(m);
        if ((Math.max(l, lb) + 0.05) / (Math.min(l, lb) + 0.05) >= min) return '#' + m.map((v) => v.toString(16).padStart(2, '0')).join('');
    }
    return col;
}

export function makeTheme(el: HTMLElement, st: ChemSpecSettings, paper: boolean): Theme {
    const cs = getComputedStyle(el);
    const v = (n: string, d: string) => cs.getPropertyValue(n).trim() || d;
    const p = paper || st.plotStyle === 'paper';
    const bg = p ? '#ffffff' : v('--background-primary', '#ffffff');
    return {
        bg,
        fg: p ? '#111111' : v('--text-normal', '#222222'),
        muted: p ? '#6b7280' : v('--text-muted', '#777777'),
        grid: p ? '#e5e7eb' : v('--background-modifier-border', '#dddddd'),
        accent: v('--interactive-accent', '#7c3aed'),
        line: readable(st.lineColor, bg, 7), integral: readable(st.integralColor, bg, 4), multiplet: readable(st.multipletColor, bg, 5), peak: readable(st.peakColor, bg, 4.5),
        overlay: OVERLAY_COLORS.map((c) => readable(c, bg, 4)),
    };
}

// ── scene description & layout ───────────────────────────────
export interface SceneFlags { peakLabels: boolean; integrals: boolean; multiplets: boolean; grid: boolean; legend: boolean; stack: 'stack' | 'overlay'; }

export interface Scene {
    doc: SpecDoc; overlays: SpecDoc[]; view: ViewState; st: ChemSpecSettings; theme: Theme; flags: SceneFlags;
    compact: boolean; pivot?: number; title?: string;
    mol?: Mol | null; structure?: StructureInfo; showStructure?: boolean;
    hl?: { atoms: Set<number>; xs: number[] };
    /** device pixels per unit, so that fine structure is drawn at full screen or print resolution */
    res?: number;
}

export interface Layout { w: number; h: number; l: number; t: number; r: number; b: number; peakBand: number; multBand: number; intBand: number; top: number; }

export function isNMR(doc: SpecDoc) { return doc.spec.kind === 'NMR'; }

export function computeLayout(sc: Scene, w: number, h: number): Layout {
    const d = sc.doc; const nmr = isNMR(d); const a = d.ann;
    const hasPk = sc.flags.peakLabels && a.peaks.length > 0 && !d.spec.peaksDown && nmr;
    const hasMu = sc.flags.multiplets && a.multiplets.length > 0;
    const hasIn = sc.flags.integrals && (a.integrals.length > 0 || a.multiplets.length > 0);
    const top = sc.title ? 22 : 8;
    const multBand = hasMu ? (a.assign.some((q) => q.kind === 'mult') ? 56 : 44) : 0;
    const peakBand = hasPk ? (a.assign.some((q) => q.kind === 'peak') ? 84 : 56) : 0;
    const intBand = hasIn ? 22 : 0;
    const l = nmr ? 14 : (sc.compact ? 54 : 64);
    const r = w - (nmr ? 14 : 18);
    const t = top + multBand + peakBand + (nmr ? 4 : 8);
    const b = h - (24 + 20 + intBand);
    return { w, h, l, t, r, b: Math.max(t + 40, b), peakBand, multBand, intBand, top };
}

// ── coordinate transforms ────────────────────────────────────
export function xToPx(L: Layout, v: ViewState, x: number) { return L.l + ((x - v.x0) / (v.x1 - v.x0)) * (L.r - L.l); }
export function pxToX(L: Layout, v: ViewState, px: number) { return v.x0 + ((px - L.l) / (L.r - L.l)) * (v.x1 - v.x0); }

export interface YMap { toPx(y: number): number; fromPx(py: number): number; base: number; }

export function stackGeometry(sc: Scene, L: Layout) {
    const n = 1 + sc.overlays.filter((o) => !o.predicted).length; const ph = L.b - L.t;
    if (sc.flags.stack !== 'stack' || n === 1) return { step: 0, hf: 1 };
    // every spectrum gets its own band
    return { step: (ph * 0.96) / n, hf: 1 / n };
}

export function yMap(sc: Scene, L: Layout, doc: SpecDoc, k: number): YMap {
    const v = sc.view; const ph = L.b - L.t;
    if (isNMR(sc.doc)) {
        const g = stackGeometry(sc, L);
        const base = L.b - ph * 0.03 + v.yOff - k * g.step;
        const sc1 = (ph * 0.88 * v.ys * g.hf) / (doc.yDisp || doc.yMaxAbs || 1);
        return { toPx: (y) => base - y * sc1, fromPx: (py) => (base - py) / sc1, base };
    }
    const span = v.yMax - v.yMin || 1;
    const off = sc.flags.stack === 'stack' ? k * span * 0.15 : 0;
    return { toPx: (y) => L.b - ((y + off - v.yMin) / span) * ph, fromPx: (py) => v.yMin + ((L.b - py) / ph) * span - off, base: L.b };
}

export function cvScale(doc: SpecDoc): { f: number; unit: string } {
    if (doc.spec.kind !== 'CV') return { f: 1, unit: '' };
    if (/current\s*\(?\s*(µ|u|m)a/i.test(doc.spec.yLabel)) return { f: 1, unit: '' };
    const m = doc.yMaxAbs;
    if (m < 1e-6) return { f: 1e9, unit: 'nA' };
    if (m < 1e-3) return { f: 1e6, unit: 'µA' };
    if (m < 1) return { f: 1e3, unit: 'mA' };
    return { f: 1, unit: 'A' };
}

/** Index range of the active CV cycle (or full data). */
export function segmentRange(doc: SpecDoc): [number, number] {
    const n = doc.px.length; const c = doc.proc.cycle; const br = doc.spec.cycleBreaks;
    if (doc.spec.kind !== 'CV' || !c || !br || br.length < 3) return [0, n - 1];
    const s = br[Math.min(br.length - 1, (c - 1) * 2)], e = br[Math.min(br.length - 1, c * 2)];
    return [s, Math.max(s, e - 1)];
}

// ── trace decimation (min/max per pixel column) ──────────────
function tracePoints(doc: SpecDoc, L: Layout, v: ViewState, ym: YMap, res: number): number[] {
    const x = doc.px, y = doc.py; const out: number[] = [];
    let [i0, i1] = segmentRange(doc);
    const mono = doc.spec.kind !== 'CV' && isMonotonic(x);
    if (mono) {
        let a = indexOf(x, v.x0), b = indexOf(x, v.x1); if (a > b) [a, b] = [b, a];
        i0 = Math.max(i0, a - 2); i1 = Math.min(i1, b + 2);
    }
    const n = i1 - i0 + 1; const cols = (L.r - L.l) * res;
    if (!mono || n < cols * 3) {
        for (let i = i0; i <= i1; i++) out.push(xToPx(L, v, x[i]), ym.toPx(y[i]));
        return out;
    }
    let col = -1e9, mnY = 0, mxY = 0, mnI = 0, mxI = 0, firstY = 0, lastY = 0, cx = 0;
    const flush = () => {
        if (col === -1e9) return;
        out.push(cx, firstY);
        if (mnI < mxI) out.push(cx, mnY, cx, mxY); else out.push(cx, mxY, cx, mnY);
        out.push(cx, lastY);
    };
    for (let i = i0; i <= i1; i++) {
        const px = xToPx(L, v, x[i]); const c = Math.floor(px * res);
        const py = ym.toPx(y[i]);
        if (c !== col) { flush(); col = c; cx = (c + 0.5) / res; mnY = mxY = firstY = lastY = py; mnI = mxI = i; }
        else { if (py < mnY) { mnY = py; mnI = i; } if (py > mxY) { mxY = py; mxI = i; } lastY = py; }
    }
    flush();
    return out;
}

/** Spread labels so they don't overlap (cluster-merging fan layout). */
export function fanLayout(xs: number[], gap: number, lo: number, hi: number): number[] {
    const n = xs.length; if (!n) return [];
    const g = Math.min(gap, (hi - lo) / Math.max(1, n));
    type C = { start: number; n: number; sum: number };
    const cl: C[] = [];
    for (const x of xs) {
        cl.push({ start: x, n: 1, sum: x });
        while (cl.length > 1) {
            const b = cl[cl.length - 1], a = cl[cl.length - 2];
            if (a.start + a.n * g <= b.start) break;
            const m: C = { n: a.n + b.n, sum: a.sum + b.sum, start: 0 };
            m.start = m.sum / m.n - ((m.n - 1) * g) / 2;
            cl.splice(cl.length - 2, 2, m);
        }
    }
    const out: number[] = [];
    for (const c of cl) for (let i = 0; i < c.n; i++) out.push(c.start + i * g);
    // clamp to bounds
    const shiftL = lo - out[0]; if (shiftL > 0) for (let i = 0; i < n; i++) out[i] = Math.max(out[i] + shiftL, i ? out[i - 1] + g : lo);
    const shiftR = out[n - 1] - hi; if (shiftR > 0) for (let i = n - 1; i >= 0; i--) out[i] = Math.min(out[i] - shiftR, i < n - 1 ? out[i + 1] - g : hi);
    return out;
}

export function fmtTick(v: number, dec: number) { return (Math.abs(v) < 1e-12 ? 0 : v).toFixed(dec); }

// ── main render ──────────────────────────────────────────────
export function renderScene(p: Painter, sc: Scene, L: Layout): { atoms: AtomPos[]; inset: { x: number; y: number; w: number; h: number } | null } {
    const { doc, view: v, theme: T, st, flags } = sc;
    const nmr = isNMR(doc); const s = doc.spec;
    p.rect(0, 0, L.w, L.h, T.bg);

    // axes ──────────────────────────────────────────
    const ticks = niceTicks(v.x0, v.x1, Math.max(3, Math.min(st.numTicks + 2, Math.floor((L.r - L.l) / 60))));
    if (flags.grid) {
        const g: number[] = []; for (const t of ticks.major) { const x = xToPx(L, v, t); g.push(x, L.t, x, L.b); }
        p.segs(g, T.grid, 1);
    }
    const ax: number[] = [];
    const mm: number[] = [];
    for (const t of ticks.major) { const x = xToPx(L, v, t); if (x < L.l - 0.5 || x > L.r + 0.5) continue; ax.push(x, L.b, x, L.b + (nmr ? 5 : -5)); }
    for (const t of ticks.minor) { const x = xToPx(L, v, t); if (x < L.l - 0.5 || x > L.r + 0.5) continue; mm.push(x, L.b, x, L.b + (nmr ? 3 : -3)); }
    p.segs(ax, T.muted, 1); p.segs(mm, T.muted, 0.7);
    if (nmr) p.segs([L.l, L.b + 0.5, L.r, L.b + 0.5], T.muted, 1);
    else p.segs([L.l + 0.5, L.t, L.l + 0.5, L.b, L.l, L.b + 0.5, L.r, L.b + 0.5], T.muted, 1);
    const tdec = Math.max(ticks.decimals, 0);
    for (const t of ticks.major) {
        const x = xToPx(L, v, t); if (x < L.l - 1 || x > L.r + 1) continue;
        p.text(fmtTick(t, tdec), x, L.b + (nmr ? 9 : 5), { color: T.fg, size: 11, align: 'center', base: 'top' });
    }
    const cv = cvScale(doc);
    const xTitle = nmr ? 'δ (ppm)' : s.xLabel;
    p.text(xTitle, (L.l + L.r) / 2, L.h - 6 - L.intBand * 0, { color: T.muted, size: 11, align: 'center', base: 'bottom' });
    if (!nmr) {
        const ym0 = yMap(sc, L, doc, 0);
        const yt = niceTicks(ym0.fromPx(L.b), ym0.fromPx(L.t), Math.max(3, Math.floor((L.b - L.t) / 45)));
        const yseg: number[] = [];
        for (const t of yt.major) {
            const y = ym0.toPx(t); if (y < L.t - 0.5 || y > L.b + 0.5) continue;
            yseg.push(L.l, y, L.l + 5, y);
            p.text(fmtTick(t * cv.f, Math.max(0, yt.decimals - Math.round(Math.log10(cv.f)))), L.l - 6, y, { color: T.fg, size: 11, align: 'right', base: 'middle' });
        }
        p.segs(yseg, T.muted, 1);
        const ylab = s.kind === 'CV' && cv.unit ? `Current (${cv.unit})` : s.yLabel;
        p.text(ylab, 12, (L.t + L.b) / 2, { color: T.muted, size: 11, align: 'center', base: 'middle', rot: -90 });
        if (flags.grid) { const g: number[] = []; for (const t of yt.major) { const y = ym0.toPx(t); if (y > L.t && y < L.b) g.push(L.l, y, L.r, y); } p.segs(g, T.grid, 1); }
        if (s.kind === 'CV') { // zero lines
            const z = ym0.toPx(0); if (z > L.t && z < L.b) p.segs([L.l, z, L.r, z], T.muted, 0.8, [3, 3]);
            const zx = xToPx(L, v, 0); if (zx > L.l && zx < L.r) p.segs([zx, L.t, zx, L.b], T.muted, 0.8, [3, 3]);
        }
    }
    if (sc.title) p.text(sc.title, L.l, 15, { color: T.fg, size: 11.5, base: 'alphabetic', weight: 600 });

    // traces ────────────────────────────────────────
    const clipTop = nmr && !(L.peakBand + L.multBand) ? 0 : L.t;
    p.clip(L.l, clipTop, L.r - L.l, L.b - clipTop + 0.5);
    const all = [doc, ...sc.overlays];
    const geo = nmr ? stackGeometry(sc, L) : { step: 0, hf: 1 }; const stacked = geo.step > 0;
    for (let k = all.length - 1; k >= 0; k--) {
        const d = all[k]; const ym0k = yMap(sc, L, d, d.predicted ? 0 : k);
        const ym: YMap = d.predicted && isNMR(doc) ? { toPx: (y) => ym0k.base - (ym0k.base - ym0k.toPx(y)) * 0.6, fromPx: (px) => ym0k.fromPx(px), base: ym0k.base } : ym0k;
        const col = k === 0 ? T.line : d.predicted ? readable(d.color || '#8a4fbf', T.bg, 3.5) : readable(d.color || T.overlay[(k - 1) % T.overlay.length], T.bg, 4);
        // cut off tall solvent lines at the edge of a spectrum's own band
        const band = stacked && !d.predicted;
        if (band) p.clip(L.l, ym.base - geo.step, L.r - L.l, geo.step + (k === 0 ? L.b - ym.base + 0.5 : geo.step * 0.25));
        if (d.spec.stick) {
            const segs: number[] = [];
            for (let i = 0; i < d.px.length; i++) { const x = xToPx(L, v, d.px[i]); if (x < L.l || x > L.r) continue; segs.push(x, ym.toPx(0), x, ym.toPx(d.py[i])); }
            p.segs(segs, col, st.lineWidth);
            if (k === 0 && !nmr) { // label the major ions
                const idx = Array.from(d.py.keys()).filter((i) => d.py[i] > 0.08 * d.yMaxAbs).sort((a, b) => d.py[b] - d.py[a]).slice(0, 12);
                for (const i of idx) { const x = xToPx(L, v, d.px[i]); if (x > L.l && x < L.r) p.text(d.px[i].toFixed(st.peakDecimals > 1 ? 1 : 0), x, ym.toPx(d.py[i]) - 3, { color: T.fg, size: 9.5, align: 'center', base: 'bottom' }); }
            }
        } else p.poly(tracePoints(d, L, v, ym, sc.res || 4), col, st.lineWidth, d.predicted ? [5, 3] : []);
        if (band) {
            p.unclip();
            const t = d.spec.title.length > 48 ? d.spec.title.substring(0, 47) + '…' : d.spec.title;
            // the title sits just above whatever the spectrum shows underneath it
            const tw = p.measure(t, 10.5) * 1.06; let i0 = indexOf(d.px, pxToX(L, v, L.l)), i1 = indexOf(d.px, pxToX(L, v, L.l + 8 + tw)); if (i0 > i1) [i0, i1] = [i1, i0];
            let top = ym.base; for (let i = i0; i <= i1; i++) { const y = ym.toPx(d.py[i]); if (y < top) top = y; }
            p.text(t, L.l + 4, Math.max(ym.base - geo.step + 12, Math.min(top - 6, ym.base - Math.min(geo.step * 0.5, 26))), { color: col, size: 10.5, base: 'alphabetic', weight: 600 });
        }
    }
    const ym = yMap(sc, L, doc, 0);
    const a = doc.ann;
    const inView = (x: number) => { const px = xToPx(L, v, x); return px >= L.l - 1 && px <= L.r + 1; };

    // integral curves ───────────────────────────────
    const regions: { from: number; to: number; kind: 'int' | 'mult'; i: number }[] = [];
    if (flags.integrals) a.integrals.forEach((r, i) => regions.push({ ...r, kind: 'int', i }));
    if (flags.integrals || flags.multiplets) a.multiplets.forEach((r, i) => regions.push({ from: r.from, to: r.to, kind: 'mult', i }));
    const vals = integralValues(doc);
    if (regions.length && flags.integrals && s.kind === 'CHROM') {
        for (const r of a.integrals) {
            let i0 = indexOf(doc.px, r.from), i1 = indexOf(doc.px, r.to); if (i0 > i1) [i0, i1] = [i1, i0];
            const pts: number[] = []; const step = Math.max(1, Math.floor((i1 - i0) / 800));
            for (let i = i0; i <= i1; i += step) pts.push(xToPx(L, v, doc.px[i]), ym.toPx(doc.py[i]));
            pts.push(xToPx(L, v, doc.px[i1]), ym.toPx(doc.py[i1]));
            pts.push(xToPx(L, v, doc.px[i1]), ym.toPx(doc.py[i1]), xToPx(L, v, doc.px[i0]), ym.toPx(doc.py[i0]));
            p.fillPoly(pts, T.integral + '40');
            p.segs([xToPx(L, v, doc.px[i0]), ym.toPx(doc.py[i0]), xToPx(L, v, doc.px[i1]), ym.toPx(doc.py[i1])], T.integral, 1, [3, 2]);
        }
    } else if (regions.length && flags.integrals) {
        const raw = regions.map((r) => { let i0 = indexOf(doc.px, r.from), i1 = indexOf(doc.px, r.to); if (i0 > i1) [i0, i1] = [i1, i0]; let t = 0; for (let i = i0; i <= i1; i++) t += doc.py[i]; return { i0, i1, t }; });
        const maxT = Math.max(...raw.map((r) => Math.abs(r.t))) || 1;
        const hmax = (L.b - L.t) * 0.2 * (stacked ? geo.hf * 1.6 : 1);
        raw.forEach((r, k) => {
            const reg = regions[k]; if (xToPx(L, v, Math.max(reg.from, reg.to)) < L.l - 50 && xToPx(L, v, Math.min(reg.from, reg.to)) < L.l) { /* still draw */ }
            const pts: number[] = []; let acc = 0; const step = Math.max(1, Math.floor((r.i1 - r.i0) / 600));
            const base = ym.base - 3;
            const goRight = xToPx(L, v, doc.px[r.i0]) < xToPx(L, v, doc.px[r.i1]);
            const order = goRight ? [r.i0, r.i1, 1] : [r.i1, r.i0, -1];
            for (let i = order[0]; goRight ? i <= order[1] : i >= order[1]; i += order[2] * step) {
                for (let q = 0; q < step; q++) { const ii = i + q * order[2]; if (ii >= r.i0 && ii <= r.i1) acc += doc.py[ii]; }
                pts.push(xToPx(L, v, doc.px[i]), base - (acc / maxT) * hmax);
            }
            p.poly(pts, T.integral, 0.9, [], 0.85);
        });
    }

    p.unclip(); // labels live in the bands above the plot

    // multiplet brackets ────────────────────────────
    if (flags.multiplets && a.multiplets.length) {
        const items = a.multiplets.map((m, i) => ({ m, i, cx: xToPx(L, v, m.center) })).filter((o) => o.cx > L.l - 2 && o.cx < L.r + 2).sort((p1, p2) => p1.cx - p2.cx);
        const labels = items.map((o) => (o.m.mult === 'm' && Math.abs(o.m.from - o.m.to) > 0.03 && !sc.compact ? `${Math.max(o.m.from, o.m.to).toFixed(2)}–${Math.min(o.m.from, o.m.to).toFixed(2)}` : o.m.center.toFixed(2)));
        const widths = labels.map((t) => p.measure(t, 10.5, 600));
        const gap = Math.max(34, ...widths.map((w) => w + 8));
        const lx = fanLayout(items.map((o) => o.cx), gap, L.l + gap / 2, L.r - gap / 2);
        const yLab = L.top + 9; const lines = L.multBand - 20;
        const yBr = L.top + L.multBand - 5;   // brackets sit in one row above the spectrum, nothing is drawn through it
        items.forEach((o, k) => {
            const m = o.m; const x1 = Math.max(L.l, Math.min(xToPx(L, v, m.from), xToPx(L, v, m.to))), x2 = Math.min(L.r, Math.max(xToPx(L, v, m.from), xToPx(L, v, m.to)));
            const asg = a.assign.find((q) => q.kind === 'mult' && Math.abs(q.x - m.center) < 1e-6);
            const hot = !!sc.hl && (sc.hl.xs.some((x) => Math.abs(x - m.center) < 1e-6) || (!!asg && asg.atoms.some((q) => sc.hl!.atoms.has(q))));
            const col = hot ? T.accent : T.multiplet;
            if (hot) p.rect(x1 - 2, L.t, x2 - x1 + 4, L.b - L.t, T.accent.startsWith('#') ? T.accent.substring(0, 7) + '18' : 'rgba(124,58,237,0.09)');
            p.text(labels[k], lx[k], yLab, { color: col, size: 10.5, align: 'center', base: 'middle', weight: 600 });
            const jtxt = m.mult + (m.J.length && !sc.compact ? ` ${m.J.map((j) => j.toFixed(1)).join(', ')}` : '');
            const room = Math.min(k > 0 ? lx[k] - lx[k - 1] : 1e9, k < lx.length - 1 ? lx[k + 1] - lx[k] : 1e9);
            p.text(p.measure(jtxt, 9) > room - 4 ? m.mult : jtxt, lx[k], yLab + 12, { color: T.muted, size: 9, align: 'center', base: 'middle' });
            if (asg) { const t = asg.label.length > 12 ? asg.label.substring(0, 11) + '…' : asg.label; p.text(t, lx[k], yLab + 23, { color: hot ? T.accent : T.muted, size: 9, align: 'center', base: 'middle', weight: hot ? 700 : 400 }); }
            const mid = (x1 + x2) / 2; const y0 = L.top + lines + 3;
            p.segs([lx[k], y0, lx[k], y0 + 3, lx[k], y0 + 3, mid, yBr - 2, mid, yBr - 2, mid, yBr], col, 0.7, [], 0.7);
            p.poly([x1, yBr + 4, x1, yBr, x2, yBr, x2, yBr + 4], col, hot ? 1.8 : 1);
        });
    }

    // peaks ─────────────────────────────────────────
    const vis = a.peaks.filter(inView).sort((p1, p2) => xToPx(L, v, p1) - xToPx(L, v, p2));
    if (vis.length) {
        const dec = s.kind === 'NMR' ? (s.nucleus && /13C/i.test(s.nucleus) ? Math.max(1, st.peakDecimals - 1) : st.peakDecimals) : s.kind === 'IR' || s.kind === 'RAMAN' || s.kind === 'UVVIS' ? 0 : st.peakDecimals;
        const down = !!s.peaksDown;
        const ticksP: number[] = [];
        const pts = vis.map((x) => { const px = xToPx(L, v, x); const py = ym.toPx(valueAt(doc.px, doc.py, x)); return { x, px, py }; });
        for (const q of pts) ticksP.push(q.px, q.py + (down ? 3 : -3), q.px, q.py + (down ? 8 : -8));
        if (flags.peakLabels && !down && !nmr) {
            let last = -1e9;
            pts.forEach((q) => {
                const pa = a.assign.find((z) => z.kind === 'peak' && Math.abs(z.x - q.x) < 1e-6);
                const lab = q.x.toFixed(dec) + (pa ? `  ${pa.label}` : '');
                ticksP.push(q.px, q.py - 3, q.px, q.py - 8);
                if (q.px - last < 12) return;
                const tw = p.measure(lab, 10);
                if (q.py - 10 - tw < L.t) p.text(lab, q.px + 4, Math.max(L.t + 8, q.py), { color: T.peak, size: 10, align: 'left', base: 'middle' });
                else p.text(lab, q.px + 3.5, q.py - 10, { color: T.peak, size: 10, align: 'left', base: 'alphabetic', rot: -90 });
                last = q.px;
            });
            p.segs(ticksP, T.peak, 0.8);
        } else if (flags.peakLabels && down) {
            let last = -1e9;
            pts.forEach((q) => {
                if (q.px - last < 12) { ticksP.push(q.px, q.py + 4, q.px, q.py + 8); return; }
                const pa = a.assign.find((z) => z.kind === 'peak' && Math.abs(z.x - q.x) < 1e-6);
                const lab = q.x.toFixed(dec) + (pa ? `  ${pa.label}` : '');
                if (q.py + 10 + p.measure(lab, 10) > L.b) { if (q.px - 8 - p.measure(lab, 10) > last) p.text(lab, q.px - 4, Math.min(q.py, L.b - 8), { color: T.peak, size: 10, align: 'right', base: 'middle' }); }
                else p.text(lab, q.px - 3.5, q.py + 8, { color: T.peak, size: 10, align: 'left', base: 'alphabetic', rot: 90 });
                last = q.px;
            });
            p.segs(ticksP, T.peak, 0.8);
        } else if (flags.peakLabels) {
            const lab = pts.map((q) => { const pa = a.assign.find((z) => z.kind === 'peak' && Math.abs(z.x - q.x) < 1e-6); return q.x.toFixed(dec) + (pa ? `  ${pa.label}` : ''); });
            const tw = Math.max(...lab.map((t) => p.measure(t, 10)));
            const bandTop = L.top + L.multBand, bandBot = bandTop + L.peakBand;
            const textBot = bandTop + Math.min(L.peakBand - 18, tw + 4);
            const lx = fanLayout(pts.map((q) => q.px), 11.5, L.l + 6, L.r - 6);
            const lead: number[] = [];
            const dense = lx.length > 1 && lx[1] - lx[0] < 7;
            pts.forEach((q, k) => {
                if (!dense) p.text(lab[k], lx[k] + 3.5, textBot, { color: T.peak, size: 10, align: 'left', base: 'alphabetic', rot: -90 });
                // a short fan that ends above the spectrum; the small tick on the line itself completes it
                lead.push(lx[k], textBot + 2, lx[k], textBot + 5, lx[k], textBot + 5, q.px, bandBot - 3, q.px, bandBot - 3, q.px, bandBot);
            });
            if (!dense) p.segs(ticksP.filter((_, k) => pts[Math.floor(k / 4)].py > L.t + 8), T.peak, 0.8, [], 0.7);
            p.segs(lead, T.peak, 0.6, [], 0.6);
            if (dense) p.text(`${pts.length} peaks — zoom in to read labels`, (L.l + L.r) / 2, bandTop + 14, { color: T.muted, size: 10, align: 'center', base: 'middle', italic: true });
        } else p.segs(ticksP, T.peak, 0.8, [], 0.7);
    }

    // CV / generic marks ────────────────────────────
    for (const m of a.marks) {
        if (!inView(m.x)) continue;
        const px = xToPx(L, v, m.x), py = ym.toPx(m.y);
        p.circle(px, py, 3.5, T.peak);
        p.text(m.label, px, py + (m.label.startsWith('Epc') ? 16 : -8), { color: T.fg, size: 10.5, align: 'center', base: 'middle', weight: 600 });
    }

    // integral labels below the axis ────────────────
    if (L.intBand && regions.length) {
        const items = regions.map((r) => ({ r, x1: xToPx(L, v, r.from), x2: xToPx(L, v, r.to) }))
            .filter((o) => Math.max(o.x1, o.x2) > L.l && Math.min(o.x1, o.x2) < L.r).sort((p1, p2) => (p1.x1 + p1.x2) - (p2.x1 + p2.x2));
        const y0 = L.b + 28; const txt = items.map((o) => (o.r.kind === 'int' ? vals.ints[o.r.i] : vals.mults[o.r.i]).toFixed(s.kind === 'CHROM' ? 1 : 2) + (s.kind === 'CHROM' ? '%' : ''));
        const gap = Math.max(26, ...txt.map((t) => p.measure(t, 10) + 6));
        const lx = fanLayout(items.map((o) => (o.x1 + o.x2) / 2), gap, L.l + gap / 2, L.r - gap / 2);
        const br: number[] = [];
        items.forEach((o, k) => {
            const a1 = Math.max(L.l, Math.min(o.x1, o.x2)), a2 = Math.min(L.r, Math.max(o.x1, o.x2));
            br.push(a1, y0 - 3, a1, y0, a1, y0, a2, y0, a2, y0, a2, y0 - 3);
            p.text(txt[k], lx[k], y0 + 3, { color: T.integral, size: 10, align: 'center', base: 'top' });
        });
        p.segs(br, T.integral, 0.9);
    }

    // phase pivot ───────────────────────────────────
    if (sc.pivot !== undefined && !isNaN(sc.pivot)) { const x = xToPx(L, v, sc.pivot); p.segs([x, L.t, x, L.b], T.accent, 1, [5, 4]); p.text('pivot', x + 4, L.t + 10, { color: T.accent, size: 10 }); }

    // legend ────────────────────────────────────────
    if (flags.legend && sc.overlays.length && !stacked) {
        const names = all.map((d) => d.spec.title.length > 34 ? d.spec.title.substring(0, 33) + '…' : d.spec.title);
        const w = Math.max(...names.map((n) => p.measure(n, 10.5))) + 34;
        const x0 = L.r - w - 6, y0 = L.t + 6;
        p.rect(x0, y0, w, names.length * 16 + 8, T.bg);
        names.forEach((n, k) => {
            const col = k === 0 ? T.line : readable(all[k].color || T.overlay[(k - 1) % T.overlay.length], T.bg, 4);
            p.segs([x0 + 8, y0 + 12 + k * 16, x0 + 24, y0 + 12 + k * 16], col, 2);
            p.text(n, x0 + 29, y0 + 12 + k * 16, { color: T.fg, size: 10.5, base: 'middle' });
        });
    }

    // structure inset ───────────────────────────────
    let atoms: AtomPos[] = []; let inset: { x: number; y: number; w: number; h: number } | null = null;
    if (sc.mol && sc.structure && sc.showStructure !== false) {
        const pw = L.r - L.l, ph = L.b - L.t, ps = sc.structure.pos;
        const w = Math.max(120, Math.min(pw * 0.6, ps.fw * pw)); const h = Math.min(ph * 0.9, w * 0.72);
        const x = Math.min(L.r - w, Math.max(L.l, L.l + ps.fx * pw)), y = Math.min(L.b - h, Math.max(L.t, L.t + ps.fy * ph));
        inset = { x, y, w, h };
        const assigned = new Map<number, string>();
        for (const q of a.assign) for (const at of q.atoms) assigned.set(at, q.kind === 'mult' ? T.multiplet : T.peak);
        atoms = drawStructure(p, sc.mol, inset, T, { numbers: sc.structure.numbers, hl: sc.hl?.atoms || new Set(), hlColor: T.accent.startsWith('#') ? T.accent : '#7c3aed', assigned, frame: false });
    }
    return { atoms, inset };
}

export function defaultView(doc: SpecDoc, st: ChemSpecSettings): ViewState {
    const x = doc.px, y = doc.py; const s = doc.spec;
    let lo = Infinity, hi = -Infinity; for (let i = 0; i < x.length; i++) { if (x[i] < lo) lo = x[i]; if (x[i] > hi) hi = x[i]; }
    if (!isFinite(lo)) { lo = 0; hi = 1; }
    if (s.kind === 'NMR') {
        let L = hi, R = lo;
        const nuc = (s.nucleus || '').toUpperCase();
        if (nuc.includes('1H')) { L = Math.min(hi, st.defaultNmrRangeMax); R = Math.max(lo, st.defaultNmrRangeMin); }
        else if (nuc.includes('13C')) { L = Math.min(hi, 230); R = Math.max(lo, -10); }
        if (L - R < 0.5) { L = hi; R = lo; }
        return { x0: L, x1: R, ys: 1, yOff: 0, yMin: 0, yMax: 1 };
    }
    const [i0, i1] = segmentRange(doc);
    let ymn = Infinity, ymx = -Infinity; for (let i = i0; i <= i1; i++) { if (y[i] < ymn) ymn = y[i]; if (y[i] > ymx) ymx = y[i]; }
    if (s.stick) ymn = 0;
    const pad = (ymx - ymn) * 0.06 || 1;
    let xlo = lo, xhi = hi;
    if (s.kind === 'CV') { let a = Infinity, b = -Infinity; for (let i = i0; i <= i1; i++) { a = Math.min(a, x[i]); b = Math.max(b, x[i]); } xlo = a; xhi = b; const px = (xhi - xlo) * 0.04; xlo -= px; xhi += px; }
    if (s.stick) { const px = (xhi - xlo) * 0.03 || 1; xlo -= px; xhi += px; }
    return { x0: s.xReversed ? xhi : xlo, x1: s.xReversed ? xlo : xhi, ys: 1, yOff: 0, yMin: ymn - pad * (s.stick ? 0 : s.peaksDown ? (doc.ann.assign.length ? 9 : 4) : 1), yMax: ymx + pad * (s.stick ? 2 : 1) };
}
