import { generateNodeId, registerNode, unregisterNode } from '../getID.js';
import {
    beginWork,
    emitSignal,
    endWork,
    getRunEpoch,
    isCycleStopped,
    nextCycleId,
    readInputPinValue,
    subscribeHalt
} from '../flowEngine.js';

const OPERATORS = ['==', '!=', '&&', '||', '>', '<', '>=', '<='];
let ifElseCounter = 0;

function toBool(val) {
    if (typeof val === 'boolean') return val;
    if (typeof val === 'number') return val !== 0 && !Number.isNaN(val);
    const s = String(val ?? '').trim().toLowerCase();
    if (!s || s === 'false' || s === '0' || s === 'null' || s === 'undefined' || s === '(void)') {
        return false;
    }
    return true;
}

function normalizeTyped(val) {
    if (typeof val === 'boolean' || typeof val === 'number') return val;
    const s = String(val ?? '').trim();
    if (s.toLowerCase() === 'true') return true;
    if (s.toLowerCase() === 'false') return false;
    if (s !== '' && !Number.isNaN(Number(s))) return Number(s);
    return s;
}

function evaluateOp(op, rawA, rawB) {
    if (op === '&&') return toBool(rawA) && toBool(rawB);
    if (op === '||') return toBool(rawA) || toBool(rawB);

    const a = normalizeTyped(rawA);
    const b = normalizeTyped(rawB);

    switch (op) {
        case '==': return a == b;
        case '!=': return a != b;
        case '>': return Number(a) > Number(b);
        case '<': return Number(a) < Number(b);
        case '>=': return Number(a) >= Number(b);
        case '<=': return Number(a) <= Number(b);
        default: return false;
    }
}

