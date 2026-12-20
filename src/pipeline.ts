// ─────────────────────────────────────────────────────────────
//  Automatic processing of new NMR datasets
//  (phase → baseline → reference → peaks / multiplets / integrals
//   → structure from the ELN note → assignment → report + figure)
// ─────────────────────────────────────────────────────────────
import { App, TFile, normalizePath } from 'obsidian';
import { ChemSpecSettings, SOLVENTS, SpecDoc, Multiplet } from './types';
import {
    analyzeMultiplet, autoPhase, estimateNoise, findRegions, indexOf, integrate, phaseInput, pickPeaks, processDoc, prominentPeaks, valueAt,
} from './processing';
import { CanvasPainter, Scene, SvgPainter, computeLayout, defaultView, makeTheme, renderScene } from './scene';
import { autoAssign, AssignResult, makeStructure } from './analysis';
import { serializeDoc } from './docio';
import { baseName, dirName } from './source';

export interface AutoOptions {
    reprocessFid: boolean; phase: boolean; baseline: boolean; reference: boolean;
    figure: 'svg' | 'png' | 'both' | 'none'; report: boolean; linkExperiment: boolean; appendToExperiment: boolean; log: boolean;
    outputFolder: string;
}

export interface AutoResult { doc: SpecDoc; reportPath?: string; nmrPath: string; figures: string[]; summary: string; assign: AssignResult | null; experiment?: string; warnings: string[]; }

// residual solvent + water (Fulmer et al., Organometallics 2010)
const WATER: Record<string, number> = { 'CDCl₃': 1.56, 'DMSO-d₆': 3.33, 'CD₃OD': 4.87, 'CD₃CN': 2.13, 'Acetone-d₆': 2.84, 'C₆D₆': 0.40, 'CD₂Cl₂': 1.52, 'THF-d₈': 2.46, 'Toluene-d₈': 0.43, 'Pyridine-d₅': 4.96, 'D₂O': 4.79 };

export const solventOf = (doc: SpecDoc) => SOLVENTS.find((q) => q.name !== 'TMS' && q.aliases.some((a) => (doc.spec.solvent || '').toLowerCase().replace(/[^a-z0-9]/g, '').includes(a.replace(/[^a-z0-9]/g, ''))));

// ── headless processing steps ────────────────────────────────
export function autoPhaseDoc(doc: SpecDoc) {
    const inp = phaseInput(doc); if (!inp) return;
    const r = autoPhase(inp.re, inp.im, 0.5);
    doc.proc.ph0 = r.ph0; doc.proc.ph1 = r.ph1; processDoc(doc);
}

export function referenceDoc(doc: SpecDoc): string | null {
    const is13 = /13C/i.test(doc.spec.nucleus || '');
    const tallest = (c: number[]) => c.reduce((b, p) => (valueAt(doc.px, doc.py, p) > valueAt(doc.px, doc.py, b) ? p : b), c[0]);
    const solv = solventOf(doc); if (!solv) return is13 ? null : referenceTMS(doc);
    const t = (is13 ? solv.c : solv.h)[0]; if (t === undefined) return null;
    const w = is13 ? 1.5 : 0.15;
    const c = pickPeaks(doc.px, doc.py, t + w, t - w, -Infinity);
    if (!c.length) return null;
    // residual solvent = tallest line in the window (TopSpin data is usually within ±0.1 ppm)
    const hMax = valueAt(doc.px, doc.py, tallest(c));
    const strong = c.filter((p) => valueAt(doc.px, doc.py, p) >= 0.3 * hMax);
    let best = tallest(c);
    if (is13 && solv.name === 'CDCl₃') {
        // CDCl3 1:1:1 triplet (J ≈ 32 Hz ≈ 0.32 ppm at 100 MHz): use the centre line
        const tri = strong.filter((p) => Math.abs(p - best) < 0.7).sort((a, b) => a - b);
        if (tri.length === 3) best = tri[1];
    }
    const d = t - best;
    doc.proc.ref += d; processDoc(doc);
    return `${solv.name} δ ${t.toFixed(2)} (${d >= 0 ? '+' : ''}${d.toFixed(3)} ppm)`;
}

