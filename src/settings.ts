import { App, PluginSettingTab, Setting } from 'obsidian';
import type ChemSpecPlugin from './main';
import { ChemSpecSettings, PlotStyle } from './types';

export const DEFAULT_SETTINGS: ChemSpecSettings & { recentFiles: string[] } = {
    canvasHeight: 460,
    plotStyle: 'auto',
    lineColor: '#14181f',
    integralColor: '#2f7d4f',
    multipletColor: '#1f4e8c',
    peakColor: '#5b6675',
    lineWidth: 1,
    numTicks: 10,
    ppmDecimals: 2,
    peakDecimals: 2,
    showPeakLabels: true,
    showIntegrals: true,
    showMultiplets: true,
    showGrid: false,
    showLegend: true,
    pdataSubpath: 'pdata/1',
    brukerPreferFid: false,
    defaultLB: 0.3,
    defaultZF: 2,
    saveFolder: '',
    nmrDataFolders: '',
    shiftTablePath: 'ChemSpec/chemspec-hose-13c.json.gz',
    hotkeyPan: 'p', hotkeyZoom: 'z', hotkeyIntegrate: 'i', hotkeyMultiplet: 'm', hotkeyPeak: 'k',
    defaultNmrRangeMax: 12.0,
    defaultNmrRangeMin: -1.0,
    supportedExtensions: 'nmr, jdx, jcamp, dx, spc, mnova, nmredata',
    embedExtensions: 'nmr, jdx, jcamp, dx, spc, csv, xy, mnova, nmredata',
    peakSensitivity: 8,
    autoProcess: false, autoWatchFolders: 'NMR', autoOutputFolder: '', autoReprocessFid: false, autoPhase: true, autoBaseline: true, autoReference: true,
    autoFigure: 'svg', autoReport: true, autoLinkExperiment: true, autoAppendToExperiment: false, autoLog: true, autoFiles: false, autoOpenReport: false,
    autoScanMinutes: 3, autoSeen: [], autoBaselineDone: false, settingsVersion: 4,
    recentFiles: [],
};

/** Colour sets that earlier versions shipped as defaults; replaced on update when never changed by the user. */
export const OLD_COLORS = [['#1d4ed8', '#16a34a', '#b45309', '#be123c'], ['#ef4444', '#22c55e', '#3b82f6', '#eab308']];

export class ChemSpecSettingTab extends PluginSettingTab {
    constructor(app: App, private plugin: ChemSpecPlugin) { super(app, plugin); }

    // Required by Obsidian API 1.13.0+ to clear the Search API warning
    public getSettingDefinitions() { return []; }

