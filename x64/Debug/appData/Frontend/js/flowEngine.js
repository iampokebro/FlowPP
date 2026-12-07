import { getNodeEntry, getNodePinValue } from './getID.js';

let canvasRef = null;
let cycleCounter = 0;
let threadCounter = 0;
let runEpoch = 0;

const stoppedCycles = new Set();
const activeWorkTokens = new Map(); // tokenId -> { nodeId, cycleId, startedAt }
const activityListeners = new Set();
const haltListeners = new Set();
let workSeq = 0;

export function bindFlowCanvas(canvas) {
    canvasRef = canvas;
}

export function getRunEpoch() {
    return runEpoch;
}

export function beginNewProgramRun() {
    runEpoch++;
    stoppedCycles.clear();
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

export function beginWork(nodeId, cycleId) {
    const token = ++workSeq;
    activeWorkTokens.set(token, { nodeId, cycleId, startedAt: performance.now() });
    notifyActivity();
    return token;
}

export function endWork(token) {
    if (token != null && activeWorkTokens.delete(token)) {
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
 * Immediately halt the active program run and all threads when any branch hits End.
 */
export function haltProgram(cycleId = null, reason = 'End reached') {
    if (cycleId != null) stopCycle(cycleId);
    runEpoch++;
    haltListeners.forEach(fn => {
        try { fn({ cycleId, reason, runEpoch }); } catch (_) { /* isolate */ }
    });
    notifyActivity();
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

/**
 * Emit a flow execution signal from an output pin to all wired target input pins concurrently.
 * Parallel branches run independently without locking one another.
 */
export async function emitSignal(sourceNodeId, outPinName, signal = {}) {
    if (!canvasRef || !sourceNodeId) return [];
    const signalEpoch = signal.runEpoch ?? runEpoch;
    const cycleId = signal.cycleId ?? nextCycleId();
    if (!signal.postEnd && isCycleStopped(cycleId, signalEpoch)) return [];

    const sourceEntry = getNodeEntry(sourceNodeId);
    if (!sourceEntry) return [];

    const wires = canvasRef.getWiresFromPin(sourceNodeId, outPinName);
    if (wires.length === 0) return [];

    const tasks = wires.map(async (wire, branchIdx) => {
        if (!signal.postEnd && isCycleStopped(cycleId, signalEpoch)) return null;
        pulseWire(wire);

        const targetNodeEl = wire.inPin.closest('.bp-node');
        const targetNodeId = targetNodeEl?.dataset.nodeId;
        const targetPinName = wire.inPin.dataset.pinName || 'exec_in';
        if (!targetNodeId) return null;

        const targetEntry = getNodeEntry(targetNodeId);
        if (!targetEntry || typeof targetEntry.onSignal !== 'function') return null;

        const branchSignal = {
            ...signal,
            runEpoch: signalEpoch,
            cycleId,
            threadId: signal.threadId ?? `T${branchIdx}`,
            sourceNodeId,
            sourcePinName: outPinName,
            targetPinName
        };

        return targetEntry.onSignal(targetPinName, branchSignal);
    });

    return Promise.all(tasks);
}
