// ─────────────────────────────────────────────────────────────
//  Mestrelab .mnova documents (closed format – best effort) and
//  NMReDATA (open SDF-based format that Mnova exports).
//
//  .mnova strategy, in order:
//   1. sidecar export next to it (X.jdx / X.dx / X.nmredata …)
//   2. zip container → embedded spectra / raw vendor data
//   3. embedded JCAMP-DX or Bruker parameter text, plain or inside
//      zlib / qCompress blocks
//  Anything else gives a clear message on how to export from Mnova.
// ─────────────────────────────────────────────────────────────
import { Spectrum } from './types';
import { FileSource, baseName, dirName, joinPath } from './source';
import { parseJcamp } from './parsers';
import { brukerParams } from './vendors';
import { parseMolfile, Mol } from './chem/mol';

// ── decompression helpers (DecompressionStream: Electron / Node ≥ 18) ──
type Fmt = 'deflate' | 'deflate-raw' | 'gzip';

/** Inflate; returns whatever could be decoded before an error (trailing junk is common). */
export async function inflate(bytes: Uint8Array, fmt: Fmt, maxOut = 64 << 20): Promise<Uint8Array | null> {
    const DS = (globalThis as unknown as { DecompressionStream?: new (f: string) => TransformStream<Uint8Array, Uint8Array> }).DecompressionStream;
    if (!DS) return null;
    const ds = new DS(fmt);
    const writer = ds.writable.getWriter();
    writer.write(bytes).catch(() => undefined);
    writer.close().catch(() => undefined);
    const reader = ds.readable.getReader();
    const parts: Uint8Array[] = []; let n = 0;
    try {
        for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            if (value) { parts.push(value); n += value.length; if (n > maxOut) break; }
        }
    } catch { /* keep partial output */ }
    if (!n) return null;
    const out = new Uint8Array(n); let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
}

// ── minimal zip reader ───────────────────────────────────────
export interface ZipEntry { name: string; method: number; csize: number; usize: number; offset: number; }

export function zipEntries(buf: ArrayBuffer): ZipEntry[] {
    const dv = new DataView(buf); const u8 = new Uint8Array(buf);
    let eocd = -1;
    for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 66000); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) return [];
    const n = dv.getUint16(eocd + 10, true); let p = dv.getUint32(eocd + 16, true);
    const out: ZipEntry[] = [];
    for (let k = 0; k < n && p + 46 <= buf.byteLength; k++) {
        if (dv.getUint32(p, true) !== 0x02014b50) break;
        const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true), usize = dv.getUint32(p + 24, true);
        const nl = dv.getUint16(p + 28, true), xl = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true);
        const lho = dv.getUint32(p + 42, true);
        const name = new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nl));
        const lnl = dv.getUint16(lho + 26, true), lxl = dv.getUint16(lho + 28, true);
        out.push({ name, method, csize, usize, offset: lho + 30 + lnl + lxl });
        p += 46 + nl + xl + cl;
    }
    return out;
}

export async function zipRead(buf: ArrayBuffer, e: ZipEntry): Promise<Uint8Array | null> {
    const raw = new Uint8Array(buf, e.offset, e.csize);
    if (e.method === 0) return raw.slice();
    if (e.method === 8) return inflate(raw, 'deflate-raw');
    return null;
}

/** File source backed by zip contents (lets the vendor loaders read raw data inside a zip). */
export class ZipSource implements FileSource {
    readonly kind = 'local' as const;
    private map = new Map<string, ZipEntry>();
    constructor(private buf: ArrayBuffer, entries: ZipEntry[]) { for (const e of entries) if (!e.name.endsWith('/')) this.map.set(e.name.replace(/\\/g, '/'), e); }
    get paths() { return [...this.map.keys()]; }
    private async bytes(p: string) { const e = this.map.get(p); if (!e) throw new Error(`Not in archive: ${p}`); const b = await zipRead(this.buf, e); if (!b) throw new Error(`Cannot decompress ${p}`); return b; }
    async read(p: string) { return new TextDecoder('latin1').decode(await this.bytes(p)); }
    async readBinary(p: string) { const b = await this.bytes(p); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer; }
    async exists(p: string) { return this.map.has(p) || (await this.isFolder(p)); }
    async isFolder(p: string) { const pre = p ? p.replace(/\/$/, '') + '/' : ''; return [...this.map.keys()].some((k) => k.startsWith(pre)); }
    async list(p: string) {
        const pre = p ? p.replace(/\/$/, '') + '/' : ''; const files: string[] = []; const folders = new Set<string>();
        for (const k of this.map.keys()) { if (!k.startsWith(pre)) continue; const rest = k.substring(pre.length); const s = rest.indexOf('/'); if (s < 0) files.push(k); else folders.add(pre + rest.substring(0, s)); }
        return { files, folders: [...folders] };
    }
}

