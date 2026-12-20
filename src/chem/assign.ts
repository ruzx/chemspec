// ─────────────────────────────────────────────────────────────
//  Automatic assignment: predicted signals ↔ experimental
//  multiplets / peaks, solved as a min-cost assignment (Hungarian)
//  at the level of individual nuclei so that overlapping signals
//  (e.g. a 5H aromatic multiplet) are handled.
// ─────────────────────────────────────────────────────────────
import { PredSignal } from './predict';

/** Hungarian algorithm for an n×m cost matrix (n ≤ m). Returns column for each row. */
export function hungarian(cost: number[][]): number[] {
    const n = cost.length, m = cost[0]?.length || 0;
    const INF = 1e18; const u = new Array<number>(n + 1).fill(0), v = new Array<number>(m + 1).fill(0), p = new Array<number>(m + 1).fill(0), way = new Array<number>(m + 1).fill(0);
    for (let i = 1; i <= n; i++) {
        p[0] = i; let j0 = 0; const minv = new Array<number>(m + 1).fill(INF); const used = new Array<boolean>(m + 1).fill(false);
        do {
            used[j0] = true; const i0 = p[j0]; let delta = INF, j1 = 0;
            for (let j = 1; j <= m; j++) if (!used[j]) {
                const cur = cost[i0 - 1][j - 1] - u[i0] - v[j];
                if (cur < minv[j]) { minv[j] = cur; way[j] = j0; }
                if (minv[j] < delta) { delta = minv[j]; j1 = j; }
            }
            for (let j = 0; j <= m; j++) { if (used[j]) { u[p[j]] += delta; v[j] -= delta; } else minv[j] -= delta; }
            j0 = j1;
        } while (p[j0] !== 0);
        do { const j1 = way[j0]; p[j0] = p[j1]; j0 = j1; } while (j0);
    }
    const res = new Array<number>(n).fill(-1);
    for (let j = 1; j <= m; j++) if (p[j]) res[p[j] - 1] = j - 1;
    return res;
}

export interface ExpSignal { x: number; from?: number; to?: number; n: number; mult?: string; }
export interface Assignment { pred: number; exp: number; dev: number; }

const multCompat = (a: string, b: string) => {
    const x = a.replace(/br\s*/, ''), y = (b || 'm').replace(/br\s*/, '');
    if (y === 'm' || x === 'm') return 0.15;
    return x === y ? 0 : x.length === y.length ? 0.3 : 0.5;
};

/** Assign predicted ¹H signals to experimental multiplets (capacity = rounded nH). */
export function assign1H(pred: PredSignal[], exp: ExpSignal[]): Assignment[] {
    const rows: number[] = []; pred.forEach((p, i) => { for (let k = 0; k < Math.max(1, Math.round(p.n)); k++) rows.push(i); });
    const cols: number[] = []; exp.forEach((e, j) => { for (let k = 0; k < Math.max(1, Math.round(e.n)); k++) cols.push(j); });
    const nDummy = rows.length; // every nucleus may stay unassigned
    const cost = rows.map((i) => {
        const p = pred[i];
        const real = cols.map((j) => {
            const e = exp[j];
            const inside = e.from !== undefined && e.to !== undefined && p.shift <= Math.max(e.from, e.to) + 0.05 && p.shift >= Math.min(e.from, e.to) - 0.05;
            const d = inside && e.mult === 'm' ? 0 : Math.abs(p.shift - e.x);
            return d / 0.25 + multCompat(p.mult, e.mult || 'm') + (d > 1.5 ? 20 : 0);
        });
        return real.concat(new Array(nDummy).fill(p.exch ? 0.8 : 6));
    });
    if (!rows.length || !cols.length) return [];
    const sol = hungarian(cost);
    // majority vote per predicted signal
    const votes = new Map<number, Map<number, number>>();
    sol.forEach((c, r) => { if (c < 0 || c >= cols.length) return; const i = rows[r], j = cols[c]; const v = votes.get(i) || new Map<number, number>(); v.set(j, (v.get(j) || 0) + 1); votes.set(i, v); });
    const out: Assignment[] = [];
    for (const [i, v] of votes) { let best = -1, bn = 0; for (const [j, n] of v) if (n > bn) { bn = n; best = j; } out.push({ pred: i, exp: best, dev: exp[best].x - pred[i].shift }); }
    return out;
}

/** Assign predicted ¹³C signals to picked peaks (one peak per symmetry class). */
export function assign13C(pred: PredSignal[], peaks: number[]): Assignment[] {
    if (!pred.length || !peaks.length) return [];
    const cost = pred.map((p) => peaks.map((x) => { const d = Math.abs(p.shift - x); return d / 4 + (d > 25 ? 50 : 0); }).concat(new Array(pred.length).fill(3)));
    return hungarian(cost).map((c, i) => ({ pred: i, exp: c, dev: c >= 0 && c < peaks.length ? peaks[c] - pred[i].shift : NaN })).filter((a) => a.exp >= 0 && a.exp < peaks.length);
}

export function assignmentScore(pred: PredSignal[], a: Assignment[], nucleus: string) {
    const nonEx = pred.filter((p) => !p.exch).length;
    const got = a.filter((x) => !pred[x.pred].exch).length;
    const mad = a.length ? a.reduce((s, x) => s + Math.abs(x.dev), 0) / a.length : NaN;
    const tol = /13C/.test(nucleus) ? 3 : 0.25;
    const quality = !a.length ? 'none' : got / Math.max(1, nonEx) > 0.9 && mad < tol ? 'good' : got / Math.max(1, nonEx) > 0.7 && mad < tol * 2 ? 'fair' : 'poor';
    return { assigned: got, total: nonEx, mad, quality };
}
