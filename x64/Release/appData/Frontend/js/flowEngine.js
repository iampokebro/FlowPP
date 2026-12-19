import { getNodeEntry, getNodePinValue } from './getID.js';
import { logToConsole } from './consoleDock.js';
import { serializeCanvasToFlowFiles } from './workspaceIO.js';
import { validateFlowBundle } from './flowValidator.js';
import { ensureNodesCompiledForCall } from './compileGuard.js';

let canvasRef = null;
let cycleCounter = 0;
let threadCounter = 0;
let runEpoch = 0;
let edgeSeq = 0;
let workSeq = 0;

const stoppedCycles = new Set();
const activeWorkTokens = new Map(); // tokenId -> { nodeId, cycleId, startedAt }
const workSlotMap = new Map(); // tokenId -> { released: boolean }
const readyQueue = []; // FIFO queue of ready tasks when Worker Pool is saturated
const activeEdges = new Map(); // edgeId -> { edgeId, runEpoch, sourceNodeId, sourcePinName, targetNodeId, targetPinName, wire, signal }
const activityListeners = new Set();
const haltListeners = new Set();
const pauseListeners = new Set();

let runningWorkerSlots = 0;
let activeSyncSlot = null;
let pausedState = null; // { cycleId, failedNodeId, errorMessage, frontiers: [...] }

export function getWorkerPoolLimit() {
    return Math.max(1, Number(navigator.hardwareConcurrency) || 4);
}

export function bindFlowCanvas(canvas) {
    canvasRef = canvas;
}

export function getRunEpoch() {
    return runEpoch;
}

function notifyPauseListeners() {
    const snap = getPausedState();
    pauseListeners.forEach(fn => {
        try { fn(snap); } catch (_) { /* keep listeners isolated */ }
    });
}

export function getPausedState() {
    if (!pausedState) return null;
    return {
        ...pausedState,
        frontiers: pausedState.frontiers.map(f => ({ ...f }))
    };
}

export function subscribePauseState(fn) {
    pauseListeners.add(fn);
    try { fn(getPausedState()); } catch (_) {}
    return () => pauseListeners.delete(fn);
}

export function clearExecutionHighlights() {
    if (!canvasRef?.worldCanvas) return;
    canvasRef.worldCanvas.querySelectorAll('.bp-node--error, .bp-node--checkpoint, .bp-node--jump').forEach(el => {
        el.classList.remove('bp-node--error', 'bp-node--checkpoint', 'bp-node--jump');
    });
    canvasRef.svg?.querySelectorAll('.wire-path-checkpoint').forEach(el => {
        el.classList.remove('wire-path-checkpoint');
    });
}

function formatCompactRuntimeVal(val) {
    if (val === undefined) return '';
    if (val === null) return 'null';
    if (typeof val === 'number') {
        return Number.isInteger(val) ? String(val) : Number(val.toFixed(4)).toString();
    }
    if (typeof val === 'boolean') return val ? 'true' : 'false';
    if (typeof val === 'string') {
        return val.length > 22 ? `"${val.slice(0, 19)}..."` : `"${val}"`;
    }
    try {
        const j = JSON.stringify(val);
        return j.length > 24 ? `${j.slice(0, 21)}...` : j;
    } catch (_) {
        return String(val).slice(0, 24);
    }
}

export function clearLiveValueOverlays(canvas = canvasRef) {
    if (!canvas?.worldCanvas) return;
    canvas.worldCanvas.querySelectorAll('.flow-pin-val-badge').forEach(el => el.remove());
}

function updateNodeLiveValueOverlays(nodeEntry) {
    if (!nodeEntry?.element) return;
    nodeEntry.element.querySelectorAll('.wire-pin[data-pin="out"]').forEach(pin => {
        const pinKind = pin.dataset.pinKind || 'data';
        if (pinKind === 'signal') return;
        const pinName = pin.dataset.pinName || '';
        let val = typeof nodeEntry.getPinValue === 'function'
            ? nodeEntry.getPinValue(pinName)
            : pin.dataset.storedValue;
        if (val === undefined && nodeEntry.getData) {
            const d = nodeEntry.getData();
            if (pinName === 'var_out' && d?.val !== undefined) val = d.val;
        }
        if (val === undefined || val === '') return;

        const nextText = formatCompactRuntimeVal(val);
        const prevText = pin.dataset.prevLivePreview || '';
        pin.dataset.prevLivePreview = nextText;

        let badge = pin.querySelector('.flow-pin-val-badge');
        if (!badge) {
            badge = document.createElement('span');
            badge.className = 'flow-pin-val-badge';
            pin.appendChild(badge);
        }
        if (prevText && prevText !== nextText) {
            badge.textContent = `${prevText} -> ${nextText}`;
            badge.classList.add('is-changed');
        } else {
            badge.textContent = nextText;
            badge.classList.remove('is-changed');
        }
    });
}

