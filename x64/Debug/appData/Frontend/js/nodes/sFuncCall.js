import { generateNodeId, registerNode, unregisterNode } from '../getID.js';
import { getRegisteredSFuncs, subscribeSFuncs } from '../sFuncRegistry.js';
import { getRegisteredCustomFuncs, subscribeCustomFuncs } from '../customFuncRegistry.js';
import { fetchVarSpaces, getCachedVarSpaces } from '../varSpaceRegistry.js';
import { rankFuzzyItems } from '../fuzzySearch.js';
import { bindHeaderScopeInput, getGlobalScope, attachSpacePriorityPicker, parseSpacePriorityList, resolvePrimarySpaceAddress } from '../scopeRegistry.js';
import { ensureNodesCompiledForCall } from '../compileGuard.js';
import {
    beginWork,
    emitSignal,
    endWork,
    getRunEpoch,
    isBackendErrorText,
    isCycleStopped,
    nextCycleId,
    readInputPinValue,
    reportNodeError
} from '../flowEngine.js';

let callNodeCounter = 0;

function escapeHtml(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

export function buildSFuncNode({ fName = '', scopeName = '', dimension = 'coding' } = {}) {
    callNodeCounter++;
    const dim = String(dimension || '').trim().toLowerCase() === 'gpu' ? 'gpu' : 'coding';
    const isGpu = dim === 'gpu';
    const defaultScope = isGpu ? 'GPU' : 'Global';
    const initialScope = (scopeName || defaultScope).trim() || defaultScope;
    const nodeEl = document.createElement('div');
    const nodeId = generateNodeId('sfunc');
    nodeEl.className = `bp-node call-node${isGpu ? ' gpu-dim-node' : ''}`;
    nodeEl.dataset.nodeId = nodeId;
    nodeEl.dataset.dimension = dim;

    nodeEl.innerHTML = `
        <div class="bp-header">
            <div class="bp-title">
                <span class="wire-pin wire-pin--signal wire-in"
                      data-pin="in"
                      data-pin-kind="signal"
                      data-pin-name="exec_in"
                      title="Input Run Signal"></span>
                <span class="exec-pin"></span>
                <span class="sfunc-node-title">${isGpu ? `GPU Function Call #${callNodeCounter}` : `Function Call #${callNodeCounter}`}</span>
                ${isGpu ? '<span class="ws-dim-badge is-gpu">GPU</span>' : ''}
                <span class="node-scope-wrap" title="Caller Scope ID">S:<input type="number" class="node-scope-inp" min="0" value="${getGlobalScope()}"></span>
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
                    <span class="pin-label-left"><span class="pin-dot"></span>Space</span>
                    <span class="pin-type-badge sfunc-scope-badge">global / struct</span>
                </label>
                <div class="param-wire-row sfunc-search-wrap">
                    <span class="wire-pin wire-pin--data wire-in"
                          data-pin="in"
                          data-pin-kind="data"
                          data-pin-name="space_in"
                          title="Space / Struct"></span>
                    <input type="text" class="inp-sfunc-scope" placeholder="Space or Struct" value="${escapeHtml(initialScope)}" autocomplete="off">
                    <div class="sfunc-dropdown sfunc-scope-dropdown hidden"></div>
                </div>
            </div>
            <div class="pin-row">
                <label class="pin-label">
                    <span class="pin-label-left"><span class="pin-dot"></span>FName</span>
                    <span class="pin-type-badge sfunc-sig-badge">function</span>
                </label>
                <div class="sfunc-picker">
                    <input type="text" class="inp-fname" placeholder="Function name" value="${escapeHtml(fName)}" autocomplete="off">
                    <div class="sfunc-dropdown sfunc-fn-dropdown hidden"></div>
                </div>
            </div>
            <div class="sfunc-custom-params hidden"></div>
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
    let selectedCodeNode = '';

    const titleEl = nodeEl.querySelector('.sfunc-node-title');
    const spaceInPin = nodeEl.querySelector('.wire-pin[data-pin-name="space_in"]');
    const scopeInput = nodeEl.querySelector('.inp-sfunc-scope');
    const callerScopeInp = nodeEl.querySelector('.node-scope-inp');
    const unsubScope = bindHeaderScopeInput(callerScopeInp);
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
    const customParamsBox = nodeEl.querySelector('.sfunc-custom-params');

    const matchesNodeDim = (fn) => ((fn?.Dimension || 'coding').toLowerCase() === dim);

    const findMatchingFunc = (cleanName) => {
        const sf = getRegisteredSFuncs().find(fn => fn.Name === cleanName && matchesNodeDim(fn));
        if (sf) return { kind: 'sfunc', meta: sf };
        const allCustom = getRegisteredCustomFuncs().filter(fn => fn.Name === cleanName && matchesNodeDim(fn));
        if (allCustom.length === 0) return null;
        if (selectedCodeNode) {
            const exactMod = allCustom.find(fn => fn.CodeNode === selectedCodeNode);
            if (exactMod) return { kind: 'custom', meta: exactMod };
        }
        return { kind: 'custom', meta: allCustom[0] };
    };

    const renderCustomParams = (cleanName) => {
        const hit = findMatchingFunc(cleanName);
        if (!hit || hit.kind !== 'custom' || !Array.isArray(hit.meta.Parameter) || hit.meta.Parameter.length === 0) {
            customParamsBox.innerHTML = '';
            customParamsBox.classList.add('hidden');
            return;
        }
        customParamsBox.classList.remove('hidden');
        customParamsBox.innerHTML = hit.meta.Parameter.map((p, idx) => {
            const pType = Array.isArray(p) ? (p[0] || 'auto') : (p.Type || 'auto');
            const pName = Array.isArray(p) ? (p[1] || `arg${idx}`) : (p.Name || `arg${idx}`);
            return `
                <div class="pin-row">
                    <label class="pin-label">
                        <span class="pin-label-left"><span class="pin-dot"></span><span>${escapeHtml(pName)}</span></span>
                        <span class="pin-type-badge">${escapeHtml(pType)}</span>
                    </label>
                    <div class="param-wire-row">
                        <span class="wire-pin wire-pin--data wire-in"
                              data-pin="in"
                              data-pin-kind="data"
                              data-pin-name="arg_${idx}"
                              title="Connect Return Snapshot or Variable"></span>
                        <input type="text"
                               class="inp-param inp-sfunc-arg"
                               data-arg-index="${idx}"
                               data-ptype="${escapeHtml(pType)}"
                               placeholder="Enter ${escapeHtml(pType)}...">
                    </div>
                </div>
            `;
        }).join('');
    };

    const effectiveScope = () => scopeInput.value.trim() || defaultScope;

    const updateScopeBadge = (raw) => {
        const list = parseSpacePriorityList(raw);
        if (list.length > 1) {
            scopeBadge.textContent = `${list.length} targets`;
            return;
        }
        const first = list[0];
        const match = getCachedVarSpaces().find(s => s.Name === first);
        if (match?.IsStruct) {
            scopeBadge.textContent = `struct:${match.ParentStruct || 'Struct'}`;
            return;
        }
        scopeBadge.textContent = match ? (match.Global ? 'global' : 'local') : (first === 'Global' ? 'global' : 'local / struct');
    };

    const updateHeaderAndBadge = (name) => {
        const clean = (name || '').trim();
        const hit = findMatchingFunc(clean);
        const match = hit?.meta;
        if (hit?.kind === 'custom') {
            sigBadge.textContent = `${match.Type || 'void'} (Custom • ${match.CodeNode || 'Code'})`;
        } else {
            sigBadge.textContent = match ? `${match.Type}${match.Import ? ` (${match.Import})` : ''}` : 'search function';
        }

        if (!clean) {
            titleEl.textContent = `Function Call #${callNodeCounter}`;
        } else if (match) {
            titleEl.innerHTML = `<span class="node-type-tag">${escapeHtml(match.Type || 'void')}</span> : ${escapeHtml(clean)}`;
        } else {
            titleEl.textContent = clean;
        }
        renderCustomParams(clean);
    };

    attachSpacePriorityPicker({
        inputEl: scopeInput,
        dropdownEl: scopeDropdown,
        fetchVarSpaces,
        getCachedVarSpaces,
        onUpdate: (val) => updateScopeBadge(val)
    });

    const closeFnDropdown = () => fnDropdown.classList.add('hidden');

    const selectFunction = (name, codeNode = '') => {
        selectedCodeNode = codeNode || '';
        fnameInput.value = name;
        updateHeaderAndBadge(name);
        closeFnDropdown();
    };

    const renderFnDropdown = (query = fnameInput.value) => {
        const sfuncs = getRegisteredSFuncs().filter(matchesNodeDim).map(fn => ({ ...fn, __kind: 'sfunc' }));
        const cfuncs = getRegisteredCustomFuncs().filter(matchesNodeDim).map(fn => ({ ...fn, __kind: 'custom' }));
        const all = [...sfuncs, ...cfuncs];
        const ranked = rankFuzzyItems(all, query, (fn) => [
            { text: fn.Name, weight: 1.4 },
            { text: fn.Group, weight: 1.05 },
            { text: fn.CodeNode, weight: 1.05 },
            { text: fn.Type, weight: 0.85 },
            { text: fn.Import, weight: 0.8 }
        ]);
        currentFnMatches = ranked.map(r => r.item);

        if (activeFnIdx >= currentFnMatches.length) activeFnIdx = 0;

        if (currentFnMatches.length === 0) {
            fnDropdown.innerHTML = `<div class="sfunc-option-empty">${all.length === 0 ? 'No compiled functions registered yet' : 'No matching function'}</div>`;
            return;
        }

        fnDropdown.innerHTML = ranked.map(({ item: fn, matchKind }, idx) => {
            const grp = fn.__kind === 'custom' ? (fn.CodeNode || 'Custom') : fn.Group;
            const badgeText = fn.__kind === 'custom' ? `Custom • ${fn.Type || 'void'}` : `${fn.Type}${fn.Import ? `(${fn.Import})` : ''}`;
            const pill = matchKind === 'spell' ? ` <span class="search-match-pill">~Spell</span>`
                : (matchKind === 'fuzzy' || matchKind === 'related') ? ` <span class="search-match-pill is-related">Related</span>` : '';
            return `
                <div class="sfunc-option ${idx === activeFnIdx ? 'active' : ''}" data-index="${idx}">
                    <span class="sfunc-option-name">${escapeHtml(fn.Name)}${grp ? ` <span class="search-group-pill">${escapeHtml(grp)}</span>` : ''}${pill}</span>
                    <span class="sfunc-option-meta">${escapeHtml(badgeText)}</span>
                </div>
            `;
        }).join('');

        fnDropdown.querySelectorAll('.sfunc-option').forEach((optEl) => {
            optEl.addEventListener('mousedown', (e) => {
                e.preventDefault();
                const idx = parseInt(optEl.dataset.index, 10);
                const chosen = currentFnMatches[idx];
                if (chosen) selectFunction(chosen.Name, chosen.__kind === 'custom' ? (chosen.CodeNode || '') : '');
            });
        });
    };

    const openFnDropdown = () => {
        activeFnIdx = 0;
        renderFnDropdown(fnameInput.value);
        fnDropdown.classList.remove('hidden');
    };

    const refreshFnListUi = () => {
        updateHeaderAndBadge(fnameInput.value);
        if (!fnDropdown.classList.contains('hidden')) {
            renderFnDropdown(fnameInput.value);
        }
    };
    const unsubscribe = subscribeSFuncs(refreshFnListUi);
    const unsubscribeCustom = subscribeCustomFuncs(refreshFnListUi);

    const syncWiredSpacePreview = () => {
        if (!spaceInPin?.dataset.connectedFromId) {
            scopeInput.readOnly = false;
            updateScopeBadge(scopeInput.value);
            return;
        }
        const wiredVal = String(readInputPinValue(spaceInPin, '') ?? '').trim();
        const spaces = getCachedVarSpaces();
        const matched = spaces.find(s => (wiredVal && (s.Address === wiredVal || s.Name === wiredVal)));
        if (matched) {
            storedLAdress = matched.Address || storedLAdress;
            scopeInput.value = matched.Name;
            scopeInput.readOnly = true;
            scopeBadge.textContent = matched.IsStruct ? `ptr → ${matched.Name} (${matched.ParentStruct})` : `ptr → ${matched.Name}`;
        } else if (wiredVal) {
            scopeBadge.textContent = `ptr → ${wiredVal}`;
        }
    };
    nodeEl.addEventListener('wire-connection-change', (ev) => {
        if (ev?.detail?.inPin === spaceInPin) syncWiredSpacePreview();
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
            e.stopPropagation();
            const chosen = currentFnMatches[activeFnIdx];
            if (chosen) selectFunction(chosen.Name, chosen.__kind === 'custom' ? (chosen.CodeNode || '') : '');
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
            reportNodeError(nodeId, 'Function name missing', signal);
            return false;
        }

        const workToken = beginWork(nodeId, cycleId);
        const t0 = performance.now();
        const failNode = (msg) => {
            endWork(workToken);
            reportNodeError(nodeId, msg, signal);
            return false;
        };

        try {
            responseBox.style.color = '#fbbf24';
            responseBox.textContent = `Checking code updates for ${fNameRaw}...`;
            const depCheck = await ensureNodesCompiledForCall({
                dimension: dim,
                targetKind: 'sFunc',
                funcName: fNameRaw,
                codeNodeName: selectedCodeNode || ''
            });
            if (signal && isCycleStopped(cycleId, runEpoch)) return false;
            if (!depCheck.ok) {
                timingEl.textContent = '⏱ Compile Error';
                responseBox.style.color = '#f87171';
                responseBox.textContent = depCheck.error;
                return failNode(depCheck.error);
            }

            if (isGpu) {
                const hitGpu = findMatchingFunc(fNameRaw);
                const argInputs = Array.from(customParamsBox.querySelectorAll('.inp-sfunc-arg'));
                const paraValues = argInputs.map((inp, idx) => {
                    const argPin = customParamsBox.querySelector(`.wire-pin[data-pin-name="arg_${idx}"]`);
                    if (argPin?.dataset.connectedFromId) {
                        const wiredVal = readInputPinValue(argPin, inp.value.trim());
                        const strVal = String(wiredVal ?? '');
                        inp.value = strVal;
                        return strVal.trim();
                    }
                    return inp.value.trim();
                });
                const gsz = signal?.gpuGrid?.globalSize || 1;
                const lsz = signal?.gpuGrid?.localSize || 0;
                const modName = hitGpu?.meta?.CodeNode || selectedCodeNode || '';
                const gUrl = `app://func?Call=gpu&CMD=runFunc&FName=${encodeURIComponent(fNameRaw)}&CodeNode=${encodeURIComponent(modName)}&para=${encodeURIComponent(`{${paraValues.join(', ')}}`)}&Global=${gsz}&Local=${lsz}`;

                responseBox.style.color = '#fbbf24';
                responseBox.textContent = `Running GPU ${fNameRaw} (${gsz} threads)...`;
                const gRes = await fetch(gUrl);
                const gText = (await gRes.text()).trim();
                const elapsed = (performance.now() - t0).toFixed(2);
                if (signal && isCycleStopped(cycleId, runEpoch)) return false;

                timingEl.textContent = `⏱ C#${cycleId} • ${elapsed} ms`;
                const isErr = !gRes.ok || isBackendErrorText(gText);
                if (!isErr) {
                    returnSnapshot = gText;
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
                        canvas: nodeEl._flowCanvas || signal?.canvas,
                        active: true,
                        value: returnSnapshot,
                        gpuGrid: signal?.gpuGrid,
                        returnCollector: signal?.returnCollector,
                        isRemoteDimension: signal?.isRemoteDimension
                    });
                    return true;
                }
                responseBox.style.color = '#f87171';
                responseBox.textContent = gText || 'GPU call failed.';
                return failNode(gText || 'GPU function call failed.');
            }

            const callerScope = Math.max(0, parseInt(callerScopeInp?.value || '1', 10) || 0);
            const hit = findMatchingFunc(fNameRaw);
            if (hit?.kind === 'custom') {
                const modScope = hit.meta.ScopeId ?? 1;
                if (modScope > callerScope) {
                    const errMsg = `Scope violation: ${fNameRaw}() is inside hidden module '${hit.meta.CodeNode}' (scope ${modScope} > caller ${callerScope})`;
                    timingEl.textContent = `⏱ Blocked`;
                    responseBox.style.color = '#f87171';
                    responseBox.textContent = errMsg;
                    return failNode(errMsg);
                }
                const argInputs = Array.from(customParamsBox.querySelectorAll('.inp-sfunc-arg'));
                const paraValues = argInputs.map((inp, idx) => {
                    const argPin = customParamsBox.querySelector(`.wire-pin[data-pin-name="arg_${idx}"]`);
                    if (argPin?.dataset.connectedFromId) {
                        const wiredVal = readInputPinValue(argPin, inp.value.trim());
                        const strVal = String(wiredVal ?? '');
                        inp.value = strVal;
                        return strVal.trim();
                    }
                    return inp.value.trim();
                });
                const paraTypes = argInputs.map(inp => inp.dataset.ptype || 'auto');
                const modName = hit.meta.CodeNode || '';
                const url = `app://func?Call=Func&Space=Custom&CodeNode=${encodeURIComponent(modName)}&para=${encodeURIComponent(`{${paraValues.join(', ')}}`)}&type=${encodeURIComponent(`{${paraTypes.join(', ')}}`)}&FName=${encodeURIComponent(fNameRaw)}`;

                responseBox.style.color = '#fbbf24';
                responseBox.textContent = `Calling Custom ${fNameRaw} (${threadId})...`;
                const cRes = await fetch(url);
                const cText = (await cRes.text()).trim();
                const elapsed = (performance.now() - t0).toFixed(2);
                if (signal && isCycleStopped(cycleId, runEpoch)) return false;

                timingEl.textContent = `⏱ C#${cycleId} • ${elapsed} ms`;
                const isErr = !cRes.ok || isBackendErrorText(cText);
                if (!isErr) {
                    returnSnapshot = cText;
                    if (returnOutPin) returnOutPin.dataset.storedValue = returnSnapshot;
                    returnBadge.textContent = returnSnapshot !== '' ? `Ret: ${returnSnapshot}` : 'Ret: void';
                    responseBox.style.color = '#4ade80';
                    responseBox.textContent = returnSnapshot !== '' ? returnSnapshot : '(void)';
                    endWork(workToken);
                    await emitSignal(nodeId, 'exec_out', {
                        runEpoch,
                        cycleId,
                        threadId,
                        canvas: nodeEl._flowCanvas || signal?.canvas,
                        active: true,
                        value: returnSnapshot,
                        returnCollector: signal?.returnCollector,
                        isRemoteDimension: signal?.isRemoteDimension
                    });
                    return true;
                }
                responseBox.style.color = '#f87171';
                responseBox.textContent = cText || 'Request failed.';
                return failNode(cText || 'Custom function call failed.');
            }

            let varPrioList = parseSpacePriorityList(spaceName);
            let varPrioStr = varPrioList.join(', ');
            let wiredPointerOverride = '';

            if (spaceInPin?.dataset.connectedFromId) {
                const wiredVal = String(readInputPinValue(spaceInPin, '') ?? '').trim();
                if (wiredVal) {
                    const spaces = await fetchVarSpaces();
                    const ptrMatch = spaces.find(s => s.Address === wiredVal || s.Name === wiredVal);
                    if (ptrMatch) {
                        wiredPointerOverride = ptrMatch.Address || '';
                        const rest = varPrioList.filter(s => s !== ptrMatch.Name);
                        varPrioList = [ptrMatch.Name, ...rest];
                        varPrioStr = varPrioList.join(', ');
                        scopeInput.value = ptrMatch.Name;
                        syncWiredSpacePreview();
                    } else if (/^\d{4,}$/.test(wiredVal)) {
                        wiredPointerOverride = wiredVal;
                    } else {
                        const rest = varPrioList.filter(s => s !== wiredVal);
                        varPrioList = [wiredVal, ...rest];
                        varPrioStr = varPrioList.join(', ');
                    }
                }
            }

            responseBox.style.color = '#fbbf24';
            responseBox.textContent = `Resolving ${varPrioStr} (${threadId})...`;

            let resolved;
            if (wiredPointerOverride) {
                resolved = { primaryName: varPrioList[0] || 'Pointer', addr: wiredPointerOverride };
            } else {
                resolved = await resolvePrimarySpaceAddress(varPrioList, { fetchVarSpaces, getCachedVarSpaces });
            }
            if (signal && isCycleStopped(cycleId, runEpoch)) return false;

            if (!resolved.addr || resolved.addr.toLowerCase() === 'fail') {
                const errMsg = `Scope "${resolved.primaryName}" not found`;
                timingEl.textContent = `⏱ Failed in ${(performance.now() - t0).toFixed(2)} ms`;
                responseBox.style.color = '#f87171';
                responseBox.textContent = errMsg;
                return failNode(errMsg);
            }

            storedLAdress = resolved.addr;
            const localPtr = resolved.addr;
            const sUrl = `app://func?Call=sFunc&FName=${encodeURIComponent(fNameRaw)}&LAdress=${encodeURIComponent(localPtr)}&Scope=${callerScope}&VarPriority=${encodeURIComponent(varPrioStr)}`;
            const sRes = await fetch(sUrl);
            const sText = (await sRes.text()).trim();
            const elapsed = (performance.now() - t0).toFixed(2);
            if (signal && isCycleStopped(cycleId, runEpoch)) return false;

            timingEl.textContent = `⏱ C#${cycleId} • ${elapsed} ms`;
            const isSFuncErr = !sRes.ok || isBackendErrorText(sText);

            if (!isSFuncErr) {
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
                    canvas: nodeEl._flowCanvas || signal?.canvas,
                    active: true,
                    value: returnSnapshot,
                    returnCollector: signal?.returnCollector,
                    isRemoteDimension: signal?.isRemoteDimension
                });
                return true;
            }

            responseBox.style.color = '#f87171';
            responseBox.textContent = sText || 'Request failed.';
            return failNode(sText || 'Function call failed.');
        } catch (err) {
            timingEl.textContent = `⏱ Failed in ${(performance.now() - t0).toFixed(2)} ms`;
            responseBox.style.color = '#f87171';
            responseBox.textContent = `Error: ${err.message}`;
            return failNode(err.message);
        } finally {
            endWork(workToken);
        }
    };

    callBtn.addEventListener('click', () => executeCall());

    registerNode(nodeId, nodeEl, {
        getData: () => ({
            nodeType: 'sFuncCall',
            dimension: dim,
            index: callNodeCounter,
            fName: fnameInput.value.trim(),
            codeNode: selectedCodeNode || findMatchingFunc(fnameInput.value.trim())?.meta?.CodeNode || '',
            lAdress: storedLAdress,
            spaceName: effectiveScope(),
            scopeId: Math.max(0, parseInt(callerScopeInp?.value || '1', 10) || 0),
            args: Array.from(customParamsBox.querySelectorAll('.inp-sfunc-arg')).map(i => i.value),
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
        unsubScope();
        unsubscribe();
        unsubscribeCustom();
        unregisterNode(nodeId);
        nodeEl.remove();
    });

    return { element: nodeEl, index: callNodeCounter, id: nodeId, setFunctionName: selectFunction };
}
