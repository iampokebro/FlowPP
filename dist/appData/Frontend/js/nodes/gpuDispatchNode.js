import { generateNodeId, registerNode, unregisterNode } from '../getID.js';
import {
    beginWork,
    emitSignal,
    endWork,
    isCycleStopped,
    readInputPinValue
} from '../flowEngine.js';

let dispatchCounter = 0;

export function buildGpuDispatchNode({ globalSize = 256, localSize = 0 } = {}) {
    dispatchCounter++;
    let curGlobal = Math.max(1, parseInt(globalSize, 10) || 256);
    let curLocal = Math.max(0, parseInt(localSize, 10) || 0);

    const nodeEl = document.createElement('div');
    const nodeId = generateNodeId('gpudisp');
    nodeEl.className = 'bp-node flow-node gpu-dim-node gpu-dispatch-node';
    nodeEl.dataset.nodeId = nodeId;
    nodeEl.dataset.dimension = 'gpu';

    nodeEl.innerHTML = `
        <div class="bp-header">
            <div class="bp-title">
                <span class="wire-pin wire-pin--signal wire-in"
                      data-pin="in"
                      data-pin-kind="signal"
                      data-pin-name="exec_in"
                      title="Input Signal (Launches NDRange Grid)"></span>
                <span class="exec-pin"></span>
                <span>GPU Dispatch #${dispatchCounter}</span>
                <span class="ws-dim-badge is-gpu">NDRange</span>
            </div>
            <div class="lspace-header-actions">
                <div class="bp-socket-stack">
                    <div class="bp-socket-row">
                        <span class="socket-label socket-label--sig">Grid Out</span>
                        <span class="wire-pin wire-pin--signal wire-pin--out wire-out"
                              data-pin="out"
                              data-pin-kind="signal"
                              data-pin-name="exec_out"
                              title="Runs downstream GPU kernel across Global Threads"></span>
                    </div>
                </div>
                <button type="button" class="btn-remove" title="Remove Node">×</button>
            </div>
        </div>
        <div class="bp-body var-body-compact">
            <div class="pin-row">
                <label class="pin-label">
                    <span class="pin-label-left"><span class="pin-dot"></span>Global Threads</span>
                    <span class="pin-type-badge">get_global_id(0)</span>
                </label>
                <div class="ifelse-pin-row">
                    <span class="wire-pin wire-pin--data wire-in"
                          data-pin="in"
                          data-pin-kind="data"
                          data-pin-name="global_in"
                          title="Optional Global Thread Count Input"></span>
                    <input type="number" class="lspace-input inp-disp-global" min="1" max="16777216" value="${curGlobal}">
                </div>
            </div>
            <div class="pin-row">
                <label class="pin-label">
                    <span class="pin-label-left"><span class="pin-dot"></span>Workgroup (Local Size)</span>
                    <span class="pin-type-badge">0 = auto</span>
                </label>
                <input type="number" class="lspace-input inp-disp-local" min="0" max="4096" value="${curLocal}">
            </div>
        </div>
        <div class="bp-footer">
            <div class="node-timing">⏱ Ready</div>
            <div class="response-box">Grid: ${curGlobal} work-items</div>
        </div>
    `;

    const globalInp = nodeEl.querySelector('.inp-disp-global');
    const localInp = nodeEl.querySelector('.inp-disp-local');
    const globalInPin = nodeEl.querySelector('.wire-pin[data-pin="in"][data-pin-name="global_in"]');
    const timingEl = nodeEl.querySelector('.node-timing');
    const responseBox = nodeEl.querySelector('.response-box');

    const syncUi = () => {
        curGlobal = Math.max(1, parseInt(globalInp.value, 10) || 1);
        curLocal = Math.max(0, parseInt(localInp.value, 10) || 0);
        responseBox.style.color = '#94a3b8';
        responseBox.textContent = `Grid: ${curGlobal} threads${curLocal > 0 ? ` (${curLocal}/grp)` : ' (auto grp)'}`;
    };

    globalInp.addEventListener('input', syncUi);
    localInp.addEventListener('input', syncUi);

    registerNode(nodeId, nodeEl, {
        getData: () => ({
            nodeType: 'gpuDispatch',
            dimension: 'gpu',
            globalSize: Math.max(1, parseInt(globalInp.value, 10) || 256),
            localSize: Math.max(0, parseInt(localInp.value, 10) || 0)
        }),
        onSignal: async (_pinName, signal) => {
            if (isCycleStopped(signal.cycleId, signal.runEpoch)) return;
            const cycleId = signal.cycleId;
            const workToken = beginWork(nodeId, cycleId);
            const t0 = performance.now();

            try {
                if (globalInPin?.dataset.connectedFromId) {
                    const wired = readInputPinValue(globalInPin, globalInp.value);
                    const n = parseInt(wired, 10);
                    if (Number.isFinite(n) && n >= 1) globalInp.value = String(n);
                }
                curGlobal = Math.max(1, parseInt(globalInp.value, 10) || 256);
                curLocal = Math.max(0, parseInt(localInp.value, 10) || 0);

                timingEl.textContent = `⏱ C#${cycleId} • ${(performance.now() - t0).toFixed(2)} ms`;
                responseBox.style.color = '#4ade80';
                responseBox.textContent = `Dispatched ${curGlobal} work-items`;

                endWork(workToken);
                await emitSignal(nodeId, 'exec_out', {
                    runEpoch: signal.runEpoch,
                    cycleId,
                    threadId: signal.threadId,
                    canvas: nodeEl._flowCanvas || signal.canvas,
                    active: true,
                    gpuGrid: { globalSize: curGlobal, localSize: curLocal },
                    portalId: signal.portalId,
                    resolveDimensionPortal: signal.resolveDimensionPortal,
                    isRemoteDimension: signal.isRemoteDimension
                });
            } finally {
                endWork(workToken);
            }
        }
    });

    nodeEl.querySelector('.btn-remove').addEventListener('click', () => {
        unregisterNode(nodeId);
        nodeEl.remove();
    });

    return { element: nodeEl, index: dispatchCounter, id: nodeId };
}
