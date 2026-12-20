// ─────────────────────────────────────────────────────────────
//  File sources: the vault, or files picked from the computer
// ─────────────────────────────────────────────────────────────
import { DataAdapter, normalizePath } from 'obsidian';

export interface FileSource {
    readonly kind: 'vault' | 'local';
    read(path: string): Promise<string>;
    readBinary(path: string): Promise<ArrayBuffer>;
    exists(path: string): Promise<boolean>;
    list(path: string): Promise<{ files: string[]; folders: string[] }>;
    isFolder(path: string): Promise<boolean>;
}

export const baseName = (p: string) => p.split('/').filter((s) => s).pop() || p;
export const dirName = (p: string) => { const i = p.lastIndexOf('/'); return i > 0 ? p.substring(0, i) : ''; };
export const extOf = (p: string) => { const b = baseName(p); const i = b.lastIndexOf('.'); return i > 0 ? b.substring(i + 1).toLowerCase() : ''; };
export const joinPath = (a: string, b: string) => (a ? normalizePath(`${a}/${b}`) : normalizePath(b));

export class VaultSource implements FileSource {
    readonly kind = 'vault' as const;
    constructor(private adapter: DataAdapter) {}
    read(p: string) { return this.adapter.read(normalizePath(p)); }
    readBinary(p: string) { return this.adapter.readBinary(normalizePath(p)); }
    exists(p: string) { return this.adapter.exists(normalizePath(p)); }
    async list(p: string) { return this.adapter.list(normalizePath(p || '/')); }
    async isFolder(p: string) { const st = await this.adapter.stat(normalizePath(p)); return !!st && st.type === 'folder'; }
}

/** Files chosen with <input type=file> (optionally a whole folder). */
export class LocalSource implements FileSource {
    readonly kind = 'local' as const;
    private files = new Map<string, File>();
    constructor(list: File[]) {
        for (const f of list) {
            const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
            this.files.set(normalizePath(rel), f);
        }
    }
    get paths() { return [...this.files.keys()]; }
    private get(p: string) {
        const f = this.files.get(normalizePath(p));
        if (!f) throw new Error(`File not found: ${p}`);
        return f;
    }
    read(p: string) { return this.get(p).text(); }
    readBinary(p: string) { return this.get(p).arrayBuffer(); }
    async exists(p: string) { return this.files.has(normalizePath(p)); }
    async isFolder(p: string) { const pre = normalizePath(p) + '/'; return [...this.files.keys()].some((k) => k.startsWith(pre)); }
    async list(p: string) {
        const pre = p ? normalizePath(p) + '/' : '';
        const files: string[] = [], folders = new Set<string>();
        for (const k of this.files.keys()) {
            if (!k.startsWith(pre)) continue;
            const rest = k.substring(pre.length);
            const slash = rest.indexOf('/');
            if (slash < 0) files.push(k); else folders.add(pre + rest.substring(0, slash));
        }
        return { files, folders: [...folders] };
    }
}
