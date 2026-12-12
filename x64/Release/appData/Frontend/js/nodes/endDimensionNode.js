import { generateNodeId, registerNode } from '../getID.js';
import { beginWork, emitSignal, endWork, isCycleStopped } from '../flowEngine.js';
import {
    clampDimPinCount,
    escAttr,
    formatDimLabel,
    normalizeDimKey,
    parseDimPinIndex,
    syncDimensionSignalRows
} from './dimensionCommon.js';

let endDimCounter = 0;

export function buildEndDimensionNode({
    portalId = '',
    fromDimension = 'coding',
    targetDimension = 'gpu',
    pinCount: initialPins = 1
} = {}) {
    endDimCounter++;
    const lockedFrom = normalizeDimKey(fromDimension);
    const lockedTarget = normalizeDimKey(targetDimension);
    const fromLabel = formatDimLabel(lockedFrom);
    let pinCount = clampDimPinCount(initialPins, 1);

    const nodeEl = document.createElement('div');
    const nodeId = generateNodeId('enddim');
    nodeEl.className = `bp-node flow-node end-dimension-node is-from-${lockedFrom}`;
    nodeEl.dataset.nodeId = nodeId;
    nodeEl.dataset.lockedPortal = '1';

    nodeEl.innerHTML = `
        <div class="bp-header">
            <div class="bp-title">
                <span class="exec-pin"></span>
                <span>End Dimension #${endDimCounter}</span>
                <span class="ws-dim-badge is-${lockedFrom}" title="Locked dimension connector — cannot change or delete manually">🔒 To ${escAttr(fromLabel)}</span>
            </div>
        </div>
        <div class="bp-body var-body-compact">
            <div class="dim-portal-toolbar dim-portal-toolbar--readonly">
                <span class="dim-portal-target-lbl">Portal ${escAttr(portalId ? portalId.slice(-6) : 'auto')} • Return Signal</span>
                <span class="pin-type-badge dim-pincount-badge">${pinCount} Pins</span>
            </div>
            <div class="dim-signal-pin-list"></div>
        </div>
        <div class="bp-footer">
            <div class="node-timing">⏱ Ready</div>
            <div class="response-box">Waiting for Get Dimension branch...</div>
        </div>
    `;

    const pinListEl = nodeEl.querySelector('.dim-signal-pin-list');
    const countBadgeEl = nodeEl.querySelector('.dim-pincount-badge');
    const timingEl = nodeEl.querySelector('.node-timing');
    const responseBox = nodeEl.querySelector('.response-box');

    const syncPinCount = (nextCount) => {
        pinCount = syncDimensionSignalRows({
            container: pinListEl,
            nodeEl,
            count: nextCount,
            hasIn: true,
            hasOut: true
        });
        if (countBadgeEl) countBadgeEl.textContent = `${pinCount} Pins`;
    };

    syncPinCount(pinCount);

    registerNode(nodeId, nodeEl, {
        getData: () => ({
            nodeType: 'endDimension',
            portalId,
            fromDimension: lockedFrom,
            targetDimension: lockedTarget,
            pinCount
        }),
        syncPinCount,
        onSignal: async (pinName, signal) => {
            if (isCycleStopped(signal.cycleId, signal.runEpoch)) return;
            const cycleId = signal.cycleId;
            const pinIndex = parseDimPinIndex(pinName, 1);
            const workToken = beginWork(nodeId, cycleId);
            const t0 = performance.now();

            try {
                if (typeof signal?.resolveDimensionPortal === 'function') {
                    signal.resolveDimensionPortal(portalId, pinIndex);
                }

                const elapsed = (performance.now() - t0).toFixed(2);
                timingEl.textContent = `⏱ C#${cycleId} • ${elapsed} ms`;
                responseBox.style.color = '#4ade80';
                responseBox.textContent = `Sent back Pin ${pinIndex} → ${fromLabel}`;

                endWork(workToken);
                await emitSignal(nodeId, `sig_out_${pinIndex}`, {
                    runEpoch: signal.runEpoch,
                    cycleId: signal.cycleId,
                    threadId: signal.threadId,
                    canvas: nodeEl._flowCanvas || signal.canvas,
                    active: true,
                    portalId: signal.portalId,
                    resolveDimensionPortal: signal.resolveDimensionPortal,
                    isRemoteDimension: signal.isRemoteDimension
                });
            } finally {
                endWork(workToken);
            }
        }
    });

    return { element: nodeEl, id: nodeId };
}
