function esc(s) {
    return String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

export function isNumericElemType(elemType = 'double') {
    const t = String(elemType || 'double').trim().toLowerCase();
    return t === 'double' || t === 'float' || t === 'int' || t === 'long';
}

export function splitBalancedCollectionItems(raw) {
    if (Array.isArray(raw)) {
        return raw.map(v => String(v ?? '').trim());
    }
    const text = String(raw ?? '').trim();
    if (!text) return [];
    let body = text;
    if ((body.startsWith('[') && body.endsWith(']')) || (body.startsWith('{') && body.endsWith('}'))) {
        body = body.slice(1, -1);
    }
    const out = [];
    let cur = '';
    let depth = 0;
    let inQuote = false;
    let qChar = '';
    const flush = () => {
        const t = cur.trim();
        cur = '';
        if (!t) return;
        if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
            out.push(t.slice(1, -1));
        } else {
            out.push(t);
        }
    };
    for (let i = 0; i < body.length; i++) {
        const ch = body[i];
        if (!inQuote && (ch === '"' || ch === "'")) {
            inQuote = true;
            qChar = ch;
            cur += ch;
            continue;
        }
        if (inQuote) {
            if (ch === '\\' && i + 1 < body.length) {
                cur += ch + body[++i];
                continue;
            }
            if (ch === qChar) inQuote = false;
            cur += ch;
            continue;
        }
        if (ch === '[' || ch === '{' || ch === '(') { depth++; cur += ch; continue; }
        if (ch === ']' || ch === '}' || ch === ')') { depth = Math.max(0, depth - 1); cur += ch; continue; }
        if (depth === 0 && (ch === ',' || ch === ';' || ch === '\n' || ch === '\r')) {
            flush();
            continue;
        }
        cur += ch;
    }
    flush();
    return out;
}

export function defaultCollectionValueForType(elemType = 'double') {
    const t = String(elemType || 'double').trim().toLowerCase();
    if (t === 'string' || t === 'std::string') return '""';
    if (t === 'char') return 'a';
    if (t === 'bool') return 'false';
    if (t.startsWith('array') || t.startsWith('vector')) return '[0, 0]';
    if (!isNumericElemType(t)) return '{}';
    return 0;
}

export function parseMatrixNumbers(raw, expectedLen = 0, elemType = 'double') {
    const isNum = isNumericElemType(elemType);
    if (!isNum) {
        const list = splitBalancedCollectionItems(raw);
        const fb = defaultCollectionValueForType(elemType);
        if (expectedLen > 0) {
            if (list.length === 1 && expectedLen > 1) {
                return Array.from({ length: expectedLen }, () => list[0]);
            }
            const out = new Array(expectedLen).fill(String(fb));
            for (let i = 0; i < Math.min(list.length, expectedLen); i++) {
                out[i] = list[i];
            }
            return out;
        }
        return list;
    }

    let arr = [];
    if (Array.isArray(raw)) {
        arr = raw.map(v => {
            const n = Number(v);
            return Number.isFinite(n) ? n : 0;
        });
    } else {
        const cleaned = String(raw ?? '')
            .replace(/[\[\];\r\n]/g, ',')
            .split(',')
            .map(s => s.trim())
            .filter(Boolean);
        arr = cleaned.map(tok => {
            const n = Number(tok);
            return Number.isFinite(n) ? n : 0;
        });
    }
    if (expectedLen > 0) {
        if (arr.length === 1 && expectedLen > 1) {
            return Array.from({ length: expectedLen }, () => arr[0]);
        }
        const out = new Array(expectedLen).fill(0);
        for (let i = 0; i < Math.min(arr.length, expectedLen); i++) {
            out[i] = arr[i];
        }
        return out;
    }
    return arr;
}

export function formatNumberCompact(v, elemType = 'double') {
    if (!isNumericElemType(elemType)) {
        const s = String(v ?? '');
        if (String(elemType).toLowerCase() === 'char') return s ? s[0] : ' ';
        return s;
    }
    const n = Number(v);
    if (!Number.isFinite(n)) return '0';
    if (elemType === 'int' || elemType === 'long') return String(Math.trunc(n));
    if (Math.abs(n - Math.round(n)) < 1e-6) return String(Math.round(n));
    return Number(n.toFixed(3)).toString();
}

export function computeMatrixStats(data) {
    const list = Array.isArray(data) ? data : [];
    if (list.length === 0) return { min: 0, max: 0, norm: 0, maxAbs: 1 };
    let min = Infinity;
    let max = -Infinity;
    let sq = 0;
    for (const v of list) {
        const n = Number(v) || 0;
        if (n < min) min = n;
        if (n > max) max = n;
        sq += n * n;
    }
    const maxAbs = Math.max(Math.abs(min), Math.abs(max), 1e-9);
    return { min, max, norm: Math.sqrt(sq), maxAbs };
}

