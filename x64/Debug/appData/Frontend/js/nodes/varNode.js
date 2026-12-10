import { generateNodeId, registerNode, unregisterNode, getID } from '../getID.js';
import {
    fetchVarSpaces,
    fetchSpaceVars,
    getCachedVarSpaces,
    subscribeVarSpaces
} from '../varSpaceRegistry.js';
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

const VAR_TYPES = ['int', 'float', 'double', 'char', 'string', 'bool'];
const DEFAULT_VALUES = {
    int: '0',
    float: '0.0',
    double: '0.0',
    char: 'a',
    string: '',
    bool: 'false'
};

let varNodeCounter = 0;

function escapeHtml(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function attachSpacePicker(spaceInput, spaceDropdown, isLockedFn, onChosen) {
    const render = () => {
        const q = spaceInput.value.trim().toLowerCase();
        const spaces = getCachedVarSpaces().filter(s =>
            s.Name.toLowerCase().includes(q) || (s.Address || '').toLowerCase().includes(q)
        );
        if (spaces.length === 0) {
            spaceDropdown.innerHTML = `<div class="sfunc-option-empty">Global (default)</div>`;
            return;
        }
        spaceDropdown.innerHTML = spaces.map(s => `
            <div class="sfunc-option" data-space="${escapeHtml(s.Name)}">
                <span class="sfunc-option-name">${escapeHtml(s.Name)}</span>
                <span class="sfunc-option-meta">${s.Global ? 'global' : 'local'}</span>
            </div>
        `).join('');
        spaceDropdown.querySelectorAll('.sfunc-option').forEach(opt => {
            opt.addEventListener('mousedown', (e) => {
                e.preventDefault();
                spaceInput.value = opt.dataset.space;
                spaceDropdown.classList.add('hidden');
                onChosen(opt.dataset.space);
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
        onChosen(spaceInput.value.trim() || 'Global');
    });
}

// Shared helper for Use Var and Delete Var space/variable lookup + wire linking
function attachVarSpaceLookup({
    nodeEl,
    varInPin,
    spaceInput,
    spaceDropdown,
    nameInput,
    nameDropdown,
    statusMsgEl,
    initialSpace,
    initialVarName,
    onVarPicked,
    onSpaceSynced,
    onTitleSync
}) {
    let manualSpace = (initialSpace || 'Global').trim() || 'Global';
    let wiredSpace = '';
    let selectedVarName = initialVarName || '';
    let spaceVars = [];

    const effectiveSpace = () => wiredSpace || spaceInput.value.trim() || 'Global';

    const refreshSpaceVars = async () => {
        const sname = effectiveSpace();
        spaceVars = await fetchSpaceVars(sname);
        const matchSpace = getCachedVarSpaces().find(s => s.Name === sname);
        const addr = matchSpace?.Address || '';
        const matchVar = selectedVarName ? spaceVars.find(v => v.Name === selectedVarName) : null;
        onSpaceSynced?.({ spaceName: sname, address: addr, matchVar, spaceVars });
    };

    const renderNameDropdown = () => {
        const q = nameInput.value.trim().toLowerCase();
        const matches = spaceVars.filter(v =>
            v.Name.toLowerCase().includes(q) || v.Type.toLowerCase().includes(q)
        );
        if (matches.length === 0) {
            nameDropdown.innerHTML = `<div class="sfunc-option-empty">No vars in ${escapeHtml(effectiveSpace())}</div>`;
            return;
        }
        nameDropdown.innerHTML = matches.map(v => `
            <div class="sfunc-option" data-name="${escapeHtml(v.Name)}" data-type="${escapeHtml(v.Type)}" data-val="${escapeHtml(v.Value)}">
                <span class="sfunc-option-name">${escapeHtml(v.Name)}</span>
                <span class="sfunc-option-meta">${escapeHtml(v.Type)} • ${escapeHtml(v.Value)}</span>
            </div>
        `).join('');
        nameDropdown.querySelectorAll('.sfunc-option').forEach(opt => {
            opt.addEventListener('mousedown', (e) => {
                e.preventDefault();
                selectedVarName = opt.dataset.name;
                nameInput.value = selectedVarName;
                nameDropdown.classList.add('hidden');
                onVarPicked?.({
                    name: opt.dataset.name,
                    type: opt.dataset.type,
                    value: opt.dataset.val ?? ''
                });
            });
        });
    };

    attachSpacePicker(spaceInput, spaceDropdown, () => !!wiredSpace, async (chosen) => {
        manualSpace = chosen;
        statusMsgEl.style.color = '#94a3b8';
        statusMsgEl.textContent = `Space: ${chosen}`;
        await refreshSpaceVars();
    });

    nameInput.addEventListener('focus', async () => {
        await refreshSpaceVars();
        renderNameDropdown();
        nameDropdown.classList.remove('hidden');
    });
    nameInput.addEventListener('input', () => {
        selectedVarName = nameInput.value.trim();
        onTitleSync?.(selectedVarName);
        renderNameDropdown();
        nameDropdown.classList.remove('hidden');
    });
    nameInput.addEventListener('blur', () => {
        setTimeout(() => nameDropdown.classList.add('hidden'), 120);
    });

    const unsubscribe = subscribeVarSpaces(() => {
        const match = getCachedVarSpaces().find(s => s.Name === effectiveSpace());
        if (match?.Variables) spaceVars = match.Variables;
    });

    nodeEl.addEventListener('wire-connection-change', async (e) => {
        if (e.detail.inPin !== varInPin) return;
        const connectedId = e.detail.sourceNodeId;
        if (connectedId) {
            const src = getID(connectedId);
            if (src?.spaceName && src.nodeType === 'LocalSpace') {
                wiredSpace = src.spaceName;
                spaceInput.value = wiredSpace;
                spaceInput.readOnly = true;
            }
            if (src?.varName && e.detail.sourcePinName !== 'return_out') {
                selectedVarName = src.varName;
                nameInput.value = src.varName;
                onVarPicked?.({
                    name: src.varName,
                    type: src.varType || '',
                    value: undefined,
                    fromWire: true
                });
            }
            await refreshSpaceVars();
            statusMsgEl.style.color = '#38bdf8';
            statusMsgEl.textContent = `Linked: ${e.detail.sourcePinName || effectiveSpace()}`;
        } else {
            wiredSpace = '';
            spaceInput.readOnly = false;
            spaceInput.value = manualSpace || 'Global';
            await refreshSpaceVars();
            statusMsgEl.style.color = '#94a3b8';
            statusMsgEl.textContent = `Space: ${effectiveSpace()}`;
        }
    });

    fetchVarSpaces().then(() => refreshSpaceVars());

    return {
        effectiveSpace,
        refreshSpaceVars,
        setSelectedVarName: (v) => { selectedVarName = v; },
        unsubscribe
    };
}

// Initialization-only variable node: no input/output signal pins, manual Create/Update button
export function buildCreateVarNode({ spaceName = 'Global', varName = '', varType = 'int' } = {}) {
    varNodeCounter++;
    const initialSpace = (spaceName || 'Global').trim() || 'Global';
    let selectedType = varType || 'int';
    let selectedAddress = '';
    let valueSnapshot = DEFAULT_VALUES[selectedType] ?? '0';

    const nodeEl = document.createElement('div');
    const nodeId = generateNodeId('varc');
    nodeEl.className = 'bp-node var-node var-init-node';
    nodeEl.dataset.nodeId = nodeId;

    const typeOptions = VAR_TYPES.map(t =>
        `<option value="${t}" ${t === selectedType ? 'selected' : ''}>${t}</option>`
    ).join('');

    nodeEl.innerHTML = `
        <div class="bp-header">
            <div class="bp-title">
                <span class="exec-pin"></span>
                <span class="var-node-title">${varName ? `Create : ${escapeHtml(varName)}` : `Create Var #${varNodeCounter}`}</span>
            </div>
            <div class="lspace-header-actions">
                <div class="bp-socket-stack">
                    <div class="bp-socket-row">
                        <span class="socket-label socket-label--data">Var</span>
                        <span class="wire-pin wire-pin--data wire-pin--out wire-out" data-pin="out" data-pin-kind="data" data-pin-name="var_out" title="Variable Snapshot Output"></span>
                    </div>
                </div>
                <button type="button" class="btn-remove" title="Remove Node">×</button>
            </div>
        </div>
        <div class="bp-body var-body-compact">
            <div class="sfunc-picker">
                <input type="text" class="inp-var-space" value="${escapeHtml(initialSpace)}" placeholder="Space (Global)" autocomplete="off">
                <div class="sfunc-dropdown var-space-dropdown hidden"></div>
            </div>
            <div class="var-row-2col">
                <select class="lspace-input inp-var-type">${typeOptions}</select>
                <input type="text" class="inp-var-name" value="${escapeHtml(varName)}" placeholder="Name...">
            </div>
            <div class="var-row-action">
                <input type="text" class="inp-var-val" value="${escapeHtml(valueSnapshot)}" placeholder="Value...">
                <button type="button" class="btn-var-exec">Create</button>
            </div>
            <div class="var-status-bar">
                <span class="node-timing">⏱ Init</span>
                <span class="var-status-msg">Space: ${escapeHtml(initialSpace)}</span>
            </div>
        </div>
    `;

    const titleEl = nodeEl.querySelector('.var-node-title');
    const spaceInput = nodeEl.querySelector('.inp-var-space');
    const spaceDropdown = nodeEl.querySelector('.var-space-dropdown');
    const typeSelect = nodeEl.querySelector('.inp-var-type');
    const nameInput = nodeEl.querySelector('.inp-var-name');
    const valInput = nodeEl.querySelector('.inp-var-val');
    const execBtn = nodeEl.querySelector('.btn-var-exec');
    const timingEl = nodeEl.querySelector('.node-timing');
    const statusMsgEl = nodeEl.querySelector('.var-status-msg');
    const varOutPin = nodeEl.querySelector('.wire-pin[data-pin-name="var_out"]');

    const effectiveSpace = () => spaceInput.value.trim() || 'Global';

    attachSpacePicker(spaceInput, spaceDropdown, () => false, (chosen) => {
        const match = getCachedVarSpaces().find(s => s.Name === chosen);
        selectedAddress = match?.Address || '';
        statusMsgEl.style.color = '#94a3b8';
        statusMsgEl.textContent = `Space: ${chosen}`;
    });

    typeSelect.addEventListener('change', () => {
        selectedType = typeSelect.value;
        valInput.value = DEFAULT_VALUES[selectedType] ?? '';
        valueSnapshot = valInput.value;
    });

    nameInput.addEventListener('input', () => {
        const v = nameInput.value.trim();
        titleEl.textContent = v ? `Create : ${v}` : `Create Var #${varNodeCounter}`;
    });

    valInput.addEventListener('input', () => {
        valueSnapshot = valInput.value;
    });

    const executeCreate = async () => {
        const sname = effectiveSpace();
        const vname = nameInput.value.trim();
        const vtype = typeSelect.value;
        const val = valInput.value;

        if (!vname) {
            statusMsgEl.style.color = '#f87171';
            statusMsgEl.textContent = 'Name required';
            return { ok: false, error: 'Variable name required' };
        }

        const t0 = performance.now();
        try {
            const url = `app://func?Call=lvSpace&SName=${encodeURIComponent(sname)}&VName=${encodeURIComponent(vname)}&CMD=C&Type=${encodeURIComponent(vtype)}&Val=${encodeURIComponent(val)}&Upsert=1`;
            const res = await fetch(url);
            const text = (await res.text()).trim();
            const elapsed = (performance.now() - t0).toFixed(2);

            const ok = res.ok && (text === 'Successful' || text === 'Updated');
            timingEl.textContent = `⏱ ${elapsed} ms`;
            statusMsgEl.style.color = ok ? '#4ade80' : '#f87171';
            statusMsgEl.textContent = ok
                ? `${sname}.${vname} = ${val}${text === 'Updated' ? ' (updated)' : ''}`
                : (text || 'Failed');

            if (ok) {
                valueSnapshot = val;
                if (varOutPin) varOutPin.dataset.storedValue = valueSnapshot;
                titleEl.textContent = `Create : ${vname}`;
                await fetchVarSpaces();
                return { ok: true };
            }
            return { ok: false, error: text || 'Create variable failed' };
        } catch (err) {
            timingEl.textContent = `⏱ ${(performance.now() - t0).toFixed(2)} ms`;
            statusMsgEl.style.color = '#f87171';
            statusMsgEl.textContent = err.message;
            return { ok: false, error: err.message };
        }
    };

    execBtn.addEventListener('click', () => executeCreate());

    registerNode(nodeId, nodeEl, {
        getData: () => ({
            nodeType: 'varCreate',
            spaceName: effectiveSpace(),
            varName: nameInput.value.trim(),
            varType: typeSelect.value,
            value: valInput.value,
            address: selectedAddress
        }),
        getPinValue: (pinName) => (pinName === 'var_out' ? valInput.value : undefined),
        declare: executeCreate
    });

    nodeEl.querySelector('.btn-remove').addEventListener('click', () => {
        unregisterNode(nodeId);
        nodeEl.remove();
    });

    return { element: nodeEl, index: varNodeCounter, id: nodeId };
}

// Strict variable update node: requires variable to exist (never creates one)
export function buildUseVarNode({ spaceName = 'Global', varName = '', varType = 'int' } = {}) {
    varNodeCounter++;
    let selectedVarName = varName || '';
    let selectedVarType = varType || 'int';
    let selectedAddress = '';
    let valueSnapshot = '';

    const nodeEl = document.createElement('div');
    const nodeId = generateNodeId('varu');
    nodeEl.className = 'bp-node var-node';
    nodeEl.dataset.nodeId = nodeId;

    nodeEl.innerHTML = `
        <div class="bp-header">
            <div class="bp-title">
                <span class="wire-pin wire-pin--signal wire-in" data-pin="in" data-pin-kind="signal" data-pin-name="exec_in" title="Input Run Signal"></span>
                <span class="wire-pin wire-pin--data wire-in" data-pin="in" data-pin-kind="data" data-pin-name="var_in" title="Space / Var / Snapshot Input"></span>
                <span class="var-node-title">${selectedVarName ? `Use : ${escapeHtml(selectedVarName)}` : `Use Var #${varNodeCounter}`}</span>
            </div>
            <div class="lspace-header-actions">
                <div class="bp-socket-stack">
                    <div class="bp-socket-row">
                        <span class="socket-label socket-label--sig">Sig</span>
                        <span class="wire-pin wire-pin--signal wire-pin--out wire-out" data-pin="out" data-pin-kind="signal" data-pin-name="exec_out" title="Output Run Signal"></span>
                    </div>
                    <div class="bp-socket-row">
                        <span class="socket-label socket-label--data">Var</span>
                        <span class="wire-pin wire-pin--data wire-pin--out wire-out" data-pin="out" data-pin-kind="data" data-pin-name="var_out" title="Share Variable & Value Snapshot"></span>
                    </div>
                </div>
                <button type="button" class="btn-remove" title="Remove Node">×</button>
            </div>
        </div>
        <div class="bp-body var-body-compact">
            <div class="sfunc-picker">
                <input type="text" class="inp-var-space" value="${escapeHtml((spaceName || 'Global').trim() || 'Global')}" placeholder="Space (Global)" autocomplete="off">
                <div class="sfunc-dropdown var-space-dropdown hidden"></div>
            </div>
            <div class="var-row-2col">
                <span class="pin-type-badge var-type-badge">${escapeHtml(selectedVarType)}</span>
                <div class="sfunc-picker">
                    <input type="text" class="inp-var-name" value="${escapeHtml(selectedVarName)}" placeholder="Search var..." autocomplete="off">
                    <div class="sfunc-dropdown var-name-dropdown hidden"></div>
                </div>
            </div>
            <div class="var-row-action">
                <input type="text" class="inp-var-val" value="" placeholder="New value...">
                <button type="button" class="btn-var-exec">Set</button>
            </div>
            <div class="var-status-bar">
                <span class="node-timing">⏱ —</span>
                <span class="var-status-msg">Space: ${escapeHtml((spaceName || 'Global').trim() || 'Global')}</span>
            </div>
        </div>
    `;

    const titleEl = nodeEl.querySelector('.var-node-title');
    const varInPin = nodeEl.querySelector('.wire-pin[data-pin-name="var_in"]');
    const varOutPin = nodeEl.querySelector('.wire-pin[data-pin-name="var_out"]');
    const spaceInput = nodeEl.querySelector('.inp-var-space');
    const spaceDropdown = nodeEl.querySelector('.var-space-dropdown');
    const varTypeBadge = nodeEl.querySelector('.var-type-badge');
    const nameInput = nodeEl.querySelector('.inp-var-name');
    const nameDropdown = nodeEl.querySelector('.var-name-dropdown');
    const valInput = nodeEl.querySelector('.inp-var-val');
    const execBtn = nodeEl.querySelector('.btn-var-exec');
    const timingEl = nodeEl.querySelector('.node-timing');
    const statusMsgEl = nodeEl.querySelector('.var-status-msg');

    const lookup = attachVarSpaceLookup({
        nodeEl,
        varInPin,
        spaceInput,
        spaceDropdown,
        nameInput,
        nameDropdown,
        statusMsgEl,
        initialSpace: spaceName,
        initialVarName: selectedVarName,
        onTitleSync: (v) => {
            selectedVarName = v;
            titleEl.textContent = v ? `Use : ${v}` : `Use Var #${varNodeCounter}`;
        },
        onVarPicked: ({ name, type, value }) => {
            selectedVarName = name;
            if (type) {
                selectedVarType = type;
                varTypeBadge.textContent = type;
            }
            if (value !== undefined) {
                valInput.value = value;
                valueSnapshot = value;
                if (varOutPin) varOutPin.dataset.storedValue = valueSnapshot;
            }
            titleEl.textContent = `Use : ${name}`;
        },
        onSpaceSynced: ({ address, matchVar }) => {
            selectedAddress = address;
            if (matchVar) {
                selectedVarType = matchVar.Type;
                varTypeBadge.textContent = matchVar.Type;
                valueSnapshot = matchVar.Value ?? valueSnapshot;
                if (varOutPin) varOutPin.dataset.storedValue = valueSnapshot;
                if (!valInput.value) valInput.value = matchVar.Value ?? '';
            }
        }
    });

    const executeUpdate = async (signal = null) => {
        const sname = lookup.effectiveSpace();
        const vname = nameInput.value.trim();
        const runEpoch = signal?.runEpoch ?? getRunEpoch();
        const cycleId = signal?.cycleId ?? nextCycleId();
        const threadId = signal?.threadId || 'Manual';

        if (signal && isCycleStopped(cycleId, runEpoch)) return false;

        if (!vname) {
            statusMsgEl.style.color = '#f87171';
            statusMsgEl.textContent = 'Select a variable';
            reportNodeError(nodeId, 'Variable name missing', signal);
            return false;
        }

        const srcNode = varInPin?.dataset.connectedFromId ? getID(varInPin.dataset.connectedFromId) : null;
        const isDataFeed = srcNode && srcNode.nodeType !== 'LocalSpace';
        const wiredVal = isDataFeed ? readInputPinValue(varInPin, undefined) : undefined;
        const val = wiredVal !== undefined ? String(wiredVal) : valInput.value;
        if (wiredVal !== undefined) valInput.value = val;

        const workToken = beginWork(nodeId, cycleId);
        const t0 = performance.now();
        try {
            const url = `app://func?Call=lvSpace&SName=${encodeURIComponent(sname)}&VName=${encodeURIComponent(vname)}&CMD=S&Val=${encodeURIComponent(val)}`;
            const res = await fetch(url);
            const text = (await res.text()).trim();
            const elapsed = (performance.now() - t0).toFixed(2);
            if (signal && isCycleStopped(cycleId, runEpoch)) return false;

            const ok = res.ok && text === 'Successful';
            timingEl.textContent = `⏱ ${elapsed} ms`;
            statusMsgEl.style.color = ok ? '#4ade80' : '#f87171';
            statusMsgEl.textContent = ok ? `${sname}.${vname} = ${val}` : (text || 'Failed');

            if (ok) {
                selectedVarName = vname;
                lookup.setSelectedVarName(vname);
                valueSnapshot = val;
                if (varOutPin) varOutPin.dataset.storedValue = valueSnapshot;
                titleEl.textContent = `Use : ${vname}`;
                await fetchVarSpaces();
                await lookup.refreshSpaceVars();
                endWork(workToken);
                await emitSignal(nodeId, 'exec_out', {
                    runEpoch,
                    cycleId,
                    threadId,
                    active: true,
                    value: valueSnapshot
                });
                return true;
            }
            endWork(workToken);
            reportNodeError(nodeId, text || 'Use Var failed', signal);
            return false;
        } catch (err) {
            timingEl.textContent = `⏱ ${(performance.now() - t0).toFixed(2)} ms`;
            statusMsgEl.style.color = '#f87171';
            statusMsgEl.textContent = err.message;
            endWork(workToken);
            reportNodeError(nodeId, err.message, signal);
            return false;
        } finally {
            endWork(workToken);
        }
    };

    execBtn.addEventListener('click', () => executeUpdate());

    registerNode(nodeId, nodeEl, {
        getData: () => ({
            nodeType: 'varUse',
            spaceName: lookup.effectiveSpace(),
            varName: nameInput.value.trim(),
            varType: selectedVarType,
            value: valInput.value !== '' ? valInput.value : valueSnapshot,
            address: selectedAddress
        }),
        getPinValue: (pinName) => (pinName === 'var_out' ? valueSnapshot : undefined),
        onSignal: async (_pinName, signal) => {
            await executeUpdate(signal);
        }
    });

    nodeEl.querySelector('.btn-remove').addEventListener('click', () => {
        lookup.unsubscribe();
        unregisterNode(nodeId);
        nodeEl.remove();
    });

    return { element: nodeEl, index: varNodeCounter, id: nodeId };
}

