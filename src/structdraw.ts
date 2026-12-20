// ─────────────────────────────────────────────────────────────
//  Structure inset: draws a molecule (2D coordinates from ChemEdit
//  or the fallback layout) with atom numbers and highlights.
//  Uses the same Painter as the spectrum, so it is part of exports.
// ─────────────────────────────────────────────────────────────
import { Mol } from './chem/mol';
import type { Painter, Theme } from './scene';

export interface AtomPos { x: number; y: number; r: number; }
export interface InsetOpts { numbers: boolean; hl: Set<number>; hlColor: string; assigned: Map<number, string>; frame: boolean; }

const SUB: Record<string, string> = { '2': '₂', '3': '₃', '4': '₄' };

export function drawStructure(p: Painter, m: Mol, box: { x: number; y: number; w: number; h: number }, T: Theme, o: InsetOpts): AtomPos[] {
    const A = m.atoms; const n = A.length; if (!n) return [];
    // scale: median bond length → bl px
    const lens = m.bonds.map((b) => Math.hypot(A[b.a].x - A[b.b].x, A[b.a].y - A[b.b].y)).filter((l) => l > 0).sort((a, b) => a - b);
    const med = lens.length ? lens[Math.floor(lens.length / 2)] : 1;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const a of A) { minX = Math.min(minX, a.x); maxX = Math.max(maxX, a.x); minY = Math.min(minY, a.y); maxY = Math.max(maxY, a.y); }
    const pad = 16;
    const sx = (box.w - 2 * pad) / Math.max(med, maxX - minX), sy = (box.h - 2 * pad) / Math.max(med, maxY - minY);
    const s = Math.min(sx, sy, 30 / med);
    const bl = med * s;
    const ox = box.x + box.w / 2 - ((minX + maxX) / 2) * s, oy = box.y + box.h / 2 + ((minY + maxY) / 2) * s;
    const P = A.map((a) => ({ x: ox + a.x * s, y: oy - a.y * s }));
    if (o.frame) p.rect(box.x, box.y, box.w, box.h, T.bg, T.grid, 1);

    // highlights under everything
    for (const k of o.hl) if (P[k]) p.circle(P[k].x, P[k].y, bl * 0.42, o.hlColor + '55');
    for (const [k, col] of o.assigned) if (P[k] && !o.hl.has(k)) p.circle(P[k].x, P[k].y, bl * 0.3, col + '22');

    const labelled = A.map((a, k) => a.el !== 'C' || a.charge !== 0 || m.adj[k].length === 0);
    const lw = Math.max(1, bl / 22);
    const ringCentre = (a: number, b: number) => {
        const r = m.rings.find((q) => { const i = q.indexOf(a), j = q.indexOf(b); return i >= 0 && j >= 0 && (Math.abs(i - j) === 1 || Math.abs(i - j) === q.length - 1); });
        if (!r) return null;
        let cx = 0, cy = 0; for (const x of r) { cx += P[x].x; cy += P[x].y; } return { x: cx / r.length, y: cy / r.length, r };
    };
    const segs: number[] = [];
    const dash: number[] = [];
    for (const b of m.bonds) {
        let x1 = P[b.a].x, y1 = P[b.a].y, x2 = P[b.b].x, y2 = P[b.b].y;
        const dx = x2 - x1, dy = y2 - y1, L = Math.hypot(dx, dy) || 1, ux = dx / L, uy = dy / L;
        const cut = bl * 0.32;
        if (labelled[b.a]) { x1 += ux * cut; y1 += uy * cut; }
        if (labelled[b.b]) { x2 -= ux * cut; y2 -= uy * cut; }
        segs.push(x1, y1, x2, y2);
        const nx = -uy, ny = ux; const off = bl * 0.16;
        const order = b.arom && b.order === 4 ? 1 : b.order;
        if (order === 2) {
            const rc = ringCentre(b.a, b.b);
            if (rc) {
                const side = ((rc.x - (x1 + x2) / 2) * nx + (rc.y - (y1 + y2) / 2) * ny) > 0 ? 1 : -1;
                const sh = L * 0.13;
                segs.push(x1 + nx * off * side + ux * sh, y1 + ny * off * side + uy * sh, x2 + nx * off * side - ux * sh, y2 + ny * off * side - uy * sh);
            } else {
                // terminal double bonds centred, others offset to the more crowded side
                const term = m.adj[b.a].length === 1 || m.adj[b.b].length === 1;
                if (term) { segs.splice(segs.length - 4, 4); segs.push(x1 + nx * off / 2, y1 + ny * off / 2, x2 + nx * off / 2, y2 + ny * off / 2, x1 - nx * off / 2, y1 - ny * off / 2, x2 - nx * off / 2, y2 - ny * off / 2); }
                else segs.push(x1 + nx * off, y1 + ny * off, x2 + nx * off, y2 + ny * off);
            }
        } else if (order === 3) {
            segs.push(x1 + nx * off, y1 + ny * off, x2 + nx * off, y2 + ny * off, x1 - nx * off, y1 - ny * off, x2 - nx * off, y2 - ny * off);
        }
    }
    p.segs(segs, T.fg, lw);
    if (dash.length) p.segs(dash, T.fg, lw, [3, 2]);
    // aromatic rings without Kekulé structure → inner circle
    for (const r of m.rings) {
        if (!r.every((x) => A[x].arom)) continue;
        const allArom4 = r.every((x, i) => { const bi = m.adj[x].find((e) => e.n === r[(i + 1) % r.length]); return bi ? m.bonds[bi.b].order === 4 : false; });
        if (!allArom4) continue;
        let cx = 0, cy = 0; for (const x of r) { cx += P[x].x; cy += P[x].y; } cx /= r.length; cy /= r.length;
        const rad = bl * 0.55 * (r.length === 6 ? 1 : 0.8); const pts: number[] = [];
        for (let k = 0; k <= 36; k++) { const t = (k / 36) * Math.PI * 2; pts.push(cx + rad * Math.cos(t), cy + rad * Math.sin(t)); }
        p.poly(pts, T.fg, lw);
    }
    // atom labels
    const fs = Math.max(8, Math.min(14, bl * 0.48));
    A.forEach((a, k) => {
        if (!labelled[k]) return;
        let t = a.el;
        if (a.h) t = a.el + 'H' + (a.h > 1 ? SUB[String(a.h)] || a.h : '');
        // put H on the left when neighbours are on the right
        const nb = m.adj[k]; const avgX = nb.length ? nb.reduce((q, e) => q + P[e.n].x, 0) / nb.length : P[k].x - 1;
        if (a.h && avgX > P[k].x + 1 && nb.length === 1) t = 'H' + (a.h > 1 ? SUB[String(a.h)] || a.h : '') + a.el;
        if (a.charge) t += a.charge > 0 ? (a.charge > 1 ? a.charge + '+' : '+') : (a.charge < -1 ? -a.charge + '−' : '−');
        const col = a.el === 'O' ? '#dc2626' : a.el === 'N' ? '#2563eb' : a.el === 'S' ? '#ca8a04' : a.el === 'F' || a.el === 'Cl' ? '#16a34a' : a.el === 'Br' ? '#a16207' : T.fg;
        const tw = p.measure(t, fs, 600);
        p.rect(P[k].x - tw / 2 - 1, P[k].y - fs * 0.6, tw + 2, fs * 1.2, o.hl.has(k) ? undefined : T.bg);
        p.text(t, P[k].x, P[k].y + 0.5, { color: col, size: fs, align: 'center', base: 'middle', weight: 600 });
    });
    // atom numbers
    if (o.numbers) {
        const fn = Math.max(7, Math.min(10, bl * 0.32));
        A.forEach((a, k) => {
            const nb = m.adj[k];
            let vx = 0, vy = -1;
            if (nb.length) {
                const ang = nb.map((e) => Math.atan2(P[e.n].y - P[k].y, P[e.n].x - P[k].x)).sort((a, b) => a - b);
                // centres of rings containing this atom: never put the number inside a ring
                const inner = m.rings.filter((q) => q.includes(k)).map((q) => { let cx = 0, cy = 0; for (const x of q) { cx += P[x].x; cy += P[x].y; } return Math.atan2(cy / q.length - P[k].y, cx / q.length - P[k].x); });
                const within = (t: number, a0: number, a1: number) => { let u = t; while (u < a0) u += Math.PI * 2; return u <= a1; };
                let best = 0, bg = -1;
                for (let i = 0; i < ang.length; i++) {
                    const a0 = ang[i], a1 = i + 1 < ang.length ? ang[i + 1] : ang[0] + Math.PI * 2;
                    const g = (a1 - a0) * (inner.some((t) => within(t, a0, a1)) ? 0.2 : 1);
                    if (g > bg) { bg = g; best = a0 + (a1 - a0) / 2; }
                }
                if (nb.length === 1) best = ang[0] + Math.PI * 0.75;
                vx = Math.cos(best); vy = Math.sin(best);
            }
            const l = Math.hypot(vx, vy) || 1; const d = labelled[k] ? bl * 0.55 : bl * 0.33;
            const col = o.hl.has(k) ? o.hlColor : o.assigned.has(k) ? o.assigned.get(k)! : T.muted;
            p.text(String(k + 1), P[k].x + (vx / l) * d, P[k].y + (vy / l) * d, { color: col, size: fn, align: 'center', base: 'middle', weight: o.hl.has(k) ? 700 : 500 });
        });
    }
    return P.map((q) => ({ x: q.x, y: q.y, r: bl * 0.45 }));
}