function referenceTMS(doc: SpecDoc): string | null {
    const t = pickPeaks(doc.px, doc.py, 0.1, -0.1, 20 * estimateNoise(doc.py)); if (!t.length) return null;
    const p = t.reduce((b, q) => (Math.abs(q) < Math.abs(b) ? q : b), t[0]);
    doc.proc.ref -= p; processDoc(doc); return `TMS δ 0.00 (${(-p).toFixed(3)} ppm)`;
}

export interface Classified { m: Multiplet; i: number; kind: 'signal' | 'solvent' | 'water' | 'TMS' | 'minor'; n: number; raw: number; }

/** Integer proton counts robust to impurities: choose the unit that makes the major signals near-integer. */
export function normalise(doc: SpecDoc, exclude: Set<number>): { unit: number; idx: number; val: number } | null {
    const raw = doc.ann.multiplets.map((m) => integrate(doc.px, doc.py, m.from, m.to));
    const cand = raw.map((v, i) => ({ v, i })).filter((q) => !exclude.has(q.i) && q.v > 0);
    if (!cand.length) return null;
    const mx = Math.max(...cand.map((q) => q.v));
    const major = cand.filter((q) => q.v >= 0.08 * mx);
    let best: { unit: number; idx: number; val: number; err: number } | null = null;
    for (const c of major) for (let n = 1; n <= 6; n++) {
        const u = c.v / n;
        if (Math.min(...major.map((q) => q.v / u)) < 0.7) continue;
        const counts = major.map((q) => q.v / u);
        const err = counts.reduce((s, x) => s + Math.abs(x - Math.round(x)), 0) / major.length + 0.015 * n + 0.002 * counts.reduce((s, x) => s + x, 0);
        if (!best || err < best.err) best = { unit: u, idx: c.i, val: n, err };
    }
    if (!best) return null;
    doc.ann.intRef = { kind: 'mult', index: best.idx, value: best.val };
    return best;
}

function apex(doc: SpecDoc, a: number, b: number) {
    let i0 = indexOf(doc.px, a), i1 = indexOf(doc.px, b); if (i0 > i1) [i0, i1] = [i1, i0];
    let k = i0; for (let i = i0; i <= i1; i++) if (doc.py[i] > doc.py[k]) k = i; return doc.px[k];
}

export function classifySignals(doc: SpecDoc): Classified[] {
    const solv = solventOf(doc);
    const hs = solv ? solv.h : [7.26]; const water = solv ? WATER[solv.name] : undefined;
    const raw = doc.ann.multiplets.map((m) => integrate(doc.px, doc.py, m.from, m.to));
    const excl = new Set<number>();
    const kinds: Classified['kind'][] = doc.ann.multiplets.map((m, i) => {
        const narrow = Math.abs(m.from - m.to) < 0.06 || /^s/.test(m.mult);
        const top = apex(doc, m.from, m.to);
        if (hs.some((h) => Math.abs(top - h) < 0.02) && (narrow || Math.abs(m.from - m.to) < 0.12)) { excl.add(i); return 'solvent'; }
        if (water !== undefined && Math.abs(top - water) < 0.08 && Math.abs(m.from - m.to) < 0.15) { excl.add(i); return 'water'; }
        if (Math.abs(top) < 0.03 && narrow) { excl.add(i); return 'TMS'; }
        return 'signal';
    });
    const nr = normalise(doc, excl);
    return doc.ann.multiplets.map((m, i) => {
        const n = nr ? raw[i] / nr.unit : 0;
        let k = kinds[i];
        if (k === 'signal' && nr && n < 0.45) k = 'minor';
        return { m, i, kind: k, n, raw: raw[i] };
    });
}

function tallestSignal(doc: SpecDoc, lo: number, hi: number): number {
    const solv = solventOf(doc); const is13 = /13C/i.test(doc.spec.nucleus || '');
    const sv = solv ? (is13 ? solv.c : solv.h) : []; const w = solv ? WATER[solv.name] : undefined;
    let t = 0;
    for (let i = 0; i < doc.px.length; i++) {
        const x = doc.px[i]; if (x < lo || x > hi || Math.abs(x) < 0.05 || sv.some((q) => Math.abs(q - x) < (is13 ? 1.2 : 0.03)) || (w !== undefined && Math.abs(x - w) < 0.08)) continue;
        if (doc.py[i] > t) t = doc.py[i];
    }
    return t;
}

