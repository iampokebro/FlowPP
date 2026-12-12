import { generateNodeId, registerNode, unregisterNode } from '../getID.js';
import { emitSignal } from '../flowEngine.js';

let mergeCounter = 0;

function detachPinWires(canvas, pinEl) {
    if (!canvas || !pinEl) return;
    for (let i = canvas.wires.length - 1; i >= 0; i--) {
        const w = canvas.wires[i];
        if (w.inPin === pinEl || w.outPin === pinEl) {
            w.path?.remove();
            if (w.inPin) {
                delete w.inPin.dataset.connectedFromId;
                delete w.inPin.dataset.connectedFromPin;
                delete w.inPin.dataset.connectedFromKind;
            }
            canvas.wires.splice(i, 1);
        }
    }
    canvas.updatePinStates?.();
    canvas.updateWires?.();
}

export function buildMergeNode({ inCount: initialInputs = 2, mode = 'all' } = {}) {
    mergeCounter++;
    let inputCount = Number.isFinite(Number(initialInputs)) && Number(initialInputs) >= 2
        ? Math.min(32, parseInt(initialInputs, 10))
        : 2;
    let mergeMode = mode === 'any' ? 'any' : 'all';

    const nodeEl = document.createElement('div');
    const nodeId = generateNodeId('merge');
    nodeEl.className = 'bp-node flow-node merge-node';
    nodeEl.dataset.nodeId = nodeId;

    const createInputRow = (idx) => {
        const el = document.createElement('div');
        el.className = 'thread-pin-item merge-pin-item';
        el.innerHTML = `
            <span class="wire-pin wire-pin--signal wire-in"
                  data-pin="in"
                  data-pin-kind="signal"
                  data-pin-name="in_${idx}"
                  title="Incoming Signal ${idx}"></span>
            <span class="thread-pin-label">In ${idx}</span>
        `;
        return el;
    };

    const syncPinCount = (targetCount) => {
        const grid = nodeEl.querySelector('.merge-pin-grid');
        if (!grid) return;
        while (grid.children.length < targetCount) {
            grid.appendChild(createInputRow(grid.children.length));
        }
        while (grid.children.length > targetCount) {
            const last = grid.lastElementChild;
            const pin = last?.querySelector('.wire-pin');
            if (pin) detachPinWires(nodeEl._flowCanvas, pin);
            last?.remove();
        }
        nodeEl._flowCanvas?.updateWires?.();
    };

    nodeEl.innerHTML = `
        <div class="bp-header">
            <div class="bp-title">
                <span class="exec-pin"></span>
                <span>Merge #${mergeCounter}</span>
                <span class="pin-type-badge merge-count-badge">${inputCount} In</span>
            </div>
            <div class="lspace-header-actions">
                <div class="bp-socket-stack">
                    <div class="bp-socket-row">
                        <span class="socket-label socket-label--sig">Sig</span>
                        <span class="wire-pin wire-pin--signal wire-pin--out wire-out"
                              data-pin="out"
                              data-pin-kind="signal"
                              data-pin-name="exec_out"
                              title="Merged Output Signal"></span>
                    </div>
                </div>
                <button type="button" class="btn-remove" title="Remove Node">×</button>
            </div>
        </div>
        <div class="bp-body start-body">
            <div class="thread-toolbar">
                <span class="lspace-label">Signal Inputs</span>
                <div class="thread-count-controls">
                    <button type="button" class="btn-zoom btn-merge-dec" title="Remove Input Pin">−</button>
                    <button type="button" class="btn-zoom btn-merge-inc" title="Add Input Pin">+</button>
                </div>
            </div>
            <div class="pin-row" style="margin-bottom:4px;">
                <select class="inp-merge-mode" title="Merge Behavior">
                    <option value="all"${mergeMode === 'all' ? ' selected' : ''}>Wait All Wired (Barrier Join)</option>
                    <option value="any"${mergeMode === 'any' ? ' selected' : ''}>Any Signal (First Pass)</option>
                </select>
            </div>
            <div class="thread-pin-grid merge-pin-grid"></div>
            <div class="var-status-bar">
                <span class="node-timing">⏱ Ready</span>
                <span class="var-status-msg merge-status-msg">Merged → 1 Out</span>
            </div>
        </div>
    `;

    syncPinCount(inputCount);

    const badgeEl = nodeEl.querySelector('.merge-count-badge');
    const modeSel = nodeEl.querySelector('.inp-merge-mode');
    const timingEl = nodeEl.querySelector('.node-timing');
    const statusEl = nodeEl.querySelector('.merge-status-msg');

    // Cycle barrier state keyed by `${runEpoch}:${cycleId}`
    const cycleArrivals = new Map();

    nodeEl.querySelector('.btn-merge-dec').addEventListener('click', () => {
        if (inputCount > 2) {
            inputCount--;
            badgeEl.textContent = `${inputCount} In`;
            syncPinCount(inputCount);
        }
    });

    nodeEl.querySelector('.btn-merge-inc').addEventListener('click', () => {
        if (inputCount < 32) {
            inputCount++;
            badgeEl.textContent = `${inputCount} In`;
            syncPinCount(inputCount);
        }
    });

    modeSel.addEventListener('change', () => {
        mergeMode = modeSel.value === 'any' ? 'any' : 'all';
    });

    registerNode(nodeId, nodeEl, {
        getData: () => ({
            nodeType: 'merge',
            inCount: inputCount,
            mode: mergeMode
        }),
        onSignal: async (pinName, signal) => {
            const runEpoch = signal?.runEpoch ?? 0;
            const cycleId = signal?.cycleId ?? 0;
            const key = `${runEpoch}:${cycleId}`;

            const wiredPins = Array.from(nodeEl.querySelectorAll('.merge-pin-grid .wire-pin[data-pin="in"][data-pin-kind="signal"]'))
                .filter(p => p.dataset.connectedFromId);
            const expectedCount = Math.max(1, wiredPins.length);

            if (mergeMode === 'any' || expectedCount <= 1) {
                timingEl.textContent = `⏱ C#${cycleId}`;
                statusEl.style.color = '#4ade80';
                statusEl.textContent = `Merged (${pinName || 'in'})`;
                await emitSignal(nodeId, 'exec_out', {
                    ...signal,
                    canvas: nodeEl._flowCanvas || signal?.canvas,
                    threadId: signal?.threadId || 'merge',
                    active: true
                });
                return;
            }

            let state = cycleArrivals.get(key);
            if (!state) {
                if (cycleArrivals.size > 32) cycleArrivals.clear();
                state = { arrived: new Set(), fired: false };
                cycleArrivals.set(key, state);
            }
            if (state.fired) return;

            state.arrived.add(pinName || `anon_${state.arrived.size}`);
            const countSoFar = state.arrived.size;

            if (countSoFar < expectedCount) {
                timingEl.textContent = `⏱ C#${cycleId}`;
                statusEl.style.color = '#fbbf24';
                statusEl.textContent = `Waiting ${countSoFar}/${expectedCount}`;
                return;
            }

            state.fired = true;
            timingEl.textContent = `⏱ C#${cycleId}`;
            statusEl.style.color = '#4ade80';
            statusEl.textContent = `Joined ${countSoFar}/${expectedCount}`;

            await emitSignal(nodeId, 'exec_out', {
                ...signal,
                canvas: nodeEl._flowCanvas || signal?.canvas,
                threadId: signal?.threadId || 'merge',
                active: true
            });
        }
    });

    nodeEl.querySelector('.btn-remove').addEventListener('click', () => {
        cycleArrivals.clear();
        unregisterNode(nodeId);
        nodeEl.remove();
    });

    return {
        element: nodeEl,
        id: nodeId,
        index: mergeCounter,
        setInputCount: (cnt) => {
            const c = Math.max(2, Math.min(32, parseInt(cnt, 10) || 2));
            inputCount = c;
            badgeEl.textContent = `${c} In`;
            syncPinCount(c);
        }
    };
}