export function focusNodeOnCanvas(nodeId, canvas = null) {
    const targetCanvas = canvas || canvasRef;
    const cleanId = String(nodeId || '').trim();
    if (!targetCanvas?.worldCanvas || !cleanId) return false;

    const nodes = Array.from(targetCanvas.worldCanvas.querySelectorAll('.bp-node'));
    const el = nodes.find(n => n.dataset.nodeId === cleanId || n.dataset.flowId === cleanId)
        || getNodeEntry(cleanId)?.element;
    if (!el) return false;

    const vpW = targetCanvas.viewport?.clientWidth || window.innerWidth;
    const vpH = targetCanvas.viewport?.clientHeight || window.innerHeight;
    const zoom = Math.max(0.25, targetCanvas.zoom || 1);
    const centerX = (el.offsetLeft || 0) + ((el.offsetWidth || 200) * 0.5);
    const centerY = (el.offsetTop || 0) + ((el.offsetHeight || 100) * 0.5);

    targetCanvas.panX = Math.round((vpW * 0.5) - centerX * zoom);
    targetCanvas.panY = Math.round((vpH * 0.5) - centerY * zoom);
    if (typeof targetCanvas.targetPanX === 'number') {
        targetCanvas.targetPanX = targetCanvas.panX;
        targetCanvas.targetPanY = targetCanvas.panY;
    }
    targetCanvas.updateTransform?.();
    targetCanvas.updateWires?.();
    targetCanvas.bringToFront?.(el);
    el.classList.remove('bp-node--jump');
    void el.offsetWidth;
    el.classList.add('bp-node--jump');
    setTimeout(() => el.classList.remove('bp-node--jump'), 1800);
    return true;
}

export function clearPausedState() {
    pausedState = null;
    clearExecutionHighlights();
    notifyPauseListeners();
}

function releaseWorkerSlot(slot) {
    if (!slot || slot.released) return;
    slot.released = true;
    runningWorkerSlots = Math.max(0, runningWorkerSlots - 1);
    drainReadyQueue();
}

function drainReadyQueue() {
    const limit = getWorkerPoolLimit();
    while (runningWorkerSlots < limit && readyQueue.length > 0) {
        const next = readyQueue.shift();
        if (!next) continue;
        if (!next.isPostEnd && isCycleStopped(next.cycleId, next.runEpoch)) {
            next.cancelFn?.();
            continue;
        }
        const slot = { released: false };
        runningWorkerSlots++;
        next.startFn(slot);
    }
}

function flushReadyQueue() {
    while (readyQueue.length > 0) {
        const item = readyQueue.shift();
        try { item?.cancelFn?.(); } catch (_) {}
    }
}

export function beginNewProgramRun({ keepPausedState = false } = {}) {
    runEpoch++;
    stoppedCycles.clear();
    activeEdges.clear();
    flushReadyQueue();
    if (!keepPausedState) {
        pausedState = null;
        clearExecutionHighlights();
        notifyPauseListeners();
    }
    return runEpoch;
}

export function nextCycleId() {
    cycleCounter++;
    return cycleCounter;
}

export function nextThreadId(parentThread = null, laneIndex = 0) {
    threadCounter++;
    return parentThread ? `${parentThread}.${laneIndex}` : `T${laneIndex}#${threadCounter}`;
}

function notifyActivity() {
    const count = activeWorkTokens.size;
    activityListeners.forEach(fn => {
        try { fn(count); } catch (_) { /* keep listeners isolated */ }
    });
}

export function subscribeActivity(fn) {
    activityListeners.add(fn);
    return () => activityListeners.delete(fn);
}

export function subscribeHalt(fn) {
    haltListeners.add(fn);
    return () => haltListeners.delete(fn);
}

