import { getNodeEntry } from './getID.js';
import { logToConsole } from './consoleDock.js';
import { showWorkspaceSearchDialog } from './uiDialogs.js';

const MAX_DIMENSION_DEPTH = 12;

let handlers = {
    getActiveWorkspaceMeta: () => ({ title: '', dir: '' }),
    getActiveDimension: () => 'coding',
    getAllWorkspaceTargets: async () => [],
    resolveWorkspaceFlowBundle: async () => null,
    resolveDimensionMainBundle: async () => null,
    mutateWorkspaceFlow: async () => false,
    mutateDimensionMainFlow: async () => false,
    reconstructIntoHost: async () => ({}),
    declareInitializers: async () => ({ ok: true }),
    cleanupHostNodes: () => {},
    syncGlobalVarSpacesUI: async () => {}
};

let callDepth = 0;
let contextMutex = Promise.resolve();

function withContextLock(fn) {
    const run = contextMutex.then(fn, fn);
    contextMutex = run.catch(() => {});
    return run;
}

export function registerDimensionHandlers(nextHandlers = {}) {
    handlers = { ...handlers, ...nextHandlers };
}

export async function getAvailableDimensionWorkspaces() {
    try {
        return await handlers.getAllWorkspaceTargets();
    } catch (_) {
        return [];
    }
}

export async function promptTargetWorkspace({ excludeActive = true } = {}) {
    const raw = await getAvailableDimensionWorkspaces();
    const activeName = normalizeWsName(handlers.getActiveWorkspaceMeta()?.title || '');
    const items = raw.filter(it => {
        const name = normalizeWsName(typeof it === 'string' ? it : it?.name);
        return !excludeActive || !activeName || name !== activeName;
    });
    return showWorkspaceSearchDialog({
        title: 'Choose Target Workspace (Creates Get Signal + End Signal)',
        items,
        placeholder: 'Search workspace name...'
    });
}

export async function promptTargetDimension() {
    const items = [
        { name: 'gpu', source: 'GPU · Space/gpu/main' },
        { name: 'coding', source: 'Coding · Space/coding/main' }
    ];
    const picked = await showWorkspaceSearchDialog({
        title: 'Choose Target Dimension (Connects to target main)',
        items,
        placeholder: 'Search dimension (gpu, coding)...'
    });
    if (!picked) return '';
    return String(picked).trim().toLowerCase() === 'gpu' ? 'gpu' : 'coding';
}

function normalizeWsName(raw) {
    return String(raw || '').trim().toLowerCase();
}

function safePortalToken(portalId) {
    return String(portalId || 'portal').replace(/[^A-Za-z0-9_]/g, '_');
}

