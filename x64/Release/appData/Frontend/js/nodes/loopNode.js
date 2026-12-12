import { generateNodeId, registerNode, unregisterNode } from '../getID.js';
import {
    beginWork,
    emitSignal,
    endWork,
    getRunEpoch,
    isCycleStopped,
    nextCycleId,
    readInputPinValue,
    reportNodeError
} from '../flowEngine.js';
import { fetchVarSpaces, getCachedVarSpaces } from '../varSpaceRegistry.js';
import { rankFuzzyItems } from '../fuzzySearch.js';

const FOR_OPS = ['<', '<=', '>', '>='];
const WHILE_OPS = ['<', '<=', '>', '>=', '==', '!=', '&&', '||'];
const MAX_FOR_GUARD = 100000;
let loopCounter = 0;

function esc(s) {
    return String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function attachLoopSpacePicker(spaceInput, spaceDropdown) {
    if (!spaceInput || !spaceDropdown) return;
    const render = () => {
        const q = spaceInput.value.trim();
        const ranked = rankFuzzyItems(getCachedVarSpaces(), q, (s) => [{ text: s.Name, weight: 1.4 }]);
        if (ranked.length === 0) {
            spaceDropdown.innerHTML = `<div class="sfunc-option-empty">Global</div>`;
            return;
        }
        spaceDropdown.innerHTML = ranked.map(({ item: s }) => `
            <div class="sfunc-option" data-space="${esc(s.Name)}">
                <span class="sfunc-option-name">${esc(s.Name)}</span>
                <span class="sfunc-option-meta">${s.Gpu ? 'gpu' : (s.Global ? 'global' : 'local')}</span>
            </div>
        `).join('');
        spaceDropdown.querySelectorAll('.sfunc-option').forEach(opt => {
            opt.addEventListener('mousedown', (e) => {
                e.preventDefault();
                spaceInput.value = opt.dataset.space;
                spaceDropdown.classList.add('hidden');
            });
        });
    };
    spaceInput.addEventListener('focus', async () => {
        await fetchVarSpaces();
        render();
        spaceDropdown.classList.remove('hidden');
    });
    spaceInput.addEventListener('input', () => {
        render();
        spaceDropdown.classList.remove('hidden');
    });
    spaceInput.addEventListener('blur', () => {
        setTimeout(() => spaceDropdown.classList.add('hidden'), 120);
    });
}

function toBoolVal(val) {
    if (typeof val === 'boolean') return val;
    if (typeof val === 'number') return val !== 0 && !Number.isNaN(val);
    const s = String(val ?? '').trim().toLowerCase();
    if (!s || s === 'false' || s === '0' || s === 'null' || s === 'undefined' || s === '(void)') return false;
    return true;
}

function normalizeCmpVal(val) {
    if (typeof val === 'boolean' || typeof val === 'number') return val;
    const s = String(val ?? '').trim();
    if (s.toLowerCase() === 'true') return true;
    if (s.toLowerCase() === 'false') return false;
    if (s !== '' && !Number.isNaN(Number(s))) return Number(s);
    return s;
}

function evalComparison(op, rawA, rawB) {
    if (op === '&&') return toBoolVal(rawA) && toBoolVal(rawB);
    if (op === '||') return toBoolVal(rawA) || toBoolVal(rawB);
    const a = normalizeCmpVal(rawA);
    const b = normalizeCmpVal(rawB);
    switch (op) {
        case '==': return a == b;
        case '!=': return a != b;
        case '>':  return Number(a) > Number(b);
        case '<':  return Number(a) < Number(b);
        case '>=': return Number(a) >= Number(b);
        case '<=': return Number(a) <= Number(b);
        default:   return false;
    }
}

async function resolveOperandDynamic(pinEl, rawText, spaceName) {
    if (pinEl?.dataset.connectedFromId && pinEl.dataset.connectedFromKind !== 'signal') {
        return readInputPinValue(pinEl, rawText);
    }
    const trimmed = String(rawText ?? '').trim();
    if (trimmed.startsWith('$') && trimmed.length > 1) {
        const vname = trimmed.slice(1).trim();
        try {
            const res = await fetch(`app://func?Call=lvSpace&SName=${encodeURIComponent(spaceName)}&VName=${encodeURIComponent(vname)}&CMD=G`);
            if (res.ok) {
                const txt = (await res.text()).trim();
                if (!txt.startsWith('Variable Not Found:') && !txt.startsWith('No Space Exisit')) {
                    return txt;
                }
            }
        } catch (_) {}
    }
    return trimmed;
}

async function syncLoopVar(spaceName, varName, idxVal) {
    if (!varName) return;
    const isInt = Number.isInteger(idxVal);
    const typeStr = isInt ? 'int' : 'double';
    try {
        await fetch(
            `app://func?Call=lvSpace&SName=${encodeURIComponent(spaceName)}&VName=${encodeURIComponent(varName)}&CMD=C&Upsert=1&Type=${typeStr}&Val=${encodeURIComponent(String(idxVal))}`
        );
    } catch (_) {}
}

export function buildForLoopNode({
    dimension = 'coding',
    spaceName = '',
    varName = 'i',
    startVal = '0',
    endVal = '5',
    stepVal = '1',
    op = '<'
} = {}) {
    loopCounter++;
    const dim = String(dimension || '').trim().toLowerCase() === 'gpu' ? 'gpu' : 'coding';
    const isGpu = dim === 'gpu';
    const defaultSpace = isGpu ? 'GPU' : 'Global';
    const initialSpace = (spaceName || defaultSpace).trim() || defaultSpace;
    const chosenOp = FOR_OPS.includes(op) ? op : '<';

    const nodeEl = document.createElement('div');
    const nodeId = generateNodeId('forloop');
    nodeEl.className = `bp-node flow-node loop-node loop-node--for${isGpu ? ' gpu-dim-node' : ''}`;
    nodeEl.dataset.nodeId = nodeId;
    nodeEl.dataset.dimension = dim;

    const opOptions = FOR_OPS.map(o => `<option value="${o}" ${o === chosenOp ? 'selected' : ''}>${esc(o)}</option>`).join('');

    nodeEl.innerHTML = `
        <div class="bp-header">
            <div class="bp-title">
                <span class="wire-pin wire-pin--signal wire-in"
                      data-pin="in"
                      data-pin-kind="signal"
                      data-pin-name="exec_in"
                      title="Input Run Signal"></span>
                <span class="exec-pin"></span>
                <span>${isGpu ? 'GPU ' : ''}For Loop #${loopCounter}</span>
                ${isGpu ? '<span class="ws-dim-badge is-gpu">GPU</span>' : ''}
            </div>
            <div class="lspace-header-actions">
                <div class="bp-socket-stack">
                    <div class="bp-socket-row">
                        <span class="socket-label socket-label--sig">Body</span>
                        <span class="wire-pin wire-pin--signal wire-pin--out wire-out"
                              data-pin="out"
                              data-pin-kind="signal"
                              data-pin-name="loop_body"
                              title="Fires every iteration and waits for branch completion"></span>
                    </div>
                    <div class="bp-socket-row">
                        <span class="socket-label socket-label--data">Index</span>
                        <span class="wire-pin wire-pin--data wire-pin--out wire-out"
                              data-pin="out"
                              data-pin-kind="data"
                              data-pin-name="index_out"
                              title="Current Loop Index Snapshot"></span>
                    </div>
                    <div class="bp-socket-row">
                        <span class="socket-label loop-done-tag">Done</span>
                        <span class="wire-pin wire-pin--signal wire-pin--out wire-out"
                              data-pin="out"
                              data-pin-kind="signal"
                              data-pin-name="done_out"
                              title="Fires once after loop completes"></span>
                    </div>
                </div>
                <button type="button" class="btn-remove" title="Remove Node">×</button>
            </div>
        </div>
        <div class="bp-body var-body-compact">
            <div class="var-row-2col">
                <input type="text" class="inp-loop-var" value="${esc(varName)}" placeholder="Var ($i)">
                <div class="sfunc-picker">
                    <input type="text" class="inp-loop-space" value="${esc(initialSpace)}" placeholder="${esc(defaultSpace)}" autocomplete="off">
                    <div class="sfunc-dropdown loop-space-dropdown hidden"></div>
                </div>
            </div>
            <div class="loop-bounds-grid">
                <div class="ifelse-pin-row">
                    <span class="wire-pin wire-pin--data wire-in" data-pin="in" data-pin-kind="data" data-pin-name="start_in" title="Start Value"></span>
                    <input type="text" class="inp-loop-start" value="${esc(startVal)}" placeholder="Start (0)">
                </div>
                <select class="lspace-input inp-loop-op" title="Loop Condition">${opOptions}</select>
                <div class="ifelse-pin-row">
                    <span class="wire-pin wire-pin--data wire-in" data-pin="in" data-pin-kind="data" data-pin-name="end_in" title="End Bound"></span>
                    <input type="text" class="inp-loop-end" value="${esc(endVal)}" placeholder="End (5)">
                </div>
                <div class="ifelse-pin-row">
                    <span class="wire-pin wire-pin--data wire-in" data-pin="in" data-pin-kind="data" data-pin-name="step_in" title="Step"></span>
                    <input type="text" class="inp-loop-step" value="${esc(stepVal)}" placeholder="Step (1)">
                </div>
            </div>
            <div class="ifelse-footer-bar">
                <button type="button" class="btn-run btn-loop-run">Run Loop</button>
                <div class="var-status-bar">
                    <span class="node-timing">⏱ Ready</span>
                    <span class="var-status-msg loop-status-msg">Body → sequential per iter</span>
                </div>
            </div>
        </div>
    `;

    const varInp = nodeEl.querySelector('.inp-loop-var');
    const spaceInp = nodeEl.querySelector('.inp-loop-space');
    const spaceDrop = nodeEl.querySelector('.loop-space-dropdown');
    const startPin = nodeEl.querySelector('.wire-pin[data-pin-name="start_in"]');
    const endPin = nodeEl.querySelector('.wire-pin[data-pin-name="end_in"]');
    const stepPin = nodeEl.querySelector('.wire-pin[data-pin-name="step_in"]');
    const startInp = nodeEl.querySelector('.inp-loop-start');
    const opSel = nodeEl.querySelector('.inp-loop-op');
    const endInp = nodeEl.querySelector('.inp-loop-end');
    const stepInp = nodeEl.querySelector('.inp-loop-step');
    const idxPin = nodeEl.querySelector('.wire-pin[data-pin-name="index_out"]');
    const runBtn = nodeEl.querySelector('.btn-loop-run');
    const timingEl = nodeEl.querySelector('.node-timing');
    const statusEl = nodeEl.querySelector('.loop-status-msg');

    attachLoopSpacePicker(spaceInp, spaceDrop);

    let indexSnapshot = '';

    const runLoop = async (signal = null) => {
        const cycleId = signal?.cycleId ?? nextCycleId();
        const runEpoch = signal?.runEpoch ?? getRunEpoch();
        const threadId = signal?.threadId || 'Main';
        if (signal && isCycleStopped(cycleId, runEpoch)) return false;

        const loopToken = beginWork(nodeId, cycleId, { bindPoolSlot: false });
        const t0 = performance.now();
        try {
            const spName = spaceInp.value.trim() || defaultSpace;
            const vName = varInp.value.trim();
            const rawStart = await resolveOperandDynamic(startPin, startInp.value, spName);
            const rawEnd = await resolveOperandDynamic(endPin, endInp.value, spName);
            const rawStep = await resolveOperandDynamic(stepPin, stepInp.value, spName);

            const startNum = Number(rawStart);
            const endNum = Number(rawEnd);
            const stepNum = Number(rawStep);
            const condOp = opSel.value || '<';

            if (!Number.isFinite(startNum) || !Number.isFinite(endNum) || !Number.isFinite(stepNum) || stepNum === 0) {
                const msg = 'For Loop invalid Start/End/Step (step must be non-zero number).';
                statusEl.style.color = '#f87171';
                statusEl.textContent = msg;
                endWork(loopToken);
                reportNodeError(nodeId, msg, signal);
                return false;
            }

            const condMet = (cur) => {
                if (condOp === '<') return cur < endNum;
                if (condOp === '<=') return cur <= endNum;
                if (condOp === '>') return cur > endNum;
                return cur >= endNum;
            };

            let iters = 0;
            for (let cur = startNum; condMet(cur); cur += stepNum) {
                if (isCycleStopped(cycleId, runEpoch)) break;
                if (++iters > MAX_FOR_GUARD) {
                    const msg = `For Loop safety cap reached (${MAX_FOR_GUARD} iterations).`;
                    statusEl.style.color = '#f87171';
                    statusEl.textContent = msg;
                    endWork(loopToken);
                    reportNodeError(nodeId, msg, signal);
                    return false;
                }

                const cleanVal = Math.abs(cur - Math.round(cur)) < 1e-12 ? Math.round(cur) : cur;
                indexSnapshot = String(cleanVal);
                if (idxPin) idxPin.dataset.storedValue = indexSnapshot;

                if (vName) await syncLoopVar(spName, vName, cleanVal);

                statusEl.style.color = '#38bdf8';
                statusEl.textContent = `${vName || 'i'} = ${indexSnapshot} (iter ${iters})`;

                await emitSignal(nodeId, 'loop_body', {
                    runEpoch,
                    cycleId,
                    threadId: `${threadId}#${iters}`,
                    canvas: nodeEl._flowCanvas || signal?.canvas,
                    active: true,
                    value: cleanVal,
                    loopIndex: cleanVal,
                    gpuGrid: signal?.gpuGrid,
                    returnCollector: signal?.returnCollector,
                    isRemoteDimension: signal?.isRemoteDimension
                });

                if (isCycleStopped(cycleId, runEpoch)) break;
                if (iters % 10 === 0) {
                    await new Promise(r => setTimeout(r, 0));
                }
            }

            const elapsed = (performance.now() - t0).toFixed(2);
            timingEl.textContent = `⏱ C#${cycleId} • ${elapsed} ms`;
            if (!isCycleStopped(cycleId, runEpoch)) {
                statusEl.style.color = '#4ade80';
                statusEl.textContent = `Done (${iters} iter${iters === 1 ? '' : 's'})`;
                endWork(loopToken);
                await emitSignal(nodeId, 'done_out', {
                    runEpoch,
                    cycleId,
                    threadId,
                    canvas: nodeEl._flowCanvas || signal?.canvas,
                    active: true,
                    value: indexSnapshot,
                    gpuGrid: signal?.gpuGrid,
                    returnCollector: signal?.returnCollector,
                    isRemoteDimension: signal?.isRemoteDimension
                });
            }
            return true;
        } finally {
            endWork(loopToken);
        }
    };

    runBtn.addEventListener('click', () => runLoop(null));

    registerNode(nodeId, nodeEl, {
        getData: () => ({
            nodeType: 'forLoop',
            dimension: dim,
            isGpu,
            spaceName: spaceInp.value.trim() || defaultSpace,
            varName: varInp.value.trim(),
            startVal: startInp.value,
            endVal: endInp.value,
            stepVal: stepInp.value,
            op: opSel.value
        }),
        getPinValue: (pinName) => (pinName === 'index_out' ? indexSnapshot : undefined),
        onSignal: async (_pinName, signal) => {
            await runLoop(signal);
        }
    });

    nodeEl.querySelector('.btn-remove').addEventListener('click', () => {
        unregisterNode(nodeId);
        nodeEl.remove();
    });

    return { element: nodeEl, index: loopCounter, id: nodeId };
}

export function buildWhileLoopNode({
    dimension = 'coding',
    spaceName = '',
    valA = '$i',
    operator = '<',
    valB = '5',
    maxIter = 1000
} = {}) {
    loopCounter++;
    const dim = String(dimension || '').trim().toLowerCase() === 'gpu' ? 'gpu' : 'coding';
    const isGpu = dim === 'gpu';
    const defaultSpace = isGpu ? 'GPU' : 'Global';
    const initialSpace = (spaceName || defaultSpace).trim() || defaultSpace;
    const chosenOp = WHILE_OPS.includes(operator) ? operator : '<';
    const initMax = Math.max(1, Math.min(100000, parseInt(maxIter, 10) || 1000));

    const nodeEl = document.createElement('div');
    const nodeId = generateNodeId('whileloop');
    nodeEl.className = `bp-node flow-node loop-node loop-node--while${isGpu ? ' gpu-dim-node' : ''}`;
    nodeEl.dataset.nodeId = nodeId;
    nodeEl.dataset.dimension = dim;

    const opOptions = WHILE_OPS.map(o => `<option value="${o}" ${o === chosenOp ? 'selected' : ''}>${esc(o)}</option>`).join('');

    nodeEl.innerHTML = `
        <div class="bp-header">
            <div class="bp-title">
                <span class="wire-pin wire-pin--signal wire-in"
                      data-pin="in"
                      data-pin-kind="signal"
                      data-pin-name="exec_in"
                      title="Input Run Signal"></span>
                <span class="exec-pin"></span>
                <span>${isGpu ? 'GPU ' : ''}While Loop #${loopCounter}</span>
                ${isGpu ? '<span class="ws-dim-badge is-gpu">GPU</span>' : ''}
            </div>
            <div class="lspace-header-actions">
                <div class="bp-socket-stack">
                    <div class="bp-socket-row">
                        <span class="socket-label socket-label--sig">Body</span>
                        <span class="wire-pin wire-pin--signal wire-pin--out wire-out"
                              data-pin="out"
                              data-pin-kind="signal"
                              data-pin-name="loop_body"
                              title="Fires while condition is true"></span>
                    </div>
                    <div class="bp-socket-row">
                        <span class="socket-label socket-label--data">Iter</span>
                        <span class="wire-pin wire-pin--data wire-pin--out wire-out"
                              data-pin="out"
                              data-pin-kind="data"
                              data-pin-name="iter_out"
                              title="Current Iteration Count (0-based)"></span>
                    </div>
                    <div class="bp-socket-row">
                        <span class="socket-label loop-done-tag">Done</span>
                        <span class="wire-pin wire-pin--signal wire-pin--out wire-out"
                              data-pin="out"
                              data-pin-kind="signal"
                              data-pin-name="done_out"
                              title="Fires once condition becomes false"></span>
                    </div>
                </div>
                <button type="button" class="btn-remove" title="Remove Node">×</button>
            </div>
        </div>
        <div class="bp-body var-body-compact">
            <div class="var-row-2col">
                <div class="sfunc-picker">
                    <input type="text" class="inp-loop-space" value="${esc(initialSpace)}" placeholder="Var Space (${esc(defaultSpace)})" autocomplete="off">
                    <div class="sfunc-dropdown loop-space-dropdown hidden"></div>
                </div>
                <input type="number" class="lspace-input inp-loop-max" min="1" max="100000" value="${initMax}" title="Max Iterations Safety Guard">
            </div>
            <div class="ifelse-expr-row" style="margin-top:4px;">
                <div class="ifelse-col">
                    <div class="ifelse-pin-row">
                        <span class="wire-pin wire-pin--data wire-in" data-pin="in" data-pin-kind="data" data-pin-name="in_a" title="Operand A ($var or wired snapshot)"></span>
                        <input type="text" class="inp-while-a" value="${esc(valA)}" placeholder="$i or pin">
                    </div>
                    <div class="ifelse-pin-row">
                        <span class="wire-pin wire-pin--data wire-in" data-pin="in" data-pin-kind="data" data-pin-name="in_b" title="Operand B ($var or literal)"></span>
                        <input type="text" class="inp-while-b" value="${esc(valB)}" placeholder="5 or $limit">
                    </div>
                </div>
                <div class="ifelse-op-col">
                    <select class="lspace-input inp-while-op">${opOptions}</select>
                </div>
            </div>
            <div class="ifelse-footer-bar">
                <button type="button" class="btn-run btn-loop-run">Run While</button>
                <div class="var-status-bar">
                    <span class="node-timing">⏱ Ready</span>
                    <span class="var-status-msg loop-status-msg">Re-evaluates every iter</span>
                </div>
            </div>
        </div>
    `;

    const spaceInp = nodeEl.querySelector('.inp-loop-space');
    const spaceDrop = nodeEl.querySelector('.loop-space-dropdown');
    const maxInp = nodeEl.querySelector('.inp-loop-max');
    const pinA = nodeEl.querySelector('.wire-pin[data-pin-name="in_a"]');
    const pinB = nodeEl.querySelector('.wire-pin[data-pin-name="in_b"]');
    const inpA = nodeEl.querySelector('.inp-while-a');
    const inpB = nodeEl.querySelector('.inp-while-b');
    const opSel = nodeEl.querySelector('.inp-while-op');
    const iterPin = nodeEl.querySelector('.wire-pin[data-pin-name="iter_out"]');
    const runBtn = nodeEl.querySelector('.btn-loop-run');
    const timingEl = nodeEl.querySelector('.node-timing');
    const statusEl = nodeEl.querySelector('.loop-status-msg');

    attachLoopSpacePicker(spaceInp, spaceDrop);

    let iterSnapshot = '0';

    const runWhile = async (signal = null) => {
        const cycleId = signal?.cycleId ?? nextCycleId();
        const runEpoch = signal?.runEpoch ?? getRunEpoch();
        const threadId = signal?.threadId || 'Main';
        if (signal && isCycleStopped(cycleId, runEpoch)) return false;

        const loopToken = beginWork(nodeId, cycleId, { bindPoolSlot: false });
        const t0 = performance.now();
        try {
            const spName = spaceInp.value.trim() || defaultSpace;
            const limit = Math.max(1, Math.min(100000, parseInt(maxInp.value, 10) || 1000));
            const op = opSel.value || '<';

            let iter = 0;
            while (!isCycleStopped(cycleId, runEpoch)) {
                const aVal = await resolveOperandDynamic(pinA, inpA.value, spName);
                const bVal = await resolveOperandDynamic(pinB, inpB.value, spName);
                const cond = evalComparison(op, aVal, bVal);
                if (!cond) break;

                if (iter >= limit) {
                    const msg = `While Loop reached Max Iter (${limit}) at (${aVal} ${op} ${bVal}).`;
                    statusEl.style.color = '#f87171';
                    statusEl.textContent = msg;
                    endWork(loopToken);
                    reportNodeError(nodeId, msg, signal);
                    return false;
                }

                iterSnapshot = String(iter);
                if (iterPin) iterPin.dataset.storedValue = iterSnapshot;

                statusEl.style.color = '#38bdf8';
                statusEl.textContent = `Iter #${iter}: ${aVal} ${op} ${bVal}`;

                await emitSignal(nodeId, 'loop_body', {
                    runEpoch,
                    cycleId,
                    threadId: `${threadId}#${iter}`,
                    canvas: nodeEl._flowCanvas || signal?.canvas,
                    active: true,
                    value: iter,
                    loopIter: iter,
                    gpuGrid: signal?.gpuGrid,
                    returnCollector: signal?.returnCollector,
                    isRemoteDimension: signal?.isRemoteDimension
                });

                iter++;
                if (isCycleStopped(cycleId, runEpoch)) break;
                if (iter % 10 === 0) {
                    await new Promise(r => setTimeout(r, 0));
                }
            }

            const elapsed = (performance.now() - t0).toFixed(2);
            timingEl.textContent = `⏱ C#${cycleId} • ${elapsed} ms`;
            if (!isCycleStopped(cycleId, runEpoch)) {
                statusEl.style.color = '#4ade80';
                statusEl.textContent = `Done after ${iter} iter${iter === 1 ? '' : 's'}`;
                endWork(loopToken);
                await emitSignal(nodeId, 'done_out', {
                    runEpoch,
                    cycleId,
                    threadId,
                    canvas: nodeEl._flowCanvas || signal?.canvas,
                    active: true,
                    value: iterSnapshot,
                    gpuGrid: signal?.gpuGrid,
                    returnCollector: signal?.returnCollector,
                    isRemoteDimension: signal?.isRemoteDimension
                });
            }
            return true;
        } finally {
            endWork(loopToken);
        }
    };

    runBtn.addEventListener('click', () => runWhile(null));

    registerNode(nodeId, nodeEl, {
        getData: () => ({
            nodeType: 'whileLoop',
            dimension: dim,
            isGpu,
            spaceName: spaceInp.value.trim() || defaultSpace,
            valA: inpA.value,
            operator: opSel.value,
            valB: inpB.value,
            maxIter: parseInt(maxInp.value, 10) || 1000
        }),
        getPinValue: (pinName) => (pinName === 'iter_out' ? iterSnapshot : undefined),
        onSignal: async (_pinName, signal) => {
            await runWhile(signal);
        }
    });

    nodeEl.querySelector('.btn-remove').addEventListener('click', () => {
        unregisterNode(nodeId);
        nodeEl.remove();
    });

    return { element: nodeEl, index: loopCounter, id: nodeId };
}
