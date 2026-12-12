import { generateNodeId, registerNode, unregisterNode } from '../getID.js';
import { fetchVarSpaces, fetchSpaceVars, getCachedVarSpaces, subscribeVarSpaces } from '../varSpaceRegistry.js';
import { bindHeaderScopeInput } from '../scopeRegistry.js';
import { openMatrixModal } from './matrixVisualizer.js';

const VAR_TYPES = ['int', 'float', 'double', 'char', 'string', 'bool', 'array', 'vector', 'matrix'];

const TYPE_COLORS = {
    int: '#3b82f6',
    float: '#22c55e',
    double: '#06b6d4',
    char: '#f59e0b',
    string: '#ec4899',
    bool: '#ef4444',
    array: '#a855f7',
    vector: '#f97316',
    matrix: '#10b981'
};

const DEFAULT_VALUES = {
    int: '0',
    float: '0.0',
    double: '0.0',
    char: 'a',
    string: '',
    bool: 'false',
    array: '0, 0, 0, 0',
    vector: '1, 2, 3, 4',
    matrix: '1, 0, 0, 0, 1, 0, 0, 0, 1'
};

let modalCounter = 0;

function escapeHtml(str) {
    return String(str)
        .replace(/&/g, '&')
        .replace(/</g, '<')
        .replace(/>/g, '>')
        .replace(/"/g, '"');
}


function disconnectPinsForNode(nodeEl) {
    nodeEl.querySelectorAll('.wire-pin').forEach((pin) => {
        pin.dispatchEvent(new CustomEvent('pin-removed', { bubbles: true, detail: { pin } }));
    });
}

function getTypeColor(type) {
    return TYPE_COLORS[(type || '').toLowerCase()] || '#8b5cf6';
}

function formatStripValue(type, rawValue) {
    const valStr = String(rawValue ?? '');
    const lowerType = (type || '').toLowerCase();
    if (lowerType === 'float' || lowerType === 'double') {
        return valStr.endsWith('f') ? valStr : `${valStr}f`;
    }
    return valStr;
}

function applySelectColor(selectEl) {
    const color = getTypeColor(selectEl.value);
    selectEl.style.backgroundColor = `${color}1f`;
    selectEl.style.color = color;
    selectEl.style.borderColor = `${color}88`;
}

function openEditValueModal({ spaceName, type, varName, currentValue, onUpdated }) {
    modalCounter++;
    const overlayEl = document.createElement('div');
    overlayEl.id = `lspaceEditOverlay_${modalCounter}`;
    overlayEl.className = 'lspace-overlay';

    const color = getTypeColor(type);

    overlayEl.innerHTML = `
        <div class="lspace-modal" role="dialog" aria-modal="true">
            <div class="lspace-header">
                <span class="lspace-title">Edit Value — <strong style="color:${color}">${escapeHtml(type)}</strong> ${escapeHtml(varName)}</span>
                <button type="button" class="lspace-close" title="Cancel">×</button>
            </div>
            <div class="lspace-body">
                <label class="lspace-label">New Value (${escapeHtml(spaceName)} / ${escapeHtml(varName)})</label>
                <input type="text" class="lspace-input lspace-edit-val-input" value="${escapeHtml(currentValue)}" placeholder="Enter new value...">
                <button type="button" class="lspace-btn-add lspace-edit-save-btn">Save</button>
            </div>
            <div class="lspace-footer">
                <span class="lspace-resp-label">Response</span>
                <div class="lspace-response-box lspace-edit-resp-box">Ready.</div>
            </div>
        </div>
    `;

    document.body.appendChild(overlayEl);

    const cancelBtn = overlayEl.querySelector('.lspace-close');
    const valInput = overlayEl.querySelector('.lspace-edit-val-input');
    const saveBtn = overlayEl.querySelector('.lspace-edit-save-btn');
    const respBox = overlayEl.querySelector('.lspace-edit-resp-box');

    const cancelModal = () => {
        window.removeEventListener('keydown', handleKeyDown);
        overlayEl.remove();
    };

    const submitEdit = async () => {
        const newVal = valInput.value.trim();
        const url = `app://func?Call=lvSpace&SName=${encodeURIComponent(spaceName)}&VName=${encodeURIComponent(varName)}&CMD=S&Type=${encodeURIComponent(type)}&Val=${encodeURIComponent(newVal)}`;

        saveBtn.disabled = true;
        respBox.style.color = '#fbbf24';
        respBox.textContent = 'Saving...';

        try {
            const res = await fetch(url);
            const rawText = (await res.text()).trim();
            const isSuccess = res.ok && rawText === 'Successful';

            if (isSuccess) {
                respBox.style.color = '#4ade80';
                respBox.textContent = rawText;
                if (onUpdated) {
                    onUpdated(newVal);
                }
                cancelModal();
            } else {
                respBox.style.color = '#f87171';
                respBox.textContent = rawText ? `failed to update (${rawText})` : 'failed to update';
            }
        } catch (err) {
            respBox.style.color = '#f87171';
            respBox.textContent = `failed to update: ${err.message}`;
        } finally {
            saveBtn.disabled = false;
        }
    };

    const handleKeyDown = (e) => {
        if (e.key === 'Escape') {
            e.preventDefault();
            cancelModal();
        } else if (e.key === 'Enter') {
            e.preventDefault();
            submitEdit();
        }
    };

    cancelBtn.addEventListener('click', cancelModal);
    overlayEl.addEventListener('mousedown', (e) => {
        if (e.target === overlayEl) cancelModal();
    });
    saveBtn.addEventListener('click', submitEdit);
    window.addEventListener('keydown', handleKeyDown);

    setTimeout(() => {
        valInput.focus();
        valInput.select();
    }, 10);
}

function createVariableStrip({ spaceName, type, varName, value, locked = false, rows = 3, cols = 3, elemType = 'double', data = null, isGpuBuf = false, onDeleted }) {
    const color = getTypeColor(type);
    let currentValue = value;
    let isLocked = Boolean(locked);
    let curData = Array.isArray(data) ? data : null;
    const isMatrix = String(type || '').toLowerCase() === 'matrix';

    const stripEl = document.createElement('div');
    stripEl.className = 'lspace-var-strip';
    stripEl.style.borderLeftColor = color;
    stripEl.style.backgroundColor = `${color}18`;

    stripEl.innerHTML = `
        <button type="button" class="lspace-var-del" title="Delete Variable">🗑</button>
        <button type="button" class="lspace-var-lock${isLocked ? ' is-locked' : ''}" title="${isLocked ? 'Locked (Read-Only) — Click to unlock' : 'Unlocked — Click to lock read-only'}">${isLocked ? '🔒' : '🔓'}</button>
        <span class="lspace-var-type" style="color: ${color};">${escapeHtml(isMatrix ? `${type} ${rows}×${cols}` : type)}</span>
        <span class="lspace-var-name lspace-var-editable" title="Click to change value">${escapeHtml(varName)}</span>
        <span class="lspace-var-val lspace-var-editable" title="Click to change value">${escapeHtml(formatStripValue(type, currentValue))}</span>
        ${isMatrix ? '<button type="button" class="lspace-var-grid-btn" title="Open Visual Matrix Grid">Grid</button>' : ''}
    `;

    const delBtn = stripEl.querySelector('.lspace-var-del');
    const lockBtn = stripEl.querySelector('.lspace-var-lock');
    const nameEl = stripEl.querySelector('.lspace-var-name');
    const valEl = stripEl.querySelector('.lspace-var-val');
    const gridBtn = stripEl.querySelector('.lspace-var-grid-btn');

    lockBtn?.addEventListener('click', async () => {
        const nextLocked = !isLocked;
        const url = `app://func?Call=lvSpace&SName=${encodeURIComponent(spaceName)}&VName=${encodeURIComponent(varName)}&CMD=K&Locked=${nextLocked ? 1 : 0}`;
        try {
            const res = await fetch(url);
            if (res.ok && (await res.text()).trim() === 'Successful') {
                isLocked = nextLocked;
                lockBtn.textContent = isLocked ? '🔒' : '🔓';
                lockBtn.classList.toggle('is-locked', isLocked);
                lockBtn.title = isLocked ? 'Locked (Read-Only) — Click to unlock' : 'Unlocked — Click to lock read-only';
                fetchVarSpaces();
            }
        } catch (err) {
            console.error(err);
        }
    });

    const openMatrixInspector = () => {
        openMatrixModal({
            title: isGpuBuf ? 'GPU Matrix' : `${spaceName} Matrix`,
            name: varName,
            rows: rows || 3,
            cols: cols || 3,
            data: curData || currentValue,
            elemType: elemType || 'double',
            isGpu: isGpuBuf || spaceName === 'GPU',
            editable: !isLocked,
            onCellCommit: async (r, c, newVal, nextArr) => {
                curData = nextArr;
                if (isGpuBuf) {
                    await fetch(`app://func?Call=gpu&CMD=setBufferCell&Name=${encodeURIComponent(varName)}&Row=${r}&Col=${c}&Val=${encodeURIComponent(newVal)}`);
                } else {
                    await fetch(`app://func?Call=lvSpace&SName=${encodeURIComponent(spaceName)}&VName=${encodeURIComponent(varName)}&CMD=SET_CELL&Row=${r}&Col=${c}&Val=${encodeURIComponent(newVal)}`);
                    fetchVarSpaces();
                }
            }
        });
    };

    const handleOpenEdit = () => {
        if (isMatrix) {
            openMatrixInspector();
            return;
        }
        openEditValueModal({
            spaceName,
            type,
            varName,
            currentValue,
            onUpdated: (updatedVal) => {
                currentValue = updatedVal;
                valEl.textContent = formatStripValue(type, currentValue);
            }
        });
    };

    gridBtn?.addEventListener('click', openMatrixInspector);
    nameEl.addEventListener('click', handleOpenEdit);
    valEl.addEventListener('click', handleOpenEdit);

    delBtn.addEventListener('click', async () => {
        const url = isGpuBuf
            ? `app://func?Call=gpu&CMD=removeBuffer&Name=${encodeURIComponent(varName)}`
            : `app://func?Call=lvSpace&SName=${encodeURIComponent(spaceName)}&VName=${encodeURIComponent(varName)}&CMD=D`;
        delBtn.disabled = true;

        try {
            const res = await fetch(url);
            const rawText = (await res.text()).trim();
            const isSuccess = isGpuBuf ? res.ok : (res.ok && rawText === 'Successful');

            if (isSuccess) {
                if (onDeleted) onDeleted();
                stripEl.remove();
            } else {
                delBtn.disabled = false;
                valEl.textContent = `Delete failed: ${rawText || 'Error'}`;
                valEl.style.color = '#f87171';
            }
        } catch (err) {
            delBtn.disabled = false;
            valEl.textContent = `Delete failed: ${err.message}`;
            valEl.style.color = '#f87171';
        }
    });

    return stripEl;
}

function openCreateVariableModal({ spaceName, onCreated }) {
    modalCounter++;
    const overlayEl = document.createElement('div');
    overlayEl.id = `lspaceVarOverlay_${modalCounter}`;
    overlayEl.className = 'lspace-overlay';

    const optionsHtml = VAR_TYPES
        .map(t => {
            const c = getTypeColor(t);
            return `<option value="${t}" style="background-color:#1e293b;color:${c};font-weight:600;">${t}</option>`;
        })
        .join('');

    overlayEl.innerHTML = `
        <div class="lspace-modal" role="dialog" aria-modal="true">
            <div class="lspace-header">
                <span class="lspace-title">Add Variable (${escapeHtml(spaceName)})</span>
                <button type="button" class="lspace-close" title="Cancel">×</button>
            </div>
            <div class="lspace-body">
                <label class="lspace-label">Type</label>
                <select class="lspace-input lspace-var-type-select">
                    ${optionsHtml}
                </select>

                <label class="lspace-label">Name</label>
                <input type="text" class="lspace-input lspace-var-name-input" value="" placeholder="Name...">

                <label class="lspace-label">Value</label>
                <input type="text" class="lspace-input lspace-var-val-input" value="" placeholder="Value...">

                <button type="button" class="lspace-btn-add lspace-var-create-btn">Create</button>
            </div>
            <div class="lspace-footer">
                <span class="lspace-resp-label">Response</span>
                <div class="lspace-response-box lspace-var-resp-box">Ready.</div>
            </div>
        </div>
    `;

    document.body.appendChild(overlayEl);

    const cancelBtn = overlayEl.querySelector('.lspace-close');
    const typeSelect = overlayEl.querySelector('.lspace-var-type-select');
    const nameInput = overlayEl.querySelector('.lspace-var-name-input');
    const valInput = overlayEl.querySelector('.lspace-var-val-input');
    const createBtn = overlayEl.querySelector('.lspace-var-create-btn');
    const respBox = overlayEl.querySelector('.lspace-var-resp-box');

    let userEditedValue = false;
    applySelectColor(typeSelect);

    typeSelect.addEventListener('change', () => {
        applySelectColor(typeSelect);
    });

    valInput.addEventListener('input', () => {
        userEditedValue = true;
    });

    const cancelModal = () => {
        window.removeEventListener('keydown', handleKeyDown);
        overlayEl.remove();
    };

    const submitVariable = async () => {
        const type = typeSelect.value;
        const varName = nameInput.value.trim();
        const val = valInput.value.trim();

        if (!varName) {
            respBox.style.color = '#f87171';
            respBox.textContent = 'failed to create: variable name is required';
            return;
        }

        const url = `app://func?Call=lvSpace&SName=${encodeURIComponent(spaceName)}&VName=${encodeURIComponent(varName)}&CMD=C&Type=${encodeURIComponent(type)}&Val=${encodeURIComponent(val)}`;

        createBtn.disabled = true;
        respBox.style.color = '#fbbf24';
        respBox.textContent = 'Creating...';

        try {
            const res = await fetch(url);
            const rawText = (await res.text()).trim();
            const isSuccess = res.ok && rawText === 'Successful';

            if (isSuccess) {
                respBox.style.color = '#4ade80';
                respBox.textContent = rawText;
                if (onCreated) {
                    onCreated({ type, varName, value: val });
                }
                cancelModal();
            } else {
                respBox.style.color = '#f87171';
                respBox.textContent = rawText ? `failed to create (${rawText})` : 'failed to create';
            }
        } catch (err) {
            respBox.style.color = '#f87171';
            respBox.textContent = `failed to create: ${err.message}`;
        } finally {
            createBtn.disabled = false;
        }
    };

    const handleKeyDown = (e) => {
        if (e.key === 'Escape') {
            e.preventDefault();
            cancelModal();
        } else if (e.key === 'Enter' && document.activeElement?.tagName.toLowerCase() !== 'select') {
            e.preventDefault();
            submitVariable();
        }
    };

    cancelBtn.addEventListener('click', cancelModal);
    overlayEl.addEventListener('mousedown', (e) => {
        if (e.target === overlayEl) cancelModal();
    });
    createBtn.addEventListener('click', submitVariable);
    window.addEventListener('keydown', handleKeyDown);

    setTimeout(() => {
        nameInput.focus();
        nameInput.select();
    }, 10);
}

export function buildLocalSpaceNode({ name, response, isOk, initialVars = [] }) {
    const nodeEl = document.createElement('div');
    const nodeId = generateNodeId('lspace');
    nodeEl.className = 'bp-node lspace-node';
    nodeEl.dataset.nodeId = nodeId;
    nodeEl.dataset.spaceName = name;

    // Internal JS collection of variable entries in this LocalSpace
    let variables = Array.isArray(initialVars) ? initialVars.map(v => ({
        type: v.Type || v.type || 'int',
        varName: v.Name || v.varName || '',
        value: v.Value ?? v.value ?? '',
        locked: Boolean(v.Locked ?? v.locked)
    })) : [];

    let currentAddress = '';
    const updateSpacePointer = () => {
        const match = getCachedVarSpaces().find(s => s.Name === name);
        if (match?.Address) currentAddress = match.Address;
        const pinEl = nodeEl.querySelector('.wire-pin[data-pin-name="space_out"]');
        if (pinEl) pinEl.dataset.storedValue = currentAddress || name;
    };

    registerNode(nodeId, nodeEl, {
        getData: () => ({
            nodeType: (name === 'GPU' || name === 'gpu') ? 'GpuSpace' : 'LocalSpace',
            spaceName: name,
            address: currentAddress,
            variables: variables.map(v => ({ ...v }))
        }),
        getPinValue: (pinName) => {
            if (pinName === 'space_out' || pinName === 'out') {
                const match = getCachedVarSpaces().find(s => s.Name === name);
                return match?.Address || currentAddress || name;
            }
            return undefined;
        }
    });

    const isBuiltinGlobal = name === 'Global';
    const isGpu = name === 'GPU';
    const dimBadge = isGpu ? '<span class="ws-dim-badge is-gpu">GPU</span>' : '';
    const hdrPrefix = isGpu ? 'GPU Space' : 'LocalSpace';
    if (isGpu) nodeEl.classList.add('gpu-dim-node');

    nodeEl.innerHTML = `
        <div class="bp-header">
            <div class="bp-title">
                <span class="exec-pin"></span>
                <span>${hdrPrefix} : ${escapeHtml(name)}</span>
                ${dimBadge}
                <span class="node-scope-wrap" title="Scope ID (blocks access from smaller scopes)">S:<input type="number" class="node-scope-inp" min="0" value="${(isBuiltinGlobal || isGpu) ? 0 : 1}"></span>
            </div>
            <div class="lspace-header-actions">
                <button type="button" class="btn-refresh-space" title="Refresh Space Variables">↻</button>
                <button type="button" class="btn-clear-var" title="Clear ${hdrPrefix} Variables">🧹</button>
                ${(isBuiltinGlobal || isGpu) ? '' : '<button type="button" class="btn-delete-space" title="Delete LocalSpace">🗑</button>'}
                <span class="wire-pin wire-pin--data wire-pin--out wire-out" data-pin="out" data-pin-kind="data" data-pin-name="space_out" data-space="${escapeHtml(name)}" title="Output Pointer"></span>
                <button type="button" class="btn-remove" title="Cancel / Close Node">×</button>
            </div>
        </div>
        <div class="bp-body">
            <div class="lspace-scope-bar">
                <div class="lspace-meta">Scope Name: <strong>${escapeHtml(name)}</strong></div>
                <button type="button" class="btn-add-var" title="Add Variable">+</button>
            </div>
            <div class="lspace-vars-list"></div>
        </div>
        <div class="bp-footer">
            <div class="response-box lspace-node-response">${escapeHtml(response || 'Created.')}</div>
        </div>
    `;

    const respBox = nodeEl.querySelector('.lspace-node-response');
    const varsListEl = nodeEl.querySelector('.lspace-vars-list');
    const addVarBtn = nodeEl.querySelector('.btn-add-var');
    const refreshBtn = nodeEl.querySelector('.btn-refresh-space');
    const clearVarBtn = nodeEl.querySelector('.btn-clear-var');
    const deleteNodeBtn = nodeEl.querySelector('.btn-delete-space');
    const cancelNodeBtn = nodeEl.querySelector('.btn-remove');
    const scopeInp = nodeEl.querySelector('.node-scope-inp');

    const unsubScope = bindHeaderScopeInput(scopeInp, {
        lockedZero: isBuiltinGlobal || isGpu,
        onSync: async (nextScope) => {
            try {
                await fetch(`app://func?Call=lSpace&SName=${encodeURIComponent(name)}&CMD=S&Scope=${nextScope}`);
                fetchVarSpaces();
            } catch (_) {}
        }
    });

    const renderVariableStrip = (entry) => {
        const stripEl = createVariableStrip({
            spaceName: name,
            ...entry,
            onDeleted: () => {
                variables = variables.filter(v => v !== entry);
                fetchVarSpaces();
            }
        });
        varsListEl.appendChild(stripEl);
    };

    const syncVarsFromList = (liveVars, extraGpuBufs = null) => {
        if (!Array.isArray(liveVars)) return;
        variables = liveVars.map(v => ({
            type: v.Type || v.type || 'int',
            varName: v.Name || v.varName || '',
            value: String(v.Value ?? v.value ?? ''),
            locked: Boolean(v.Locked ?? v.locked),
            rows: v.Rows ?? 3,
            cols: v.Cols ?? 3,
            elemType: v.ElemType || 'double',
            data: Array.isArray(v.Data) ? v.Data : null,
            isGpuBuf: false
        }));
        if (Array.isArray(extraGpuBufs)) {
            for (const b of extraGpuBufs) {
                variables.push({
                    type: b.kind || 'array',
                    varName: b.name,
                    value: b.preview || '',
                    locked: false,
                    rows: b.rows || 1,
                    cols: b.cols || b.count || 1,
                    elemType: b.type || 'float',
                    data: Array.isArray(b.data) ? b.data : null,
                    isGpuBuf: true
                });
            }
        }
        varsListEl.innerHTML = '';
        variables.forEach(renderVariableStrip);
    };

    variables.forEach(renderVariableStrip);
    fetchSpaceVars(name).then((liveVars) => {
        if (Array.isArray(liveVars)) {
            syncVarsFromList(liveVars);
        }
    });

    const unsubscribe = subscribeVarSpaces((spaces) => {
        const match = spaces.find(s => s.Name === name);
        if (match) {
            updateSpacePointer();
            if (scopeInp && typeof match.ScopeId === 'number' && name !== 'Global' && document.activeElement !== scopeInp) {
                scopeInp.value = String(match.ScopeId);
            }
            if (Array.isArray(match.Variables)) {
                syncVarsFromList(match.Variables);
            }
        }
    });
    fetchVarSpaces().then(() => updateSpacePointer());

    respBox.style.color = isOk ? '#4ade80' : '#f87171';

    refreshBtn?.addEventListener('click', async () => {
        refreshBtn.disabled = true;
        respBox.style.color = '#fbbf24';
        respBox.textContent = 'Refreshing...';
        try {
            const liveVars = await fetchSpaceVars(name);
            let extraBufs = null;
            if (isGpu) {
                try {
                    const bRes = await fetch('app://func?Call=gpu&CMD=listBuffers');
                    const bParsed = JSON.parse((await bRes.text()).trim());
                    if (bParsed?.ok && Array.isArray(bParsed.buffers)) extraBufs = bParsed.buffers;
                } catch (_) {}
            }
            syncVarsFromList(liveVars, extraBufs);
            respBox.style.color = '#4ade80';
            respBox.textContent = `Refreshed (${variables.length} vars)`;
        } catch (err) {
            respBox.style.color = '#f87171';
            respBox.textContent = `Refresh failed: ${err.message}`;
        } finally {
            refreshBtn.disabled = false;
        }
    });

    cancelNodeBtn.addEventListener('click', () => {
        unsubScope();
        unsubscribe();
        variables = [];
        unregisterNode(nodeId);
        nodeEl.remove();
        disconnectPinsForNode(nodeEl);
    });

    deleteNodeBtn?.addEventListener('click', async () => {
        const url = `app://func?Call=lSpace&SName=${encodeURIComponent(name)}&CMD=D`;
        deleteNodeBtn.disabled = true;
        respBox.style.color = '#fbbf24';
        respBox.textContent = 'Deleting scope...';
        disconnectPinsForNode(nodeEl);

        try {
            const res = await fetch(url);
            const rawText = (await res.text()).trim();
            const isSuccess = res.ok && rawText === 'Successful';

            if (isSuccess) {
                unsubScope();
                unsubscribe();
                variables = [];
                unregisterNode(nodeId);
                nodeEl.remove();
                fetchVarSpaces();
            } else {
                deleteNodeBtn.disabled = false;
                respBox.style.color = '#f87171';
                respBox.textContent = rawText ? `Delete failed (${rawText})` : 'Delete failed';
            }
        } catch (err) {
            deleteNodeBtn.disabled = false;
            respBox.style.color = '#f87171';
            respBox.textContent = `Delete failed: ${err.message}`;
        }
    });

    addVarBtn.addEventListener('click', () => {
        openCreateVariableModal({
            spaceName: name,
            onCreated: (createdVar) => {
                const entry = { ...createdVar };
                variables.push(entry);
                renderVariableStrip(entry);
                fetchVarSpaces();
            }
        });
    });

    clearVarBtn.addEventListener('click', async () => {
        const url = `app://func?Call=lSpace&SName=${encodeURIComponent(name)}&CMD=R`;
        clearVarBtn.disabled = true;
        respBox.style.color = '#fbbf24';
        respBox.textContent = 'Clearing variables...';

        try {
            const res = await fetch(url);
            const rawText = (await res.text()).trim();
            const isSuccess = res.ok && rawText === 'Successful';

            if (isSuccess) {
                variables = [];
                varsListEl.innerHTML = '';
                respBox.style.color = '#4ade80';
                respBox.textContent = rawText;
                fetchVarSpaces();
            } else {
                respBox.style.color = '#f87171';
                respBox.textContent = rawText ? `Clear failed (${rawText})` : 'Clear failed';
            }
        } catch (err) {
            respBox.style.color = '#f87171';
            respBox.textContent = `Clear failed: ${err.message}`;
        } finally {
            clearVarBtn.disabled = false;
        }
    });

    return nodeEl;
}