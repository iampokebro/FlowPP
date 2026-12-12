import { generateNodeId, registerNode, unregisterNode } from '../getID.js';
import { emitSignal, isCycleStopped, nextThreadId } from '../flowEngine.js';

let threadNodeCounter = 0;

export function buildThreadNode({ threadCount: initialThreads = null } = {}) {
    threadNodeCounter++;
    const defaultThreads = Math.max(2, Number(navigator.hardwareConcurrency) || 4);
    let threadCount = Number.isFinite(Number(initialThreads)) && Number(initialThreads) >= 1
        ? Math.min(32, parseInt(initialThreads, 10))
        : defaultThreads;

    const nodeEl = document.createElement('div');
    const nodeId = generateNodeId('thread');
    nodeEl.className = 'bp-node flow-node thread-node';
    nodeEl.dataset.nodeId = nodeId;

    const createPinItem = (idx) => {
        const el = document.createElement('div');
        el.className = 'thread-pin-item';
        el.innerHTML = `
            <span class="thread-pin-label">Thread ${idx}</span>
            <span class="wire-pin wire-pin--signal wire-pin--out wire-out"
                  data-pin="out"
                  data-pin-kind="signal"
                  data-pin-name="thread_${idx}"
                  title="Thread ${idx} Signal Output"></span>
        `;
        return el;
    };

    const syncPinCount = (targetCount) => {
        const grid = nodeEl.querySelector('.thread-pin-grid');
        if (!grid) return;
        while (grid.children.length < targetCount) {
            grid.appendChild(createPinItem(grid.children.length));
        }
        while (grid.children.length > targetCount) {
            grid.lastElementChild.remove();
        }
    };

    nodeEl.innerHTML = `
        <div class="bp-header">
            <div class="bp-title">
                <span class="wire-pin wire-pin--signal wire-in"
                      data-pin="in"
                      data-pin-kind="signal"
                      data-pin-name="exec_in"
                      title="Input Flow Signal"></span>
                <span class="exec-pin"></span>
                <span>Thread Fork #${threadNodeCounter}</span>
                <span class="pin-type-badge thread-count-badge">${threadCount}T</span>
            </div>
            <button type="button" class="btn-remove" title="Remove Node">×</button>
        </div>
        <div class="bp-body start-body">
            <div class="thread-toolbar">
                <span class="lspace-label">Worker Lanes</span>
                <div class="thread-count-controls">
                    <button type="button" class="btn-zoom btn-thread-dec" title="Fewer Threads">−</button>
                    <button type="button" class="btn-zoom btn-thread-inc" title="More Threads">+</button>
                </div>
            </div>
            <div class="thread-pin-grid"></div>
            <div class="var-status-bar">
                <span class="node-timing">⏱ Ready</span>
                <span class="var-status-msg thread-status-msg">Same Cycle • Unique Thread</span>
            </div>
        </div>
    `;

    syncPinCount(threadCount);

    const badgeEl = nodeEl.querySelector('.thread-count-badge');
    const timingEl = nodeEl.querySelector('.node-timing');
    const statusEl = nodeEl.querySelector('.thread-status-msg');

    nodeEl.querySelector('.btn-thread-dec').addEventListener('click', () => {
        if (threadCount > 2) {
            threadCount--;
            badgeEl.textContent = `${threadCount}T`;
            syncPinCount(threadCount);
        }
    });

    nodeEl.querySelector('.btn-thread-inc').addEventListener('click', () => {
        if (threadCount < 32) {
            threadCount++;
            badgeEl.textContent = `${threadCount}T`;
            syncPinCount(threadCount);
        }
    });

    registerNode(nodeId, nodeEl, {
        getData: () => ({
            nodeType: 'threadFork',
            threadCount
        }),
        onSignal: async (_pinName, signal) => {
            if (isCycleStopped(signal.cycleId, signal.runEpoch)) return;
            const t0 = performance.now();
            const cycleId = signal.cycleId;
            statusEl.style.color = '#fbbf24';
            statusEl.textContent = `Forking Cycle #${cycleId} -> ${threadCount}T`;

            const tasks = [];
            for (let i = 0; i < threadCount; i++) {
                tasks.push(
                    emitSignal(nodeId, `thread_${i}`, {
                        runEpoch: signal.runEpoch,
                        cycleId,
                        canvas: nodeEl._flowCanvas || signal.canvas,
                        threadId: nextThreadId(signal.threadId, i),
                        laneIndex: i,
                        active: true,
                        returnCollector: signal.returnCollector,
                        isRemoteDimension: signal.isRemoteDimension
                    })
                );
            }

            await Promise.all(tasks);
            const elapsed = (performance.now() - t0).toFixed(2);
            timingEl.textContent = `⏱ Cycle #${cycleId} • ${elapsed} ms`;
            if (!isCycleStopped(cycleId, signal.runEpoch)) {
                statusEl.style.color = '#4ade80';
                statusEl.textContent = `Cycle #${cycleId} • ${threadCount} threads done`;
            }
        }
    });

    nodeEl.querySelector('.btn-remove').addEventListener('click', () => {
        unregisterNode(nodeId);
        nodeEl.remove();
    });

    return { element: nodeEl, index: threadNodeCounter, id: nodeId };
}
