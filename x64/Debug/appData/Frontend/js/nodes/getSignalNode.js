import { generateNodeId, registerNode } from '../getID.js';
import {
    beginWork,
    emitSignal,
    endWork
} from '../flowEngine.js';

let getSigCounter = 0;

function esc(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
}

export function buildGetSignalNode({ portalId = '', fromWorkspace = '' } = {}) {
    getSigCounter++;
    const nodeEl = document.createElement('div');
    const nodeId = generateNodeId('getsig');
    nodeEl.className = 'bp-node flow-node get-signal-node';
    nodeEl.dataset.nodeId = nodeId;
    nodeEl.dataset.lockedPortal = '1';

    nodeEl.innerHTML = `
        <div class="bp-header">
            <div class="bp-title">
                <span class="exec-pin"></span>
                <span>Get Signal #${getSigCounter}</span>
                <span class="pin-type-badge" title="Locked pair — delete paired Send Signal to remove">🔒 ${esc(fromWorkspace || 'Caller')}</span>
            </div>
            <div class="lspace-header-actions">
                <div class="bp-socket-stack">
                    <div class="bp-socket-row">
                        <span class="socket-label socket-label--sig">Sig</span>
                        <span class="wire-pin wire-pin--signal wire-pin--out wire-out"
                              data-pin="out"
                              data-pin-kind="signal"
                              data-pin-name="exec_out"
                              title="Start Branch Inside This Workspace"></span>
                    </div>
                    <div class="bp-socket-row">
                        <span class="socket-label socket-label--data">Val</span>
                        <span class="wire-pin wire-pin--data wire-pin--out wire-out"
                              data-pin="out"
                              data-pin-kind="data"
                              data-pin-name="val_out"
                              title="Value Received From Send Signal"></span>
                    </div>
                </div>
            </div>
        </div>
        <div class="bp-body var-body-compact">
            <div class="pin-row">
                <label class="pin-label">
                    <span class="pin-label-left"><span class="pin-dot"></span>Source Workspace</span>
                    <span class="pin-type-badge">${esc(portalId ? portalId.slice(-6) : 'auto')}</span>
                </label>
                <input type="text" class="inp-get-fromws" value="${esc(fromWorkspace)}" readonly>
            </div>
        </div>
        <div class="bp-footer">
            <div class="node-timing">⏱ Listening</div>
            <div class="response-box">Wire Sig → work → End Signal</div>
        </div>
    `;

    const valOutPin = nodeEl.querySelector('.wire-pin[data-pin="out"][data-pin-name="val_out"]');
    const timingEl = nodeEl.querySelector('.node-timing');
    const responseBox = nodeEl.querySelector('.response-box');

    let incomingSnapshot = '';
    let lastSentReturn = '';

    registerNode(nodeId, nodeEl, {
        getData: () => ({
            nodeType: 'getSignal',
            portalId,
            fromWorkspace,
            incomingSnapshot,
            lastSentReturn
        }),
        getPinValue: (pinName) => {
            if (pinName === 'val_out') return incomingSnapshot;
            return undefined;
        },
        onDimensionSignal: async ({ payload = '', fromWorkspace: callerWs = '', signal = {} }) => {
            const cycleId = signal.cycleId ?? 0;
            const t0 = performance.now();
            incomingSnapshot = payload !== undefined ? String(payload) : '';
            if (valOutPin) valOutPin.dataset.storedValue = incomingSnapshot;

            responseBox.style.color = '#fbbf24';
            responseBox.textContent = `Running from ${callerWs || fromWorkspace || 'caller'}...`;

            const branchCollector = { hasValue: false, value: undefined };
            let endSignalResult = { resolved: false, value: undefined };

            const workToken = beginWork(nodeId, cycleId);
            endWork(workToken);

            await emitSignal(nodeId, 'exec_out', {
                runEpoch: signal.runEpoch,
                cycleId: signal.cycleId,
                threadId: signal.threadId,
                canvas: nodeEl._flowCanvas || signal.canvas,
                active: true,
                value: incomingSnapshot,
                portalId,
                resolveDimensionPortal: (hitPortalId, val) => {
                    if (!hitPortalId || !portalId || hitPortalId === portalId) {
                        endSignalResult = { resolved: true, value: val };
                    }
                },
                returnCollector: branchCollector,
                isRemoteDimension: true
            });

            const retVal = endSignalResult.resolved
                ? endSignalResult.value
                : (branchCollector.hasValue ? branchCollector.value : incomingSnapshot);

            lastSentReturn = retVal !== undefined ? String(retVal) : '';
            const elapsed = (performance.now() - t0).toFixed(2);
            timingEl.textContent = `⏱ C#${cycleId} • ${elapsed} ms`;
            responseBox.style.color = '#4ade80';
            responseBox.textContent = `Returned: ${lastSentReturn !== '' ? lastSentReturn : '(done)'}`;
            return lastSentReturn;
        }
    });

    return { element: nodeEl, index: getSigCounter, id: nodeId };
}
