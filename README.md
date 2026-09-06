# chemspec

An interactive, offline viewer for NMR, FT-IR, and analytical chemistry spectra directly inside your electronic lab notebook.

## Quick demo:

<img width="800" height="759" alt="ChemSpeck qdemo" src="https://github.com/user-attachments/assets/63ef2ed3-6bb9-4804-acd6-c313f3450138" />

**Bring analytical chemistry to Obsidian..**

ChemSpec is an offline, interactive viewer for NMR, FT-IR, and analytical chemistry spectra inside your electronic lab notebook.

Created to use it alongside **ChemEdit** ELN to process raw analytical data, integrate peaks, and simulate spectra natively in your vault.

### Demo

## Features

* **Native Embeds:** Render `.nmr`, `.jdx`, `.jcamp`, `.csv`, and `.txt` files directly via standard Obsidian embeds (`![[spectrum.jdx]]`)[.
* **NMR Processing:** Load raw Bruker `acqus`/`1r` datasets. Features include integration, multiplet brackets, J-coupling calculations, and peak picking.
* **FT-IR & Cyclic Voltammetry (CV):** Plot standard spectroscopy and electrochemistry trace files directly in your notes.
* **PubNMR Simulation:** Paste ACS NMR strings into a `pubnmr` code block to render a simulated, interactive spectrum.
* **Export & Draft:** Copy ACS multi-proton strings to your clipboard, or export `.svg` publication figures and `.jdx` files from the canvas.
* **Themes:** Spectra automatically adapt to Obsidian's Light/Dark mode[.

---

## Usage

### 1. File Embeds

Drop a spectrum file into your vault and embed it using Obsidian's standard syntax[:

```markdown
![[compound_1.nmr]]
![[ir_spectrum.jcamp]]
![[cv_trace.csv]]
```

### 2. Standalone Workspace

Click the **Activity Icon** in the left ribbon to open the ChemSpec application. Drag and drop raw Bruker folders or files directly into the workspace to process them.

### 3. Spectra Grids

Compare multiple spectra using a code block:

```markdown
```nmr
pdata/1/processed.nmr
reference_spectrum.jdx
```

```

```

### 4. Text-to-Spectrum (PubNMR)

Simulate a spectrum from experimental text:

```markdown
```pubnmr
1H NMR (400 MHz, CDCl3) δ 7.95 (d, J = 8.1 Hz, 2H), 7.42 (d, J = 8.1 Hz, 2H), 2.45 (s, 3H)
```

```

```

---

## Installation

**From Obsidian Community Plugins**

1. Open **Settings → Community plugins**[.
2. Click **Browse** and search for **ChemSpec**[.
3. Click **Install** and then **Enable**[.

**Manual Installation**

1. Download `main.js` and `manifest.json` from the [Releases page](https://www.google.com/search?q=https://github.com/ruzx/chemspec/releases)[.
2. Place them in your vault at `.obsidian/plugins/chemspec/`[.
3. Reload plugins and enable ChemSpec[.

---

## Feedback & Bugs

Found a bug or have a feature request? Please [open an issue on GitHub](https://www.google.com/search?q=https://github.com/ruzx/chemspec/issues)[.

---

## Acknowledgements

ChemSpec was built to complement **ChemEdit**, providing a dedicated Electronic Lab Notebook (ELN) experience in Obsidian[.

Thanks to the open-source cheminformatics community[:

* [nmr-parser](https://github.com/cheminfo/nmr-parser) & [nmr-processing](https://www.google.com/search?q=https://github.com/cheminfo/nmr-processing) by Cheminfo / Zakodium.
* [jcampconverter](https://www.google.com/search?q=https://github.com/cheminfo/jcampconverter) for spectroscopy parsing.

## Related Plugins

| Plugin                                                             | Description                                                                           |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------- |
| **[ChemEdit](https://github.com/ruzx/obsidian-chemedit)**          | Natively draw reactions, calculate stoichiometry, and manage ELN entries.             |
| [Chem](https://github.com/Acylation/obsidian-chem)                 | Render **SMILES** structures locally using SmilesDrawer and RDKit.js                  |
| [LaTeX Suite](https://github.com/artisticat1/obsidian-latex-suite) | Write chemistry equations easily with LaTeX packages such as `mhchem` and `chemfig`[. |
