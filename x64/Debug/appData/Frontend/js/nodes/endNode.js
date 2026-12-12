import { generateNodeId, registerNode, unregisterNode } from '../getID.js';
import { emitSignal, haltProgram } from '../flowEngine.js';

let endCounter = 0;

export function buildEndNode() {
    endCounter++;
    const nodeEl = document.createElement('div');
    const nodeId = generateNodeId('end');
    nodeEl.className = 'bp-node flow-node end-node';
    nodeEl.dataset.nodeId = nodeId;
    nodeEl.dataset.lockedCore = '1';

    nodeEl.innerHTML = `
        <div class="bp-header">
            <div class="bp-title">
                <span class="wire-pin wire-pin--signal wire-in"
                      data-pin="in"
                      data-pin-kind="signal"
                      data-pin-name="exec_in"
                      title="Input Run Signal (Terminates Program & All Threads)"></span>
                <span class="exec-pin"></span>
                <span>End #${endCounter}</span>
            </div>
            <div class="lspace-header-actions">
                <div class="bp-socket-stack">
                    <div class="bp-socket-row">
                        <span class="socket-label socket-label--sig">Sig</span>
                        <span class="wire-pin wire-pin--signal wire-pin--out wire-out"
                              data-pin="out"
                              data-pin-kind="signal"
                              data-pin-name="exec_out"
                              title="Post-End Output Signal"></span>
                    </div>
                </div>
            </div>
        </div>
        <div class="bp-body var-body-compact">
            <div class="var-status-bar">
                <span class="node-timing">⏱ Ready</span>
                <span class="var-status-msg end-status-msg">Stops all threads on reach</span>
            </div>
        </div>
    `;

    const timingEl = nodeEl.querySelector('.node-timing');
    const statusEl = nodeEl.querySelector('.end-status-msg');
    let lastCycleId = 0;
    let lastThreadId = '';

    registerNode(nodeId, nodeEl, {
        getData: () => ({
            nodeType: 'end',
            lastCycleId,
            lastThreadId
        }),
        onSignal: async (_pinName, signal) => {
            const t0 = performance.now();
            lastCycleId = signal.cycleId;
            lastThreadId = signal.threadId || '';

            // Immediately terminate active Start loops and sibling running threads (unless running inside a remote Dimension call)
            if (!signal?.isRemoteDimension) {
                haltProgram(signal.cycleId, `Thread ${lastThreadId || 'Main'} hit End`);
            }

            statusEl.style.color = '#f87171';
            statusEl.textContent = `Ended by ${lastThreadId || 'Main'} (C#${signal.cycleId})`;

            // Send completion pulse out of End's output pin for post-end listeners
            await emitSignal(nodeId, 'exec_out', {
                cycleId: signal.cycleId,
                threadId: signal.threadId,
                runEpoch: signal.runEpoch,
                canvas: nodeEl._flowCanvas || signal.canvas,
                ended: true,
                postEnd: true,
                returnCollector: signal.returnCollector,
                isRemoteDimension: signal.isRemoteDimension
            });

            timingEl.textContent = `⏱ ${(performance.now() - t0).toFixed(2)} ms`;
        }
    });

    nodeEl.querySelector('.btn-remove')?.addEventListener('click', () => {
        unregisterNode(nodeId);
        nodeEl.remove();
    });

    return { element: nodeEl, index: endCounter, id: nodeId };
}