function qAttr(val) {
    const s = String(val ?? '')
        .replace(/\\/g, '\\\\')
        .replace(/"/g, '\\"')
        .replace(/\r/g, '\\r')
        .replace(/\n/g, '\\n');
    return `"${s}"`;
}

export function appendPortalPairToFlowTexts({ graph = '', layout = '' }, { portalId, sourceWorkspace = 'main' }) {
    const token = safePortalToken(portalId);
    const getId = `getsig_${token}`;
    const endId = `endsig_${token}`;

    const cleanGraph = String(graph || '@flow-meta type=graph version=1\n\n@wires\n@end');
    const existingPortals = (cleanGraph.match(/:\s*GetSignal\b/g) || []).length;
    const yPos = 100 + existingPortals * 230;

    const getLine = `@node ${getId} : GetSignal portalId=${qAttr(portalId)} fromWs=${qAttr(sourceWorkspace)} -> (exec_out:sig, val_out:data)`;
    const endLine = `@node ${endId} : EndSignal portalId=${qAttr(portalId)} fromWs=${qAttr(sourceWorkspace)} retVal="" -> (exec_out:sig, return_out:data)`;

    let nextGraph = cleanGraph;
    if (!nextGraph.includes(`@node ${getId} `)) {
        const wiresIdx = nextGraph.indexOf('@wires');
        if (wiresIdx >= 0) {
            nextGraph = `${nextGraph.slice(0, wiresIdx).trimEnd()}\n${getLine}\n${endLine}\n\n${nextGraph.slice(wiresIdx)}`;
        } else {
            nextGraph = `${nextGraph.trimEnd()}\n${getLine}\n${endLine}\n\n@wires\n@end\n`;
        }
    }

    let nextLayout = String(layout || '@flow-meta type=layout version=1\n@viewport panX=0 panY=0 zoom=1 globalScope=1\n\n');
    if (!nextLayout.includes(`@pos ${getId} `)) {
        nextLayout = `${nextLayout.trimEnd()}\n@pos ${getId} x=100 y=${yPos}\n@pos ${endId} x=520 y=${yPos}\n`;
    }

    return { graph: nextGraph, layout: nextLayout };
}

export function removePortalPairFromFlowTexts({ graph = '', layout = '' }, portalId) {
    const token = safePortalToken(portalId);
    const getId = `getsig_${token}`;
    const endId = `endsig_${token}`;

    const graphLines = String(graph || '').replace(/\r\n/g, '\n').split('\n');
    let inWires = false;
    const keptGraph = [];
    for (const line of graphLines) {
        const t = line.trim();
        if (t === '@wires') inWires = true;
        else if (t === '@end') inWires = false;

        if (t.startsWith(`@node ${getId} `) || t.startsWith(`@node ${endId} `)) continue;
        if (t.includes(`portalId=${qAttr(portalId)}`) && (t.includes(': GetSignal') || t.includes(': EndSignal'))) continue;
        if (inWires) {
            const wm = t.match(/^([A-Za-z0-9_]+)\./);
            const wm2 = t.match(/->\s*([A-Za-z0-9_]+)\./);
            if ((wm && (wm[1] === getId || wm[1] === endId)) || (wm2 && (wm2[1] === getId || wm2[1] === endId))) {
                continue;
            }
        }
        keptGraph.push(line);
    }

    const layoutLines = String(layout || '').replace(/\r\n/g, '\n').split('\n').filter(line => {
        const t = line.trim();
        return !t.startsWith(`@pos ${getId} `) && !t.startsWith(`@pos ${endId} `);
    });

    return { graph: keptGraph.join('\n'), layout: layoutLines.join('\n') };
}

export async function provisionPortalPairForNode({ targetWorkspace, portalId, sourceWorkspace = '' }) {
    const srcWs = sourceWorkspace || handlers.getActiveWorkspaceMeta()?.title || 'main';
    const ok = await handlers.mutateWorkspaceFlow(targetWorkspace, (texts) =>
        appendPortalPairToFlowTexts(texts, { portalId, sourceWorkspace: srcWs }),
    { action: 'provision', portalId, sourceWorkspace: srcWs });
    if (ok) {
        logToConsole(`Created locked Get Signal + End Signal in "${targetWorkspace}".`);
    } else {
        logToConsole(`Could not find target workspace "${targetWorkspace}" to place Get/End Signal.`, true);
    }
    return ok;
}

export async function removePortalPairForNode({ targetWorkspace, portalId }) {
    if (!targetWorkspace || !portalId) return false;
    const ok = await handlers.mutateWorkspaceFlow(targetWorkspace, (texts) =>
        removePortalPairFromFlowTexts(texts, portalId),
    { action: 'remove', portalId });
    if (ok) {
        logToConsole(`Removed paired Get Signal + End Signal from "${targetWorkspace}".`);
    }
    return ok;
}

export async function pickAndRelinkPortalTarget({ oldTarget, portalId }) {
    const nextTarget = await promptTargetWorkspace({ excludeActive: true });
    if (!nextTarget || nextTarget === oldTarget) return null;
    if (oldTarget) {
        await removePortalPairForNode({ targetWorkspace: oldTarget, portalId });
    }
    await provisionPortalPairForNode({ targetWorkspace: nextTarget, portalId });
    return nextTarget;
}

function createHeadlessStageCanvas() {
    const host = document.createElement('div');
    host.className = 'flow-dim-offscreen';
    host.style.cssText = 'position:fixed;left:-99999px;top:-99999px;width:1px;height:1px;overflow:hidden;pointer-events:none;';
    const worldCanvas = document.createElement('div');
    worldCanvas.className = 'world-canvas';
    host.appendChild(worldCanvas);
    document.body.appendChild(host);

    let wireIdCounter = 0;
    const stage = {
        viewport: host,
        worldCanvas,
        svg: null,
        wires: [],
        panX: 0,
        panY: 0,
        zoom: 1,
        targetPanX: 0,
        targetPanY: 0,
        targetZoom: 1,
        addNode(nodeEl, x = 0, y = 0) {
            nodeEl.style.left = `${x}px`;
            nodeEl.style.top = `${y}px`;
            nodeEl._flowCanvas = stage;
            worldCanvas.appendChild(nodeEl);
        },
        createWire(pinA, pinB) {
            if (!pinA || !pinB || pinA === pinB) return null;
            const outPin = pinA.dataset.pin === 'out' ? pinA : pinB;
            const inPin = pinA.dataset.pin === 'in' ? pinA : pinB;
            if (!outPin || !inPin || outPin.dataset.pin !== 'out' || inPin.dataset.pin !== 'in') return null;
            const outNode = outPin.closest('.bp-node');
            const inNode = inPin.closest('.bp-node');
            if (!outNode || !inNode || outNode === inNode) return null;
            const sourceId = outNode.dataset.nodeId || '';
            const sourcePin = outPin.dataset.pinName || '';
            const sourceKind = outPin.dataset.pinKind || 'data';
            if (sourceId) {
                inPin.dataset.connectedFromId = sourceId;
                inPin.dataset.connectedFromPin = sourcePin;
                inPin.dataset.connectedFromKind = sourceKind;
                inNode.dataset.sourceNodeId = sourceId;
            }
            const wire = { id: `dim_wire_${++wireIdCounter}`, outPin, inPin };
            stage.wires.push(wire);
            return wire;
        },
        removeWire(id) {
            const idx = stage.wires.findIndex(w => w.id === id);
            if (idx >= 0) stage.wires.splice(idx, 1);
        },
        getWiresFromPin(nodeId, outPinName = null) {
            return stage.wires.filter(w => {
                if (!w.outPin?.isConnected || !w.inPin?.isConnected) return false;
                const srcId = w.outPin.closest('.bp-node')?.dataset.nodeId;
                if (srcId !== nodeId) return false;
                if (outPinName && w.outPin.dataset.pinName !== outPinName) return false;
                return true;
            });
        },
        updateWires() {},
        scheduleWireUpdate() {},
        updateTransform() {},
        cancelZoomAnimation() {},
        resetZoom() {},
        getPinWorldCenter() { return { x: 0, y: 0 }; },
        destroy() {
            handlers.cleanupHostNodes(worldCanvas);
            host.remove();
        }
    };
    return stage;
}

function findMatchingGetSignals(rootEl, portalId) {
    const wantPortal = String(portalId || '').trim();
    const matches = [];
    rootEl.querySelectorAll('.get-signal-node').forEach(el => {
        const nid = el.dataset.nodeId;
        const entry = nid ? getNodeEntry(nid) : null;
        if (!entry || typeof entry.onDimensionSignal !== 'function') return;
        const data = typeof entry.getData === 'function' ? entry.getData() : {};
        if (!wantPortal || String(data.portalId || '').trim() === wantPortal) {
            matches.push(entry);
        }
    });
    return matches;
}

export async function dispatchDimensionSignal({
    targetWorkspace = '',
    portalId = '',
    payload = '',
    sourceNodeId = '',
    signal = {}
}) {
    const cleanTarget = String(targetWorkspace || '').trim();
    if (!cleanTarget) {
        return { ok: false, error: 'Send Signal: Target Workspace is required.' };
    }
    if (callDepth >= MAX_DIMENSION_DEPTH) {
        return { ok: false, error: `Send Signal: Max cross-workspace depth (${MAX_DIMENSION_DEPTH}) exceeded.` };
    }

    const activeMeta = handlers.getActiveWorkspaceMeta();
    const sourceWsName = activeMeta?.title || 'main';
    const srcEntry = sourceNodeId ? getNodeEntry(sourceNodeId) : null;
    const srcCanvas = srcEntry?.element?._flowCanvas || signal.canvas || null;

    if (normalizeWsName(cleanTarget) === normalizeWsName(sourceWsName) && srcCanvas?.worldCanvas) {
        const localTargets = findMatchingGetSignals(srcCanvas.worldCanvas, portalId);
        if (localTargets.length === 0) {
            return { ok: false, error: `Paired Get Signal not found in "${cleanTarget}".` };
        }
        callDepth++;
        try {
            let lastRet = payload;
            for (const entry of localTargets) {
                lastRet = await entry.onDimensionSignal({ payload, fromWorkspace: sourceWsName, signal });
            }
            return { ok: true, returnValue: lastRet, matchedCount: localTargets.length, targetWorkspace: cleanTarget };
        } finally {
            callDepth--;
        }
    }

    const bundle = await handlers.resolveWorkspaceFlowBundle(cleanTarget);
    if (!bundle) {
        return { ok: false, error: `Send Signal: Workspace "${cleanTarget}" not found in open tabs or Space.` };
    }

    return withContextLock(async () => {
        callDepth++;
        let pushedBackendCtx = false;
        let offscreen = null;
        try {
            const pushRes = await fetch('app://func?Call=ws&CMD=pushContext');
            const pushJson = JSON.parse((await pushRes.text()).trim());
            pushedBackendCtx = Boolean(pushJson?.ok);

            offscreen = createHeadlessStageCanvas();
            await handlers.reconstructIntoHost({
                definitions: bundle.definitions || bundle.defs || '',
                graph: bundle.graph || '',
                layout: bundle.layout || ''
            }, offscreen, { resetRuntime: false, preserveGlobal: true });

            const initRes = await handlers.declareInitializers(offscreen);
            if (initRes && initRes.ok === false) {
                return { ok: false, error: `Target workspace [${cleanTarget}] init failed: ${initRes.error}` };
            }

            const targets = findMatchingGetSignals(offscreen.worldCanvas, portalId);
            if (targets.length === 0) {
                return {
                    ok: false,
                    error: `Paired Get Signal not found in workspace "${cleanTarget}".`
                };
            }

            let finalReturn = payload;
            for (const entry of targets) {
                finalReturn = await entry.onDimensionSignal({
                    payload,
                    fromWorkspace: sourceWsName,
                    signal: { ...signal, canvas: offscreen }
                });
            }

            return {
                ok: true,
                returnValue: finalReturn,
                matchedCount: targets.length,
                targetWorkspace: cleanTarget
            };
        } catch (err) {
            logToConsole(`Dimension jump error [${cleanTarget}]: ${err.message}`, true);
            return { ok: false, error: err.message };
        } finally {
            if (offscreen) offscreen.destroy();
            if (pushedBackendCtx) {
                try { await fetch('app://func?Call=ws&CMD=popContext'); } catch (_) {}
            }
            try { await handlers.syncGlobalVarSpacesUI(); } catch (_) {}
            callDepth--;
        }
    });
}

// =========================================================================
// Cross-Dimension Main Connectors (Send Dimension -> Get Dimension -> End Dimension)
// =========================================================================

function formatSigOutList(pinCount) {
    const n = Math.max(1, Math.min(16, parseInt(pinCount, 10) || 1));
    const items = [];
    for (let i = 1; i <= n; i++) items.push(`sig_out_${i}:sig`);
    return `(${items.join(', ')})`;
}

export function appendDimConnectorPairToFlowTexts(
    { graph = '', layout = '' },
    { portalId, fromDimension = 'coding', targetDimension = 'gpu', pinCount = 1 }
) {
    const token = safePortalToken(portalId);
    const getId = `getdim_${token}`;
    const endId = `enddim_${token}`;
    const count = Math.max(1, Math.min(16, parseInt(pinCount, 10) || 1));
    const sigOut = formatSigOutList(count);

    const cleanGraph = String(graph || '@flow-meta type=graph version=1\n\n@wires\n@end');
    const existingCount = (cleanGraph.match(/:\s*Get(Signal|Dimension)\b/g) || []).length;
    const yPos = 100 + existingCount * 240;

    const getLine = `@node ${getId} : GetDimension portalId=${qAttr(portalId)} fromDim=${qAttr(fromDimension)} targetDim=${qAttr(targetDimension)} pinCount=${count} -> ${sigOut}`;
    const endLine = `@node ${endId} : EndDimension portalId=${qAttr(portalId)} fromDim=${qAttr(fromDimension)} targetDim=${qAttr(targetDimension)} pinCount=${count} -> ${sigOut}`;

    const defaultWire = `${getId}.sig_out_1 -> ${endId}.sig_in_1`;
    let nextGraph = cleanGraph;
    if (!nextGraph.includes(`@node ${getId} `)) {
        const wiresIdx = nextGraph.indexOf('@wires');
        if (wiresIdx >= 0) {
            nextGraph = `${nextGraph.slice(0, wiresIdx).trimEnd()}\n${getLine}\n${endLine}\n\n${nextGraph.slice(wiresIdx)}`;
        } else {
            nextGraph = `${nextGraph.trimEnd()}\n${getLine}\n${endLine}\n\n@wires\n@end\n`;
        }
    }
    if (!nextGraph.includes(defaultWire)) {
        const endWiresIdx = nextGraph.lastIndexOf('@end');
        if (endWiresIdx >= 0) {
            nextGraph = `${nextGraph.slice(0, endWiresIdx).trimEnd()}\n${defaultWire}\n${nextGraph.slice(endWiresIdx)}`;
        } else {
            nextGraph = `${nextGraph.trimEnd()}\n${defaultWire}\n`;
        }
    }

    let nextLayout = String(layout || '@flow-meta type=layout version=1\n@viewport panX=0 panY=0 zoom=1 globalScope=1\n\n');
    if (!nextLayout.includes(`@pos ${getId} `)) {
        nextLayout = `${nextLayout.trimEnd()}\n@pos ${getId} x=100 y=${yPos}\n@pos ${endId} x=520 y=${yPos}\n`;
    }

    return { graph: nextGraph, layout: nextLayout };
}

export function updateDimConnectorPinCountInFlowTexts({ graph = '', layout = '' }, portalId, pinCount) {
    const token = safePortalToken(portalId);
    const getId = `getdim_${token}`;
    const endId = `enddim_${token}`;
    const count = Math.max(1, Math.min(16, parseInt(pinCount, 10) || 1));
    const sigOut = formatSigOutList(count);

    const graphLines = String(graph || '').replace(/\r\n/g, '\n').split('\n');
    let inWires = false;
    const outLines = [];

    for (const line of graphLines) {
        const t = line.trim();
        if (t === '@wires') {
            inWires = true;
            outLines.push(line);
            continue;
        }
        if (t === '@end') {
            inWires = false;
            outLines.push(line);
            continue;
        }

        if (!inWires && t.includes(`portalId=${qAttr(portalId)}`) && (t.includes(': GetDimension') || t.includes(': EndDimension'))) {
            let updated = line.replace(/\bpinCount=\d+/, `pinCount=${count}`);
            if (!/\bpinCount=\d+/.test(updated)) {
                updated = updated.replace(/\s*->\s*\([^)]*\)\s*$/, ` pinCount=${count} -> ${sigOut}`);
            } else {
                updated = updated.replace(/->\s*\([^)]*\)\s*$/, `-> ${sigOut}`);
            }
            outLines.push(updated);
            continue;
        }

        if (inWires) {
            const wm = t.match(/^([A-Za-z0-9_]+)\.sig_(?:in|out)_(\d+)\s*->\s*([A-Za-z0-9_]+)\.sig_(?:in|out)_(\d+)/);
            const dropOut = t.match(new RegExp(`^(${getId}|${endId})\\.sig_out_(\\d+)\\b`));
            const dropIn = t.match(new RegExp(`->\\s*(${getId}|${endId})\\.sig_in_(\\d+)\\b`));
            if ((dropOut && parseInt(dropOut[2], 10) > count) || (dropIn && parseInt(dropIn[2], 10) > count)) {
                continue;
            }
            void wm;
        }

        outLines.push(line);
    }

    return { graph: outLines.join('\n'), layout };
}

