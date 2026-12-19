import { getID, getNodeEntry, registerNode, unregisterNode } from './getID.js';
import { getGlobalScope, setGlobalScope, clampScope } from './scopeRegistry.js';
import { getCachedVarSpaces, fetchVarSpaces } from './varSpaceRegistry.js';
import { getRegisteredIncludeGroups, registerIncludeGroup } from './includeGroupRegistry.js';
import { getRegisteredSFuncs, registerSFunc, clearRegisteredSFuncs, syncSFuncsFromBackend } from './sFuncRegistry.js';
import { getRegisteredCustomFuncs, setCustomFunctionsForNode, clearCustomFunctions, syncCustomFuncsFromBackend } from './customFuncRegistry.js';
import { clearGraphFuncs } from './graphFuncRegistry.js';
import { pushStructToBackend, syncStructsFromBackend, upsertStructDef } from './structRegistry.js';
import { getFullAstCache, getProjectConfig } from './projectRegistry.js';
import { logToConsole } from './consoleDock.js';
import { parseKeyValuePairs, parseArgsList } from './flowToCppCompiler.js';
import { computeAutoLayoutPositions, needsAutoLayout } from './autoLayout.js';
import {
    buildInitializerNode,
    buildFunctionCallNode,
    buildLocalSpaceNode,
    buildSFuncNode,
    buildVariableNode,
    buildStartNode,
    buildEndNode,
    buildIfElseNode,
    buildThreadNode,
    buildWaitIdleNode,
    buildIncludeNode,
    buildCodeNode,
    buildLineNode,
    buildSendSignalNode,
    buildGetSignalNode,
    buildEndSignalNode,
    buildSendDimensionNode,
    buildGetDimensionNode,
    buildEndDimensionNode,
    buildGpuBufferNode,
    buildGpuDispatchNode,
    buildCollectionVarNode,
    buildVectorPushBackNode,
    buildForLoopNode,
    buildWhileLoopNode,
    buildGraphFuncAreaNode,
    buildGraphFuncCallNode,
    buildAreaVarNode,
    buildMergeNode,
    buildStructNode,
    buildUseStructNode
} from './nodes.js';

let wsState = {
    mode: 'debug', // 'debug' | 'release'
    autoLoadCache: false,
    cacheDir: '',
    hasCache: false,
    projectsRoot: 'C:/',
    masterDir: '',
    lastProjectDir: ''
};
const wsListeners = new Set();

function notifyWsListeners() {
    for (const cb of wsListeners) {
        try { cb({ ...wsState }); } catch (err) { console.error(err); }
    }
}

export function getWorkspaceState() {
    return { ...wsState };
}

export function subscribeWorkspaceState(cb) {
    wsListeners.add(cb);
    return () => wsListeners.delete(cb);
}

export async function fetchWorkspaceState() {
    try {
        const res = await fetch('app://func?Call=ws&CMD=getState');
        const data = JSON.parse((await res.text()).trim());
        if (data?.ok) {
            wsState = { ...wsState, ...data };
            notifyWsListeners();
        }
    } catch (err) {
        console.warn('Workspace state fetch error:', err);
    }
    return getWorkspaceState();
}

export async function setWorkspaceMode({ mode, autoLoadCache, root, masterDir } = {}) {
    const params = ['Call=ws', 'CMD=setMode'];
    if (mode) params.push(`Mode=${encodeURIComponent(mode)}`);
    if (typeof autoLoadCache === 'boolean') params.push(`AutoLoad=${autoLoadCache ? 1 : 0}`);
    if (root) params.push(`Root=${encodeURIComponent(root)}`);
    if (masterDir) params.push(`MasterDir=${encodeURIComponent(masterDir)}`);
    const res = await fetch(`app://func?${params.join('&')}`);
    const data = JSON.parse((await res.text()).trim());
    if (data?.ok) {
        wsState = { ...wsState, ...data };
        notifyWsListeners();
    }
    return getWorkspaceState();
}

export async function resetWorkspaceRuntime() {
    try {
        await fetch('app://func?Call=ws&CMD=resetRuntime');
    } catch (_) {
        // Ignore offline
    }
    clearRegisteredSFuncs();
    clearCustomFunctions();
    clearGraphFuncs();
    await fetchVarSpaces();
}

export async function browseMasterFolder(initialDir = '') {
    const init = initialDir || wsState.masterDir || wsState.projectsRoot || 'C:/';
    try {
        const res = await fetch(`app://func?Call=browse&Mode=master&InitialDir=${encodeURIComponent(init)}`);
        const picked = (await res.text()).trim();
        if (picked) {
            await setWorkspaceMode({ masterDir: picked });
        }
        return picked;
    } catch (_) {
        return '';
    }
}

export async function scanMasterWorkspaces(masterDir = '') {
    const q = masterDir
        ? `app://func?Call=ws&CMD=scanMaster&MasterDir=${encodeURIComponent(masterDir)}`
        : 'app://func?Call=ws&CMD=scanMaster';
    const res = await fetch(q);
    return JSON.parse((await res.text()).trim());
}

export async function readFlowFile(dir, fileName) {
    const res = await fetch(
        `app://func?Call=ws&CMD=readFlowFile&Dir=${encodeURIComponent(dir || '')}&File=${encodeURIComponent(fileName)}`
    );
    return JSON.parse((await res.text()).trim());
}

export async function writeFlowFile(dir, fileName, content) {
    const body = `Call=ws&CMD=writeFlowFile&Dir=${encodeURIComponent(dir || '')}&File=${encodeURIComponent(fileName)}&Content=${encodeURIComponent(content ?? '')}`;
    const res = await fetch('app://func?Call=ws&CMD=writeFlowFile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
        body
    });
    return JSON.parse((await res.text()).trim());
}

export async function createWorkspaceFolder({ parentDir, name, kind = 'workshop' }) {
    const res = await fetch(
        `app://func?Call=ws&CMD=createFolder&ParentDir=${encodeURIComponent(parentDir || '')}&Name=${encodeURIComponent(name || '')}&Kind=${encodeURIComponent(kind)}`
    );
    return JSON.parse((await res.text()).trim());
}

export async function renameWorkspaceFolder(dir, newName) {
    const res = await fetch(
        `app://func?Call=ws&CMD=renameFolder&Dir=${encodeURIComponent(dir || '')}&NewName=${encodeURIComponent(newName || '')}`
    );
    return JSON.parse((await res.text()).trim());
}

