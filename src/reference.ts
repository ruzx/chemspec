// ─────────────────────────────────────────────────────────────
//  Chemical-shift referencing and common impurity signals
//  Shifts: Fulmer et al., Organometallics 2010, 29, 2176
// ─────────────────────────────────────────────────────────────
import { SOLVENTS, SolventRef, SpecDoc, WATER, solventByName } from './types';
import { estimateNoise, indexOf, pickPeaks, prominentPeaks, valueAt } from './processing';

export interface RefHit {
    solvent: string; label: string;
    target: number; pos: number; score: number;
    warning?: string;
}

/** Tallest line in the window that is narrow enough to be a residual solvent signal. */
function sharpLine(doc: SpecDoc, c: number, w: number, noise: number, maxHz: number): number | null {
    const x = doc.px, y = doc.py, sf = doc.spec.sf || 400;
    let best: number | null = null, bh = 6 * noise;
    for (const p of prominentPeaks(x, y, c + w, c - w, 5 * noise, 6 * noise)) {
        const k = indexOf(x, p), h = y[k]; if (h <= bh) continue;
        let a = k, b = k; while (a > 0 && y[a] > h / 2) a--; while (b < y.length - 1 && y[b] > h / 2) b++;
        if (Math.abs(x[a] - x[b]) * sf <= maxHz) { best = p; bh = h; }
    }
    return best;
}

/** Nothing of comparable height beside the line: a solvent singlet, not one line of an aryl multiplet. */
function isolated(doc: SpecDoc, pos: number, ownHz = 5.5): boolean {
    const x = doc.px, y = doc.py; const h = valueAt(x, y, pos);
    let i0 = indexOf(x, pos + 0.07), i1 = indexOf(x, pos - 0.07); if (i0 > i1) [i0, i1] = [i1, i0];
    for (let i = i0; i <= i1; i++) if (Math.abs(x[i] - pos) * (doc.spec.sf || 400) > ownHz && y[i] > 0.35 * h) return false;
    return true;
}

/** Centre of the 1:2:3:2:1 quintet of a CHD₂ group (CD₃CN, DMSO-d₆, CD₃OD, acetone-d₆): five lines about 2 Hz apart. */
function quintet(doc: SpecDoc, c: number, w: number, noise: number): number | null {
    const sf = doc.spec.sf || 400;
    const pk = prominentPeaks(doc.px, doc.py, c + w, c - w, 2 * noise, 5 * noise).sort((a, b) => a - b);
    let best: number[] = [];
    for (let i = 0; i < pk.length; i++) {
        const run = [pk[i]];
        for (let j = i + 1; j < pk.length; j++) { const d = (pk[j] - run[run.length - 1]) * sf; if (d >= 1.3 && d <= 3.2) run.push(pk[j]); else break; }
        if (run.length > best.length) best = run;
    }
    if (best.length !== 5) return null;
    const h = best.map((p) => valueAt(doc.px, doc.py, p)); const gap = best.slice(1).map((p, i) => (p - best[i]) * sf);
    if (Math.max(...gap) - Math.min(...gap) > 0.6) return null;
    // 1:2:3:2:1, generously: overlap raises the outer lines
    const r = h.map((v) => v / h[2]);
    const shape = r[1] > 0.45 && r[1] < 0.95 && r[3] > 0.45 && r[3] < 0.95 && r[0] < 0.7 && r[4] < 0.7 && r[0] < r[1] && r[4] < r[3] && r[0] > 0.12 && r[4] > 0.12;
    return shape ? best[2] : null;
}

const CHD2: Record<string, string> = { 'CD₃CN': 'CHD₂CN', 'DMSO-d₆': 'DMSO-d₅', 'CD₃OD': 'CHD₂OD', 'Acetone-d₆': 'acetone-d₅' };
const DISPLAY: Record<string, string> = { 'CDCl₃': 'CHCl₃', 'D₂O': 'HDO', 'C₆D₆': 'C₆HD₅', 'CD₂Cl₂': 'CHDCl₂', 'THF-d₈': 'THF-d₇', 'Toluene-d₈': 'toluene-d₇', 'Pyridine-d₅': 'pyridine-d₄', 'DMF-d₇': 'DMF-d₆' };

