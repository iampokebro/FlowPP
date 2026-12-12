import { generateNodeId, registerNode, unregisterNode } from '../getID.js';
import { getGraphFuncByName, getRegisteredGraphFuncs, subscribeGraphFuncs } from '../graphFuncRegistry.js';
import { rankFuzzyItems } from '../fuzzySearch.js';
import { bindHeaderScopeInput, getGlobalScope } from '../scopeRegistry.js';
import { ensureNodesCompiledForCall } from '../compileGuard.js';
import { escapeHtml } from './ideEditor.js';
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

let gfCallCounter = 0;

function detachArgWires(nodeEl, pinEl) {
    const canvas = nodeEl?._flowCanvas;
    if (!canvas || !pinEl) return;
    for (let i = canvas.wires.length - 1; i >= 0; i--) {
        const w = canvas.wires[i];
        if (w.inPin === pinEl || w.outPin === pinEl) {
            w.path?.remove();
            if (w.inPin) {
                delete w.inPin.dataset.connectedFromId;
                delete w.inPin.dataset.connectedFromPin;
            }
            canvas.wires.splice(i, 1);
        }
    }
    canvas.updatePinStates?.();
    canvas.updateWires?.();
}

export function buildGraphFuncCallNode({ fName = '', dimension = 'coding', args = [] } = {}) {
    gfCallCounter++;
    const dim = String(dimension || '').trim().toLowerCase() === 'gpu' ? 'gpu' : 'coding';
    const isGpu = dim === 'gpu';
    const nodeEl = document.createElement('div');
    const nodeId = generateNodeId('gfcall');

    nodeEl.className = `bp-node call-node gf-call-node${isGpu ? ' gpu-dim-node' : ''}`;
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
                <span>${isGpu ? `GPU Graph Call #${gfCallCounter}` : `Graph Call #${gfCallCounter}`}</span>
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
                              title="Output Run Signal (fires after return)"></span>
                    </div>
                    <div class="bp-socket-row">
                        <span class="socket-label socket-label--data gf-return-badge">Return</span>
                        <span class="wire-pin wire-pin--data wire-pin--out wire-out"
                              data-pin="out"
                              data-pin-kind="data"
                              data-pin-name="return_out"
                              title="Return Value Snapshot"></span>
                    </div>
                </div>
                <button type="button" class="btn-remove" title="Remove Node">×</button>
            </div>
        </div>
        <div class="bp-body">
            <div class="pin-row">
                <label class="pin-label">
                    <span class="pin-label-left"><span class="pin-dot"></span>Graph Function</span>
                    <span class="pin-type-badge gf-sig-badge">select function</span>
                </label>
                <div class="sfunc-picker">
                    <input type="text" class="inp-gf-pick" placeholder="Search Graph Function..." value="${escapeHtml(fName)}" autocomplete="off" spellcheck="false">
                    <div class="sfunc-dropdown gf-call-dropdown hidden"></div>
                </div>
            </div>
            <div class="gf-call-args"></div>
            <div class="gf-call-extra-outs"></div>
        </div>
        <div class="bp-footer">
            <div class="call-footer-actions">
                <button type="button" class="btn-call">Call</button>
                <div class="node-timing">⏱ Ready</div>
            </div>
            <div class="response-box">Ready.</div>
        </div>
    `;

    const scopeInp = nodeEl.querySelector('.node-scope-inp');
    const pickInput = nodeEl.querySelector('.inp-gf-pick');
    const dropdown = nodeEl.querySelector('.gf-call-dropdown');
    const sigBadge = nodeEl.querySelector('.gf-sig-badge');
    const argsBox = nodeEl.querySelector('.gf-call-args');
    const extraOutsBox = nodeEl.querySelector('.gf-call-extra-outs');
    const returnOutPin = nodeEl.querySelector('.wire-pin[data-pin-name="return_out"]');
    const returnBadge = nodeEl.querySelector('.gf-return-badge');
    const callBtn = nodeEl.querySelector('.btn-call');
    const timingEl = nodeEl.querySelector('.node-timing');
    const responseBox = nodeEl.querySelector('.response-box');

    const unsubScope = bindHeaderScopeInput(scopeInp);

    let returnSnapshot = '';
    let multiReturnValues = [];
    let cachedSavedArgs = Array.isArray(args) ? args.map(v => String(v ?? '')) : [];
    let lastParamSig = '';
    let lastOutSig = '';
    let dropdownItems = [];
    let activeDropIndex = -1;

    function resolveTargetFunc(name) {
        const clean = String(name || '').trim();
        if (!clean) return null;
        return getGraphFuncByName(clean, dim) || null;
    }

    function renderArgsAndOutputs(meta) {
        const params = meta?.params || [];
        const outputs = meta?.outputs || [];
        const pSig = params.map(p => `${p.type}:${p.name}`).join('|');
        const oSig = outputs.map(o => `${o.type}:${o.name}`).join('|');

        if (!meta) {
            sigBadge.textContent = 'not found';
        } else {
            const retLabel = outputs.length === 0 ? 'void' : (outputs.length === 1 ? outputs[0].type : `tuple(${outputs.length})`);
            sigBadge.textContent = `${meta.compiled ? '✓ ' : 'Draft • '}${params.length}p → ${retLabel}`;
        }

        if (pSig !== lastParamSig) {
            lastParamSig = pSig;
            // Capture existing field values before rebuild
            const currentVals = Array.from(argsBox.querySelectorAll('.inp-gf-arg')).map(i => i.value);
            if (currentVals.length > 0) cachedSavedArgs = currentVals;

            Array.from(argsBox.querySelectorAll('.wire-pin')).forEach(p => detachArgWires(nodeEl, p));
            argsBox.innerHTML = '';

            if (params.length === 0) {
                argsBox.innerHTML = `<div class="no-params-msg">No parameters</div>`;
            } else {
                params.forEach((p, idx) => {
                    const row = document.createElement('div');
                    row.className = 'pin-row';
                    const initVal = cachedSavedArgs[idx] ?? '';
                    row.innerHTML = `
                        <label class="pin-label">
                            <span class="pin-label-left"><span class="pin-dot"></span>${escapeHtml(p.name || `arg${idx}`)}</span>
                            <span class="pin-type-badge">${escapeHtml(p.type || 'double')}</span>
                        </label>
                        <div class="param-wire-row">
                            <span class="wire-pin wire-pin--data wire-in"
                                  data-pin="in"
                                  data-pin-kind="data"
                                  data-pin-name="arg_${idx}"
                                  title="Connect Parameter Value"></span>
                            <input type="text"
                                   class="inp-param inp-gf-arg"
                                   data-arg-index="${idx}"
                                   data-ptype="${escapeHtml(p.type || 'double')}"
                                   value="${escapeHtml(initVal)}"
                                   placeholder="Enter ${escapeHtml(p.type || 'value')}...">
                        </div>
                    `;
                    row.querySelector('.inp-gf-arg').addEventListener('input', (ev) => {
                        cachedSavedArgs[idx] = ev.target.value;
                    });
                    argsBox.appendChild(row);
                });
            }
            nodeEl._flowCanvas?.updateWires?.();
        }

        if (oSig !== lastOutSig) {
            lastOutSig = oSig;
            Array.from(extraOutsBox.querySelectorAll('.wire-pin')).forEach(p => detachArgWires(nodeEl, p));
            extraOutsBox.innerHTML = '';
            if (outputs.length > 1) {
                outputs.forEach((o, idx) => {
                    const row = document.createElement('div');
                    row.className = 'gf-call-ret-row';
                    row.innerHTML = `
                        <span class="socket-label socket-label--data">${escapeHtml(o.name || `ret_${idx}`)} (${escapeHtml(o.type || 'double')})</span>
                        <span class="wire-pin wire-pin--data wire-pin--out wire-out"
                              data-pin="out"
                              data-pin-kind="data"
                              data-pin-name="ret_${idx}"
                              title="Output ${escapeHtml(o.name)}"></span>
                    `;
                    extraOutsBox.appendChild(row);
                });
            }
            nodeEl._flowCanvas?.updateWires?.();
        }
    }

    function refreshPickerList(query = '') {
        const all = getRegisteredGraphFuncs().filter(item => item.dimension === dim);
        const q = String(query || '').trim();
        const ranked = q
            ? rankFuzzyItems(all, q, item => `${item.name} ${item.params.map(p => p.name).join(' ')}`, { limit: 12 })
            : all.slice(0, 12);

        dropdownItems = ranked;
        activeDropIndex = ranked.length > 0 ? 0 : -1;

        if (ranked.length === 0) {
            dropdown.innerHTML = `<div class="sfunc-empty">${isGpu ? 'No GPU Graph Functions yet.' : 'No Graph Functions yet.'}</div>`;
            return;
        }
        dropdown.innerHTML = ranked.map((item, idx) => {
            const sig = item.params.map(p => `${p.type} ${p.name}`).join(', ');
            const ret = item.outputs.length === 0 ? 'void' : item.outputs.map(o => o.type).join(', ');
            return `
                <button type="button" class="sfunc-option${idx === 0 ? ' active' : ''}" data-idx="${idx}">
                    <span class="sfunc-opt-name">${escapeHtml(item.name)}</span>
                    <span class="sfunc-opt-badge">${item.compiled ? 'Compiled' : 'Draft'} • (${escapeHtml(sig)}) → ${escapeHtml(ret)}</span>
                </button>
            `;
        }).join('');

        dropdown.querySelectorAll('.sfunc-option').forEach((btn, idx) => {
            btn.addEventListener('mousedown', (e) => {
                e.preventDefault();
                selectFunction(dropdownItems[idx]?.name || '');
                dropdown.classList.add('hidden');
            });
        });
    }

    function selectFunction(name) {
        pickInput.value = String(name || '').trim();
        renderArgsAndOutputs(resolveTargetFunc(pickInput.value));
    }

    pickInput.addEventListener('focus', () => {
        refreshPickerList(pickInput.value);
        dropdown.classList.remove('hidden');
    });
    pickInput.addEventListener('input', () => {
        refreshPickerList(pickInput.value);
        dropdown.classList.remove('hidden');
        renderArgsAndOutputs(resolveTargetFunc(pickInput.value));
    });
    pickInput.addEventListener('blur', () => {
        setTimeout(() => dropdown.classList.add('hidden'), 140);
    });
    pickInput.addEventListener('keydown', (e) => {
        if (dropdown.classList.contains('hidden')) return;
        if (e.key === 'ArrowDown') {
            e.preventDefault();
            if (dropdownItems.length > 0) {
                activeDropIndex = (activeDropIndex + 1) % dropdownItems.length;
                dropdown.querySelectorAll('.sfunc-option').forEach((b, i) => b.classList.toggle('active', i === activeDropIndex));
            }
        } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            if (dropdownItems.length > 0) {
                activeDropIndex = (activeDropIndex - 1 + dropdownItems.length) % dropdownItems.length;
                dropdown.querySelectorAll('.sfunc-option').forEach((b, i) => b.classList.toggle('active', i === activeDropIndex));
            }
        } else if (e.key === 'Enter' && activeDropIndex >= 0 && dropdownItems[activeDropIndex]) {
            e.preventDefault();
            selectFunction(dropdownItems[activeDropIndex].name);
            dropdown.classList.add('hidden');
        } else if (e.key === 'Escape') {
            dropdown.classList.add('hidden');
        }
    });

    const unsubFuncs = subscribeGraphFuncs(() => {
        renderArgsAndOutputs(resolveTargetFunc(pickInput.value));
    });

    async function executeCall(signal = null) {
        const execInPin = nodeEl.querySelector('.wire-pin[data-pin-name="exec_in"]');
        if (signal && execInPin && execInPin.dataset.connectedFromKind && execInPin.dataset.connectedFromKind !== 'signal') {
            const msg = 'Blocked: Graph Call input Signal pin must connect from an output Signal pin.';
            timingEl.textContent = '⏱ Signal Error';
            responseBox.style.color = '#f87171';
            responseBox.textContent = msg;
            reportNodeError(nodeId, msg, signal);
            return false;
        }

        const fnRaw = pickInput.value.trim();
        const cycleId = signal?.cycleId ?? nextCycleId();
        const runEpoch = signal?.runEpoch ?? getRunEpoch();
        const threadId = signal?.threadId || 'main';
        if (signal && isCycleStopped(cycleId, runEpoch)) return false;

        const workToken = beginWork(nodeId, cycleId);
        const t0 = performance.now();

        const failNode = (msg) => {
            endWork(workToken);
            reportNodeError(nodeId, msg, signal);
            return false;
        };

        try {
            if (!fnRaw) {
                timingEl.textContent = '⏱ No Name';
                responseBox.style.color = '#f87171';
                responseBox.textContent = 'Enter or pick a Graph Function first.';
                return failNode('No Graph Function selected.');
            }

            responseBox.style.color = '#fbbf24';
            responseBox.textContent = `Checking updates for ${fnRaw}...`;
            const depCheck = await ensureNodesCompiledForCall({
                dimension: dim,
                targetKind: 'graphFunc',
                funcName: fnRaw
            });
            if (signal && isCycleStopped(cycleId, runEpoch)) return false;
            if (!depCheck.ok) {
                timingEl.textContent = '⏱ Compile Error';
                responseBox.style.color = '#f87171';
                responseBox.textContent = depCheck.error;
                return failNode(depCheck.error);
            }

            const meta = resolveTargetFunc(fnRaw);
            const callerScope = Math.max(0, parseInt(scopeInp?.value || '1', 10) || 0);
            if (!isGpu && meta && meta.scopeId > callerScope) {
                const msg = `Scope violation: ${fnRaw}() has scope ${meta.scopeId} > caller ${callerScope}`;
                timingEl.textContent = '⏱ Blocked';
                responseBox.style.color = '#f87171';
                responseBox.textContent = msg;
                return failNode(msg);
            }

            if (meta && !meta.compiled) {
                const msg = `${fnRaw} is a Draft — click Compile on the Graph Function Area first.`;
                timingEl.textContent = '⏱ Uncompiled';
                responseBox.style.color = '#fbbf24';
                responseBox.textContent = msg;
                return failNode(msg);
            }

            const argInputs = Array.from(argsBox.querySelectorAll('.inp-gf-arg'));
            const paraValues = argInputs.map((inp, idx) => {
                const argPin = argsBox.querySelector(`.wire-pin[data-pin-name="arg_${idx}"]`);
                if (argPin?.dataset.connectedFromId) {
                    const wired = readInputPinValue(argPin, inp.value.trim());
                    const str = String(wired ?? '');
                    inp.value = str;
                    cachedSavedArgs[idx] = str;
                    return str.trim();
                }
                return inp.value.trim();
            });

            const gsz = signal?.gpuGrid?.globalSize || 1;
            const lsz = signal?.gpuGrid?.localSize || 0;
            const url = isGpu
                ? `app://func?Call=gpu&CMD=runGraphFunc&FName=${encodeURIComponent(fnRaw)}&para=${encodeURIComponent(`{${paraValues.join(', ')}}`)}&Global=${gsz}&Local=${lsz}`
                : `app://func?Call=gFunc&CMD=run&FName=${encodeURIComponent(fnRaw)}&para=${encodeURIComponent(`{${paraValues.join(', ')}}`)}`;

            responseBox.style.color = '#fbbf24';
            responseBox.textContent = `Running ${fnRaw}(${paraValues.join(', ')})...`;
            const res = await fetch(url);
            const text = (await res.text()).trim();
            const elapsed = (performance.now() - t0).toFixed(2);
            if (signal && isCycleStopped(cycleId, runEpoch)) return false;

            timingEl.textContent = `⏱ C#${cycleId} • ${elapsed} ms`;
            const isErr = !res.ok || isBackendErrorText(text);
            if (!isErr) {
                returnSnapshot = text;
                if (returnOutPin) returnOutPin.dataset.storedValue = returnSnapshot;
                returnBadge.textContent = returnSnapshot !== '' ? `Ret: ${returnSnapshot}` : 'Ret: void';

                const outputs = meta?.outputs || [];
                if (outputs.length > 1) {
                    const parts = returnSnapshot.split(',').map(s => s.trim());
                    multiReturnValues = outputs.map((_, idx) => parts[idx] ?? '');
                    outputs.forEach((_, idx) => {
                        const pin = extraOutsBox.querySelector(`.wire-pin[data-pin-name="ret_${idx}"]`);
                        if (pin) pin.dataset.storedValue = multiReturnValues[idx];
                    });
                } else {
                    multiReturnValues = returnSnapshot !== '' ? [returnSnapshot] : [];
                }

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
                    gpuGrid: signal?.gpuGrid,
                    returnCollector: signal?.returnCollector,
                    isRemoteDimension: signal?.isRemoteDimension
                });
                return true;
            }

            responseBox.style.color = '#f87171';
            responseBox.textContent = text || 'Graph Function call failed.';
            return failNode(text || 'Graph Function call failed.');
        } catch (err) {
            timingEl.textContent = `⏱ Failed in ${(performance.now() - t0).toFixed(2)} ms`;
            responseBox.style.color = '#f87171';
            responseBox.textContent = `Error: ${err.message}`;
            return failNode(err.message);
        } finally {
            endWork(workToken);
        }
    }

    callBtn.addEventListener('click', () => executeCall());

    renderArgsAndOutputs(resolveTargetFunc(fName));

    const cleanup = () => {
        unsubScope();
        unsubFuncs();
    };

    registerNode(nodeId, nodeEl, {
        getData: () => ({
            nodeType: 'graphFuncCall',
            dimension: dim,
            fName: pickInput.value.trim(),
            scopeId: Math.max(0, parseInt(scopeInp?.value || '1', 10) || 0),
            args: Array.from(argsBox.querySelectorAll('.inp-gf-arg')).map(i => i.value),
            returnValue: returnSnapshot
        }),
        getPinValue: (pinName) => {
            if (pinName === 'return_out') return returnSnapshot;
            if (pinName && pinName.startsWith('ret_')) {
                const idx = parseInt(pinName.slice(4), 10);
                return multiReturnValues[idx];
            }
            return undefined;
        },
        onSignal: async (_pinName, signal) => {
            await executeCall(signal);
        },
        cleanup
    });

    nodeEl.querySelector('.btn-remove').addEventListener('click', () => {
        cleanup();
        unregisterNode(nodeId);
        nodeEl.remove();
    });

    return {
        element: nodeEl,
        id: nodeId,
        index: gfCallCounter,
        setFunctionName: selectFunction
    };
}
