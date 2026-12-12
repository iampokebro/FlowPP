import { generateNodeId, registerNode } from '../getID.js';
import { beginWork, emitSignal, endWork } from '../flowEngine.js';
import {
    clampDimPinCount,
    escAttr,
    formatDimLabel,
    normalizeDimKey,
    syncDimensionSignalRows
} from './dimensionCommon.js';

let getDimCounter = 0;

export function buildGetDimensionNode({
    portalId = '',
    fromDimension = 'coding',
    targetDimension = 'gpu',
    pinCount: initialPins = 1
} = {}) {
    getDimCounter++;
    const lockedFrom = normalizeDimKey(fromDimension);
    const lockedTarget = normalizeDimKey(targetDimension);
    const fromLabel = formatDimLabel(lockedFrom);
    let pinCount = clampDimPinCount(initialPins, 1);

    const nodeEl = document.createElement('div');
    const nodeId = generateNodeId('getdim');
    nodeEl.className = `bp-node flow-node get-dimension-node is-from-${lockedFrom}`;
    nodeEl.dataset.nodeId = nodeId;
    nodeEl.dataset.lockedPortal = '1';

    nodeEl.innerHTML = `
        <div class="bp-header">
            <div class="bp-title">
                <span class="exec-pin"></span>
                <span>Get Dimension #${getDimCounter}</span>
                <span class="ws-dim-badge is-${lockedFrom}" title="Locked dimension connector — cannot change or delete manually">🔒 From ${escAttr(fromLabel)}</span>
            </div>
        </div>
        <div class="bp-body var-body-compact">
            <div class="dim-portal-toolbar dim-portal-toolbar--readonly">
                <span class="dim-portal-target-lbl">Portal ${escAttr(portalId ? portalId.slice(-6) : 'auto')} • main only</span>
                <span class="pin-type-badge dim-pincount-badge">${pinCount} Out</span>
            </div>
            <div class="dim-signal-pin-list"></div>
        </div>
        <div class="bp-footer">
            <div class="node-timing">⏱ Listening</div>
            <div class="response-box">Wire Out → work → End Dimension</div>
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
            hasIn: false,
            hasOut: true
        });
        if (countBadgeEl) countBadgeEl.textContent = `${pinCount} Out`;
    };

    syncPinCount(pinCount);

    registerNode(nodeId, nodeEl, {
        getData: () => ({
            nodeType: 'getDimension',
            portalId,
            fromDimension: lockedFrom,
            targetDimension: lockedTarget,
            pinCount
        }),
        syncPinCount,
        onDimensionPinSignal: async ({ pinIndex = 1, fromDimension: callerDim = '', signal = {} }) => {
            const cycleId = signal.cycleId ?? 0;
            const t0 = performance.now();
            const safeIdx = Math.max(1, Math.min(pinCount, parseInt(pinIndex, 10) || 1));

            responseBox.style.color = '#fbbf24';
            responseBox.textContent = `Running Pin ${safeIdx} from ${formatDimLabel(callerDim || lockedFrom)}...`;

            let resolvedPinIndex = safeIdx;
            const workToken = beginWork(nodeId, cycleId);
            endWork(workToken);

            await emitSignal(nodeId, `sig_out_${safeIdx}`, {
                runEpoch: signal.runEpoch,
                cycleId: signal.cycleId,
                threadId: signal.threadId,
                canvas: nodeEl._flowCanvas || signal.canvas,
                active: true,
                portalId,
                resolveDimensionPortal: (hitPortalId, hitPinIndex) => {
                    if (!hitPortalId || !portalId || hitPortalId === portalId) {
                        resolvedPinIndex = clampDimPinCount(hitPinIndex || safeIdx, safeIdx);
                    }
                },
                isRemoteDimension: true
            });

            const elapsed = (performance.now() - t0).toFixed(2);
            timingEl.textContent = `⏱ C#${cycleId} • ${elapsed} ms`;
            responseBox.style.color = '#4ade80';
            responseBox.textContent = `Returned Pin ${resolvedPinIndex}`;
            return { returnPinIndex: resolvedPinIndex };
        }
    });

    return { element: nodeEl, index: getDimCounter, id: nodeId };
}