// ── reports ──────────────────────────────────────────────────
const nucTxt = (n: string) => n.replace(/^(\d+)([A-Za-z]+)$/, '$1$2');

export function acsReport1H(doc: SpecDoc, cls: Classified[]): string {
    const s = doc.spec;
    const parts = cls.filter((c) => c.kind === 'signal').sort((a, b) => b.m.center - a.m.center).map((c) => {
        const m = c.m;
        const shift = m.mult === 'm' ? `${m.from.toFixed(2)}–${m.to.toFixed(2)}` : m.center.toFixed(2);
        const j = m.J.length ? `, J = ${m.J.map((v) => v.toFixed(1)).join(', ')} Hz` : '';
        return `${shift} (${m.mult}${j}, ${Math.max(1, Math.round(c.n))}H)`;
    });
    return `${nucTxt(s.nucleus || '1H')} NMR (${Math.round(s.sf || 400)} MHz, ${solventLabel(doc)}) δ ${parts.join(', ')}.`;
}

function solventLabel(doc: SpecDoc) { const sv = solventOf(doc); return sv ? sv.name.replace('₃', '3').replace('₆', '6').replace('₂', '2').replace('₈', '8').replace('₅', '5') : doc.spec.solvent || ''; }

export function acsReport13C(doc: SpecDoc): string {
    const peaks = [...doc.ann.peaks].sort((a, b) => b - a);
    const uniq: number[] = []; for (const p of peaks) if (!uniq.length || Math.abs(uniq[uniq.length - 1] - p) > 0.05) uniq.push(p);
    return `${nucTxt(doc.spec.nucleus || '13C')} NMR (${Math.round(doc.spec.sf || 100)} MHz, ${solventLabel(doc)}) δ ${uniq.map((p) => p.toFixed(1)).join(', ')}.`;
}

// ── figure ───────────────────────────────────────────────────
export function figureView(doc: SpecDoc, st: ChemSpecSettings) {
    const v = defaultView(doc, st);
    if (doc.spec.kind !== 'NMR') return v;
    const is13 = /13C/i.test(doc.spec.nucleus || '');
    const xs = is13 ? doc.ann.peaks : ([] as number[]).concat(...doc.ann.multiplets.map((m) => [m.from, m.to]));
    if (!xs.length) return v;
    const hi = Math.max(...xs), lo = Math.min(...xs);
    if (is13) { v.x0 = Math.min(230, Math.max(200, Math.ceil((hi + 10) / 10) * 10)); v.x1 = Math.min(0, Math.floor((lo - 5) / 10) * 10); }
    else { v.x0 = Math.min(st.defaultNmrRangeMax, Math.max(10, Math.ceil(hi + 0.5))); v.x1 = Math.max(st.defaultNmrRangeMin, Math.min(0, Math.floor(lo - 0.3))); }
    // scale to the tallest non-solvent signal
    const solv = solventOf(doc); const sv = solv ? (is13 ? solv.c : solv.h) : [];
    let tall = 0;
    for (let i = 0; i < doc.px.length; i++) { const x = doc.px[i]; if (x > v.x0 || x < v.x1 || sv.some((q) => Math.abs(q - x) < (is13 ? 1.2 : 0.03)) || Math.abs(x) < 0.05) continue; tall = Math.max(tall, doc.py[i]); }
    if (tall > 0) v.ys = Math.min(50, doc.yMaxAbs / tall);
    return v;
}

export function figureScene(doc: SpecDoc, st: ChemSpecSettings, title: string): Scene {
    const is13 = /13C/i.test(doc.spec.nucleus || '');
    return {
        doc, overlays: [], view: figureView(doc, st), st, theme: makeTheme(activeDocument.body, st, true),
        flags: { peakLabels: is13 || doc.spec.kind !== 'NMR', integrals: !is13, multiplets: !is13, grid: false, legend: false, stack: 'stack' },
        compact: false, title, mol: doc.mol ?? null, structure: doc.structure, showStructure: !!doc.structure,
    };
}

export function figureSVG(doc: SpecDoc, st: ChemSpecSettings, title: string, w = 1400, h = 620): string {
    const sc = figureScene(doc, st, title); const p = new SvgPainter(w, h);
    renderScene(p, sc, computeLayout(sc, w, h)); return p.toString();
}