function cellHeatStyle(val, maxAbs, isGpu) {
    const n = Number(val) || 0;
    if (Math.abs(n) < 1e-9) {
        return {
            bg: 'rgba(15, 23, 42, 0.72)',
            border: isGpu ? 'rgba(52, 211, 153, 0.22)' : 'rgba(148, 163, 184, 0.22)',
            fg: '#94a3b8'
        };
    }
    const intensity = Math.min(1, Math.abs(n) / Math.max(maxAbs, 1e-9));
    const alpha = (0.14 + intensity * 0.44).toFixed(2);
    if (n > 0) {
        return isGpu
            ? { bg: `rgba(16, 185, 129, ${alpha})`, border: 'rgba(52, 211, 153, 0.48)', fg: '#ecfdf5' }
            : { bg: `rgba(56, 189, 248, ${alpha})`, border: 'rgba(56, 189, 248, 0.48)', fg: '#f0f9ff' };
    }
    return {
        bg: `rgba(244, 63, 94, ${alpha})`,
        border: 'rgba(251, 113, 133, 0.48)',
        fg: '#fff1f2'
    };
}

function attachDragScroll(scrollEl) {
    if (!scrollEl) return;
    scrollEl.addEventListener('mousedown', (e) => {
        if (e.button !== 0) return;
        // Prevent GraphCanvas world pan/node drag while dragging inside the Matrix view
        e.stopPropagation();
        const startX = e.clientX;
        const startY = e.clientY;
        const startLeft = scrollEl.scrollLeft;
        const startTop = scrollEl.scrollTop;
        let dragging = false;

        const onMove = (ev) => {
            const dx = ev.clientX - startX;
            const dy = ev.clientY - startY;
            if (!dragging && (Math.abs(dx) > 3 || Math.abs(dy) > 3)) {
                dragging = true;
                scrollEl.classList.add('is-panning');
                if (document.activeElement && scrollEl.contains(document.activeElement)) {
                    document.activeElement.blur();
                }
            }
            if (dragging) {
                ev.preventDefault();
                scrollEl.scrollLeft = startLeft - dx;
                scrollEl.scrollTop = startTop - dy;
            }
        };

        const onUp = () => {
            window.removeEventListener('mousemove', onMove);
            window.removeEventListener('mouseup', onUp);
            if (dragging) {
                scrollEl.classList.remove('is-panning');
                // Suppress click-focus immediately after drag-panning
                const cancelClick = (ce) => {
                    ce.preventDefault();
                    ce.stopPropagation();
                };
                scrollEl.addEventListener('click', cancelClick, { capture: true, once: true });
                setTimeout(() => scrollEl.removeEventListener('click', cancelClick, { capture: true }), 0);
            }
        };

        window.addEventListener('mousemove', onMove);
        window.addEventListener('mouseup', onUp);
    });
}

/**
 * Renders an interactive bracketed 2D Matrix Grid with signed heatmap shading & drag-to-scroll (no scrollbars).
 */
