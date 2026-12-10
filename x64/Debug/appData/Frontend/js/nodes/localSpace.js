import { generateNodeId, registerNode, unregisterNode } from '../getID.js';
import { fetchVarSpaces, fetchSpaceVars, subscribeVarSpaces } from '../varSpaceRegistry.js';
import { bindHeaderScopeInput } from '../scopeRegistry.js';

const VAR_TYPES = ['int', 'float', 'double', 'char', 'string', 'bool'];

const TYPE_COLORS = {
    int: '#3b82f6',
    float: '#22c55e',
    double: '#06b6d4',
    char: '#f59e0b',
    string: '#ec4899',
    bool: '#ef4444'
};

const DEFAULT_VALUES = {
    int: '0',
    float: '0.0',
    double: '0.0',
    char: 'a',
    string: '',
    bool: 'false'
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

function createVariableStrip({ spaceName, type, varName, value, locked = false, onDeleted }) {
    const color = getTypeColor(type);
    let currentValue = value;
    let isLocked = Boolean(locked);

    const stripEl = document.createElement('div');
    stripEl.className = 'lspace-var-strip';
    stripEl.style.borderLeftColor = color;
    stripEl.style.backgroundColor = `${color}18`;

    stripEl.innerHTML = `
        <button type="button" class="lspace-var-del" title="Delete Variable">🗑</button>
        <button type="button" class="lspace-var-lock${isLocked ? ' is-locked' : ''}" title="${isLocked ? 'Locked (Read-Only) — Click to unlock' : 'Unlocked — Click to lock read-only'}">${isLocked ? '🔒' : '🔓'}</button>
        <span class="lspace-var-type" style="color: ${color};">${escapeHtml(type)}</span>
        <span class="lspace-var-name lspace-var-editable" title="Click to change value">${escapeHtml(varName)}</span>
        <span class="lspace-var-val lspace-var-editable" title="Click to change value">${escapeHtml(formatStripValue(type, currentValue))}</span>
    `;

    const delBtn = stripEl.querySelector('.lspace-var-del');
    const lockBtn = stripEl.querySelector('.lspace-var-lock');
    const nameEl = stripEl.querySelector('.lspace-var-name');
    const valEl = stripEl.querySelector('.lspace-var-val');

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

    const handleOpenEdit = () => {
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

    nameEl.addEventListener('click', handleOpenEdit);
    valEl.addEventListener('click', handleOpenEdit);

    delBtn.addEventListener('click', async () => {
        const url = `app://func?Call=lvSpace&SName=${encodeURIComponent(spaceName)}&VName=${encodeURIComponent(varName)}&CMD=D`;
        delBtn.disabled = true;

        try {
            const res = await fetch(url);
            const rawText = (await res.text()).trim();
            const isSuccess = res.ok && rawText === 'Successful';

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
                <input type="text" class="lspace-input lspace-var-name-input" value="Var1" placeholder="Variable name...">

                <label class="lspace-label">Value</label>
                <input type="text" class="lspace-input lspace-var-val-input" value="${DEFAULT_VALUES.int}" placeholder="Variable value...">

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
        if (!userEditedValue) {
            valInput.value = DEFAULT_VALUES[typeSelect.value] ?? '';
        }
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

    registerNode(nodeId, nodeEl, () => ({
        nodeType: 'LocalSpace',
        spaceName: name,
        variables: variables.map(v => ({ ...v }))
    }));

    nodeEl.innerHTML = `
        <div class="bp-header" style="display:flex;align-items:center;justify-content:space-between;">
            <div class="bp-title">
                <span class="exec-pin"></span>
                <span>LocalSpace : ${escapeHtml(name)}</span>
                <span class="node-scope-wrap" title="Scope ID (blocks access from smaller scopes)">S:<input type="number" class="node-scope-inp" min="0" value="${name === 'Global' ? 0 : 1}"></span>
            </div>
            <div class="lspace-header-actions">
                <button type="button" class="btn-refresh-space" title="Refresh Space Variables">↻</button>
                <button type="button" class="btn-clear-var" title="Clear LocalSpace Variables">🧹</button>
                ${name === 'Global' ? '' : '<button type="button" class="btn-delete-space" title="Delete LocalSpace">🗑</button>'}
                <button type="button" class="btn-remove" title="Cancel / Close Node">×</button>
                <span class="wire-pin wire-pin--out wire-out" data-pin="out" data-space="${escapeHtml(name)}" title="Output Pointer"></span>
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
        lockedZero: name === 'Global',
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

    const syncVarsFromList = (liveVars) => {
        if (!Array.isArray(liveVars)) return;
        variables = liveVars.map(v => ({
            type: v.Type || v.type || 'int',
            varName: v.Name || v.varName || '',
            value: String(v.Value ?? v.value ?? ''),
            locked: Boolean(v.Locked ?? v.locked)
        }));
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
            if (scopeInp && typeof match.ScopeId === 'number' && name !== 'Global' && document.activeElement !== scopeInp) {
                scopeInp.value = String(match.ScopeId);
            }
            if (Array.isArray(match.Variables)) {
                syncVarsFromList(match.Variables);
            }
        }
    });

    respBox.style.color = isOk ? '#4ade80' : '#f87171';

    refreshBtn?.addEventListener('click', async () => {
        refreshBtn.disabled = true;
        respBox.style.color = '#fbbf24';
        respBox.textContent = 'Refreshing...';
        try {
            const liveVars = await fetchSpaceVars(name);
            syncVarsFromList(liveVars);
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