export function beginWork(nodeId, cycleId, { bindPoolSlot = true } = {}) {
    const token = ++workSeq;
    activeWorkTokens.set(token, { nodeId, cycleId, startedAt: performance.now() });
    if (bindPoolSlot && activeSyncSlot) {
        workSlotMap.set(token, activeSyncSlot);
        activeSyncSlot = null;
    }
    notifyActivity();
    return token;
}

export function endWork(token) {
    if (token == null) return;
    const slot = workSlotMap.get(token);
    if (slot) {
        workSlotMap.delete(token);
        releaseWorkerSlot(slot);
    }
    if (activeWorkTokens.delete(token)) {
        notifyActivity();
    }
}

export function getActiveWorkCount(excludeNodeId = null) {
    if (!excludeNodeId) return activeWorkTokens.size;
    let count = 0;
    for (const entry of activeWorkTokens.values()) {
        if (entry.nodeId !== excludeNodeId) count++;
    }
    return count;
}

/**
 * Non-blocking wait until all active worker nodes have finished or the run is halted.
 */
export function waitUntilAllIdle({ excludeNodeId = null, runToken = runEpoch } = {}) {
    if (runToken !== runEpoch) return Promise.resolve('halted');
    if (getActiveWorkCount(excludeNodeId) === 0) return Promise.resolve('idle');

    return new Promise((resolve) => {
        let settled = false;
        const cleanup = () => {
            if (settled) return;
            settled = true;
            unsubAct();
            unsubHalt();
        };

        const unsubAct = subscribeActivity(() => {
            if (runToken !== runEpoch) {
                cleanup();
                resolve('halted');
                return;
            }
            if (getActiveWorkCount(excludeNodeId) === 0) {
                cleanup();
                resolve('idle');
            }
        });

        const unsubHalt = subscribeHalt(() => {
            cleanup();
            resolve('halted');
        });
    });
}

export function stopCycle(cycleId) {
    if (cycleId != null) {
        stoppedCycles.add(cycleId);
        if (stoppedCycles.size > 256) {
            const first = stoppedCycles.values().next().value;
            stoppedCycles.delete(first);
        }
    }
}

export function isCycleStopped(cycleId, expectedEpoch = null) {
    if (expectedEpoch != null && expectedEpoch !== runEpoch) return true;
    return stoppedCycles.has(cycleId);
}

/**
 * Immediately halt the active program run and all threads when any branch hits End or error.
 */
export function haltProgram(cycleId = null, reason = 'End reached') {
    if (cycleId != null) stopCycle(cycleId);
    runEpoch++;
    activeEdges.clear();
    flushReadyQueue();
    haltListeners.forEach(fn => {
        try { fn({ cycleId, reason, runEpoch }); } catch (_) { /* isolate */ }
    });
    notifyActivity();
}

export function isBackendErrorText(text) {
    const s = String(text ?? '').trim();
    if (!s) return false;
    const prefixes = [
        'Compile Error:',
        'JIT Builtin Compile Error:',
        'Function not found:',
        'Custom function not found:',
        'SmartFunction not found:',
        'Missing FName',
        'Invalid LAdress',
        'Invalid LocalAddress',
        'Stale or Invalid LAdress',
        'Runtime Trap (',
        'C++ Error:',
        'Variable Not Found:',
        'Locked: $',
        'No Space Exisit ',
        '[Flow Safety]'
    ];
    return prefixes.some(p => s.startsWith(p));
}

function collectLeafFrontiersForEpoch(targetEpoch) {
    const epochEdges = Array.from(activeEdges.values()).filter(e => e.runEpoch === targetEpoch);
    if (epochEdges.length === 0) return [];

    // Exclude parent passthrough edges whose target node already emitted downstream active edges
    const activeSources = new Set(epochEdges.map(e => e.sourceNodeId));
    const leafEdges = epochEdges.filter(e => !activeSources.has(e.targetNodeId));
    const chosen = leafEdges.length > 0 ? leafEdges : epochEdges;

    const dedup = new Map();
    for (const e of chosen) {
        const key = `${e.sourceNodeId}.${e.sourcePinName}->${e.targetNodeId}.${e.targetPinName}`;
        if (!dedup.has(key)) {
            dedup.set(key, {
                sourceNodeId: e.sourceNodeId,
                sourcePinName: e.sourcePinName,
                targetNodeId: e.targetNodeId,
                targetPinName: e.targetPinName,
                signal: { ...e.signal }
            });
        }
    }
    return Array.from(dedup.values());
}

