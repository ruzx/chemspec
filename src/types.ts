// ─────────────────────────────────────────────────────────────
//  ChemSpec – core types
// ─────────────────────────────────────────────────────────────

export type SpecKind = 'NMR' | 'IR' | 'RAMAN' | 'UVVIS' | 'MS' | 'XRD' | 'CV' | 'CHROM' | 'XY';
import type { Mol } from './chem/mol';

export type PlotStyle = 'auto' | 'paper';

export interface ChemSpecSettings {
    canvasHeight: number;
    plotStyle: PlotStyle;
    lineColor: string;
    integralColor: string;
    multipletColor: string;
    peakColor: string;
    lineWidth: number;
    numTicks: number;
    ppmDecimals: number;
    peakDecimals: number;
    showPeakLabels: boolean;
    showIntegrals: boolean;
    showMultiplets: boolean;
    showGrid: boolean;
    showLegend: boolean;
    pdataSubpath: string;
    brukerPreferFid: boolean;
    defaultLB: number;
    defaultZF: number;
    saveFolder: string;
    /** Vault path of the optional 13C environment table (.json or .json.gz). */
    shiftTablePath: string;
    hotkeyPan: string;
    hotkeyZoom: string;
    hotkeyIntegrate: string;
    hotkeyMultiplet: string;
    hotkeyPeak: string;
    defaultNmrRangeMax: number;
    defaultNmrRangeMin: number;
    supportedExtensions: string;   // registered as "open in tab" file types
    embedExtensions: string;       // ![[embed]] interception
    peakSensitivity: number;       // × noise σ
    // automatic processing of new datasets
    autoProcess: boolean;
    autoWatchFolders: string;
    autoOutputFolder: string;
    autoReprocessFid: boolean;
    autoPhase: boolean;
    autoBaseline: boolean;
    autoReference: boolean;
    autoFigure: 'svg' | 'png' | 'both' | 'none';
    autoReport: boolean;
    autoLinkExperiment: boolean;
    autoAppendToExperiment: boolean;
    autoLog: boolean;
    autoFiles: boolean;
    autoOpenReport: boolean;
    autoScanMinutes: number;
    autoSeen: string[];
    autoBaselineDone: boolean;
    settingsVersion: number;
}

/** Raw complex time-domain data (Bruker / Varian FID). */
export interface FidData {
    re: Float64Array;
    im: Float64Array;
    swHz: number;      // spectral width (Hz)
    sfo1: number;      // carrier frequency (MHz)
    sf: number;        // reference frequency (MHz) – ppm = (ν - sf)/sf
    grpdly: number;    // digital filter group delay (points)
    conjugate?: boolean;
}

export interface Spectrum {
    kind: SpecKind;
    title: string;
    source: string;            // vault path or local file name
    format: string;            // human readable source format
    x: Float64Array;
    y: Float64Array;
    yi?: Float64Array;         // imaginary part (enables true phasing)
    fid?: FidData;
    xLabel: string;
    yLabel: string;
    xReversed: boolean;        // true → axis values decrease left→right (NMR, IR)
    stick?: boolean;           // MS centroid data
    peaksDown?: boolean;       // transmittance: peaks are minima
    nucleus?: string;
    solvent?: string;
    sf?: number;               // MHz, NMR only
    meta: [string, string][];
    cycleBreaks?: number[];    // CV segments
    channels?: { name: string; y: Float64Array }[];   // chromatography detectors / traces
}

export interface ProcParams {
    lb: number;        // exponential apodization (Hz)
    zf: number;        // zero-filling factor
    ph0: number;       // deg
    ph1: number;       // deg
    pivot: number;     // ppm (NaN → spectrum centre)
    baseline: number;  // 0 = off, n = polynomial order
    ref: number;       // x-axis shift (ppm, or V for CV)
    cycle: number;     // CV: 0 = all
    channel: number;   // chromatography: active trace
}

export const DEFAULT_PROC: ProcParams = { lb: 0.3, zf: 2, ph0: 0, ph1: 0, pivot: NaN, baseline: 0, ref: 0, cycle: 0, channel: 0 };