export function removeDimConnectorPairFromFlowTexts({ graph = '', layout = '' }, portalId) {
    const token = safePortalToken(portalId);
    const getId = `getdim_${token}`;
    const endId = `enddim_${token}`;

    const graphLines = String(graph || '').replace(/\r\n/g, '\n').split('\n');
    let inWires = false;
    const keptGraph = [];
    for (const line of graphLines) {
        const t = line.trim();
        if (t === '@wires') inWires = true;
        else if (t === '@end') inWires = false;

        if (t.startsWith(`@node ${getId} `) || t.startsWith(`@node ${endId} `)) continue;
        if (t.includes(`portalId=${qAttr(portalId)}`) && (t.includes(': GetDimension') || t.includes(': EndDimension'))) continue;
        if (inWires) {
            const wm = t.match(/^([A-Za-z0-9_]+)\./);
            const wm2 = t.match(/->\s*([A-Za-z0-9_]+)\./);
            if ((wm && (wm[1] === getId || wm[1] === endId)) || (wm2 && (wm2[1] === getId || wm2[1] === endId))) {
                continue;
            }
        }
        keptGraph.push(line);
    }

    const layoutLines = String(layout || '').replace(/\r\n/g, '\n').split('\n').filter(line => {
        const t = line.trim();
        return !t.startsWith(`@pos ${getId} `) && !t.startsWith(`@pos ${endId} `);
    });

    return { graph: keptGraph.join('\n'), layout: layoutLines.join('\n') };
}

