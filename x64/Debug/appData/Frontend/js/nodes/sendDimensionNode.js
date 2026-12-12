import { generateNodeId, registerNode, unregisterNode } from '../getID.js';
import {
    beginWork,
    emitSignal,
    endWork,
    isCycleStopped,
    reportNodeError
} from '../flowEngine.js';
import {
    dispatchDimensionPinSignal,
    removeDimensionPortalPair,
    syncDimensionPortalPinCount
} from '../dimensionEngine.js';
import {
    clampDimPinCount,
    escAttr,
    formatDimLabel,
    MAX_DIM_PORTAL_PINS,
    normalizeDimKey,
    parseDimPinIndex,
    syncDimensionSignalRows
} from './dimensionCommon.js';

let sendDimCounter = 0;

export function buildSendDimensionNode({
    targetDimension = 'gpu',
    portalId = '',
    pinCount: initialPins = 1
} = {}) {
    sendDimCounter++;
    const lockedTargetDim = normalizeDimKey(targetDimension);
    const targetLabel = formatDimLabel(lockedTargetDim);
    const curPortalId = String(portalId || `dim_${Date.now().toString(36)}_${sendDimCounter}`).trim();
    let pinCount = clampDimPinCount(initialPins, 1);

    const nodeEl = document.createElement('div');
    const nodeId = generateNodeId('senddim');
    nodeEl.className = `bp-node call-node send-dimension-node is-target-${lockedTargetDim}`;
    nodeEl.dataset.nodeId = nodeId;

    nodeEl.innerHTML = `
        <div class="bp-header">
            <div class="bp-title">
                <span class="exec-pin"></span>
                <span>Send Dimension #${sendDimCounter}</span>
                <span class="ws-dim-badge is-${lockedTargetDim}" title="Dimension target is locked (${targetLabel} main)">🔒 ${escAttr(targetLabel)} · main</span>
            </div>
            <button type="button" class="btn-remove" title="Remove Node (Also Deletes Paired Get &amp; End Dimension)">×</button>
        </div>
        <div class="bp-body">
            <div class="dim-portal-toolbar">
                <span class="dim-portal-target-lbl">Target: ${escAttr(targetLabel)} / main (${curPortalId.slice(-6)})</span>
                <div class="dim-pin-controls">
                    <button type="button" class="btn-zoom btn-dim-pin-dec" title="Remove last signal pin">−</button>
                    <button type="button" class="btn-zoom btn-dim-pin-add" title="Add signal pin (auto-syncs Get &amp; End Dimension)">+ Add Pin</button>
                </div>
            </div>
            <div class="dim-signal-pin-list"></div>
        </div>
        <div class="bp-footer">
            <div class="node-timing">⏱ Ready</div>
            <div class="response-box">Linked to ${escAttr(targetLabel)}/main (${pinCount} sig pin${pinCount > 1 ? 's' : ''})</div>
        </div>
    `;

    const pinListEl = nodeEl.querySelector('.dim-signal-pin-list');
    const decBtn = nodeEl.querySelector('.btn-dim-pin-dec');
    const addBtn = nodeEl.querySelector('.btn-dim-pin-add');
    const timingEl = nodeEl.querySelector('.node-timing');
    const responseBox = nodeEl.querySelector('.response-box');

    const applyPinCount = async (nextCount, { syncRemote = false } = {}) => {
        pinCount = syncDimensionSignalRows({
            container: pinListEl,
            nodeEl,
            count: nextCount,
            hasIn: true,
            hasOut: true
        });
        if (decBtn) decBtn.disabled = pinCount <= 1;
        if (addBtn) addBtn.disabled = pinCount >= MAX_DIM_PORTAL_PINS;
        responseBox.style.color = '#94a3b8';
        responseBox.textContent = `Linked to ${targetLabel}/main (${pinCount} sig pin${pinCount > 1 ? 's' : ''})`;
        if (syncRemote) {
            window.dispatchEvent(new CustomEvent('flowpp:wires-changed'));
            await syncDimensionPortalPinCount({
                targetDimension: lockedTargetDim,
                portalId: curPortalId,
                pinCount
            });
        }
    };

    applyPinCount(pinCount, { syncRemote: false });

    addBtn?.addEventListener('click', () => {
        if (pinCount < MAX_DIM_PORTAL_PINS) applyPinCount(pinCount + 1, { syncRemote: true });
    });

    decBtn?.addEventListener('click', () => {
        if (pinCount > 1) applyPinCount(pinCount - 1, { syncRemote: true });
    });

    const handleUserDelete = async () => {
        await removeDimensionPortalPair({
            targetDimension: lockedTargetDim,
            portalId: curPortalId
        });
        unregisterNode(nodeId);
        nodeEl.remove();
    };

    registerNode(nodeId, nodeEl, {
        getData: () => ({
            nodeType: 'sendDimension',
            targetDimension: lockedTargetDim,
            portalId: curPortalId,
            pinCount
        }),
        onUserDelete: handleUserDelete,
        onSignal: async (pinName, signal) => {
            if (isCycleStopped(signal.cycleId, signal.runEpoch)) return;
            const cycleId = signal.cycleId;
            const runEpoch = signal.runEpoch;
            const pinIndex = parseDimPinIndex(pinName, 1);
            const workToken = beginWork(nodeId, cycleId);
            const t0 = performance.now();

            try {
                responseBox.style.color = '#fbbf24';
                responseBox.textContent = `Jumping Pin ${pinIndex} → ${targetLabel}/main...`;

                const res = await dispatchDimensionPinSignal({
                    targetDimension: lockedTargetDim,
                    portalId: curPortalId,
                    pinIndex,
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

                const outIndex = clampDimPinCount(res.returnPinIndex || pinIndex, pinIndex);
                responseBox.style.color = '#4ade80';
                responseBox.textContent = `← ${targetLabel}/main Pin ${outIndex} ok`;

                endWork(workToken);
                await emitSignal(nodeId, `sig_out_${outIndex}`, {
                    runEpoch,
                    cycleId,
                    threadId: signal.threadId,
                    canvas: nodeEl._flowCanvas || signal?.canvas,
                    active: true,
                    portalId: signal?.portalId,
                    resolveDimensionPortal: signal?.resolveDimensionPortal,
                    isRemoteDimension: signal?.isRemoteDimension
                });
            } catch (err) {
                responseBox.style.color = '#f87171';
                responseBox.textContent = err?.message || 'Send Dimension error';
                endWork(workToken);
                reportNodeError(nodeId, err?.message || 'Send Dimension error', signal);
            } finally {
                endWork(workToken);
            }
        }
    });

    nodeEl.querySelector('.btn-remove')?.addEventListener('click', handleUserDelete);

    return { element: nodeEl, index: sendDimCounter, id: nodeId };
}
