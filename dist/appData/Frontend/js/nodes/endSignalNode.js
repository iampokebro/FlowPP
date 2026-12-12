import { generateNodeId, registerNode } from '../getID.js';
import {
    beginWork,
    emitSignal,
    endWork,
    isCycleStopped,
    readInputPinValue
} from '../flowEngine.js';

let endSigCounter = 0;

function esc(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
}

export function buildEndSignalNode({ portalId = '', fromWorkspace = '', returnExpr = '' } = {}) {
    endSigCounter++;
    const nodeEl = document.createElement('div');
    const nodeId = generateNodeId('endsig');
    nodeEl.className = 'bp-node flow-node end-signal-node';
    nodeEl.dataset.nodeId = nodeId;
    nodeEl.dataset.lockedPortal = '1';

    nodeEl.innerHTML = `
        <div class="bp-header">
            <div class="bp-title">
                <span class="wire-pin wire-pin--signal wire-in"
                      data-pin="in"
                      data-pin-kind="signal"
                      data-pin-name="exec_in"
                      title="Input Signal (Return Back to Caller Workspace)"></span>
                <span class="exec-pin"></span>
                <span>End Signal #${endSigCounter}</span>
                <span class="pin-type-badge" title="Locked pair — delete paired Send Signal to remove">🔒 ${esc(fromWorkspace || 'Link')}</span>
            </div>
            <div class="lspace-header-actions">
                <div class="bp-socket-stack">
                    <div class="bp-socket-row">
                        <span class="socket-label socket-label--sig">Sig</span>
                        <span class="wire-pin wire-pin--signal wire-pin--out wire-out"
                              data-pin="out"
                              data-pin-kind="signal"
                              data-pin-name="exec_out"
                              title="Post-Return Output Signal"></span>
                    </div>
                    <div class="bp-socket-row">
                        <span class="socket-label socket-label--data">Return</span>
                        <span class="wire-pin wire-pin--data wire-pin--out wire-out"
                              data-pin="out"
                              data-pin-kind="data"
                              data-pin-name="return_out"
                              title="Return Value Snapshot Output"></span>
                    </div>
                </div>
            </div>
        </div>
        <div class="bp-body var-body-compact">
            <div class="pin-row">
                <label class="pin-label">
                    <span class="pin-label-left"><span class="pin-dot"></span>Return Value</span>
                    <span class="pin-type-badge">to caller</span>
                </label>
                <div class="ifelse-pin-row">
                    <span class="wire-pin wire-pin--data wire-in"
                          data-pin="in"
                          data-pin-kind="data"
                          data-pin-name="ret_in"
                          title="Connect return value (or type below)"></span>
                    <input type="text" class="inp-end-ret" value="${esc(returnExpr)}" placeholder="Auto branch return or value...">
                </div>
            </div>
        </div>
        <div class="bp-footer">
            <div class="node-timing">⏱ Ready</div>
            <div class="response-box">Waiting for Get Signal branch...</div>
        </div>
    `;

    const retInp = nodeEl.querySelector('.inp-end-ret');
    const retInPin = nodeEl.querySelector('.wire-pin[data-pin="in"][data-pin-name="ret_in"]');
    const retOutPin = nodeEl.querySelector('.wire-pin[data-pin="out"][data-pin-name="return_out"]');
    const timingEl = nodeEl.querySelector('.node-timing');
    const responseBox = nodeEl.querySelector('.response-box');

    let returnSnapshot = '';

    registerNode(nodeId, nodeEl, {
        getData: () => ({
            nodeType: 'endSignal',
            portalId,
            fromWorkspace,
            returnExpr: retInp.value,
            returnSnapshot
        }),
        getPinValue: (pinName) => {
            if (pinName === 'return_out') return returnSnapshot;
            return undefined;
        },
        onSignal: async (_pinName, signal) => {
            if (isCycleStopped(signal.cycleId, signal.runEpoch)) return;
            const cycleId = signal.cycleId;
            const workToken = beginWork(nodeId, cycleId);
            const t0 = performance.now();

            try {
                let rawRet;
                if (retInPin?.dataset.connectedFromId) {
                    rawRet = readInputPinValue(retInPin, retInp.value);
                    retInp.value = String(rawRet ?? '');
                } else if (retInp.value !== '') {
                    rawRet = retInp.value;
                } else if (signal?.returnCollector?.hasValue) {
                    rawRet = signal.returnCollector.value;
                } else {
                    rawRet = signal?.value ?? '';
                }

                returnSnapshot = rawRet !== undefined ? String(rawRet) : '';
                if (retOutPin) retOutPin.dataset.storedValue = returnSnapshot;

                if (typeof signal?.resolveDimensionPortal === 'function') {
                    signal.resolveDimensionPortal(portalId, returnSnapshot);
                }

                const elapsed = (performance.now() - t0).toFixed(2);
                timingEl.textContent = `⏱ C#${cycleId} • ${elapsed} ms`;
                responseBox.style.color = '#4ade80';
                responseBox.textContent = `Sent back: ${returnSnapshot !== '' ? returnSnapshot : '(pulse)'}`;

                endWork(workToken);
                await emitSignal(nodeId, 'exec_out', {
                    runEpoch: signal.runEpoch,
                    cycleId,
                    threadId: signal.threadId,
                    canvas: nodeEl._flowCanvas || signal.canvas,
                    active: true,
                    value: returnSnapshot,
                    portalId: signal.portalId,
                    resolveDimensionPortal: signal.resolveDimensionPortal,
                    returnCollector: signal.returnCollector,
                    isRemoteDimension: signal.isRemoteDimension
                });
            } finally {
                endWork(workToken);
            }
        }
    });

    return { element: nodeEl, id: nodeId };
}