export function renderMatrixGrid({
    container,
    rows = 3,
    cols = 3,
    data = [],
    elemType = 'double',
    isGpu = false,
    editable = true,
    maxPreviewDim = 24,
    onCellCommit = null
} = {}) {
    if (!container) return;
    const R = Math.max(1, Math.trunc(rows) || 1);
    const C = Math.max(1, Math.trunc(cols) || 1);
    const isNum = isNumericElemType(elemType);
    const vals = parseMatrixNumbers(data, R * C, elemType);
    const stats = isNum ? computeMatrixStats(vals) : { min: 0, max: 0, norm: 0, maxAbs: 1 };

    const viewR = Math.min(R, maxPreviewDim);
    const viewC = Math.min(C, maxPreviewDim);
    const clipped = R > viewR || C > viewC;

    const textCellStyle = (val) => {
        const s = String(val ?? '').trim();
        if (!s || s === '{}' || s === '""') {
            return { bg: 'rgba(15, 23, 42, 0.72)', border: 'rgba(148, 163, 184, 0.22)', fg: '#94a3b8' };
        }
        return isGpu
            ? { bg: 'rgba(16, 185, 129, 0.16)', border: 'rgba(52, 211, 153, 0.42)', fg: '#ecfdf5' }
            : { bg: 'rgba(139, 92, 246, 0.18)', border: 'rgba(167, 139, 250, 0.44)', fg: '#f5f3ff' };
    };

    const colHdrs = Array.from({ length: viewC }, (_, c) => `<th class="mviz-col-hdr">c${c}</th>`).join('');
    let rowsHtml = '';
    for (let r = 0; r < viewR; r++) {
        let cells = `<th class="mviz-row-hdr">r${r}</th>`;
        for (let c = 0; c < viewC; c++) {
            const idx = r * C + c;
            const v = vals[idx] ?? (isNum ? 0 : '');
            const st = isNum ? cellHeatStyle(v, stats.maxAbs, isGpu) : textCellStyle(v);
            const disp = formatNumberCompact(v, elemType);
            cells += `
                <td class="mviz-td">
                    <input type="text"
                           class="mviz-cell"
                           data-row="${r}"
                           data-col="${c}"
                           value="${esc(disp)}"
                           title="[${r},${c}] = ${esc(v)}"
                           ${editable ? '' : 'readonly'}
                           style="background:${st.bg};border-color:${st.border};color:${st.fg};">
                </td>
            `;
        }
        rowsHtml += `<tr>${cells}</tr>`;
    }

    container.innerHTML = `
        <div class="mviz-wrap ${isGpu ? 'is-gpu' : ''}">
            <div class="mviz-bracket mviz-bracket--left" aria-hidden="true"></div>
            <div class="mviz-table-scroll">
                <table class="mviz-table">
                    <thead><tr><th class="mviz-corner">${R}×${C}</th>${colHdrs}</tr></thead>
                    <tbody>${rowsHtml}</tbody>
                </table>
            </div>
            <div class="mviz-bracket mviz-bracket--right" aria-hidden="true"></div>
        </div>
        <div class="mviz-meta-bar">
            ${isNum
                ? `<span>min:${formatNumberCompact(stats.min, elemType)}</span><span>max:${formatNumberCompact(stats.max, elemType)}</span><span>‖M‖:${stats.norm.toFixed(2)}</span>`
                : `<span>type:${esc(elemType)}</span><span>cells:${R * C}</span>`}
            ${clipped ? `<span class="mviz-clip-tag">${viewR}×${viewC} of ${R}×${C}</span>` : ''}
        </div>
    `;

    attachDragScroll(container.querySelector('.mviz-table-scroll'));

    if (editable) {
        container.querySelectorAll('.mviz-cell').forEach(inp => {
            inp.addEventListener('change', () => {
                const r = parseInt(inp.dataset.row, 10) || 0;
                const c = parseInt(inp.dataset.col, 10) || 0;
                let finalVal;
                if (isNum) {
                    const rawNum = Number(inp.value.trim());
                    const val = Number.isFinite(rawNum) ? rawNum : 0;
                    finalVal = (elemType === 'int' || elemType === 'long') ? Math.trunc(val) : val;
                } else {
                    const rawTxt = inp.value;
                    finalVal = String(elemType).toLowerCase() === 'char' ? (rawTxt ? rawTxt[0] : ' ') : rawTxt;
                }
                const idx = r * C + c;
                vals[idx] = finalVal;
                const nextStats = isNum ? computeMatrixStats(vals) : null;
                container.querySelectorAll('.mviz-cell').forEach(cellEl => {
                    const cr = parseInt(cellEl.dataset.row, 10) || 0;
                    const cc = parseInt(cellEl.dataset.col, 10) || 0;
                    const cv = vals[cr * C + cc] ?? (isNum ? 0 : '');
                    const st = isNum ? cellHeatStyle(cv, nextStats.maxAbs, isGpu) : textCellStyle(cv);
                    cellEl.style.background = st.bg;
                    cellEl.style.borderColor = st.border;
                    cellEl.style.color = st.fg;
                    cellEl.title = `[${cr},${cc}] = ${cv}`;
                });
                onCellCommit?.(r, c, finalVal, vals.slice());
            });
            inp.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    inp.blur();
                }
            });
        });
    }
}

/**
 * Opens an expanded interactive visual Matrix inspector/editor modal (supports larger grids).
 */
export function openMatrixModal({
    title = 'Matrix Inspector',
    name = 'mat',
    rows = 3,
    cols = 3,
    data = [],
    elemType = 'double',
    isGpu = false,
    editable = true,
    onCellCommit = null
} = {}) {
    const existing = document.getElementById('flowMatrixModalOverlay');
    if (existing) existing.remove();

    const overlay = document.createElement('div');
    overlay.id = 'flowMatrixModalOverlay';
    overlay.className = 'lspace-overlay';
    overlay.innerHTML = `
        <div class="lspace-modal mviz-modal ${isGpu ? 'is-gpu' : ''}" role="dialog" aria-modal="true">
            <div class="lspace-header">
                <span class="lspace-title">${esc(title)} — $${esc(name)} [${rows}×${cols}] (${esc(elemType)})</span>
                <button type="button" class="lspace-close" title="Close">×</button>
            </div>
            <div class="mviz-modal-body"></div>
        </div>
    `;
    document.body.appendChild(overlay);

    const bodyEl = overlay.querySelector('.mviz-modal-body');
    renderMatrixGrid({
        container: bodyEl,
        rows,
        cols,
        data,
        elemType,
        isGpu,
        editable,
        maxPreviewDim: 24,
        onCellCommit
    });

    const close = () => {
        window.removeEventListener('keydown', onKey);
        overlay.remove();
    };
    const onKey = (e) => {
        if (e.key === 'Escape') {
            e.preventDefault();
            close();
        }
    };
    window.addEventListener('keydown', onKey);
    overlay.querySelector('.lspace-close').addEventListener('click', close);
    overlay.addEventListener('mousedown', (e) => {
        if (e.target === overlay) close();
    });
}
