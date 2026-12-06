import { generateNodeId, registerNode, unregisterNode, getID } from '../getID.js';
import {
    fetchVarSpaces,
    fetchSpaceVars,
    getCachedVarSpaces,
    subscribeVarSpaces
} from '../varSpaceRegistry.js';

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

export function buildCreateVarNode({ spaceName = 'Global', varName = '', varType = 'int' } = {}) {
    varNodeCounter++;
    const initialSpace = (spaceName || 'Global').trim() || 'Global';
    let selectedType = varType || 'int';
    let selectedAddress = '';

    const nodeEl = document.createElement('div');
    const nodeId = generateNodeId('varc');
    nodeEl.className = 'bp-node var-node';
    nodeEl.dataset.nodeId = nodeId;

    const typeOptions = VAR_TYPES.map(t =>
        `<option value="${t}" ${t === selectedType ? 'selected' : ''}>${t}</option>`
    ).join('');

    nodeEl.innerHTML = `
        <div class="bp-header">
            <div class="bp-title">
                <span class="exec-pin"></span>
                <span class="var-node-title">Create Var #${varNodeCounter}</span>
            </div>
            <div class="lspace-header-actions">
                <button type="button" class="btn-remove" title="Remove Node">×</button>
                <span class="wire-pin wire-pin--out wire-out" data-pin="out" data-pin-name="var_out" title="Share Variable Reference"></span>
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
                <input type="text" class="inp-var-val" value="${escapeHtml(DEFAULT_VALUES[selectedType] ?? '0')}" placeholder="Value...">
                <button type="button" class="btn-var-exec">Create</button>
            </div>
            <div class="var-status-bar">
                <span class="node-timing">⏱ —</span>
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

    const effectiveSpace = () => spaceInput.value.trim() || 'Global';

    attachSpacePicker(spaceInput, spaceDropdown, () => false, (chosen) => {
        const match = getCachedVarSpaces().find(s => s.Name === chosen);
        selectedAddress = match?.Address || '';
        statusMsgEl.textContent = `Space: ${chosen}`;
    });

    typeSelect.addEventListener('change', () => {
        selectedType = typeSelect.value;
        valInput.value = DEFAULT_VALUES[selectedType] ?? '';
    });

    nameInput.addEventListener('input', () => {
        const v = nameInput.value.trim();
        titleEl.textContent = v ? `Create : ${v}` : `Create Var #${varNodeCounter}`;
    });

    execBtn.addEventListener('click', async () => {
        const sname = effectiveSpace();
        const vname = nameInput.value.trim();
        const vtype = typeSelect.value;
        const val = valInput.value;

        if (!vname) {
            statusMsgEl.style.color = '#f87171';
            statusMsgEl.textContent = 'Name required';
            return;
        }

        execBtn.disabled = true;
        const t0 = performance.now();
        try {
            const url = `app://func?Call=lvSpace&SName=${encodeURIComponent(sname)}&VName=${encodeURIComponent(vname)}&CMD=C&Type=${encodeURIComponent(vtype)}&Val=${encodeURIComponent(val)}`;
            const res = await fetch(url);
            const text = (await res.text()).trim();
            const elapsed = (performance.now() - t0).toFixed(2);
            const ok = res.ok && text === 'Successful';

            timingEl.textContent = `⏱ ${elapsed} ms`;
            statusMsgEl.style.color = ok ? '#4ade80' : '#f87171';
            statusMsgEl.textContent = ok ? `${sname}.${vname} = ${val}` : (text || 'Failed');

            if (ok) {
                titleEl.textContent = `Create : ${vname}`;
                await fetchVarSpaces();
            }
        } catch (err) {
            timingEl.textContent = `⏱ ${(performance.now() - t0).toFixed(2)} ms`;
            statusMsgEl.style.color = '#f87171';
            statusMsgEl.textContent = err.message;
        } finally {
            execBtn.disabled = false;
        }
    });

    registerNode(nodeId, nodeEl, () => ({
        nodeType: 'varCreate',
        spaceName: effectiveSpace(),
        varName: nameInput.value.trim(),
        varType: typeSelect.value,
        value: valInput.value,
        address: selectedAddress
    }));

    nodeEl.querySelector('.btn-remove').addEventListener('click', () => {
        unregisterNode(nodeId);
        nodeEl.remove();
    });

    return { element: nodeEl, index: varNodeCounter, id: nodeId };
}