/**
 * Halts entire execution on node error and checkpoints every currently active thread wire
 * so Forward can resume from the last working node(s) without re-executing finished nodes.
 */
export function reportNodeError(failedNodeId, errorMessage, signal = null) {
    if (!signal || signal.runEpoch == null) return false;
    if (signal.runEpoch !== runEpoch) return false; // Already halted for this run

    const failedEpoch = signal.runEpoch;
    const cycleId = signal.cycleId ?? null;
    let frontiers = collectLeafFrontiersForEpoch(failedEpoch);

    // Ensure the failing incoming wire is included even if activeEdges was somehow empty
    if (frontiers.length === 0 && signal.sourceNodeId && failedNodeId) {
        frontiers = [{
            sourceNodeId: signal.sourceNodeId,
            sourcePinName: signal.sourcePinName || 'exec_out',
            targetNodeId: failedNodeId,
            targetPinName: signal.targetPinName || 'exec_in',
            signal: { ...signal }
        }];
    }

    haltProgram(cycleId, `Error at ${failedNodeId}`);

    pausedState = {
        cycleId,
        failedNodeId,
        errorMessage: String(errorMessage || 'Node execution failed'),
        frontiers
    };

    clearExecutionHighlights();
    const failedEntry = getNodeEntry(failedNodeId);
    failedEntry?.element?.classList.add('bp-node--error');

    for (const f of frontiers) {
        const srcEntry = getNodeEntry(f.sourceNodeId);
        srcEntry?.element?.classList.add('bp-node--checkpoint');
        if (canvasRef) {
            const wire = canvasRef.getWiresFromPin(f.sourceNodeId, f.sourcePinName)
                .find(w => w.inPin?.closest('.bp-node')?.dataset.nodeId === f.targetNodeId &&
                    (w.inPin.dataset.pinName || 'exec_in') === f.targetPinName);
            if (wire?.animPath) wire.animPath.classList.add('wire-path-checkpoint');
        }
    }

    logToConsole(
        `Execution stopped on error at [${failedNodeId}]: ${pausedState.errorMessage} — checkpointed ${frontiers.length} active thread wire(s) for Forward.`,
        true
    );
    notifyPauseListeners();
    return true;
}

export function readInputPinValue(inPin, fallbackValue = '') {
    if (!inPin) return fallbackValue;
    const srcId = inPin.dataset.connectedFromId;
    const srcPin = inPin.dataset.connectedFromPin;
    if (!srcId) return fallbackValue;
    const val = getNodePinValue(srcId, srcPin);
    return val !== undefined ? val : fallbackValue;
}

function pulseWire(wire) {
    if (!wire?.animPath) return;
    wire.animPath.classList.add('wire-path-executing');
    setTimeout(() => {
        wire.animPath.classList.remove('wire-path-executing');
    }, 220);
}

