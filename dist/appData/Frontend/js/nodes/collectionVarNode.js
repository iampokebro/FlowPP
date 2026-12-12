import { generateNodeId, registerNode, unregisterNode, getID } from '../getID.js';
import { fetchVarSpaces, fetchSpaceVars, getCachedVarSpaces, subscribeVarSpaces } from '../varSpaceRegistry.js';
import { rankFuzzyItems } from '../fuzzySearch.js';
import { attachSearchableTypePicker, buildTypeOptionList } from '../typePicker.js';
import {
    beginWork,
    emitSignal,
    endWork,
    getRunEpoch,
    isCycleStopped,
    nextCycleId,
    readInputPinValue,
    reportNodeError
} from '../flowEngine.js';
import {
    isNumericElemType,
    splitBalancedCollectionItems,
    defaultCollectionValueForType,
    parseMatrixNumbers,
    formatNumberCompact,
    renderMatrixGrid,
    openMatrixModal
} from './matrixVisualizer.js';

let colVarCounter = 0;

function esc(s) {
    return String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function attachSpaceDropdown(spaceInput, spaceDropdown, isLockedFn, onPick) {
    if (!spaceInput || !spaceDropdown) return;
    const render = () => {
        const q = spaceInput.value.trim();
        const ranked = rankFuzzyItems(getCachedVarSpaces(), q, (s) => [
            { text: s.Name, weight: 1.4 },
            { text: s.Global ? 'global' : 'local', weight: 0.85, tag: 'related' }
        ]);
        if (ranked.length === 0) {
            spaceDropdown.innerHTML = `<div class="sfunc-option-empty">Global</div>`;
            return;
        }
        spaceDropdown.innerHTML = ranked.map(({ item: s }) => `
            <div class="sfunc-option" data-space="${esc(s.Name)}">
                <span class="sfunc-option-name">${esc(s.Name)}</span>
                <span class="sfunc-option-meta">${s.Global ? 'global' : 'local'}</span>
            </div>
        `).join('');
        spaceDropdown.querySelectorAll('.sfunc-option').forEach(opt => {
            opt.addEventListener('mousedown', (e) => {
                e.preventDefault();
                spaceInput.value = opt.dataset.space;
                spaceDropdown.classList.add('hidden');
                onPick?.(opt.dataset.space);
            });
        });
    };
    spaceInput.addEventListener('focus', async () => {
        if (isLockedFn()) return;
        await fetchVarSpaces();
        render();
        spaceDropdown.classList.remove('hidden');
    });
    spaceInput.addEventListener('input', () => {
        if (isLockedFn()) return;
        render();
        spaceDropdown.classList.remove('hidden');
    });
    spaceInput.addEventListener('blur', () => {
        setTimeout(() => spaceDropdown.classList.add('hidden'), 120);
        if (!spaceInput.value.trim()) spaceInput.value = 'Global';
        onPick?.(spaceInput.value.trim() || 'Global');
    });
}

function renderSequencePills(container, data, elemType, kind, isGpu) {
    if (!container) return;
    const list = Array.isArray(data) ? data : [];
    const maxShow = 16;
    const shown = list.slice(0, maxShow);
    if (shown.length === 0) {
        container.innerHTML = `<span class="cvar-pill-empty">Empty ${esc(kind)} [0]</span>`;
        return;
    }
    const pills = shown.map((v, i) => `
        <span class="cvar-pill ${isGpu ? 'is-gpu' : ''}" title="[${i}] = ${v}">
            <em>${i}</em>${esc(formatNumberCompact(v, elemType))}
        </span>
    `).join('');
    const more = list.length > maxShow ? `<span class="cvar-pill-more">+${list.length - maxShow} more (${list.length})</span>` : '';
    container.innerHTML = `${pills}${more}`;
}

function generatePreset(kind, preset, rows, cols, elemType) {
    const len = kind === 'matrix' ? rows * cols : Math.max(1, cols);
    const isNum = isNumericElemType(elemType);
    const vals = [];
    if (!isNum) {
        const low = String(elemType || '').toLowerCase();
        if (low === 'string' || low === 'std::string') {
            for (let i = 0; i < len; i++) vals.push(preset === 'zeros' ? '' : `item_${i + 1}`);
        } else if (low === 'char') {
            for (let i = 0; i < len; i++) vals.push(String.fromCharCode(97 + (i % 26)));
        } else if (low === 'bool') {
            for (let i = 0; i < len; i++) vals.push(i % 2 === 0 ? 'true' : 'false');
        } else if (low.startsWith('array') || low.startsWith('vector')) {
            for (let i = 0; i < len; i++) vals.push(`[${i}, ${i + 1}]`);
        } else {
            for (let i = 0; i < len; i++) vals.push('{}');
        }
        return vals;
    }
    if (preset === 'identity') {
        for (let r = 0; r < rows; r++) {
            for (let c = 0; c < cols; c++) vals.push(r === c ? 1 : 0);
        }
    } else if (preset === 'seq') {
        for (let i = 0; i < len; i++) vals.push(i + 1);
    } else if (preset === 'rand') {
        for (let i = 0; i < len; i++) {
            const rv = elemType === 'int'
                ? Math.floor(Math.random() * 19) - 9
                : Number(((Math.random() * 4) - 2).toFixed(2));
            vals.push(rv);
        }
    } else {
        for (let i = 0; i < len; i++) vals.push(0);
    }
    return vals;
}

function defaultSeqCsvForType(normKind, elemType) {
    const low = String(elemType || 'double').trim().toLowerCase();
    if (low === 'string' || low === 'std::string') return '"a", "b", "c"';
    if (low === 'char') return 'a, b, c, d';
    if (low === 'bool') return 'true, false, true, false';
    if (low.startsWith('array') || low.startsWith('vector')) return '[1, 2], [3, 4]';
    if (!isNumericElemType(low)) return '{}, {}';
    return normKind === 'vector' ? '1, 2, 3, 4' : '0, 0, 0, 0';
}

export function buildCollectionVarNode({
    kind = 'array', // 'array' | 'vector' | 'matrix'
    isGpu = false,
    spaceName = '',
    varName = '',
    elemType = '',
    rows = 3,
    cols = 3,
    size = 4,
    fill = ''
} = {}) {
    colVarCounter++;
    const normKind = (kind === 'matrix' || kind === 'vector') ? kind : 'array';
    const gpuFlag = Boolean(isGpu);
    const defaultSpace = gpuFlag ? 'GPU' : 'Global';
    const initialSpace = (spaceName ?? '').trim();
    const defaultPrefix = normKind === 'matrix' ? 'mat' : (normKind === 'vector' ? 'vec' : 'arr');
    const initialName = (varName || `${gpuFlag ? 'g' : ''}${defaultPrefix}${colVarCounter}`).trim();
    const initialElemType = String(elemType || '').trim() || (gpuFlag ? 'float' : 'double');

    const initRows = normKind === 'matrix' ? Math.max(1, parseInt(rows, 10) || 3) : 1;
    const initCols = normKind === 'matrix'
        ? Math.max(1, parseInt(cols, 10) || 3)
        : Math.max(1, parseInt(size || cols, 10) || 4);

    const initialCsv = (fill !== undefined && fill !== null && String(fill).trim() !== '')
        ? String(fill).trim()
        : '';

    const kindTitle = normKind === 'matrix' ? 'Matrix' : (normKind === 'vector' ? 'Vector' : 'Array');
    const fullLabel = `${gpuFlag ? 'GPU ' : ''}${kindTitle}`;
    const nodeTypeName = gpuFlag
        ? (normKind === 'matrix' ? 'gpuCreateMatrix' : (normKind === 'vector' ? 'gpuCreateVector' : 'gpuCreateArray'))
        : (normKind === 'matrix' ? 'createMatrix' : (normKind === 'vector' ? 'createVector' : 'createArray'));

    const nodeEl = document.createElement('div');
    const nodeId = generateNodeId(`cv_${normKind}`);
    nodeEl.className = `bp-node var-node var-init-node cvar-node cvar-node--${normKind}${gpuFlag ? ' gpu-dim-node' : ''}`;
    nodeEl.dataset.nodeId = nodeId;
    if (gpuFlag) nodeEl.dataset.dimension = 'gpu';

    nodeEl.innerHTML = `
        <div class="bp-header">
            <div class="bp-title">
                ${!gpuFlag ? `<span class="wire-pin wire-pin--data wire-in" data-pin="in" data-pin-kind="data" data-pin-name="space_in" title="Optional LocalSpace / Global Input"></span>` : ''}
                <span class="exec-pin"></span>
                <span class="var-node-title">${esc(fullLabel)} : ${esc(initialName)}</span>
                ${gpuFlag ? '<span class="ws-dim-badge is-gpu">GPU VRAM</span>' : '<span class="ws-dim-badge is-coding">Var</span>'}
            </div>
            <div class="lspace-header-actions">
                ${normKind === 'matrix' ? `<button type="button" class="btn-ide-win btn-cvar-expand" title="Expand Visual Matrix Grid">⛶</button>` : ''}
                <div class="bp-socket-stack">
                    <div class="bp-socket-row">
                        <span class="socket-label socket-label--data">${normKind === 'matrix' ? 'Mat' : (normKind === 'vector' ? 'Vec' : 'Arr')}</span>
                        <span class="wire-pin wire-pin--data wire-pin--out wire-out"
                              data-pin="out"
                              data-pin-kind="data"
                              data-pin-name="var_out"
                              title="Container Snapshot Output"></span>
                    </div>
                </div>
                <button type="button" class="btn-remove" title="Remove Node">×</button>
            </div>
        </div>
        <div class="bp-body var-body-compact">
            ${!gpuFlag ? `
                <div class="sfunc-picker">
                    <input type="text" class="inp-var-space" value="${esc(initialSpace)}" placeholder="Space (Global)" autocomplete="off">
                    <div class="sfunc-dropdown var-space-dropdown hidden"></div>
                </div>
            ` : ''}
            <div class="var-row-2col">
                <div class="param-wire-row" style="flex:1;min-width:0;">
                    <span class="wire-pin wire-pin--data wire-in"
                          data-pin="in"
                          data-pin-kind="data"
                          data-pin-name="type_in"
                          title="Type Instance Input (connect Vector / Array / Struct)"></span>
                    <div class="sfunc-picker cvar-elem-picker" style="flex:1;min-width:0;">
                        <input type="text" class="lspace-input inp-cvar-elem" value="${esc(initialElemType)}" placeholder="Type..." autocomplete="off" spellcheck="false">
                        <div class="sfunc-dropdown cvar-elem-dropdown hidden"></div>
                    </div>
                </div>
                <input type="text" class="inp-var-name inp-cvar-name" value="${esc(initialName)}" placeholder="Name...">
            </div>
            ${normKind === 'matrix' ? `
                <div class="cvar-dims-row">
                    <label class="cvar-dim-field">R<input type="number" class="lspace-input inp-cvar-rows" min="1" max="512" value="${initRows}"></label>
                    <span class="cvar-dim-x">×</span>
                    <label class="cvar-dim-field">C<input type="number" class="lspace-input inp-cvar-cols" min="1" max="512" value="${initCols}"></label>
                    <button type="button" class="cvar-preset-btn" data-preset="zeros" title="Fill 0">0</button>
                    <button type="button" class="cvar-preset-btn" data-preset="identity" title="Identity Matrix">I</button>
                    <button type="button" class="cvar-preset-btn" data-preset="seq" title="1..N">1..N</button>
                    <button type="button" class="cvar-preset-btn" data-preset="rand" title="Random">Rnd</button>
                </div>
                <div class="cvar-matrix-host"></div>
            ` : `
                <div class="var-row-2col cvar-size-row" style="margin-top:4px;">
                    <input type="number" class="lspace-input inp-cvar-size" min="1" max="16777216" value="${initCols}" title="Length">
                    <input type="text" class="inp-var-val inp-cvar-fill" value="${esc(initialCsv)}" placeholder="Values">
                </div>
                <div class="cvar-seq-host"></div>
            `}
            <div class="var-row-action" style="margin-top:4px;">
                <button type="button" class="btn-var-exec btn-cvar-create">${gpuFlag ? 'Upload' : 'Create'}</button>
                <button type="button" class="btn-var-exec btn-cvar-read" style="background:rgba(16,185,129,0.2);color:#6ee7b7;border-color:rgba(16,185,129,0.4);">Read</button>
            </div>
            <div class="var-status-bar">
                <span class="node-timing">⏱ Init</span>
                <span class="var-status-msg">${gpuFlag ? 'cl_mem' : `Space: ${esc(initialSpace || defaultSpace)}`}</span>
            </div>
        </div>
    `;

    const titleEl = nodeEl.querySelector('.var-node-title');
    const spaceInPin = nodeEl.querySelector('.wire-pin[data-pin-name="space_in"]');
    const typeInPin = nodeEl.querySelector('.wire-pin[data-pin-name="type_in"]');
    const spaceInput = nodeEl.querySelector('.inp-var-space');
    const spaceDropdown = nodeEl.querySelector('.var-space-dropdown');
    const elemSel = nodeEl.querySelector('.inp-cvar-elem');
    const elemDropdown = nodeEl.querySelector('.cvar-elem-dropdown');
    const nameInp = nodeEl.querySelector('.inp-cvar-name');
    const rowsInp = nodeEl.querySelector('.inp-cvar-rows');
    const colsInp = nodeEl.querySelector('.inp-cvar-cols');
    const sizeInp = nodeEl.querySelector('.inp-cvar-size');
    const fillInp = nodeEl.querySelector('.inp-cvar-fill');
    const matrixHost = nodeEl.querySelector('.cvar-matrix-host');
    const seqHost = nodeEl.querySelector('.cvar-seq-host');
    const expandBtn = nodeEl.querySelector('.btn-cvar-expand');
    const createBtn = nodeEl.querySelector('.btn-cvar-create');
    const readBtn = nodeEl.querySelector('.btn-cvar-read');
    const outPin = nodeEl.querySelector('.wire-pin[data-pin-name="var_out"]');
    const timingEl = nodeEl.querySelector('.node-timing');
    const statusEl = nodeEl.querySelector('.var-status-msg');

    let wiredSpace = '';
    let currentRows = initRows;
    let currentCols = initCols;
    let currentData = parseMatrixNumbers(initialCsv, normKind === 'matrix' ? initRows * initCols : initCols, initialElemType);
    let snapshotValue = '';

    const detachElemPicker = attachSearchableTypePicker({
        inputEl: elemSel,
        dropdownEl: elemDropdown,
        getOptions: () => buildTypeOptionList({
            mode: gpuFlag ? 'gpuType' : 'collectionElem',
            dimension: gpuFlag ? 'gpu' : 'coding'
        }),
        onPicked: () => {
            refreshVisual();
        }
    });

    const effectiveSpace = () => gpuFlag ? 'GPU' : (wiredSpace || spaceInput?.value.trim() || 'Global');

    const updateTitle = () => {
        const vname = nameInp.value.trim();
        titleEl.textContent = vname ? `${fullLabel} : ${vname}` : `${fullLabel} #${colVarCounter}`;
    };
    nameInp.addEventListener('input', updateTitle);

    const syncSnapshot = () => {
        const curElem = elemSel.value.trim() || (gpuFlag ? 'float' : 'double');
        if (normKind === 'matrix') {
            snapshotValue = `[${currentRows}x${currentCols}: ${currentData.slice(0, 12).map(v => formatNumberCompact(v, curElem)).join(', ')}${currentData.length > 12 ? '...' : ''}]`;
        } else {
            snapshotValue = `[${currentData.map(v => formatNumberCompact(v, curElem)).join(', ')}]`;
        }
        if (outPin) {
            outPin.dataset.storedValue = snapshotValue;
            outPin.dataset.varType = normKind;
            outPin.dataset.elemType = curElem;
            outPin.dataset.fullType = `${normKind}<${curElem}>`;
        }
        // Notify downstream containers chained to this output pin
        document.querySelectorAll(`.wire-pin[data-connected-from-id="${CSS.escape(nodeId)}"]`).forEach((dstPin) => {
            if (dstPin.dataset.pinName === 'type_in') {
                dstPin.closest('.bp-node')?.dispatchEvent(new CustomEvent('wire-connection-change', {
                    detail: { sourceNodeId: nodeId, sourcePinName: 'var_out', sourcePinKind: 'data', inPin: dstPin, outPin }
                }));
            }
        });
    };

    const commitCellToBackend = async (r, c, val) => {
        const vname = nameInp.value.trim();
        if (!vname) return;
        try {
            if (gpuFlag) {
                await fetch(`app://func?Call=gpu&CMD=setBufferCell&Name=${encodeURIComponent(vname)}&Row=${r}&Col=${c}&Val=${encodeURIComponent(val)}`);
            } else {
                await fetch(`app://func?Call=lvSpace&SName=${encodeURIComponent(effectiveSpace())}&VName=${encodeURIComponent(vname)}&CMD=SET_CELL&Row=${r}&Col=${c}&Val=${encodeURIComponent(val)}`);
                await fetchVarSpaces();
            }
            statusEl.style.color = '#4ade80';
            statusEl.textContent = `[${r},${c}] = ${val}`;
        } catch (err) {
            statusEl.style.color = '#f87171';
            statusEl.textContent = err.message;
        }
    };

    const refreshVisual = () => {
        const curElem = elemSel.value.trim() || 'double';
        if (normKind === 'matrix') {
            currentRows = Math.max(1, parseInt(rowsInp.value, 10) || 1);
            currentCols = Math.max(1, parseInt(colsInp.value, 10) || 1);
            currentData = parseMatrixNumbers(currentData, currentRows * currentCols, curElem);
            renderMatrixGrid({
                container: matrixHost,
                rows: currentRows,
                cols: currentCols,
                data: currentData,
                elemType: curElem,
                isGpu: gpuFlag,
                editable: true,
                maxPreviewDim: 24,
                onCellCommit: (r, c, val, nextArr) => {
                    currentData = nextArr;
                    syncSnapshot();
                    commitCellToBackend(r, c, val);
                }
            });
        } else {
            const len = Math.max(1, parseInt(sizeInp.value, 10) || 1);
            const rawVals = isNumericElemType(curElem)
                ? parseMatrixNumbers(fillInp.value, 0, curElem)
                : splitBalancedCollectionItems(fillInp.value);
            if (rawVals.length > 0) {
                currentData = parseMatrixNumbers(rawVals, normKind === 'vector' ? Math.max(len, rawVals.length) : len, curElem);
                if (normKind === 'vector' && rawVals.length !== len) {
                    sizeInp.value = String(currentData.length);
                }
            } else {
                currentData = parseMatrixNumbers(currentData, len, curElem);
            }
            renderSequencePills(seqHost, currentData, curElem, normKind, gpuFlag);
        }
        syncSnapshot();
    };

    const resolveSourceInstanceType = (srcNodeId, srcPinName) => {
        if (!srcNodeId) return '';
        const srcEntry = getID(srcNodeId);
        const srcData = srcEntry?.getData?.();
        if (srcData) {
            if (srcData.kind === 'vector' || srcData.kind === 'array' || srcData.kind === 'matrix') {
                return `${srcData.kind}<${srcData.elemType || 'double'}>`;
            }
            if (srcData.nodeType === 'structUse' && srcData.parentStruct) {
                return srcData.parentStruct;
            }
            if (srcData.nodeType === 'structDef' && srcData.structName) {
                return srcData.structName;
            }
            if (srcData.varType) {
                return srcData.varType;
            }
        }
        const srcEl = document.querySelector(`.bp-node[data-node-id="${CSS.escape(srcNodeId)}"]`);
        const srcPinEl = srcEl?.querySelector(`.wire-pin[data-pin="out"][data-pin-name="${CSS.escape(srcPinName || 'var_out')}"]`)
            || srcEl?.querySelector(`.wire-pin[data-pin="out"][data-pin-kind="data"]`);
        return srcPinEl?.dataset.fullType || srcPinEl?.dataset.structName || srcPinEl?.dataset.varType || '';
    };

    const syncWiredType = () => {
        if (!typeInPin) return;
        const srcId = typeInPin.dataset.connectedFromId;
        if (srcId) {
            const derived = resolveSourceInstanceType(srcId, typeInPin.dataset.connectedFromPin);
            if (derived && elemSel.value !== derived) {
                elemSel.value = derived;
            }
            elemSel.readOnly = true;
            refreshVisual();
        } else {
            elemSel.readOnly = false;
        }
    };

    nodeEl.addEventListener('wire-connection-change', (e) => {
        if (e?.detail?.inPin === typeInPin || !e?.detail?.inPin) {
            syncWiredType();
        }
        if (!gpuFlag && spaceInput && (e?.detail?.inPin === spaceInPin || !e?.detail?.inPin)) {
            if (spaceInPin?.dataset.connectedFromId) {
                const raw = spaceInPin.dataset.storedValue || '';
                const matched = getCachedVarSpaces().find(s => s.Address === raw || s.Name === raw);
                if (matched) {
                    wiredSpace = matched.Name;
                    spaceInput.value = matched.Name;
                    spaceInput.readOnly = true;
                }
            } else {
                wiredSpace = '';
                spaceInput.readOnly = false;
            }
        }
    });

    if (!gpuFlag && spaceInput) {
        attachSpaceDropdown(spaceInput, spaceDropdown, () => Boolean(wiredSpace), (sp) => {
            statusEl.style.color = '#94a3b8';
            statusEl.textContent = `Space: ${sp}`;
        });
    }

    if (normKind === 'matrix') {
        rowsInp.addEventListener('change', refreshVisual);
        colsInp.addEventListener('change', refreshVisual);
        elemSel.addEventListener('change', refreshVisual);
        nodeEl.querySelectorAll('.cvar-preset-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                currentRows = Math.max(1, parseInt(rowsInp.value, 10) || 1);
                currentCols = Math.max(1, parseInt(colsInp.value, 10) || 1);
                currentData = generatePreset('matrix', btn.dataset.preset, currentRows, currentCols, elemSel.value);
                refreshVisual();
                declareVar();
            });
        });
        expandBtn?.addEventListener('click', () => {
            openMatrixModal({
                title: fullLabel,
                name: nameInp.value.trim() || 'mat',
                rows: currentRows,
                cols: currentCols,
                data: currentData,
                elemType: elemSel.value,
                isGpu: gpuFlag,
                editable: true,
                onCellCommit: (r, c, val, nextArr) => {
                    currentData = nextArr;
                    refreshVisual();
                    commitCellToBackend(r, c, val);
                }
            });
        });
    } else {
        sizeInp.addEventListener('change', refreshVisual);
        fillInp.addEventListener('input', refreshVisual);
        elemSel.addEventListener('change', refreshVisual);
    }

    const declareVar = async () => {
        const vname = nameInp.value.trim();
        if (!vname) {
            statusEl.style.color = '#f87171';
            statusEl.textContent = 'Variable name required';
            return { ok: false, error: 'Variable name required' };
        }
        const et = elemSel.value || 'double';
        const r = normKind === 'matrix' ? Math.max(1, parseInt(rowsInp.value, 10) || 1) : 1;
        const c = normKind === 'matrix'
            ? Math.max(1, parseInt(colsInp.value, 10) || 1)
            : Math.max(1, parseInt(sizeInp.value, 10) || currentData.length || 1);
        const csvStr = normKind === 'matrix' ? currentData.slice(0, r * c).join(', ') : (fillInp.value || currentData.join(', '));
        const t0 = performance.now();
        try {
            if (gpuFlag) {
                const sz = r * c;
                const url = `app://func?Call=gpu&CMD=setBuffer&Name=${encodeURIComponent(vname)}&Type=${encodeURIComponent(et)}&Kind=${encodeURIComponent(normKind)}&Size=${sz}&Rows=${r}&Cols=${c}&Data=${encodeURIComponent(csvStr)}`;
                const res = await fetch(url);
                const parsed = JSON.parse((await res.text()).trim());
                timingEl.textContent = `⏱ ${(performance.now() - t0).toFixed(2)} ms`;
                if (parsed?.ok) {
                    if (Array.isArray(parsed.data)) currentData = parsed.data;
                    currentRows = parsed.rows || r;
                    currentCols = parsed.cols || c;
                    if (fillInp) fillInp.value = currentData.join(', ');
                    refreshVisual();
                    statusEl.style.color = '#4ade80';
                    statusEl.textContent = normKind === 'matrix' ? `VRAM ${currentRows}×${currentCols}` : `VRAM [${parsed.count}]`;
                    return { ok: true };
                }
                statusEl.style.color = '#f87171';
                statusEl.textContent = parsed?.error || 'GPU upload failed';
                return { ok: false, error: parsed?.error || 'GPU upload failed' };
            } else {
                const sp = effectiveSpace();
                const url = `app://func?Call=lvSpace&SName=${encodeURIComponent(sp)}&VName=${encodeURIComponent(vname)}&CMD=C&Upsert=1&Type=${encodeURIComponent(normKind)}&ElemType=${encodeURIComponent(et)}&Rows=${r}&Cols=${c}&Size=${r * c}&Val=${encodeURIComponent(csvStr)}`;
                const res = await fetch(url);
                const txt = (await res.text()).trim();
                timingEl.textContent = `⏱ ${(performance.now() - t0).toFixed(2)} ms`;
                const ok = res.ok && (txt === 'Successful' || txt === 'Updated');
                if (ok) {
                    await fetchVarSpaces();
                    refreshVisual();
                    statusEl.style.color = '#4ade80';
                    statusEl.textContent = `${sp}.$${vname} ready`;
                    return { ok: true };
                }
                statusEl.style.color = '#f87171';
                statusEl.textContent = txt || 'Failed';
                return { ok: false, error: txt || 'Failed' };
            }
        } catch (err) {
            statusEl.style.color = '#f87171';
            statusEl.textContent = err.message;
            return { ok: false, error: err.message };
        }
    };

    const readLive = async () => {
        const vname = nameInp.value.trim();
        if (!vname) return;
        const t0 = performance.now();
        try {
            if (gpuFlag) {
                const res = await fetch(`app://func?Call=gpu&CMD=getBuffer&Name=${encodeURIComponent(vname)}`);
                const parsed = JSON.parse((await res.text()).trim());
                timingEl.textContent = `⏱ ${(performance.now() - t0).toFixed(2)} ms`;
                if (parsed?.ok) {
                    if (Array.isArray(parsed.data)) currentData = parsed.data;
                    if (parsed.rows && rowsInp) { currentRows = parsed.rows; rowsInp.value = String(parsed.rows); }
                    if (parsed.cols && colsInp) { currentCols = parsed.cols; colsInp.value = String(parsed.cols); }
                    if (parsed.count && sizeInp) sizeInp.value = String(parsed.count);
                    if (fillInp) fillInp.value = currentData.join(', ');
                    refreshVisual();
                    statusEl.style.color = '#4ade80';
                    statusEl.textContent = 'Synced from VRAM';
                } else {
                    statusEl.style.color = '#f87171';
                    statusEl.textContent = parsed?.error || 'Not allocated';
                }
            } else {
                const res = await fetch(`app://func?Call=lvSpace&SName=${encodeURIComponent(effectiveSpace())}&VName=${encodeURIComponent(vname)}&CMD=G_JSON`);
                const parsed = JSON.parse((await res.text()).trim());
                timingEl.textContent = `⏱ ${(performance.now() - t0).toFixed(2)} ms`;
                if (parsed?.ok) {
                    if (Array.isArray(parsed.Data)) currentData = parsed.Data;
                    if (parsed.Rows && rowsInp) { currentRows = parsed.Rows; rowsInp.value = String(parsed.Rows); }
                    if (parsed.Cols && colsInp) { currentCols = parsed.Cols; colsInp.value = String(parsed.Cols); }
                    if (parsed.Size && sizeInp) sizeInp.value = String(parsed.Size);
                    if (fillInp) fillInp.value = currentData.join(', ');
                    refreshVisual();
                    statusEl.style.color = '#4ade80';
                    statusEl.textContent = 'Read live value';
                } else {
                    statusEl.style.color = '#f87171';
                    statusEl.textContent = parsed?.error || 'Not found';
                }
            }
        } catch (err) {
            statusEl.style.color = '#f87171';
            statusEl.textContent = err.message;
        }
    };

    createBtn.addEventListener('click', () => declareVar());
    readBtn.addEventListener('click', () => readLive());

    const unsubSpaces = !gpuFlag ? subscribeVarSpaces((spaces) => {
        const sp = spaces.find(s => s.Name === effectiveSpace());
        const match = sp?.Variables?.find(v => v.Name === nameInp.value.trim());
        if (match && Array.isArray(match.Data)) {
            currentData = match.Data;
            if (match.Rows && rowsInp) { currentRows = match.Rows; rowsInp.value = String(match.Rows); }
            if (match.Cols && colsInp) { currentCols = match.Cols; colsInp.value = String(match.Cols); }
            if (match.Size && sizeInp) sizeInp.value = String(match.Size);
            if (fillInp) fillInp.value = currentData.join(', ');
            refreshVisual();
        }
    }) : null;

    const onBufUpdated = () => {
        if (gpuFlag && nameInp.value.trim()) {
            readLive();
        }
    };
    if (gpuFlag) {
        window.addEventListener('flow-buffers-updated', onBufUpdated);
    }

    refreshVisual();

    registerNode(nodeId, nodeEl, {
        getData: () => ({
            nodeType: nodeTypeName,
            kind: normKind,
            isGpu: gpuFlag,
            dimension: gpuFlag ? 'gpu' : 'coding',
            spaceName: effectiveSpace(),
            varName: nameInp.value.trim(),
            elemType: elemSel.value,
            rows: normKind === 'matrix' ? (parseInt(rowsInp.value, 10) || currentRows) : 1,
            cols: normKind === 'matrix' ? (parseInt(colsInp.value, 10) || currentCols) : (parseInt(sizeInp.value, 10) || currentData.length),
            fill: normKind === 'matrix' ? currentData.join(', ') : fillInp.value
        }),
        getPinValue: (pinName) => {
            if (pinName !== 'var_out') return undefined;
            const nm = nameInp.value.trim();
            return nm ? `$${nm}` : snapshotValue;
        },
        declare: declareVar,
        refresh: readLive
    });

    nodeEl.querySelector('.btn-remove').addEventListener('click', () => {
        if (gpuFlag) {
            window.removeEventListener('flow-buffers-updated', onBufUpdated);
            if (nameInp.value.trim()) {
                fetch(`app://func?Call=gpu&CMD=removeBuffer&Name=${encodeURIComponent(nameInp.value.trim())}`).catch(() => {});
            }
        }
        unsubSpaces?.();
        detachElemPicker?.();
        unregisterNode(nodeId);
        nodeEl.remove();
    });

    return { element: nodeEl, index: colVarCounter, id: nodeId };
}

