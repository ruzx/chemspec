// ─────────────────────────────────────────────────────────────
//  13C shift prediction from atom environments (HOSE-style codes).
//
//  Method: W. Bremser, "HOSE – a novel substructure code",
//  Anal. Chim. Acta 1978, 103, 355–365. Each carbon is described by
//  its neighbours sphere by sphere; a carbon with an unknown shift is
//  given the mean shift of carbons with the same description in a
//  reference table, using the largest sphere that is found.
//
//  The code written here is ChemSpec's own variant of the idea
//  (bond type, element, aromaticity, H count, charge per neighbour).
//  The reference table is NOT part of the plugin: it is built from
//  nmrshiftdb2 data by tools/build-hose-table.ts and loaded from the
//  vault when the user has downloaded it. Without it, ChemSpec uses
//  the increment rules in predict.ts.
// ─────────────────────────────────────────────────────────────
import { Mol } from './mol';

export const HOSE_MAX_SPHERE = 4;

/** Table format: code → [mean shift, count, standard deviation]. One map per sphere count (1..HOSE_MAX_SPHERE). */
export interface HoseTable {
    format: 'chemspec-hose-13c';
    version: number;
    source: string;
    license: string;
    spheres: Record<string, Record<string, [number, number, number]>>;
}

const bondSym = (m: Mol, b: number) => { const B = m.bonds[b]; return B.arom ? '*' : B.order === 2 ? '=' : B.order === 3 ? '%' : ''; };
const atomSym = (m: Mol, a: number) => {
    const A = m.atoms[a];
    const el = A.arom ? A.el.toLowerCase() : A.el;
    return `${el}${A.h ? 'H' + A.h : ''}${A.charge ? (A.charge > 0 ? '+' : '-') + Math.abs(A.charge) : ''}${A.ring ? '@' : ''}`;
};

/**
 * Environment codes for one atom, from 1 up to `max` spheres.
 * codes[k-1] describes spheres 1..k.
 */
export function hoseCodes(m: Mol, center: number, max = HOSE_MAX_SPHERE): string[] {
    const seen = new Set<number>([center]);
    // a frontier node: atom, its parent, and the sort key of its path
    type Node = { a: number; from: number; key: string };
    let frontier: Node[] = [{ a: center, from: -1, key: '' }];
    const spheres: string[] = [];
    for (let s = 1; s <= max; s++) {
        const groups: string[] = []; const next: Node[] = [];
        for (const f of frontier) {
            const kids: Node[] = [];
            for (const e of m.adj[f.a]) {
                if (e.n === f.from || seen.has(e.n)) continue;
                kids.push({ a: e.n, from: f.a, key: bondSym(m, e.b) + atomSym(m, e.n) });
            }
            kids.sort((x, y) => (x.key < y.key ? -1 : x.key > y.key ? 1 : 0));
            groups.push(kids.map((k) => k.key).join(','));
            for (const k of kids) next.push({ ...k, key: f.key + '|' + k.key });
        }
        for (const n of next) seen.add(n.a);
        spheres.push(groups.join(';'));
        // keep the next sphere in a canonical order
        next.sort((x, y) => (x.key < y.key ? -1 : x.key > y.key ? 1 : 0));
        frontier = next;
        if (!frontier.length) { for (let r = s + 1; r <= max; r++) spheres.push(''); break; }
    }
    const root = atomSym(m, center);
    return spheres.map((_, k) => root + '(' + spheres.slice(0, k + 1).join('/') + ')');
}

export interface HoseHit { shift: number; sphere: number; count: number; sd: number; }

/** Predicted shift for one carbon, from the largest sphere present in the table (null if not even sphere 1 matches). */
export function hoseShift(t: HoseTable, m: Mol, atom: number, minCount = 1): HoseHit | null {
    const codes = hoseCodes(m, atom);
    for (let s = codes.length; s >= 1; s--) {
        const row = t.spheres[String(s)]?.[codes[s - 1]];
        if (row && row[1] >= minCount) return { shift: row[0], sphere: s, count: row[1], sd: row[2] };
    }
    return null;
}

export function isHoseTable(x: unknown): x is HoseTable {
    const t = x as Partial<HoseTable> | null;
    return !!t && t.format === 'chemspec-hose-13c' && typeof t.spheres === 'object' && t.spheres !== null;
}

let active: HoseTable | null = null;
/** Set (or clear) the table used by predict13C. */
export function setHoseTable(t: HoseTable | null) { active = t; }
export function hoseTable(): HoseTable | null { return active; }