async function dispatchEdgeSignal(edgeMeta) {
    const {
        runEpoch: signalEpoch,
        sourceNodeId,
        sourcePinName,
        targetNodeId,
        targetPinName,
        wire,
        signal
    } = edgeMeta;

    if (!signal.postEnd && isCycleStopped(signal.cycleId, signalEpoch)) return null;

    const targetEntry = getNodeEntry(targetNodeId);
    if (!targetEntry || typeof targetEntry.onSignal !== 'function') return null;

    // Enforce strict Signal-out -> Signal-in matching before executing target node
    const targetPinEl = targetEntry.element?.querySelector(`.wire-pin[data-pin="in"][data-pin-name="${CSS.escape(targetPinName)}"]`);
    if (targetPinEl?.dataset.pinKind === 'signal') {
        const srcKind = signal.sourcePinKind || wire?.outPin?.dataset.pinKind || targetPinEl.dataset.connectedFromKind;
        if (srcKind !== 'signal') {
            reportNodeError(
                targetNodeId,
                `Blocked: Input signal pin "${targetPinName}" is connected to a non-signal (${srcKind || 'data'}) output pin.`,
                signal
            );
            return false;
        }
    }

    if (wire) pulseWire(wire);

    const targetType = typeof targetEntry.getData === 'function' ? targetEntry.getData()?.nodeType : '';
    const isStructuralNode = targetType === 'waitIdle' || targetType === 'threadFork' || targetType === 'start' || targetType === 'end' || targetType === 'forLoop' || targetType === 'whileLoop';

    const executeTargetWithSlot = async (slot, queuedToken) => {
        if (!signal.postEnd && isCycleStopped(signal.cycleId, signalEpoch)) {
            if (queuedToken != null) endWork(queuedToken);
            if (slot) releaseWorkerSlot(slot);
            return null;
        }

        const edgeId = ++edgeSeq;
        activeEdges.set(edgeId, {
            edgeId,
            runEpoch: signalEpoch,
            sourceNodeId,
            sourcePinName,
            targetNodeId,
            targetPinName,
            wire,
            signal
        });

        const prevSyncSlot = activeSyncSlot;
        activeSyncSlot = slot || null;
        const startedAt = performance.now();
        try {
            if (targetType === 'threadFork' || targetType === 'merge' || targetType === 'waitIdle') {
                const activeCount = getActiveWorkCount(targetNodeId);
                logToConsole(`[Concurrency] [${targetNodeId}] (${targetType}) entered • active workers=${activeCount}/${getWorkerPoolLimit()}, queued=${readyQueue.length}`);
            }
            const callPromise = targetEntry.onSignal(targetPinName, signal);
            activeSyncSlot = prevSyncSlot;
            if (queuedToken != null) endWork(queuedToken);
            const result = await callPromise;
            updateNodeLiveValueOverlays(targetEntry);
            const sourceEntry = getNodeEntry(sourceNodeId);
            if (sourceEntry) updateNodeLiveValueOverlays(sourceEntry);
            if (targetType === 'threadFork' || targetType === 'merge' || targetType === 'waitIdle') {
                const elapsed = (performance.now() - startedAt).toFixed(2);
                logToConsole(`[Concurrency] [${targetNodeId}] (${targetType}) finished in ${elapsed} ms`);
            }
            return result;
        } catch (err) {
            activeSyncSlot = prevSyncSlot;
            if (queuedToken != null) endWork(queuedToken);
            reportNodeError(targetNodeId, err?.message || 'Execution error', signal);
            return false;
        } finally {
            activeSyncSlot = prevSyncSlot;
            activeEdges.delete(edgeId);
            if (slot) releaseWorkerSlot(slot);
        }
    };

    if (isStructuralNode) {
        return executeTargetWithSlot(null, null);
    }

    // Worker nodes enter the Ready Queue and run up to getWorkerPoolLimit() concurrently
    const queuedToken = beginWork(targetNodeId, signal.cycleId, { bindPoolSlot: false });
    if (runningWorkerSlots < getWorkerPoolLimit()) {
        const slot = { released: false };
        runningWorkerSlots++;
        return executeTargetWithSlot(slot, queuedToken);
    }

    return new Promise((resolve) => {
        readyQueue.push({
            runEpoch: signalEpoch,
            cycleId: signal.cycleId,
            isPostEnd: Boolean(signal.postEnd),
            startFn: (slot) => {
                executeTargetWithSlot(slot, queuedToken).then(resolve);
            },
            cancelFn: () => {
                endWork(queuedToken);
                resolve(null);
            }
        });
    });
}

/**
 * Emit a flow execution signal from an output pin to all wired target input pins concurrently.
 * Parallel branches run independently without locking one another.
 */
export async function emitSignal(sourceNodeId, outPinName, signal = {}) {
    if (!sourceNodeId) return [];
    if (signal?.returnCollector && signal.value !== undefined) {
        signal.returnCollector.hasValue = true;
        signal.returnCollector.value = signal.value;
    }

    const signalEpoch = signal.runEpoch ?? runEpoch;
    const cycleId = signal.cycleId ?? nextCycleId();
    if (!signal.postEnd && isCycleStopped(cycleId, signalEpoch)) return [];

    const sourceEntry = getNodeEntry(sourceNodeId);
    if (!sourceEntry) return [];

    const activeCanvas = sourceEntry.element?._flowCanvas || signal.canvas || canvasRef;
    if (!activeCanvas) return [];

    const wires = activeCanvas.getWiresFromPin(sourceNodeId, outPinName);
    if (wires.length === 0) return [];

    const tasks = wires.map((wire, branchIdx) => {
        if (!signal.postEnd && isCycleStopped(cycleId, signalEpoch)) return null;
        const targetNodeEl = wire.inPin.closest('.bp-node');
        const targetNodeId = targetNodeEl?.dataset.nodeId;
        const targetPinName = wire.inPin.dataset.pinName || 'exec_in';
        if (!targetNodeId) return null;

        const branchSignal = {
            ...signal,
            runEpoch: signalEpoch,
            cycleId,
            canvas: activeCanvas,
            threadId: signal.threadId ?? `T${branchIdx}`,
            sourceNodeId,
            sourcePinName: outPinName,
            sourcePinKind: wire.outPin?.dataset.pinKind || 'signal',
            targetPinName
        };

        return dispatchEdgeSignal({
            runEpoch: signalEpoch,
            sourceNodeId,
            sourcePinName: outPinName,
            targetNodeId,
            targetPinName,
            wire,
            signal: branchSignal
        });
    });

    return Promise.all(tasks);
}