export async function provisionDimensionPortalPair({
    targetDimension = 'gpu',
    portalId = '',
    fromDimension = '',
    pinCount = 1
}) {
    const srcDim = fromDimension || handlers.getActiveDimension?.() || 'coding';
    const targetDim = String(targetDimension || '').trim().toLowerCase() === 'gpu' ? 'gpu' : 'coding';
    const ok = await handlers.mutateDimensionMainFlow(targetDim, (texts) =>
        appendDimConnectorPairToFlowTexts(texts, {
            portalId,
            fromDimension: srcDim,
            targetDimension: targetDim,
            pinCount
        }),
    { action: 'provisionDim', portalId, fromDimension: srcDim, targetDimension: targetDim, pinCount });

    if (ok) {
        logToConsole(`Created locked Get Dimension + End Dimension in "${targetDim}/main".`);
    } else {
        logToConsole(`Failed to place Get/End Dimension in "${targetDim}/main".`, true);
    }
    return ok;
}

export async function syncDimensionPortalPinCount({ targetDimension, portalId, pinCount }) {
    if (!targetDimension || !portalId) return false;
    const targetDim = String(targetDimension).trim().toLowerCase() === 'gpu' ? 'gpu' : 'coding';
    const ok = await handlers.mutateDimensionMainFlow(targetDim, (texts) =>
        updateDimConnectorPinCountInFlowTexts(texts, portalId, pinCount),
    { action: 'syncPins', portalId, pinCount });
    if (ok) {
        logToConsole(`Synced ${pinCount} signal pin(s) to Get/End Dimension in "${targetDim}/main".`);
    }
    return ok;
}