export function buildUseVarNode({ spaceName = 'Global', varName = '', varType = 'int' } = {}) {
    varNodeCounter++;
    let manualSpace = (spaceName || 'Global').trim() || 'Global';
    let wiredSpace = '';
    let selectedVarName = varName || '';
    let selectedVarType = varType || 'int';
    let selectedAddress = '';
    let spaceVars = [];

    const nodeEl = document.createElement('div');
    const nodeId = generateNodeId('varu');
    nodeEl.className = 'bp-node var-node';
    nodeEl.dataset.nodeId = nodeId;

    nodeEl.innerHTML = `
        <div class="bp-header">
            <div class="bp-title">
                <span class="wire-pin wire-in" data-pin="in" data-pin-name="var_in" title="Space / Var Reference"></span>
                <span class="exec-pin"></span>
                <span class="var-node-title">${selectedVarName ? `Use : ${escapeHtml(selectedVarName)}` : `Use Var #${varNodeCounter}`}</span>
            </div>
            <div class="lspace-header-actions">
                <button type="button" class="btn-remove" title="Remove Node">×</button>
                <span class="wire-pin wire-pin--out wire-out" data-pin="out" data-pin-name="var_out" title="Share Variable Reference"></span>
            </div>
        </div>
        <div class="bp-body var-body-compact">
            <div class="sfunc-picker">
                <input type="text" class="inp-var-space" value="${escapeHtml(manualSpace)}" placeholder="Space (Global)" autocomplete="off">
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
                <span class="var-status-msg">Space: ${escapeHtml(manualSpace)}</span>
            </div>
        </div>
    `;

    const titleEl = nodeEl.querySelector('.var-node-title');
    const spaceInput = nodeEl.querySelector('.inp-var-space');
    const spaceDropdown = nodeEl.querySelector('.var-space-dropdown');
    const varTypeBadge = nodeEl.querySelector('.var-type-badge');
    const nameInput = nodeEl.querySelector('.inp-var-name');
    const nameDropdown = nodeEl.querySelector('.var-name-dropdown');
    const valInput = nodeEl.querySelector('.inp-var-val');
    const execBtn = nodeEl.querySelector('.btn-var-exec');
    const timingEl = nodeEl.querySelector('.node-timing');
    const statusMsgEl = nodeEl.querySelector('.var-status-msg');

    const effectiveSpace = () => wiredSpace || spaceInput.value.trim() || 'Global';

    const refreshSpaceVars = async () => {
        const sname = effectiveSpace();
        spaceVars = await fetchSpaceVars(sname);
        const matchSpace = getCachedVarSpaces().find(s => s.Name === sname);
        selectedAddress = matchSpace?.Address || '';
        if (selectedVarName) {
            const matchVar = spaceVars.find(v => v.Name === selectedVarName);
            if (matchVar) {
                selectedVarType = matchVar.Type;
                varTypeBadge.textContent = matchVar.Type;
                if (!valInput.value) valInput.value = matchVar.Value ?? '';
            }
        }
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
                selectedVarType = opt.dataset.type;
                nameInput.value = selectedVarName;
                varTypeBadge.textContent = selectedVarType;
                valInput.value = opt.dataset.val ?? '';
                titleEl.textContent = `Use : ${selectedVarName}`;
                nameDropdown.classList.add('hidden');
            });
        });
    };

    attachSpacePicker(spaceInput, spaceDropdown, () => !!wiredSpace, async (chosen) => {
        manualSpace = chosen;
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
        titleEl.textContent = selectedVarName ? `Use : ${selectedVarName}` : `Use Var #${varNodeCounter}`;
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
        const connectedId = e.detail.sourceNodeId;
        if (connectedId) {
            const src = getID(connectedId);
            if (src?.spaceName) {
                wiredSpace = src.spaceName;
                spaceInput.value = wiredSpace;
                spaceInput.readOnly = true;
            }
            if (src?.varName) {
                selectedVarName = src.varName;
                nameInput.value = src.varName;
                if (src.varType) {
                    selectedVarType = src.varType;
                    varTypeBadge.textContent = src.varType;
                }
                titleEl.textContent = `Use : ${selectedVarName}`;
            }
            await refreshSpaceVars();
            statusMsgEl.style.color = '#38bdf8';
            statusMsgEl.textContent = `Linked: ${effectiveSpace()}`;
        } else {
            wiredSpace = '';
            spaceInput.readOnly = false;
            spaceInput.value = manualSpace || 'Global';
            await refreshSpaceVars();
            statusMsgEl.style.color = '#94a3b8';
            statusMsgEl.textContent = `Space: ${effectiveSpace()}`;
        }
    });

    execBtn.addEventListener('click', async () => {
        const sname = effectiveSpace();
        const vname = nameInput.value.trim();
        const val = valInput.value;

        if (!vname) {
            statusMsgEl.style.color = '#f87171';
            statusMsgEl.textContent = 'Select a variable';
            return;
        }

        execBtn.disabled = true;
        const t0 = performance.now();
        try {
            const url = `app://func?Call=lvSpace&SName=${encodeURIComponent(sname)}&VName=${encodeURIComponent(vname)}&CMD=S&Val=${encodeURIComponent(val)}`;
            const res = await fetch(url);
            const text = (await res.text()).trim();
            const elapsed = (performance.now() - t0).toFixed(2);
            const ok = res.ok && text === 'Successful';

            timingEl.textContent = `⏱ ${elapsed} ms`;
            statusMsgEl.style.color = ok ? '#4ade80' : '#f87171';
            statusMsgEl.textContent = ok ? `${sname}.${vname} = ${val}` : (text || 'Failed');

            if (ok) {
                selectedVarName = vname;
                titleEl.textContent = `Use : ${vname}`;
                await fetchVarSpaces();
                await refreshSpaceVars();
            }
        } catch (err) {
            timingEl.textContent = `⏱ ${(performance.now() - t0).toFixed(2)} ms`;
            statusMsgEl.style.color = '#f87171';
            statusMsgEl.textContent = err.message;
        } finally {
            execBtn.disabled = false;
        }
    });

    registerNode(nodeId, nodeEl, () => ({
        nodeType: 'varUse',
        spaceName: effectiveSpace(),
        varName: nameInput.value.trim(),
        varType: selectedVarType,
        value: valInput.value,
        address: selectedAddress
    }));

    nodeEl.querySelector('.btn-remove').addEventListener('click', () => {
        unsubscribe();
        unregisterNode(nodeId);
        nodeEl.remove();
    });

    fetchVarSpaces().then(() => refreshSpaceVars());

    return { element: nodeEl, index: varNodeCounter, id: nodeId };
}

export function buildVariableNode({ mode = 'create', ...rest } = {}) {
    return mode === 'use' ? buildUseVarNode(rest) : buildCreateVarNode(rest);
}
