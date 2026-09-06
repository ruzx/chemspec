import { App, Menu, Notice, MenuItem } from 'obsidian';
import { SpecData, SavedState, ChemSpecSettings, UserMultiplet, UserIntegral, SOLVENT_PEAKS } from './types';

export function renderIR(container: HTMLElement, data: SpecData, settings: ChemSpecSettings) {
    const xs = data.xs || new Float64Array(); const ys = data.ys || new Float64Array();
    const npoints = data.npoints || 0; const title = data.title || "";
    
    let viewMaxX = Math.max(xs[0], xs[npoints-1]); let viewMinX = Math.min(xs[0], xs[npoints-1]); 
    let initialMaxY = -Infinity, initialMinY = Infinity;
    for (let i = 0; i < ys.length; i++) {
        if (ys[i] > initialMaxY) initialMaxY = ys[i]; if (ys[i] < initialMinY) initialMinY = ys[i];
    }
    let viewMaxY = data.maxInt || initialMaxY; let viewMinY = data.minInt || initialMinY;

    const header = container.createDiv();
    const titleSpan = header.createSpan();
    header.setCssStyles({ padding: "8px 14px", background: "var(--background-secondary)", borderBottom: "1px solid var(--background-modifier-border)", fontSize: "0.85em", display: "flex", flexWrap: "wrap", justifyContent: "space-between", gap: "8px" });
    
    titleSpan.empty();
    titleSpan.createSpan({ text: "FT-IR SPECTRUM" }).setCssStyles({ fontWeight: "600", color: "var(--text-accent)" });
    titleSpan.createSpan({ text: " | " }).setCssStyles({ color: "var(--text-muted)" });
    titleSpan.createSpan({ text: title });
    
    const toolsContainer = header.createDiv(); toolsContainer.setCssStyles({ display: "flex", gap: "4px", flexWrap: "wrap" });
    const resetBtn = toolsContainer.createEl("button", { text: "Reset View" }); resetBtn.setCssStyles({ padding: "4px 8px", fontSize: "0.8em", borderRadius: "4px" });

    const canvasContainer = container.createDiv(); canvasContainer.setCssStyles({ flexGrow: "1", position: "relative", cursor: "grab", touchAction: "none" });
    const canvas = canvasContainer.createEl("canvas"); canvas.setCssStyles({ width: "100%", height: "100%", display: "block" });

    const draw = () => {
        const rect = canvasContainer.getBoundingClientRect(); if (rect.width === 0 || rect.height === 0) return; 
        canvas.width = rect.width * window.devicePixelRatio; canvas.height = rect.height * window.devicePixelRatio;
        const ctx = canvas.getContext("2d"); if (!ctx) return;
        ctx.scale(window.devicePixelRatio, window.devicePixelRatio);
        
        const w = rect.width; const h = rect.height; const padBottom = 25; const padTop = 15;
        ctx.clearRect(0, 0, w, h);

        ctx.beginPath(); ctx.moveTo(0, h - padBottom); ctx.lineTo(w, h - padBottom);
        ctx.strokeStyle = "var(--background-modifier-border)"; ctx.lineWidth = 1.5; ctx.stroke();

        ctx.beginPath(); ctx.strokeStyle = settings.lineColor; ctx.lineWidth = settings.lineWidth; ctx.lineJoin = "round";

        const getX = (val: number) => ((viewMaxX - val) / (viewMaxX - viewMinX)) * w;
        const getY = (val: number) => h - padBottom - ((val - viewMinY) / (viewMaxY - viewMinY)) * (h - padBottom - padTop);

        let started = false; const step = Math.max(1, Math.floor(npoints / (w * 4)));
        for (let i = 0; i < npoints; i+=step) {
            const x = getX(xs[i]); const y = getY(ys[i]);
            if (x < -20 || x > w + 20) continue;
            if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
        }
        ctx.stroke();

        ctx.fillStyle = "var(--text-normal)"; ctx.font = "11px sans-serif"; ctx.textAlign = "center";
        const ticks = 8;
        for (let i = 0; i < ticks; i++) {
            const fraction = i / (ticks - 1); const xPos = fraction * w;
            const currentWn = viewMaxX - fraction * (viewMaxX - viewMinX);
            ctx.beginPath(); ctx.moveTo(xPos, h - padBottom); ctx.lineTo(xPos, h - padBottom + 6);
            ctx.strokeStyle = "var(--text-muted)"; ctx.stroke();
            ctx.fillText(currentWn.toFixed(0), xPos, h - padBottom + 20);
        }
    };

    resetBtn.onclick = () => { viewMaxX = Math.max(xs[0], xs[npoints-1]); viewMinX = Math.min(xs[0], xs[npoints-1]); window.requestAnimationFrame(draw); };

    let isDragging = false; let dragStartX = 0; let dragStartMax = 0; let dragStartMin = 0;
    canvasContainer.addEventListener("pointerdown", (e) => {
        canvasContainer.setPointerCapture(e.pointerId); isDragging = true; dragStartX = e.clientX; 
        dragStartMax = viewMaxX; dragStartMin = viewMinX; canvasContainer.setCssStyles({ cursor: "grabbing" });
    });
    canvasContainer.addEventListener("pointermove", (e) => {
        if (isDragging) {
            const deltaX = e.clientX - dragStartX; const range = dragStartMax - dragStartMin;
            const shift = (deltaX / canvasContainer.getBoundingClientRect().width) * range;
            viewMaxX = dragStartMax + shift; viewMinX = dragStartMin + shift; window.requestAnimationFrame(draw);
        }
    });
    canvasContainer.addEventListener("pointerup", (e) => { canvasContainer.releasePointerCapture(e.pointerId); isDragging = false; canvasContainer.setCssStyles({ cursor: "grab" }); });
    canvasContainer.addEventListener("wheel", (e) => {
        e.preventDefault(); const rect = canvasContainer.getBoundingClientRect(); const mouseX = e.clientX - rect.left;
        const zoomFactor = (e.deltaY < 0) ? 0.8 : 1.25; const mouseWn = viewMaxX - (mouseX / rect.width) * (viewMaxX - viewMinX);
        const range = (viewMaxX - viewMinX) * zoomFactor; viewMaxX = mouseWn + (mouseX / rect.width) * range; viewMinX = viewMaxX - range;
        window.requestAnimationFrame(draw);
    });
    canvasContainer.addEventListener("dblclick", () => { viewMaxX = Math.max(xs[0], xs[npoints-1]); viewMinX = Math.min(xs[0], xs[npoints-1]); window.requestAnimationFrame(draw); });

    const resizeObserver = new ResizeObserver(() => window.requestAnimationFrame(draw)); resizeObserver.observe(canvasContainer);
    window.setTimeout(draw, 100);
}