export async function removeDimensionPortalPair({ targetDimension, portalId }) {
    if (!targetDimension || !portalId) return false;
    const targetDim = String(targetDimension).trim().toLowerCase() === 'gpu' ? 'gpu' : 'coding';
    const ok = await handlers.mutateDimensionMainFlow(targetDim, (texts) =>
        removeDimConnectorPairFromFlowTexts(texts, portalId),
    { action: 'removeDim', portalId });
    if (ok) {
        logToConsole(`Removed paired Get/End Dimension from "${targetDim}/main".`);
    }
    return ok;
}

function findMatchingGetDimensionNodes(rootEl, portalId) {
    const wantPortal = String(portalId || '').trim();
    const matches = [];
    rootEl.querySelectorAll('.get-dimension-node').forEach(el => {
        const nid = el.dataset.nodeId;
        const entry = nid ? getNodeEntry(nid) : null;
        if (!entry || typeof entry.onDimensionPinSignal !== 'function') return;
        const data = typeof entry.getData === 'function' ? entry.getData() : {};
        if (!wantPortal || String(data.portalId || '').trim() === wantPortal) {
            matches.push(entry);
        }
    });
    return matches;
}

export async function dispatchDimensionPinSignal({
    targetDimension = 'gpu',
    portalId = '',
    pinIndex = 1,
    sourceNodeId = '',
    signal = {}
}) {
    const cleanDim = String(targetDimension || '').trim().toLowerCase() === 'gpu' ? 'gpu' : 'coding';
    if (callDepth >= MAX_DIMENSION_DEPTH) {
        return { ok: false, error: `Send Dimension: Max cross-dimension depth (${MAX_DIMENSION_DEPTH}) exceeded.` };
    }

    const activeMeta = handlers.getActiveWorkspaceMeta();
    const activeDim = String(handlers.getActiveDimension?.() || 'coding').toLowerCase();
    const isActiveTargetMain = activeDim === cleanDim && String(activeMeta?.title || '').trim().toLowerCase() === 'main';
    const srcEntry = sourceNodeId ? getNodeEntry(sourceNodeId) : null;
    const srcCanvas = srcEntry?.element?._flowCanvas || signal.canvas || null;

    if (isActiveTargetMain && srcCanvas?.worldCanvas) {
        const localTargets = findMatchingGetDimensionNodes(srcCanvas.worldCanvas, portalId);
        if (localTargets.length === 0) {
            return { ok: false, error: `Paired Get Dimension not found in "${cleanDim}/main".` };
        }
        callDepth++;
        try {
            let retPin = pinIndex;
            for (const entry of localTargets) {
                const r = await entry.onDimensionPinSignal({ pinIndex, fromDimension: activeDim, signal });
                if (r?.returnPinIndex) retPin = r.returnPinIndex;
            }
            return { ok: true, returnPinIndex: retPin, matchedCount: localTargets.length, targetDimension: cleanDim };
        } finally {
            callDepth--;
        }
    }

    const bundle = await handlers.resolveDimensionMainBundle(cleanDim);
    if (!bundle) {
        return { ok: false, error: `Send Dimension: "${cleanDim}/main" workshop not found.` };
    }

    return withContextLock(async () => {
        callDepth++;
        let pushedBackendCtx = false;
        let offscreen = null;
        try {
            const pushRes = await fetch('app://func?Call=ws&CMD=pushContext');
            const pushJson = JSON.parse((await pushRes.text()).trim());
            pushedBackendCtx = Boolean(pushJson?.ok);

            offscreen = createHeadlessStageCanvas();
            await handlers.reconstructIntoHost({
                definitions: bundle.definitions || bundle.defs || '',
                graph: bundle.graph || '',
                layout: bundle.layout || ''
            }, offscreen, { resetRuntime: false, preserveGlobal: true });

            const initRes = await handlers.declareInitializers(offscreen);
            if (initRes && initRes.ok === false) {
                return { ok: false, error: `Target [${cleanDim}/main] init failed: ${initRes.error}` };
            }

            const targets = findMatchingGetDimensionNodes(offscreen.worldCanvas, portalId);
            if (targets.length === 0) {
                return { ok: false, error: `Paired Get Dimension not found in "${cleanDim}/main".` };
            }

            let retPin = pinIndex;
            for (const entry of targets) {
                const r = await entry.onDimensionPinSignal({
                    pinIndex,
                    fromDimension: activeDim,
                    signal: { ...signal, canvas: offscreen }
                });
                if (r?.returnPinIndex) retPin = r.returnPinIndex;
            }

            return {
                ok: true,
                returnPinIndex: retPin,
                matchedCount: targets.length,
                targetDimension: cleanDim
            };
        } catch (err) {
            logToConsole(`Dimension connector error [${cleanDim}/main]: ${err.message}`, true);
            return { ok: false, error: err.message };
        } finally {
            if (offscreen) offscreen.destroy();
            if (pushedBackendCtx) {
                try { await fetch('app://func?Call=ws&CMD=popContext'); } catch (_) {}
            }
            try { await handlers.syncGlobalVarSpacesUI(); } catch (_) {}
            callDepth--;
        }
    });
}
