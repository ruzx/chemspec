// ─────────────────────────────────────────────────────────────
//  IR band correlation: functional groups from a structure, and
//  assignment of picked IR peaks.
// ─────────────────────────────────────────────────────────────
import { Mol } from './mol';

export interface Band { lo: number; hi: number; label: string; group: string; strong?: boolean; }

const B = (group: string, lo: number, hi: number, label: string, strong = false): Band => ({ group, lo, hi, label, strong });

export const IR_TABLE: Record<string, Band[]> = {
    alcohol: [B('alcohol', 3200, 3550, 'O–H', true), B('alcohol', 1000, 1260, 'C–O')],
    phenol: [B('phenol', 3200, 3600, 'O–H', true), B('phenol', 1180, 1260, 'C–O')],
    acid: [B('acid', 2500, 3300, 'O–H (acid)'), B('acid', 1680, 1725, 'C=O acid', true), B('acid', 1210, 1320, 'C–O')],
    ester: [B('ester', 1715, 1755, 'C=O ester', true), B('ester', 1000, 1300, 'C–O ester', true)],
    lactone: [B('lactone', 1735, 1790, 'C=O lactone', true)],
    ketone: [B('ketone', 1675, 1725, 'C=O ketone', true)],
    aldehyde: [B('aldehyde', 1680, 1740, 'C=O aldehyde', true), B('aldehyde', 2690, 2850, 'C–H ald.')],
    amide: [B('amide', 1630, 1695, 'C=O amide I', true), B('amide', 1510, 1570, 'amide II'), B('amide', 3150, 3500, 'N–H')],
    acylCl: [B('acylCl', 1770, 1815, 'C=O acyl Cl', true)],
    carbamate: [B('carbamate', 1680, 1740, 'C=O carbamate', true)],
    amine: [B('amine', 3300, 3500, 'N–H'), B('amine', 1580, 1650, 'N–H bend')],
    nitrile: [B('nitrile', 2210, 2260, 'C≡N', true)],
    alkyne: [B('alkyne', 2100, 2260, 'C≡C'), B('alkyne', 3260, 3330, '≡C–H')],
    alkene: [B('alkene', 1620, 1680, 'C=C'), B('alkene', 3010, 3095, '=C–H'), B('alkene', 890, 995, '=C–H oop')],
    aromatic: [B('aromatic', 3000, 3100, 'Ar C–H'), B('aromatic', 1580, 1615, 'Ar C=C'), B('aromatic', 1450, 1510, 'Ar C=C'), B('aromatic', 690, 900, 'Ar C–H oop')],
    nitro: [B('nitro', 1500, 1560, 'NO₂ asym', true), B('nitro', 1330, 1370, 'NO₂ sym', true)],
    ether: [B('ether', 1050, 1150, 'C–O–C', true)],
    arylEther: [B('arylEther', 1200, 1275, 'Ar–O–C', true), B('arylEther', 1010, 1075, 'C–O–C')],
    alkyl: [B('alkyl', 2850, 2970, 'C–H sp³'), B('alkyl', 1350, 1470, 'C–H bend')],
    sulfonyl: [B('sulfonyl', 1300, 1370, 'SO₂ asym', true), B('sulfonyl', 1120, 1180, 'SO₂ sym', true)],
    CF: [B('CF', 1000, 1400, 'C–F', true)], CCl: [B('CCl', 550, 850, 'C–Cl')],
};

const hasDbl = (m: Mol, a: number, el: string) => m.adj[a].some((e) => m.atoms[e.n].el === el && m.bonds[e.b].order === 2 && !m.bonds[e.b].arom);

