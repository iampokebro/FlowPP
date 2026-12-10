import { generateNodeId, registerNode, unregisterNode } from '../getID.js';
import {
    beginNewProgramRun,
    emitSignal,
    getRunEpoch,
    isCycleStopped,
    nextCycleId,
    subscribeHalt
} from '../flowEngine.js';

let startCounter = 0;

export function buildStartNode() {
    startCounter++;
    const coreCount = Math.max(1, Number(navigator.hardwareConcurrency) || 4);
    const nodeEl = document.createElement('div');
    const nodeId = generateNodeId('start');
    nodeEl.className = 'bp-node flow-node start-node';
    nodeEl.dataset.nodeId = nodeId;

    const corePinsHtml = Array.from({ length: coreCount }, (_, idx) => `
        <div class="thread-pin-item">
            <span class="thread-pin-label">Core ${idx}</span>
            <span class="wire-pin wire-pin--signal wire-pin--out wire-out"
                  data-pin="out"
                  data-pin-kind="signal"
                  data-pin-name="thread_${idx}"
                  title="Thread ${idx} Signal Output"></span>
        </div>
    `).join('');

    nodeEl.innerHTML = `
        <div class="bp-header">
            <div class="bp-title">
                <span class="wire-pin wire-pin--signal wire-in"
                      data-pin="in"
                      data-pin-kind="signal"
                      data-pin-name="exec_in"
                      title="Input Signal (Trigger Start)"></span>
                <span class="exec-pin"></span>
                <span>Start #${startCounter}</span>
                <span class="pin-type-badge">${coreCount} Cores</span>
            </div>
            <button type="button" class="btn-remove" title="Remove Node">×</button>
        </div>
        <div class="bp-body start-body">
            <div class="thread-pin-grid">
                ${corePinsHtml}
            </div>
        </div>
        <div class="bp-footer">
            <div class="flow-controls-row">
                <label class="flow-check-label">
                    <input type="checkbox" class="chk-continuous" checked>
                    <span>Continuous</span>
                </label>
                <button type="button" class="btn-run btn-start-exec">Start</button>
            </div>
            <div class="node-timing">⏱ Ready</div>
            <div class="response-box">Idle • ${coreCount} hardware threads</div>
        </div>
    `;

    const contChk = nodeEl.querySelector('.chk-continuous');
    const startBtn = nodeEl.querySelector('.btn-start-exec');
    const timingEl = nodeEl.querySelector('.node-timing');
    const responseBox = nodeEl.querySelector('.response-box');

    let isRunning = false;
    let pendingRestart = false;
    let loopToken = 0;
    let lastCycleId = 0;

    const stopLoop = (reasonText = `Stopped after Cycle #${lastCycleId}`) => {
        isRunning = false;
        pendingRestart = false;
        loopToken++;
        startBtn.textContent = 'Start';
        startBtn.classList.remove('btn-stop');
        responseBox.style.color = '#f87171';
        responseBox.textContent = reasonText;
    };

    const unsubHalt = subscribeHalt(({ cycleId, reason }) => {
        if (isRunning || pendingRestart) {
            stopLoop(`Ended at Cycle #${cycleId ?? lastCycleId} (${reason})`);
        }
    });

    const runSingleCycle = async (activeEpoch) => {
        const cycleId = nextCycleId();
        lastCycleId = cycleId;
        const t0 = performance.now();

        const laneTasks = [];
        for (let i = 0; i < coreCount; i++) {
            laneTasks.push(
                emitSignal(nodeId, `thread_${i}`, {
                    runEpoch: activeEpoch,
                    cycleId,
                    threadId: `Core-${i}`,
                    laneIndex: i,
                    active: true
                })
            );
        }

        await Promise.all(laneTasks);
        const elapsed = (performance.now() - t0).toFixed(2);
        timingEl.textContent = `⏱ Cycle #${cycleId} • ${elapsed} ms`;
        if (!isCycleStopped(cycleId, activeEpoch)) {
            responseBox.style.color = '#4ade80';
            responseBox.textContent = `Cycle #${cycleId} completed (${coreCount} threads)`;
        }
        return cycleId;
    };

    const startFlow = async ({ sharedEpoch = null } = {}) => {
        if (isRunning) {
            stopLoop(`Stopped after Cycle #${lastCycleId}`);
            return;
        }

        const activeEpoch = sharedEpoch ?? beginNewProgramRun();
        isRunning = true;
        const myToken = ++loopToken;
        startBtn.textContent = contChk.checked ? 'Stop' : 'Running...';
        if (contChk.checked) startBtn.classList.add('btn-stop');

        try {
            while (isRunning && loopToken === myToken && activeEpoch === getRunEpoch() && nodeEl.isConnected) {
                const cid = await runSingleCycle(activeEpoch);
                if (!contChk.checked || isCycleStopped(cid, activeEpoch) || !isRunning || loopToken !== myToken) {
                    break;
                }
                await new Promise(resolve => setTimeout(resolve, 45));
            }
        } finally {
            if (loopToken === myToken) {
                isRunning = false;
                startBtn.textContent = 'Start';
                startBtn.classList.remove('btn-stop');
            }
        }
    };

    startBtn.addEventListener('click', () => startFlow());

    registerNode(nodeId, nodeEl, {
        getData: () => ({
            nodeType: 'start',
            coreCount,
            lastCycleId,
            continuous: contChk.checked,
            isRunning
        }),
        start: startFlow,
        onSignal: async (_pinName, signal) => {
            if (signal?.postEnd || signal?.ended) return;
            if (isCycleStopped(signal?.cycleId, signal?.runEpoch)) return;
            if (!isRunning && !pendingRestart) {
                pendingRestart = true;
                setTimeout(() => {
                    pendingRestart = false;
                    if (nodeEl.isConnected && !isRunning) startFlow();
                }, 45);
            }
        }
    });

    nodeEl.querySelector('.btn-remove').addEventListener('click', () => {
        unsubHalt();
        isRunning = false;
        loopToken++;
        unregisterNode(nodeId);
        nodeEl.remove();
    });

    return { element: nodeEl, index: startCounter, id: nodeId };
}