// ── embedded-text scan ───────────────────────────────────────
const latin1 = (b: Uint8Array) => new TextDecoder('latin1').decode(b);

/** Find zlib-wrapped blocks (incl. Qt qCompress: 4-byte length + zlib) and inflate them. */
export async function scanZlib(u8: Uint8Array, maxBlocks = 400): Promise<Uint8Array[]> {
    const out: Uint8Array[] = []; let tries = 0;
    for (let i = 0; i < u8.length - 2 && tries < maxBlocks * 4 && out.length < maxBlocks; i++) {
        if (u8[i] !== 0x78) continue;
        const f = u8[i + 1];
        if (f !== 0x01 && f !== 0x5e && f !== 0x9c && f !== 0xda) continue;
        if (((0x78 << 8) | f) % 31 !== 0) continue;
        tries++;
        const r = await inflate(u8.subarray(i), 'deflate', 32 << 20);
        if (r && r.length > 64) { out.push(r); i += 8; }
    }
    return out;
}

/** UTF-16LE text (Qt QString serialisation) → plain text, if the block looks like it. */
function maybeUtf16(b: Uint8Array): string | null {
    let zeros = 0; const n = Math.min(b.length, 4000);
    for (let i = 1; i < n; i += 2) if (b[i] === 0) zeros++;
    return zeros > n / 2 * 0.8 ? new TextDecoder('utf-16le').decode(b) : null;
}

export interface MnovaScan { jcamp: string[]; params: Map<string, string> | null; molfiles: string[]; texts: number; blocks: number; zip: string[]; }

