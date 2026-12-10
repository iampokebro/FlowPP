import { escapeHtml, buildIdeEditorMarkup, attachIdeEditorBehavior } from './ideEditor.js';
import { getCachedVarSpaces, fetchVarSpaces, subscribeVarSpaces } from '../varSpaceRegistry.js';
import { bindHeaderScopeInput, getGlobalScope, attachSpacePriorityPicker, parseSpacePriorityList, resolvePrimarySpaceAddress } from '../scopeRegistry.js';
import { generateNodeId, registerNode, unregisterNode } from '../getID.js';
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

export function buildLineNode() {
    lineNodeCounter++;
    const nodeEl = document.createElement('div');
    const nodeId = generateNodeId('line');
    nodeEl.className = 'bp-node init-node line-inst-node';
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
                <span class="line-node-title"><span class="node-type-tag">Inline</span> #${lineNodeCounter}</span>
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
                        <span class="pin-label-left"><span class="pin-dot"></span>Scope (Space Priority)</span>
                        <span class="pin-type-badge line-scope-badge">global</span>
                    </label>
                    <div class="param-wire-row sfunc-search-wrap">
                        <span class="wire-pin wire-pin--data wire-in"
                              data-pin="in"
                              data-pin-kind="data"
                              data-pin-name="space_in"
                              title="Connect LocalSpace / Global"></span>
                        <input type="text" class="inp-line-scope" value="Global" placeholder="Global or Local1, Local2..." autocomplete="off">
                        <div class="sfunc-dropdown line-scope-dropdown hidden"></div>
                    </div>
                </div>
                <div class="pin-row">
                    <label class="pin-label"><span class="pin-label-left"><span class="pin-dot"></span>Return Type</span></label>
                    <input type="text" class="inp-line-rtype" value="int" placeholder="int / double / string / void">
                </div>
                <div class="pin-row line-import-col">
                    <label class="pin-label"><span class="pin-label-left"><span class="pin-dot"></span>Import (#include / $group)</span></label>
                    <input type="text" class="inp-line-import" placeholder="cmath, $mygroup">
                </div>
                <div class="pin-row line-import-col">
                    <input type="text" class="inp-priority-mini inp-line-priority" placeholder="Module Priority (optional, e.g. ModB, ModA)">
                </div>
            </div>
            <div class="pin-row ide-code-section">
                <label class="pin-label">
                    <span class="pin-label-left"><span class="pin-dot"></span>Inline Code (C++ / return / $var / !fn)</span>
                    <span class="pin-type-badge">Compiles & Executes Live</span>
                </label>
                ${buildIdeEditorMarkup({
                    placeholder: '// return 2 + 2;\n// or: int k = $R; return k + 1;\n// or: return !myCustomFn(10);',
                    statusLabel: 'Inline C++ JIT • Alt+F Fullscreen'
                })}
            </div>
        </div>
        <div class="bp-footer init-footer">
            <div class="init-footer-actions">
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
    const runBtn = nodeEl.querySelector('.btn-run');
    const timingEl = nodeEl.querySelector('.node-timing');
    const responseBox = nodeEl.querySelector('.response-box');

    const ideCtrl = attachIdeEditorBehavior(nodeEl);
    const unsubScope = bindHeaderScopeInput(callerScopeInp);
    let returnSnapshot = '';

    const updateTitleAndScopeBadge = () => {
        const list = parseSpacePriorityList(scopeInput.value);
        if (list.length > 1) {
            scopeBadge.textContent = `${list.length} spaces`;
        } else {
            const first = list[0];
            const match = getCachedVarSpaces().find(s => s.Name === first);
            scopeBadge.textContent = match ? (match.Global ? 'global' : 'local') : (first === 'Global' ? 'global' : 'local');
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
            const wiredScope = readInputPinValue(spaceInPin, '').trim();
            if (wiredScope) {
                const rest = list.filter(s => s !== wiredScope);
                list = [wiredScope, ...rest];
                scopeInput.value = list.join(', ');
                updateTitleAndScopeBadge();
            }
        }
        const primary = await resolvePrimarySpaceAddress(list, { fetchVarSpaces, getCachedVarSpaces });
        return { ...primary, varPrioStr: list.join(', ') };
    };

    const executeLine = async (signal = null) => {
        const runEpoch = signal?.runEpoch ?? getRunEpoch();
        const cycleId = signal?.cycleId ?? nextCycleId();
        const threadId = signal?.threadId || 'Manual';
        if (signal && isCycleStopped(cycleId, runEpoch)) return false;

        const workToken = beginWork(nodeId, cycleId);
        const t0 = performance.now();
        runBtn.disabled = true;
        runBtn.textContent = 'Running...';
        timingEl.textContent = `⏱ C#${cycleId} • Executing...`;
        responseBox.style.color = '#fbbf24';
        responseBox.textContent = `Running (${threadId})...`;

        try {
            const { spaceMode, addr, varPrioStr } = await resolveTargetSpaces(scopeInput.value);
            const rtype = rtypeInput.value.trim() || 'void';
            const imp = importInput.value.trim();
            const modPrio = prioInput?.value.trim() || '';
            const scopeVal = Math.max(0, parseInt(callerScopeInp?.value || '1', 10) || 0);
            const code = codeArea.value;

            const url = `app://func?Call=lineExec&Space=${encodeURIComponent(spaceMode)}&LAdress=${encodeURIComponent(addr)}&ScopeId=${scopeVal}&VarPriority=${encodeURIComponent(varPrioStr)}&Priority=${encodeURIComponent(modPrio)}&RType=${encodeURIComponent(rtype)}&Import=${encodeURIComponent(imp)}&Code=${encodeURIComponent(code)}`;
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
            scope: scopeInput.value.trim() || 'Global',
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
