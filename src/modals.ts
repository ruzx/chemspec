// ─────────────────────────────────────────────────────────────
//  Modals: prompt, open-spectrum picker, keyboard help
// ─────────────────────────────────────────────────────────────
import { App, FuzzySuggestModal, Modal, Setting, TAbstractFile, TFile, TFolder } from 'obsidian';
import { ALL_EXT } from './docio';

export function promptModal(app: App, title: string, value: string): Promise<string | null> {
    return new Promise((resolve) => {
        let done = false;
        const m = new (class extends Modal {
            onOpen() {
                this.titleEl.setText(title);
                let v = value;
                const s = new Setting(this.contentEl).addText((t) => {
                    t.setValue(value).onChange((x) => (v = x));
                    t.inputEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); done = true; resolve(v); this.close(); } });
                    window.setTimeout(() => { t.inputEl.focus(); t.inputEl.select(); }, 30);
                });
                s.settingEl.addClass('cs-prompt');
                new Setting(this.contentEl)
                    .addButton((b) => b.setButtonText('Cancel').onClick(() => this.close()))
                    .addButton((b) => b.setButtonText('OK').setCta().onClick(() => { done = true; resolve(v); this.close(); }));
            }
            onClose() { if (!done) resolve(null); this.contentEl.empty(); }
        })(app);
        m.open();
    });
}

/** Is this folder an NMR dataset (or a parent of one)? */
function looksLikeDataset(f: TFolder): boolean {
    const names = f.children.map((c) => c.name);
    if (names.includes('acqus') || (names.includes('procpar') && names.includes('fid'))) return true;
    return f.children.some((c) => c instanceof TFolder && /^\d+$/.test(c.name) && c.children.some((g) => g.name === 'acqus'));
}

export class OpenSpectrumModal extends FuzzySuggestModal<TAbstractFile> {
    constructor(app: App, private onPick: (path: string) => void) {
        super(app);
        this.setPlaceholder('Open spectrum: type to search .jdx, .nmr, .spc, .csv … or a Bruker / Varian folder');
    }
    getItems(): TAbstractFile[] {
        const out: TAbstractFile[] = [];
        const walk = (f: TFolder, depth: number) => {
            for (const c of f.children) {
                if (c instanceof TFile) { if (ALL_EXT.includes(c.extension.toLowerCase())) out.push(c); }
                else if (c instanceof TFolder && depth < 12 && !c.name.startsWith('.')) {
                    if (looksLikeDataset(c)) out.push(c);
                    walk(c, depth + 1);
                }
            }
        };
        walk(this.app.vault.getRoot(), 0);
        return out;
    }
    getItemText(f: TAbstractFile) { return f instanceof TFolder ? `📁 ${f.path}` : f.path; }
    onChooseItem(f: TAbstractFile) { this.onPick(f.path); }
}

export class HelpModal extends Modal {
    onOpen() {
        this.titleEl.setText('ChemSpec – mouse & keyboard');
        const rows: [string, string][] = [
            ['Mouse wheel', 'Vertical scale (amplitude)'],
            ['Ctrl / Shift + wheel', 'Horizontal zoom at cursor'],
            ['Trackpad swipe left/right', 'Pan horizontally'],
            ['Middle-drag', 'Pan (any tool)'],
            ['Double-click', 'Default view'],
            ['Right-click', 'Context menu: delete annotation, set integral, tools'],
            ['Z / P / C', 'Zoom / Pan / Cursor tools'],
            ['K / I / M', 'Peak picking / Integration / Multiplet tools'],
            ['F  ·  H  ·  Backspace', 'Full spectrum · Default view · Previous zoom'],
            ['+ / −', 'Increase / decrease vertical scale'],
            ['← / →', 'Scroll the spectrum'],
            ['Ctrl+Z / Ctrl+Y', 'Undo / Redo'],
            ['Ctrl+S (workspace)', 'Save processed spectrum'],
            ['Phase tool', 'Drag: PH0 · Shift-drag: PH1 · Alt-click: pivot'],
            ['Pinch (touch)', 'Horizontal zoom'],
            ['Embeds', 'Click a plot once to capture the wheel; leaving it releases scrolling'],
        ];
        const t = this.contentEl.createEl('table', { cls: 'cs-table cs-help' });
        for (const [k, v] of rows) { const tr = t.createEl('tr'); tr.createEl('td').createEl('kbd', { text: k }); tr.createEl('td', { text: v }); }
    }
    onClose() { this.contentEl.empty(); }
}

const STRUCT_EXT = ['mol', 'sdf', 'smi', 'smiles', 'chemedit', 'ket', 'mrv', 'cdxml'];

export class StructureFileModal extends FuzzySuggestModal<TFile> {
    constructor(app: App, private onPick: (path: string) => void) { super(app); this.setPlaceholder('Structure file: .mol, .sdf, .smi, .chemedit …'); }
    getItems(): TFile[] {
        const out: TFile[] = [];
        const walk = (f: TFolder) => { for (const c of f.children) { if (c instanceof TFile && STRUCT_EXT.includes(c.extension.toLowerCase())) out.push(c); else if (c instanceof TFolder && !c.name.startsWith('.')) walk(c); } };
        walk(this.app.vault.getRoot()); return out;
    }
    getItemText(f: TFile) { return f.path; }
    onChooseItem(f: TFile) { this.onPick(f.path); }
}