    display(): void {
        const { containerEl } = this; const s = this.plugin.settings;
        containerEl.empty();
        const save = () => { void this.plugin.saveSettings(); };
        const num = (v: string, d: number) => { const n = parseFloat(v.replace(',', '.')); return isNaN(n) ? d : n; };

        const intro = containerEl.createDiv({ cls: 'setting-item-description cs-settings-intro' });
        intro.createEl('b', { text: 'ChemSpec ' });
        intro.createSpan({ text: 'opens NMR (Bruker fid/1r, Varian, JCAMP-DX), IR/Raman/UV-Vis (JCAMP, SPC, CSV), MS, XRD and CV data. ' });
        intro.createSpan({ text: 'Open the workspace from the ribbon icon or the command “ChemSpec: Open workspace”. Embed files with ' });
        intro.createEl('code', { text: '![[spectrum.jdx]]' });
        intro.createSpan({ text: '. ' });
        const a = intro.createEl('a', { text: 'Report an issue', href: 'https://github.com/ruzx/chemspec/issues' }); a.target = '_blank';

        new Setting(containerEl).setName('Appearance').setHeading();
        new Setting(containerEl).setName('Plot style').setDesc('“Paper” always draws on white like a printed spectrum; “Follow theme” uses your Obsidian colours. Exports are always paper style.')
            .addDropdown((d) => d.addOptions({ auto: 'Follow theme', paper: 'Paper (white)' }).setValue(s.plotStyle).onChange((v) => { s.plotStyle = v as PlotStyle; save(); }));
        const color = (name: string, key: 'lineColor' | 'integralColor' | 'multipletColor' | 'peakColor') =>
            new Setting(containerEl).setName(name).addColorPicker((c) => c.setValue(s[key]).onChange((v) => { s[key] = v; save(); }));
        color('Spectrum line', 'lineColor'); color('Integrals', 'integralColor'); color('Multiplets', 'multipletColor'); color('Peak labels', 'peakColor');
        new Setting(containerEl).setName('Line width').addSlider((sl) => sl.setLimits(0.5, 3, 0.1).setValue(s.lineWidth).onChange((v) => { s.lineWidth = v; save(); }));
        new Setting(containerEl).setName('Embed height (px)').addText((t) => t.setValue(String(s.canvasHeight)).onChange((v) => { s.canvasHeight = Math.max(200, num(v, 460)); save(); }));
        new Setting(containerEl).setName('Peak label decimals').addSlider((sl) => sl.setLimits(0, 4, 1).setValue(s.peakDecimals).onChange((v) => { s.peakDecimals = v; save(); }));
        const tog = (name: string, key: 'showPeakLabels' | 'showIntegrals' | 'showMultiplets' | 'showGrid' | 'showLegend') =>
            new Setting(containerEl).setName(name).addToggle((t) => t.setValue(s[key]).onChange((v) => { s[key] = v; save(); }));
        tog('Show peak labels', 'showPeakLabels'); tog('Show integrals', 'showIntegrals'); tog('Show multiplets', 'showMultiplets'); tog('Show grid', 'showGrid'); tog('Show legend for overlays', 'showLegend');

        new Setting(containerEl).setName('NMR').setHeading();
        new Setting(containerEl).setName('Default ¹H range (left, ppm)').addText((t) => t.setValue(String(s.defaultNmrRangeMax)).onChange((v) => { s.defaultNmrRangeMax = num(v, 12); save(); }));
        new Setting(containerEl).setName('Default ¹H range (right, ppm)').addText((t) => t.setValue(String(s.defaultNmrRangeMin)).onChange((v) => { s.defaultNmrRangeMin = num(v, -1); save(); }));
        new Setting(containerEl).setName('Bruker processed data folder').setDesc('Relative to the experiment folder.').addText((t) => t.setValue(s.pdataSubpath).onChange((v) => { s.pdataSubpath = v; save(); }));
        new Setting(containerEl).setName('Process Bruker data from the raw FID').setDesc('Off: use TopSpin’s processed spectrum (1r/1i) when present. On: always Fourier-transform the FID in ChemSpec.')
            .addToggle((t) => t.setValue(s.brukerPreferFid).onChange((v) => { s.brukerPreferFid = v; save(); }));
        new Setting(containerEl).setName('NMR data folders').setDesc('Where the original Bruker data behind .mnova documents are kept, one folder per line: a vault folder, a disk folder or a network share, for example D:/NMR or //server/share/nmr. ChemSpec only reads there (desktop app). A share named inside a .mnova document is opened only if it is listed here.')
            .addTextArea((t) => { t.setPlaceholder('D:/NMR').setValue(s.nmrDataFolders).onChange((v) => { s.nmrDataFolders = v; save(); }); t.inputEl.rows = 3; });
        new Setting(containerEl).setName('Default line broadening (Hz)').addText((t) => t.setValue(String(s.defaultLB)).onChange((v) => { s.defaultLB = num(v, 0.3); save(); }));
        new Setting(containerEl).setName('Default zero filling').addDropdown((d) => d.addOptions({ '1': 'None', '2': '×2', '4': '×4', '8': '×8' }).setValue(String(s.defaultZF)).onChange((v) => { s.defaultZF = parseInt(v); save(); }));
        new Setting(containerEl).setName('Auto peak picking sensitivity').setDesc('Threshold in multiples of the noise level (lower = more peaks).')
            .addSlider((sl) => sl.setLimits(3, 30, 1).setValue(s.peakSensitivity).onChange((v) => { s.peakSensitivity = v; save(); }));
        new Setting(containerEl).setName('Save folder').setDesc('Where processed .nmr files are written. Empty = next to the original data.')
            .addText((t) => t.setValue(s.saveFolder).onChange((v) => { s.saveFolder = v; save(); }));

        new Setting(containerEl).setName('Prediction').setHeading();
        const tableInfo = this.plugin.shiftTableInfo();
        new Setting(containerEl).setName('13C shift table').setDesc(`Optional table built from nmrshiftdb2 data (download chemspec-hose-13c.json.gz from the ChemSpec releases page; put it at this path or in the plugin's own folder). With it, 13C prediction uses matching atom environments; without it, increment rules. ${tableInfo}`)
            .addText((t) => t.setPlaceholder('ChemSpec/chemspec-hose-13c.json.gz').setValue(s.shiftTablePath).onChange((v) => { s.shiftTablePath = v.trim(); save(); }))
            .addButton((b) => b.setButtonText('Load').onClick(async () => { await this.plugin.loadShiftTable(true); this.display(); }));

        new Setting(containerEl).setName('Files').setHeading();
        new Setting(containerEl).setName('Open these extensions in ChemSpec').setDesc('Clicking such a file in the explorer opens the viewer. Reload the plugin to apply.')
            .addText((t) => t.setValue(s.supportedExtensions).onChange((v) => { s.supportedExtensions = v; save(); }));
        new Setting(containerEl).setName('Render these extensions as embeds').setDesc('![[file]] embeds with these extensions are replaced by an interactive plot.')
            .addText((t) => t.setValue(s.embedExtensions).onChange((v) => { s.embedExtensions = v; save(); }));

        new Setting(containerEl).setName('Automatic processing').setHeading();
        containerEl.createDiv({ cls: 'setting-item-description cs-settings-intro', text: 'When a new Bruker / Varian experiment folder appears in a watched folder (copied from the spectrometer, synced, or moved into the vault), ChemSpec processes it once the copy is complete: phase, baseline, solvent referencing, peak picking, multiplet analysis and integration, structure check against the experiment note, then saves the .nmr file, a figure, a report note and a line in “NMR log”. Datasets already in the vault when you switch this on are left alone – use the command “Process all datasets in watched folders” for those.' });
        new Setting(containerEl).setName('Auto-process new datasets').addToggle((t) => t.setValue(s.autoProcess).onChange(async (v) => { s.autoProcess = v; await this.plugin.saveSettings(); if (v && !s.autoBaselineDone) await this.plugin.watcher.baseline(); }));
        new Setting(containerEl).setName('Watched folders').setDesc('Comma-separated vault folders, e.g. NMR, Spectrometer/inbox').addText((t) => t.setValue(s.autoWatchFolders).onChange((v) => { s.autoWatchFolders = v; save(); }));
        new Setting(containerEl).setName('Output folder').setDesc('Where reports and figures go. Empty = the save folder above (or next to the data).').addText((t) => t.setValue(s.autoOutputFolder).onChange((v) => { s.autoOutputFolder = v; save(); }));
        new Setting(containerEl).setName('Figure').addDropdown((d) => d.addOptions({ svg: 'SVG (vector)', png: 'PNG', both: 'SVG + PNG', none: 'None' }).setValue(s.autoFigure).onChange((v) => { s.autoFigure = v as typeof s.autoFigure; save(); }));
        const at = (name: string, desc: string, key: 'autoReport' | 'autoReprocessFid' | 'autoPhase' | 'autoBaseline' | 'autoReference' | 'autoLinkExperiment' | 'autoAppendToExperiment' | 'autoLog' | 'autoFiles' | 'autoOpenReport') =>
            new Setting(containerEl).setName(name).setDesc(desc).addToggle((t) => t.setValue(s[key]).onChange((v) => { s[key] = v; save(); }));
        at('Report note', 'Markdown note with the ACS report, signal table, structure check and an interactive spectrum.', 'autoReport');
        at('Reprocess from the FID', 'Off: use TopSpin’s processed spectrum when present. On: Fourier-transform and auto-phase the raw FID.', 'autoReprocessFid');
        at('Auto phase (FID data)', '', 'autoPhase');
        at('Baseline correction', 'Polynomial (order 3).', 'autoBaseline');
        at('Reference to solvent', 'Uses the solvent from the acquisition parameters.', 'autoReference');
        at('Link experiment note', 'Finds the note named after the sample code (folder “EXP-012-…” → note “EXP-012”), takes the product structure from its ```eln / ```smiles block and checks the spectrum against it.', 'autoLinkExperiment');
        at('Append result to the experiment note', 'Adds the report line and figure at the end of that note.', 'autoAppendToExperiment');
        at('NMR log', 'Keeps a table of all processed spectra in “NMR log.md”.', 'autoLog');
        at('Also process JCAMP / Mnova / NMReDATA files', 'Not only spectrometer folders.', 'autoFiles');
        at('Open the report when done', '', 'autoOpenReport');
        new Setting(containerEl).setName('Rescan interval (minutes)').setDesc('Safety net for files that arrive without a vault event (e.g. synced while Obsidian was closed). Reload to apply.').addSlider((sl) => sl.setLimits(1, 30, 1).setValue(s.autoScanMinutes).onChange((v) => { s.autoScanMinutes = v; save(); }));
        new Setting(containerEl).setName('Forget processed datasets').setDesc(`${s.autoSeen.length} dataset(s) remembered as already processed / pre-existing.`).addButton((b) => b.setButtonText('Reset').onClick(async () => { s.autoSeen = []; s.autoBaselineDone = false; await this.plugin.saveSettings(); this.display(); }));

        new Setting(containerEl).setName('Hotkeys (hover a plot)').setHeading();
        const hk = (name: string, key: 'hotkeyPan' | 'hotkeyZoom' | 'hotkeyIntegrate' | 'hotkeyMultiplet' | 'hotkeyPeak') =>
            new Setting(containerEl).setName(name).addText((t) => t.setValue(s[key]).onChange((v) => { s[key] = v.toLowerCase().substring(0, 1); save(); }));
        hk('Pan', 'hotkeyPan'); hk('Zoom', 'hotkeyZoom'); hk('Integrate', 'hotkeyIntegrate'); hk('Multiplet', 'hotkeyMultiplet'); hk('Peak picking', 'hotkeyPeak');
    }
}