// Signal-driven + manual Delete Var node
export function buildDeleteVarNode({ spaceName = 'Global', varName = '' } = {}) {
    varNodeCounter++;
    let selectedVarName = varName || '';
    let selectedVarType = 'var';

    const nodeEl = document.createElement('div');
    const nodeId = generateNodeId('vard');
    nodeEl.className = 'bp-node var-node var-delete-node';
    nodeEl.dataset.nodeId = nodeId;

    const initialSpace = (spaceName || 'Global').trim() || 'Global';
    nodeEl.innerHTML = `
        <div class="bp-header">
            <div class="bp-title">
                <span class="wire-pin wire-pin--signal wire-in" data-pin="in" data-pin-kind="signal" data-pin-name="exec_in" title="Input Run Signal"></span>
                <span class="wire-pin wire-pin--data wire-in" data-pin="in" data-pin-kind="data" data-pin-name="var_in" title="Optional Space / Var Input"></span>
                <span class="var-node-title">${selectedVarName ? `Delete : ${escapeHtml(selectedVarName)}` : `Delete Var #${varNodeCounter}`}</span>
            </div>
            <div class="lspace-header-actions">
                <div class="bp-socket-stack">
                    <div class="bp-socket-row">
                        <span class="socket-label socket-label--sig">Sig</span>
                        <span class="wire-pin wire-pin--signal wire-pin--out wire-out" data-pin="out" data-pin-kind="signal" data-pin-name="exec_out" title="Output Run Signal"></span>
                    </div>
                </div>
                <button type="button" class="btn-remove" title="Remove Node">×</button>
            </div>
        </div>
        <div class="bp-body var-body-compact">
            <div class="sfunc-picker">
                <input type="text" class="inp-var-space" value="${escapeHtml(initialSpace)}" placeholder="Space (Global)" autocomplete="off">
                <div class="sfunc-dropdown var-space-dropdown hidden"></div>
            </div>
            <div class="var-row-2col">
                <span class="pin-type-badge var-type-badge">${escapeHtml(selectedVarType)}</span>
                <div class="sfunc-picker">
                    <input type="text" class="inp-var-name" value="${escapeHtml(selectedVarName)}" placeholder="Var to delete..." autocomplete="off">
                    <div class="sfunc-dropdown var-name-dropdown hidden"></div>
                </div>
            </div>
            <div class="var-delete-action">
                <button type="button" class="btn-var-exec btn-var-delete">Delete</button>
            </div>
            <div class="var-status-bar">
                <span class="node-timing">⏱ —</span>
                <span class="var-status-msg">Space: ${escapeHtml(initialSpace)}</span>
            </div>
        </div>
    `;

    const titleEl = nodeEl.querySelector('.var-node-title');
    const varInPin = nodeEl.querySelector('.wire-pin[data-pin-name="var_in"]');
    const spaceInput = nodeEl.querySelector('.inp-var-space');
    const spaceDropdown = nodeEl.querySelector('.var-space-dropdown');
    const varTypeBadge = nodeEl.querySelector('.var-type-badge');
    const nameInput = nodeEl.querySelector('.inp-var-name');
    const nameDropdown = nodeEl.querySelector('.var-name-dropdown');
    const execBtn = nodeEl.querySelector('.btn-var-exec');
    const timingEl = nodeEl.querySelector('.node-timing');
    const statusMsgEl = nodeEl.querySelector('.var-status-msg');

    const lookup = attachVarSpaceLookup({
        nodeEl,
        varInPin,
        spaceInput,
        spaceDropdown,
        nameInput,
        nameDropdown,
        statusMsgEl,
        initialSpace,
        initialVarName: selectedVarName,
        onTitleSync: (v) => {
            selectedVarName = v;
            titleEl.textContent = v ? `Delete : ${v}` : `Delete Var #${varNodeCounter}`;
        },
        onVarPicked: ({ name, type }) => {
            selectedVarName = name;
            selectedVarType = type || 'var';
            varTypeBadge.textContent = selectedVarType;
            titleEl.textContent = `Delete : ${name}`;
        },
        onSpaceSynced: ({ matchVar }) => {
            if (matchVar) {
                selectedVarType = matchVar.Type;
                varTypeBadge.textContent = matchVar.Type;
            }
        }
    });

    const executeDelete = async (signal = null) => {
        const sname = lookup.effectiveSpace();
        const vname = nameInput.value.trim();
        const runEpoch = signal?.runEpoch ?? getRunEpoch();
        const cycleId = signal?.cycleId ?? nextCycleId();
        const threadId = signal?.threadId || 'Manual';

        if (signal && isCycleStopped(cycleId, runEpoch)) return false;

        if (!vname) {
            statusMsgEl.style.color = '#f87171';
            statusMsgEl.textContent = 'Select a variable';
            reportNodeError(nodeId, 'Variable name missing', signal);
            return false;
        }

        const workToken = beginWork(nodeId, cycleId);
        const t0 = performance.now();
        try {
            const url = `app://func?Call=lvSpace&SName=${encodeURIComponent(sname)}&VName=${encodeURIComponent(vname)}&CMD=D`;
            const res = await fetch(url);
            const text = (await res.text()).trim();
            const elapsed = (performance.now() - t0).toFixed(2);
            if (signal && isCycleStopped(cycleId, runEpoch)) return false;

            const ok = res.ok && text === 'Successful';
            timingEl.textContent = `⏱ ${elapsed} ms`;
            statusMsgEl.style.color = ok ? '#4ade80' : '#f87171';
            statusMsgEl.textContent = ok ? `Deleted ${sname}.${vname}` : (text || 'Failed');

            if (ok) {
                await fetchVarSpaces();
                await lookup.refreshSpaceVars();
                endWork(workToken);
                await emitSignal(nodeId, 'exec_out', {
                    runEpoch,
                    cycleId,
                    threadId,
                    active: true
                });
                return true;
            }
            endWork(workToken);
            reportNodeError(nodeId, text || 'Delete Var failed', signal);
            return false;
        } catch (err) {
            timingEl.textContent = `⏱ ${(performance.now() - t0).toFixed(2)} ms`;
            statusMsgEl.style.color = '#f87171';
            statusMsgEl.textContent = err.message;
            endWork(workToken);
            reportNodeError(nodeId, err.message, signal);
            return false;
        } finally {
            endWork(workToken);
        }
    };

    execBtn.addEventListener('click', () => executeDelete());

    registerNode(nodeId, nodeEl, {
        getData: () => ({
            nodeType: 'varDelete',
            spaceName: lookup.effectiveSpace(),
            varName: nameInput.value.trim()
        }),
        onSignal: async (_pinName, signal) => {
            await executeDelete(signal);
        }
    });

    nodeEl.querySelector('.btn-remove').addEventListener('click', () => {
        lookup.unsubscribe();
        unregisterNode(nodeId);
        nodeEl.remove();
    });

    return { element: nodeEl, index: varNodeCounter, id: nodeId };
}

export function buildVariableNode({ mode = 'create', ...rest } = {}) {
    if (mode === 'use') return buildUseVarNode(rest);
    if (mode === 'delete') return buildDeleteVarNode(rest);
    return buildCreateVarNode(rest);
}
