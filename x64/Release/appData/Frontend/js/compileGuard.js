import { getNodeEntry } from './getID.js';

const compilingNodeIds = new Set();

/**
 * Tracks signature changes for a compilable node so callers and Phase 2 Start
 * only recompile when source code, signature, or subgraph structure changed.
 */
export function createCompileState(getSignatureFn, compileFn, onDirtyChange = null) {
    let lastCompiledSig = null;

    const getCurrentSig = () => {
        try {
            return String(getSignatureFn?.() ?? '');
        } catch (_) {
            return '';
        }
    };

    const isDirty = () => lastCompiledSig === null || getCurrentSig() !== lastCompiledSig;

    const markCompiled = () => {
        lastCompiledSig = getCurrentSig();
        onDirtyChange?.(false);
    };

    const invalidate = () => {
        lastCompiledSig = null;
        onDirtyChange?.(true);
    };

    const syncDirtyUi = () => {
        onDirtyChange?.(isDirty());
    };

    const ensureCompiled = async ({ force = false } = {}) => {
        if (!force && !isDirty()) {
            return { ok: true, compiledNow: false };
        }
        const res = await compileFn();
        if (res?.ok) {
            markCompiled();
        }
        return { ...(res || { ok: false }), compiledNow: true };
    };

    return {
        isDirty,
        markCompiled,
        invalidate,
        syncDirtyUi,
        ensureCompiled
    };
}

/**
 * Checks live workspace nodes in `dimension` and compiles any updated/uncompiled
 * targets before a caller or dependent node executes.
 */
export async function ensureNodesCompiledForCall({
    dimension = 'coding',
    targetKind = 'any', // 'codeNode' | 'sFunc' | 'graphFunc' | 'all' | 'any'
    funcName = '',
    codeNodeName = '',
    excludeNodeId = ''
} = {}) {
    const dim = String(dimension || 'coding').trim().toLowerCase() === 'gpu' ? 'gpu' : 'coding';
    const wantFn = String(funcName || '').trim();
    const wantMod = String(codeNodeName || '').trim();
    const nodeEls = Array.from(document.querySelectorAll('.bp-node'));

    const codeNodes = [];
    const funcInits = [];
    const graphFuncs = [];

    for (const el of nodeEls) {
        const nid = el.dataset.nodeId;
        if (!nid || nid === excludeNodeId || compilingNodeIds.has(nid)) continue;
        const entry = getNodeEntry(nid);
        if (!entry || typeof entry.ensureCompiled !== 'function') continue;
        const data = typeof entry.getData === 'function' ? entry.getData() : null;
        if (!data) continue;
        const nodeDim = String(data.dimension || 'coding').trim().toLowerCase() === 'gpu' ? 'gpu' : 'coding';
        if (nodeDim !== dim) continue;

        if (data.nodeType === 'codeNode') {
            codeNodes.push({ nid, entry, data });
        } else if (data.nodeType === 'funcInit') {
            funcInits.push({ nid, entry, data });
        } else if (data.nodeType === 'graphFuncArea') {
            graphFuncs.push({ nid, entry, data });
        }
    }

    const compileTarget = async (item) => {
        if (!item?.entry?.isDirty?.()) return { ok: true, compiledNow: false };
        compilingNodeIds.add(item.nid);
        try {
            return await item.entry.ensureCompiled();
        } finally {
            compilingNodeIds.delete(item.nid);
        }
    };

    // 1. Always refresh dirty Code Nodes in the active dimension first (needed for !fn() and Custom calls)
    for (const cn of codeNodes) {
        if (wantMod && cn.data.name !== wantMod && targetKind === 'codeNode') continue;
        const res = await compileTarget(cn);
        if (!res?.ok) {
            return {
                ok: false,
                failedNodeId: cn.nid,
                error: res?.error || `Auto-compile failed in Code Node [${cn.data.name || cn.nid}]`
            };
        }
    }

    // 2. If calling an sFunc (or dependency scan), compile any matching dirty FuncInit
    if (targetKind === 'sFunc' || targetKind === 'all' || targetKind === 'any') {
        for (const fi of funcInits) {
            if (wantFn && fi.data.fName !== wantFn && targetKind === 'sFunc') continue;
            const res = await compileTarget(fi);
            if (!res?.ok) {
                return {
                    ok: false,
                    failedNodeId: fi.nid,
                    error: res?.error || `Auto-compile failed in Function [${fi.data.fName || fi.nid}]`
                };
            }
        }
    }

    // 3. If calling a Graph Function (or dependency scan), compile any matching dirty GraphFuncArea
    if (targetKind === 'graphFunc' || targetKind === 'all' || targetKind === 'any') {
        for (const gf of graphFuncs) {
            if (wantFn && gf.data.fnName !== wantFn && targetKind === 'graphFunc') continue;
            const res = await compileTarget(gf);
            if (!res?.ok) {
                return {
                    ok: false,
                    failedNodeId: gf.nid,
                    error: res?.error || `Auto-compile failed in Graph Function [${gf.data.fnName || gf.nid}]`
                };
            }
        }
    }

    return { ok: true };
}
