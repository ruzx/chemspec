// ─────────────────────────────────────────────────────────────
//  Extra code blocks: predict-nmr / predict-ir / predict-ms /
//  hrms / tlc
// ─────────────────────────────────────────────────────────────
import { MarkdownPostProcessorContext, setIcon } from 'obsidian';
import type ChemSpecPlugin from './main';
import { SpectrumCard } from './embed';
import { hrmsCheck, makeStructure, patternDoc, standalonePrediction } from './analysis';
import { composition, hillFormula, parseFormula } from './chem/mol';
import { adductByName } from './chem/mass';
import { functionalGroups, simulateIR, assignIR } from './chem/ir';
import { makeSpectrum } from './parsers';
import { newDoc } from './docio';
import { prominentPeaks } from './processing';

export function parseBlock(src: string): { keys: Record<string, string>; lines: string[] } {
    const keys: Record<string, string> = {}; const lines: string[] = [];
    for (const raw of src.split('\n')) {
        const l = raw.trim(); if (!l || l.startsWith('#') || l.startsWith('//')) continue;
        const m = l.match(/^([a-zA-Z][\w-]*)\s*:\s*(.*)$/);
        if (m && !/^[A-Za-z]:\\/.test(l)) keys[m[1].toLowerCase()] = m[2].trim(); else lines.push(l);
    }
    return { keys, lines };
}

async function structureText(plugin: ChemSpecPlugin, v: string, from: string): Promise<string> {
    if (/\.(mol|sdf|smi|smiles|chemedit|ket)$/i.test(v)) {
        const f = plugin.app.metadataCache.getFirstLinkpathDest(v.replace(/^\[\[|\]\]$/g, ''), from);
        if (!f) throw new Error(`Structure file not found: ${v}`);
        let t = await plugin.app.vault.read(f);
        if (f.extension === 'sdf') t = t.split('$$$$')[0];
        if (/smi/.test(f.extension)) t = t.trim().split(/\s+/)[0];
        return t;
    }
    return v;
}

/** ```predict-nmr  — SMILES (or smiles:/structure:), nucleus: 13C, mhz: 400, reference: path */
export function predictNmrBlock(plugin: ChemSpecPlugin, src: string, el: HTMLElement, ctx: MarkdownPostProcessorContext, addChild: (c: SpectrumCard) => void) {
    const { keys, lines } = parseBlock(src);
    const card = new SpectrumCard(el, plugin, { height: keys.height ? parseInt(keys.height) : undefined });
    addChild(card);
    void card.load(async () => {
        const sdata = keys.smiles || keys.structure || keys.mol || lines[0];
        if (!sdata) throw new Error('Give a SMILES (first line or “smiles:”) or “structure: file.mol”.');
        const nuc = /13C/i.test(keys.nucleus || (lines[1] || '')) ? '13C' : '1H';
        const { info, mol } = await makeStructure(await structureText(plugin, sdata, ctx.sourcePath), keys.name);
        if (keys.reference) {
            const ref = await plugin.loadDoc(plugin.resolvePath(keys.reference, ctx.sourcePath));
            ref.structure = info; ref.mol = mol;
            return [ref];
        }
        const sf = keys.mhz ? parseFloat(keys.mhz) : nuc === '13C' ? 101 : 400;
        return [standalonePrediction(mol, info, nuc, sf, plugin.settings)];
    }).then(() => {
        const v = card.viewer; if (!v || !keys.reference) return;
        v.runAssign(); v.togglePrediction(true);
    });
}

/** ```predict-ir — SMILES → simulated IR with group labels */
export function predictIrBlock(plugin: ChemSpecPlugin, src: string, el: HTMLElement, ctx: MarkdownPostProcessorContext, addChild: (c: SpectrumCard) => void) {
    const { keys, lines } = parseBlock(src);
    const card = new SpectrumCard(el, plugin, { height: keys.height ? parseInt(keys.height) : 340 });
    addChild(card);
    void card.load(async () => {
        const sdata = keys.smiles || keys.structure || lines[0];
        if (!sdata) throw new Error('Give a SMILES.');
        const { info, mol } = await makeStructure(await structureText(plugin, sdata, ctx.sourcePath), keys.name);
        const r = simulateIR(mol);
        const sp = makeSpectrum('IR', r.x, r.y, { title: `Predicted IR – ${keys.name || hillFormula(composition(mol))}`, format: 'Group frequencies', peaksDown: true, yLabel: 'Transmittance (%)' });
        sp.meta = [['Functional groups', functionalGroups(mol).join(', ') || '—'], ['Method', 'Correlation-table group frequencies (qualitative)']];
        const d = newDoc(sp, plugin.settings); d.structure = info; d.mol = mol;
        d.ann.peaks = prominentPeaks(d.px, d.py, 4000, 600, 4, 96, true);
        const bands = assignIR(d.ann.peaks, functionalGroups(mol));
        d.ann.assign = []; d.ann.peaks.forEach((x, i) => { const b = bands[i]; if (b) d.ann.assign.push({ x, atoms: [], label: b.label, kind: 'peak' }); });
        return [d];
    });
}