function qAttr(val) {
    const s = String(val ?? '')
        .replace(/\\/g, '\\\\')
        .replace(/"/g, '\\"')
        .replace(/\r/g, '\\r')
        .replace(/\n/g, '\\n');
    return `"${s}"`;
}

function isSyncFlagLine(trimmed) {
    const low = String(trimmed || '').trim().toLowerCase();
    return low === 'update' || low === 'updated' ||
        low === '# update' || low === '# updated' ||
        low === '@update' || low === '@updated' ||
        low === '@flow-sync update' || low === '@flow-sync updated';
}

function formatBlockHeaderName(raw) {
    const s = String(raw || '').trim();
    if (!s || /[\s"=()[\]{}]/.test(s)) return qAttr(s);
    return s;
}

function readBlockHeaderName(rest) {
    const t = String(rest || '').trim();
    if (t.startsWith('"')) {
        let i = 1;
        while (i < t.length) {
            if (t[i] === '\\' && i + 1 < t.length) { i += 2; continue; }
            if (t[i] === '"') break;
            i++;
        }
        return unqAttr(t.slice(1, i));
    }
    return t.split(/\s+/)[0] || '';
}

function unqAttr(raw) {
    let out = '';
    for (let i = 0; i < raw.length; i++) {
        if (raw[i] === '\\' && i + 1 < raw.length) {
            const n = raw[++i];
            if (n === 'n') out += '\n';
            else if (n === 'r') out += '\r';
            else if (n === 't') out += '\t';
            else out += n;
        } else {
            out += raw[i];
        }
    }
    return out;
}

function describeOutputsForNode(nodeEl, data) {
    const pins = Array.from(nodeEl.querySelectorAll('.wire-pin[data-pin="out"]'));
    if (pins.length === 0) return '()';
    const rType = data.returnType || data.rType || data.varType || 'data';
    const items = pins.map(p => {
        const pName = p.dataset.pinName || 'out';
        const kind = p.dataset.pinKind || 'data';
        if (kind === 'signal') return `${pName}:sig`;
        if (pName === 'return_out' || pName === 'var_out') return `${pName}:${rType}`;
        return `${pName}:${kind}`;
    });
    return `(${items.join(', ')})`;
}

function serializeSingleNodeRecord({
    nodeEl,
    nid,
    defsLines,
    graphLines,
    layoutLines,
    seenCodeNodes,
    seenSFuncs,
    seenStructs,
    linePrefix = '@node',
    posPrefix = '@pos'
}) {
    const entry = getNodeEntry(nid);
    const data = (typeof entry?.getData === 'function' ? entry.getData() : null) || {};
    const nType = data.nodeType || 'unknown';
    const outSig = describeOutputsForNode(nodeEl, data);

    const x = Math.round(parseFloat(nodeEl.style.left) || 0);
    const y = Math.round(parseFloat(nodeEl.style.top) || 0);
    layoutLines.push(`${posPrefix} ${nid} x=${x} y=${y}`);

    if (nType === 'codeNode') {
        const cname = data.name || 'CustomModule';
        const cdim = data.dimension === 'gpu' ? 'gpu' : 'coding';
        const cnKey = `${cdim}:${cname}`;
        if (!seenCodeNodes.has(cnKey)) {
            seenCodeNodes.add(cnKey);
            defsLines.push(`@code ${formatBlockHeaderName(cname)} scope=${data.scopeId ?? 1} priority=${qAttr(data.priority || '')} dim=${cdim}`);
            if (data.code) defsLines.push(data.code);
            defsLines.push(`@end`, ``);
        }
        graphLines.push(`${linePrefix} ${nid} : CodeNode ref=${qAttr(cname)} dim=${cdim} -> ${outSig}`);
    } else if (nType === 'funcInit') {
        const fname = data.fName || '';
        const fdim = data.dimension === 'gpu' ? 'gpu' : 'coding';
        const sfKey = `${fdim}:${fname}`;
        if (fname && !seenSFuncs.has(sfKey)) {
            seenSFuncs.add(sfKey);
            defsLines.push(`@sfunc ${formatBlockHeaderName(fname)} group=${qAttr(data.fGroup || '')} ret=${qAttr(data.rType || 'void')} scope=${data.scopeId ?? 1} priority=${qAttr(data.priority || '')} imports=${qAttr(data.imports || '')} dim=${fdim}`);
            if (data.code) defsLines.push(data.code);
            defsLines.push(`@end`, ``);
        }
        graphLines.push(`${linePrefix} ${nid} : FuncInit ref=${qAttr(fname)} scope=${data.scopeId ?? 1} dim=${fdim} -> ${outSig}`);
    } else if (nType === 'structDef') {
        const sname = data.structName || 'MyStruct';
        const sdim = data.dimension === 'gpu' ? 'gpu' : 'coding';
        const stKey = `${sdim}:${sname}`;
        if (sname && !seenStructs?.has(stKey)) {
            seenStructs?.add(stKey);
            defsLines.push(`@struct ${formatBlockHeaderName(sname)} dim=${sdim}`);
            for (const f of (data.fields || [])) {
                defsLines.push(`  @field ${f.name} type=${qAttr(f.type || 'double')} elemType=${qAttr(f.elemType || '')} val=${qAttr(f.value ?? '')} rows=${f.rows ?? 3} cols=${f.cols ?? 4}`);
            }
            defsLines.push(`@end`, ``);
        }
        graphLines.push(`${linePrefix} ${nid} : StructDef ref=${qAttr(sname)} dim=${sdim} -> ()`);
    } else if (nType === 'structUse') {
        const udim = data.dimension === 'gpu' ? 'gpu' : 'coding';
        graphLines.push(`${linePrefix} ${nid} : UseStruct parent=${qAttr(data.parentStruct || '')} name=${qAttr(data.instanceName || '')} space=${qAttr(data.spaceName || 'Global')} scopeId=${data.scopeId ?? 1} overrides=${JSON.stringify(data.overrides || {})} dim=${udim} -> ${outSig}`);
    } else if (nType === 'lineInstruction') {
        const ldim = data.dimension === 'gpu' ? 'gpu' : 'coding';
        defsLines.push(`@inline ${nid} space=${qAttr(data.scope || (ldim === 'gpu' ? 'GPU' : 'Global'))} scope=${data.scopeId ?? 1} rType=${qAttr(data.rType || 'void')} imports=${qAttr(data.imports || '')} priority=${qAttr(data.priority || '')} dim=${ldim}`);
        if (data.code) defsLines.push(data.code);
        defsLines.push(`@end`, ``);
        graphLines.push(`${linePrefix} ${nid} : InlineCode ref=${qAttr(nid)} dim=${ldim} -> ${outSig}`);
    } else if (nType === 'graphFuncArea') {
        const gdim = data.dimension === 'gpu' ? 'gpu' : 'coding';
        const subCanvas = entry?.getSubCanvas?.();
        const gfBlockLines = [];
        const gfPosLines = [];
        if (subCanvas?.worldCanvas) {
            const subNodes = Array.from(subCanvas.worldCanvas.querySelectorAll('.bp-node'))
                .filter(subEl => subEl.closest('.world-canvas') === subCanvas.worldCanvas);
            const subIdMap = new Map();
            let subSeq = 0;
            for (const subEl of subNodes) {
                const subId = subEl.dataset.nodeId || `gfsub_${++subSeq}`;
                const subEntry = getNodeEntry(subId);
                const subData = (typeof subEntry?.getData === 'function' ? subEntry.getData() : null) || {};
                if (subData.nodeType === 'gfEntry') {
                    subIdMap.set(subEl, '__entry__');
                    continue;
                }
                if (subData.nodeType === 'gfEnd') {
                    subIdMap.set(subEl, '__end__');
                    continue;
                }
                const scopedSubId = `${nid}__${subId}`;
                subIdMap.set(subEl, scopedSubId);
                serializeSingleNodeRecord({
                    nodeEl: subEl,
                    nid: scopedSubId,
                    defsLines,
                    graphLines: gfBlockLines,
                    layoutLines: gfPosLines,
                    seenCodeNodes,
                    seenSFuncs,
                    seenStructs,
                    linePrefix: '  @gfnode',
                    posPrefix: '  @gfpos'
                });
            }
            defsLines.push(`@graphfunc ${nid}`);
            defsLines.push(...gfBlockLines, ...gfPosLines);
            for (const w of subCanvas.wires) {
                if (!w.outPin?.isConnected || !w.inPin?.isConnected) continue;
                const srcEl = w.outPin.closest('.bp-node');
                const dstEl = w.inPin.closest('.bp-node');
                const srcId = subIdMap.get(srcEl);
                const dstId = subIdMap.get(dstEl);
                const srcPin = w.outPin.dataset.pinName || 'out';
                const dstPin = w.inPin.dataset.pinName || 'in';
                if (srcId && dstId) {
                    defsLines.push(`  @gfwire ${srcId}.${srcPin} -> ${dstId}.${dstPin}`);
                }
            }
            defsLines.push(`@end`, ``);
        }
        graphLines.push(
            `${linePrefix} ${nid} : GraphFuncArea fnName=${qAttr(data.fnName || 'graphFn')} dim=${gdim} scope=${data.scopeId ?? 1} width=${data.width ?? 760} height=${data.height ?? 440} min=${data.minimized ? 'true' : 'false'} compiled=${data.compiled ? 'true' : 'false'} entryX=${Math.round(data.entryPos?.x ?? 24)} entryY=${Math.round(data.entryPos?.y ?? 34)} endX=${Math.round(data.endPos?.x ?? 475)} endY=${Math.round(data.endPos?.y ?? 34)} params=${JSON.stringify(data.params || [])} outputs=${JSON.stringify(data.outputs || [])} -> ()`
        );
    } else if (nType === 'graphFuncCall') {
        const argsStr = Array.isArray(data.args) ? `(${data.args.map(qAttr).join(', ')})` : '()';
        const gdim = data.dimension === 'gpu' ? 'gpu' : 'coding';
        graphLines.push(`${linePrefix} ${nid} : GraphFuncCall fName=${qAttr(data.fName || '')} scopeId=${data.scopeId ?? 1} dim=${gdim} args=${argsStr} -> ${outSig}`);
    } else if (nType === 'sFuncCall') {
        const argsStr = Array.isArray(data.args) ? `(${data.args.map(qAttr).join(', ')})` : '()';
        const sdim = data.dimension === 'gpu' ? 'gpu' : 'coding';
        graphLines.push(`${linePrefix} ${nid} : FunctionCall fName=${qAttr(data.fName || '')} space=${qAttr(data.spaceName || (sdim === 'gpu' ? 'GPU' : 'Global'))} scopeId=${data.scopeId ?? 1} codeNode=${qAttr(data.codeNode || '')} dim=${sdim} args=${argsStr} -> ${outSig}`);
    } else if (nType === 'funcCall') {
        const argsStr = Array.isArray(data.args) ? `(${data.args.map(qAttr).join(', ')})` : '()';
        const cdim = data.dimension === 'gpu' ? 'gpu' : 'coding';
        graphLines.push(`${linePrefix} ${nid} : CallFunc fName=${qAttr(data.fName || '')} space=${qAttr(data.space || 'Global')} codeNode=${qAttr(data.codeNode || '')} dim=${cdim} args=${argsStr} -> ${outSig}`);
    } else if (nType === 'LocalSpace' || nType === 'GpuSpace') {
        const kindTok = nType === 'GpuSpace' ? 'GpuSpace' : 'LocalSpace';
        graphLines.push(`${linePrefix} ${nid} : ${kindTok} spaceName=${qAttr(data.spaceName || (nType === 'GpuSpace' ? 'GPU' : 'Local1'))} -> ${outSig}`);
    } else if (nType === 'varCreate') {
        const kindTok = data.isGpu ? 'GpuCreateVar' : 'CreateVar';
        graphLines.push(`${linePrefix} ${nid} : ${kindTok} space=${qAttr(data.spaceName || (data.isGpu ? 'GPU' : 'Global'))} varName=${qAttr(data.varName || '')} varType=${qAttr(data.varType || 'int')} val=${qAttr(data.value || '')} -> ${outSig}`);
    } else if (nType === 'varUse') {
        const kindTok = data.isGpu ? 'GpuUseVar' : 'UseVar';
        graphLines.push(`${linePrefix} ${nid} : ${kindTok} space=${qAttr(data.spaceName || (data.isGpu ? 'GPU' : 'Global'))} varName=${qAttr(data.varName || '')} val=${qAttr(data.value || '')} -> ${outSig}`);
    } else if (nType === 'varDelete') {
        const kindTok = data.isGpu ? 'GpuDeleteVar' : 'DeleteVar';
        graphLines.push(`${linePrefix} ${nid} : ${kindTok} space=${qAttr(data.spaceName || (data.isGpu ? 'GPU' : 'Global'))} varName=${qAttr(data.varName || '')} -> ${outSig}`);
    } else if (nType === 'areaVar') {
        const avdim = data.dimension === 'gpu' ? 'gpu' : 'coding';
        graphLines.push(`${linePrefix} ${nid} : AreaVar dim=${avdim} varName=${qAttr(data.varName || '')} varType=${qAttr(data.varType || 'double')} val=${qAttr(data.value || '')} -> ${outSig}`);
    } else if (nType === 'gpuBuffer') {
        graphLines.push(`${linePrefix} ${nid} : GpuBuffer name=${qAttr(data.name || 'buf1')} elemType=${qAttr(data.elemType || 'float')} size=${data.size ?? 64} fill=${qAttr(data.fill || '0')} -> ${outSig}`);
    } else if (nType === 'gpuDispatch') {
        graphLines.push(`${linePrefix} ${nid} : GpuDispatch globalSize=${data.globalSize ?? 256} localSize=${data.localSize ?? 0} -> ${outSig}`);
    } else if (nType === 'createArray' || nType === 'createVector' || nType === 'createMatrix' ||
               nType === 'gpuCreateArray' || nType === 'gpuCreateVector' || nType === 'gpuCreateMatrix') {
        const kindMap = {
            createArray: 'CreateArray',
            createVector: 'CreateVector',
            createMatrix: 'CreateMatrix',
            gpuCreateArray: 'GpuCreateArray',
            gpuCreateVector: 'GpuCreateVector',
            gpuCreateMatrix: 'GpuCreateMatrix'
        };
        const tok = kindMap[nType] || 'CreateArray';
        graphLines.push(`${linePrefix} ${nid} : ${tok} space=${qAttr(data.spaceName || (data.isGpu ? 'GPU' : 'Global'))} varName=${qAttr(data.varName || '')} elemType=${qAttr(data.elemType || 'double')} rows=${data.rows ?? 1} cols=${data.cols ?? 4} fill=${qAttr(data.fill || '')} -> ${outSig}`);
    } else if (nType === 'vectorPushBack') {
        const pdim = data.dimension === 'gpu' ? 'gpu' : 'coding';
        const tok = data.isGpu ? 'GpuVectorPushBack' : 'VectorPushBack';
        graphLines.push(`${linePrefix} ${nid} : ${tok} dim=${pdim} space=${qAttr(data.spaceName || (data.isGpu ? 'GPU' : 'Global'))} varName=${qAttr(data.varName || '')} val=${qAttr(data.val ?? '')} -> ${outSig}`);
    } else if (nType === 'forLoop') {
        const ldim = data.dimension === 'gpu' ? 'gpu' : 'coding';
        graphLines.push(`${linePrefix} ${nid} : ForLoop dim=${ldim} space=${qAttr(data.spaceName || (ldim === 'gpu' ? 'GPU' : 'Global'))} varName=${qAttr(data.varName || 'i')} start=${qAttr(data.startVal || '0')} op=${qAttr(data.op || '<')} end=${qAttr(data.endVal || '5')} step=${qAttr(data.stepVal || '1')} -> ${outSig}`);
    } else if (nType === 'whileLoop') {
        const ldim = data.dimension === 'gpu' ? 'gpu' : 'coding';
        graphLines.push(`${linePrefix} ${nid} : WhileLoop dim=${ldim} space=${qAttr(data.spaceName || (ldim === 'gpu' ? 'GPU' : 'Global'))} valA=${qAttr(data.valA || '$i')} op=${qAttr(data.operator || '<')} valB=${qAttr(data.valB || '5')} maxIter=${data.maxIter ?? 1000} -> ${outSig}`);
    } else if (nType === 'includeGroup') {
        graphLines.push(`${linePrefix} ${nid} : Include groupName=${qAttr(data.groupName || '')} libs=${qAttr(data.libs || '')} -> ${outSig}`);
    } else if (nType === 'start') {
        graphLines.push(`${linePrefix} ${nid} : Start -> ${outSig}`);
    } else if (nType === 'end') {
        graphLines.push(`${linePrefix} ${nid} : End -> ${outSig}`);
    } else if (nType === 'waitIdle') {
        graphLines.push(`${linePrefix} ${nid} : WaitIdle -> ${outSig}`);
    } else if (nType === 'merge') {
        graphLines.push(`${linePrefix} ${nid} : Merge count=${data.inCount ?? 2} mode=${qAttr(data.mode || 'all')} -> ${outSig}`);
    } else if (nType === 'threadFork') {
        graphLines.push(`${linePrefix} ${nid} : ThreadFork count=${data.threadCount ?? 4} -> ${outSig}`);
    } else if (nType === 'ifElse') {
        const idim = data.dimension === 'gpu' ? 'gpu' : 'coding';
        graphLines.push(`${linePrefix} ${nid} : IfElse dim=${idim} op=${qAttr(data.operator || '==')} valA=${qAttr(data.valA || '')} valB=${qAttr(data.valB || '')} -> ${outSig}`);
    } else if (nType === 'sendSignal') {
        const sdim = data.dimension === 'gpu' ? 'gpu' : 'coding';
        graphLines.push(`${linePrefix} ${nid} : SendSignal dim=${sdim} targetWs=${qAttr(data.targetWorkspace || '')} portalId=${qAttr(data.portalId || '')} payload=${qAttr(data.payload || '')} -> ${outSig}`);
    } else if (nType === 'getSignal') {
        graphLines.push(`${linePrefix} ${nid} : GetSignal portalId=${qAttr(data.portalId || '')} fromWs=${qAttr(data.fromWorkspace || '')} -> ${outSig}`);
    } else if (nType === 'endSignal') {
        graphLines.push(`${linePrefix} ${nid} : EndSignal portalId=${qAttr(data.portalId || '')} fromWs=${qAttr(data.fromWorkspace || '')} retVal=${qAttr(data.returnExpr || '')} -> ${outSig}`);
    } else if (nType === 'sendDimension') {
        graphLines.push(`${linePrefix} ${nid} : SendDimension targetDim=${qAttr(data.targetDimension || 'gpu')} portalId=${qAttr(data.portalId || '')} pinCount=${data.pinCount ?? 1} -> ${outSig}`);
    } else if (nType === 'getDimension') {
        graphLines.push(`${linePrefix} ${nid} : GetDimension portalId=${qAttr(data.portalId || '')} fromDim=${qAttr(data.fromDimension || 'coding')} targetDim=${qAttr(data.targetDimension || 'gpu')} pinCount=${data.pinCount ?? 1} -> ${outSig}`);
    } else if (nType === 'endDimension') {
        graphLines.push(`${linePrefix} ${nid} : EndDimension portalId=${qAttr(data.portalId || '')} fromDim=${qAttr(data.fromDimension || 'coding')} targetDim=${qAttr(data.targetDimension || 'gpu')} pinCount=${data.pinCount ?? 1} -> ${outSig}`);
    }
}

export async function serializeCanvasToFlowFiles(canvas, { dimension = '' } = {}) {
    window.dispatchEvent(new CustomEvent('flowpp:exit-fullscreen'));
    await fetchVarSpaces();
    const spaceOrder = (name) => (name === 'Global' ? 0 : (name === 'GPU' ? 1 : 2));
    const spaces = [...getCachedVarSpaces()].sort((a, b) => {
        const oa = spaceOrder(a?.Name);
        const ob = spaceOrder(b?.Name);
        if (oa !== ob) return oa - ob;
        return String(a?.Name || '').localeCompare(String(b?.Name || ''));
    });
    const incGroups = [...getRegisteredIncludeGroups()].sort((a, b) =>
        String(a?.name || '').localeCompare(String(b?.name || ''))
    );
    const sfuncs = getRegisteredSFuncs();
    const nodeEls = Array.from(canvas.worldCanvas.querySelectorAll('.bp-node'))
        .filter(el => el.closest('.world-canvas') === canvas.worldCanvas);
    const globalScope = getGlobalScope();
    const resolvedDim = (dimension || document.body?.dataset?.dimension || 'coding') === 'gpu' ? 'gpu' : 'coding';
    const projCfg = getProjectConfig();
    const pauseFlag = projCfg?.pauseOnExit === false ? ' pauseOnExit=false' : '';

    const defsLines = [
        `updated`,
        `@flow-meta type=definitions version=1 globalScope=${globalScope} dimension=${resolvedDim}${pauseFlag}`,
        ``
    ];
    const graphLines = [
        `updated`,
        `@flow-meta type=graph version=1`,
        ``
    ];
    const layoutLines = [
        `updated`,
        `@flow-meta type=layout version=1`,
        `@viewport panX=${Math.round(canvas.panX * 100) / 100} panY=${Math.round(canvas.panY * 100) / 100} zoom=${Math.round(canvas.zoom * 1000) / 1000} globalScope=${globalScope}`,
        ``
    ];

    // 1. Variable Spaces (canonical sorted order for clean diffs)
    for (const sp of spaces) {
        defsLines.push(`@space ${formatBlockHeaderName(sp.Name)} scope=${sp.ScopeId ?? (sp.Global ? 0 : 1)}`);
        const varsSorted = [...(sp.Variables || [])].sort((a, b) =>
            String(a?.Name || '').localeCompare(String(b?.Name || ''))
        );
        for (const v of varsSorted) {
            const extraMeta = (v.Type === 'array' || v.Type === 'vector' || v.Type === 'matrix')
                ? ` elemType=${qAttr(v.ElemType || 'double')} rows=${v.Rows ?? 1} cols=${v.Cols ?? 0}`
                : '';
            defsLines.push(`  @var ${v.Name} type=${v.Type} val=${qAttr(v.Value ?? '')} locked=${v.Locked ? 'true' : 'false'}${extraMeta}`);
        }
        defsLines.push(`@end`, ``);
    }

    // 2. Include Groups
    for (const grp of incGroups) {
        if (grp?.name) defsLines.push(`@include ${grp.name} ${qAttr(grp.libs || '')}`);
    }
    if (incGroups.length > 0) defsLines.push(``);

    const seenCodeNodes = new Set();
    const seenSFuncs = new Set();
    const seenStructs = new Set();
    const nodeIdMap = new Map();
    let fallbackSeq = 0;

    const sortedEntries = nodeEls.map(nodeEl => {
        const nid = nodeEl.dataset.nodeId || `node_${++fallbackSeq}`;
        nodeIdMap.set(nodeEl, nid);
        return { nodeEl, nid };
    }).sort((a, b) => a.nid.localeCompare(b.nid));

    for (const { nodeEl, nid } of sortedEntries) {
        serializeSingleNodeRecord({
            nodeEl,
            nid,
            defsLines,
            graphLines,
            layoutLines,
            seenCodeNodes,
            seenSFuncs,
            seenStructs
        });
    }

    // 3. Pin-to-pin wires (deterministic sorted order)
    graphLines.push(``, `@wires`);
    const wireLines = [];
    for (const w of canvas.wires) {
        if (!w.outPin?.isConnected || !w.inPin?.isConnected) continue;
        const srcEl = w.outPin.closest('.bp-node');
        const dstEl = w.inPin.closest('.bp-node');
        const srcId = nodeIdMap.get(srcEl) || srcEl?.dataset.nodeId;
        const dstId = nodeIdMap.get(dstEl) || dstEl?.dataset.nodeId;
        const srcPin = w.outPin.dataset.pinName || 'out';
        const dstPin = w.inPin.dataset.pinName || 'in';
        if (srcId && dstId) {
            wireLines.push(`${srcId}.${srcPin} -> ${dstId}.${dstPin}`);
        }
    }
    wireLines.sort((a, b) => a.localeCompare(b));
    graphLines.push(...wireLines);
    graphLines.push(`@end`);

    return {
        defs: defsLines.join('\n'),
        graph: graphLines.join('\n'),
        layout: layoutLines.join('\n'),
        nodesCount: nodeEls.length,
        wiresCount: wireLines.length
    };
}

function parseDefinitionsFlow(text) {
    const lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
    const result = { globalScope: null, dimension: '', spaces: [], structs: [], includes: [], codeNodes: [], sFuncs: [], inlines: new Map(), graphFuncs: new Map() };
    let block = null;

    for (const line of lines) {
        const trimmed = line.trim();
        if (!block) {
            if (!trimmed || trimmed.startsWith('#') || isSyncFlagLine(trimmed)) continue;
            if (trimmed.startsWith('@flow-meta')) {
                const kv = parseKeyValuePairs(trimmed);
                if (kv.globalScope !== undefined) result.globalScope = clampScope(kv.globalScope, 1);
                if (kv.dimension === 'gpu' || kv.dimension === 'coding') result.dimension = kv.dimension;
            } else if (trimmed.startsWith('@space ')) {
                const rest = trimmed.slice(7).trim();
                const spName = readBlockHeaderName(rest);
                const kv = parseKeyValuePairs(rest);
                block = { kind: 'space', item: { name: spName, scope: clampScope(kv.scope, (spName === 'Global' || spName === 'GPU') ? 0 : 1), vars: [] } };
            } else if (trimmed.startsWith('@include ')) {
                const m = trimmed.match(/^@include\s+(\S+)\s+("(?:\\.|[^"\\])*")/);
                if (m) result.includes.push({ group: m[1], libs: unqAttr(m[2].slice(1, -1)) });
            } else if (trimmed.startsWith('@code ')) {
                const rest = trimmed.slice(6).trim();
                const name = readBlockHeaderName(rest);
                const kv = parseKeyValuePairs(rest);
                block = { kind: 'code', item: { name: kv.name || name, scope: clampScope(kv.scope, 1), priority: kv.priority || '', dim: kv.dim === 'gpu' ? 'gpu' : 'coding', lines: [] } };
            } else if (trimmed.startsWith('@struct ')) {
                const rest = trimmed.slice(8).trim();
                const sName = readBlockHeaderName(rest);
                const kv = parseKeyValuePairs(rest);
                block = { kind: 'struct', item: { name: sName, dimension: kv.dim === 'gpu' ? 'gpu' : 'coding', fields: [] } };
            } else if (trimmed.startsWith('@sfunc ')) {
                const rest = trimmed.slice(7).trim();
                const name = readBlockHeaderName(rest);
                const kv = parseKeyValuePairs(rest);
                block = {
                    kind: 'sfunc',
                    item: {
                        name,
                        group: kv.group || '',
                        ret: kv.ret || 'void',
                        scope: clampScope(kv.scope, 1),
                        priority: kv.priority || '',
                        targetStruct: kv.struct || '',
                        imports: kv.imports || '',
                        dim: kv.dim === 'gpu' ? 'gpu' : 'coding',
                        lines: []
                    }
                };
            } else if (trimmed.startsWith('@inline ')) {
                const rest = trimmed.slice(8).trim();
                const id = readBlockHeaderName(rest);
                const kv = parseKeyValuePairs(rest);
                block = {
                    kind: 'inline',
                    item: {
                        id,
                        space: kv.space || 'Global',
                        scope: clampScope(kv.scope, 1),
                        rType: kv.rType || 'void',
                        imports: kv.imports || '',
                        priority: kv.priority || '',
                        dim: kv.dim === 'gpu' ? 'gpu' : 'coding',
                        lines: []
                    }
                };
            } else if (trimmed.startsWith('@graphfunc ')) {
                const rest = trimmed.slice(11).trim();
                const id = readBlockHeaderName(rest);
                block = {
                    kind: 'graphfunc',
                    item: { id, nodes: [], positions: new Map(), wires: [] }
                };
            }
        } else {
            if (trimmed === '@end') {
                if (block.kind === 'space') result.spaces.push(block.item);
                else if (block.kind === 'struct') result.structs.push(block.item);
                else if (block.kind === 'code') result.codeNodes.push({ ...block.item, code: block.item.lines.join('\n') });
                else if (block.kind === 'sfunc') result.sFuncs.push({ ...block.item, code: block.item.lines.join('\n') });
                else if (block.kind === 'inline') result.inlines.set(block.item.id, { ...block.item, code: block.item.lines.join('\n') });
                else if (block.kind === 'graphfunc') {
                    const prefix = `${block.item.id}__`;
                    const rawIds = new Set(block.item.nodes.map(n => n.id));
                    const resolveChildId = (id) => {
                        if (id === '__entry__' || id === '__end__') return id;
                        if (rawIds.has(id)) return id.startsWith(prefix) ? id : `${prefix}${id}`;
                        if (!id.startsWith(prefix) && rawIds.has(`${prefix}${id}`)) return `${prefix}${id}`;
                        return id;
                    };
                    block.item.nodes = block.item.nodes.map(n => ({ ...n, id: resolveChildId(n.id) }));
                    block.item.wires = block.item.wires.map(w => ({
                        ...w,
                        srcNode: resolveChildId(w.srcNode),
                        dstNode: resolveChildId(w.dstNode)
                    }));
                    const nextPos = new Map();
                    for (const [pid, pval] of block.item.positions.entries()) {
                        nextPos.set(resolveChildId(pid), pval);
                    }
                    block.item.positions = nextPos;
                    result.graphFuncs.set(block.item.id, block.item);
                }
                block = null;
            } else if (block.kind === 'struct') {
                if (trimmed.startsWith('@field ')) {
                    const rest = trimmed.slice(7).trim();
                    const fName = rest.split(/\s+/)[0];
                    const kv = parseKeyValuePairs(rest);
                    block.item.fields.push({
                        name: fName,
                        type: kv.type || 'double',
                        elemType: kv.elemType || '',
                        value: kv.val ?? '',
                        rows: kv.rows ? parseInt(kv.rows, 10) : 3,
                        cols: kv.cols ? parseInt(kv.cols, 10) : 4
                    });
                }
            } else if (block.kind === 'graphfunc') {
                if (trimmed.startsWith('@gfnode ')) {
                    const arrowIdx = trimmed.lastIndexOf('->');
                    const headPart = (arrowIdx >= 0 ? trimmed.slice(8, arrowIdx) : trimmed.slice(8)).trim();
                    const m = headPart.match(/^([A-Za-z0-9_]+)\s*:\s*([A-Za-z0-9_]+)\s*(.*)$/);
                    if (m) block.item.nodes.push({ id: m[1], kind: m[2], attrs: parseKeyValuePairs(m[3] || '') });
                } else if (trimmed.startsWith('@gfpos ')) {
                    const parts = trimmed.slice(7).trim().split(/\s+/);
                    const kv = parseKeyValuePairs(trimmed);
                    if (parts[0]) block.item.positions.set(parts[0], { x: parseFloat(kv.x) || 0, y: parseFloat(kv.y) || 0 });
                } else if (trimmed.startsWith('@gfwire ')) {
                    const wm = trimmed.slice(8).trim().match(/^([A-Za-z0-9_]+)\.([A-Za-z0-9_]+)\s*->\s*([A-Za-z0-9_]+)\.([A-Za-z0-9_]+)$/);
                    if (wm) block.item.wires.push({ srcNode: wm[1], srcPin: wm[2], dstNode: wm[3], dstPin: wm[4] });
                }
            } else if (block.kind === 'space') {
                if (trimmed.startsWith('@var ')) {
                    const kv = parseKeyValuePairs(trimmed.slice(5));
                    const vName = trimmed.slice(5).trim().split(/\s+/)[0];
                    block.item.vars.push({
                        name: vName,
                        type: kv.type || 'int',
                        val: kv.val ?? '',
                        locked: kv.locked === 'true',
                        elemType: kv.elemType || 'double',
                        rows: kv.rows ? parseInt(kv.rows, 10) : 1,
                        cols: kv.cols ? parseInt(kv.cols, 10) : 0
                    });
                }
            } else {
                block.item.lines.push(line);
            }
        }
    }
    return result;
}

function parseGraphFlow(text) {
    const lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
    const nodes = [];
    const wires = [];
    let inWires = false;

    for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#') || line.startsWith('@flow-meta') || isSyncFlagLine(line)) continue;
        if (line === '@wires') { inWires = true; continue; }
        if (line === '@end') { inWires = false; continue; }

        if (inWires) {
            const wm = line.match(/^([A-Za-z0-9_]+)\.([A-Za-z0-9_]+)\s*->\s*([A-Za-z0-9_]+)\.([A-Za-z0-9_]+)$/);
            if (wm) {
                wires.push({ srcNode: wm[1], srcPin: wm[2], dstNode: wm[3], dstPin: wm[4] });
            }
        } else if (line.startsWith('@node ')) {
            const arrowIdx = line.lastIndexOf('->');
            const headPart = (arrowIdx >= 0 ? line.slice(6, arrowIdx) : line.slice(6)).trim();
            const m = headPart.match(/^([A-Za-z0-9_]+)\s*:\s*([A-Za-z0-9_]+)\s*(.*)$/);
            if (m) {
                const kv = parseKeyValuePairs(m[3] || '');
                nodes.push({ id: m[1], kind: m[2], attrs: kv });
            }
        }
    }
    return { nodes, wires };
}

function parseLayoutFlow(text) {
    const lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
    const positions = new Map();
    const viewport = { panX: 0, panY: 0, zoom: 1, globalScope: null };
    for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#') || line.startsWith('@flow-meta') || isSyncFlagLine(line)) continue;
        if (line.startsWith('@viewport ')) {
            const kv = parseKeyValuePairs(line);
            if (kv.panX !== undefined) viewport.panX = parseFloat(kv.panX) || 0;
            if (kv.panY !== undefined) viewport.panY = parseFloat(kv.panY) || 0;
            if (kv.zoom !== undefined) viewport.zoom = parseFloat(kv.zoom) || 1;
            if (kv.globalScope !== undefined) viewport.globalScope = clampScope(kv.globalScope, 1);
        } else if (line.startsWith('@pos ')) {
            const parts = line.slice(5).trim().split(/\s+/);
            const kv = parseKeyValuePairs(line);
            if (parts[0]) {
                positions.set(parts[0], { x: parseFloat(kv.x) || 0, y: parseFloat(kv.y) || 0 });
            }
        }
    }
    return { viewport, positions };
}

export function cleanupCanvasHostNodes(worldCanvas) {
    if (!worldCanvas) return;
    worldCanvas.querySelectorAll('.bp-node').forEach(el => {
        const nid = el.dataset.nodeId;
        if (nid) {
            const entry = getNodeEntry(nid);
            entry?.cleanup?.();
            entry?.getSubCanvas?.()?.destroy?.();
            unregisterNode(nid);
        }
        el.remove();
    });
}

export async function clearWorkspaceCanvas(canvas, { resetRuntime = true } = {}) {
    window.dispatchEvent(new CustomEvent('flowpp:exit-fullscreen'));
    canvas.wires.slice().forEach(w => canvas.removeWire(w.id));
    cleanupCanvasHostNodes(canvas.worldCanvas);
    canvas.updateWires();
    if (resetRuntime) {
        await resetWorkspaceRuntime();
    }
}

export async function clearAndReconstructFromFlowFiles({ definitions = '', graph = '', layout = '' }, canvas, { resetRuntime = true, preserveGlobal = true } = {}) {
    const defs = parseDefinitionsFlow(definitions);
    const grp = parseGraphFlow(graph);
    const lay = parseLayoutFlow(layout);

    // 1. Clear existing canvas nodes & wires cleanly (+ reset runtime when switching/loading projects)
    await clearWorkspaceCanvas(canvas, { resetRuntime });

    // 2. Global Scope & Viewport
    const targetGlobalScope = defs.globalScope ?? lay.viewport.globalScope ?? 1;
    setGlobalScope(targetGlobalScope);
    canvas.panX = lay.viewport.panX || 0;
    canvas.panY = lay.viewport.panY || 0;
    canvas.zoom = lay.viewport.zoom || 1;
    canvas.targetPanX = canvas.panX;
    canvas.targetPanY = canvas.panY;
    canvas.targetZoom = canvas.zoom;
    canvas.updateTransform();

    // 2.5. Restore Struct Templates BEFORE spaces & functions
    for (const st of (defs.structs || [])) {
        upsertStructDef(st);
        await pushStructToBackend(st);
    }
    await syncStructsFromBackend();

    // 3. Restore Variable Spaces & Variables (keep Global & GPU shared across workspaces unless preserveGlobal=false)
    for (const sp of defs.spaces) {
        const isSharedRoot = sp.name === 'Global' || sp.name === 'GPU';
        if (!isSharedRoot) {
            await fetch(`app://func?Call=lSpace&SName=${encodeURIComponent(sp.name)}&CMD=C&Scope=${sp.scope}`);
            await fetch(`app://func?Call=lSpace&SName=${encodeURIComponent(sp.name)}&CMD=S&Scope=${sp.scope}`);
        } else if (!preserveGlobal) {
            await fetch(`app://func?Call=lSpace&SName=${encodeURIComponent(sp.name)}&CMD=R`);
        }
        for (const v of sp.vars) {
            const extraQ = (v.type === 'array' || v.type === 'vector' || v.type === 'matrix')
                ? `&ElemType=${encodeURIComponent(v.elemType || 'double')}&Rows=${v.rows || 1}&Cols=${v.cols || 0}`
                : '';
            await fetch(`app://func?Call=lvSpace&SName=${encodeURIComponent(sp.name)}&VName=${encodeURIComponent(v.name)}&CMD=C&Type=${encodeURIComponent(v.type)}&Val=${encodeURIComponent(v.val)}${extraQ}`);
            if (!isSharedRoot || !preserveGlobal) {
                await fetch(`app://func?Call=lvSpace&SName=${encodeURIComponent(sp.name)}&VName=${encodeURIComponent(v.name)}&CMD=S&Val=${encodeURIComponent(v.val)}${extraQ}`);
            }
            if (v.locked) {
                await fetch(`app://func?Call=lvSpace&SName=${encodeURIComponent(sp.name)}&VName=${encodeURIComponent(v.name)}&CMD=K&Locked=1`);
            }
        }
    }
    await fetchVarSpaces();

    // 4. Restore Include Groups
    for (const inc of defs.includes) {
        await registerIncludeGroup(inc.group, inc.libs);
    }

    // 5. Compile Code Nodes FIRST (so !func calls resolve cleanly when sFuncs compile)
    const precompiledCodeNodes = new Set();
    for (const cn of defs.codeNodes) {
        try {
            const isGpuMod = cn.dim === 'gpu';
            const url = isGpuMod
                ? `app://func?Call=gpu&CMD=compileModule&Name=${encodeURIComponent(cn.name)}&Code=${encodeURIComponent(cn.code)}`
                : `app://func?Call=cNode&Cmd=compile&Name=${encodeURIComponent(cn.name)}&Scope=${cn.scope}&Priority=${encodeURIComponent(cn.priority)}&Code=${encodeURIComponent(cn.code)}`;
            const res = await fetch(url);
            const parsed = JSON.parse((await res.text()).trim());
            if (parsed.ok) {
                setCustomFunctionsForNode(parsed.codeNode || cn.name, parsed.functions || [], cn.dim || 'coding');
                precompiledCodeNodes.add(`${cn.dim || 'coding'}:${cn.name}`);
            }
        } catch (err) {
            logToConsole(`Load CodeNode [${cn.name}] failed: ${err.message}`, true);
        }
    }
    await syncCustomFuncsFromBackend();

    // 6. Compile SmartFunctions (sFunc)
    const precompiledSFuncs = new Set();
    for (const sf of defs.sFuncs) {
        try {
            const isGpuFn = sf.dim === 'gpu';
            const url = isGpuFn
                ? `app://func?Call=gpu&CMD=compileFunc&FName=${encodeURIComponent(sf.name)}&FGroup=${encodeURIComponent(sf.group)}&RType=${encodeURIComponent(sf.ret)}&Code=${encodeURIComponent(sf.code)}`
                : `app://func?Call=iFunc&FName=${encodeURIComponent(sf.name)}&FGroup=${encodeURIComponent(sf.group)}&RType=${encodeURIComponent(sf.ret)}&Scope=${sf.scope}&Priority=${encodeURIComponent(sf.priority)}&Import=${encodeURIComponent(sf.imports)}&Code=${encodeURIComponent(sf.code)}`;
            const res = await fetch(url);
            const txt = (await res.text()).trim();
            if (res.ok && (txt === 'Successful' || txt === 'Updated')) {
                registerSFunc({ Name: sf.name, Group: sf.group, Type: sf.ret, Import: sf.imports, Dimension: sf.dim || 'coding' });
                precompiledSFuncs.add(`${sf.dim || 'coding'}:${sf.name}`);
            }
        } catch (err) {
            logToConsole(`Load sFunc [${sf.name}] failed: ${err.message}`, true);
        }
    }
    await syncSFuncsFromBackend();

    // 7. Spawn Canvas Nodes & Restore Positions (outer + Graph Function Area subgraphs via shared helper)
    const idMap = new Map();
    const areasToCompile = [];
    const astItems = getFullAstCache();
    const customItems = getRegisteredCustomFuncs();
    let autoIdx = 0;

    const defsCodeByName = new Map();
    for (const c of defs.codeNodes) {
        defsCodeByName.set(`${c.dim || 'coding'}:${c.name}`, c);
        if (!defsCodeByName.has(c.name)) defsCodeByName.set(c.name, c);
    }
    const defsSFuncByName = new Map();
    for (const f of defs.sFuncs) {
        defsSFuncByName.set(`${f.dim || 'coding'}:${f.name}`, f);
        if (!defsSFuncByName.has(f.name)) defsSFuncByName.set(f.name, f);
    }
    const defsStructByName = new Map((defs.structs || []).map(s => [s.name, s]));

    const instantiateNodeFromSaved = (n) => {
        let el = null;
        let postSync = null;
        const a = n.attrs || {};

        if (n.kind === 'Start') {
            el = buildStartNode().element;
        } else if (n.kind === 'End') {
            el = buildEndNode().element;
        } else if (n.kind === 'WaitIdle') {
            el = buildWaitIdleNode().element;
        } else if (n.kind === 'Merge') {
            el = buildMergeNode({ inCount: a.count, mode: a.mode || 'all' }).element;
        } else if (n.kind === 'ThreadFork') {
            el = buildThreadNode({ threadCount: a.count }).element;
        } else if (n.kind === 'IfElse') {
            el = buildIfElseNode({ operator: a.op || '==', dimension: a.dim || defs.dimension || 'coding' }).element;
            const inA = el.querySelector('.inp-if-a');
            const inB = el.querySelector('.inp-if-b');
            if (inA) inA.value = a.valA || '';
            if (inB) inB.value = a.valB || '';
        } else if (n.kind === 'SendSignal') {
            el = buildSendSignalNode({
                targetWorkspace: a.targetWs || '',
                portalId: a.portalId || '',
                payload: a.payload || '',
                dimension: a.dim || defs.dimension || 'coding'
            }).element;
        } else if (n.kind === 'GetSignal') {
            el = buildGetSignalNode({
                portalId: a.portalId || '',
                fromWorkspace: a.fromWs || ''
            }).element;
        } else if (n.kind === 'EndSignal') {
            el = buildEndSignalNode({
                portalId: a.portalId || '',
                fromWorkspace: a.fromWs || '',
                returnExpr: a.retVal || ''
            }).element;
        } else if (n.kind === 'SendDimension') {
            el = buildSendDimensionNode({
                targetDimension: a.targetDim || 'gpu',
                portalId: a.portalId || '',
                pinCount: a.pinCount
            }).element;
        } else if (n.kind === 'GetDimension') {
            el = buildGetDimensionNode({
                portalId: a.portalId || '',
                fromDimension: a.fromDim || 'coding',
                targetDimension: a.targetDim || 'gpu',
                pinCount: a.pinCount
            }).element;
        } else if (n.kind === 'EndDimension') {
            el = buildEndDimensionNode({
                portalId: a.portalId || '',
                fromDimension: a.fromDim || 'coding',
                targetDimension: a.targetDim || 'gpu',
                pinCount: a.pinCount
            }).element;
        } else if (n.kind === 'LocalSpace' || n.kind === 'GpuSpace') {
            const sName = a.spaceName || (n.kind === 'GpuSpace' ? 'GPU' : 'Local1');
            const spMatch = getCachedVarSpaces().find(s => s.Name === sName);
            el = buildLocalSpaceNode({
                name: sName,
                response: sName === 'Global' ? 'Global Space' : (sName === 'GPU' ? 'GPU Shared Space' : 'Loaded.'),
                isOk: true,
                initialVars: spMatch?.Variables || []
            });
            const sInp = el.querySelector('.node-scope-inp');
            if (sInp && spMatch && sName !== 'Global' && sName !== 'GPU') sInp.value = String(spMatch.ScopeId ?? 1);
        } else if (n.kind === 'CreateVar' || n.kind === 'GpuCreateVar') {
            const isGpu = n.kind === 'GpuCreateVar';
            el = buildVariableNode({ mode: 'create', isGpu, spaceName: a.space || (isGpu ? 'GPU' : 'Global'), varName: a.varName || '', varType: a.varType || 'int' }).element;
            const vInp = el.querySelector('.inp-var-val');
            if (vInp && a.val !== undefined) vInp.value = a.val;
        } else if (n.kind === 'UseVar' || n.kind === 'GpuUseVar') {
            const isGpu = n.kind === 'GpuUseVar';
            el = buildVariableNode({ mode: 'use', isGpu, spaceName: a.space || (isGpu ? 'GPU' : 'Global'), varName: a.varName || '' }).element;
            const vInp = el.querySelector('.inp-var-val');
            if (vInp && a.val !== undefined) vInp.value = a.val;
        } else if (n.kind === 'DeleteVar' || n.kind === 'GpuDeleteVar') {
            const isGpu = n.kind === 'GpuDeleteVar';
            el = buildVariableNode({ mode: 'delete', isGpu, spaceName: a.space || (isGpu ? 'GPU' : 'Global'), varName: a.varName || '' }).element;
        } else if (n.kind === 'AreaVar') {
            el = buildAreaVarNode({
                dimension: a.dim || defs.dimension || 'coding',
                varName: a.varName || '',
                varType: a.varType || '',
                value: a.val ?? ''
            }).element;
        } else if (n.kind === 'GpuBuffer') {
            el = buildGpuBufferNode({
                name: a.name || 'buf1',
                elemType: a.elemType || 'float',
                size: a.size ?? 64,
                fill: a.fill || '0'
            }).element;
        } else if (n.kind === 'GpuDispatch') {
            el = buildGpuDispatchNode({
                globalSize: a.globalSize ?? 256,
                localSize: a.localSize ?? 0
            }).element;
        } else if (n.kind === 'CreateArray' || n.kind === 'CreateVector' || n.kind === 'CreateMatrix' ||
                   n.kind === 'GpuCreateArray' || n.kind === 'GpuCreateVector' || n.kind === 'GpuCreateMatrix') {
            const isGpuCV = n.kind.startsWith('Gpu');
            const cKind = n.kind.endsWith('Matrix') ? 'matrix' : (n.kind.endsWith('Vector') ? 'vector' : 'array');
            el = buildCollectionVarNode({
                kind: cKind,
                isGpu: isGpuCV,
                spaceName: a.space || (isGpuCV ? 'GPU' : 'Global'),
                varName: a.varName || '',
                elemType: a.elemType || (isGpuCV ? 'float' : 'double'),
                rows: a.rows ? parseInt(a.rows, 10) : 3,
                cols: a.cols ? parseInt(a.cols, 10) : (cKind === 'matrix' ? 3 : 4),
                size: a.cols ? parseInt(a.cols, 10) : 4,
                fill: a.fill || ''
            }).element;
        } else if (n.kind === 'VectorPushBack' || n.kind === 'GpuVectorPushBack') {
            const isGpuVP = n.kind === 'GpuVectorPushBack' || a.dim === 'gpu';
            el = buildVectorPushBackNode({
                spaceName: a.space || (isGpuVP ? 'GPU' : 'Global'),
                varName: a.varName || '',
                val: a.val ?? '',
                isGpu: isGpuVP
            }).element;
        } else if (n.kind === 'ForLoop') {
            el = buildForLoopNode({
                dimension: a.dim || 'coding',
                spaceName: a.space || '',
                varName: a.varName || 'i',
                startVal: a.start || '0',
                op: a.op || '<',
                endVal: a.end || '5',
                stepVal: a.step || '1'
            }).element;
        } else if (n.kind === 'WhileLoop') {
            el = buildWhileLoopNode({
                dimension: a.dim || 'coding',
                spaceName: a.space || '',
                valA: a.valA || '$i',
                operator: a.op || '<',
                valB: a.valB || '5',
                maxIter: a.maxIter ? parseInt(a.maxIter, 10) : 1000
            }).element;
        } else if (n.kind === 'Include') {
            el = buildIncludeNode({ groupName: a.groupName || '', libs: a.libs || '' }).element;
        } else if (n.kind === 'CodeNode') {
            const cName = a.ref || 'Module1';
            const cDim = a.dim || defs.dimension || 'coding';
            const cDef = defsCodeByName.get(`${cDim}:${cName}`) || defsCodeByName.get(cName);
            const obj = buildCodeNode({ dimension: a.dim || cDef?.dim || defs.dimension || 'coding' });
            el = obj.element;
            postSync = obj.syncEditor;
            const entry = getNodeEntry(el.dataset.nodeId);
            entry?.setName?.(cName);
            if (cDef) {
                const scInp = el.querySelector('.node-scope-inp');
                const prInp = el.querySelector('.inp-cn-priority');
                const ca = el.querySelector('.inp-code');
                if (scInp) scInp.value = String(cDef.scope ?? 1);
                if (prInp) prInp.value = cDef.priority || '';
                if (ca) ca.value = cDef.code || '';
                if (precompiledCodeNodes.has(`${cDef.dim || 'coding'}:${cName}`)) {
                    entry?.markCompiled?.();
                }
            }
        } else if (n.kind === 'FuncInit') {
            const fDef = defsSFuncByName.get(a.ref || '');
            const obj = buildInitializerNode({ dimension: a.dim || fDef?.dim || 'coding' });
            el = obj.element;
            postSync = obj.syncEditor;
            if (fDef) {
                el.querySelector('.inp-fname').value = fDef.name;
                el.querySelector('.inp-fgroup').value = fDef.group || '';
                el.querySelector('.inp-rtype').value = fDef.ret || 'void';
                el.querySelector('.inp-import').value = fDef.imports || '';
                el.querySelector('.inp-init-priority').value = fDef.priority || '';
                el.querySelector('.node-scope-inp').value = String(fDef.scope ?? 1);
                el.querySelector('.inp-code').value = fDef.code || '';
                el.querySelector('.inp-fname').dispatchEvent(new Event('input'));
                if (precompiledSFuncs.has(`${fDef.dim || 'coding'}:${fDef.name}`)) {
                    getNodeEntry(el.dataset.nodeId)?.markCompiled?.();
                }
            }
        } else if (n.kind === 'StructDef') {
            const sDef = defsStructByName.get(a.ref || '');
            el = buildStructNode({
                structName: sDef?.name || a.ref || 'Struct1',
                fields: sDef?.fields || null,
                dimension: a.dim || sDef?.dimension || 'coding'
            }).element;
        } else if (n.kind === 'UseStruct') {
            let parsedOv = {};
            try { parsedOv = JSON.parse(a.overrides || '{}'); } catch (_) {}
            el = buildUseStructNode({
                parentStruct: a.parent || '',
                instanceName: a.name || '',
                spaceName: a.space || 'Global',
                scopeId: a.scopeId !== undefined ? parseInt(a.scopeId, 10) : 1,
                overrides: parsedOv,
                dimension: a.dim || defs.dimension || 'coding'
            }).element;
        } else if (n.kind === 'InlineCode') {
            const lDef = defs.inlines.get(a.ref || n.id);
            const obj = buildLineNode({ dimension: a.dim || lDef?.dim || 'coding' });
            el = obj.element;
            postSync = obj.syncEditor;
            if (lDef) {
                el.querySelector('.inp-line-scope').value = lDef.space || 'Global';
                el.querySelector('.node-scope-inp').value = String(lDef.scope ?? 1);
                el.querySelector('.inp-line-rtype').value = lDef.rType || 'void';
                el.querySelector('.inp-line-import').value = lDef.imports || '';
                el.querySelector('.inp-line-priority').value = lDef.priority || '';
                el.querySelector('.inp-code').value = lDef.code || '';
                el.querySelector('.inp-line-rtype').dispatchEvent(new Event('input'));
            }
        } else if (n.kind === 'GraphFuncArea') {
            let parsedParams = [];
            let parsedOutputs = [];
            try { parsedParams = JSON.parse(a.params || '[]'); } catch (_) {}
            try { parsedOutputs = JSON.parse(a.outputs || '[]'); } catch (_) {}
            const obj = buildGraphFuncAreaNode({
                fnName: a.fnName || 'graphFn',
                dimension: a.dim || defs.dimension || 'coding',
                scopeId: a.scope !== undefined ? parseInt(a.scope, 10) : 1,
                width: a.width ? parseFloat(a.width) : 760,
                height: a.height ? parseFloat(a.height) : 440,
                minimized: a.min === 'true',
                params: parsedParams,
                outputs: parsedOutputs
            });
            el = obj.element;
            const areaEntry = getNodeEntry(el.dataset.nodeId);
            areaEntry?.setBoundaryPositions?.(
                { x: parseFloat(a.entryX) || 24, y: parseFloat(a.entryY) || 34 },
                { x: parseFloat(a.endX) || Math.max(360, (parseFloat(a.width) || 760) - 285), y: parseFloat(a.endY) || 34 }
            );
            const gfSub = defs.graphFuncs.get(n.id);
            if (gfSub && obj.subCanvas) {
                const subIdMap = new Map();
                subIdMap.set('__entry__', obj.entryEl);
                subIdMap.set('__end__', obj.endEl);
                const gfAutoPos = needsAutoLayout(gfSub.nodes, gfSub.positions)
                    ? computeAutoLayoutPositions(gfSub.nodes, gfSub.wires, { startX: 190, startY: 55, colStep: 300, rowStep: 195, declRowY: 40 })
                    : null;
                let subAuto = 0;
                for (const sn of gfSub.nodes) {
                    const built = instantiateNodeFromSaved(sn);
                    if (!built.el) continue;
                    built.el.dataset.flowId = sn.id;
                    const sp = gfSub.positions.get(sn.id) || gfAutoPos?.get(sn.id) || {
                        x: 240 + (subAuto % 3) * 260,
                        y: 60 + Math.floor(subAuto / 3) * 200
                    };
                    subAuto++;
                    obj.subCanvas.addNode(built.el, sp.x, sp.y);
                    built.postSync?.();
                    subIdMap.set(sn.id, built.el);
                }
                for (const sw of gfSub.wires) {
                    const sEl = subIdMap.get(sw.srcNode);
                    const dEl = subIdMap.get(sw.dstNode);
                    if (!sEl || !dEl) continue;
                    const oPin = sEl.querySelector(`.wire-pin[data-pin="out"][data-pin-name="${CSS.escape(sw.srcPin)}"]`);
                    const iPin = dEl.querySelector(`.wire-pin[data-pin="in"][data-pin-name="${CSS.escape(sw.dstPin)}"]`);
                    if (oPin && iPin) obj.subCanvas.createWire(oPin, iPin);
                }
                requestAnimationFrame(() => obj.subCanvas.updateWires());
            }
            if (a.compiled === 'true') {
                areasToCompile.push(obj);
            }
        } else if (n.kind === 'GraphFuncCall') {
            const argVals = parseArgsList(a.args);
            const obj = buildGraphFuncCallNode({
                fName: a.fName || '',
                dimension: a.dim || defs.dimension || 'coding',
                args: argVals
            });
            el = obj.element;
            if (a.scopeId !== undefined) el.querySelector('.node-scope-inp').value = String(a.scopeId);
            if (a.fName) obj.setFunctionName?.(a.fName);
        } else if (n.kind === 'FunctionCall') {
            const obj = buildSFuncNode({ fName: a.fName || '', scopeName: a.space || '', dimension: a.dim || 'coding' });
            el = obj.element;
            if (a.scopeId !== undefined) el.querySelector('.node-scope-inp').value = String(a.scopeId);
            if (a.fName) obj.setFunctionName?.(a.fName, a.codeNode || '');
            const argVals = parseArgsList(a.args);
            el.querySelectorAll('.inp-sfunc-arg').forEach((inp, idx) => {
                if (argVals[idx] !== undefined) inp.value = argVals[idx];
            });
        } else if (n.kind === 'CallFunc') {
            let fnMeta = null;
            if (a.space === 'Custom') {
                fnMeta = customItems.find(f => f.Name === a.fName && (!a.codeNode || f.CodeNode === a.codeNode));
            }
            if (!fnMeta) {
                fnMeta = astItems.find(f => f.Name === a.fName);
            }
            if (!fnMeta) {
                const argVals = parseArgsList(a.args);
                fnMeta = {
                    Name: a.fName || 'Unnamed',
                    Type: 'auto',
                    CodeNode: a.codeNode || '',
                    __space: a.space || 'Global',
                    Parameter: argVals.map((_, i) => ({ Type: 'auto', Name: `arg${i}` }))
                };
            }
            el = buildFunctionCallNode(fnMeta, { dimension: a.dim || '' });
            const argVals = parseArgsList(a.args);
            el.querySelectorAll('.inp-param').forEach((inp, idx) => {
                if (argVals[idx] !== undefined) inp.value = argVals[idx];
            });
        }

        return { el, postSync };
    };

    const autoPosMap = needsAutoLayout(grp.nodes, lay.positions)
        ? computeAutoLayoutPositions(grp.nodes, grp.wires)
        : null;

    for (const n of grp.nodes) {
        const { el, postSync } = instantiateNodeFromSaved(n);
        if (!el) continue;
        el.dataset.flowId = n.id;
        const pos = (!autoPosMap ? lay.positions.get(n.id) : (lay.positions.get(n.id) && !needsAutoLayout(grp.nodes, lay.positions) ? lay.positions.get(n.id) : autoPosMap.get(n.id))) || autoPosMap?.get(n.id) || {
            x: 80 + (autoIdx % 4) * 380,
            y: 80 + Math.floor(autoIdx / 4) * 290
        };
        autoIdx++;
        canvas.addNode(el, pos.x, pos.y);
        postSync?.();
        idMap.set(n.id, el);
    }

    // 8. Reconnect Wires (src.outPin -> dst.inPin) & Compile saved compiled GraphFuncAreas
    for (const areaObj of areasToCompile) {
        await areaObj.compileArea?.();
    }
    for (const w of grp.wires) {
        const srcEl = idMap.get(w.srcNode);
        const dstEl = idMap.get(w.dstNode);
        if (!srcEl || !dstEl) continue;
        const outPin = srcEl.querySelector(`.wire-pin[data-pin="out"][data-pin-name="${CSS.escape(w.srcPin)}"]`);
        const inPin = dstEl.querySelector(`.wire-pin[data-pin="in"][data-pin-name="${CSS.escape(w.dstPin)}"]`);
        if (outPin && inPin) {
            canvas.createWire(outPin, inPin);
        }
    }
    requestAnimationFrame(() => canvas.updateWires());
    return { nodeCount: idMap.size, wireCount: grp.wires.length };
}

export async function saveWorkspaceBundleToDir(bundle, { mode = wsState.mode || 'debug', targetDir = '' } = {}) {
    const cfg = getProjectConfig();
    const includesJson = JSON.stringify(cfg.sfuncIncludes || []);
    const libsJson = JSON.stringify((cfg.loadedBuiltinLibs || []).map(x => `${x.scope}:${x.path}`));

    const postBody = [
        `Call=ws`,
        `CMD=save`,
        `Mode=${encodeURIComponent(mode)}`,
        `Dir=${encodeURIComponent(targetDir)}`,
        `GlobalScope=${getGlobalScope()}`,
        `NodesCount=${bundle.nodesCount}`,
        `WiresCount=${bundle.wiresCount}`,
        `IncludesJson=${encodeURIComponent(includesJson)}`,
        `LibsJson=${encodeURIComponent(libsJson)}`,
        `Defs=${encodeURIComponent(bundle.defs)}`,
        `Graph=${encodeURIComponent(bundle.graph)}`,
        `Layout=${encodeURIComponent(bundle.layout)}`
    ].join('&');
    const res = await fetch('app://func?Call=ws&CMD=save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
        body: postBody
    });
    const parsed = JSON.parse((await res.text()).trim());
    if (parsed?.ok) {
        await fetchWorkspaceState();
        logToConsole(`Saved [${parsed.mode.toUpperCase()}] -> ${parsed.dir} (${bundle.nodesCount} nodes, ${bundle.wiresCount} wires)`);
    } else {
        logToConsole(`Save failed: ${parsed?.error || 'Unknown error'}`, true);
    }
    return parsed;
}

