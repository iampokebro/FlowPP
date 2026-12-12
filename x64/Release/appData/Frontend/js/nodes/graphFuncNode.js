import { GraphCanvas } from '../canvas.js';
import { generateNodeId, registerNode, unregisterNode, getNodeEntry } from '../getID.js';
import { bindHeaderScopeInput, getGlobalScope } from '../scopeRegistry.js';
import { upsertGraphFunc, removeGraphFunc } from '../graphFuncRegistry.js';
import { compileSubgraphToCode } from '../graphFuncCompiler.js';
import { createCompileState, ensureNodesCompiledForCall } from '../compileGuard.js';
import { attachSearchableTypePicker, buildTypeOptionList } from '../typePicker.js';
import { logToConsole } from '../consoleDock.js';
import { escapeHtml } from './ideEditor.js';

let graphFuncAreaCounter = 0;

const CODING_TYPES = ['double', 'int', 'float', 'bool', 'char', 'string', 'array', 'vector', 'matrix'];
const GPU_TYPES = ['float', 'int', 'double', 'uchar', 'char', 'array', 'vector', 'matrix'];

function sanitizeIdent(raw, fallback = 'param') {
    const cleaned = String(raw || '')
        .trim()
        .replace(/[^A-Za-z0-9_]/g, '_');
    if (!cleaned) return fallback;
    if (/^[0-9]/.test(cleaned)) return `_${cleaned}`;
    return cleaned;
}

function getFullscreenHost() {
    let host = document.getElementById('ideFullscreenHost');
    if (!host) {
        host = document.createElement('div');
        host.id = 'ideFullscreenHost';
        host.className = 'ide-fullscreen-host hidden';
        document.body.appendChild(host);
    }
    return host;
}

function detachWiresForPin(subCanvas, pinEl) {
    if (!subCanvas || !pinEl) return;
    for (let i = subCanvas.wires.length - 1; i >= 0; i--) {
        const w = subCanvas.wires[i];
        if (w.outPin === pinEl || w.inPin === pinEl) {
            w.path?.remove();
            if (w.inPin) {
                delete w.inPin.dataset.connectedFromId;
                delete w.inPin.dataset.connectedFromPin;
            }
            subCanvas.wires.splice(i, 1);
        }
    }
    subCanvas.updatePinStates?.();
    subCanvas.updateWires?.();
}