export function renderCV(container: HTMLElement, data: SpecData, settings: ChemSpecSettings) {
    const rawXs = data.xs || new Float64Array();
    const rawYs = data.ys || new Float64Array();
    const npoints = data.npoints || 0;
    const title = data.title || "";
    const cycleBreaks = data.cycleBreaks || [0, npoints];
    const numCycles = Math.max(1, Math.floor((cycleBreaks.length - 1) / 2));
    
    let selectedCycle = 0; // 0 = All
    let fcShift = 0.0;
    let detectedPeaks: {x: number, y: number, type: string}[] = [];
    
    let currentXs = new Float64Array(); let currentYs = new Float64Array();
    let viewMinX = 0, viewMaxX = 0, viewMinY = 0, viewMaxY = 0;
    let dStartMinX = 0, dStartMaxX = 0, dStartMinY = 0, dStartMaxY = 0;
    let currentScale = 1e6; let currentUnit = "µA";

    const header = container.createDiv();
    header.setCssStyles({ padding: "8px 14px", background: "var(--background-secondary)", borderBottom: "1px solid var(--background-modifier-border)", fontSize: "0.85em", display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: "10px" });
    
    const titleSpan = header.createSpan();
    titleSpan.createSpan({ text: "CYCLIC VOLTAMMOGRAM" }).setCssStyles({ fontWeight: "600", color: "var(--text-accent)" });
    titleSpan.createSpan({ text: " | " }).setCssStyles({ color: "var(--text-muted)" });
    titleSpan.createSpan({ text: title });
    
    const toolsContainer = header.createDiv();
    toolsContainer.setCssStyles({ display: "flex", alignItems: "center", gap: "4px", flexWrap: "wrap" });
    
    if (numCycles > 1) {
        const cycleLabel = toolsContainer.createSpan({ text: "Cycle:" });
        cycleLabel.setCssStyles({ color: "var(--text-muted)", fontSize: "0.9em" });
        const cycleSelect = toolsContainer.createEl("select");
        cycleSelect.setCssStyles({ fontSize: "0.85em", padding: "2px", background: "var(--background-primary)", border: "1px solid var(--background-modifier-border)", borderRadius: "4px" });
        cycleSelect.createEl("option", { text: "All Cycles", value: "0" });
        for (let i = 1; i <= numCycles; i++) cycleSelect.createEl("option", { text: `${i}`, value: i.toString() });
        cycleSelect.onchange = () => { selectedCycle = parseInt(cycleSelect.value); detectedPeaks = []; updateViewData(); };
    }

    const shiftLabel = toolsContainer.createSpan({ text: "Shift (V):" });
    shiftLabel.setCssStyles({ color: "var(--text-muted)", fontSize: "0.9em", marginLeft: "4px" });
    const shiftInput = toolsContainer.createEl("input", { type: "number", value: "0" });
    shiftInput.setCssStyles({ width: "60px", fontSize: "0.85em", padding: "2px 4px", background: "var(--background-primary)", border: "1px solid var(--background-modifier-border)", borderRadius: "4px" });
    shiftInput.step = "0.01";
    shiftInput.onchange = () => { fcShift = parseFloat(shiftInput.value) || 0; updateViewData(); };

    // Smart Local Extrema Finder
    const findTruePeaks = () => {
        let startIdx = 0, endIdx = npoints;
        if (selectedCycle > 0 && selectedCycle <= numCycles) {
            startIdx = cycleBreaks[(selectedCycle - 1) * 2]; endIdx = cycleBreaks[(selectedCycle - 1) * 2 + 2] || npoints;
        }
        const segXs = rawXs.slice(startIdx, endIdx);
        const segYs = rawYs.slice(startIdx, endIdx);
        const len = segXs.length;

        if (len < 10) return null;

        // Smooth data slightly to prevent noise spikes
        const smoothYs = new Float64Array(len);
        for(let i=0; i<len; i++) {
            let sum = 0, count = 0;
            for(let j=Math.max(0, i-2); j<=Math.min(len-1, i+2); j++) { sum += segYs[j]; count++; }
            smoothYs[i] = sum / count;
        }

        let maxLocalI = -Infinity, minLocalI = Infinity;
        let epa = segXs[0], epc = segXs[0];
        
        // Ignore the first and last 5% of the sweep where solvent limits/capacitive spikes occur
        const margin = Math.floor(len * 0.05); 

        for(let i = margin; i < len - margin; i++) {
            // Local Max (Oxidation)
            if (smoothYs[i] > smoothYs[i-1] && smoothYs[i] > smoothYs[i+1] && smoothYs[i] > maxLocalI) {
                maxLocalI = smoothYs[i]; epa = segXs[i];
            }
            // Local Min (Reduction)
            if (smoothYs[i] < smoothYs[i-1] && smoothYs[i] < smoothYs[i+1] && smoothYs[i] < minLocalI) {
                minLocalI = smoothYs[i]; epc = segXs[i];
            }
        }

        // Fallbacks if no true local peak exists (e.g. purely resistive/capacitive scan)
        if (maxLocalI === -Infinity) {
            for(let i=margin; i<len-margin; i++) { if(smoothYs[i] > maxLocalI) { maxLocalI = smoothYs[i]; epa = segXs[i]; } }
        }
        if (minLocalI === Infinity) {
            for(let i=margin; i<len-margin; i++) { if(smoothYs[i] < minLocalI) { minLocalI = smoothYs[i]; epc = segXs[i]; } }
        }

        return { epa, epc, maxI: maxLocalI, minI: minLocalI };
    };

    const peakBtn = toolsContainer.createEl("button", { text: "Find Peaks", title: "Auto-detect true E_pa and E_pc" });
    peakBtn.setCssStyles({ padding: "4px 8px", fontSize: "0.8em", borderRadius: "4px", background: "transparent", border: "1px solid var(--background-modifier-border)" });
    peakBtn.onclick = () => {
        const peaks = findTruePeaks();
        if (!peaks) { new Notice("Not enough data to find peaks."); return; }
        
        // We do not apply shift to the displayed labels here (so it shows raw applied potential relative to current shift axis)
        detectedPeaks = [ { x: peaks.epa - fcShift, y: peaks.maxI, type: 'Epa' }, { x: peaks.epc - fcShift, y: peaks.minI, type: 'Epc' } ];
        window.requestAnimationFrame(draw);
    };

    const calcBtn = toolsContainer.createEl("button", { text: "Auto Fc Calc", title: "Calculate true E1/2 and apply shift" });
    calcBtn.setCssStyles({ padding: "4px 8px", fontSize: "0.8em", borderRadius: "4px", background: "var(--interactive-accent)", color: "var(--text-on-accent)" });
    calcBtn.onclick = () => {
        const peaks = findTruePeaks();
        if (!peaks) { new Notice("Not enough data to calculate Fc shift."); return; }
        
        const eHalf = (peaks.epa + peaks.epc) / 2.0; 
        const deltaE = Math.abs(peaks.epa - peaks.epc) * 1000.0;
        
        fcShift = eHalf; 
        shiftInput.value = fcShift.toFixed(4);
        detectedPeaks = []; 
        updateViewData();
        new Notice(`Ferrocene Shift (E1/2): ${fcShift.toFixed(4)} V\nΔE: ${deltaE.toFixed(1)} mV`);
    };

    const resetBtn = toolsContainer.createEl("button", { text: "Reset View" });
    resetBtn.setCssStyles({ padding: "4px 8px", fontSize: "0.8em", borderRadius: "4px" });

    const canvasContainer = container.createDiv();
    canvasContainer.setCssStyles({ flexGrow: "1", position: "relative", cursor: "grab", minHeight: "300px", touchAction: "none" });
    const canvas = canvasContainer.createEl("canvas");
    canvas.setCssStyles({ width: "100%", height: "100%", display: "block" });

    const updateViewData = () => {
        let startIdx = 0; let endIdx = npoints;
        if (selectedCycle > 0 && selectedCycle <= numCycles) {
            const startSeg = (selectedCycle - 1) * 2; const endSeg = startSeg + 2;
            startIdx = cycleBreaks[startSeg]; endIdx = endSeg < cycleBreaks.length ? cycleBreaks[endSeg] : npoints;
        }

        const len = endIdx - startIdx;
        currentXs = new Float64Array(len); currentYs = new Float64Array(len);
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity; let maxAbsI = 0;

        for (let i = 0; i < len; i++) {
            const x = rawXs[startIdx + i] - fcShift; const y = rawYs[startIdx + i];
            currentXs[i] = x; currentYs[i] = y;
            if (Math.abs(y) > maxAbsI) maxAbsI = Math.abs(y);
        }

        if (maxAbsI < 0.002) { currentScale = 1e6; currentUnit = "µA"; } else { currentScale = 1e3; currentUnit = "mA"; }

        for (let i = 0; i < len; i++) {
            const sx = currentXs[i]; const sy = currentYs[i] * currentScale;
            if (sx > maxX) maxX = sx; if (sx < minX) minX = sx;
            if (sy > maxY) maxY = sy; if (sy < minY) minY = sy;
        }

        const xPad = (maxX - minX) * 0.05 || 0.1; const yPad = (maxY - minY) * 0.05 || 0.1;
        viewMinX = minX - xPad; viewMaxX = maxX + xPad; viewMinY = minY - yPad; viewMaxY = maxY + yPad;
        window.requestAnimationFrame(draw);
    };

    const draw = () => {
        const rect = canvasContainer.getBoundingClientRect(); if (rect.width === 0 || rect.height === 0) return; 
        canvas.width = rect.width * window.devicePixelRatio; canvas.height = rect.height * window.devicePixelRatio;
        const ctx = canvas.getContext("2d"); if (!ctx) return;
        ctx.scale(window.devicePixelRatio, window.devicePixelRatio);
        
        const w = rect.width; const h = rect.height; 
        const padLeft = 65, padRight = 25, padBottom = 50, padTop = 20;
        const plotW = w - padLeft - padRight;
        const plotH = h - padTop - padBottom;

        ctx.clearRect(0, 0, w, h);

        const getX = (val: number) => padLeft + ((val - viewMinX) / (viewMaxX - viewMinX)) * plotW;
        const getY = (val: number) => h - padBottom - ((val - viewMinY) / (viewMaxY - viewMinY)) * plotH;

        // JACS Style Bounding Box
        ctx.beginPath(); ctx.strokeStyle = "var(--text-normal)"; ctx.lineWidth = 1.5;
        ctx.strokeRect(padLeft, padTop, plotW, plotH);

        // Zero Lines
        if (0 >= viewMinX && 0 <= viewMaxX) {
            ctx.beginPath(); ctx.setLineDash([2, 4]); ctx.moveTo(getX(0), padTop); ctx.lineTo(getX(0), h - padBottom); ctx.stroke(); ctx.setLineDash([]);
        }
        if (0 >= viewMinY && 0 <= viewMaxY) {
            ctx.beginPath(); ctx.lineWidth = 0.8; ctx.moveTo(padLeft, getY(0)); ctx.lineTo(w - padRight, getY(0)); ctx.stroke();
        }

        // Trace Plotting
        ctx.beginPath(); ctx.strokeStyle = settings.lineColor; ctx.lineWidth = settings.lineWidth || 1.8; ctx.lineJoin = "round";
        let started = false;
        for (let i = 0; i < currentXs.length; i++) {
            const x = getX(currentXs[i]); const y = getY(currentYs[i] * currentScale);
            if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
        }
        ctx.stroke();

        // Detected Peaks Rendering
        detectedPeaks.forEach(p => {
            const px = getX(p.x); const py = getY(p.y * currentScale);
            ctx.fillStyle = settings.peakColor;
            ctx.beginPath(); ctx.arc(px, py, 4, 0, Math.PI*2); ctx.fill();
            ctx.fillStyle = "var(--text-normal)"; ctx.font = "bold 11px sans-serif"; ctx.textAlign = "center";
            ctx.fillText(`${p.type}: ${p.x.toFixed(3)} V`, px, p.type === 'Epa' ? py - 12 : py + 20);
        });
        
        // JACS Style Ticks & Axis Formatting
        ctx.fillStyle = "var(--text-normal)"; ctx.strokeStyle = "var(--text-normal)"; ctx.lineWidth = 1.2;
        ctx.font = "bold 12px serif";
        
        // X-Axis Ticks
        const numTicksX = 6; ctx.textAlign = "center"; ctx.textBaseline = "top";
        for (let i = 0; i <= numTicksX; i++) {
            const val = viewMinX + i * (viewMaxX - viewMinX) / numTicksX;
            const x = getX(val);
            ctx.beginPath(); ctx.moveTo(x, h - padBottom); ctx.lineTo(x, h - padBottom - 6); ctx.stroke(); // Bottom inward
            ctx.beginPath(); ctx.moveTo(x, padTop); ctx.lineTo(x, padTop + 6); ctx.stroke(); // Top inward
            ctx.fillText(val.toFixed(2), x, h - padBottom + 8);
        }

        // Y-Axis Ticks
        const numTicksY = 5; ctx.textAlign = "right"; ctx.textBaseline = "middle";
        for (let i = 0; i <= numTicksY; i++) {
            const val = viewMinY + i * (viewMaxY - viewMinY) / numTicksY;
            const y = getY(val);
            ctx.beginPath(); ctx.moveTo(padLeft, y); ctx.lineTo(padLeft + 6, y); ctx.stroke(); // Left inward
            ctx.beginPath(); ctx.moveTo(w - padRight, y); ctx.lineTo(w - padRight - 6, y); ctx.stroke(); // Right inward
            ctx.fillText(val.toFixed(1), padLeft - 8, y);
        }

        // Axis Titles
        ctx.font = "bold 13px serif"; ctx.textAlign = "center"; ctx.textBaseline = "bottom";
        ctx.fillText(`Potential (V)`, padLeft + plotW / 2, h - 5);
        ctx.save(); ctx.translate(15, padTop + plotH / 2); ctx.rotate(-Math.PI / 2);
        ctx.fillText(`Current (${currentUnit})`, 0, 0); ctx.restore();
    };

    resetBtn.onclick = () => { detectedPeaks = []; updateViewData(); };

    let isDragging = false; let dragStartX = 0; let dragStartY = 0; 
    canvasContainer.addEventListener("pointerdown", (e) => {
        canvasContainer.setPointerCapture(e.pointerId); isDragging = true; dragStartX = e.clientX; dragStartY = e.clientY;
        dStartMinX = viewMinX; dStartMaxX = viewMaxX; dStartMinY = viewMinY; dStartMaxY = viewMaxY;
        canvasContainer.setCssStyles({ cursor: "grabbing" });
    });
    canvasContainer.addEventListener("pointermove", (e) => {
        if (isDragging) {
            const dX = e.clientX - dragStartX; const dY = e.clientY - dragStartY; const rect = canvasContainer.getBoundingClientRect();
            const shiftX = (dX / rect.width) * (dStartMaxX - dStartMinX); const shiftY = (dY / rect.height) * (dStartMaxY - dStartMinY);
            viewMinX = dStartMinX - shiftX; viewMaxX = dStartMaxX - shiftX; viewMinY = dStartMinY + shiftY; viewMaxY = dStartMaxY + shiftY;
            window.requestAnimationFrame(draw);
        }
    });
    canvasContainer.addEventListener("pointerup", (e) => { canvasContainer.releasePointerCapture(e.pointerId); isDragging = false; canvasContainer.setCssStyles({ cursor: "grab" }); });
    canvasContainer.addEventListener("wheel", (e) => {
        e.preventDefault(); const zoomFactor = (e.deltaY < 0) ? 0.8 : 1.25;
        const rX = (viewMaxX - viewMinX) * zoomFactor; const rY = (viewMaxY - viewMinY) * zoomFactor;
        const cX = (viewMaxX + viewMinX) / 2; const cY = (viewMaxY + viewMinY) / 2;
        viewMinX = cX - rX/2; viewMaxX = cX + rX/2; viewMinY = cY - rY/2; viewMaxY = cY + rY/2;
        window.requestAnimationFrame(draw);
    });
    canvasContainer.addEventListener("dblclick", () => { detectedPeaks = []; updateViewData(); });

    updateViewData();
    const resizeObserver = new ResizeObserver(() => window.requestAnimationFrame(draw)); resizeObserver.observe(canvasContainer);
}