/**
 * Forward button action: resumes all saved thread wires from their last checkpointed position
 * without re-executing nodes that already completed before the error.
 */
export async function resumeFromCheckpoint() {
    if (!canvasRef || !pausedState || pausedState.frontiers.length === 0) {
        logToConsole('Forward: No stopped thread checkpoints to resume.');
        return { ok: false, message: 'No stopped thread checkpoints to resume.' };
    }

    const frontiers = pausedState.frontiers.map(f => ({ ...f, signal: { ...f.signal } }));
    const resumeCycleId = pausedState.cycleId ?? nextCycleId();
    const resumeEpoch = beginNewProgramRun();

    logToConsole(`Forward: Resuming ${frontiers.length} checkpointed thread wire(s) at Cycle #${resumeCycleId}...`);

    const tasks = frontiers.map(f => {
        const wire = canvasRef.getWiresFromPin(f.sourceNodeId, f.sourcePinName)
            .find(w => w.inPin?.closest('.bp-node')?.dataset.nodeId === f.targetNodeId &&
                (w.inPin.dataset.pinName || 'exec_in') === f.targetPinName) || null;

        const resumedSignal = {
            ...f.signal,
            runEpoch: resumeEpoch,
            cycleId: resumeCycleId,
            sourceNodeId: f.sourceNodeId,
            sourcePinName: f.sourcePinName,
            targetPinName: f.targetPinName,
            resumed: true
        };

        return dispatchEdgeSignal({
            runEpoch: resumeEpoch,
            sourceNodeId: f.sourceNodeId,
            sourcePinName: f.sourcePinName,
            targetNodeId: f.targetNodeId,
            targetPinName: f.targetPinName,
            wire,
            signal: resumedSignal
        });
    });

    await Promise.all(tasks);
    return { ok: true, resumedCount: frontiers.length, cycleId: resumeCycleId };
}

/**
 * Phase 1: Reverse BFS from every End node to Start node(s) over active signal wires.
 */
function validateReverseEndToStart(canvas) {
    const nodeEls = Array.from(canvas.worldCanvas.querySelectorAll('.bp-node'))
        .filter(el => el.closest('.world-canvas') === canvas.worldCanvas);
    const startIds = new Set();
    const endIds = [];

    for (const el of nodeEls) {
        const nid = el.dataset.nodeId;
        const entry = nid ? getNodeEntry(nid) : null;
        const data = typeof entry?.getData === 'function' ? entry.getData() : null;
        if (data?.nodeType === 'start') startIds.add(nid);
        else if (data?.nodeType === 'end') endIds.push(nid);
    }

    if (startIds.size === 0) {
        return { ok: false, error: 'Phase 1 failed: No Start node found in workspace.' };
    }
    if (endIds.length === 0) {
        return { ok: false, error: 'Phase 1 failed: No End node found in workspace.' };
    }

    const revAdj = new Map();
    for (const w of canvas.wires) {
        if (!w.outPin?.isConnected || !w.inPin?.isConnected) continue;
        const isSig = w.outPin.dataset.pinKind === 'signal' || w.inPin.dataset.pinKind === 'signal';
        if (!isSig) continue;
        const srcId = w.outPin.closest('.bp-node')?.dataset.nodeId;
        const dstId = w.inPin.closest('.bp-node')?.dataset.nodeId;
        if (!srcId || !dstId) continue;
        if (!revAdj.has(dstId)) revAdj.set(dstId, []);
        revAdj.get(dstId).push(srcId);
    }

    const visited = new Set(endIds);
    const queue = [...endIds];
    const validStartIds = new Set();

    while (queue.length > 0) {
        const cur = queue.shift();
        if (startIds.has(cur)) validStartIds.add(cur);
        const preds = revAdj.get(cur) || [];
        for (const prev of preds) {
            if (!visited.has(prev)) {
                visited.add(prev);
                queue.push(prev);
            }
        }
    }

    if (validStartIds.size === 0) {
        return {
            ok: false,
            error: 'Phase 1 failed: No valid signal connection found in reverse from End node to Start node.'
        };
    }

    return { ok: true, startIds: Array.from(validStartIds), visitedCount: visited.size };
}