/**
 * Signal-driven + manual Vector Push Back node (in Vars category):
 * Appends a value onto an existing Vector anywhere in time.
 */
export function buildVectorPushBackNode({
    spaceName = '',
    varName = '',
    val = '',
    isGpu = false
} = {}) {
    colVarCounter++;
    const gpuFlag = Boolean(isGpu);
    const defaultSpace = gpuFlag ? 'GPU' : 'Global';
    const initialSpace = (spaceName || defaultSpace).trim() || defaultSpace;
    const initialVar = (varName || '').trim();
    const initialVal = val !== undefined && val !== null ? String(val) : '';
    const titlePrefix = gpuFlag ? 'GPU Push Back' : 'Push Back';

    const nodeEl = document.createElement('div');
    const nodeId = generateNodeId('vpush');
    nodeEl.className = `bp-node var-node${gpuFlag ? ' gpu-dim-node' : ''}`;
    nodeEl.dataset.nodeId = nodeId;
    if (gpuFlag) nodeEl.dataset.dimension = 'gpu';

    nodeEl.innerHTML = `
        <div class="bp-header">
            <div class="bp-title">
                <span class="wire-pin wire-pin--signal wire-in" data-pin="in" data-pin-kind="signal" data-pin-name="exec_in" title="Input Run Signal"></span>
                <span class="wire-pin wire-pin--data wire-in" data-pin="in" data-pin-kind="data" data-pin-name="vec_in" title="Optional Vector / Space Input"></span>
                <span class="exec-pin"></span>
                <span class="var-node-title">${initialVar ? `${titlePrefix} : ${esc(initialVar)}` : `${titlePrefix} #${colVarCounter}`}</span>
                ${gpuFlag ? '<span class="ws-dim-badge is-gpu">GPU</span>' : '<span class="ws-dim-badge is-coding">Vec</span>'}
            </div>
            <div class="lspace-header-actions">
                <div class="bp-socket-stack">
                    <div class="bp-socket-row">
                        <span class="socket-label socket-label--sig">Sig</span>
                        <span class="wire-pin wire-pin--signal wire-pin--out wire-out" data-pin="out" data-pin-kind="signal" data-pin-name="exec_out" title="Output Run Signal"></span>
                    </div>
                    <div class="bp-socket-row">
                        <span class="socket-label socket-label--data vpush-size-badge">Vec</span>
                        <span class="wire-pin wire-pin--data wire-pin--out wire-out" data-pin="out" data-pin-kind="data" data-pin-name="var_out" title="Updated Vector / Size Snapshot"></span>
                    </div>
                </div>
                <button type="button" class="btn-remove" title="Remove Node">×</button>
            </div>
        </div>
        <div class="bp-body var-body-compact">
            ${!gpuFlag ? `
                <div class="sfunc-picker">
                    <input type="text" class="inp-var-space" value="${esc(initialSpace)}" placeholder="Space / Struct (Global)" autocomplete="off" spellcheck="false">
                    <div class="sfunc-dropdown var-space-dropdown hidden"></div>
                </div>
            ` : ''}
            <div class="var-row-2col">
                <span class="pin-type-badge vpush-elem-badge">vector</span>
                <div class="sfunc-picker">
                    <input type="text" class="inp-var-name inp-vpush-name" value="${esc(initialVar)}" placeholder="Vector name..." autocomplete="off" spellcheck="false">
                    <div class="sfunc-dropdown vpush-name-dropdown hidden"></div>
                </div>
            </div>
            <div class="param-wire-row var-row-action" style="margin-top:4px;">
                <span class="wire-pin wire-pin--data wire-in" data-pin="in" data-pin-kind="data" data-pin-name="val_in" title="Connect Value to Push"></span>
                <input type="text" class="inp-var-val inp-vpush-val" value="${esc(initialVal)}" placeholder="Value to push...">
                <button type="button" class="btn-var-exec btn-vpush-run">Push</button>
            </div>
            <div class="var-status-bar">
                <span class="node-timing">⏱ Ready</span>
                <span class="var-status-msg">Space: ${esc(initialSpace)}</span>
            </div>
        </div>
    `;

    const titleEl = nodeEl.querySelector('.var-node-title');
    const vecInPin = nodeEl.querySelector('.wire-pin[data-pin-name="vec_in"]');
    const valInPin = nodeEl.querySelector('.wire-pin[data-pin-name="val_in"]');
    const outPin = nodeEl.querySelector('.wire-pin[data-pin-name="var_out"]');
    const sizeBadge = nodeEl.querySelector('.vpush-size-badge');
    const elemBadge = nodeEl.querySelector('.vpush-elem-badge');
    const spaceInput = nodeEl.querySelector('.inp-var-space');
    const spaceDropdown = nodeEl.querySelector('.var-space-dropdown');
    const nameInput = nodeEl.querySelector('.inp-vpush-name');
    const nameDropdown = nodeEl.querySelector('.vpush-name-dropdown');
    const valInput = nodeEl.querySelector('.inp-vpush-val');
    const pushBtn = nodeEl.querySelector('.btn-vpush-run');
    const timingEl = nodeEl.querySelector('.node-timing');
    const statusEl = nodeEl.querySelector('.var-status-msg');

    let wiredSpace = '';
    let snapshotVal = '';
    let spaceVars = [];

    const effectiveSpace = () => gpuFlag ? 'GPU' : (wiredSpace || spaceInput?.value.trim() || 'Global');

    const updateTitle = () => {
        const vn = nameInput.value.trim();
        titleEl.textContent = vn ? `${titlePrefix} : ${vn}` : `${titlePrefix} #${colVarCounter}`;
    };

    const refreshSpaceVectors = async () => {
        const sp = effectiveSpace();
        spaceVars = gpuFlag ? [] : await fetchSpaceVars(sp);
        const match = spaceVars.find(v => v.Name === nameInput.value.trim());
        if (match) {
            elemBadge.textContent = match.ElemType ? `vec<${match.ElemType}>` : (match.Type || 'vector');
        }
    };

    const renderVectorDropdown = () => {
        const q = nameInput.value.trim();
        const candidates = spaceVars.filter(v => {
            const t = String(v.Type || '').toLowerCase();
            return t === 'vector' || t === 'array' || t === 'matrix';
        });
        const ranked = rankFuzzyItems(candidates.length > 0 ? candidates : spaceVars, q, (v) => [
            { text: v.Name, weight: 1.4 },
            { text: v.ElemType || v.Type, weight: 0.9, tag: 'related' }
        ]);
        if (ranked.length === 0) {
            nameDropdown.innerHTML = `<div class="sfunc-option-empty">No vectors in ${esc(effectiveSpace())}</div>`;
            return;
        }
        nameDropdown.innerHTML = ranked.map(({ item: v }) => `
            <div class="sfunc-option" data-name="${esc(v.Name)}" data-etype="${esc(v.ElemType || v.Type || 'double')}">
                <span class="sfunc-option-name">${esc(v.Name)}</span>
                <span class="sfunc-option-meta">${esc(v.Type || 'vector')}${v.ElemType ? `&lt;${esc(v.ElemType)}&gt;` : ''} [${v.Size ?? v.Cols ?? '?'}]</span>
            </div>
        `).join('');
        nameDropdown.querySelectorAll('.sfunc-option').forEach(opt => {
            opt.addEventListener('mousedown', (e) => {
                e.preventDefault();
                nameInput.value = opt.dataset.name;
                elemBadge.textContent = opt.dataset.etype ? `vec<${opt.dataset.etype}>` : 'vector';
                nameDropdown.classList.add('hidden');
                updateTitle();
            });
        });
    };

    if (!gpuFlag && spaceInput) {
        attachSpaceDropdown(spaceInput, spaceDropdown, () => Boolean(wiredSpace), async (chosen) => {
            statusEl.style.color = '#94a3b8';
            statusEl.textContent = `Space: ${chosen}`;
            await refreshSpaceVectors();
        });
    }

    nameInput.addEventListener('focus', async () => {
        await refreshSpaceVectors();
        renderVectorDropdown();
        nameDropdown.classList.remove('hidden');
    });
    nameInput.addEventListener('input', () => {
        updateTitle();
        renderVectorDropdown();
        nameDropdown.classList.remove('hidden');
    });
    nameInput.addEventListener('blur', () => {
        setTimeout(() => nameDropdown.classList.add('hidden'), 130);
    });

    nodeEl.addEventListener('wire-connection-change', async (ev) => {
        if (ev?.detail?.inPin !== vecInPin) return;
        const srcId = ev.detail.sourceNodeId;
        if (srcId) {
            const src = getID(srcId);
            if (src?.spaceName && (src.nodeType === 'LocalSpace' || src.nodeType === 'GpuSpace' || src.nodeType === 'structUse')) {
                wiredSpace = src.instanceName || src.spaceName;
                if (spaceInput) {
                    spaceInput.value = wiredSpace;
                    spaceInput.readOnly = true;
                }
            } else if (src?.varName) {
                nameInput.value = src.varName;
                if (src.spaceName && spaceInput) spaceInput.value = src.spaceName;
                updateTitle();
            }
            await refreshSpaceVectors();
        } else {
            wiredSpace = '';
            if (spaceInput) spaceInput.readOnly = false;
        }
    });

    const executePush = async (signal = null) => {
        const execInPin = nodeEl.querySelector('.wire-pin[data-pin-name="exec_in"]');
        if (signal && execInPin?.dataset.connectedFromKind && execInPin.dataset.connectedFromKind !== 'signal') {
            reportNodeError(nodeId, 'Blocked: Push Back input Signal pin must connect from an output Signal pin.', signal);
            return false;
        }
        const runEpoch = signal?.runEpoch ?? getRunEpoch();
        const cycleId = signal?.cycleId ?? nextCycleId();
        const threadId = signal?.threadId || 'Manual';
        if (signal && isCycleStopped(cycleId, runEpoch)) return false;

        if (vecInPin?.dataset.connectedFromId) {
            const src = getID(vecInPin.dataset.connectedFromId);
            if (src?.varName && !nameInput.value.trim()) {
                nameInput.value = src.varName;
                updateTitle();
            }
        }

        const vname = nameInput.value.trim();
        if (!vname) {
            statusEl.style.color = '#f87171';
            statusEl.textContent = 'Vector name required';
            if (signal) reportNodeError(nodeId, 'Vector name missing', signal);
            return false;
        }

        const rawPushVal = valInPin?.dataset.connectedFromId
            ? String(readInputPinValue(valInPin, valInput.value) ?? '')
            : valInput.value;
        if (valInPin?.dataset.connectedFromId) valInput.value = rawPushVal;

        const workToken = beginWork(nodeId, cycleId);
        const t0 = performance.now();
        try {
            if (gpuFlag) {
                const url = `app://func?Call=gpu&CMD=pushBuffer&Name=${encodeURIComponent(vname)}&Val=${encodeURIComponent(rawPushVal)}`;
                const res = await fetch(url);
                const parsed = JSON.parse((await res.text()).trim());
                const elapsed = (performance.now() - t0).toFixed(2);
                if (signal && isCycleStopped(cycleId, runEpoch)) return false;
                timingEl.textContent = `⏱ C#${cycleId} • ${elapsed} ms`;
                if (parsed?.ok) {
                    snapshotVal = parsed.preview || `[${parsed.count}]`;
                    if (outPin) outPin.dataset.storedValue = `$${vname}`;
                    sizeBadge.textContent = `[${parsed.count}]`;
                    statusEl.style.color = '#4ade80';
                    statusEl.textContent = `Pushed ${rawPushVal} → [${parsed.count}]`;
                    await fetchVarSpaces();
                    window.dispatchEvent(new CustomEvent('flow-buffers-updated'));
                    endWork(workToken);
                    await emitSignal(nodeId, 'exec_out', { runEpoch, cycleId, threadId, canvas: nodeEl._flowCanvas || signal?.canvas, active: true, value: snapshotVal });
                    return true;
                }
                const errMsg = parsed?.error || 'GPU push_back failed';
                statusEl.style.color = '#f87171';
                statusEl.textContent = errMsg;
                endWork(workToken);
                if (signal) reportNodeError(nodeId, errMsg, signal);
                return false;
            } else {
                const sp = effectiveSpace();
                const url = `app://func?Call=lvSpace&SName=${encodeURIComponent(sp)}&VName=${encodeURIComponent(vname)}&CMD=PUSH&Val=${encodeURIComponent(rawPushVal)}`;
                const res = await fetch(url);
                const parsed = JSON.parse((await res.text()).trim());
                const elapsed = (performance.now() - t0).toFixed(2);
                if (signal && isCycleStopped(cycleId, runEpoch)) return false;
                timingEl.textContent = `⏱ C#${cycleId} • ${elapsed} ms`;
                if (parsed?.ok) {
                    snapshotVal = parsed.value || `[${parsed.size}]`;
                    if (outPin) outPin.dataset.storedValue = `$${vname}`;
                    sizeBadge.textContent = `[${parsed.size}]`;
                    statusEl.style.color = '#4ade80';
                    statusEl.textContent = `${sp}.$${vname} [${parsed.size}]`;
                    await fetchVarSpaces();
                    endWork(workToken);
                    await emitSignal(nodeId, 'exec_out', { runEpoch, cycleId, threadId, canvas: nodeEl._flowCanvas || signal?.canvas, active: true, value: snapshotVal });
                    return true;
                }
                const errMsg = parsed?.error || 'push_back failed';
                statusEl.style.color = '#f87171';
                statusEl.textContent = errMsg;
                endWork(workToken);
                if (signal) reportNodeError(nodeId, errMsg, signal);
                return false;
            }
        } catch (err) {
            timingEl.textContent = `⏱ ${(performance.now() - t0).toFixed(2)} ms`;
            statusEl.style.color = '#f87171';
            statusEl.textContent = err.message;
            endWork(workToken);
            if (signal) reportNodeError(nodeId, err.message, signal);
            return false;
        } finally {
            endWork(workToken);
        }
    };

    pushBtn.addEventListener('click', () => executePush());

    const unsubSpaces = !gpuFlag ? subscribeVarSpaces(() => {
        const sp = getCachedVarSpaces().find(s => s.Name === effectiveSpace());
        if (sp?.Variables) {
            spaceVars = sp.Variables;
            const match = spaceVars.find(v => v.Name === nameInput.value.trim());
            if (match?.Size !== undefined) sizeBadge.textContent = `[${match.Size}]`;
        }
    }) : null;

    registerNode(nodeId, nodeEl, {
        getData: () => ({
            nodeType: 'vectorPushBack',
            isGpu: gpuFlag,
            dimension: gpuFlag ? 'gpu' : 'coding',
            spaceName: effectiveSpace(),
            varName: nameInput.value.trim(),
            val: valInput.value
        }),
        getPinValue: (pinName) => {
            if (pinName !== 'var_out') return undefined;
            const nm = nameInput.value.trim();
            return nm ? `$${nm}` : snapshotVal;
        },
        onSignal: async (_pinName, signal) => {
            await executePush(signal);
        }
    });

    nodeEl.querySelector('.btn-remove').addEventListener('click', () => {
        unsubSpaces?.();
        unregisterNode(nodeId);
        nodeEl.remove();
    });

    return { element: nodeEl, index: colVarCounter, id: nodeId };
}