export function buildGraphFuncAreaNode({
    fnName = '',
    dimension = 'coding',
    scopeId = null,
    width = 760,
    height = 440,
    minimized = false,
    params = null,
    outputs = null,
    onOpenAddSearch = null,
    onActivateSubCanvas = null
} = {}) {
    graphFuncAreaCounter++;
    const dim = String(dimension || '').trim().toLowerCase() === 'gpu' ? 'gpu' : 'coding';
    const isGpu = dim === 'gpu';
    const typeChoices = isGpu ? GPU_TYPES : CODING_TYPES;
    const defaultType = isGpu ? 'float' : 'double';

    const nodeEl = document.createElement('div');
    const nodeId = generateNodeId('gfunc');
    const initialFnName = sanitizeIdent(
        fnName || `${isGpu ? 'gpuGraphFn' : 'graphFn'}${graphFuncAreaCounter}`,
        `graphFn${graphFuncAreaCounter}`
    );
    const initialScope = scopeId !== null && scopeId !== undefined
        ? Math.max(0, parseInt(scopeId, 10) || 0)
        : getGlobalScope();

    let savedWidth = Math.max(460, Number(width) || 760);
    let savedHeight = Math.max(300, Number(height) || 440);
    let isMinimized = Boolean(minimized);
    let isFullscreen = false;
    let compiledFlag = false;
    let lastCompiledName = '';
    let generatedCode = '';
    let compiledAddress = '';
    let placeholderAnchor = null;

    nodeEl.className = `bp-node gf-area-node${isGpu ? ' gpu-dim-node' : ''}${isMinimized ? ' gf-area-node--minimized' : ''}`;
    nodeEl.dataset.nodeId = nodeId;
    nodeEl.dataset.dimension = dim;
    if (!isMinimized) {
        nodeEl.style.width = `${savedWidth}px`;
        nodeEl.style.height = `${savedHeight}px`;
    } else {
        nodeEl.style.width = '320px';
    }

    nodeEl.innerHTML = `
        <div class="bp-header gf-area-header">
            <div class="bp-title">
                <span class="exec-pin ${isGpu ? '' : 'exec-pin--custom'}"></span>
                <span class="node-type-tag">${isGpu ? 'GPU Graph Fn' : 'Graph Fn'}</span>
                <input type="text" class="inp-gf-name" value="${escapeHtml(initialFnName)}" placeholder="Function Name" spellcheck="false">
                ${isGpu ? '<span class="ws-dim-badge is-gpu">GPU</span>' : ''}
                <span class="node-scope-wrap" title="Caller Scope ID">S:<input type="number" class="node-scope-inp" min="0" value="${initialScope}"></span>
            </div>
            <div class="lspace-header-actions gf-header-actions">
                <button type="button" class="btn-gf-add" title="Add Node Inside Graph Function">+ Node</button>
                <button type="button" class="btn-gf-code" title="Toggle Generated C++ / OpenCL Source">{ }</button>
                <button type="button" class="btn-gf-compile" title="Compile Subgraph to ${isGpu ? 'OpenCL C99' : 'Base Master'}">Compile</button>
                <button type="button" class="btn-ide-win btn-gf-min" title="Minimize / Restore">_</button>
                <button type="button" class="btn-ide-win btn-gf-max" title="Maximize / Restore Area">⛶</button>
                <button type="button" class="btn-remove" title="Remove Graph Function Area">×</button>
            </div>
        </div>
        <div class="gf-body">
            <pre class="gf-code-preview hidden"></pre>
            <div class="viewport gf-viewport">
                <div class="world-canvas gf-world-canvas"></div>
                <div class="gf-isolation-badge">${isGpu ? 'OpenCL C99 Subgraph • Signals Isolated' : 'Graph Function Subgraph • Signals Isolated'}</div>
            </div>
        </div>
        <div class="bp-footer gf-footer">
            <span class="gf-status-dot"></span>
            <span class="gf-status-text">Draft — connect Entry → nodes → End, then Compile.</span>
            <span class="gf-meta-counts">1 param • 1 out</span>
        </div>
        <div class="gf-resize-handle gf-resize-r" title="Drag to resize width"></div>
        <div class="gf-resize-handle gf-resize-b" title="Drag to resize height"></div>
        <div class="gf-resize-handle gf-resize-br" title="Drag to resize area"></div>
    `;

    const nameInput = nodeEl.querySelector('.inp-gf-name');
    const scopeInput = nodeEl.querySelector('.node-scope-inp');
    const addNodeBtn = nodeEl.querySelector('.btn-gf-add');
    const codeToggleBtn = nodeEl.querySelector('.btn-gf-code');
    const compileBtn = nodeEl.querySelector('.btn-gf-compile');
    const minBtn = nodeEl.querySelector('.btn-gf-min');
    const maxBtn = nodeEl.querySelector('.btn-gf-max');
    const removeBtn = nodeEl.querySelector('.btn-remove');
    const codePreviewEl = nodeEl.querySelector('.gf-code-preview');
    const gfViewport = nodeEl.querySelector('.gf-viewport');
    const gfWorld = nodeEl.querySelector('.gf-world-canvas');
    const statusDot = nodeEl.querySelector('.gf-status-dot');
    const statusText = nodeEl.querySelector('.gf-status-text');
    const metaCountsEl = nodeEl.querySelector('.gf-meta-counts');

    const unsubScope = bindHeaderScopeInput(scopeInput);

    // Isolated sub-canvas: wires and pans inside stay inside this Graph Function Area
    const subCanvas = new GraphCanvas(gfViewport, gfWorld, { isSubCanvas: true });

    // Prevent clicks/wheel in sub-canvas viewport from bubbling into outer GraphCanvas/node drag
    gfViewport.addEventListener('mousedown', (e) => {
        e.stopPropagation();
        if (typeof onActivateSubCanvas === 'function') {
            onActivateSubCanvas({ subCanvas, areaNodeEl: nodeEl, dimension: dim });
        } else {
            document.dispatchEvent(new CustomEvent('flowpp:gf-activate', {
                detail: { subCanvas, areaNodeEl: nodeEl, dimension: dim }
            }));
        }
    });
    gfViewport.addEventListener('wheel', (e) => {
        e.stopPropagation();
    }, { passive: false });
    codePreviewEl.addEventListener('mousedown', (e) => e.stopPropagation());
    codePreviewEl.addEventListener('wheel', (e) => e.stopPropagation());

    const triggerAddSearch = (payload) => {
        if (typeof onOpenAddSearch === 'function') {
            onOpenAddSearch(payload);
        } else {
            document.dispatchEvent(new CustomEvent('flowpp:gf-open-search', { detail: payload }));
        }
    };

    subCanvas.onDropWireOnBlank = (payload) => {
        triggerAddSearch({
            ...payload,
            subCanvas,
            areaNodeEl: nodeEl,
            dimension: dim
        });
    };

    // --- State for Entry (Parameters) & End (Outputs) ---
    let paramList = Array.isArray(params) && params.length > 0
        ? params.map((p, idx) => ({ type: p.type || defaultType, name: sanitizeIdent(p.name || `p${idx}`, `p${idx}`) }))
        : [{ type: defaultType, name: 'x' }];

    let outputList = Array.isArray(outputs) && outputs.length > 0
        ? outputs.map((o, idx) => ({ type: o.type || defaultType, name: sanitizeIdent(o.name || `out${idx}`, `out${idx}`), fallback: o.fallback ?? '' }))
        : [{ type: defaultType, name: 'result', fallback: '' }];

    const buildTypeOptionsHtml = (selectedType) => typeChoices.map(t => (
        `<option value="${escapeHtml(t)}"${t === selectedType ? ' selected' : ''}>${escapeHtml(t)}</option>`
    )).join('');

    // --- Create undeletable Entry (Inputs) & End (Outputs) internal boundary nodes ---
    const entryNodeId = generateNodeId('gfentry');
    const entryEl = document.createElement('div');
    entryEl.className = `bp-node gf-boundary-node gf-entry-node${isGpu ? ' gpu-dim-node' : ''}`;
    entryEl.dataset.nodeId = entryNodeId;
    entryEl.dataset.dimension = dim;
    entryEl.innerHTML = `
        <div class="bp-header gf-boundary-header">
            <div class="bp-title">
                <span class="exec-pin"></span>
                <span>Entry</span>
            </div>
            <div class="bp-socket-row">
                <button type="button" class="btn-gf-row-add btn-gf-add-param" title="Add Parameter">+ Param</button>
                <span class="socket-label socket-label--sig">Sig</span>
                <span class="wire-pin wire-pin--signal wire-pin--out wire-out"
                      data-pin="out"
                      data-pin-kind="signal"
                      data-pin-name="exec_out"
                      title="Internal Execution Signal Entering Graph"></span>
            </div>
        </div>
        <div class="bp-body gf-boundary-body gf-params-list"></div>
    `;

    const endNodeId = generateNodeId('gfend');
    const endEl = document.createElement('div');
    endEl.className = `bp-node gf-boundary-node gf-end-node${isGpu ? ' gpu-dim-node' : ''}`;
    endEl.dataset.nodeId = endNodeId;
    endEl.dataset.dimension = dim;
    endEl.innerHTML = `
        <div class="bp-header gf-boundary-header">
            <div class="bp-title">
                <span class="wire-pin wire-pin--signal wire-in"
                      data-pin="in"
                      data-pin-kind="signal"
                      data-pin-name="exec_in"
                      title="Internal Signal Reaching End of Function"></span>
                <span class="exec-pin"></span>
                <span>End</span>
            </div>
            <div class="lspace-header-actions">
                <button type="button" class="btn-gf-row-add btn-gf-add-out" title="Add Return Output">+ Out</button>
            </div>
        </div>
        <div class="bp-body gf-boundary-body gf-outputs-list"></div>
    `;

    const paramsContainer = entryEl.querySelector('.gf-params-list');
    const outputsContainer = endEl.querySelector('.gf-outputs-list');

    function updateMetaBanner(markDirty = false) {
        if (markDirty && compiledFlag) {
            compiledFlag = false;
            statusDot.classList.remove('is-compiled', 'is-error');
            statusText.textContent = 'Modified — click Compile to update Base Master.';
        }
        metaCountsEl.textContent = `${paramList.length} param${paramList.length === 1 ? '' : 's'} • ${outputList.length} out${outputList.length === 1 ? '' : 's'}`;
        upsertGraphFunc({
            id: nodeId,
            name: sanitizeIdent(nameInput.value, `graphFn${graphFuncAreaCounter}`),
            dimension: dim,
            scopeId: Math.max(0, parseInt(scopeInput.value || '1', 10) || 0),
            params: paramList,
            outputs: outputList,
            compiled: compiledFlag,
            generatedCode,
            address: compiledAddress
        });
    }

    function syncParamPinNames() {
        const rows = Array.from(paramsContainer.querySelectorAll('.gf-param-row'));
        rows.forEach((row, idx) => {
            const pin = row.querySelector('.wire-pin');
            if (pin) pin.dataset.pinName = `param_${idx}`;
        });
        subCanvas.updateWires?.();
    }

    function syncOutputPinNames() {
        const rows = Array.from(outputsContainer.querySelectorAll('.gf-output-row'));
        rows.forEach((row, idx) => {
            const pin = row.querySelector('.wire-pin');
            if (pin) pin.dataset.pinName = `ret_${idx}`;
        });
        subCanvas.updateWires?.();
    }

    function appendParamRow(p, idx) {
        const row = document.createElement('div');
        row.className = 'gf-io-row gf-param-row';
        row.innerHTML = `
            <div class="sfunc-picker gf-type-picker">
                <input type="text" class="gf-type-select inp-gf-param-type" value="${escapeHtml(p.type || defaultType)}" placeholder="type..." autocomplete="off" spellcheck="false" title="Parameter Type">
                <div class="sfunc-dropdown gf-type-dropdown hidden"></div>
            </div>
            <input type="text" class="gf-io-name inp-gf-param-name" value="${escapeHtml(p.name || `p${idx}`)}" placeholder="name" spellcheck="false">
            <button type="button" class="gf-io-del" title="Remove Parameter">×</button>
            <span class="wire-pin wire-pin--data wire-pin--out wire-out"
                  data-pin="out"
                  data-pin-kind="data"
                  data-pin-name="param_${idx}"
                  title="Local Parameter Output"></span>
        `;

        const sel = row.querySelector('.inp-gf-param-type');
        const selDrop = row.querySelector('.gf-type-dropdown');
        const nameInp = row.querySelector('.inp-gf-param-name');
        const delBtn = row.querySelector('.gf-io-del');
        const pin = row.querySelector('.wire-pin');

        const readIdx = () => Array.from(paramsContainer.children).indexOf(row);

        const detachTypePicker = attachSearchableTypePicker({
            inputEl: sel,
            dropdownEl: selDrop,
            getOptions: () => buildTypeOptionList({ mode: isGpu ? 'gpuType' : 'varType', dimension: dim }),
            onPicked: (chosen) => {
                const cur = readIdx();
                if (cur >= 0 && paramList[cur]) paramList[cur].type = chosen || defaultType;
                updateMetaBanner(true);
            }
        });

        sel.addEventListener('change', () => {
            const cur = readIdx();
            if (cur >= 0 && paramList[cur]) paramList[cur].type = sel.value.trim() || defaultType;
            updateMetaBanner(true);
        });
        nameInp.addEventListener('input', () => {
            const cur = readIdx();
            if (cur >= 0 && paramList[cur]) {
                paramList[cur].name = sanitizeIdent(nameInp.value, `p${cur}`);
            }
            updateMetaBanner(true);
        });
        delBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            const cur = readIdx();
            if (cur < 0) return;
            detachTypePicker?.();
            detachWiresForPin(subCanvas, pin);
            paramList.splice(cur, 1);
            row.remove();
            syncParamPinNames();
            updateMetaBanner(true);
        });

        paramsContainer.appendChild(row);
    }

    function appendOutputRow(o, idx) {
        const row = document.createElement('div');
        row.className = 'gf-io-row gf-output-row';
        row.innerHTML = `
            <span class="wire-pin wire-pin--data wire-in"
                  data-pin="in"
                  data-pin-kind="data"
                  data-pin-name="ret_${idx}"
                  title="Return Value Input"></span>
            <div class="sfunc-picker gf-type-picker">
                <input type="text" class="gf-type-select inp-gf-out-type" value="${escapeHtml(o.type || defaultType)}" placeholder="type..." autocomplete="off" spellcheck="false" title="Return Type">
                <div class="sfunc-dropdown gf-type-dropdown hidden"></div>
            </div>
            <input type="text" class="gf-io-name inp-gf-out-name" value="${escapeHtml(o.name || `out${idx}`)}" placeholder="name" spellcheck="false">
            <input type="text" class="gf-io-fallback inp-gf-out-fallback" value="${escapeHtml(o.fallback ?? '')}" placeholder="val/$v" spellcheck="false" title="Fallback expression if unwired">
            <button type="button" class="gf-io-del" title="Remove Return Output">×</button>
        `;

        const sel = row.querySelector('.inp-gf-out-type');
        const selDrop = row.querySelector('.gf-type-dropdown');
        const nameInp = row.querySelector('.inp-gf-out-name');
        const fbInp = row.querySelector('.inp-gf-out-fallback');
        const delBtn = row.querySelector('.gf-io-del');
        const pin = row.querySelector('.wire-pin');

        const readIdx = () => Array.from(outputsContainer.children).indexOf(row);

        const detachTypePicker = attachSearchableTypePicker({
            inputEl: sel,
            dropdownEl: selDrop,
            getOptions: () => buildTypeOptionList({ mode: isGpu ? 'gpuType' : 'varType', dimension: dim }),
            onPicked: (chosen) => {
                const cur = readIdx();
                if (cur >= 0 && outputList[cur]) outputList[cur].type = chosen || defaultType;
                updateMetaBanner(true);
            }
        });

        sel.addEventListener('change', () => {
            const cur = readIdx();
            if (cur >= 0 && outputList[cur]) outputList[cur].type = sel.value.trim() || defaultType;
            updateMetaBanner(true);
        });
        nameInp.addEventListener('input', () => {
            const cur = readIdx();
            if (cur >= 0 && outputList[cur]) {
                outputList[cur].name = sanitizeIdent(nameInp.value, `out${cur}`);
            }
            updateMetaBanner(true);
        });
        fbInp.addEventListener('input', () => {
            const cur = readIdx();
            if (cur >= 0 && outputList[cur]) {
                outputList[cur].fallback = fbInp.value;
            }
            updateMetaBanner(true);
        });
        delBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            const cur = readIdx();
            if (cur < 0) return;
            detachTypePicker?.();
            detachWiresForPin(subCanvas, pin);
            outputList.splice(cur, 1);
            row.remove();
            syncOutputPinNames();
            updateMetaBanner(true);
        });

        outputsContainer.appendChild(row);
    }

    function renderParamsAndOutputs() {
        Array.from(paramsContainer.querySelectorAll('.wire-pin')).forEach(p => detachWiresForPin(subCanvas, p));
        Array.from(outputsContainer.querySelectorAll('.wire-pin')).forEach(p => detachWiresForPin(subCanvas, p));
        paramsContainer.innerHTML = '';
        outputsContainer.innerHTML = '';
        paramList.forEach((p, idx) => appendParamRow(p, idx));
        outputList.forEach((o, idx) => appendOutputRow(o, idx));
        syncParamPinNames();
        syncOutputPinNames();
        updateMetaBanner(false);
    }

    entryEl.querySelector('.btn-gf-add-param').addEventListener('click', (e) => {
        e.stopPropagation();
        const nextIdx = paramList.length;
        const p = { type: defaultType, name: `p${nextIdx}` };
        paramList.push(p);
        appendParamRow(p, nextIdx);
        syncParamPinNames();
        updateMetaBanner(true);
    });

    endEl.querySelector('.btn-gf-add-out').addEventListener('click', (e) => {
        e.stopPropagation();
        const nextIdx = outputList.length;
        const o = { type: defaultType, name: `out${nextIdx}`, fallback: '' };
        outputList.push(o);
        appendOutputRow(o, nextIdx);
        syncOutputPinNames();
        updateMetaBanner(true);
    });

    registerNode(entryNodeId, entryEl, {
        getData: () => ({
            nodeType: 'gfEntry',
            dimension: dim,
            parentAreaId: nodeId,
            params: paramList.map(p => ({ ...p }))
        })
    });

    registerNode(endNodeId, endEl, {
        getData: () => ({
            nodeType: 'gfEnd',
            dimension: dim,
            parentAreaId: nodeId,
            outputs: outputList.map(o => ({ ...o }))
        })
    });

    subCanvas.addNode(entryEl, 24, 34);
    subCanvas.addNode(endEl, Math.max(360, savedWidth - 285), 34);
    renderParamsAndOutputs();

    // --- Header controls ---
    nameInput.addEventListener('input', () => updateMetaBanner(true));
    scopeInput.addEventListener('input', () => updateMetaBanner(true));

    addNodeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        triggerAddSearch({
            subCanvas,
            areaNodeEl: nodeEl,
            dimension: dim
        });
    });

    codeToggleBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const fnClean = sanitizeIdent(nameInput.value, `graphFn${graphFuncAreaCounter}`);
        const res = compileSubgraphToCode({
            fnName: fnClean,
            dimension: dim,
            params: paramList,
            outputs: outputList,
            subCanvas
        });
        codePreviewEl.textContent = res.ok ? res.previewSource : `// ${res.error}`;
        codePreviewEl.classList.toggle('hidden');
        requestAnimationFrame(() => {
            subCanvas.updateWires?.();
            nodeEl._flowCanvas?.updateWires?.();
        });
    });

    async function compileArea() {
        const cleanName = sanitizeIdent(nameInput.value, `graphFn${graphFuncAreaCounter}`);
        if (nameInput.value.trim() !== cleanName) {
            nameInput.value = cleanName;
        }
        const scopeVal = Math.max(0, parseInt(scopeInput.value || '1', 10) || 0);

        const depCheck = await ensureNodesCompiledForCall({
            dimension: dim,
            targetKind: 'all',
            excludeNodeId: nodeId
        });
        if (!depCheck.ok) {
            compiledFlag = false;
            statusDot.classList.remove('is-compiled');
            statusDot.classList.add('is-error');
            statusText.textContent = depCheck.error;
            logToConsole(`[Graph Fn: ${cleanName}] ${depCheck.error}`, true);
            updateMetaBanner(false);
            return { ok: false, error: depCheck.error };
        }

        const compiled = compileSubgraphToCode({
            fnName: cleanName,
            dimension: dim,
            params: paramList,
            outputs: outputList,
            subCanvas
        });

        if (!compiled.ok) {
            compiledFlag = false;
            statusDot.classList.remove('is-compiled');
            statusDot.classList.add('is-error');
            statusText.textContent = compiled.error;
            codePreviewEl.textContent = `// Compile Error: ${compiled.error}`;
            logToConsole(`[Graph Fn: ${cleanName}] ${compiled.error}`, true);
            updateMetaBanner(false);
            return { ok: false, error: compiled.error };
        }

        generatedCode = compiled.previewSource;
        if (!codePreviewEl.classList.contains('hidden')) {
            codePreviewEl.textContent = generatedCode;
        }

        compileBtn.disabled = true;
        statusDot.classList.remove('is-compiled', 'is-error');
        statusText.textContent = isGpu ? 'Compiling OpenCL C99...' : 'Compiling C++ -> Base Master...';

        try {
            if (lastCompiledName && lastCompiledName !== cleanName) {
                const rmUrl = isGpu
                    ? `app://func?Call=gpu&CMD=removeGraphFunc&Name=${encodeURIComponent(lastCompiledName)}`
                    : `app://func?Call=gFunc&CMD=remove&Name=${encodeURIComponent(lastCompiledName)}`;
                await fetch(rmUrl).catch(() => {});
            }

            const url = isGpu
                ? `app://func?Call=gpu&CMD=compileGraphFunc&Name=${encodeURIComponent(cleanName)}&RType=${encodeURIComponent(compiled.returnType)}&Params=${encodeURIComponent(compiled.paramsSpec)}&Code=${encodeURIComponent(compiled.bodyCode)}`
                : `app://func?Call=gFunc&CMD=compile&Name=${encodeURIComponent(cleanName)}&RType=${encodeURIComponent(compiled.returnType)}&Scope=${scopeVal}&Params=${encodeURIComponent(compiled.paramsSpec)}&Code=${encodeURIComponent(compiled.bodyCode)}`;

            const res = await fetch(url);
            const raw = (await res.text()).trim();
            let parsed = null;
            try { parsed = JSON.parse(raw); } catch (_) {}

            if (!res.ok || !parsed?.ok) {
                const err = parsed?.error || raw || 'Compilation failed.';
                compiledFlag = false;
                statusDot.classList.remove('is-compiled');
                statusDot.classList.add('is-error');
                statusText.textContent = err;
                logToConsole(`[Graph Fn: ${cleanName}] ${err}`, true);
                updateMetaBanner(false);
                return { ok: false, error: err };
            }

            compiledFlag = true;
            lastCompiledName = cleanName;
            compiledAddress = String(parsed.address || '');
            statusDot.classList.remove('is-error');
            statusDot.classList.add('is-compiled');
            statusText.textContent = isGpu
                ? `Compiled -> OpenCL C99 (${cleanName})`
                : `Compiled -> Base Master (${cleanName})`;
            logToConsole(`[Graph Fn] ${cleanName} registered in ${parsed.registeredIn || (isGpu ? 'OpenCL' : 'Base Master')}.`);
            updateMetaBanner(false);
            return { ok: true, name: cleanName, data: parsed };
        } catch (err) {
            compiledFlag = false;
            statusDot.classList.remove('is-compiled');
            statusDot.classList.add('is-error');
            statusText.textContent = err.message || 'Network error.';
            updateMetaBanner(false);
            return { ok: false, error: err.message };
        } finally {
            compileBtn.disabled = false;
        }
    }

    const getAreaCompileSignature = () => {
        const cleanName = sanitizeIdent(nameInput.value, `graphFn${graphFuncAreaCounter}`);
        const scopeVal = Math.max(0, parseInt(scopeInput.value || '1', 10) || 0);
        const snap = compileSubgraphToCode({
            fnName: cleanName,
            dimension: dim,
            params: paramList,
            outputs: outputList,
            subCanvas
        });
        return JSON.stringify({
            name: cleanName,
            dim,
            scopeVal,
            params: paramList,
            outputs: outputList,
            code: snap.ok ? snap.previewSource : (snap.error || '')
        });
    };

    const compileGuard = createCompileState(
        getAreaCompileSignature,
        compileArea,
        (dirty) => {
            compileBtn.classList.toggle('is-dirty', dirty);
        }
    );
    const scheduleAreaDirtySync = () => setTimeout(() => compileGuard.syncDirtyUi(), 0);
    nameInput.addEventListener('input', scheduleAreaDirtySync);
    scopeInput.addEventListener('input', scheduleAreaDirtySync);
    gfViewport.addEventListener('input', scheduleAreaDirtySync);
    gfViewport.addEventListener('change', scheduleAreaDirtySync);
    gfViewport.addEventListener('mouseup', scheduleAreaDirtySync);
    compileGuard.syncDirtyUi();

    compileBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        compileGuard.ensureCompiled({ force: true });
    });

    function setMinimized(flag) {
        if (flag && isFullscreen) toggleFullscreen(false);
        isMinimized = Boolean(flag);
        nodeEl.classList.toggle('gf-area-node--minimized', isMinimized);
        minBtn.textContent = isMinimized ? '▢' : '_';
        if (isMinimized) {
            nodeEl.style.width = '320px';
            nodeEl.style.height = 'auto';
        } else {
            nodeEl.style.width = `${savedWidth}px`;
            nodeEl.style.height = `${savedHeight}px`;
        }
        requestAnimationFrame(() => {
            subCanvas.updateWires?.();
            nodeEl._flowCanvas?.updateWires?.();
        });
    }

    function toggleFullscreen(force) {
        const next = typeof force === 'boolean' ? force : !isFullscreen;
        if (next === isFullscreen) return;
        if (next && isMinimized) setMinimized(false);

        const host = getFullscreenHost();
        if (next) {
            placeholderAnchor = document.createComment(`gf-fs-${nodeId}`);
            nodeEl.parentNode?.insertBefore(placeholderAnchor, nodeEl);
            host.appendChild(nodeEl);
            host.classList.remove('hidden');
            nodeEl.classList.add('gf-area-node--fullscreen');
            maxBtn.textContent = '❐';
            isFullscreen = true;
        } else {
            nodeEl.classList.remove('gf-area-node--fullscreen');
            if (placeholderAnchor?.parentNode) {
                placeholderAnchor.parentNode.insertBefore(nodeEl, placeholderAnchor);
                placeholderAnchor.remove();
            }
            placeholderAnchor = null;
            if (!host.querySelector('.bp-node')) {
                host.classList.add('hidden');
            }
            nodeEl.style.width = `${savedWidth}px`;
            nodeEl.style.height = `${savedHeight}px`;
            maxBtn.textContent = '⛶';
            isFullscreen = false;
        }
        requestAnimationFrame(() => {
            subCanvas.updateWires?.();
            nodeEl._flowCanvas?.updateWires?.();
        });
    }

    minBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        setMinimized(!isMinimized);
    });
    maxBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleFullscreen();
    });

    // --- Drag Resize Handles ---
    const attachResizeHandle = (handleEl, resizeX, resizeY) => {
        handleEl.addEventListener('mousedown', (e) => {
            if (e.button !== 0 || isMinimized || isFullscreen) return;
            e.preventDefault();
            e.stopPropagation();
            const startX = e.clientX;
            const startY = e.clientY;
            const startW = savedWidth;
            const startH = savedHeight;
            const scale = nodeEl._flowCanvas?.scale || 1;

            const onMove = (ev) => {
                const dx = (ev.clientX - startX) / scale;
                const dy = (ev.clientY - startY) / scale;
                if (resizeX) {
                    savedWidth = Math.max(460, Math.round(startW + dx));
                    nodeEl.style.width = `${savedWidth}px`;
                }
                if (resizeY) {
                    savedHeight = Math.max(300, Math.round(startH + dy));
                    nodeEl.style.height = `${savedHeight}px`;
                }
                subCanvas.updateWires?.();
                nodeEl._flowCanvas?.updateWires?.();
            };
            const onUp = () => {
                window.removeEventListener('mousemove', onMove);
                window.removeEventListener('mouseup', onUp);
            };
            window.addEventListener('mousemove', onMove);
            window.addEventListener('mouseup', onUp);
        });
    };

    attachResizeHandle(nodeEl.querySelector('.gf-resize-r'), true, false);
    attachResizeHandle(nodeEl.querySelector('.gf-resize-b'), false, true);
    attachResizeHandle(nodeEl.querySelector('.gf-resize-br'), true, true);

    const handleEsc = (e) => {
        if (e.key === 'Escape' && isFullscreen) {
            e.preventDefault();
            e.stopPropagation();
            toggleFullscreen(false);
        }
    };
    window.addEventListener('keydown', handleEsc);

    removeBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        if (isFullscreen) toggleFullscreen(false);
        window.removeEventListener('keydown', handleEsc);
        unsubScope();

        const targetRm = lastCompiledName || sanitizeIdent(nameInput.value, '');
        if (targetRm) {
            const rmUrl = isGpu
                ? `app://func?Call=gpu&CMD=removeGraphFunc&Name=${encodeURIComponent(targetRm)}`
                : `app://func?Call=gFunc&CMD=remove&Name=${encodeURIComponent(targetRm)}`;
            fetch(rmUrl).catch(() => {});
        }

        const internalEls = Array.from(gfWorld.querySelectorAll('.bp-node'));
        for (const el of internalEls) {
            const nid = el.dataset.nodeId;
            if (!nid) continue;
            const entry = getNodeEntry(nid);
            entry?.cleanup?.();
            unregisterNode(nid);
        }
        subCanvas.destroy?.();
        removeGraphFunc(nodeId);
        unregisterNode(nodeId);
        nodeEl.remove();
    });

    registerNode(nodeId, nodeEl, {
        getData: () => ({
            nodeType: 'graphFuncArea',
            dimension: dim,
            fnName: sanitizeIdent(nameInput.value, `graphFn${graphFuncAreaCounter}`),
            scopeId: Math.max(0, parseInt(scopeInput.value || '1', 10) || 0),
            width: savedWidth,
            height: savedHeight,
            minimized: isMinimized,
            compiled: compiledFlag,
            params: paramList.map(p => ({ ...p })),
            outputs: outputList.map(o => ({ ...o })),
            entryPos: {
                x: parseFloat(entryEl.style.left) || 24,
                y: parseFloat(entryEl.style.top) || 34
            },
            endPos: {
                x: parseFloat(endEl.style.left) || Math.max(360, savedWidth - 285),
                y: parseFloat(endEl.style.top) || 34
            }
        }),
        isDirty: compileGuard.isDirty,
        markCompiled: compileGuard.markCompiled,
        ensureCompiled: compileGuard.ensureCompiled,
        declare: () => compileGuard.ensureCompiled(),
        getSubCanvas: () => subCanvas,
        getEntryNode: () => entryEl,
        getEndNode: () => endEl,
        setParamsAndOutputs: (newParams, newOutputs) => {
            if (Array.isArray(newParams)) {
                paramList = newParams.map((p, idx) => ({
                    type: p.type || defaultType,
                    name: sanitizeIdent(p.name || `p${idx}`, `p${idx}`)
                }));
            }
            if (Array.isArray(newOutputs)) {
                outputList = newOutputs.map((o, idx) => ({
                    type: o.type || defaultType,
                    name: sanitizeIdent(o.name || `out${idx}`, `out${idx}`),
                    fallback: o.fallback ?? ''
                }));
            }
            renderParamsAndOutputs();
        },
        setBoundaryPositions: (entryPos, endPos) => {
            if (entryPos && Number.isFinite(entryPos.x) && Number.isFinite(entryPos.y)) {
                entryEl.style.left = `${entryPos.x}px`;
                entryEl.style.top = `${entryPos.y}px`;
            }
            if (endPos && Number.isFinite(endPos.x) && Number.isFinite(endPos.y)) {
                endEl.style.left = `${endPos.x}px`;
                endEl.style.top = `${endPos.y}px`;
            }
            subCanvas.updateWires?.();
        },
        compileArea: () => compileGuard.ensureCompiled({ force: true }),
        ensureCompiled: compileGuard.ensureCompiled,
        setMinimized
    });

    return {
        element: nodeEl,
        id: nodeId,
        index: graphFuncAreaCounter,
        subCanvas,
        entryEl,
        endEl,
        compileArea: () => compileGuard.ensureCompiled({ force: true }),
        ensureCompiled: compileGuard.ensureCompiled
    };
}