/** Every reference signal the ¹H spectrum offers, best first. The solvent named in the file is preferred, but a clearly better match wins. */
export function surveyReferences(doc: SpecDoc): RefHit[] {
    const claimed = solventByName(doc.spec.solvent); const noise = estimateNoise(doc.py);
    const out: RefHit[] = [];
    const tms = sharpLine(doc, 0, 0.05, noise, 3);
    if (tms !== null && valueAt(doc.px, doc.py, tms) > 15 * noise && isolated(doc, tms)) out.push({ solvent: 'TMS', label: 'TMS', target: 0, pos: tms, score: 120 });
    for (const s of SOLVENTS) {
        if (s.name === 'TMS' || !s.h.length) continue;
        const own = s === claimed; const t = s.h[0];
        if (CHD2[s.name]) {
            const q = quintet(doc, t, own ? 0.12 : 0.06, noise);
            if (q !== null) { out.push({ solvent: s.name, label: CHD2[s.name], target: t, pos: q, score: 95 + (own ? 45 : 0) }); continue; }
        }
        const p = sharpLine(doc, t, own ? 0.1 : 0.06, noise, s.name === 'D₂O' || (own && CHD2[s.name]) ? 9 : 4);
        if (p === null) continue;
        // without its fine structure a CHD₂ signal is only a guess, unless the file names the solvent
        out.push({ solvent: s.name, label: CHD2[s.name] || DISPLAY[s.name] || s.name, target: t, pos: p, score: (isolated(doc, p, s.name === 'D₂O' ? 15 : 5.5) ? (CHD2[s.name] ? 45 : 70) : 0) + (own ? 45 : 0) - Math.abs(t - p) * 400 });
    }
    return out.sort((a, b) => b.score - a.score);
}

function reference13C(doc: SpecDoc, s: SolventRef): RefHit | null {
    const t = s.c[0]; if (t === undefined) return null;
    const c = pickPeaks(doc.px, doc.py, t + 1.5, t - 1.5, 5 * estimateNoise(doc.py)); if (!c.length) return null;
    const h = (p: number) => valueAt(doc.px, doc.py, p);
    const top = Math.max(...c.map(h)); let best = c.reduce((b, p) => (h(p) > h(b) ? p : b), c[0]);
    // C–D multiplets are symmetric: the centre is the middle of the strong lines, snapped to a line
    const strong = c.filter((p) => h(p) >= 0.3 * top).sort((a, b) => a - b);
    if (strong.length >= 3) { const mid = (strong[0] + strong[strong.length - 1]) / 2; best = strong.reduce((b, p) => (Math.abs(p - mid) < Math.abs(b - mid) ? p : b), strong[0]); }
    return { solvent: s.name, label: s.name, target: t, pos: best, score: 100 };
}

