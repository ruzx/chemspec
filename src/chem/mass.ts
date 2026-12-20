// ─────────────────────────────────────────────────────────────
//  Exact masses, adducts and isotope patterns (HRMS)
// ─────────────────────────────────────────────────────────────
import { MONO } from './mol';

const ISO: Record<string, [number, number][]> = {
    H: [[1.0078250319, 0.999885], [2.0141017778, 0.000115]], C: [[12, 0.9893], [13.0033548378, 0.0107]],
    N: [[14.0030740048, 0.99636], [15.0001088982, 0.00364]], O: [[15.9949146196, 0.99757], [16.9991317, 0.00038], [17.999161, 0.00205]],
    F: [[18.99840322, 1]], Na: [[22.98976928, 1]], P: [[30.97376163, 1]], I: [[126.904473, 1]],
    Si: [[27.9769265, 0.92223], [28.9764947, 0.04685], [29.9737702, 0.03092]],
    S: [[31.972071, 0.9499], [32.97145876, 0.0075], [33.9678669, 0.0425], [35.96708076, 0.0001]],
    Cl: [[34.96885268, 0.7576], [36.96590259, 0.2424]], Br: [[78.9183371, 0.5069], [80.9162906, 0.4931]],
    K: [[38.96370668, 0.932581], [39.96399848, 0.000117], [40.96182576, 0.067302]], B: [[10.012937, 0.199], [11.0093054, 0.801]],
    Se: [[73.9224764, 0.0089], [75.9192136, 0.0937], [76.919914, 0.0763], [77.9173091, 0.2377], [79.9165213, 0.4961], [81.9166994, 0.0873]],
};
export const ELECTRON = 0.000548579909;

export interface Adduct { name: string; nM: number; add: Record<string, number>; z: number; }
export const ADDUCTS: Adduct[] = [
    { name: '[M+H]+', nM: 1, add: { H: 1 }, z: 1 }, { name: '[M+Na]+', nM: 1, add: { Na: 1 }, z: 1 }, { name: '[M+K]+', nM: 1, add: { K: 1 }, z: 1 },
    { name: '[M+NH4]+', nM: 1, add: { N: 1, H: 4 }, z: 1 }, { name: '[M]+', nM: 1, add: {}, z: 1 }, { name: '[M+2H]2+', nM: 1, add: { H: 2 }, z: 2 },
    { name: '[2M+H]+', nM: 2, add: { H: 1 }, z: 1 }, { name: '[2M+Na]+', nM: 2, add: { Na: 1 }, z: 1 },
    { name: '[M-H]-', nM: 1, add: { H: -1 }, z: -1 }, { name: '[M+Cl]-', nM: 1, add: { Cl: 1 }, z: -1 }, { name: '[M+HCOO]-', nM: 1, add: { H: 1, C: 1, O: 2 }, z: -1 }, { name: '[M]', nM: 1, add: {}, z: 0 },
];
export const adductByName = (n: string) => ADDUCTS.find((a) => a.name.replace(/\s/g, '').toLowerCase() === n.replace(/\s/g, '').toLowerCase()) || ADDUCTS[0];

export function ionComposition(m: Record<string, number>, a: Adduct): Record<string, number> {
    const c: Record<string, number> = {};
    for (const [e, n] of Object.entries(m)) c[e] = n * a.nM;
    for (const [e, n] of Object.entries(a.add)) c[e] = (c[e] || 0) + n;
    for (const e of Object.keys(c)) if (c[e] < 0) throw new Error(`Adduct ${a.name} removes more ${e} than present`); else if (!c[e]) delete c[e];
    return c;
}

export function ionMz(m: Record<string, number>, a: Adduct): number {
    const c = ionComposition(m, a);
    let mass = 0; for (const [e, n] of Object.entries(c)) { const w = MONO[e]; if (w === undefined) throw new Error(`Unknown element ${e}`); mass += w * n; }
    if (!a.z) return mass;
    return (mass - a.z * ELECTRON) / Math.abs(a.z);
}

/** Isotope pattern as centroid sticks, most abundant = 100. */
export function isotopePattern(comp: Record<string, number>, z = 1, resolution = 0.005): { mz: number; rel: number }[] {
    let pat: [number, number][] = [[0, 1]];
    const conv = (a: [number, number][], b: [number, number][]) => {
        const out: [number, number][] = [];
        for (const [m1, p1] of a) for (const [m2, p2] of b) { const p = p1 * p2; if (p > 1e-9) out.push([m1 + m2, p]); }
        out.sort((x, y) => x[0] - y[0]);
        const merged: [number, number][] = [];
        for (const [m, p] of out) { const l = merged[merged.length - 1]; if (l && m - l[0] < resolution) { l[0] = (l[0] * l[1] + m * p) / (l[1] + p); l[1] += p; } else merged.push([m, p]); }
        const mx = Math.max(...merged.map((q) => q[1]));
        return merged.filter((q) => q[1] > mx * 1e-5);
    };
    for (const [el, n] of Object.entries(comp)) {
        const iso = ISO[el]; if (!iso) throw new Error(`No isotope data for ${el}`);
        let base: [number, number][] = iso.map(([m, p]) => [m, p]); let k = n;
        while (k > 0) { if (k & 1) pat = conv(pat, base); k >>= 1; if (k) base = conv(base, base); }
    }
    const za = Math.abs(z) || 1;
    const mx = Math.max(...pat.map((q) => q[1]));
    return pat.filter((q) => q[1] / mx > 0.001).map(([m, p]) => ({ mz: (m - z * ELECTRON) / za, rel: (100 * p) / mx }));
}

export const ppmError = (obs: number, th: number) => ((obs - th) / th) * 1e6;
