import { generateNodeId, registerNode, unregisterNode } from '../getID.js';
import {
    emitSignal,
    getActiveWorkCount,
    subscribeActivity,
    waitUntilAllIdle
} from '../flowEngine.js';

let waitIdleCounter = 0;

export function buildWaitIdleNode() {
    waitIdleCounter++;
    const nodeEl = document.createElement('div');
    const nodeId = generateNodeId('waitidle');
    nodeEl.className = 'bp-node flow-node wait-idle-node';
    nodeEl.dataset.nodeId = nodeId;

    nodeEl.innerHTML = `
        <div class="bp-header">
            <div class="bp-title">
                <span class="wire-pin wire-pin--signal wire-in"
                      data-pin="in"
                      data-pin-kind="signal"
                      data-pin-name="exec_in"
                      title="Input Signal"></span>
                <span class="exec-pin"></span>
                <span>Wait Idle #${waitIdleCounter}</span>
            </div>
            <div class="lspace-header-actions">
                <div class="bp-socket-stack">
                    <div class="bp-socket-row">
                        <span class="socket-label socket-label--sig">Sig</span>
                        <span class="wire-pin wire-pin--signal wire-pin--out wire-out"
                              data-pin="out"
                              data-pin-kind="signal"
                              data-pin-name="exec_out"
                              title="Emits When All Running Nodes Are Idle"></span>
                    </div>
                </div>
                <button type="button" class="btn-remove" title="Remove Node">×</button>
            </div>
        </div>
        <div class="bp-body var-body-compact">
            <div class="var-status-bar">
                <span class="node-timing">⏱ Ready</span>
                <span class="var-status-msg wait-idle-status">Active: ${getActiveWorkCount()}</span>
            </div>
        </div>
    `;

    const timingEl = nodeEl.querySelector('.node-timing');
    const statusEl = nodeEl.querySelector('.wait-idle-status');

    const unsubActivity = subscribeActivity((count) => {
        if (!statusEl.dataset.lockedState) {
            statusEl.style.color = count > 0 ? '#fbbf24' : '#94a3b8';
            statusEl.textContent = count > 0 ? `Busy nodes: ${count}` : 'All nodes idle';
        }
    });

    registerNode(nodeId, nodeEl, {
        getData: () => ({
            nodeType: 'waitIdle',
            activeNodes: getActiveWorkCount(nodeId)
        }),
        onSignal: async (_pinName, signal) => {
            const t0 = performance.now();
            const busyCount = getActiveWorkCount(nodeId);
            if (busyCount > 0) {
                statusEl.dataset.lockedState = 'waiting';
                statusEl.style.color = '#fbbf24';
                statusEl.textContent = `Waiting (${busyCount} working)...`;
            }

            const outcome = await waitUntilAllIdle({
                excludeNodeId: nodeId,
                runToken: signal.runEpoch
            });

            delete statusEl.dataset.lockedState;
            const elapsed = (performance.now() - t0).toFixed(2);
            timingEl.textContent = `⏱ C#${signal.cycleId} • ${elapsed} ms`;

            if (outcome === 'halted') {
                statusEl.style.color = '#f87171';
                statusEl.textContent = 'Halted';
                return;
            }

            statusEl.style.color = '#4ade80';
            statusEl.textContent = 'All stopped → Output sent';
            await emitSignal(nodeId, 'exec_out', {
                cycleId: signal.cycleId,
                threadId: signal.threadId,
                runEpoch: signal.runEpoch,
                canvas: nodeEl._flowCanvas || signal.canvas,
                active: true,
                returnCollector: signal.returnCollector,
                isRemoteDimension: signal.isRemoteDimension
            });
        }
    });

    nodeEl.querySelector('.btn-remove').addEventListener('click', () => {
        unsubActivity();
        unregisterNode(nodeId);
        nodeEl.remove();
    });

    return { element: nodeEl, index: waitIdleCounter, id: nodeId };
}
