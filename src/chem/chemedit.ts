// ─────────────────────────────────────────────────────────────
//  Bridge to the ChemEdit (Universal) plugin: structure editor,
//  format conversion and 2D coordinates. Everything degrades
//  gracefully when ChemEdit is not installed.
// ─────────────────────────────────────────────────────────────
type SaveCb = (data: string, isFile: boolean, format?: string) => void;
interface ChemEditAPI {
    version: string;
    openEditor: (initialData: string, format: string, onSave: SaveCb) => void;
    renderStructure?: (data: string, w: number, h: number) => Promise<HTMLElement | null>;
    ketcher?: { convertFormat: (data: string, out: string) => Promise<string> };
    data?: { getProperties: (s: string) => { mw: number; formula: string; exactMass: number } | null };
}

export function chemEdit(): ChemEditAPI | null {
    const w = window as unknown as { ChemEditAPI?: ChemEditAPI };
    return w.ChemEditAPI && typeof w.ChemEditAPI.openEditor === 'function' ? w.ChemEditAPI : null;
}

/** Molfile with ChemEdit's 2D layout (null if ChemEdit unavailable or conversion fails). */
export async function toMolfile(data: string): Promise<string | null> {
    const api = chemEdit(); if (!api?.ketcher?.convertFormat) return null;
    try { const mol = await api.ketcher.convertFormat(data, 'mol'); return /V2000|V3000/.test(mol) ? mol : null; } catch { return null; }
}

export async function toSmiles(data: string): Promise<string | null> {
    const api = chemEdit(); if (!api?.ketcher?.convertFormat) return null;
    try { return (await api.ketcher.convertFormat(data, 'smiles')).trim() || null; } catch { return null; }
}

/** Open ChemEdit's editor; resolves with a molfile, or null if ChemEdit is missing. Never resolves on cancel. */
export function editStructure(initial: string): Promise<string> | null {
    const api = chemEdit(); if (!api) return null;
    return new Promise((resolve) => api.openEditor(initial || '', 'mol', (data) => resolve(data)));
}