/** The signal to reference to. With `name` only that solvent is considered. */
export function findReference(doc: SpecDoc, name?: string): RefHit | null {
    const is13 = /13C/i.test(doc.spec.nucleus || '');
    if (!is13 && !/1H/i.test(doc.spec.nucleus || '1H')) return null;
    const claimed = solventByName(doc.spec.solvent);
    if (is13) {
        const s = name ? SOLVENTS.find((q) => q.name === name) : claimed;
        return s ? reference13C(doc, s) : null;
    }
    const all = surveyReferences(doc);
    if (name) {
        const own = all.find((h) => h.solvent === name); if (own) return own;
        const s = SOLVENTS.find((q) => q.name === name); if (!s || !s.h.length) return null;
        const c = pickPeaks(doc.px, doc.py, s.h[0] + 0.25, s.h[0] - 0.25, 5 * estimateNoise(doc.py)); if (!c.length) return null;
        const p = c.reduce((b, q) => (valueAt(doc.px, doc.py, q) > valueAt(doc.px, doc.py, b) ? q : b), c[0]);
        return { solvent: s.name, label: s.name, target: s.h[0], pos: p, score: 25, warning: 'Tallest line near the expected position, please check.' };
    }
    // a wrong reference is worse than none: the spectrometer's lock is usually good to a few hundredths of a ppm.
    // Another solvent than the one in the file needs its characteristic quintet (or TMS), not just a sharp line nearby.
    const hit = all.find((h) => h.score >= 50 && (!claimed || h.solvent === claimed.name || h.solvent === 'TMS' || h.score >= 95));
    if (!hit) return null;
    const d = hit.target - hit.pos;
    if (claimed && hit.solvent !== 'TMS' && hit.solvent !== claimed.name) hit.warning = `The file says ${claimed.name}, but the spectrum looks like ${hit.solvent}.`;
    else if (Math.abs(d) > 0.03 && hit.solvent !== 'TMS') hit.warning = `Large correction (${d > 0 ? '+' : ''}${d.toFixed(3)} ppm), please check.`;
    return hit;
}

// ── common impurities ────────────────────────────────────────
type Imp = Record<string, number[]>;
const IMPURITY: Record<string, Imp> = {
    'CDCl₃': { 'CH₂Cl₂': [5.30], 'Et₂O': [3.48, 1.21], EtOAc: [4.12, 2.05, 1.26], MeCN: [2.10], acetone: [2.17], DMSO: [2.62], DMF: [8.02, 2.96, 2.88], THF: [3.76, 1.85], toluene: [2.36], hexane: [1.26, 0.88] },
    'CD₃CN': { 'CH₂Cl₂': [5.44], 'Et₂O': [3.42, 1.12], EtOAc: [4.06, 1.97, 1.20], acetone: [2.08], DMSO: [2.50], DMF: [7.92, 2.89, 2.77], THF: [3.64, 1.80], toluene: [2.33], hexane: [1.28, 0.89] },
    'DMSO-d₆': { 'CH₂Cl₂': [5.76], 'Et₂O': [3.38, 1.09], EtOAc: [4.03, 1.99, 1.17], MeCN: [2.07], acetone: [2.09], DMF: [7.95, 2.89, 2.73], THF: [3.60, 1.76], toluene: [2.30], hexane: [1.25, 0.86] },
    'CD₃OD': { 'CH₂Cl₂': [5.49], 'Et₂O': [3.49, 1.18], EtOAc: [4.09, 2.01, 1.24], MeCN: [2.03], acetone: [2.15], DMF: [7.97, 2.99, 2.86] },
    'Acetone-d₆': { 'CH₂Cl₂': [5.63], 'Et₂O': [3.41, 1.11], EtOAc: [4.05, 1.97, 1.20], MeCN: [2.05], DMF: [7.96, 2.94, 2.78] },
};

/**
 * What a ¹H signal could be besides the compound: residual solvent, water, or a common laboratory solvent.
 * A solvent with several signals is only suggested when all of them are present. It is a hint, never an assignment.
 */
export function signalHint(doc: SpecDoc, center: number): string | null {
    if (!/1H/i.test(doc.spec.nucleus || '1H')) return null;
    const s = solventByName(doc.spec.solvent); if (!s) return null;
    if (Math.abs(center) < 0.03) return 'TMS';
    if (s.h.some((v) => Math.abs(v - center) < 0.02)) return 'solvent';
    if (Math.abs((WATER[s.name] ?? -99) - center) < 0.06) return 'water?';
    const at = (v: number) => doc.ann.multiplets.some((m) => Math.abs(m.center - v) < 0.02);
    for (const [n, v] of Object.entries(IMPURITY[s.name] || {})) if (v.some((q) => Math.abs(q - center) < 0.02) && v.every(at)) return `${n}?`;
    return null;
}
