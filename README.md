# ChemSpec


An offline spectroscopy **workspace** for Obsidian: open, process, analyse and report NMR, IR, Raman, UV-Vis, MS, XRD and cyclic-voltammetry data inside your electronic lab notebook. Works on desktop and mobile. Built to be used alongside [ChemEdit](https://github.com/ruzx/obsidian-chemedit).

![Workspace](docs/workspace-nmr.png)

## Features

**Workspace.** One toolbar, a list of open spectra and one side panel with four tabs (Signals, Process, Structure, Info). **Analyse** does the usual steps in one click: reference, find the signals, measure couplings and count protons. Open several spectra, stack or superimpose them, undo and redo every edit.

![Stacked spectra](docs/workspace-overlay.png)

**Files with several spectra.** A JCAMP-DX file or `.mnova` document with several spectra opens completely, as a stack. In a note, `![[file.jdx]]` shows all of them with a picker and `![[file.jdx#2]]` shows only the second.

**MestReNova documents, view only.** ChemSpec never edits or writes `.mnova`. It reads the acquisition parameters, the peak list and the location of the original data, and then draws the spectrum from your own Bruker folder. If that folder cannot be reached, the stored peak list is shown as sticks. Add your data folder under Settings ▸ NMR data folders. The packed trace inside the document is not decoded. ChemSpec is not affiliated with or endorsed by Mestrelab Research.

**NMR processing.** Bruker raw FID (Fourier transform, apodisation, zero filling, digital-filter correction) or processed 1r/1i; phase correction (PH0/PH1, automatic ACME, mouse phasing); polynomial baseline; automatic referencing to TMS or the residual solvent signal. If no signal is clear enough, the axis is left as recorded.

**Analysis.** Automatic peak picking, integration and multiplet analysis (s, d, t, q, p, hept, dd, dt, td, ddd) with *J* values, editable tables and a one-click ACS-style report line. CV: E<sub>pa</sub>/E<sub>pc</sub>, E<sub>½</sub>, ΔE<sub>p</sub>, Fc⁺/Fc referencing.

**Structures, prediction and assignment.** Attach a structure (paste SMILES or molfile, load a file, or draw it in ChemEdit); it is drawn in the plot with atom numbers and linked highlighting. Built-in ¹H and ¹³C shift prediction, predicted overlays, and automatic assignment of signals to atoms as a quick structure check. IR bands are labelled from functional groups.

![Structure-based assignment](docs/structure-1h.png)

**Better ¹³C prediction (optional).** Download `chemspec-hose-13c.json.gz` from the [Releases](https://github.com/ruzx/chemspec/releases) page and put it in the plugin folder (`<vault>/.obsidian/plugins/chemspec/`) or at the path set in Settings ▸ Prediction. ¹³C shifts are then predicted from matching atom environments (HOSE-style codes, Bremser 1978) in nmrshiftdb2 data, with increment rules for anything not found. On 6,374 held-out molecules the mean error was 2.6 ppm (median 1.0 ppm), against 5.5 ppm (median 3.3 ppm) for increment rules alone. The table is derived from [nmrshiftdb2](https://nmrshiftdb.nmr.uni-koeln.de) and keeps its open data licence; the plugin code stays MIT.

**Automatic processing.** Watch vault folders: when a new Bruker or Varian experiment folder arrives, ChemSpec processes it (phase, baseline, referencing, peaks, multiplets, integrals), checks it against the structure in the matching experiment note, and saves the `.nmr` file, a figure, a report note and a line in an NMR log.

**Other tools.** Chromatograms (HPLC, GC, LC-MS CSV) with peak integration and area % table; HRMS check with isotope pattern and a copy-ready "calcd / found" line; TLC plates.

**Export.** SVG, PNG (300 dpi), CSV, JCAMP-DX, peak-list CSV, or save the figure into the vault.

| Technique | Formats |
| --- | --- |
| NMR | Bruker folders, Varian/Agilent VnmrJ (beta), JCAMP-DX (incl. compressed, NTUPLES and several spectra per file), NMReDATA, `.mnova` (view only, see above), ChemSpec `.nmr` |
| IR / Raman / UV-Vis / XRD | JCAMP-DX, Thermo Galactic `.spc`, CSV/TSV/TXT/XY |
| MS | JCAMP peak table, CSV |
| CV | CH Instruments, Metrohm Nova, generic delimited exports |

## Usage

Click the ribbon icon or run **ChemSpec: Open workspace**, then **Open** (`Ctrl/Cmd+O`), drag files in, or right-click a file or folder → **Open in ChemSpec**.

Embed a spectrum as an interactive card: `![[compound_1.nmr]]`, `![[ir.jdx]]`, `![[cv.csv]]`.

Code blocks:

````markdown
```nmr
Lab/NMR/EXP-012/10
smiles: CCOC(=O)c1ccc(C)cc1
assign: yes
predict: yes
```

```predict-nmr
CCOC(=O)c1ccc(C)cc1
nucleus: 13C
```

```pubnmr
1H NMR (400 MHz, CDCl3) δ 7.95 (d, J = 8.1 Hz, 2H), 4.36 (q, J = 7.1 Hz, 2H), 1.38 (t, J = 7.1 Hz, 3H)
```
````

Also available: `predict-ir`, `predict-ms`, `hrms` and `tlc` blocks.

Keys: `Z` `P` `C` zoom · pan · cursor; `K` `I` `M` peaks · integrals · multiplets; `F` full spectrum; `Ctrl+Z` `Ctrl+Y` `Ctrl+S` undo · redo · save. Phase tool: drag = PH0, Shift-drag = PH1.

## Install

**Community plugins:** Settings → Community plugins → Browse → *ChemSpec*.

**Manual:** download `main.js`, `manifest.json` and `styles.css` from [Releases](https://github.com/ruzx/chemspec/releases) into `<vault>/.obsidian/plugins/chemspec/`.

**Build:** `npm ci && npm run build`

## Files outside the vault

On desktop, ChemSpec can read (never write) NMR data outside the vault: the original Bruker folder recorded in an `.mnova` document you open, and the folders you list under Settings ▸ NMR data folders. A network location recorded in a document is only contacted when you have allowed it. Nothing is sent anywhere.

## Citing

If ChemSpec helps your work, please cite it using the DOI above or the [CITATION.cff](CITATION.cff) file.

## Feedback

[Open an issue on GitHub](https://github.com/ruzx/chemspec/issues). Thanks to [Cheminfo](https://github.com/cheminfo) and [nmrglue](https://github.com/jjhelmus/nmrglue) for documenting vendor formats.

MIT licence.



[![DOI](https://zenodo.org/badge/DOI/10.5281/zenodo.PENDING.svg)](https://doi.org/10.5281/zenodo.PENDING)