export function functionalGroups(m: Mol): string[] {
    const g = new Set<string>();
    m.atoms.forEach((a, k) => {
        const nb = m.adj[k];
        if (a.el === 'C') {
            if (hasDbl(m, k, 'O')) {
                const o = nb.filter((e) => m.atoms[e.n].el === 'O' && m.bonds[e.b].order === 1);
                const n = nb.filter((e) => m.atoms[e.n].el === 'N');
                if (nb.some((e) => m.atoms[e.n].el === 'Cl')) g.add('acylCl');
                else if (o.length && n.length) g.add('carbamate');
                else if (o.length) { if (m.atoms[o[0].n].h) g.add('acid'); else g.add(m.bonds[o[0].b].ring ? 'lactone' : 'ester'); }
                else if (n.length) g.add('amide');
                else if (a.h || nb.length < 3) g.add('aldehyde'); else g.add('ketone');
            }
            if (nb.some((e) => m.bonds[e.b].order === 3 && m.atoms[e.n].el === 'N')) g.add('nitrile');
            else if (nb.some((e) => m.bonds[e.b].order === 3)) g.add('alkyne');
            if (!a.arom && hasDbl(m, k, 'C')) g.add('alkene');
            if (a.arom) g.add('aromatic');
            if (!a.arom && a.h && nb.every((e) => m.bonds[e.b].order === 1)) g.add('alkyl');
            if (nb.some((e) => m.atoms[e.n].el === 'F')) g.add('CF');
            if (nb.some((e) => m.atoms[e.n].el === 'Cl') && !hasDbl(m, k, 'O')) g.add('CCl');
        }
        if (a.el === 'O' && a.h) { const c = nb[0]; if (c && hasDbl(m, c.n, 'O')) { /* acid */ } else if (c && m.atoms[c.n].arom) g.add('phenol'); else g.add('alcohol'); }
        if (a.el === 'O' && !a.h && nb.length === 2 && nb.every((e) => m.atoms[e.n].el === 'C' && !hasDbl(m, e.n, 'O'))) g.add(nb.some((e) => m.atoms[e.n].arom) ? 'arylEther' : 'ether');
        if (a.el === 'N' && a.h && !nb.some((e) => hasDbl(m, e.n, 'O')) && !a.arom) g.add('amine');
        if (a.el === 'N' && nb.filter((e) => m.atoms[e.n].el === 'O').length >= 2) g.add('nitro');
        if (a.el === 'S' && nb.filter((e) => m.atoms[e.n].el === 'O' && m.bonds[e.b].order === 2).length >= 2) g.add('sulfonyl');
    });
    return [...g];
}

/** Label each picked peak with the most plausible band. */
export function assignIR(peaks: number[], groups: string[] | null): (Band | null)[] {
    const pool: Band[] = ([] as Band[]).concat(...(groups && groups.length ? groups : Object.keys(IR_TABLE)).map((k) => IR_TABLE[k] || []));
    return peaks.map((x) => {
        const c = pool.filter((b) => x >= b.lo - 5 && x <= b.hi + 5);
        if (!c.length) return null;
        // prefer strong, then narrow bands
        c.sort((a, b) => (Number(!!b.strong) - Number(!!a.strong)) || ((a.hi - a.lo) - (b.hi - b.lo)));
        return c[0];
    });
}

/** Expected diagnostic bands for a structure, and whether a picked peak supports each. */
export function expectedBands(groups: string[], peaks: number[]) {
    const bands: Band[] = ([] as Band[]).concat(...groups.map((g) => (IR_TABLE[g] || []).filter((b) => b.lo >= 1300 || b.strong)));
    return bands.map((b) => ({ band: b, found: peaks.filter((p) => p >= b.lo - 5 && p <= b.hi + 5) }));
}

/** Simulated IR transmittance spectrum from functional groups (for teaching / comparison). */
export function simulateIR(m: Mol): { x: Float64Array; y: Float64Array } {
    const groups = functionalGroups(m);
    const n = 3601; const x = new Float64Array(n), y = new Float64Array(n);
    for (let i = 0; i < n; i++) { x[i] = 4000 - i; y[i] = 0; }
    for (const g of groups) for (const b of IR_TABLE[g] || []) {
        const c = (b.lo + b.hi) / 2; const w = Math.max(8, (b.hi - b.lo) / (b.label.includes('O–H') ? 2.2 : 5)); const h = b.strong ? 0.75 : 0.35;
        for (let i = 0; i < n; i++) { const d = x[i] - c; y[i] += h * w * w / (d * d + w * w); }
    }
    for (let i = 0; i < n; i++) y[i] = 100 * Math.exp(-y[i]);
    return { x, y };
}