/** ```predict-ms — SMILES or formula + adduct → isotope pattern */
export function predictMsBlock(plugin: ChemSpecPlugin, src: string, el: HTMLElement, ctx: MarkdownPostProcessorContext, addChild: (c: SpectrumCard) => void) {
    const { keys, lines } = parseBlock(src);
    const card = new SpectrumCard(el, plugin, { height: keys.height ? parseInt(keys.height) : 300 });
    addChild(card);
    void card.load(async () => {
        const comp = await compOf(plugin, keys.formula || keys.smiles || keys.structure || lines[0] || '', ctx.sourcePath);
        const res = hrmsCheck(comp, adductByName(keys.adduct || lines[1] || '[M+H]+'));
        const d = patternDoc(res, plugin.settings); d.predicted = false; d.spec.title = `${res.ion} ${res.adduct} – calc. ${res.mz.toFixed(4)}`;
        d.spec.meta = [['Ion', res.ion], ['Adduct', res.adduct], ['Monoisotopic m/z', res.mz.toFixed(5)], ...res.pattern.map((p): [string, string] => [p.mz.toFixed(4), p.rel.toFixed(1) + ' %'])];
        d.ann.peaks = res.pattern.map((p) => p.mz);
        return [d];
    });
}

async function compOf(plugin: ChemSpecPlugin, v: string, from: string): Promise<Record<string, number>> {
    const t = v.trim(); if (!t) throw new Error('Give a formula (formula: C10H12O2) or a SMILES.');
    if (/^([A-Z][a-z]?\d*)+$/.test(t) && !/[a-z]{2}/.test(t) && /\d/.test(t)) return parseFormula(t);
    const { mol } = await makeStructure(await structureText(plugin, t, from));
    return composition(mol);
}

/** ```hrms — formula/smiles, adduct, observed → pass/fail card */
export function hrmsBlock(plugin: ChemSpecPlugin, src: string, el: HTMLElement, ctx: MarkdownPostProcessorContext) {
    const { keys, lines } = parseBlock(src);
    const card = el.createDiv({ cls: 'cs-hrms' });
    void (async () => {
        try {
            const comp = await compOf(plugin, keys.formula || keys.smiles || keys.structure || lines[0] || '', ctx.sourcePath);
            const obs = keys.observed || keys.found ? parseFloat((keys.observed || keys.found).replace(',', '.')) : undefined;
            const tol = keys.tolerance ? parseFloat(keys.tolerance) : 5;
            const res = hrmsCheck(comp, adductByName(keys.adduct || '[M+H]+'), undefined, obs);
            const head = card.createDiv({ cls: 'cs-hrms-head' });
            setIcon(head.createSpan({ cls: 'cs-hrms-icon' }), 'atom');
            head.createSpan({ cls: 'cs-hrms-title', text: `HRMS · ${res.ion}` });
            if (res.ppm !== null) { const ok = Math.abs(res.ppm) <= tol; head.createSpan({ cls: 'cs-badge ' + (ok ? 'cs-pass' : 'cs-fail'), text: ok ? `PASS ≤ ${tol} ppm` : `FAIL > ${tol} ppm` }); }
            const t = card.createEl('table', { cls: 'cs-table cs-kv' });
            const kv = (k: string, v: string) => { const tr = t.createEl('tr'); tr.createEl('td', { text: k, cls: 'cs-muted' }); tr.createEl('td', { text: v, cls: 'cs-mono' }); };
            kv('Neutral formula', res.formula); kv('Adduct', res.adduct); kv('Calculated m/z', res.mz.toFixed(4));
            if (res.observed !== null) { kv('Found m/z', res.observed.toFixed(4)); kv('Error', `${res.ppm! >= 0 ? '+' : ''}${res.ppm!.toFixed(2)} ppm (${((res.observed - res.mz) * 1000).toFixed(2)} mDa)`); }
            const bars = card.createDiv({ cls: 'cs-iso' });
            for (const p of res.pattern.slice(0, 6)) { const b = bars.createDiv({ cls: 'cs-iso-bar' }); const fill = b.createDiv({ cls: 'cs-iso-fill' }); fill.setCssProps({ '--cs-iso-h': `${Math.max(2, p.rel * 0.5)}px` }); b.createDiv({ cls: 'cs-iso-lab', text: `${p.mz.toFixed(3)}` }); b.createDiv({ cls: 'cs-iso-lab cs-muted', text: `${p.rel.toFixed(0)}%` }); }
            const line = `HRMS (ESI) m/z: ${res.adduct} calcd for ${res.ion} ${res.mz.toFixed(4)}; found ${res.observed !== null ? res.observed.toFixed(4) : '…'}.`;
            const cp = card.createDiv({ cls: 'cs-hrms-line', text: line, attr: { 'aria-label': 'Click to copy' } });
            cp.onclick = () => void navigator.clipboard.writeText(line);
        } catch (e) { card.createDiv({ cls: 'cs-card-msg is-error', text: 'HRMS: ' + (e instanceof Error ? e.message : String(e)) }); }
    })();
}