export async function saveWorkspaceProject(canvas, { forceBrowse = false, targetDir: explicitDir = '', dimension = '' } = {}) {
    await fetchWorkspaceState();
    const mode = wsState.mode || 'debug';
    const resolvedDim = (dimension || document.body?.dataset?.dimension || 'coding') === 'gpu' ? 'gpu' : 'coding';
    let targetDir = explicitDir || '';

    const dirMatchesDimension = (dirStr) => {
        const clean = String(dirStr || '').replace(/\\/g, '/').toLowerCase();
        if (!clean) return false;
        if (resolvedDim === 'gpu') return /(^|\/)gpu(\/|$)/.test(clean);
        return !/(^|\/)gpu(\/|$)/.test(clean);
    };

    if (forceBrowse) {
        const picked = await new Promise((resolve) => {
            const initDir = wsState.masterDir || wsState.projectsRoot || 'C:/';
            fetch(`app://func?Call=browse&Mode=saveproj&InitialDir=${encodeURIComponent(initDir)}`)
                .then(r => r.text())
                .then(t => resolve(t.trim()))
                .catch(() => resolve(''));
        });
        if (!picked) return { ok: false, cancelled: true };
        targetDir = picked;
    } else if (!targetDir && mode === 'release') {
        if (!wsState.lastProjectDir || wsState.lastProjectDir === wsState.cacheDir || !dirMatchesDimension(wsState.lastProjectDir)) {
            const picked = await new Promise((resolve) => {
                const initDir = wsState.masterDir || wsState.projectsRoot || 'C:/';
                fetch(`app://func?Call=browse&Mode=saveproj&InitialDir=${encodeURIComponent(initDir)}`)
                    .then(r => r.text())
                    .then(t => resolve(t.trim()))
                    .catch(() => resolve(''));
            });
            if (!picked) return { ok: false, cancelled: true };
            targetDir = picked;
        } else {
            targetDir = wsState.lastProjectDir;
        }
    }

    const bundle = await serializeCanvasToFlowFiles(canvas, { dimension: resolvedDim });
    return saveWorkspaceBundleToDir(bundle, { mode: targetDir ? (targetDir === wsState.cacheDir ? 'debug' : 'release') : mode, targetDir });
}