export interface Integral { from: number; to: number; }

export interface Multiplet {
    from: number; to: number;
    center: number;
    mult: string;
    J: number[];
    peaks: number[];
}

export interface Mark { x: number; y: number; label: string; }

/** Assignment of a multiplet (¹H), peak (¹³C) or band (IR) to atoms / a group. */
export interface AssignLabel { x: number; atoms: number[]; label: string; pred?: number; kind: 'mult' | 'peak'; }

export interface StructureInfo {
    data: string;              // molfile or SMILES as supplied
    molfile: string | null;    // molfile with 2D coordinates (from ChemEdit or source)
    name?: string;
    pos: { fx: number; fy: number; fw: number };   // inset placement (fractions of plot)
    numbers: boolean;          // show atom numbers
}

export interface Annotations {
    peaks: number[];
    integrals: Integral[];
    multiplets: Multiplet[];
    marks: Mark[];
    assign: AssignLabel[];
    /** normalisation reference: item whose integral equals `value` */
    intRef: { kind: 'int' | 'mult'; index: number; value: number } | null;
}

export const emptyAnnotations = (): Annotations => ({ peaks: [], integrals: [], multiplets: [], marks: [], assign: [], intRef: null });

export interface ViewState { x0: number; x1: number; ys: number; yOff: number; yMin: number; yMax: number; }

export interface DocCache {
    fftKey?: string;
    re?: Float64Array;
    im?: Float64Array;
    x?: Float64Array;
    hilbert?: Float64Array;
}

/** An opened spectrum together with its processing + analysis. */
export interface SpecDoc {
    id: string;
    spec: Spectrum;
    proc: ProcParams;
    ann: Annotations;
    useFid: boolean;
    saveTarget: string;        // where "Save" writes (empty = not saveable)
    originPath: string;        // raw dataset the doc was created from
    view?: ViewState;
    dirty: boolean;
    color?: string;
    structure?: StructureInfo;
    mol?: Mol | null;          // parsed structure (not saved)
    predicted?: boolean;       // simulated / predicted trace
    // computed by processing.processDoc
    px: Float64Array;
    py: Float64Array;
    yMaxAbs: number;
    cache: DocCache;
}

export interface SolventRef { name: string; aliases: string[]; h: number[]; c: number[]; }

export const SOLVENTS: SolventRef[] = [
    { name: 'CDCl₃', aliases: ['cdcl3', 'chloroform'], h: [7.26], c: [77.16] },
    { name: 'DMSO-d₆', aliases: ['dmso'], h: [2.50], c: [39.52] },
    { name: 'CD₃OD', aliases: ['cd3od', 'meod', 'methanol'], h: [3.31], c: [49.00] },
    { name: 'CD₃CN', aliases: ['cd3cn', 'acetonitrile', 'acn'], h: [1.94], c: [118.26, 1.32] },
    { name: 'Acetone-d₆', aliases: ['acetone'], h: [2.05], c: [29.84, 206.26] },
    { name: 'D₂O', aliases: ['d2o', 'h2o+d2o'], h: [4.79], c: [] },
    { name: 'C₆D₆', aliases: ['c6d6', 'benzene'], h: [7.16], c: [128.06] },
    { name: 'CD₂Cl₂', aliases: ['cd2cl2', 'dcm', 'methylene'], h: [5.32], c: [53.84] },
    { name: 'THF-d₈', aliases: ['thf'], h: [3.58, 1.72], c: [67.21, 25.31] },
    { name: 'Toluene-d₈', aliases: ['tol', 'toluene'], h: [2.08], c: [20.43] },
    { name: 'Pyridine-d₅', aliases: ['pyr', 'pyridine'], h: [8.74], c: [150.35] },
    { name: 'TMS', aliases: ['tms'], h: [0], c: [0] },
];

export const KIND_LABEL: Record<SpecKind, string> = {
    NMR: 'NMR', IR: 'IR', RAMAN: 'Raman', UVVIS: 'UV-Vis', MS: 'MS', XRD: 'XRD', CV: 'CV', CHROM: 'LC/GC', XY: 'XY',
};
