import { generateNodeId, registerNode, unregisterNode } from '../getID.js';
import { getRegisteredSFuncs, subscribeSFuncs } from '../sFuncRegistry.js';
import { fetchVarSpaces, getCachedVarSpaces } from '../varSpaceRegistry.js';
import {
    beginWork,
    emitSignal,
    endWork,
    getRunEpoch,
    isCycleStopped,
    nextCycleId
} from '../flowEngine.js';

let callNodeCounter = 0;

function escapeHtml(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

export function buildSFuncNode({ fName = '', scopeName = 'Global' } = {}) {
    callNodeCounter++;
    const initialScope = (scopeName || 'Global').trim() || 'Global';
    const nodeEl = document.createElement('div');
    const nodeId = generateNodeId('sfunc');
    nodeEl.className = 'bp-node call-node';
    nodeEl.dataset.nodeId = nodeId;

    nodeEl.innerHTML = `
        <div class="bp-header">
            <div class="bp-title">
                <span class="wire-pin wire-pin--signal wire-in"
                      data-pin="in"
                      data-pin-kind="signal"
                      data-pin-name="exec_in"
                      title="Input Run Signal"></span>
                <span class="exec-pin"></span>
                <span class="sfunc-node-title">Call Function #${callNodeCounter}</span>
            </div>
            <div class="lspace-header-actions">
                <div class="bp-socket-stack">
                    <div class="bp-socket-row">
                        <span class="socket-label socket-label--sig">Signal</span>
                        <span class="wire-pin wire-pin--signal wire-pin--out wire-out"
                              data-pin="out"
                              data-pin-kind="signal"
                              data-pin-name="exec_out"
                              title="Output Run Signal (fires after completion)"></span>
                    </div>
                    <div class="bp-socket-row">
                        <span class="socket-label socket-label--data sfunc-return-badge">Return</span>
                        <span class="wire-pin wire-pin--data wire-pin--out wire-out"
                              data-pin="out"
                              data-pin-kind="data"
                              data-pin-name="return_out"
                              title="Return Value Snapshot Output"></span>
                    </div>
                </div>
                <button type="button" class="btn-remove" title="Remove Node">×</button>
            </div>
        </div>
        <div class="bp-body">
            <div class="pin-row">
                <label class="pin-label">
                    <span class="pin-label-left"><span class="pin-dot"></span>Scope</span>
                    <span class="pin-type-badge sfunc-scope-badge">global / local</span>
                </label>
                <div class="sfunc-picker">
                    <input type="text" class="inp-sfunc-scope" placeholder="Search scope (Global / Local)..." value="${escapeHtml(initialScope)}" autocomplete="off">
                    <div class="sfunc-dropdown sfunc-scope-dropdown hidden"></div>
                </div>
            </div>
            <div class="pin-row">
                <label class="pin-label">
                    <span class="pin-label-left"><span class="pin-dot"></span>FName</span>
                    <span class="pin-type-badge sfunc-sig-badge">search sFunc</span>
                </label>
                <div class="sfunc-picker">
                    <input type="text" class="inp-fname" placeholder="Search registered sFunc..." value="${escapeHtml(fName)}" autocomplete="off">
                    <div class="sfunc-dropdown sfunc-fn-dropdown hidden"></div>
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
    let returnSnapshot = '';
    let activeFnIdx = 0;
    let currentFnMatches = [];

    const titleEl = nodeEl.querySelector('.sfunc-node-title');
    const scopeInput = nodeEl.querySelector('.inp-sfunc-scope');
    const scopeDropdown = nodeEl.querySelector('.sfunc-scope-dropdown');
    const scopeBadge = nodeEl.querySelector('.sfunc-scope-badge');
    const fnameInput = nodeEl.querySelector('.inp-fname');
    const fnDropdown = nodeEl.querySelector('.sfunc-fn-dropdown');
    const sigBadge = nodeEl.querySelector('.sfunc-sig-badge');
    const returnBadge = nodeEl.querySelector('.sfunc-return-badge');
    const returnOutPin = nodeEl.querySelector('.wire-pin[data-pin-name="return_out"]');
    const callBtn = nodeEl.querySelector('.btn-call');
    const timingEl = nodeEl.querySelector('.node-timing');
    const responseBox = nodeEl.querySelector('.response-box');

    const effectiveScope = () => scopeInput.value.trim() || 'Global';

    const updateScopeBadge = (name) => {
        const clean = (name || '').trim() || 'Global';
        const match = getCachedVarSpaces().find(s => s.Name === clean);
        scopeBadge.textContent = match ? (match.Global ? 'global' : 'local') : (clean === 'Global' ? 'global' : 'local');
    };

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

    const renderScopeDropdown = (query = scopeInput.value) => {
        const q = query.trim().toLowerCase();
        const spaces = getCachedVarSpaces().filter(s =>
            s.Name.toLowerCase().includes(q) || (s.Address || '').toLowerCase().includes(q)
        );
        if (spaces.length === 0) {
            scopeDropdown.innerHTML = `<div class="sfunc-option-empty">No matching scope</div>`;
            return;
        }
        scopeDropdown.innerHTML = spaces.map(s => `
            <div class="sfunc-option" data-space="${escapeHtml(s.Name)}">
                <span class="sfunc-option-name">${escapeHtml(s.Name)}</span>
                <span class="sfunc-option-meta">${s.Global ? 'global' : 'local'}</span>
            </div>
        `).join('');
        scopeDropdown.querySelectorAll('.sfunc-option').forEach(opt => {
            opt.addEventListener('mousedown', (e) => {
                e.preventDefault();
                scopeInput.value = opt.dataset.space;
                updateScopeBadge(opt.dataset.space);
                scopeDropdown.classList.add('hidden');
            });
        });
    };

    scopeInput.addEventListener('focus', async () => {
        await fetchVarSpaces();
        renderScopeDropdown(scopeInput.value);
        scopeDropdown.classList.remove('hidden');
    });
    scopeInput.addEventListener('click', async () => {
        await fetchVarSpaces();
        renderScopeDropdown(scopeInput.value);
        scopeDropdown.classList.remove('hidden');
    });
    scopeInput.addEventListener('input', () => {
        updateScopeBadge(scopeInput.value);
        renderScopeDropdown(scopeInput.value);
        scopeDropdown.classList.remove('hidden');
    });
    scopeInput.addEventListener('blur', () => {
        setTimeout(() => scopeDropdown.classList.add('hidden'), 120);
        if (!scopeInput.value.trim()) scopeInput.value = 'Global';
        updateScopeBadge(scopeInput.value);
    });

    const closeFnDropdown = () => fnDropdown.classList.add('hidden');

    const selectFunction = (name) => {
        fnameInput.value = name;
        updateHeaderAndBadge(name);
        closeFnDropdown();
    };

    const renderFnDropdown = (query = fnameInput.value) => {
        const q = query.trim().toLowerCase();
        const all = getRegisteredSFuncs();
        currentFnMatches = all.filter(fn =>
            fn.Name.toLowerCase().includes(q) ||
            (fn.Group || '').toLowerCase().includes(q) ||
            (fn.Type || '').toLowerCase().includes(q) ||
            (fn.Import || '').toLowerCase().includes(q)
        );

        if (activeFnIdx >= currentFnMatches.length) activeFnIdx = 0;

        if (currentFnMatches.length === 0) {
            fnDropdown.innerHTML = `<div class="sfunc-option-empty">${all.length === 0 ? 'No compiled sFunc registered yet' : 'No matching sFunc'}</div>`;
            return;
        }

        fnDropdown.innerHTML = currentFnMatches.map((fn, idx) => `
            <div class="sfunc-option ${idx === activeFnIdx ? 'active' : ''}" data-index="${idx}">
                <span class="sfunc-option-name">${escapeHtml(fn.Name)}</span>
                <span class="sfunc-option-meta">${escapeHtml(fn.Type)}${fn.Import ? `(${escapeHtml(fn.Import)})` : ''}</span>
            </div>
        `).join('');

        fnDropdown.querySelectorAll('.sfunc-option').forEach((optEl) => {
            optEl.addEventListener('mousedown', (e) => {
                e.preventDefault();
                const idx = parseInt(optEl.dataset.index, 10);
                const chosen = currentFnMatches[idx];
                if (chosen) selectFunction(chosen.Name);
            });
        });
    };

    const openFnDropdown = () => {
        activeFnIdx = 0;
        renderFnDropdown(fnameInput.value);
        fnDropdown.classList.remove('hidden');
    };

    const unsubscribe = subscribeSFuncs(() => {
        updateHeaderAndBadge(fnameInput.value);
        if (!fnDropdown.classList.contains('hidden')) {
            renderFnDropdown(fnameInput.value);
        }
    });

    updateScopeBadge(initialScope);
    updateHeaderAndBadge(fName);

    fnameInput.addEventListener('focus', openFnDropdown);
    fnameInput.addEventListener('click', openFnDropdown);
    fnameInput.addEventListener('input', () => {
        updateHeaderAndBadge(fnameInput.value);
        activeFnIdx = 0;
        renderFnDropdown(fnameInput.value);
        fnDropdown.classList.remove('hidden');
    });
    fnameInput.addEventListener('blur', () => {
        setTimeout(closeFnDropdown, 120);
    });
    fnameInput.addEventListener('keydown', (e) => {
        if (fnDropdown.classList.contains('hidden')) {
            if (e.key === 'ArrowDown') openFnDropdown();
            return;
        }
        if (e.key === 'Escape') {
            closeFnDropdown();
        } else if (e.key === 'ArrowDown' && currentFnMatches.length > 0) {
            e.preventDefault();
            activeFnIdx = (activeFnIdx + 1) % currentFnMatches.length;
            renderFnDropdown(fnameInput.value);
        } else if (e.key === 'ArrowUp' && currentFnMatches.length > 0) {
            e.preventDefault();
            activeFnIdx = (activeFnIdx - 1 + currentFnMatches.length) % currentFnMatches.length;
            renderFnDropdown(fnameInput.value);
        } else if (e.key === 'Enter' && currentFnMatches.length > 0) {
            e.preventDefault();
            const chosen = currentFnMatches[activeFnIdx];
            if (chosen) selectFunction(chosen.Name);
        }
    });

    const executeCall = async (signal = null) => {
        const fNameRaw = fnameInput.value.trim();
        const spaceName = effectiveScope();
        const runEpoch = signal?.runEpoch ?? getRunEpoch();
        const cycleId = signal?.cycleId ?? nextCycleId();
        const threadId = signal?.threadId || 'Manual';

        if (signal && isCycleStopped(cycleId, runEpoch)) return false;

        if (!fNameRaw) {
            responseBox.style.color = '#f87171';
            responseBox.textContent = 'Select or enter a function name.';
            return false;
        }

        const workToken = beginWork(nodeId, cycleId);
        const t0 = performance.now();

        try {
            responseBox.style.color = '#fbbf24';
            responseBox.textContent = `Resolving ${spaceName} (${threadId})...`;

            const pUrl = `app://func?Call=lSpace&SName=${encodeURIComponent(spaceName)}&CMD=P`;
            const pRes = await fetch(pUrl);
            const pText = (await pRes.text()).trim();
            if (signal && isCycleStopped(cycleId, runEpoch)) return false;

            if (!pRes.ok || !pText || pText.toLowerCase() === 'fail') {
                timingEl.textContent = `⏱ Failed in ${(performance.now() - t0).toFixed(2)} ms`;
                responseBox.style.color = '#f87171';
                responseBox.textContent = pText || `Scope "${spaceName}" not found`;
                return false;
            }

            storedLAdress = pText;
            const localPtr = pText;
            const sUrl = `app://func?Call=sFunc&FName=${encodeURIComponent(fNameRaw)}&LAdress=${encodeURIComponent(localPtr)}`;
            const sRes = await fetch(sUrl);
            const sText = (await sRes.text()).trim();
            const elapsed = (performance.now() - t0).toFixed(2);
            if (signal && isCycleStopped(cycleId, runEpoch)) return false;

            timingEl.textContent = `⏱ C#${cycleId} • ${elapsed} ms`;

            if (sRes.ok) {
                returnSnapshot = sText;
                if (returnOutPin) returnOutPin.dataset.storedValue = returnSnapshot;
                returnBadge.textContent = returnSnapshot !== '' ? `Ret: ${returnSnapshot}` : 'Ret: void';

                responseBox.style.color = '#4ade80';
                responseBox.textContent = returnSnapshot !== '' ? returnSnapshot : '(void)';
                fetchVarSpaces();

                endWork(workToken);
                await emitSignal(nodeId, 'exec_out', {
                    runEpoch,
                    cycleId,
                    threadId,
                    active: true,
                    value: returnSnapshot
                });
                return true;
            }

            responseBox.style.color = '#f87171';
            responseBox.textContent = sText || 'Request failed.';
            return false;
        } catch (err) {
            timingEl.textContent = `⏱ Failed in ${(performance.now() - t0).toFixed(2)} ms`;
            responseBox.style.color = '#f87171';
            responseBox.textContent = `Error: ${err.message}`;
            return false;
        } finally {
            endWork(workToken);
        }
    };

    callBtn.addEventListener('click', () => executeCall());

    registerNode(nodeId, nodeEl, {
        getData: () => ({
            nodeType: 'sFuncCall',
            index: callNodeCounter,
            fName: fnameInput.value.trim(),
            lAdress: storedLAdress,
            spaceName: effectiveScope(),
            returnValue: returnSnapshot,
            varName: 'Return'
        }),
        getPinValue: (pinName) => {
            if (pinName === 'return_out') return returnSnapshot;
            return undefined;
        },
        onSignal: async (_pinName, signal) => {
            await executeCall(signal);
        }
    });

    nodeEl.querySelector('.btn-remove').addEventListener('click', () => {
        unsubscribe();
        unregisterNode(nodeId);
        nodeEl.remove();
    });

    return { element: nodeEl, index: callNodeCounter, id: nodeId, setFunctionName: selectFunction };
}
