import { generateNodeId, registerNode, unregisterNode } from '../getID.js';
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
import { logToConsole } from '../consoleDock.js';
import { fetchVarSpaces } from '../varSpaceRegistry.js';

function escapeHtml(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

export function buildFunctionCallNode(fnMeta, { dimension = '' } = {}) {
    const returnType = fnMeta.Type || 'void';
    const fnName = fnMeta.Name || 'Unnamed';
    const spaceName = fnMeta.__space || (fnMeta.__isCustomCodeFunc ? 'Custom' : 'Global');
    const resolvedDim = String(dimension || fnMeta.Workspace || 'coding').trim().toLowerCase() === 'gpu' ? 'gpu' : 'coding';
    const isGpu = resolvedDim === 'gpu';
    const params = Array.isArray(fnMeta.Parameter)
        ? fnMeta.Parameter.map((p, idx) => Array.isArray(p)
            ? { Type: p[0] || 'auto', Name: p[1] || `arg${idx}` }
            : p)
        : [];

    const nodeEl = document.createElement('div');
    const nodeId = generateNodeId('func');
    nodeEl.className = `bp-node exec-node${isGpu ? ' gpu-dim-node' : ''}`;
    nodeEl.dataset.nodeId = nodeId;
    nodeEl.dataset.dimension = resolvedDim;

    const paramsHTML = params.length === 0
        ? `<div class="no-params-msg">No input parameters</div>`
        : params.map((p, idx) => `
            <div class="pin-row">
                <label class="pin-label">
                    <span class="pin-label-left">
                        <span class="pin-dot"></span>
                        <span>${escapeHtml(p.Name || `arg${idx}`)}</span>
                    </span>
                    <span class="pin-type-badge">${escapeHtml(p.Type || 'auto')}</span>
                </label>
                <div class="param-wire-row">
                    <span class="wire-pin wire-pin--data wire-in"
                          data-pin="in"
                          data-pin-kind="data"
                          data-pin-name="arg_${idx}"
                          title="Connect Return Snapshot or Variable"></span>
                    <input type="text"
                           class="inp-param"
                           data-arg-index="${idx}"
                           data-ptype="${escapeHtml(p.Type || 'auto')}"
                           placeholder="Enter ${escapeHtml(p.Type || 'value')}...">
                </div>
            </div>
        `).join('');

    nodeEl.innerHTML = `
        <div class="bp-header">
            <div class="bp-title">
                <span class="wire-pin wire-pin--signal wire-in"
                      data-pin="in"
                      data-pin-kind="signal"
                      data-pin-name="exec_in"
                      title="Input Run Signal"></span>
                <span class="exec-pin"></span>
                <span><span class="node-type-tag">${escapeHtml(returnType)}</span> : ${escapeHtml(fnName)}</span>
                ${isGpu ? '<span class="ws-dim-badge is-gpu">GPU</span>' : ''}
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
                        <span class="socket-label socket-label--data func-return-badge">Return</span>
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
            ${paramsHTML}
        </div>
        <div class="bp-footer">
            <button type="button" class="btn-run">Run</button>
            <div class="node-timing">⏱ Ready</div>
            <div class="response-box">Idle.</div>
        </div>
    `;

    const runBtn = nodeEl.querySelector('.btn-run');
    const timingEl = nodeEl.querySelector('.node-timing');
    const responseBox = nodeEl.querySelector('.response-box');
    const returnBadge = nodeEl.querySelector('.func-return-badge');
    const returnOutPin = nodeEl.querySelector('.wire-pin[data-pin-name="return_out"]');
    let returnSnapshot = '';

    const executeCall = async (signal = null) => {
        const runEpoch = signal?.runEpoch ?? getRunEpoch();
        const cycleId = signal?.cycleId ?? nextCycleId();
        const threadId = signal?.threadId || 'Manual';
        if (signal && isCycleStopped(cycleId, runEpoch)) return false;

        const workToken = beginWork(nodeId, cycleId);
        const t0 = performance.now();

        try {
            if (fnMeta.__isCustomCodeFunc || fnMeta.CodeNode || spaceName === 'Custom') {
                const depCheck = await ensureNodesCompiledForCall({
                    dimension: resolvedDim,
                    targetKind: 'codeNode',
                    funcName: fnName,
                    codeNodeName: fnMeta.CodeNode || ''
                });
                if (signal && isCycleStopped(cycleId, runEpoch)) return false;
                if (!depCheck.ok) {
                    endWork(workToken);
                    timingEl.textContent = '⏱ Compile Error';
                    responseBox.style.color = '#f87171';
                    responseBox.textContent = depCheck.error;
                    reportNodeError(nodeId, depCheck.error, signal);
                    return false;
                }
            }

            const paramInputs = Array.from(nodeEl.querySelectorAll('.inp-param'));
            const paraValues = paramInputs.map((inp, idx) => {
                const argPin = nodeEl.querySelector(`.wire-pin[data-pin-name="arg_${idx}"]`);
                if (argPin?.dataset.connectedFromId) {
                    const wiredVal = readInputPinValue(argPin, inp.value.trim());
                    const strVal = String(wiredVal ?? '');
                    inp.value = strVal;
                    return strVal.trim();
                }
                return inp.value.trim();
            });
            const paraTypes = paramInputs.map(inp => inp.dataset.ptype);

            const paraString = `{${paraValues.join(', ')}}`;
            const typeString = `{${paraTypes.join(', ')}}`;

            responseBox.style.color = '#fbbf24';
            responseBox.textContent = isGpu ? `Running OpenCL (${threadId})...` : `Running (${threadId})...`;

            let url = '';
            if (isGpu) {
                const gsz = signal?.gpuGrid?.globalSize || 1;
                const lsz = signal?.gpuGrid?.localSize || 0;
                url = `app://func?Call=gpu&CMD=runBuiltin&FName=${encodeURIComponent(fnName)}&RType=${encodeURIComponent(returnType)}&para=${encodeURIComponent(paraString)}&Global=${gsz}&Local=${lsz}`;
            } else {
                const codeNodeParam = fnMeta.CodeNode ? `&CodeNode=${encodeURIComponent(fnMeta.CodeNode)}` : '';
                url = `app://func?Call=Func&Space=${encodeURIComponent(spaceName)}${codeNodeParam}&para=${encodeURIComponent(paraString)}&type=${encodeURIComponent(typeString)}&FName=${encodeURIComponent(fnName)}`;
            }
            const res = await fetch(url);
            const text = (await res.text()).trim();
            const elapsed = (performance.now() - t0).toFixed(2);
            if (signal && isCycleStopped(cycleId, runEpoch)) return false;

            timingEl.textContent = `⏱ C#${cycleId} • ${elapsed} ms`;
            const isExecErr = !res.ok || isBackendErrorText(text);
            if (!isExecErr) {
                fnMeta.Loaded = true;
                returnSnapshot = text;
                if (returnOutPin) returnOutPin.dataset.storedValue = returnSnapshot;
                returnBadge.textContent = returnSnapshot !== '' ? `Ret: ${returnSnapshot}` : 'Ret: void';

                responseBox.style.color = '#4ade80';
                responseBox.textContent = returnSnapshot !== '' ? returnSnapshot : '(void)';
                if (isGpu) {
                    await fetchVarSpaces();
                    window.dispatchEvent(new CustomEvent('flow-buffers-updated'));
                }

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
            responseBox.textContent = text || 'Failed';
            logToConsole(`${fnName}: ${text || 'Failed'}`, true);
            endWork(workToken);
            reportNodeError(nodeId, text || `${fnName} failed`, signal);
            return false;
        } catch (err) {
            timingEl.textContent = `⏱ Failed in ${(performance.now() - t0).toFixed(2)} ms`;
            responseBox.style.color = '#f87171';
            responseBox.textContent = `Error: ${err.message}`;
            logToConsole(`${fnName} Error: ${err.message}`, true);
            endWork(workToken);
            reportNodeError(nodeId, err.message, signal);
            return false;
        } finally {
            endWork(workToken);
        }
    };

    runBtn.addEventListener('click', () => executeCall());

    registerNode(nodeId, nodeEl, {
        getData: () => ({
            nodeType: 'funcCall',
            dimension: resolvedDim,
            fName: fnName,
            space: spaceName,
            codeNode: fnMeta.CodeNode || '',
            returnType,
            args: Array.from(nodeEl.querySelectorAll('.inp-param')).map(i => i.value),
            params: params.map(p => ({ Type: p.Type || 'auto', Name: p.Name || '' })),
            returnValue: returnSnapshot
        }),
        getPinValue: (pinName) => (pinName === 'return_out' ? returnSnapshot : undefined),
        onSignal: async (_pinName, signal) => {
            await executeCall(signal);
        }
    });

    nodeEl.querySelector('.btn-remove').addEventListener('click', () => {
        unregisterNode(nodeId);
        nodeEl.remove();
    });

    return nodeEl;
}
