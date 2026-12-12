import { escapeHtml, buildIdeEditorMarkup, attachIdeEditorBehavior } from './ideEditor.js';
import { getCachedVarSpaces, fetchVarSpaces, subscribeVarSpaces } from '../varSpaceRegistry.js';
import { bindHeaderScopeInput, getGlobalScope, attachSpacePriorityPicker, parseSpacePriorityList, resolvePrimarySpaceAddress } from '../scopeRegistry.js';
import { generateNodeId, registerNode, unregisterNode } from '../getID.js';
import { createCompileState, ensureNodesCompiledForCall } from '../compileGuard.js';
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
import { logToConsole } from '../consoleDock.js';

let lineNodeCounter = 0;

export function buildLineNode({ dimension = 'coding' } = {}) {
    lineNodeCounter++;
    const dim = String(dimension || '').trim().toLowerCase() === 'gpu' ? 'gpu' : 'coding';
    const isGpu = dim === 'gpu';
    const defaultScope = isGpu ? 'GPU' : 'Global';
    const nodeEl = document.createElement('div');
    const nodeId = generateNodeId('line');
    nodeEl.className = `bp-node init-node line-inst-node${isGpu ? ' gpu-dim-node' : ''}`;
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
                <span class="line-node-title"><span class="node-type-tag">${isGpu ? 'GPU Inline' : 'Inline'}</span> #${lineNodeCounter}</span>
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
                              title="Output Run Signal"></span>
                    </div>
                    <div class="bp-socket-row">
                        <span class="socket-label socket-label--data line-return-badge">Return</span>
                        <span class="wire-pin wire-pin--data wire-pin--out wire-out"
                              data-pin="out"
                              data-pin-kind="data"
                              data-pin-name="return_out"
                              title="Return Snapshot"></span>
                    </div>
                </div>
                <button type="button" class="btn-ide-win btn-ide-find" title="Find in Code (Ctrl+F)">⌕</button>
                <button type="button" class="btn-ide-win btn-ide-min" title="Minimize / Restore">_</button>
                <button type="button" class="btn-ide-win btn-ide-max" title="Fullscreen IDE (Alt+F)">⛶</button>
                <button type="button" class="btn-remove" title="Remove Node">×</button>
            </div>
        </div>
        <div class="bp-body init-body">
            <div class="init-meta-grid line-meta-grid">
                <div class="pin-row">
                    <label class="pin-label">
                        <span class="pin-label-left"><span class="pin-dot"></span>Space</span>
                        <span class="pin-type-badge line-scope-badge">global / struct</span>
                    </label>
                    <div class="param-wire-row sfunc-search-wrap">
                        <span class="wire-pin wire-pin--data wire-in"
                              data-pin="in"
                              data-pin-kind="data"
                              data-pin-name="space_in"
                              title="Space / Struct"></span>
                        <input type="text" class="inp-line-scope" value="${defaultScope}" placeholder="${defaultScope}" autocomplete="off">
                        <div class="sfunc-dropdown line-scope-dropdown hidden"></div>
                    </div>
                </div>
                <div class="pin-row">
                    <label class="pin-label"><span class="pin-label-left"><span class="pin-dot"></span>RType</span></label>
                    <input type="text" class="inp-line-rtype" value="int" placeholder="int / void">
                </div>
                <div class="pin-row line-import-col" style="${isGpu ? 'display:none;' : ''}">
                    <label class="pin-label"><span class="pin-label-left"><span class="pin-dot"></span>Import</span></label>
                    <input type="text" class="inp-line-import" placeholder="Header or $group">
                </div>
                <div class="pin-row line-import-col" style="${isGpu ? 'display:none;' : ''}">
                    <input type="text" class="inp-priority-mini inp-line-priority" placeholder="Module priority">
                </div>
            </div>
            <div class="pin-row ide-code-section">
                <label class="pin-label">
                    <span class="pin-label-left"><span class="pin-dot"></span>Code</span>
                    <span class="pin-type-badge">${isGpu ? 'OpenCL C99' : 'C++'}</span>
                </label>
                ${buildIdeEditorMarkup({
                    placeholder: isGpu ? '// Kernel body...' : '// Inline code...',
                    statusLabel: isGpu ? 'OpenCL C99' : 'C++'
                })}
            </div>
        </div>
        <div class="bp-footer init-footer">
            <div class="init-footer-actions">
                ${isGpu ? '<button type="button" class="btn-compile btn-line-compile" title="Validate OpenCL C99 Kernel">Compile</button>' : ''}
                <button type="button" class="btn-run">Run</button>
                <div class="node-timing">⏱ Ready</div>
            </div>
            <div class="response-box">Idle.</div>
        </div>
    `;

    const titleEl = nodeEl.querySelector('.line-node-title');
    const scopeInput = nodeEl.querySelector('.inp-line-scope');
    const scopeDropdown = nodeEl.querySelector('.line-scope-dropdown');
    const scopeBadge = nodeEl.querySelector('.line-scope-badge');
    const spaceInPin = nodeEl.querySelector('.wire-pin[data-pin-name="space_in"]');
    const rtypeInput = nodeEl.querySelector('.inp-line-rtype');
    const importInput = nodeEl.querySelector('.inp-line-import');
    const prioInput = nodeEl.querySelector('.inp-line-priority');
    const callerScopeInp = nodeEl.querySelector('.node-scope-inp');
    const codeArea = nodeEl.querySelector('.inp-code');
    const returnBadge = nodeEl.querySelector('.line-return-badge');
    const returnOutPin = nodeEl.querySelector('.wire-pin[data-pin-name="return_out"]');
    const compileBtn = nodeEl.querySelector('.btn-line-compile');
    const runBtn = nodeEl.querySelector('.btn-run');
    const timingEl = nodeEl.querySelector('.node-timing');
    const responseBox = nodeEl.querySelector('.response-box');

    const ideCtrl = attachIdeEditorBehavior(nodeEl);
    const unsubScope = bindHeaderScopeInput(callerScopeInp);
    let returnSnapshot = '';

    const updateTitleAndScopeBadge = () => {
        const list = parseSpacePriorityList(scopeInput.value);
        if (list.length > 1) {
            scopeBadge.textContent = `${list.length} targets`;
        } else {
            const first = list[0];
            const match = getCachedVarSpaces().find(s => s.Name === first);
            if (match?.IsStruct) {
                scopeBadge.textContent = `struct:${match.ParentStruct || 'Struct'}`;
            } else {
                scopeBadge.textContent = match ? (match.Global ? 'global' : 'local') : (first === 'Global' ? 'global' : 'local');
            }
        }
        const rt = rtypeInput.value.trim() || 'void';
        titleEl.innerHTML = `<span class="node-type-tag">${escapeHtml(rt)}</span> : Inline #${lineNodeCounter}`;
    };

    attachSpacePriorityPicker({
        inputEl: scopeInput,
        dropdownEl: scopeDropdown,
        fetchVarSpaces,
        getCachedVarSpaces,
        onUpdate: updateTitleAndScopeBadge
    });
    rtypeInput.addEventListener('input', updateTitleAndScopeBadge);
    const unsubSpaces = subscribeVarSpaces(updateTitleAndScopeBadge);

    const resolveTargetSpaces = async (rawListStr) => {
        let list = parseSpacePriorityList(rawListStr);
        if (spaceInPin?.dataset.connectedFromId) {
            const wiredVal = String(readInputPinValue(spaceInPin, '') ?? '').trim();
            if (wiredVal) {
                const spaces = await fetchVarSpaces();
                const ptrMatch = spaces.find(s => s.Address === wiredVal || s.Name === wiredVal);
                if (ptrMatch) {
                    const rest = list.filter(s => s !== ptrMatch.Name);
                    list = [ptrMatch.Name, ...rest];
                    scopeInput.value = list.join(', ');
                    updateTitleAndScopeBadge();
                    return { spaceMode: ptrMatch.Name, primaryName: ptrMatch.Name, addr: ptrMatch.Address, varPrioStr: list.join(', ') };
                }
                if (/^\d{4,}$/.test(wiredVal)) {
                    return { spaceMode: 'Pointer', primaryName: 'Pointer', addr: wiredVal, varPrioStr: list.join(', ') };
                }
                const rest = list.filter(s => s !== wiredVal);
                list = [wiredVal, ...rest];
                scopeInput.value = list.join(', ');
                updateTitleAndScopeBadge();
            }
        }
        const primary = await resolvePrimarySpaceAddress(list, { fetchVarSpaces, getCachedVarSpaces });
        return { ...primary, varPrioStr: list.join(', ') };
    };

    const validateGpuInline = async () => {
        if (!isGpu || !compileBtn) return { ok: true };
        const t0 = performance.now();
        compileBtn.disabled = true;
        compileBtn.textContent = 'Checking...';
        responseBox.style.color = '#fbbf24';
        responseBox.textContent = 'Validating OpenCL C99...';
        try {
            const rtype = rtypeInput.value.trim() || 'void';
            const url = `app://func?Call=gpu&CMD=compileInline&RType=${encodeURIComponent(rtype)}&Code=${encodeURIComponent(codeArea.value)}`;
            const res = await fetch(url);
            const parsed = JSON.parse((await res.text()).trim());
            timingEl.textContent = `⏱ ${(performance.now() - t0).toFixed(2)} ms`;
            if (parsed?.ok) {
                responseBox.style.color = '#4ade80';
                responseBox.textContent = parsed.message || 'OpenCL C99 Valid';
                return { ok: true };
            }
            responseBox.style.color = '#f87171';
            responseBox.textContent = parsed?.error || 'OpenCL C99 Error';
            return { ok: false, error: parsed?.error };
        } catch (err) {
            responseBox.style.color = '#f87171';
            responseBox.textContent = err.message;
            return { ok: false, error: err.message };
        } finally {
            compileBtn.disabled = false;
            compileBtn.textContent = 'Compile';
        }
    };
    const gpuCompileGuard = createCompileState(
        () => JSON.stringify({ rType: rtypeInput.value.trim() || 'void', code: codeArea.value }),
        validateGpuInline,
        (dirty) => {
            compileBtn?.classList.toggle('is-dirty', dirty);
        }
    );
    if (isGpu) {
        rtypeInput.addEventListener('input', () => gpuCompileGuard.syncDirtyUi());
        codeArea.addEventListener('input', () => gpuCompileGuard.syncDirtyUi());
        gpuCompileGuard.syncDirtyUi();
    }
    compileBtn?.addEventListener('click', () => gpuCompileGuard.ensureCompiled({ force: true }));

    const executeLine = async (signal = null) => {
        const runEpoch = signal?.runEpoch ?? getRunEpoch();
        const cycleId = signal?.cycleId ?? nextCycleId();
        const threadId = signal?.threadId || 'Manual';
        if (signal && isCycleStopped(cycleId, runEpoch)) return false;

        const workToken = beginWork(nodeId, cycleId);
        const t0 = performance.now();
        runBtn.disabled = true;
        runBtn.textContent = 'Running...';
        timingEl.textContent = `⏱ C#${cycleId} • Checking...`;

        try {
            const depCheck = await ensureNodesCompiledForCall({
                dimension: dim,
                targetKind: 'codeNode',
                excludeNodeId: nodeId
            });
            if (!depCheck.ok) {
                timingEl.textContent = `⏱ Compile Error`;
                responseBox.style.color = '#f87171';
                responseBox.textContent = depCheck.error;
                endWork(workToken);
                reportNodeError(nodeId, depCheck.error, signal);
                return false;
            }
            if (isGpu) {
                const selfCompile = await gpuCompileGuard.ensureCompiled();
                if (!selfCompile?.ok) {
                    timingEl.textContent = `⏱ Kernel Error`;
                    endWork(workToken);
                    reportNodeError(nodeId, selfCompile?.error || 'OpenCL C99 validation failed.', signal);
                    return false;
                }
            }

            timingEl.textContent = `⏱ C#${cycleId} • Executing...`;
            responseBox.style.color = '#fbbf24';
            responseBox.textContent = isGpu ? 'Uploading GPU vars & running kernel...' : `Running (${threadId})...`;

            const rtype = rtypeInput.value.trim() || 'void';
            const code = codeArea.value;
            let url = '';
            if (isGpu) {
                const gsz = signal?.gpuGrid?.globalSize || 1;
                const lsz = signal?.gpuGrid?.localSize || 0;
                url = `app://func?Call=gpu&CMD=runInline&RType=${encodeURIComponent(rtype)}&Code=${encodeURIComponent(code)}&Global=${gsz}&Local=${lsz}`;
            } else {
                const { spaceMode, addr, varPrioStr } = await resolveTargetSpaces(scopeInput.value);
                const imp = importInput.value.trim();
                const modPrio = prioInput?.value.trim() || '';
                const scopeVal = Math.max(0, parseInt(callerScopeInp?.value || '1', 10) || 0);
                url = `app://func?Call=lineExec&Space=${encodeURIComponent(spaceMode)}&LAdress=${encodeURIComponent(addr)}&ScopeId=${scopeVal}&VarPriority=${encodeURIComponent(varPrioStr)}&Priority=${encodeURIComponent(modPrio)}&RType=${encodeURIComponent(rtype)}&Import=${encodeURIComponent(imp)}&Code=${encodeURIComponent(code)}`;
            }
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
                responseBox.style.color = '#4ade80';
                responseBox.textContent = returnSnapshot !== '' ? returnSnapshot : 'Done';
                if (isGpu) fetchVarSpaces();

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
            responseBox.textContent = text;
            logToConsole(`Inline #${lineNodeCounter}: ${text}`, true);
            endWork(workToken);
            reportNodeError(nodeId, text || 'Inline code failed', signal);
            return false;
        } catch (err) {
            timingEl.textContent = `⏱ Failed in ${(performance.now() - t0).toFixed(2)} ms`;
            responseBox.style.color = '#f87171';
            responseBox.textContent = `Error: ${err.message}`;
            logToConsole(`Inline #${lineNodeCounter} Error: ${err.message}`, true);
            endWork(workToken);
            reportNodeError(nodeId, err.message, signal);
            return false;
        } finally {
            endWork(workToken);
            runBtn.disabled = false;
            runBtn.textContent = 'Run';
        }
    };

    runBtn.addEventListener('click', () => executeLine());

    registerNode(nodeId, nodeEl, {
        getData: () => ({
            nodeType: 'lineInstruction',
            dimension: dim,
            scope: scopeInput.value.trim() || defaultScope,
            scopeId: Math.max(0, parseInt(callerScopeInp?.value || '1', 10) || 0),
            rType: rtypeInput.value.trim() || 'void',
            imports: importInput.value.trim(),
            priority: prioInput?.value.trim() || '',
            code: codeArea.value,
            returnValue: returnSnapshot
        }),
        getPinValue: (pinName) => (pinName === 'return_out' ? returnSnapshot : undefined),
        onSignal: async (_pinName, signal) => {
            await executeLine(signal);
        }
    });

    nodeEl.querySelector('.btn-remove').addEventListener('click', () => {
        unsubScope();
        ideCtrl.destroy();
        unsubSpaces();
        unregisterNode(nodeId);
        nodeEl.remove();
    });

    updateTitleAndScopeBadge();
    return { element: nodeEl, index: lineNodeCounter, syncEditor: ideCtrl.syncEditorVisuals };
}