export async function figurePNG(doc: SpecDoc, st: ChemSpecSettings, title: string, w = 1400, h = 620, scale = 2): Promise<ArrayBuffer | null> {
    const c = createEl('canvas'); c.width = w * scale; c.height = h * scale;
    const ctx = c.getContext('2d'); if (!ctx) return null; ctx.scale(scale, scale);
    const sc = figureScene(doc, st, title); renderScene(new CanvasPainter(ctx), sc, computeLayout(sc, w, h));
    const blob: Blob | null = await new Promise((res) => c.toBlob((b) => res(b), 'image/png'));
    return blob ? blob.arrayBuffer() : null;
}

// ── experiment note lookup (ChemEdit ELN) ────────────────────
export function sampleCode(name: string): string | null {
    const m = name.match(/^([A-Za-z]{1,8}[-_ ]?\d{1,5})(?![\d])/); return m ? m[1] : null;
}

export function findExperimentNote(app: App, code: string): TFile | null {
    const c = code.toLowerCase(); const alt = c.replace(/[-_ ]/g, '');
    let best: TFile | null = null;
    for (const f of app.vault.getMarkdownFiles()) {
        const b = f.basename.toLowerCase();
        if (b === c || b.replace(/[-_ ]/g, '') === alt) return f;
        if (b.startsWith(c) && !/\d/.test(b.charAt(c.length)) && !best) best = f;
    }
    return best;
}