/**
 * Phase 2: Declare all non-input-signal initializer nodes (Include -> VarCreate -> CodeNode -> sFuncInit)
 * and load everything into managers before Phase 3 execution begins.
 */
export async function declareWorkspaceInitializers(canvas) {
    const orderRank = {
        includeGroup: 1,
        structDef: 1,
        LocalSpace: 2,
        GpuSpace: 2,
        varCreate: 3,
        structUse: 3,
        createArray: 3,
        createVector: 3,
        createMatrix: 3,
        gpuBuffer: 3,
        gpuCreateArray: 3,
        gpuCreateVector: 3,
        gpuCreateMatrix: 3,
        codeNode: 4,
        funcInit: 5,
        graphFuncArea: 5
    };

    const candidates = [];
    const nodeEls = Array.from(canvas.worldCanvas.querySelectorAll('.bp-node'))
        .filter(el => el.closest('.world-canvas') === canvas.worldCanvas);
    for (const el of nodeEls) {
        if (!el.classList.contains('gf-area-node') && el.querySelector('.wire-pin[data-pin="in"][data-pin-kind="signal"]')) continue;
        const nid = el.dataset.nodeId;
        const entry = nid ? getNodeEntry(nid) : null;
        if (!entry || typeof entry.declare !== 'function') continue;
        const data = typeof entry.getData === 'function' ? entry.getData() : null;
        const nType = data?.nodeType || '';
        candidates.push({ nid, el, entry, nType, rank: orderRank[nType] ?? 6 });
    }

    candidates.sort((a, b) => a.rank - b.rank);

    let declaredCount = 0;
    for (const item of candidates) {
        const res = await item.entry.declare();
        if (res && res.ok === false) {
            item.el.classList.add('bp-node--error');
            return {
                ok: false,
                error: `Phase 2 failed at [${item.nid}]: ${res.error || 'Declaration failed'}`
            };
        }
        declaredCount++;
    }
    return { ok: true, declaredCount };
}

/**
 * Start toolbar action:
 *  Phase 1: Reverse graph validation (End -> Start)
 *  Phase 2: Declare all non-signal initializer nodes into managers
 *  Phase 3: Run validated Start node(s) up to End
 */