/** ```tlc — lanes / spots, theme-aware plate with Rf values */
export function tlcBlock(src: string, el: HTMLElement) {
    const lines = src.split('\n').map((l) => l.trim()).filter((l) => l);
    let solvent = '', stain = '';
    const lanes: { name: string; spots: { rf: number; tail: number; label: string }[] }[] = [];
    for (const l of lines) {
        const m = l.match(/^(?:-\s*)?(\w+)\s*:\s*(.*)$/); if (!m) continue;
        const k = m[1].toLowerCase(), v = m[2];
        if (k === 'solvent' || k === 'eluent') solvent = v;
        else if (k === 'stain' || k === 'visualisation' || k === 'visualization') stain = v;
        else if (k === 'lane') lanes.push({ name: v, spots: [] });
        else if (k === 'spot' && lanes.length) { const p = v.split(/[\s,]+/); lanes[lanes.length - 1].spots.push({ rf: parseFloat(p[0]), tail: p.includes('tail') || p.includes('tailing') ? 1 : 0, label: p.slice(1).filter((q) => !/^tail/.test(q)).join(' ') }); }
    }
    if (!lanes.length) { el.createDiv({ cls: 'cs-card-msg is-error', text: 'TLC: add “- lane: name” and “spot: 0.45” lines.' }); return; }
    const w = Math.max(220, lanes.length * 72 + 90), h = 280;
    const ns = 'http://www.w3.org/2000/svg';
    const wrap = el.createDiv({ cls: 'cs-tlc' });
    const svg = activeDocument.createElementNS(ns, 'svg'); svg.setAttribute('viewBox', `0 0 ${w} ${h}`); svg.setAttribute('width', String(w)); svg.setAttribute('height', String(h));
    const add = (tag: string, at: Record<string, string | number>, text?: string) => { const e = activeDocument.createElementNS(ns, tag); for (const k in at) e.setAttribute(k, String(at[k])); if (text) e.textContent = text; svg.appendChild(e); return e; };
    const uv = /uv/i.test(stain), km = /kmno4|permanganate/i.test(stain), van = /vanillin|anisaldehyde|cam|hanessian/i.test(stain);
    add('rect', { x: 10, y: 10, width: w - 20, height: h - 30, rx: 6, fill: uv ? '#a7f3d0' : km ? '#f9a8d4' : '#f8fafc', stroke: '#cbd5e1' });
    const base = h - 50, front = 32;
    add('line', { x1: 18, y1: base, x2: w - 18, y2: base, stroke: '#475569', 'stroke-dasharray': '4 2', 'stroke-width': 0.8 });
    add('line', { x1: 18, y1: front, x2: w - 18, y2: front, stroke: '#475569', 'stroke-dasharray': '4 2', 'stroke-width': 0.8 });
    add('text', { x: w - 16, y: front - 4, 'text-anchor': 'end', 'font-size': 9, fill: '#64748b' }, 'front');
    add('text', { x: w - 16, y: base + 11, 'text-anchor': 'end', 'font-size': 9, fill: '#64748b' }, 'origin');
    const sp = (w - 80) / lanes.length;
    lanes.forEach((ln, i) => {
        const x = 20 + sp * (i + 0.5);
        add('text', { x, y: h - 26, 'text-anchor': 'middle', 'font-size': 11, 'font-weight': 600, fill: '#1e293b' }, ln.name);
        for (const s of ln.spots) {
            const y = base - s.rf * (base - front);
            const col = uv ? 'rgba(30,41,59,0.75)' : km ? 'rgba(250,204,21,0.9)' : van ? 'rgba(124,58,237,0.7)' : 'rgba(71,85,105,0.7)';
            add('ellipse', { cx: x, cy: y + (s.tail ? 8 : 0), rx: 9, ry: 5 + s.tail * 10, fill: col });
            add('text', { x: x + 12, y: y + 3, 'font-size': 9, fill: '#334155', 'font-family': 'monospace' }, `${s.rf.toFixed(2)}${s.label ? ' ' + s.label : ''}`);
        }
    });
    wrap.appendChild(svg);
    const cap = wrap.createDiv({ cls: 'cs-tlc-cap' });
    cap.setText([solvent && `Eluent: ${solvent}`, stain && `Visualisation: ${stain}`].filter((q) => q).join(' · '));
}