export function renderNMR(container: HTMLElement, specData: SpecData, savedState: SavedState | null, saveTarget: string, originalPath: string, settings: ChemSpecSettings, app: App, loadSpectrumData: (path: string) => Promise<any>) {
    const nucleus = specData.nucleus || "1H"; const solvent = specData.solvent || "Unknown";
    const sf = specData.sf || 400; const sw_p = specData.sw_p || 10;
    const rawPpms = specData.rawPpms || new Float64Array(); const intensities = specData.intensities || new Float64Array();
    const pointsToRead = specData.pointsToRead || 0; const maxInt = specData.maxInt || 1;
    
    let ppmShiftCorrection = savedState?.ppmShift || 0;
    let phase0 = savedState?.phase0 || 0, phase1 = savedState?.phase1 || 0, baselineFlattened = savedState?.baselineFlattened || false;
    
    let userMultiplets: UserMultiplet[] = savedState?.multiplets || [];
    let userIntegrals: UserIntegral[] = savedState?.integrals || [];
    let userPeaks: number[] = savedState?.peaks || [];
    const stateHistory: { multiplets: UserMultiplet[]; integrals: UserIntegral[]; peaks: number[] }[] = [];
    
    let showPeakLabels = true; 
    const stackedSpectra: SpecData[] = [];
    const stackColors = ['#3b82f6', '#22c55e', '#a855f7', '#ec4899', '#06b6d4', '#f97316', '#eab308'];
    let stackMode: 'overlay' | 'stack' = 'stack';

    let defaultMax = settings.defaultNmrRangeMax ?? 12.0; let defaultMin = settings.defaultNmrRangeMin ?? -1.0;
    if (!savedState) {
        if (nucleus && nucleus.toUpperCase().includes('13C')) { defaultMax = 220; defaultMin = -10; }
        else if (nucleus && nucleus.toUpperCase().includes('19F')) { defaultMax = 100; defaultMin = -250; }
        else if (nucleus && nucleus.toUpperCase().includes('31P')) { defaultMax = 100; defaultMin = -100; }
    }

    let viewOffsetPpm = savedState?.viewOffsetPpm ?? defaultMax; let viewWidthPpm = savedState?.viewWidthPpm ?? (defaultMax - defaultMin);
    let yScale = savedState?.yScale ?? 1.0; let baselineOffset = savedState?.baselineOffset ?? 0;

    const getProcessedIntensities = () => {
        const processed = new Float64Array(pointsToRead); const p0Rad = (phase0 * Math.PI) / 180;
        for (let i = 0; i < pointsToRead; i++) {
            let val = intensities[i]; if (baselineFlattened) val -= (maxInt * 0.002); 
            processed[i] = val * Math.cos(p0Rad + ((i / pointsToRead) * phase1 * Math.PI) / 180);
        }
        return processed;
    };

    const getCorrectedPpms = () => {
        const corrected = new Float64Array(pointsToRead);
        for (let i = 0; i < pointsToRead; i++) corrected[i] = rawPpms[i] + ppmShiftCorrection;
        return corrected;
    };
    
    const saveStateToHistory = () => {
        const snapshotData = JSON.stringify({ multiplets: userMultiplets, integrals: userIntegrals, peaks: userPeaks });
        stateHistory.push(JSON.parse(snapshotData));
    };

    let activeMode = 'Pan', isDragging = false, isBoxDragging = false;
    let dragStartX = 0, dragStartY = 0, dragStartOffset = 0, dragStartBaseline = 0;
    let boxStartX = -1, boxEndX = -1, boxEndY = -1;

    const header = container.createDiv();
    const titleSpan = header.createSpan();
    header.setCssStyles({ padding: "8px 10px", background: "var(--background-secondary)", borderBottom: "1px solid var(--background-modifier-border)", fontSize: "0.85em", display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "8px" });
    
    titleSpan.empty();
    titleSpan.createSpan({ text: `${nucleus} NMR` }).setCssStyles({ fontWeight: "600", color: "var(--text-accent)" });
    titleSpan.createSpan({ text: " | " }).setCssStyles({ color: "var(--text-muted)" });
    titleSpan.createSpan({ text: `${solvent} (${sf.toFixed(1)} MHz)` });
    
    const toolsContainer = header.createDiv(); toolsContainer.setCssStyles({ display: "flex", gap: "4px", alignItems: "center", flexWrap: "wrap", flexGrow: "1", justifyContent: "flex-end" });

    const canvasContainer = container.createDiv();
    canvasContainer.setCssStyles({ flexGrow: "1", position: "relative", outline: "none", cursor: "grab", touchAction: "none" });
    canvasContainer.tabIndex = 0; 
    
    const canvas = canvasContainer.createEl("canvas"); canvas.setCssStyles({ width: "100%", height: "100%", display: "block" });

    const getCursorSvg = (letter: string, color: string) => {
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path d="M12 2v20M2 12h20" stroke="rgba(150,150,150,0.6)" stroke-width="1.5"/><text x="14" y="22" font-family="sans-serif" font-weight="bold" font-size="14" fill="${color}">${letter}</text></svg>`;
        return `url('data:image/svg+xml,${encodeURIComponent(svg)}') 12 12, crosshair`;
    };

    const updateCursor = () => {
        if (activeMode === 'Pan') canvasContainer.setCssStyles({ cursor: 'grab' });
        else if (activeMode === 'Zoom') canvasContainer.setCssStyles({ cursor: 'zoom-in' });
        else if (activeMode === 'Integrate') canvasContainer.setCssStyles({ cursor: getCursorSvg('∫', settings.integralColor) });
        else if (activeMode === 'Multiplet') canvasContainer.setCssStyles({ cursor: getCursorSvg('m', settings.multipletColor) });
        else if (activeMode === 'Peak') canvasContainer.setCssStyles({ cursor: getCursorSvg('p', settings.peakColor) });
    };

    const modes = ['Pan', 'Zoom', 'Integrate', 'Multiplet', 'Peak'];
    const modeBtns: Record<string, HTMLElement> = {};

    modes.forEach(m => {
        const btn = toolsContainer.createEl("button", { text: m });
        btn.setCssStyles({ padding: "4px 8px", fontSize: "0.8em", borderRadius: "4px", boxShadow: "none", height: "auto", lineHeight: "1.2" });
        btn.onclick = () => {
            activeMode = m; Object.values(modeBtns).forEach(b => { b.setCssStyles({ background: "transparent", color: "var(--text-normal)" }); });
            btn.setCssStyles({ background: "var(--interactive-accent)", color: "var(--text-on-accent)" }); updateCursor();
        };
        modeBtns[m] = btn;
    });
    modeBtns['Pan'].click();

    const zoomManualBtn = toolsContainer.createEl("button", { text: "🔍 Range", title: "Manual Zoom" });
    zoomManualBtn.setCssStyles({ padding: "4px 8px", fontSize: "0.8em", borderRadius: "4px", boxShadow: "none", height: "auto", lineHeight: "1.2" });
    zoomManualBtn.onclick = () => {
        const existingDialog = canvasContainer.querySelector('.chemspec-zoom-dialog');
        if (existingDialog) { existingDialog.remove(); return; }

        const dialog = canvasContainer.createDiv({ cls: 'chemspec-zoom-dialog' });
        dialog.setCssStyles({
            position: "absolute", top: "10px", left: "10px", background: "var(--background-primary)",
            border: "1px solid var(--background-modifier-border)", padding: "12px", borderRadius: "8px", zIndex: "100",
            boxShadow: "0 4px 10px rgba(0,0,0,0.2)", display: "flex", flexDirection: "column", gap: "10px"
        });
        
        const currentFrom = viewOffsetPpm.toFixed(4); const currentTo = (viewOffsetPpm - viewWidthPpm).toFixed(4);
        dialog.innerHTML = `
            <div style="font-weight: 600; font-size: 0.9em; border-bottom: 1px solid var(--background-modifier-border); padding-bottom: 4px;">Manual Zoom</div>
            <div style="display: flex; align-items: center; justify-content: space-between; gap: 10px; font-size: 0.85em;">
                <label>From (ppm):</label><input type="number" id="zoom-from" value="${currentFrom}" style="width: 80px; padding: 2px 4px;">
            </div>
            <div style="display: flex; align-items: center; justify-content: space-between; gap: 10px; font-size: 0.85em;">
                <label>To (ppm):</label><input type="number" id="zoom-to" value="${currentTo}" style="width: 80px; padding: 2px 4px;">
            </div>
            <div style="display: flex; justify-content: flex-end; gap: 6px; margin-top: 4px;">
                <button id="zoom-cancel" style="padding: 4px 8px; font-size: 0.85em;">Cancel</button>
                <button id="zoom-ok" style="padding: 4px 8px; font-size: 0.85em; background: var(--interactive-accent); color: var(--text-on-accent);">OK</button>
            </div>
        `;
        
        dialog.addEventListener('pointerdown', (e) => e.stopPropagation()); dialog.addEventListener('wheel', (e) => e.stopPropagation()); dialog.addEventListener('dblclick', (e) => e.stopPropagation());
        dialog.querySelector('#zoom-cancel')?.addEventListener('click', () => dialog.remove());
        dialog.querySelector('#zoom-ok')?.addEventListener('click', () => {
            const from = parseFloat((dialog.querySelector('#zoom-from') as HTMLInputElement).value);
            const to = parseFloat((dialog.querySelector('#zoom-to') as HTMLInputElement).value);
            if (!isNaN(from) && !isNaN(to)) { viewOffsetPpm = Math.max(from, to); viewWidthPpm = Math.abs(from - to); window.requestAnimationFrame(draw); }
            dialog.remove();
        });
        
        const input = dialog.querySelector('#zoom-from') as HTMLInputElement;
        if (input) { input.focus(); input.select(); }
    };

    if (saveTarget) {
        const saveNativeBtn = toolsContainer.createEl("button", { text: "Save", cls: "mod-cta" });
        saveNativeBtn.setCssStyles({ padding: "4px 8px", fontSize: "0.8em", borderRadius: "4px", boxShadow: "none", height: "auto", lineHeight: "1.2" });
        saveNativeBtn.onclick = () => {
            void (async () => {
                const stateData: SavedState = { ppmShift: ppmShiftCorrection, multiplets: userMultiplets, integrals: userIntegrals, peaks: userPeaks, viewOffsetPpm, viewWidthPpm, yScale, baselineOffset, phase0, phase1, baselineFlattened };
                const exportData = { nucleus, solvent, sf, sw_p, offset: rawPpms[0], maxInt, rawPpms: Array.from(rawPpms), intensities: Array.from(intensities), ...stateData };
                await app.vault.adapter.write(saveTarget, JSON.stringify(exportData, null, 2));
                new Notice(`Saved state to ${saveTarget}`);
            })();
        };
    }

    const triggerDownload = (filename: string, content: string, type: string) => {
        const blob = new Blob([content], { type }); const url = URL.createObjectURL(blob);
        const a = document.body.createEl("a"); a.href = url; a.download = filename; a.click(); a.remove(); URL.revokeObjectURL(url);
    };

    const moreBtn = toolsContainer.createEl("button", { text: "More ▾" });
    moreBtn.setCssStyles({ padding: "4px 8px", fontSize: "0.8em", borderRadius: "4px", boxShadow: "none", height: "auto", lineHeight: "1.2" });
    moreBtn.onclick = (e) => {
        const menu = new Menu();
        
        if (stackedSpectra.length > 0) {
            menu.addItem((item: MenuItem) => item.setTitle(stackMode === 'stack' ? "Switch to Overlay Mode" : "Switch to Stack Mode").setIcon("layers").onClick(() => { stackMode = stackMode === 'stack' ? 'overlay' : 'stack'; window.requestAnimationFrame(draw); }));
            menu.addItem((item: MenuItem) => item.setTitle("Clear Stacked Spectra").setIcon("trash").onClick(() => { stackedSpectra.length = 0; window.requestAnimationFrame(draw); }));
            menu.addSeparator();
        }

        menu.addItem((item: MenuItem) => item.setTitle("Copy Draft Text").setIcon("documents").onClick(() => {
            if (userMultiplets.length === 0) { new Notice("Select multiplets first to copy draft text."); return; }
            const dataParts = userMultiplets.sort((a,b) => b.centerPpm - a.centerPpm).map(m => {
                const shift = m.centerPpm.toFixed(2); const jStr = m.jCouplings.length > 0 ? `, J = ${m.jCouplings.map(j => j.toFixed(1)).join(', ')} Hz` : '';
                return `${shift} (${m.multiplicity}${jStr}, ${Math.round(m.normalizedIntegral)}H)`;
            });
            void navigator.clipboard.writeText(`${nucleus} NMR (${sf.toFixed(0)} MHz, ${solvent}) δ ${dataParts.join(", ")};`);
            new Notice("Draft text copied to clipboard!");
        }));

        if (originalPath) {
            menu.addItem((item: MenuItem) => item.setTitle("Copy Embed Block").setIcon("code").onClick(() => { void navigator.clipboard.writeText(`\`\`\`nmr\n${originalPath}\n\`\`\``); new Notice("Embed block copied to clipboard!"); }));
        }

        menu.addSeparator();
        menu.addItem((item: MenuItem) => item.setTitle(showPeakLabels ? "Hide Peak Labels" : "Show Peak Labels").setIcon("eye").onClick(() => { showPeakLabels = !showPeakLabels; window.requestAnimationFrame(draw); }));
        menu.addItem((item: MenuItem) => item.setTitle("Clear Peaks").setIcon("trash").onClick(() => { saveStateToHistory(); userPeaks = []; window.requestAnimationFrame(draw); }));
        menu.addItem((item: MenuItem) => item.setTitle("Clear Integrals").setIcon("trash").onClick(() => { saveStateToHistory(); userIntegrals = []; window.requestAnimationFrame(draw); }));
        menu.addItem((item: MenuItem) => item.setTitle("Clear Multiplets").setIcon("trash").onClick(() => { saveStateToHistory(); userMultiplets = []; window.requestAnimationFrame(draw); }));
        menu.addItem((item: MenuItem) => item.setTitle("Clear All").setIcon("trash").onClick(() => { saveStateToHistory(); userMultiplets = []; userIntegrals = []; userPeaks = []; window.requestAnimationFrame(draw); }));
        menu.addSeparator();

        menu.addItem((item: MenuItem) => item.setTitle("Calibrate Solvent").setIcon("target").onClick(() => {
            const solventKey = Object.keys(SOLVENT_PEAKS).find(s => solvent.toLowerCase().includes(s.toLowerCase()));
            if (!solventKey) { new Notice(`No reference for ${solvent}`); return; }
            const targetPpm = SOLVENT_PEAKS[solventKey]; if (targetPpm === undefined) return;
            
            const currentPpms = getCorrectedPpms(); const procInt = getProcessedIntensities();
            const threshold = maxInt * 0.02; const currentPeaks = [];
            for(let i = 2; i < pointsToRead - 2; i++) { if (procInt[i] > threshold && procInt[i] > procInt[i-1] && procInt[i] > procInt[i+1]) currentPeaks.push(currentPpms[i]); }
            if (currentPeaks.length === 0) { new Notice("No peaks found to calibrate."); return; }
            
            let closest = currentPeaks[0]; let minDist = Math.abs(closest - targetPpm);
            for (const p of currentPeaks) { if (Math.abs(p - targetPpm) < minDist) { minDist = Math.abs(p - targetPpm); closest = p; } }
            ppmShiftCorrection += (targetPpm - closest); viewOffsetPpm += (targetPpm - closest); userMultiplets = []; userIntegrals = []; userPeaks = []; window.requestAnimationFrame(draw);
            new Notice(`Calibrated ${solvent} to ${targetPpm} ppm`);
        }));

        menu.addItem((item: MenuItem) => item.setTitle(baselineFlattened ? "Reset Baseline" : "Flatten Baseline").setIcon("activity").onClick(() => { baselineFlattened = !baselineFlattened; window.requestAnimationFrame(draw); new Notice(baselineFlattened ? "Baseline flattened" : "Baseline reset"); }));
        menu.addItem((item: MenuItem) => item.setTitle("Phase +15°").setIcon("rotate-cw").onClick(() => { phase0 = (phase0 + 15) % 360; window.requestAnimationFrame(draw); }));
        menu.addItem((item: MenuItem) => item.setTitle("Phase -15°").setIcon("rotate-ccw").onClick(() => { phase0 = (phase0 - 15) % 360; window.requestAnimationFrame(draw); }));
        menu.addSeparator();

        menu.addItem((item: MenuItem) => item.setTitle("Export as SVG").setIcon("image").onClick(() => {
            const w = 1200; const h = 600; const axisY = h - 40; const spectrumBaseY = axisY + baselineOffset;
            const currentPpms = getCorrectedPpms(); const procInt = getProcessedIntensities(); const maxDrawHeight = (h * 0.82);
            let svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}"><rect width="100%" height="100%" fill="none" /><line x1="0" y1="${axisY}" x2="${w}" y2="${axisY}" stroke="black" stroke-width="1.5" />`;
            
            const ticks = Math.max(2, settings.numTicks);
            for (let i = 0; i < ticks; i++) {
                const fraction = i / (ticks - 1); const xPos = fraction * w; const currentPpm = viewOffsetPpm - (fraction * viewWidthPpm);
                svg += `<line x1="${xPos}" y1="${axisY}" x2="${xPos}" y2="${axisY+8}" stroke="black" stroke-width="1" />`;
                svg += `<text x="${xPos}" y="${axisY+25}" font-family="sans-serif" font-size="14" text-anchor="middle" fill="black">${currentPpm.toFixed(settings.ppmDecimals)}</text>`;
            }

            let d = ""; let started = false; const step = Math.max(1, Math.floor(pointsToRead / (w * 2)));
            for (let i = 0; i < pointsToRead; i += step) {
                const x = ((viewOffsetPpm - currentPpms[i]) / viewWidthPpm) * w; const y = spectrumBaseY - ((procInt[i] / maxInt) * maxDrawHeight * yScale);
                if (x < -20 || x > w + 20) continue; if (!started) { d += `M ${x} ${y} `; started = true; } else d += `L ${x} ${y} `;
            }
            svg += `<path d="${d}" stroke="${settings.lineColor}" stroke-width="${settings.lineWidth}" fill="none" stroke-linejoin="round" />`;

            // SVG Smart Peak Labeling
            const sortedPeaks = [...userPeaks].sort((a, b) => b - a);
            let svgLastLabelX = -999;
            const svgMinLabelSpacing = 14;

            sortedPeaks.forEach(ppm => {
                if (ppm < viewOffsetPpm - viewWidthPpm || ppm > viewOffsetPpm) return;
                const cX = ((viewOffsetPpm - ppm) / viewWidthPpm) * w;
                let pInt = 0; let bDiff = Infinity;
                for(let i=0; i<pointsToRead; i++) { const dist = Math.abs(currentPpms[i] - ppm); if(dist < bDiff) { bDiff = dist; pInt = procInt[i]; } }

                const peakY = spectrumBaseY - (pInt / maxInt) * maxDrawHeight * yScale;
                
                if (showPeakLabels && (cX - svgLastLabelX > svgMinLabelSpacing)) {
                    svg += `<line x1="${cX}" y1="${peakY}" x2="${cX}" y2="${peakY - 6}" stroke="${settings.peakColor}" stroke-width="1" />`;
                    svg += `<text x="${cX}" y="${peakY - 10}" font-family="sans-serif" font-size="11" text-anchor="start" alignment-baseline="middle" fill="${settings.peakColor}" transform="rotate(-90 ${cX} ${peakY - 10})">${ppm.toFixed(3)}</text>`;
                    svgLastLabelX = cX;
                } else {
                    svg += `<line x1="${cX}" y1="${peakY}" x2="${cX}" y2="${peakY - 6}" stroke="${settings.peakColor}" stroke-width="1" />`;
                }
            });

            userIntegrals.forEach(intg => {
                if (Math.max(intg.startPpm, intg.endPpm) < viewOffsetPpm - viewWidthPpm || Math.min(intg.startPpm, intg.endPpm) > viewOffsetPpm) return;
                let runningSum = 0; let intD = ""; let intStarted = false;
                for (let i = intg.lIdx; i <= intg.rIdx; i+=step) {
                    runningSum += procInt[i]; const x = ((viewOffsetPpm - currentPpms[i]) / viewWidthPpm) * w;
                    const y = spectrumBaseY - Math.abs((runningSum / intg.sum) * 50);
                    if (!intStarted) { intD += `M ${x} ${y} `; intStarted = true; } else intD += `L ${x} ${y} `;
                }
                svg += `<path d="${intD}" stroke="${settings.integralColor}" stroke-width="1.5" fill="none" />`;
                const cX = ((viewOffsetPpm - ((intg.startPpm + intg.endPpm)/2)) / viewWidthPpm) * w;
                svg += `<text x="${cX}" y="${axisY - 8}" font-family="sans-serif" font-size="11" text-anchor="middle" fill="${settings.integralColor}">${intg.norm.toFixed(2)}</text>`;
            });

            userMultiplets.forEach(m => {
                if (Math.max(m.startPpm, m.endPpm) < viewOffsetPpm - viewWidthPpm || Math.min(m.startPpm, m.endPpm) > viewOffsetPpm) return;
                const cX = ((viewOffsetPpm - m.centerPpm) / viewWidthPpm) * w;
                const localMax = m.peaks.length > 0 ? Math.max(...m.peaks.map((p: {intensity: number})=>p.intensity)) : maxInt*0.1;
                const bracketY = spectrumBaseY - ((localMax / maxInt) * maxDrawHeight * yScale) - 15;
                const wX = Math.abs(m.startPpm - m.endPpm) / viewWidthPpm * w / 2;

                svg += `<polyline points="${cX - wX},${bracketY + 4} ${cX - wX},${bracketY} ${cX + wX},${bracketY} ${cX + wX},${bracketY + 4}" stroke="${settings.multipletColor}" stroke-width="1.5" fill="none" />`;
                const jStr = m.jCouplings.length > 0 ? `, ${m.jCouplings[0].toFixed(1)}` : '';
                svg += `<text x="${cX}" y="${bracketY - 6}" font-family="sans-serif" font-size="11" text-anchor="middle" fill="${settings.multipletColor}">${m.multiplicity}${jStr}</text>`;
                
                let rSum = 0; let mD = ""; let mStarted = false;
                for (let i = m.lIndex; i <= m.rIndex; i+=step) {
                    rSum += procInt[i]; const x = ((viewOffsetPpm - currentPpms[i]) / viewWidthPpm) * w;
                    const y = spectrumBaseY - Math.abs((rSum / m.integral) * 50);
                    if (!mStarted) { mD += `M ${x} ${y} `; mStarted = true; } else mD += `L ${x} ${y} `;
                }
                svg += `<path d="${mD}" stroke="${settings.integralColor}" stroke-width="1.5" fill="none" />`;
                svg += `<text x="${cX}" y="${axisY - 8}" font-family="sans-serif" font-size="11" text-anchor="middle" fill="${settings.integralColor}">${m.normalizedIntegral.toFixed(2)}</text>`;
            });

            svg += `</svg>`;
            triggerDownload('spectrum_publication.svg', svg, 'image/svg+xml');
        }));

        menu.showAtMouseEvent(e);
    };

    const draw = () => {
        const rect = canvasContainer.getBoundingClientRect(); if (rect.width === 0 || rect.height === 0) return; 
        canvas.width = rect.width * window.devicePixelRatio; canvas.height = rect.height * window.devicePixelRatio;
        const ctx = canvas.getContext("2d"); if (!ctx) return;
        ctx.scale(window.devicePixelRatio, window.devicePixelRatio);
        const w = rect.width; const h = rect.height; ctx.clearRect(0, 0, w, h);

        const axisY = h - 25; const spectrumBaseY = axisY + baselineOffset; 
        const currentPpms = getCorrectedPpms(); const procInt = getProcessedIntensities(); const maxDrawHeight = (h * 0.82); 

        ctx.beginPath(); ctx.moveTo(0, axisY); ctx.lineTo(w, axisY);
        ctx.strokeStyle = "var(--background-modifier-border)"; ctx.lineWidth = 1.5; ctx.stroke();

        const allSpecs = [specData, ...stackedSpectra];
        
        for (let idx = allSpecs.length - 1; idx >= 0; idx--) {
            const spec = allSpecs[idx];
            const color = idx === 0 ? settings.lineColor : stackColors[(idx - 1) % stackColors.length];
            
            let specPpms = idx === 0 ? currentPpms : (spec.rawPpms || new Float64Array());
            let specInts = idx === 0 ? procInt : (spec.intensities || new Float64Array());
            let specMaxInt = idx === 0 ? maxInt : (spec.maxInt || 1);
            
            const specPoints = spec.pointsToRead || 0;
            const drawHeightFactor = (stackMode === 'stack' && allSpecs.length > 1) ? 0.7 : 1.0;
            const stackOffsetY = (stackMode === 'stack') ? (idx * maxDrawHeight * 0.2 * yScale) : 0;
            
            ctx.beginPath(); ctx.strokeStyle = color; ctx.lineWidth = settings.lineWidth; ctx.lineJoin = "round";
            const step = Math.max(1, Math.floor(specPoints / (w * 4))); let started = false;
            
            for (let i = 0; i < specPoints; i += step) {
                const x = ((viewOffsetPpm - specPpms[i]) / viewWidthPpm) * w;
                const normalizedY = (specInts[i] / specMaxInt) * (maxDrawHeight * drawHeightFactor) * yScale;
                const y = spectrumBaseY - normalizedY - stackOffsetY;
                if (x < -20 || x > w + 20) continue;
                if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
            }
            ctx.stroke();
        }

        ctx.save(); ctx.strokeStyle = settings.peakColor; ctx.fillStyle = settings.peakColor; ctx.lineWidth = 1.0; ctx.font = "11px sans-serif"; ctx.textAlign = "left"; ctx.textBaseline = "middle";
        
        // Smart Collision Detection Peak Labeling
        const sortedPeaks = [...userPeaks].sort((a, b) => b - a);
        let lastLabelX = -999;
        const minLabelSpacing = 14; 

        sortedPeaks.forEach(ppm => {
            if (ppm < viewOffsetPpm - viewWidthPpm || ppm > viewOffsetPpm) return;
            const cX = ((viewOffsetPpm - ppm) / viewWidthPpm) * w;
            
            let pInt = 0; let bDiff = Infinity;
            for(let i=0; i<pointsToRead; i++) {
                const d = Math.abs(currentPpms[i] - ppm);
                if(d < bDiff) { bDiff = d; pInt = procInt[i]; }
            }

            const drawHeightFactor = (stackMode === 'stack' && allSpecs.length > 1) ? 0.7 : 1.0;
            const peakY = spectrumBaseY - (pInt / maxInt) * (maxDrawHeight * drawHeightFactor) * yScale;

            // Only draw text if spacing permits
            if (showPeakLabels && (cX - lastLabelX > minLabelSpacing)) {
                ctx.beginPath(); ctx.moveTo(cX, peakY); ctx.lineTo(cX, peakY - 6); ctx.stroke();
                
                ctx.save();
                ctx.translate(cX, peakY - 10);
                ctx.rotate(-Math.PI / 2);
                ctx.fillText(ppm.toFixed(3), 0, 0);
                ctx.restore();
                
                lastLabelX = cX;
            } else {
                ctx.beginPath(); ctx.moveTo(cX, peakY); ctx.lineTo(cX, peakY - 6); ctx.stroke();
            }
        });
        ctx.restore();

        const intColor = settings.integralColor; const multColor = settings.multipletColor;
        ctx.strokeStyle = intColor; ctx.fillStyle = intColor; ctx.lineWidth = 1.5; ctx.font = "11px sans-serif"; ctx.textAlign = "center";
        
        const step = Math.max(1, Math.floor(pointsToRead / (w * 4)));
        userIntegrals.forEach(intg => {
            if (Math.max(intg.startPpm, intg.endPpm) < viewOffsetPpm - viewWidthPpm || Math.min(intg.startPpm, intg.endPpm) > viewOffsetPpm) return;
            let runningSum = 0; ctx.beginPath(); let intStarted = false;
            for (let i = intg.lIdx; i <= intg.rIdx; i+=step) {
                runningSum += procInt[i]; const x = ((viewOffsetPpm - currentPpms[i]) / viewWidthPpm) * w;
                const y = spectrumBaseY - Math.abs((runningSum / intg.sum) * 50);
                if (!intStarted) { ctx.moveTo(x, y); intStarted = true; } else ctx.lineTo(x, y);
            }
            ctx.stroke(); const cX = ((viewOffsetPpm - ((intg.startPpm + intg.endPpm)/2)) / viewWidthPpm) * w; ctx.fillText(intg.norm.toFixed(2), cX, axisY - 8);
        });

        ctx.strokeStyle = multColor; ctx.fillStyle = multColor;
        userMultiplets.forEach(m => {
            if (Math.max(m.startPpm, m.endPpm) < viewOffsetPpm - viewWidthPpm || Math.min(m.startPpm, m.endPpm) > viewOffsetPpm) return;
            const cX = ((viewOffsetPpm - m.centerPpm) / viewWidthPpm) * w; const localMax = m.peaks.length > 0 ? Math.max(...m.peaks.map((p: {intensity: number})=>p.intensity)) : maxInt*0.1;
            const drawHeightFactor = (stackMode === 'stack' && allSpecs.length > 1) ? 0.7 : 1.0;
            const bracketY = spectrumBaseY - ((localMax / maxInt) * (maxDrawHeight * drawHeightFactor) * yScale) - 15;
            const wX = Math.abs(m.startPpm - m.endPpm) / viewWidthPpm * w / 2;

            ctx.beginPath(); ctx.moveTo(cX - wX, bracketY + 4); ctx.lineTo(cX - wX, bracketY); ctx.lineTo(cX + wX, bracketY); ctx.lineTo(cX + wX, bracketY + 4); ctx.stroke();
            const jStr = m.jCouplings.length > 0 ? `, ${m.jCouplings[0].toFixed(1)}` : ''; ctx.fillText(`${m.multiplicity}${jStr}`, cX, bracketY - 6);
            
            ctx.beginPath(); let rSum = 0, iStarted = false;
            for (let i = m.lIndex; i <= m.rIndex; i+=step) {
                rSum += procInt[i]; const x = ((viewOffsetPpm - currentPpms[i]) / viewWidthPpm) * w;
                const y = spectrumBaseY - Math.abs((rSum / m.integral) * 50);
                if (!iStarted) { ctx.moveTo(x, y); iStarted = true; } else ctx.lineTo(x, y);
            }
            ctx.strokeStyle = intColor; ctx.stroke(); ctx.fillStyle = intColor; ctx.fillText(m.normalizedIntegral.toFixed(2), cX, axisY - 8);
        });

        if (isBoxDragging && boxStartX !== -1 && boxEndX !== -1) {
            ctx.fillStyle = activeMode === 'Peak' ? 'rgba(234, 179, 8, 0.15)' : 'rgba(59, 130, 246, 0.2)';
            const startX = Math.min(boxStartX, boxEndX); const bWidth = Math.abs(boxStartX - boxEndX);
            if (activeMode === 'Peak' && boxEndY !== -1) {
                ctx.fillRect(startX, 0, bWidth, boxEndY); ctx.beginPath(); ctx.moveTo(startX, boxEndY); ctx.lineTo(startX + bWidth, boxEndY); ctx.strokeStyle = settings.peakColor; ctx.lineWidth = 1; ctx.stroke();
            } else { ctx.fillRect(startX, 0, bWidth, h); ctx.strokeStyle = 'rgba(59, 130, 246, 0.6)'; ctx.strokeRect(startX, 0, bWidth, h); }
        }

        ctx.fillStyle = "var(--text-normal)"; ctx.font = "11px sans-serif"; ctx.textAlign = "center";
        const ticks = Math.max(2, settings.numTicks);
        for (let i = 0; i < ticks; i++) {
            const fraction = i / (ticks - 1); const xPos = fraction * w; const currentPpm = viewOffsetPpm - (fraction * viewWidthPpm);
            ctx.beginPath(); ctx.moveTo(xPos, axisY); ctx.lineTo(xPos, axisY + 6); ctx.strokeStyle = "var(--text-muted)"; ctx.stroke(); ctx.fillText(currentPpm.toFixed(settings.ppmDecimals), xPos, axisY + 20);
        }
    };

    canvasContainer.addEventListener('mouseenter', () => canvasContainer.focus());
    canvasContainer.addEventListener('keydown', (e) => {
        const k = e.key.toLowerCase(); if (k === settings.hotkeyPan) modeBtns['Pan'].click();
        if (k === settings.hotkeyZoom) modeBtns['Zoom'].click(); if (k === settings.hotkeyIntegrate) modeBtns['Integrate'].click();
        if (k === settings.hotkeyMultiplet) modeBtns['Multiplet'].click(); if (k === settings.hotkeyPeak) modeBtns['Peak'].click();
    });

    canvasContainer.addEventListener("pointerdown", (e) => {
        canvasContainer.setPointerCapture(e.pointerId); const rect = canvasContainer.getBoundingClientRect(); const x = e.clientX - rect.left;
        if (activeMode === 'Pan') { isDragging = true; dragStartX = e.clientX; dragStartY = e.clientY; dragStartOffset = viewOffsetPpm; dragStartBaseline = baselineOffset; canvasContainer.setCssStyles({ cursor: "grabbing" }); } 
        else { isBoxDragging = true; boxStartX = x; boxEndX = x; boxEndY = e.clientY - rect.top; }
    });

    canvasContainer.addEventListener("pointermove", (e) => {
        const rect = canvasContainer.getBoundingClientRect(); const x = e.clientX - rect.left;
        if (isDragging && activeMode === 'Pan') {
            const deltaX = e.clientX - dragStartX; const deltaY = e.clientY - dragStartY;
            viewOffsetPpm = dragStartOffset + (deltaX * (viewWidthPpm / rect.width)); baselineOffset = dragStartBaseline + deltaY; window.requestAnimationFrame(draw);
        } else if (isBoxDragging) { boxEndX = Math.max(0, Math.min(rect.width, x)); boxEndY = e.clientY - rect.top; window.requestAnimationFrame(draw); }
    });

    canvasContainer.addEventListener("pointerup", (e) => {
        canvasContainer.releasePointerCapture(e.pointerId);
        if (isDragging) { isDragging = false; updateCursor(); }
        if (isBoxDragging) {
            isBoxDragging = false; const rect = canvasContainer.getBoundingClientRect();
            if (Math.abs(boxStartX - boxEndX) > 5) {
                saveStateToHistory(); const p1 = viewOffsetPpm - (boxStartX / rect.width) * viewWidthPpm; const p2 = viewOffsetPpm - (boxEndX / rect.width) * viewWidthPpm;
                const sPpm = Math.max(p1, p2); const ePpm = Math.min(p1, p2); const currentPpms = getCorrectedPpms(); const procInt = getProcessedIntensities();
                let lIdx = 0, rIdx = pointsToRead - 1; for(let i=0; i<pointsToRead; i++) if (currentPpms[i] <= sPpm) { lIdx = i; break; }
                for(let i=pointsToRead-1; i>=0; i--) if (currentPpms[i] >= ePpm) { rIdx = i; break; }
                const minIdx = Math.min(lIdx, rIdx); const maxIdx = Math.max(lIdx, rIdx);

                if (activeMode === 'Zoom') { viewOffsetPpm = sPpm; viewWidthPpm = sPpm - ePpm; } 
                else if (activeMode === 'Integrate') {
                    let sum = 0; for (let i = minIdx; i <= maxIdx; i++) sum += procInt[i];
                    userIntegrals.push({ startPpm: sPpm, endPpm: ePpm, lIdx: minIdx, rIdx: maxIdx, sum, norm: 1 }); const ref = userIntegrals[0].sum; userIntegrals.forEach(i => i.norm = Math.abs(i.sum / ref));
                } 
                else if (activeMode === 'Multiplet') {
                    let sum = 0; for (let i = minIdx; i <= maxIdx; i++) sum += procInt[i];
                    const regPeaks: { ppm: number; intensity: number; index: number }[] = [];
                    userPeaks.filter(p => p <= sPpm && p >= ePpm).forEach(ppm => { let idx = 0; let bestDiff = Infinity; for(let i=minIdx; i<=maxIdx; i++) { const d = Math.abs(currentPpms[i] - ppm); if(d < bestDiff) { bestDiff = d; idx = i; } } regPeaks.push({ ppm, intensity: procInt[idx], index: idx }); });
                    if (regPeaks.length === 0) {
                        let localMax = 0; for(let i=minIdx; i<=maxIdx; i++) if(procInt[i] > localMax) localMax = procInt[i];
                        const localThreshold = localMax * 0.05; for(let i=minIdx; i<=maxIdx; i++) { if (procInt[i] > localThreshold && procInt[i] > procInt[i-1] && procInt[i] > procInt[i+1]) { regPeaks.push({ ppm: currentPpms[i], intensity: procInt[i], index: i }); } }
                    }
                    regPeaks.sort((a,b) => b.ppm - a.ppm);
                    if (regPeaks.length > 0) {
                        const center = regPeaks.reduce((s, p) => s + p.ppm, 0) / regPeaks.length; let mult = 'm'; let J: number[] = [];
                        if (regPeaks.length === 1) mult = 's'; if (regPeaks.length === 2) { mult = 'd'; J = [Math.abs(regPeaks[0].ppm - regPeaks[1].ppm) * sf]; }
                        if (regPeaks.length === 3) { mult = 't'; J = [Math.abs(regPeaks[0].ppm - regPeaks[2].ppm) / 2 * sf]; } if (regPeaks.length === 4) { mult = 'q'; J = [Math.abs(regPeaks[0].ppm - regPeaks[3].ppm) / 3 * sf]; }
                        userMultiplets.push({ startPpm: sPpm, endPpm: ePpm, peaks: regPeaks, centerPpm: center, multiplicity: mult, jCouplings: J, integral: sum, normalizedIntegral: 1, lIndex: minIdx, rIndex: maxIdx });
                        const ref = userMultiplets[0].integral; userMultiplets.forEach(m => m.normalizedIntegral = Math.abs(m.integral / ref));
                    }
                }
                else if (activeMode === 'Peak') {
                    const drawHeightFactor = (stackMode === 'stack' && stackedSpectra.length > 0) ? 0.7 : 1.0; const maxDrawHeight = (rect.height * 0.82 * drawHeightFactor); const spectrumBaseY = (rect.height - 25) + baselineOffset;
                    const thresholdIntensity = Math.max(0, (spectrumBaseY - boxEndY) * maxInt / (maxDrawHeight * yScale)); const newPeaks: number[] = [];
                    for (let i = minIdx; i <= maxIdx; i++) { if (procInt[i] >= thresholdIntensity && procInt[i] > procInt[i-1] && procInt[i] > procInt[i+1]) newPeaks.push(currentPpms[i]); }
                    userPeaks = userPeaks.filter(p => p > sPpm || p < ePpm); userPeaks.push(...newPeaks);
                }
            }
            boxStartX = -1; boxEndX = -1; boxEndY = -1; window.requestAnimationFrame(draw);
        }
    });

    canvasContainer.addEventListener("wheel", (e) => {
        e.preventDefault(); const rect = canvasContainer.getBoundingClientRect();
        if (e.shiftKey || e.ctrlKey || e.metaKey) {
            const mouseX = e.clientX - rect.left; const zoomFactor = (e.deltaY < 0) ? 0.8 : 1.25;
            const mousePpm = viewOffsetPpm - (mouseX / rect.width) * viewWidthPpm; viewWidthPpm *= zoomFactor; viewOffsetPpm = mousePpm + (mouseX / rect.width) * viewWidthPpm;
        } else { yScale *= (e.deltaY < 0) ? 1.2 : 0.8; }
        window.requestAnimationFrame(draw);
    });

    canvasContainer.addEventListener("dragover", (e) => { e.preventDefault(); e.stopPropagation(); if (e.dataTransfer) e.dataTransfer.dropEffect = "copy"; });
    canvasContainer.addEventListener("drop", (e) => {
        e.preventDefault(); e.stopPropagation(); const fileRef = e.dataTransfer?.getData("text/plain") || e.dataTransfer?.getData("application/vnd.obsidian.file-path");
        if (fileRef) {
            let cleanPath = fileRef; if (cleanPath.includes('obsidian://')) { try { const url = new URL(cleanPath); const f = url.searchParams.get('file'); if (f) cleanPath = decodeURIComponent(f); } catch { } }
            void (async () => {
                try {
                    const { specData: newSpec } = await loadSpectrumData(cleanPath);
                    if (newSpec.type === 'NMR') { stackedSpectra.push(newSpec); window.requestAnimationFrame(draw); new Notice(`Stacked: ${newSpec.title || cleanPath.split('/').pop()}`); } else { new Notice("Only NMR spectra can be stacked directly."); }
                } catch (err) { new Notice("Failed to load stacked spectrum: " + String(err)); }
            })();
        }
    });

    const resizeObserver = new ResizeObserver(() => window.requestAnimationFrame(draw)); resizeObserver.observe(canvasContainer);
    window.setTimeout(draw, 100);
}