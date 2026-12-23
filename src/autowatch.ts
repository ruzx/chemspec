// ─────────────────────────────────────────────────────────────
//  Watches folders for new NMR datasets and auto-processes them
// ─────────────────────────────────────────────────────────────
import { Notice, TAbstractFile, normalizePath } from 'obsidian';
import type ChemSpecPlugin from './main';
import { AutoOptions, autoProcess } from './pipeline';
import { baseName, dirName } from './source';

const DATA_FILES = /^(acqus|acqu|fid|ser|1r|1i|procs|procpar|title)$/;
const DATA_EXT = /\.(jdx|dx|jcamp|mnova|nmredata)$/i;

export class AutoWatcher {
    private timers = new Map<string, number>();
    private queue: string[] = [];
    private busy = false;
    private retries = new Map<string, number>();

    constructor(private plugin: ChemSpecPlugin) {}

    get st() { return this.plugin.settings; }
    folders(): string[] { return this.plugin.extList(this.st.autoWatchFolders).map((f) => normalizePath(f)).filter((f) => f && f !== '/'); }
    private watched(p: string) { const n = normalizePath(p); return this.folders().some((f) => n === f || n.startsWith(f + '/')); }

    options(): AutoOptions {
        const s = this.st;
        return { reprocessFid: s.autoReprocessFid, phase: s.autoPhase, baseline: s.autoBaseline, reference: s.autoReference, figure: s.autoFigure, report: s.autoReport,
            linkExperiment: s.autoLinkExperiment, appendToExperiment: s.autoAppendToExperiment, log: s.autoLog, outputFolder: s.autoOutputFolder || s.saveFolder || '' };
    }

    start() {
        const p = this.plugin;
        p.registerEvent(p.app.vault.on('create', (f: TAbstractFile) => this.onFile(f.path)));
        p.registerEvent(p.app.vault.on('rename', (f: TAbstractFile) => this.onFile(f.path)));
        p.registerInterval(window.setInterval(() => { if (this.st.autoProcess) void this.scan(false); }, Math.max(1, this.st.autoScanMinutes || 3) * 60000));
        if (this.st.autoProcess) window.setTimeout(() => void this.scan(false), 8000);
    }

    /** Called for every created / moved file. Debounced per dataset so copying a whole folder triggers once. */
    private onFile(path: string) {
        if (!this.st.autoProcess || !this.watched(path)) return;
        const name = baseName(path);
        let dir: string;
        if (DATA_FILES.test(name)) {
            dir = dirName(path);
            if (/^pdata\/\d+$/.test(dir.split('/').slice(-2).join('/'))) dir = dirName(dirName(dir));
        } else if (this.st.autoFiles && DATA_EXT.test(name)) dir = path;
        else {
            // any other file inside a dataset still being copied keeps the timer alive
            for (const k of this.timers.keys()) if (path.startsWith(k + '/')) { this.arm(k); return; }
            // a whole folder moved in at once: scan it
            if (!/\.\w+$/.test(name)) window.setTimeout(() => void this.scanFolder(path, false), 4000);
            return;
        }
        this.arm(dir);
    }

    private arm(dir: string) {
        const t = this.timers.get(dir); if (t) window.clearTimeout(t);
        this.timers.set(dir, window.setTimeout(() => { this.timers.delete(dir); this.enqueue(dir); }, 6000));
    }

    private enqueue(dir: string) {
        if (this.queue.includes(dir)) return;
        this.queue.push(dir); void this.drain();
    }

    private async drain() {
        if (this.busy) return; this.busy = true;
        try {
            while (this.queue.length) {
                const d = this.queue.shift() as string;
                if (!(await this.stable(d))) { const n = (this.retries.get(d) || 0) + 1; this.retries.set(d, n); if (n < 40) window.setTimeout(() => this.enqueue(d), 8000); continue; }
                this.retries.delete(d);
                await this.processOne(d, false, true);
            }
        } finally { this.busy = false; }
    }

    /** File sizes unchanged over 1.5 s (copy / sync finished). */
    private async stable(dir: string): Promise<boolean> {
        const a = this.plugin.app.vault.adapter;
        const probe = DATA_EXT.test(dir) ? [dir] : ['fid', 'ser', 'pdata/1/1r'].map((f) => normalizePath(`${dir}/${f}`));
        const size = async () => { let s = 0; for (const p of probe) { const st = await a.stat(p).catch(() => null); if (st) s += st.size; } return s; };
        const s1 = await size(); if (!s1) return !DATA_EXT.test(dir) && (await a.exists(normalizePath(`${dir}/acqus`))) ? false : true;
        await new Promise((r) => window.setTimeout(r, 1500));
        return s1 === (await size());
    }

