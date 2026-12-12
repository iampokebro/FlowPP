import { generateNodeId, registerNode, unregisterNode } from '../getID.js';
import {
    beginWork,
    emitSignal,
    endWork,
    isCycleStopped,
    readInputPinValue,
    reportNodeError
} from '../flowEngine.js';
import {
    dispatchDimensionSignal,
    pickAndRelinkPortalTarget,
    removePortalPairForNode
} from '../dimensionEngine.js';

let sendSigCounter = 0;

function esc(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
}

export function buildSendSignalNode({ targetWorkspace = '', portalId = '', payload = '', dimension = 'coding' } = {}) {
    sendSigCounter++;
    const dim = String(dimension || '').trim().toLowerCase() === 'gpu' ? 'gpu' : 'coding';
    const isGpu = dim === 'gpu';
    let curTarget = String(targetWorkspace || '').trim();
    const curPortalId = String(portalId || `p_${Date.now().toString(36)}_${sendSigCounter}`).trim();

    const nodeEl = document.createElement('div');
    const nodeId = generateNodeId('sendsig');
    nodeEl.className = `bp-node call-node send-signal-node${isGpu ? ' gpu-dim-node' : ''}`;
    nodeEl.dataset.nodeId = nodeId;
    nodeEl.dataset.dimension = dim;

    nodeEl.innerHTML = `
        <div class="bp-header">
            <div class="bp-title">
                <span class="wire-pin wire-pin--signal wire-in"
                      data-pin="in"
                      data-pin-kind="signal"
                      data-pin-name="exec_in"
                      title="Input Run Signal (Jumps to Target Workspace)"></span>
                <span class="exec-pin"></span>
                <span>Send Signal #${sendSigCounter}</span>
            </div>
            <div class="lspace-header-actions">
                <div class="bp-socket-stack">
                    <div class="bp-socket-row">
                        <span class="socket-label socket-label--sig">Signal</span>
                        <span class="wire-pin wire-pin--signal wire-pin--out wire-out"
                              data-pin="out"
                              data-pin-kind="signal"
                              data-pin-name="exec_out"
                              title="Continues After End Signal Returns"></span>
                    </div>
                    <div class="bp-socket-row">
                        <span class="socket-label socket-label--data">Return</span>
                        <span class="wire-pin wire-pin--data wire-pin--out wire-out"
                              data-pin="out"
                              data-pin-kind="data"
                              data-pin-name="return_out"
                              title="Automatic Return Value from End Signal"></span>
                    </div>
                </div>
                <button type="button" class="btn-remove" title="Remove Node (Also Deletes Paired Get &amp; End Signal)">×</button>
            </div>
        </div>
        <div class="bp-body">
            <div class="pin-row">
                <label class="pin-label">
                    <span class="pin-label-left"><span class="pin-dot"></span>Target Workspace</span>
                    <span class="pin-type-badge inp-portal-tag">${esc(curPortalId.slice(-6))}</span>
                </label>
                <button type="button" class="btn-search-trigger ws-dim-btn-pick" title="Search another target workspace">
                    <span class="send-target-label">${esc(curTarget || 'Select Workspace...')}</span>
                    <span style="opacity:0.7;">⌕</span>
                </button>
            </div>
            <div class="pin-row">
                <label class="pin-label">
                    <span class="pin-label-left"><span class="pin-dot"></span>Send Value</span>
                    <span class="pin-type-badge">optional</span>
                </label>
                <div class="ifelse-pin-row">
                    <span class="wire-pin wire-pin--data wire-in"
                          data-pin="in"
                          data-pin-kind="data"
                          data-pin-name="data_in"
                          title="Value Sent to Get Signal"></span>
                    <input type="text" class="inp-dim-payload" value="${esc(payload)}" placeholder="Value (or wire data pin)...">
                </div>
            </div>
        </div>
        <div class="bp-footer">
            <div class="node-timing">⏱ Ready</div>
            <div class="response-box">Linked to ${esc(curTarget || '(none)')}</div>
        </div>
    `;

    const pickBtn = nodeEl.querySelector('.ws-dim-btn-pick');
    const targetLbl = nodeEl.querySelector('.send-target-label');
    const payloadInp = nodeEl.querySelector('.inp-dim-payload');
    const dataInPin = nodeEl.querySelector('.wire-pin[data-pin="in"][data-pin-name="data_in"]');
    const retOutPin = nodeEl.querySelector('.wire-pin[data-pin="out"][data-pin-name="return_out"]');
    const timingEl = nodeEl.querySelector('.node-timing');
    const responseBox = nodeEl.querySelector('.response-box');

    let returnSnapshot = '';

    pickBtn.addEventListener('click', async () => {
        const nextTarget = await pickAndRelinkPortalTarget({
            oldTarget: curTarget,
            portalId: curPortalId
        });
        if (nextTarget) {
            curTarget = nextTarget;
            targetLbl.textContent = curTarget;
            responseBox.style.color = '#94a3b8';
            responseBox.textContent = `Linked to ${curTarget}`;
        }
    });

    const handleUserDelete = async () => {
        if (curTarget) {
            await removePortalPairForNode({ targetWorkspace: curTarget, portalId: curPortalId });
        }
        unregisterNode(nodeId);
        nodeEl.remove();
    };

    registerNode(nodeId, nodeEl, {
        getData: () => ({
            nodeType: 'sendSignal',
            dimension: dim,
            isGpu,
            targetWorkspace: curTarget,
            portalId: curPortalId,
            payload: payloadInp.value,
            returnSnapshot
        }),
        getPinValue: (pinName) => {
            if (pinName === 'return_out') return returnSnapshot;
            return undefined;
        },
        onUserDelete: handleUserDelete,
        onSignal: async (_pinName, signal) => {
            if (isCycleStopped(signal.cycleId, signal.runEpoch)) return;
            const cycleId = signal.cycleId;
            const runEpoch = signal.runEpoch;
            const workToken = beginWork(nodeId, cycleId);
            const t0 = performance.now();

            try {
                const rawPayload = dataInPin?.dataset.connectedFromId
                    ? readInputPinValue(dataInPin, payloadInp.value)
                    : (payloadInp.value !== '' ? payloadInp.value : (signal.value ?? ''));

                if (dataInPin?.dataset.connectedFromId) {
                    payloadInp.value = String(rawPayload ?? '');
                }

                responseBox.style.color = '#fbbf24';
                responseBox.textContent = `Jumping to ${curTarget}...`;

                const res = await dispatchDimensionSignal({
                    targetWorkspace: curTarget,
                    portalId: curPortalId,
                    payload: rawPayload,
                    sourceNodeId: nodeId,
                    signal
                });

                const elapsed = (performance.now() - t0).toFixed(2);
                timingEl.textContent = `⏱ C#${cycleId} • ${elapsed} ms`;

                if (!res?.ok) {
                    responseBox.style.color = '#f87171';
                    responseBox.textContent = res?.error || 'Dimension jump failed';
                    endWork(workToken);
                    reportNodeError(nodeId, res?.error || 'Dimension jump failed', signal);
                    return;
                }

                returnSnapshot = res.returnValue !== undefined ? String(res.returnValue) : '';
                if (retOutPin) retOutPin.dataset.storedValue = returnSnapshot;
                if (signal?.returnCollector) {
                    signal.returnCollector.hasValue = true;
                    signal.returnCollector.value = returnSnapshot;
                }

                responseBox.style.color = '#4ade80';
                responseBox.textContent = `← ${curTarget}: ${returnSnapshot !== '' ? returnSnapshot : '(done)'}`;

                endWork(workToken);
                await emitSignal(nodeId, 'exec_out', {
                    runEpoch,
                    cycleId,
                    threadId: signal.threadId,
                    canvas: nodeEl._flowCanvas || signal?.canvas,
                    active: true,
                    value: returnSnapshot,
                    portalId: signal?.portalId,
                    resolveDimensionPortal: signal?.resolveDimensionPortal,
                    returnCollector: signal?.returnCollector,
                    isRemoteDimension: signal?.isRemoteDimension
                });
            } catch (err) {
                responseBox.style.color = '#f87171';
                responseBox.textContent = err?.message || 'Error';
                endWork(workToken);
                reportNodeError(nodeId, err?.message || 'Send Signal error', signal);
            } finally {
                endWork(workToken);
            }
        }
    });

    nodeEl.querySelector('.btn-remove').addEventListener('click', handleUserDelete);

    return { element: nodeEl, index: sendSigCounter, id: nodeId };
}