export async function scanMnova(buf: ArrayBuffer): Promise<MnovaScan> {
    const u8 = new Uint8Array(buf);
    const res: MnovaScan = { jcamp: [], params: null, molfiles: [], texts: 0, blocks: 0, zip: [] };
    const chunks: string[] = [];
    const take = (b: Uint8Array) => { chunks.push(latin1(b)); const w = maybeUtf16(b); if (w) chunks.push(w); };
    take(u8);
    const blocks = await scanZlib(u8);
    res.blocks = blocks.length;
    for (const b of blocks) take(b);
    for (const t of chunks) {
        let k = 0;
        while ((k = t.indexOf('##TITLE=', k)) >= 0) {
            const e = t.indexOf('##END=', k);
            if (e < 0) break;
            const blk = t.substring(k, t.indexOf('\n', e) > 0 ? t.indexOf('\n', e) : e + 6);
            if (/##(XYDATA|NTUPLES|XYPOINTS|PEAK\s*TABLE)=/i.test(blk)) res.jcamp.push(blk);
            k = e + 6;
        }
        if (!res.params && /##\$(SFO1|BF1|NUC1)=/.test(t)) {
            const m = t.match(/##TITLE=[\s\S]*?##END=/) || t.match(/##\$[\s\S]{0,40000}/);
            if (m) res.params = brukerParams(m[0]);
        }
        const mf = t.match(/[^\n]*\n[^\n]*\n[^\n]*\n\s*\d+\s+\d+[^\n]*V2000[\s\S]*?M {2}END/g);
        if (mf) res.molfiles.push(...mf);
    }
    res.texts = chunks.length;
    return res;
}

// ── NMReDATA ─────────────────────────────────────────────────
export interface NmrDataSignal { shift: number; to?: number; mult: string; n: number; J: number[]; label?: string; atoms: number[]; }
export interface NmrData { mol: Mol | null; molfile: string; solvent: string; temperature?: string; spectra: { nucleus: string; larmor: number; signals: NmrDataSignal[] }[]; smiles?: string; }

export function isNmredata(text: string) { return /> *<NMREDATA_/i.test(text); }

export function parseNmredata(text: string): NmrData {
    const t = text.replace(/\r/g, '');
    const endMol = t.indexOf('M  END');
    const molfile = endMol >= 0 ? t.substring(0, endMol + 6) : '';
    let mol: Mol | null = null;
    try { if (molfile) mol = parseMolfile(molfile); } catch { mol = null; }
    const tags = new Map<string, string[]>();
    const re = /^> *<([^>]+)>\s*$/gm; const heads: { name: string; at: number; end: number }[] = []; let m: RegExpExecArray | null;
    while ((m = re.exec(t)) !== null) heads.push({ name: m[1].trim().toUpperCase(), at: m.index, end: m.index + m[0].length });
    heads.forEach((h, i) => {
        const body = t.substring(h.end, i + 1 < heads.length ? heads[i + 1].at : t.length).split('$$$$')[0];
        tags.set(h.name, body.split('\n').map((l) => l.replace(/\\+\s*$/, '').trim()).filter((l) => l && !l.startsWith(';')));
    });
    const val = (k: string) => (tags.get(k) || [])[0] || '';
    // labels → atoms
    const lab = new Map<string, { shift: number; atoms: number[] }>();
    for (const l of tags.get('NMREDATA_ASSIGNMENT') || []) {
        const p = l.split(',').map((s) => s.trim());
        if (p.length < 2) continue;
        lab.set(p[0], { shift: parseFloat(p[1]), atoms: p.slice(2).map((a) => parseInt(a.replace(/^H/i, '')) - 1).filter((a) => !isNaN(a) && a >= 0) });
    }
    const spectra: NmrData['spectra'] = [];
    for (const [k, lines] of tags) {
        const mm = k.match(/^NMREDATA_1D_(\d+[A-Z][a-z]?)/i); if (!mm) continue;
        const nucleus = mm[1].replace(/^(\d+)([a-z])/i, (_, a: string, b: string) => a + b.toUpperCase());
        let larmor = 400; const signals: NmrDataSignal[] = [];
        for (const l of lines) {
            const lm = l.match(/^Larmor\s*=\s*([\d.]+)/i); if (lm) { larmor = parseFloat(lm[1]); continue; }
            if (/^[A-Za-z_]+\s*=/.test(l)) continue;
            const parts = l.split(',').map((s) => s.trim());
            const sh = parts[0].match(/^(-?[\d.]+)(?:\s*-\s*(-?[\d.]+))?$/); if (!sh) continue;
            const a = parseFloat(sh[1]), b = sh[2] !== undefined ? parseFloat(sh[2]) : NaN;
            const s: NmrDataSignal = { shift: isNaN(b) ? a : (a + b) / 2, to: isNaN(b) ? undefined : Math.min(a, b), mult: 's', n: 1, J: [], atoms: [] };
            for (const kv of parts.slice(1)) {
                const q = kv.match(/^([A-Za-z]+)\s*=\s*(.*)$/); if (!q) continue;
                const key = q[1].toUpperCase(), v = q[2];
                if (key === 'S') s.mult = v.toLowerCase();
                else if (key === 'N') s.n = parseFloat(v) || 1;
                else if (key === 'L') { s.label = v; const L = lab.get(v); if (L) s.atoms = L.atoms; }
                else if (key === 'J') s.J = v.split(/[;\s]+/).map((x) => parseFloat(x)).filter((x) => !isNaN(x)).sort((x, y) => y - x);
            }
            if (s.label && !s.atoms.length) { const L = lab.get(s.label); if (L) s.atoms = L.atoms; }
            if (!s.mult) s.mult = /13C/i.test(nucleus) ? 's' : 'm';
            signals.push(s);
        }
        spectra.push({ nucleus, larmor, signals });
    }
    spectra.sort((x, y) => (/1H/i.test(x.nucleus) ? -1 : 1) - (/1H/i.test(y.nucleus) ? -1 : 1));
    return { mol, molfile, solvent: val('NMREDATA_SOLVENT'), temperature: val('NMREDATA_TEMPERATURE') || undefined, spectra, smiles: val('NMREDATA_SMILES') || undefined };
}

// ── .mnova loader ────────────────────────────────────────────
export interface MnovaResult { spec: Spectrum | null; nmredata: NmrData | null; zipDataset?: { src: ZipSource; path: string }; note: string; }

const SIDE = ['.jdx', '.dx', '.jcamp', '.JDX', '.DX', '.nmredata', '.nmredata.sdf', '.sdf'];

export async function loadMnova(src: FileSource, path: string): Promise<MnovaResult> {
    const dir = dirName(path), stem = baseName(path).replace(/\.mnova$/i, '');
    // 1. sidecar exports
    let spec: Spectrum | null = null, nmr: NmrData | null = null;
    const sib = await src.list(dir).catch(() => ({ files: [] as string[], folders: [] as string[] }));
    const cands = sib.files.filter((f) => { const b = baseName(f); return b !== baseName(path) && b.toLowerCase().startsWith(stem.toLowerCase()) && SIDE.some((e) => b.toLowerCase().endsWith(e.toLowerCase())); });
    for (const f of cands.sort()) {
        const low = f.toLowerCase();
        try {
            if (/\.(jdx|dx|jcamp)$/.test(low) && !spec) { spec = parseJcamp(await src.read(f)); spec.meta.push(['Mnova export', baseName(f)]); }
            else if (/\.(nmredata|sdf)$/.test(low) && !nmr) { const t = await src.read(f); if (isNmredata(t)) nmr = parseNmredata(t); }
        } catch { /* ignore broken sidecar */ }
    }
    if (spec || nmr) return { spec, nmredata: nmr, note: `Read from Mnova export${cands.length > 1 ? 's' : ''}: ${cands.map(baseName).join(', ')}` };

    const buf = await src.readBinary(path);
    const u8 = new Uint8Array(buf);
    // 2. zip container
    if (u8[0] === 0x50 && u8[1] === 0x4b) {
        const ents = zipEntries(buf);
        const zs = new ZipSource(buf, ents);
        const jdx = ents.find((e) => /\.(jdx|dx|jcamp)$/i.test(e.name));
        if (jdx) { const b = await zipRead(buf, jdx); if (b) return { spec: parseJcamp(latin1(b)), nmredata: null, note: `JCAMP-DX inside the .mnova archive (${jdx.name})` }; }
        const acq = ents.find((e) => /(^|\/)acqus$/i.test(e.name) || /(^|\/)procpar$/i.test(e.name));
        if (acq) return { spec: null, nmredata: null, zipDataset: { src: zs, path: dirName(acq.name.replace(/\\/g, '/')) }, note: `Raw vendor data inside the .mnova archive (${dirName(acq.name) || '/'})` };
    }
    // 3. embedded text
    const sc = await scanMnova(buf);
    if (sc.jcamp.length) {
        const best = sc.jcamp.sort((a, b) => b.length - a.length)[0];
        const s = parseJcamp(best);
        s.meta.push(['Read from', 'JCAMP-DX block embedded in .mnova']);
        const md = sc.molfiles[0];
        return { spec: s, nmredata: md ? { mol: safeMol(md), molfile: md, solvent: '', spectra: [] } : null, note: 'Embedded JCAMP-DX block' };
    }
    const hint = sc.params ? ` It contains a ${sc.params.get('NUC1') || ''} experiment (${sc.params.get('PULPROG') || '?'}, ${Number(sc.params.get('SFO1') || 0).toFixed(1)} MHz), but the spectrum itself is stored in Mnova's private binary format.` : '';
    throw new Error(`Cannot read the spectrum in “${baseName(path)}” – .mnova is a closed Mestrelab format.${hint} In Mnova use File ▸ Save As ▸ JCAMP-DX (and/or NMReDATA) next to the .mnova file with the same name; ChemSpec then opens the .mnova automatically. Even better: keep the original Bruker folder in the vault.`);
}

function safeMol(m: string): Mol | null { try { return parseMolfile(m); } catch { return null; } }

export { joinPath };