    private key(p: string) { return normalizePath(p).toLowerCase(); }
    isSeen(p: string) { return this.st.autoSeen.includes(this.key(p)); }
    private async markSeen(p: string) { if (!this.isSeen(p)) { this.st.autoSeen.push(this.key(p)); await this.plugin.saveSettings(); } }

    /** Process one dataset / file. */
    async processOne(path: string, force: boolean, fromWatcher = false): Promise<boolean> {
        const p = this.plugin;
        try {
            const docs = await p.loadDocs(path); let done = 0;
            for (const doc of docs) {
                const ds = doc.originPath || path;
                if (!force && this.isSeen(ds)) continue;
                await this.markSeen(ds);
                if (doc.spec.kind === 'NMR' && doc.spec.stick) continue;   // peak list without a trace
                done++;
                const label = /^\d+$/.test(baseName(ds)) ? `${baseName(dirName(ds) || ds)}/${baseName(ds)}` : baseName(ds);
                const notice = new Notice(`ChemSpec: processing ${label}…`, 0);
                const res = await autoProcess(p.app, p.settings, doc, this.options(), {
                    text: async (f, t) => { await this.ensureDir(dirName(f)); await p.app.vault.adapter.write(f, t); },
                    bin: async (f, b) => { await this.ensureDir(dirName(f)); await p.app.vault.adapter.writeBinary(f, b); },
                }).finally(() => notice.hide());
                const n = new Notice(`✓ ChemSpec: ${label} ${doc.spec.nucleus || ''} — ${res.summary}${res.experiment ? ` · linked to ${res.experiment}` : ''}${res.warnings.length ? ' · ⚠ ' + res.warnings.length + ' warning(s)' : ''}\nClick to open the report.`, 12000);
                const el = (n as unknown as { noticeEl?: HTMLElement }).noticeEl;
                if (el && res.reportPath) { el.addClass('cs-clickable'); el.addEventListener('click', () => void p.app.workspace.openLinkText(res.reportPath!, '', true)); }
                if (fromWatcher && p.settings.autoOpenReport && res.reportPath) await p.app.workspace.openLinkText(res.reportPath, '', 'tab');
            }
            // remember the file itself too, so that rescans skip it
            if (docs.length > 1) await this.markSeen(path);
            if (!done) return false;
            return true;
        } catch (e) {
            new Notice(`ChemSpec auto-processing failed for ${path}: ${e instanceof Error ? e.message : String(e)}`, 10000);
            console.error('ChemSpec auto-processing', path, e);
            return false;
        }
    }

    private async ensureDir(d: string) { if (d && !(await this.plugin.app.vault.adapter.exists(d))) await this.plugin.app.vault.adapter.mkdir(d); }

    /** All datasets (Bruker / Varian experiment folders and data files) below a folder. */
    async datasets(root: string): Promise<string[]> {
        const a = this.plugin.app.vault.adapter; const out: string[] = [];
        const walk = async (d: string, depth: number) => {
            const l = await a.list(d).catch(() => ({ files: [] as string[], folders: [] as string[] }));
            const names = l.files.map(baseName);
            if (names.includes('acqus') || (names.includes('procpar') && names.includes('fid'))) { out.push(d); return; }
            if (this.st.autoFiles) for (const f of l.files) if (DATA_EXT.test(f) && !/_processed/.test(f)) out.push(f);
            if (depth < 6) for (const f of l.folders) if (!/\/(pdata|\.[^/]*)$/.test(f)) await walk(f, depth + 1);
        };
        await walk(normalizePath(root), 0);
        return out;
    }

    /** Remember all existing datasets without processing them (first time auto-processing is enabled). */
    async baseline() {
        for (const f of this.folders()) for (const d of await this.datasets(f)) if (!this.isSeen(d)) this.st.autoSeen.push(this.key(d));
        this.st.autoBaselineDone = true; await this.plugin.saveSettings();
    }

    async scan(force: boolean) {
        if (!this.st.autoBaselineDone && !force) { await this.baseline(); return; }
        for (const f of this.folders()) await this.scanFolder(f, force);
    }

    async scanFolder(folder: string, force: boolean) {
        for (const d of await this.datasets(folder)) if (force || !this.isSeen(d)) this.enqueue(d);
    }

    /** Process everything in the watched folders that has no report yet. */
    async processAll(force: boolean) {
        let n = 0;
        for (const f of this.folders()) for (const d of await this.datasets(f)) { if (await this.processOne(d, force)) n++; }
        new Notice(`ChemSpec: processed ${n} dataset(s).`);
    }
}
