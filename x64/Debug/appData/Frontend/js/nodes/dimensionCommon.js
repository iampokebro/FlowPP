export const MAX_DIM_PORTAL_PINS = 16;

export function clampDimPinCount(n, fallback = 1) {
    const parsed = parseInt(n, 10);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.max(1, Math.min(MAX_DIM_PORTAL_PINS, parsed));
}

export function parseDimPinIndex(pinName, fallback = 1) {
    const m = String(pinName || '').match(/(\d+)$/);
    if (!m) return fallback;
    return clampDimPinCount(m[1], fallback);
}

export function normalizeDimKey(dim) {
    return String(dim || '').trim().toLowerCase() === 'gpu' ? 'gpu' : 'coding';
}

export function formatDimLabel(dim) {
    return normalizeDimKey(dim) === 'gpu' ? 'GPU' : 'Coding';
}

export function escAttr(s) {
    return String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/"/g, '&quot;');
}

function removeAttachedWiresForRow(nodeEl, rowEl) {
    const canvas = nodeEl?._flowCanvas;
    if (!canvas || !Array.isArray(canvas.wires) || typeof canvas.removeWire !== 'function') return;
    const pins = new Set(Array.from(rowEl.querySelectorAll('.wire-pin')));
    if (pins.size === 0) return;
    const matching = canvas.wires.filter(w => pins.has(w.inPin) || pins.has(w.outPin));
    for (const w of matching) {
        canvas.removeWire(w.id);
    }
}

function createDimPinRowEl(idx, { hasIn = true, hasOut = true } = {}) {
    const row = document.createElement('div');
    row.className = 'dim-signal-pin-row';
    row.dataset.pinIndex = String(idx);

    const leftPart = hasIn
        ? `<div class="dim-pin-side dim-pin-side--left">
               <span class="wire-pin wire-pin--signal wire-in"
                     data-pin="in"
                     data-pin-kind="signal"
                     data-pin-name="sig_in_${idx}"
                     title="Signal Input #${idx}"></span>
               <span class="socket-label socket-label--sig">In ${idx}</span>
           </div>`
        : `<div class="dim-pin-side dim-pin-side--left"></div>`;

    const rightPart = hasOut
        ? `<div class="dim-pin-side dim-pin-side--right">
               <span class="socket-label socket-label--sig">Out ${idx}</span>
               <span class="wire-pin wire-pin--signal wire-pin--out wire-out"
                     data-pin="out"
                     data-pin-kind="signal"
                     data-pin-name="sig_out_${idx}"
                     title="Signal Output #${idx}"></span>
           </div>`
        : `<div class="dim-pin-side dim-pin-side--right"></div>`;

    row.innerHTML = `${leftPart}${rightPart}`;
    return row;
}

export function syncDimensionSignalRows({ container, nodeEl, count, hasIn = true, hasOut = true }) {
    if (!container) return 1;
    const target = clampDimPinCount(count, 1);
    while (container.children.length < target) {
        const nextIdx = container.children.length + 1;
        container.appendChild(createDimPinRowEl(nextIdx, { hasIn, hasOut }));
    }
    while (container.children.length > target) {
        const lastRow = container.lastElementChild;
        if (!lastRow) break;
        removeAttachedWiresForRow(nodeEl, lastRow);
        lastRow.remove();
    }
    requestAnimationFrame(() => nodeEl?._flowCanvas?.updateWires?.());
    return target;
}
