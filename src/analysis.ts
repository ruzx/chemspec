// ─────────────────────────────────────────────────────────────
//  Structure-aware analysis: prediction overlays, automatic
//  assignment (¹H / ¹³C / IR), HRMS checks.
// ─────────────────────────────────────────────────────────────
import { AssignLabel, ChemSpecSettings, SOLVENTS, SpecDoc, StructureInfo } from './types';
import { Mol, parseAnyStructure, parseMolfile } from './chem/mol';
import { PredSignal, predict } from './chem/predict';
import { hoseTable } from './chem/hose';

const predictionMethod = (nucleus: string) => /13C/i.test(nucleus) && hoseTable() ? 'Environment table (nmrshiftdb2), increment rules where no match' : 'Increment prediction';
import { assign13C, assign1H, assignmentScore } from './chem/assign';
import { Band, assignIR, expectedBands, functionalGroups, simulateIR } from './chem/ir';
import { Adduct, ionComposition, ionMz, isotopePattern, ppmError } from './chem/mass';
import { toMolfile } from './chem/chemedit';
import { integralValues, newDoc, simulateSignals } from './docio';
import { makeSpectrum } from './parsers';
import { estimateNoise, pickPeaks, valueAt } from './processing';

export async function makeStructure(data: string, name?: string): Promise<{ info: StructureInfo; mol: Mol }> {
    const t = data.trim();
    let molfile: string | null = /V2000|V3000/.test(t) ? t : null;
    if (!molfile) molfile = await toMolfile(t);
    let mol: Mol;
    if (molfile) mol = parseMolfile(molfile);
    else if (/^\s*[{<]/.test(t)) throw new Error('This structure format needs the ChemEdit plugin to be converted.');
    else mol = parseAnyStructure(t);
    if (!mol.atoms.length) throw new Error('Empty structure');
    return { info: { data: t, molfile, name, pos: { fx: 0.015, fy: 0.03, fw: 0.26 }, numbers: true }, mol };
}

export function ensureMol(doc: SpecDoc): Mol | null {
    if (!doc.structure) return null;
    if (doc.mol === undefined) {
        try { doc.mol = doc.structure.molfile ? parseMolfile(doc.structure.molfile) : parseAnyStructure(doc.structure.data); }
        catch { doc.mol = null; }
    }
    return doc.mol ?? null;
}

export function predictionFor(doc: SpecDoc): PredSignal[] {
    const m = ensureMol(doc); if (!m) return [];
    return predict(m, doc.spec.nucleus || '1H');
}

/** Simulated spectrum of the attached structure, matching the experiment's nucleus / field. */
export function predictedDoc(doc: SpecDoc, st: ChemSpecSettings): SpecDoc | null {
    const m = ensureMol(doc); if (!m) return null;
    const s = doc.spec;
    if (s.kind === 'NMR') {
        const nuc = s.nucleus || '1H';
        const sig = predict(m, nuc).map((p) => ({ shift: p.shift, n: p.n, mult: p.mult, J: p.J }));
        const d = simulateSignals(sig, { nucleus: nuc, sf: s.sf || 400, solvent: s.solvent || '', title: `Predicted ${nuc}`, format: predictionMethod(nuc) }, st, false);
        d.predicted = true; d.color = '#9333ea';
        return d;
    }
    if (s.kind === 'IR') {
        const r = simulateIR(m);
        const sp = makeSpectrum('IR', r.x, r.y, { title: 'Predicted IR (group frequencies)', format: 'Correlation table', peaksDown: true, yLabel: 'Transmittance (%)' });
        const d = newDoc(sp, st); d.predicted = true; d.color = '#9333ea'; return d;
    }
    return null;
}

export interface AssignResult { assigned: number; total: number; mad: number; quality: string; rows: AssignRow[]; }
export interface AssignRow { label: string; atoms: number[]; pred: number; exp: number | null; dev: number | null; predMult?: string; expMult?: string; n: number; exch: boolean; }

/** Run automatic assignment and store labels on the document. */
export function autoAssign(doc: SpecDoc, st: ChemSpecSettings): AssignResult | null {
    const m = ensureMol(doc); if (!m) return null;
    const s = doc.spec;
    if (s.kind === 'NMR' && !/13C/i.test(s.nucleus || '')) {
        const pred = predict(m, s.nucleus || '1H');
        const vals = integralValues(doc).mults;
        const predTot = pred.filter((p) => !p.exch).reduce((t, p) => t + p.n, 0);
        const expTot = vals.reduce((t, v) => t + v, 0);
        const f = expTot > 0 && Math.abs(expTot - predTot) / Math.max(1, predTot) > 0.15 ? predTot / expTot : 1;
        const exp = doc.ann.multiplets.map((mu, i) => ({ x: mu.center, from: mu.from, to: mu.to, n: Math.max(1, Math.round(vals[i] * f)), mult: mu.mult }));
        const a = assign1H(pred, exp);
        const byExp = new Map<number, AssignLabel>();
        for (const x of a) {
            const mu = doc.ann.multiplets[x.exp]; const p = pred[x.pred];
            const e = byExp.get(x.exp);
            if (e) { e.atoms.push(...p.atoms); e.label += `, ${p.label.replace(/^H-/, '')}`; }
            else byExp.set(x.exp, { x: mu.center, atoms: [...p.atoms], label: p.label, pred: p.shift, kind: 'mult' });
        }
        doc.ann.assign = [...byExp.values()];
        const sc = assignmentScore(pred, a, '1H');
        const rows: AssignRow[] = pred.map((p, i) => { const x = a.find((q) => q.pred === i); const mu = x ? doc.ann.multiplets[x.exp] : null; return { label: p.label, atoms: p.atoms, pred: p.shift, exp: mu ? mu.center : null, dev: x ? x.dev : null, predMult: p.mult + (p.J.length ? ` ${p.J.join(', ')}` : ''), expMult: mu ? mu.mult + (mu.J.length ? ` ${mu.J.join(', ')}` : '') : undefined, n: p.n, exch: p.exch }; });
        return { ...sc, rows };
    }
    if (s.kind === 'NMR') {
        const pred = predict(m, '13C');
        const solv = SOLVENTS.find((q) => q.aliases.some((al) => (s.solvent || '').toLowerCase().includes(al)));
        const sv = solv ? solv.c : [];
        if (!doc.ann.peaks.length) {
            const noise = estimateNoise(doc.py);
            doc.ann.peaks = pickPeaks(doc.px, doc.py, Math.max(...doc.px), Math.min(...doc.px), noise * st.peakSensitivity);
        }
        const peaks = doc.ann.peaks.filter((p) => !sv.some((v) => Math.abs(p - v) < 1.2));
        const a = assign13C(pred, peaks);
        doc.ann.assign = a.map((x) => ({ x: peaks[x.exp], atoms: [...pred[x.pred].atoms], label: pred[x.pred].label, pred: pred[x.pred].shift, kind: 'peak' as const }));
        const sc = assignmentScore(pred, a, '13C');
        return { ...sc, rows: pred.map((p, i) => { const x = a.find((q) => q.pred === i); return { label: p.label, atoms: p.atoms, pred: p.shift, exp: x ? peaks[x.exp] : null, dev: x ? x.dev : null, n: p.n, exch: false }; }) };
    }
    if (s.kind === 'IR' || s.kind === 'RAMAN') {
        const groups = functionalGroups(m);
        const bands = assignIR(doc.ann.peaks, groups);
        doc.ann.assign = irLabels(doc.ann.peaks, bands);
        const exp = expectedBands(groups, doc.ann.peaks);
        const found = exp.filter((e) => e.found.length).length;
        return { assigned: found, total: exp.length, mad: NaN, quality: !exp.length ? 'none' : found / exp.length > 0.8 ? 'good' : found / exp.length > 0.5 ? 'fair' : 'poor',
            rows: exp.map((e) => ({ label: `${e.band.label} (${e.band.group})`, atoms: [], pred: (e.band.lo + e.band.hi) / 2, exp: e.found.length ? e.found[0] : null, dev: null, predMult: `${e.band.lo}–${e.band.hi}`, n: 0, exch: false })) };
    }
    return null;
}

function irLabels(peaks: number[], bands: (Band | null)[]): AssignLabel[] {
    const out: AssignLabel[] = [];
    peaks.forEach((x, i) => { const b = bands[i]; if (b) out.push({ x, atoms: [], label: b.label, kind: 'peak' }); });
    return out;
}

/** IR peak labelling from the generic correlation table (no structure needed). */
export function labelIRGeneric(doc: SpecDoc) {
    const bands = assignIR(doc.ann.peaks, null);
    doc.ann.assign = irLabels(doc.ann.peaks, bands);
}

export interface HrmsResult { formula: string; ion: string; adduct: string; mz: number; observed: number | null; ppm: number | null; pattern: { mz: number; rel: number; obs?: number }[]; }

export function hrmsCheck(comp: Record<string, number>, ad: Adduct, doc?: SpecDoc, observed?: number): HrmsResult {
    const mz = ionMz(comp, ad);
    const ion = ionComposition(comp, ad);
    const pat: { mz: number; rel: number; obs?: number }[] = isotopePattern(ion, ad.z || 1).filter((p) => p.rel >= 0.5).slice(0, 8);
    let obs: number | null = observed ?? null;
    if (doc && obs === null) {
        // nearest picked peak (or data maximum) within 20 ppm / 0.02 Da
        const cand = doc.ann.peaks.length ? doc.ann.peaks : Array.from(doc.px);
        let best: number | null = null, bd = Infinity;
        for (const x of cand) { const d = Math.abs(x - mz); if (d < bd) { bd = d; best = x; } }
        if (best !== null && bd < Math.max(0.02, mz * 20e-6)) obs = best;
    }
    if (doc) {
        const base = obs !== null ? valueAt(doc.px, doc.py, obs) : 0;
        for (const p of pat) { const sh = p.mz - mz + (obs ?? mz); const v = valueAt(doc.px, doc.py, sh); if (base > 0) p.obs = (100 * v) / base; }
    }
    return { formula: hill(comp), ion: hill(ion), adduct: ad.name, mz, observed: obs, ppm: obs !== null ? ppmError(obs, mz) : null, pattern: pat };
}

const hill = (c: Record<string, number>) => { const k = Object.keys(c).filter((e) => c[e] > 0); const o = c.C ? ['C', 'H', ...k.filter((e) => e !== 'C' && e !== 'H').sort()] : k.sort(); return o.filter((e) => c[e]).map((e) => e + (c[e] > 1 ? c[e] : '')).join(''); };

/** Predicted isotope pattern as a stick MS overlay. */
export function patternDoc(res: HrmsResult, st: ChemSpecSettings): SpecDoc {
    const x = new Float64Array(res.pattern.map((p) => p.mz)), y = new Float64Array(res.pattern.map((p) => p.rel));
    const sp = makeSpectrum('MS', x, y, { title: `Calc. ${res.formula} ${res.adduct}`, format: 'Isotope pattern', stick: true });
    const d = newDoc(sp, st); d.predicted = true; d.color = '#9333ea'; return d;
}

/** Predicted spectrum as its own document (teaching / planning), fully labelled. */
export function standalonePrediction(mol: Mol, info: StructureInfo, nucleus: string, sf: number, st: ChemSpecSettings): SpecDoc {
    const pred = predict(mol, nucleus);
    const sig = pred.map((p) => ({ shift: p.shift, n: p.n, mult: p.mult, J: p.J }));
    const name = info.name || 'structure';
    const d = simulateSignals(sig, { nucleus, sf, solvent: 'CDCl3', title: `Predicted ${nucleus} – ${name}`, format: predictionMethod(nucleus) }, st, true);
    d.structure = info; d.mol = mol;
    if (/13C/i.test(nucleus)) d.ann.assign = pred.map((p) => ({ x: p.shift, atoms: [...p.atoms], label: p.label, pred: p.shift, kind: 'peak' as const }));
    else {
        d.ann.assign = d.ann.multiplets.map((m, i) => ({ x: m.center, atoms: [...pred[i].atoms], label: pred[i].label, pred: pred[i].shift, kind: 'mult' as const }));
        d.ann.intRef = { kind: 'mult', index: 0, value: pred[0]?.n || 1 };
    }
    return d;
}

export function chromAutoIntegrate(doc: SpecDoc, a: number, b: number) {
    const x = doc.px, y = doc.py;
    let i0 = 0, i1 = x.length - 1;
    const lo = Math.min(a, b), hi = Math.max(a, b);
    while (i0 < i1 && x[i0] < lo) i0++; while (i1 > i0 && x[i1] > hi) i1--;
    let mn = Infinity, mx = -Infinity; for (let i = i0; i <= i1; i++) { mn = Math.min(mn, y[i]); mx = Math.max(mx, y[i]); }
    const noise = estimateNoise(y, i0, i1);
    const thr = mn + Math.max(noise * 10, (mx - mn) * 0.01);
    const out: { from: number; to: number }[] = [];
    let i = i0;
    while (i <= i1) {
        if (y[i] > thr) {
            let s = i; while (s > i0 && y[s - 1] < y[s]) s--;
            let e = i; let top = i;
            while (e < i1 && (y[e] > thr || y[e + 1] < y[e])) { if (y[e] > y[top]) top = e; if (y[e] <= thr && y[e + 1] >= y[e]) break; e++; }
            if (y[top] - Math.min(y[s], y[e]) > (mx - mn) * 0.01) out.push({ from: x[s], to: x[e] });
            i = e + 1;
        } else i++;
    }
    doc.ann.integrals = out;
    doc.ann.peaks = out.map((r) => { let k = indexOfRange(x, r.from, r.to, y); return x[k]; });
}
function indexOfRange(x: Float64Array, a: number, b: number, y: Float64Array) {
    let best = -1; for (let i = 0; i < x.length; i++) if (x[i] >= Math.min(a, b) && x[i] <= Math.max(a, b) && (best < 0 || y[i] > y[best])) best = i; return Math.max(0, best);
}