export async function runThreePhaseStart(canvas) {
    const targetCanvas = canvas || canvasRef;
    if (!targetCanvas) return { ok: false, error: 'Canvas unavailable' };

    clearPausedState();
    clearLiveValueOverlays(targetCanvas);

    // Phase 0: Strict Pre-Execution Validator
    try {
        const snap = await serializeCanvasToFlowFiles(targetCanvas);
        const valRes = validateFlowBundle({
            definitions: snap.defs || snap.definitions || '',
            graph: snap.graph,
            layout: snap.layout
        });
        for (const w of (valRes.warnings || [])) {
            const loc = w.nodeId ? `[${w.nodeId}] ` : '';
            logToConsole(`[Validate WARN] ${loc}${w.message}${w.hint ? ` — Hint: ${w.hint}` : ''}`);
        }
        if (!valRes.ok) {
            for (const err of valRes.errors) {
                const loc = err.nodeId ? `[${err.nodeId}] ` : '';
                const pinTag = err.pin ? ` (pin: ${err.pin})` : '';
                logToConsole(`[Validate ERROR] ${loc}${err.message}${pinTag}${err.hint ? ` — Hint: ${err.hint}` : ''}`, true);
                if (err.nodeId && targetCanvas.worldCanvas) {
                    const el = Array.from(targetCanvas.worldCanvas.querySelectorAll('.bp-node'))
                        .find(n => n.dataset.nodeId === err.nodeId || n.dataset.flowId === err.nodeId);
                    el?.classList.add('bp-node--error');
                }
            }
            return {
                ok: false,
                error: valRes.errors[0]?.message || 'Pre-execution validation failed',
                validation: valRes
            };
        }
    } catch (valErr) {
        logToConsole(`[Validate WARN] Skipped pre-flight check: ${valErr?.message || valErr}`);
    }

    // Phase 1
    const p1 = validateReverseEndToStart(targetCanvas);
    if (!p1.ok) {
        logToConsole(p1.error, true);
        return p1;
    }
    logToConsole(`Start Phase 1 OK: Valid reverse path End -> Start (${p1.startIds.length} Start node(s)).`);

    // Phase 2
    const p2 = await declareWorkspaceInitializers(targetCanvas);
    if (!p2.ok) {
        logToConsole(p2.error, true);
        return p2;
    }
    logToConsole(`Start Phase 2 OK: Declared ${p2.declaredCount} initialization node(s) into managers.`);

    // Phase 3
    const sharedEpoch = beginNewProgramRun();
    logToConsole('Start Phase 3: Executing from Start node...');
    const startTasks = p1.startIds.map(sid => {
        const entry = getNodeEntry(sid);
        if (entry && typeof entry.start === 'function') {
            return entry.start({ sharedEpoch });
        }
        return Promise.resolve();
    });
    await Promise.all(startTasks);
    targetCanvas.worldCanvas.querySelectorAll('.bp-node').forEach(el => {
        const entry = el.dataset.nodeId ? getNodeEntry(el.dataset.nodeId) : null;
        if (entry) updateNodeLiveValueOverlays(entry);
    });
    return { ok: true };
}

/**
 * Surgical Block / Subgraph Execution: re-compiles only dirty definitions
 * and runs starting cleanly from the selected node without full workspace reset.
 */
export async function runPartialFromNode(nodeId, canvas = null) {
    const targetCanvas = canvas || canvasRef;
    if (!nodeId || !targetCanvas) {
        return { ok: false, error: 'Select a node first before Surgical Run.' };
    }
    const entry = getNodeEntry(nodeId);
    if (!entry) {
        return { ok: false, error: `Selected node [${nodeId}] is not active.` };
    }
    const data = typeof entry.getData === 'function' ? entry.getData() : {};
    const dim = String(data?.dimension || 'coding').toLowerCase() === 'gpu' ? 'gpu' : 'coding';
    const t0 = performance.now();
    clearPausedState();

    // Ensure dirty CodeNodes / sFuncs / GraphFuncs are compiled incrementally
    const depCheck = await ensureNodesCompiledForCall({
        dimension: dim,
        targetKind: 'all'
    });
    if (depCheck && depCheck.ok === false) {
        logToConsole(`[Surgical Run] [${nodeId}] dependency compile failed: ${depCheck.error || 'Unknown error'}`, true);
        return depCheck;
    }

    // Re-declare non-signal dirty initializer if the selected node itself declares runtime state
    if (typeof entry.declare === 'function') {
        const decRes = await entry.declare();
        if (decRes && decRes.ok === false) {
            entry.element?.classList.add('bp-node--error');
            logToConsole(`[Surgical Run] [${nodeId}] declare failed: ${decRes.error || 'Error'}`, true);
            return decRes;
        }
        updateNodeLiveValueOverlays(entry);
    }

    const epoch = beginNewProgramRun();
    const cycleId = nextCycleId();
    logToConsole(`[Surgical Run] Running subgraph from [${nodeId}] (${data?.nodeType || 'node'}, dim=${dim})...`);

    if (typeof entry.start === 'function') {
        await entry.start({ sharedEpoch: epoch });
    } else if (typeof entry.onSignal === 'function') {
        await entry.onSignal('exec_in', {
            runEpoch: epoch,
            cycleId,
            canvas: targetCanvas,
            threadId: 'Surgical',
            partial: true,
            sourceNodeId: nodeId,
            sourcePinName: 'exec_in',
            sourcePinKind: 'signal',
            targetPinName: 'exec_in'
        });
    }
    updateNodeLiveValueOverlays(entry);
    const ms = (performance.now() - t0).toFixed(2);
    logToConsole(`[Surgical Run] [${nodeId}] completed in ${ms} ms.`);
    return { ok: true, nodeId, elapsedMs: Number(ms) };
}