export async function loadWorkspaceProject(canvas, { silentMissing = false, targetDir: explicitDir = '', browseIfRelease = true } = {}) {
    await fetchWorkspaceState();
    const mode = wsState.mode || 'debug';
    let targetDir = explicitDir || '';

    if (!targetDir && mode === 'release' && browseIfRelease) {
        const picked = await new Promise((resolve) => {
            const initDir = wsState.masterDir || wsState.projectsRoot || 'C:/';
            fetch(`app://func?Call=browse&Mode=openproj&InitialDir=${encodeURIComponent(initDir)}`)
                .then(r => r.text())
                .then(t => resolve(t.trim()))
                .catch(() => resolve(''));
        });
        if (!picked) return { ok: false, cancelled: true };
        targetDir = picked;
    }

    const effMode = targetDir && targetDir !== wsState.cacheDir ? 'release' : mode;
    const res = await fetch(`app://func?Call=ws&CMD=load&Mode=${encodeURIComponent(effMode)}&Dir=${encodeURIComponent(targetDir)}`);
    const parsed = JSON.parse((await res.text()).trim());
    if (!parsed?.ok) {
        if (!silentMissing) logToConsole(`Load failed: ${parsed?.error || 'No project found'}`, true);
        return parsed;
    }

    const summary = await clearAndReconstructFromFlowFiles(parsed, canvas, { resetRuntime: true });
    await fetchWorkspaceState();
    logToConsole(`Loaded [${parsed.mode.toUpperCase()}] <- ${parsed.dir} (${summary.nodeCount} nodes, ${summary.wireCount} wires)`);
    return {
        ok: true,
        ...summary,
        dir: parsed.dir,
        definitions: parsed.definitions,
        graph: parsed.graph,
        layout: parsed.layout
    };
}

export async function pollLiveWorkspaceUpdates(dirs = []) {
    const uniqueDirs = Array.from(new Set(
        (Array.isArray(dirs) ? dirs : []).map(d => String(d || '').trim()).filter(Boolean)
    ));
    if (uniqueDirs.length === 0) return [];
    try {
        const res = await fetch(`app://func?Call=ws&CMD=pollLiveUpdate&Dirs=${encodeURIComponent(uniqueDirs.join('|'))}`);
        const parsed = JSON.parse((await res.text()).trim());
        if (parsed?.ok && Array.isArray(parsed.updates)) {
            return parsed.updates;
        }
    } catch (_) {
        // Ignore transient poll failure
    }
    return [];
}