/** Product structure from an experiment note: ```eln products, ```smiles / ```mol blocks or a smiles: property. */
export function structureFromNote(text: string): string | null {
    const eln = text.match(/```eln\s*\n([\s\S]*?)```/);
    if (eln) {
        const pr = eln[1].split(/^products:\s*$/m)[1];
        const sm = pr && pr.match(/smiles:\s*["']?([^"'\n#]+?)["']?\s*$/m);
        if (sm && sm[1].trim()) return sm[1].trim();
    }
    const mol = text.match(/```mol\s*\n([\s\S]*?M {2}END)/); if (mol) return mol[1];
    const smi = text.match(/```smiles\s*\n\s*([^\s`]+)/); if (smi) return smi[1];
    const fm = text.match(/^smiles:\s*["']?([^"'\n]+)["']?\s*$/m); if (fm) return fm[1].trim();
    return null;
}

// ── main entry ───────────────────────────────────────────────
export async function autoProcess(app: App, st: ChemSpecSettings, doc: SpecDoc, o: AutoOptions, write: { text: (p: string, t: string) => Promise<void>; bin: (p: string, b: ArrayBuffer) => Promise<void> }): Promise<AutoResult> {
    const warnings: string[] = []; const s = doc.spec;
    const is13 = /13C/i.test(s.nucleus || ''); const nmr = s.kind === 'NMR';
    const dsDir = doc.originPath || s.source;
    const sample = baseName(dirName(dsDir) || dsDir); const expno = baseName(dsDir);
    const stem = (/^\d+$/.test(expno) ? `${sample}-${expno}` : sample).replace(/[\\/:*?"<>|]+/g, '_') + (nmr ? `_${(s.nucleus || '1H').replace(/[^A-Za-z0-9]/g, '')}` : '');
    const out = normalizePath(o.outputFolder || dirName(dsDir) || '/');
    const file = (ext: string) => normalizePath(`${out}/${stem}.${ext}`);

    // 1. processing
    if (nmr) {
        if (o.reprocessFid && s.fid && !doc.useFid) { doc.useFid = true; doc.cache = {}; processDoc(doc); }
        if (o.phase && doc.useFid) autoPhaseDoc(doc);
        if (o.baseline && doc.useFid) { doc.proc.baseline = 3; processDoc(doc); }   // TopSpin 1r is already baseline-corrected
        if (o.reference) { const r = referenceDoc(doc); if (!r) warnings.push(`Not referenced (solvent “${s.solvent}” not recognised or signal not found).`); else s.meta.push(['Referenced', r]); }
    }
    // 2. analysis
    let cls: Classified[] = [];
    const lo = nmr ? (is13 ? -5 : -0.5) : Math.min(...doc.px), hi = nmr ? (is13 ? 230 : 12) : Math.max(...doc.px);
    if (nmr && !is13) {
        const sf = s.sf || 400; const noise = estimateNoise(doc.py);
        // high-dynamic-range spectra: Lorentzian tails of strong lines stay above k·σ over ppm-wide stretches,
        // so also require a small fraction of the tallest real (non-solvent) line
        const tall = tallestSignal(doc, lo, hi);
        doc.ann.multiplets = findRegions(doc.px, doc.py, sf, st.peakSensitivity, tall * 0.002).filter(([a, b]) => Math.min(a, b) > lo && Math.max(a, b) < hi).map(([a, b]) => analyzeMultiplet(doc.px, doc.py, a, b, sf, noise));
        cls = classifySignals(doc);
        // keep solvent / water / TMS out of the annotations (they stay in the report as “not reported”)
        const keepIdx = cls.filter((c) => c.kind === 'signal' || c.kind === 'minor');
        doc.ann.multiplets = keepIdx.map((c) => c.m);
        const big = cls.filter((c) => c.kind === 'signal'); normalise(doc, new Set(doc.ann.multiplets.map((m, i) => i).filter((i) => !big.some((b) => b.m === doc.ann.multiplets[i]))));
        doc.ann.peaks = [];   // line positions live in the multiplets; a peak list only clutters a 1H figure
    } else if (nmr) {
        const noise = estimateNoise(doc.py);
        const solv = solventOf(doc); const sv = solv ? solv.c : [];
        doc.ann.peaks = prominentPeaks(doc.px, doc.py, hi, lo, noise * st.peakSensitivity * 0.6, noise * st.peakSensitivity * 1.2).filter((p) => !sv.some((q) => Math.abs(p - q) < 0.6));
    } else {
        let i0 = indexOf(doc.px, lo), i1 = indexOf(doc.px, hi); if (i0 > i1) [i0, i1] = [i1, i0];
        let mn = Infinity, mx = -Infinity; for (let i = i0; i <= i1; i++) { mn = Math.min(mn, doc.py[i]); mx = Math.max(mx, doc.py[i]); }
        const down = !!s.peaksDown;
        doc.ann.peaks = prominentPeaks(doc.px, doc.py, lo, hi, (mx - mn) * 0.04, down ? mx - (mx - mn) * 0.04 : mn + (mx - mn) * 0.05, down);
    }
    // 3. structure from the experiment note
    let expNote: TFile | null = null; let assign: AssignResult | null = null;
    const code = sampleCode(sample);
    if (o.linkExperiment && code) {
        expNote = findExperimentNote(app, code);
        if (expNote && !doc.structure) {
            const smi = structureFromNote(await app.vault.cachedRead(expNote));
            if (smi) {
                try { const { info, mol } = await makeStructure(smi, expNote.basename); info.pos = { fx: 0.62, fy: 0.03, fw: 0.24 }; doc.structure = info; doc.mol = mol; }
                catch (e) { warnings.push(`Structure in [[${expNote.basename}]] could not be read: ${e instanceof Error ? e.message : String(e)}`); }
            }
        }
    }
    if (doc.structure && nmr) {
        // assign only real signals (solvent / impurities removed temporarily)
        const keep = doc.ann.multiplets; const keepRef = doc.ann.intRef;
        if (cls.length) { doc.ann.multiplets = cls.filter((c) => c.kind === 'signal').map((c) => c.m); normalise(doc, new Set()); }
        try { assign = autoAssign(doc, st); } catch (e) { warnings.push('Assignment failed: ' + (e instanceof Error ? e.message : String(e))); }
        if (cls.length) { doc.ann.multiplets = keep; doc.ann.intRef = keepRef; }
    }
    // 4. outputs
    doc.dirty = false;
    const nmrPath = file('nmr');
    doc.saveTarget = nmrPath;
    await write.text(nmrPath, serializeDoc(doc));
    const title = `${sample}${/^\d+$/.test(expno) ? ` (expno ${expno})` : ''} · ${s.nucleus || ''} ${s.sf ? Math.round(s.sf) + ' MHz' : ''} · ${s.solvent || ''}`;
    const figures: string[] = [];
    if (o.figure === 'svg' || o.figure === 'both') { const p = file('svg'); await write.text(p, figureSVG(doc, st, title)); figures.push(p); }
    if (o.figure === 'png' || o.figure === 'both') { const b = await figurePNG(doc, st, title); if (b) { const p = file('png'); await write.bin(p, b); figures.push(p); } }

    const report = nmr ? (is13 ? acsReport13C(doc) : acsReport1H(doc, cls)) : `Peaks: ${[...doc.ann.peaks].sort((a, b) => b - a).map((p) => p.toFixed(0)).join(', ')}`;
    let reportPath: string | undefined;
    if (o.report) {
        reportPath = file('md');
        await write.text(reportPath, reportNote(doc, { report, cls, figures, nmrPath, assign, expNote, warnings, sample, expno, dsDir }));
    }
    if (o.appendToExperiment && expNote && reportPath) {
        const add = `\n\n### ${s.nucleus || 'NMR'} (auto, ${new Date().toISOString().slice(0, 10)})\n${report}\n![[${figures[0] || reportPath}]]\n[[${reportPath.replace(/\.md$/, '')}|Full report]]\n`;
        await app.vault.process(expNote, (t) => t.includes(reportPath.replace(/\.md$/, '')) ? t : t + add);
    }
    if (o.log && reportPath) await appendLog(app, out, doc, reportPath, cls, assign);
    const nSig = cls.filter((c) => c.kind === 'signal').length;
    const summary = nmr ? (is13 ? `${doc.ann.peaks.length} peaks` : `${nSig} signals`) + (assign ? ` · ${assign.assigned}/${assign.total} assigned (${assign.quality})` : '') : `${doc.ann.peaks.length} peaks`;
    return { doc, reportPath, nmrPath, figures, summary, assign, experiment: expNote?.basename, warnings };
}

function reportNote(doc: SpecDoc, r: { report: string; cls: Classified[]; figures: string[]; nmrPath: string; assign: AssignResult | null; expNote: TFile | null; warnings: string[]; sample: string; expno: string; dsDir: string }): string {
    const s = doc.spec; const meta = new Map(s.meta);
    const g = (k: string) => meta.get(k) || '';
    const today = new Date().toISOString().slice(0, 10);
    const y = (v: string) => JSON.stringify(v);
    const fm = ['---', 'type: nmr-report', `sample: ${y(r.sample)}`, /^\d+$/.test(r.expno) ? `expno: ${r.expno}` : '', `nucleus: ${y(s.nucleus || '')}`, `solvent: ${y(s.solvent || '')}`,
        s.sf ? `frequency_MHz: ${s.sf.toFixed(2)}` : '', g('Pulse program') ? `pulse_program: ${y(g('Pulse program'))}` : '', g('Number of scans') ? `scans: ${g('Number of scans')}` : '',
        g('Acquisition date') ? `acquired: ${y(g('Acquisition date'))}` : '', `processed: ${today}`, `dataset: ${y(r.dsDir)}`, `spectrum: ${y(r.nmrPath)}`,
        r.expNote ? `experiment: "[[${r.expNote.basename}]]"` : '', r.assign ? `structure_check: ${y(r.assign.quality)}` : '', 'tags: [nmr, chemspec-auto]', '---'].filter((l) => l).join('\n');
    const L: string[] = [fm, `# ${s.nucleus || ''} NMR – ${r.sample}${/^\d+$/.test(r.expno) ? ` (expno ${r.expno})` : ''}`, ''];
    if (r.expNote) L.push(`Experiment: [[${r.expNote.basename}]]`, '');
    if (r.figures[0]) L.push(`![[${r.figures[0]}]]`, '');
    L.push('## Report', '```', r.report, '```', '');
    const sig = r.cls.filter((c) => c.kind === 'signal');
    if (sig.length) {
        L.push('## Signals', '', '| δ (ppm) | Mult. | J (Hz) | nH | Assignment |', '|---|---|---|---|---|');
        for (const c of [...sig].sort((a, b) => b.m.center - a.m.center)) {
            const a = doc.ann.assign.find((q) => q.kind === 'mult' && Math.abs(q.x - c.m.center) < 1e-6);
            L.push(`| ${c.m.mult === 'm' ? `${c.m.from.toFixed(2)}–${c.m.to.toFixed(2)}` : c.m.center.toFixed(3)} | ${c.m.mult} | ${c.m.J.map((j) => j.toFixed(1)).join(', ') || '–'} | ${c.n.toFixed(2)} | ${a ? a.label : ''} |`);
        }
        L.push('');
    }
    const other = r.cls.filter((c) => c.kind !== 'signal');
    if (other.length) L.push(`**Not reported:** ${other.sort((a, b) => b.m.center - a.m.center).map((c) => `${c.m.center.toFixed(2)} (${c.kind === 'minor' ? `minor, ${c.n.toFixed(2)}H` : c.kind})`).join(' · ')}`, '');
    if (/13C/i.test(s.nucleus || '') || s.kind !== 'NMR') {
        const asg = doc.ann.assign;
        L.push('## Peaks', '', [...doc.ann.peaks].sort((a, b) => b - a).map((p) => { const q = asg.find((z) => Math.abs(z.x - p) < 1e-6); return p.toFixed(/13C/i.test(s.nucleus || '') ? 1 : 2) + (q ? ` (${q.label})` : ''); }).join(', '), '');
    }
    if (r.assign) {
        L.push('## Structure check', '', `${r.assign.quality === 'good' ? '✅ consistent' : r.assign.quality === 'fair' ? '⚠️ partly consistent' : '❌ check structure'} — ${r.assign.assigned}/${r.assign.total} signals assigned${!Number.isNaN(r.assign.mad) ? `, mean |Δδ| ${r.assign.mad.toFixed(/13C/i.test(s.nucleus || '') ? 1 : 2)} ppm` : ''} (increment prediction).`, '');
        L.push('| Atoms | δ pred | δ exp | Δ |', '|---|---|---|---|');
        for (const row of r.assign.rows) L.push(`| ${row.label} | ${row.pred.toFixed(2)} | ${row.exp !== null ? row.exp.toFixed(2) : '–'} | ${row.dev !== null ? (row.dev >= 0 ? '+' : '') + row.dev.toFixed(2) : '–'} |`);
        L.push('');
    }
    if (r.warnings.length) L.push('> [!warning] ChemSpec', ...r.warnings.map((w) => `> ${w}`), '');
    L.push('## Interactive spectrum', '```nmr', r.nmrPath, '```', '');
    const keep = ['Pulse program', 'Number of scans', 'Spectrometer frequency', 'Spectral width', 'Acquisition time', 'Relaxation delay (D1)', 'Temperature', 'Instrument', 'Probe', 'Acquisition date', 'Referenced'];
    const acq = s.meta.filter(([k]) => keep.includes(k));
    if (acq.length) { L.push('## Acquisition', '', '| Parameter | Value |', '|---|---|', ...acq.map(([k, v]) => `| ${k} | ${String(v).replace(/\|/g, '/')} |`), ''); }
    L.push(`<small>Processed automatically by ChemSpec on ${today}: ${doc.useFid ? `FT of the FID (LB ${doc.proc.lb} Hz), auto phase ${doc.proc.ph0.toFixed(1)}°/${doc.proc.ph1.toFixed(1)}°` : 'spectrometer-processed data (1r)'}${doc.proc.baseline ? ', polynomial baseline' : ''}.</small>`);
    return L.join('\n');
}

async function appendLog(app: App, out: string, doc: SpecDoc, reportPath: string, cls: Classified[], assign: AssignResult | null) {
    const p = normalizePath(`${out}/NMR log.md`);
    const row = `| ${new Date().toISOString().slice(0, 10)} | [[${reportPath.replace(/\.md$/, '')}\\|${baseName(reportPath).replace(/\.md$/, '')}]] | ${doc.spec.nucleus || ''} | ${doc.spec.solvent || ''} | ${cls.filter((c) => c.kind === 'signal').length || doc.ann.peaks.length} | ${assign ? assign.quality : '–'} |`;
    const f = app.vault.getAbstractFileByPath(p);
    if (f instanceof TFile) await app.vault.process(f, (t) => t.includes(`[[${reportPath.replace(/\.md$/, '')}\\|`) ? t : t.replace(/\s*$/, '\n') + row + '\n');
    else await app.vault.adapter.write(p, `# NMR log\n\nSpectra processed automatically by ChemSpec.\n\n| Date | Report | Nucleus | Solvent | Signals | Structure |\n|---|---|---|---|---|---|\n${row}\n`);
}