export function buildIfElseNode({ operator = '==', dimension = 'coding' } = {}) {
    ifElseCounter++;
    const dim = String(dimension || '').trim().toLowerCase() === 'gpu' ? 'gpu' : 'coding';
    const isGpu = dim === 'gpu';
    const nodeEl = document.createElement('div');
    const nodeId = generateNodeId('ifelse');
    nodeEl.className = `bp-node flow-node ifelse-node${isGpu ? ' gpu-dim-node' : ''}`;
    nodeEl.dataset.nodeId = nodeId;
    nodeEl.dataset.dimension = dim;

    const opOptions = OPERATORS.map(op =>
        `<option value="${op}" ${op === operator ? 'selected' : ''}>${op}</option>`
    ).join('');

    nodeEl.innerHTML = `
        <div class="bp-header">
            <div class="bp-title">
                <span class="wire-pin wire-pin--signal wire-in"
                      data-pin="in"
                      data-pin-kind="signal"
                      data-pin-name="exec_in"
                      title="Input Run Signal (Evaluates Expression)"></span>
                <span class="exec-pin"></span>
                <span>If / Else #${ifElseCounter}</span>
                ${isGpu ? '<span class="ws-dim-badge is-gpu">GPU</span>' : ''}
            </div>
            <div class="lspace-header-actions">
                <div class="bp-socket-stack">
                    <div class="bp-socket-row">
                        <span class="ifelse-out-tag ifelse-out-tag--true">If</span>
                        <span class="wire-pin wire-pin--signal wire-pin--out wire-out"
                              data-pin="out"
                              data-pin-kind="signal"
                              data-pin-name="if_out"
                              title="True / If Output Signal"></span>
                    </div>
                    <div class="bp-socket-row">
                        <span class="ifelse-out-tag ifelse-out-tag--false">Else</span>
                        <span class="wire-pin wire-pin--signal wire-pin--out wire-out"
                              data-pin="out"
                              data-pin-kind="signal"
                              data-pin-name="else_out"
                              title="False / Else Output Signal"></span>
                    </div>
                </div>
                <button type="button" class="btn-remove" title="Remove Node">×</button>
            </div>
        </div>
        <div class="bp-body var-body-compact">
            <div class="ifelse-expr-row">
                <div class="ifelse-col">
                    <div class="ifelse-pin-row">
                        <span class="wire-pin wire-pin--data wire-in"
                              data-pin="in"
                              data-pin-kind="data"
                              data-pin-name="in_a"
                              title="Input A (Data Snapshot or Cycle Signal)"></span>
                        <input type="text" class="inp-if-a" placeholder="Input A...">
                    </div>
                    <div class="ifelse-pin-row">
                        <span class="wire-pin wire-pin--data wire-in"
                              data-pin="in"
                              data-pin-kind="data"
                              data-pin-name="in_b"
                              title="Input B (Data Snapshot or Cycle Signal)"></span>
                        <input type="text" class="inp-if-b" placeholder="Input B...">
                    </div>
                </div>
                <div class="ifelse-op-col">
                    <select class="lspace-input inp-if-op">${opOptions}</select>
                </div>
            </div>
            <div class="ifelse-footer-bar">
                <button type="button" class="btn-run btn-if-test">Run Check</button>
                <div class="var-status-bar">
                    <span class="node-timing">⏱ Ready</span>
                    <span class="var-status-msg if-status-msg">Signal-triggered compare</span>
                </div>
            </div>
        </div>
    `;

    const execPin = nodeEl.querySelector('.wire-pin[data-pin-name="exec_in"]');
    const pinA = nodeEl.querySelector('.wire-pin[data-pin-name="in_a"]');
    const pinB = nodeEl.querySelector('.wire-pin[data-pin-name="in_b"]');
    const valAInput = nodeEl.querySelector('.inp-if-a');
    const valBInput = nodeEl.querySelector('.inp-if-b');
    const opSelect = nodeEl.querySelector('.inp-if-op');
    const testBtn = nodeEl.querySelector('.btn-if-test');
    const timingEl = nodeEl.querySelector('.node-timing');
    const statusEl = nodeEl.querySelector('.if-status-msg');

    // Per-cycle non-blocking barrier for optional signal-wired inputs
    const cycleBarrier = new Map();
    const unsubHalt = subscribeHalt(() => cycleBarrier.clear());

    const pruneBarrier = () => {
        while (cycleBarrier.size > 32) {
            const oldestKey = cycleBarrier.keys().next().value;
            cycleBarrier.delete(oldestKey);
        }
    };

    const isSignalConnected = (pinEl) => {
        return Boolean(pinEl?.dataset.connectedFromId) && pinEl?.dataset.connectedFromKind === 'signal';
    };

    const resolveOperand = (pinEl, signalData, fallbackText) => {
        if (pinEl?.dataset.connectedFromId) {
            if (pinEl.dataset.connectedFromKind !== 'signal') {
                return readInputPinValue(pinEl, fallbackText);
            }
            return signalData?.value !== undefined ? signalData.value : true;
        }
        return fallbackText;
    };

    const evaluateAndEmit = async (cycleId, threadId, runEpoch, entryA, entryB, srcSignal = null) => {
        if (isCycleStopped(cycleId, runEpoch)) return;
        const workToken = beginWork(nodeId, cycleId);
        const t0 = performance.now();

        try {
            const op = opSelect.value;
            const aVal = resolveOperand(pinA, entryA, valAInput.value);
            const bVal = resolveOperand(pinB, entryB, valBInput.value);
            if (pinA?.dataset.connectedFromId && pinA.dataset.connectedFromKind !== 'signal') {
                valAInput.value = String(aVal ?? '');
            }
            if (pinB?.dataset.connectedFromId && pinB.dataset.connectedFromKind !== 'signal') {
                valBInput.value = String(bVal ?? '');
            }

            const result = evaluateOp(op, aVal, bVal);
            const elapsed = (performance.now() - t0).toFixed(2);

            timingEl.textContent = `⏱ C#${cycleId} • ${elapsed} ms`;
            statusEl.style.color = result ? '#4ade80' : '#f87171';
            statusEl.textContent = `${String(aVal)} ${op} ${String(bVal)} → ${result ? 'IF' : 'ELSE'}`;

            endWork(workToken);
            await emitSignal(nodeId, result ? 'if_out' : 'else_out', {
                runEpoch,
                cycleId,
                threadId,
                canvas: nodeEl._flowCanvas || srcSignal?.canvas,
                active: true,
                conditionResult: result,
                returnCollector: srcSignal?.returnCollector,
                isRemoteDimension: srcSignal?.isRemoteDimension
            });
        } finally {
            endWork(workToken);
        }
    };

    nodeEl.addEventListener('wire-connection-change', () => {
        cycleBarrier.clear();
        const sigA = isSignalConnected(pinA);
        const sigB = isSignalConnected(pinB);
        if (sigA && sigB) {
            statusEl.style.color = '#38bdf8';
            statusEl.textContent = '2-Signal Cycle Sync Mode';
        } else {
            statusEl.style.color = '#94a3b8';
            statusEl.textContent = 'Signal-triggered compare';
        }
    });

    testBtn.addEventListener('click', () => {
        const cid = nextCycleId();
        evaluateAndEmit(cid, 'Manual', getRunEpoch(), null, null);
    });

    registerNode(nodeId, nodeEl, {
        getData: () => ({
            nodeType: 'ifElse',
            dimension: dim,
            isGpu,
            operator: opSelect.value,
            valA: valAInput.value,
            valB: valBInput.value
        }),
        onSignal: async (pinName, signal) => {
            if (isCycleStopped(signal.cycleId, signal.runEpoch)) return;
            const cycleId = signal.cycleId ?? nextCycleId();
            const runEpoch = signal.runEpoch ?? getRunEpoch();

            let entry = cycleBarrier.get(cycleId);
            if (!entry) {
                entry = { exec: false };
                cycleBarrier.set(cycleId, entry);
                pruneBarrier();
            }

            if (pinName === 'exec_in') {
                entry.exec = true;
                entry.threadId = signal.threadId;
            } else if (pinName === 'in_a') {
                entry.a = { value: signal.value, threadId: signal.threadId };
            } else if (pinName === 'in_b') {
                entry.b = { value: signal.value, threadId: signal.threadId };
            }

            const waitExec = Boolean(execPin?.dataset.connectedFromId);
            const waitA = isSignalConnected(pinA);
            const waitB = isSignalConnected(pinB);

            if ((waitExec && !entry.exec) || (waitA && !entry.a) || (waitB && !entry.b)) {
                statusEl.style.color = '#fbbf24';
                statusEl.textContent = `Waiting Cycle #${cycleId}...`;
                return;
            }

            cycleBarrier.delete(cycleId);
            const mergedThread = entry.threadId || entry.a?.threadId || entry.b?.threadId || signal.threadId || 'Sync';
            await evaluateAndEmit(cycleId, mergedThread, runEpoch, entry.a, entry.b, signal);
        }
    });

    nodeEl.querySelector('.btn-remove').addEventListener('click', () => {
        unsubHalt();
        cycleBarrier.clear();
        unregisterNode(nodeId);
        nodeEl.remove();
    });

    return { element: nodeEl, index: ifElseCounter, id: nodeId };
}
