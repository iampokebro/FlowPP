import { generateNodeId, registerNode, unregisterNode, getID } from '../getID.js';
import { getRegisteredSFuncs, subscribeSFuncs } from '../sFuncRegistry.js';
import { fetchVarSpaces } from '../varSpaceRegistry.js';

let callNodeCounter = 0;

function escapeHtml(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

export function buildSFuncNode({ fName = '' } = {}) {
    callNodeCounter++;
    const nodeEl = document.createElement('div');
    const nodeId = generateNodeId('sfunc');
    nodeEl.className = 'bp-node call-node';
    nodeEl.dataset.nodeId = nodeId;

    nodeEl.innerHTML = `
        <div class="bp-header">
            <div class="bp-title">
                <span class="wire-pin wire-in" data-pin="in" data-pin-name="exec_in" title="Input Pointer (Connect Wire)"></span>
                <span class="exec-pin"></span>
                <span class="sfunc-node-title">Call Function #${callNodeCounter}</span>
            </div>
            <div class="lspace-header-actions">
                <button type="button" class="btn-remove" title="Remove Node">×</button>
                <span class="wire-pin wire-pin--out wire-out" data-pin="out" data-pin-name="exec_out" title="Output Signal & Local Reference"></span>
            </div>
        </div>
        <div class="bp-body">
            <div class="pin-row">
                <label class="pin-label">
                    <span class="pin-label-left"><span class="pin-dot"></span>FName</span>
                    <span class="pin-type-badge sfunc-sig-badge">search sFunc</span>
                </label>
                <div class="sfunc-picker">
                    <input type="text" class="inp-fname" placeholder="Search registered sFunc..." value="${escapeHtml(fName)}" autocomplete="off">
                    <div class="sfunc-dropdown hidden"></div>
                </div>
            </div>
        </div>
        <div class="bp-footer">
            <button type="button" class="btn-call">Call</button>
            <div class="node-timing">⏱ Ready</div>
            <div class="response-box">Ready.</div>
        </div>
    `;

    let storedLAdress = '';
    let lastReturnValue = '';
    let activeIdx = 0;
    let currentMatches = [];

    const titleEl = nodeEl.querySelector('.sfunc-node-title');
    const fnameInput = nodeEl.querySelector('.inp-fname');
    const dropdownEl = nodeEl.querySelector('.sfunc-dropdown');
    const sigBadge = nodeEl.querySelector('.sfunc-sig-badge');
    const callBtn = nodeEl.querySelector('.btn-call');
    const timingEl = nodeEl.querySelector('.node-timing');
    const responseBox = nodeEl.querySelector('.response-box');

    const updateHeaderAndBadge = (name) => {
        const clean = (name || '').trim();
        const match = getRegisteredSFuncs().find(fn => fn.Name === clean);
        sigBadge.textContent = match ? `${match.Type}${match.Import ? ` (${match.Import})` : ''}` : 'search sFunc';

        if (!clean) {
            titleEl.textContent = `Call Function #${callNodeCounter}`;
        } else if (match) {
            titleEl.innerHTML = `<span class="node-type-tag">${escapeHtml(match.Type)}</span> : ${escapeHtml(clean)}`;
        } else {
            titleEl.textContent = clean;
        }
    };

    const closeDropdown = () => {
        dropdownEl.classList.add('hidden');
    };

    const selectFunction = (name) => {
        fnameInput.value = name;
        updateHeaderAndBadge(name);
        closeDropdown();
    };

    const renderDropdown = (query = fnameInput.value) => {
        const q = query.trim().toLowerCase();
        const all = getRegisteredSFuncs();
        currentMatches = all.filter(fn =>
            fn.Name.toLowerCase().includes(q) ||
            (fn.Group || '').toLowerCase().includes(q) ||
            (fn.Type || '').toLowerCase().includes(q) ||
            (fn.Import || '').toLowerCase().includes(q)
        );

        if (activeIdx >= currentMatches.length) activeIdx = 0;

        if (currentMatches.length === 0) {
            dropdownEl.innerHTML = `<div class="sfunc-option-empty">${all.length === 0 ? 'No compiled sFunc registered yet' : 'No matching sFunc'}</div>`;
            return;
        }

        dropdownEl.innerHTML = currentMatches.map((fn, idx) => `
            <div class="sfunc-option ${idx === activeIdx ? 'active' : ''}" data-index="${idx}">
                <span class="sfunc-option-name">${escapeHtml(fn.Name)}</span>
                <span class="sfunc-option-meta">${escapeHtml(fn.Type)}${fn.Import ? `(${escapeHtml(fn.Import)})` : ''}</span>
            </div>
        `).join('');

        dropdownEl.querySelectorAll('.sfunc-option').forEach((optEl) => {
            optEl.addEventListener('mousedown', (e) => {
                e.preventDefault();
                const idx = parseInt(optEl.dataset.index, 10);
                const chosen = currentMatches[idx];
                if (chosen) selectFunction(chosen.Name);
            });
        });
    };

    const openDropdown = () => {
        activeIdx = 0;
        renderDropdown(fnameInput.value);
        dropdownEl.classList.remove('hidden');
    };

    const unsubscribe = subscribeSFuncs(() => {
        updateHeaderAndBadge(fnameInput.value);
        if (!dropdownEl.classList.contains('hidden')) {
            renderDropdown(fnameInput.value);
        }
    });

    updateHeaderAndBadge(fName);

    fnameInput.addEventListener('focus', openDropdown);
    fnameInput.addEventListener('click', openDropdown);
    fnameInput.addEventListener('input', () => {
        updateHeaderAndBadge(fnameInput.value);
        activeIdx = 0;
        renderDropdown(fnameInput.value);
        dropdownEl.classList.remove('hidden');
    });
    fnameInput.addEventListener('blur', () => {
        setTimeout(closeDropdown, 120);
    });
    fnameInput.addEventListener('keydown', (e) => {
        if (dropdownEl.classList.contains('hidden')) {
            if (e.key === 'ArrowDown') openDropdown();
            return;
        }
        if (e.key === 'Escape') {
            closeDropdown();
        } else if (e.key === 'ArrowDown' && currentMatches.length > 0) {
            e.preventDefault();
            activeIdx = (activeIdx + 1) % currentMatches.length;
            renderDropdown(fnameInput.value);
        } else if (e.key === 'ArrowUp' && currentMatches.length > 0) {
            e.preventDefault();
            activeIdx = (activeIdx - 1 + currentMatches.length) % currentMatches.length;
            renderDropdown(fnameInput.value);
        } else if (e.key === 'Enter' && currentMatches.length > 0) {
            e.preventDefault();
            const chosen = currentMatches[activeIdx];
            if (chosen) selectFunction(chosen.Name);
        }
    });

    registerNode(nodeId, nodeEl, () => {
        const connectedId = nodeEl.dataset.sourceNodeId || null;
        const src = connectedId ? getID(connectedId) : null;
        return {
            nodeType: 'sFuncCall',
            index: callNodeCounter,
            fName: fnameInput.value.trim(),
            lAdress: storedLAdress,
            sourceNodeId: connectedId,
            spaceName: src?.spaceName || '',
            returnValue: lastReturnValue,
            varName: 'Return'
        };
    });

    nodeEl.querySelector('.btn-remove').addEventListener('click', () => {
        unsubscribe();
        unregisterNode(nodeId);
        nodeEl.remove();
    });

    nodeEl.addEventListener('wire-connection-change', (e) => {
        const connectedId = e.detail.sourceNodeId;
        if (connectedId) {
            const sourceData = getID(connectedId);
            responseBox.style.color = '#38bdf8';
            responseBox.textContent = `Linked: ${sourceData?.spaceName || connectedId}`;
        } else {
            storedLAdress = '';
            responseBox.style.color = '';
            responseBox.textContent = 'Ready.';
        }
    });

    callBtn.addEventListener('click', async () => {
        const fNameRaw = fnameInput.value.trim();
        const connectedId = nodeEl.dataset.sourceNodeId;
        const sourceData = connectedId ? getID(connectedId) : null;
        const spaceName = sourceData?.spaceName || '';

        if (!spaceName) {
            responseBox.style.color = '#f87171';
            responseBox.textContent = 'No connected LocalSpace node.';
            return;
        }

        if (!fNameRaw) {
            responseBox.style.color = '#f87171';
            responseBox.textContent = 'Select or enter a function name.';
            return;
        }

        callBtn.disabled = true;
        responseBox.style.color = '#fbbf24';
        responseBox.textContent = 'Fetching pointer...';
        const t0 = performance.now();

        try {
            const pUrl = `app://func?Call=lSpace&SName=${encodeURIComponent(spaceName)}&CMD=P`;
            const pRes = await fetch(pUrl);
            const pText = (await pRes.text()).trim();

            if (!pRes.ok || !pText || pText.toLowerCase() === 'fail') {
                storedLAdress = '';
                timingEl.textContent = `⏱ Failed in ${(performance.now() - t0).toFixed(2)} ms`;
                responseBox.style.color = '#f87171';
                responseBox.textContent = pText || 'fail';
                return;
            }

            storedLAdress = pText;

            responseBox.textContent = 'Calling function...';
            const sUrl = `app://func?Call=sFunc&FName=${encodeURIComponent(fNameRaw)}&LAdress=${encodeURIComponent(storedLAdress)}`;
            const sRes = await fetch(sUrl);
            const sText = (await sRes.text()).trim();
            const elapsed = (performance.now() - t0).toFixed(2);

            timingEl.textContent = `⏱ Ran in ${elapsed} ms`;
            if (sRes.ok) {
                lastReturnValue = sText;
                responseBox.style.color = '#4ade80';
                responseBox.textContent = sText !== '' ? sText : '(void)';
                fetchVarSpaces();
            } else {
                responseBox.style.color = '#f87171';
                responseBox.textContent = sText || 'Request failed.';
            }
        } catch (err) {
            timingEl.textContent = `⏱ Failed in ${(performance.now() - t0).toFixed(2)} ms`;
            responseBox.style.color = '#f87171';
            responseBox.textContent = `Error: ${err.message}`;
        } finally {
            callBtn.disabled = false;
        }
    });

    return { element: nodeEl, index: callNodeCounter, id: nodeId, setFunctionName: selectFunction };
}
