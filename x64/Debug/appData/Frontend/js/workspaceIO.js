import { getID, getNodeEntry, registerNode, unregisterNode } from './getID.js';
import { getGlobalScope, setGlobalScope, clampScope } from './scopeRegistry.js';
import { getCachedVarSpaces, fetchVarSpaces } from './varSpaceRegistry.js';
import { getRegisteredIncludeGroups, registerIncludeGroup } from './includeGroupRegistry.js';
import { getRegisteredSFuncs, registerSFunc, syncSFuncsFromBackend } from './sFuncRegistry.js';
import { getRegisteredCustomFuncs, setCustomFunctionsForNode, syncCustomFuncsFromBackend } from './customFuncRegistry.js';
import { getFullAstCache, getProjectConfig } from './projectRegistry.js';
import { logToConsole } from './consoleDock.js';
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
    buildLineNode
} from './nodes.js';

let wsState = {
    mode: 'debug', // 'debug' | 'release'
    autoLoadCache: false,
    cacheDir: '',
    hasCache: false,
    projectsRoot: 'C:/',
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

export async function setWorkspaceMode({ mode, autoLoadCache, root } = {}) {
    const params = ['Call=ws', 'CMD=setMode'];
    if (mode) params.push(`Mode=${encodeURIComponent(mode)}`);
    if (typeof autoLoadCache === 'boolean') params.push(`AutoLoad=${autoLoadCache ? 1 : 0}`);
    if (root) params.push(`Root=${encodeURIComponent(root)}`);
    const res = await fetch(`app://func?${params.join('&')}`);
    const data = JSON.parse((await res.text()).trim());
    if (data?.ok) {
        wsState = { ...wsState, ...data };
        notifyWsListeners();
    }
    return getWorkspaceState();
}

function qAttr(val) {
    const s = String(val ?? '')
        .replace(/\\/g, '\\\\')
        .replace(/"/g, '\\"')
        .replace(/\r/g, '\\r')
        .replace(/\n/g, '\\n');
    return `"${s}"`;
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

// Parses `key="val" key2=123` tokens cleanly
function parseKeyValuePairs(str) {
    const out = {};
    const re = /([A-Za-z_][A-Za-z0-9_]*)=("(?:\\.|[^"\\])*"|\([^\)]*\)|[^\s]+)/g;
    let m;
    while ((m = re.exec(str)) !== null) {
        const key = m[1];
        let val = m[2];
        if (val.startsWith('"') && val.endsWith('"')) {
            val = unqAttr(val.slice(1, -1));
        }
        out[key] = val;
    }
    return out;
}

function parseArgsList(raw) {
    if (!raw || !raw.startsWith('(') || !raw.endsWith(')')) return [];
    const inner = raw.slice(1, -1).trim();
    if (!inner) return [];
    const out = [];
    const re = /("(?:\\.|[^"\\])*"|[^,]+)/g;
    let m;
    while ((m = re.exec(inner)) !== null) {
        let tok = m[1].trim();
        if (tok.startsWith('"') && tok.endsWith('"')) tok = unqAttr(tok.slice(1, -1));
        out.push(tok);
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

export async function serializeCanvasToFlowFiles(canvas) {
    await fetchVarSpaces();
    const spaces = getCachedVarSpaces();
    const incGroups = getRegisteredIncludeGroups();
    const sfuncs = getRegisteredSFuncs();
    const nodeEls = Array.from(canvas.worldCanvas.querySelectorAll('.bp-node'));
    const globalScope = getGlobalScope();

    const defsLines = [
        `@flow-meta type=definitions version=1 globalScope=${globalScope}`,
        ``
    ];
    const graphLines = [
        `@flow-meta type=graph version=1`,
        ``
    ];
    const layoutLines = [
        `@flow-meta type=layout version=1`,
        `@viewport panX=${Math.round(canvas.panX * 100) / 100} panY=${Math.round(canvas.panY * 100) / 100} zoom=${Math.round(canvas.zoom * 1000) / 1000} globalScope=${globalScope}`,
        ``
    ];

    // 1. Variable Spaces
    for (const sp of spaces) {
        defsLines.push(`@space ${sp.Name} scope=${sp.ScopeId ?? (sp.Global ? 0 : 1)}`);
        for (const v of (sp.Variables || [])) {
            defsLines.push(`  @var ${v.Name} type=${v.Type} val=${qAttr(v.Value ?? '')} locked=${v.Locked ? 'true' : 'false'}`);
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
    const nodeIdMap = new Map();
    let fallbackSeq = 0;

    for (const nodeEl of nodeEls) {
        const nid = nodeEl.dataset.nodeId || `node_${++fallbackSeq}`;
        nodeIdMap.set(nodeEl, nid);
        const entry = getNodeEntry(nid);
        const data = (typeof entry?.getData === 'function' ? entry.getData() : null) || {};
        const nType = data.nodeType || 'unknown';
        const outSig = describeOutputsForNode(nodeEl, data);

        // Layout position
        const x = Math.round(parseFloat(nodeEl.style.left) || 0);
        const y = Math.round(parseFloat(nodeEl.style.top) || 0);
        layoutLines.push(`@pos ${nid} x=${x} y=${y}`);

        // Code / Definitions + Graph node declaration
        if (nType === 'codeNode') {
            const cname = data.name || 'CustomModule';
            if (!seenCodeNodes.has(cname)) {
                seenCodeNodes.add(cname);
                defsLines.push(`@code ${cname} scope=${data.scopeId ?? 1} priority=${qAttr(data.priority || '')}`);
                if (data.code) defsLines.push(data.code);
                defsLines.push(`@end`, ``);
            }
            graphLines.push(`@node ${nid} : CodeNode ref=${qAttr(cname)} -> ${outSig}`);
        } else if (nType === 'funcInit') {
            const fname = data.fName || '';
            if (fname && !seenSFuncs.has(fname)) {
                seenSFuncs.add(fname);
                defsLines.push(`@sfunc ${fname} group=${qAttr(data.fGroup || '')} ret=${qAttr(data.rType || 'void')} scope=${data.scopeId ?? 1} priority=${qAttr(data.priority || '')} imports=${qAttr(data.imports || '')}`);
                if (data.code) defsLines.push(data.code);
                defsLines.push(`@end`, ``);
            }
            graphLines.push(`@node ${nid} : FuncInit ref=${qAttr(fname)} scope=${data.scopeId ?? 1} -> ${outSig}`);
        } else if (nType === 'lineInstruction') {
            defsLines.push(`@inline ${nid} space=${qAttr(data.scope || 'Global')} scope=${data.scopeId ?? 1} rType=${qAttr(data.rType || 'void')} imports=${qAttr(data.imports || '')} priority=${qAttr(data.priority || '')}`);
            if (data.code) defsLines.push(data.code);
            defsLines.push(`@end`, ``);
            graphLines.push(`@node ${nid} : InlineCode ref=${qAttr(nid)} -> ${outSig}`);
        } else if (nType === 'sFuncCall') {
            const argsStr = Array.isArray(data.args) ? `(${data.args.map(qAttr).join(', ')})` : '()';
            graphLines.push(`@node ${nid} : FunctionCall fName=${qAttr(data.fName || '')} space=${qAttr(data.spaceName || 'Global')} scopeId=${data.scopeId ?? 1} codeNode=${qAttr(data.codeNode || '')} args=${argsStr} -> ${outSig}`);
        } else if (nType === 'funcCall') {
            const argsStr = Array.isArray(data.args) ? `(${data.args.map(qAttr).join(', ')})` : '()';
            graphLines.push(`@node ${nid} : CallFunc fName=${qAttr(data.fName || '')} space=${qAttr(data.space || 'Global')} codeNode=${qAttr(data.codeNode || '')} args=${argsStr} -> ${outSig}`);
        } else if (nType === 'LocalSpace') {
            graphLines.push(`@node ${nid} : LocalSpace spaceName=${qAttr(data.spaceName || 'Local1')} -> ${outSig}`);
        } else if (nType === 'varCreate') {
            graphLines.push(`@node ${nid} : CreateVar space=${qAttr(data.spaceName || 'Global')} varName=${qAttr(data.varName || '')} varType=${qAttr(data.varType || 'int')} val=${qAttr(data.value || '')} -> ${outSig}`);
        } else if (nType === 'varUse') {
            graphLines.push(`@node ${nid} : UseVar space=${qAttr(data.spaceName || 'Global')} varName=${qAttr(data.varName || '')} val=${qAttr(data.value || '')} -> ${outSig}`);
        } else if (nType === 'varDelete') {
            graphLines.push(`@node ${nid} : DeleteVar space=${qAttr(data.spaceName || 'Global')} varName=${qAttr(data.varName || '')} -> ${outSig}`);
        } else if (nType === 'includeGroup') {
            graphLines.push(`@node ${nid} : Include groupName=${qAttr(data.groupName || '')} libs=${qAttr(data.libs || '')} -> ${outSig}`);
        } else if (nType === 'start') {
            graphLines.push(`@node ${nid} : Start -> ${outSig}`);
        } else if (nType === 'end') {
            graphLines.push(`@node ${nid} : End -> ${outSig}`);
        } else if (nType === 'waitIdle') {
            graphLines.push(`@node ${nid} : WaitIdle -> ${outSig}`);
        } else if (nType === 'threadFork') {
            graphLines.push(`@node ${nid} : ThreadFork count=${data.threadCount ?? 4} -> ${outSig}`);
        } else if (nType === 'ifElse') {
            graphLines.push(`@node ${nid} : IfElse op=${qAttr(data.operator || '==')} valA=${qAttr(data.valA || '')} valB=${qAttr(data.valB || '')} -> ${outSig}`);
        }
    }

    // 3. Pin-to-pin wires
    graphLines.push(``, `@wires`);
    let wiresCount = 0;
    for (const w of canvas.wires) {
        if (!w.outPin?.isConnected || !w.inPin?.isConnected) continue;
        const srcEl = w.outPin.closest('.bp-node');
        const dstEl = w.inPin.closest('.bp-node');
        const srcId = nodeIdMap.get(srcEl) || srcEl?.dataset.nodeId;
        const dstId = nodeIdMap.get(dstEl) || dstEl?.dataset.nodeId;
        const srcPin = w.outPin.dataset.pinName || 'out';
        const dstPin = w.inPin.dataset.pinName || 'in';
        if (srcId && dstId) {
            graphLines.push(`${srcId}.${srcPin} -> ${dstId}.${dstPin}`);
            wiresCount++;
        }
    }
    graphLines.push(`@end`);

    return {
        defs: defsLines.join('\n'),
        graph: graphLines.join('\n'),
        layout: layoutLines.join('\n'),
        nodesCount: nodeEls.length,
        wiresCount
    };
}

function parseDefinitionsFlow(text) {
    const lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
    const result = { globalScope: null, spaces: [], includes: [], codeNodes: [], sFuncs: [], inlines: new Map() };
    let block = null;

    for (const line of lines) {
        const trimmed = line.trim();
        if (!block) {
            if (!trimmed || trimmed.startsWith('#')) continue;
            if (trimmed.startsWith('@flow-meta')) {
                const kv = parseKeyValuePairs(trimmed);
                if (kv.globalScope !== undefined) result.globalScope = clampScope(kv.globalScope, 1);
            } else if (trimmed.startsWith('@space ')) {
                const rest = trimmed.slice(7).trim();
                const spName = rest.split(/\s+/)[0];
                const kv = parseKeyValuePairs(rest);
                block = { kind: 'space', item: { name: spName, scope: clampScope(kv.scope, spName === 'Global' ? 0 : 1), vars: [] } };
            } else if (trimmed.startsWith('@include ')) {
                const m = trimmed.match(/^@include\s+(\S+)\s+("(?:\\.|[^"\\])*")/);
                if (m) result.includes.push({ group: m[1], libs: unqAttr(m[2].slice(1, -1)) });
            } else if (trimmed.startsWith('@code ')) {
                const rest = trimmed.slice(6).trim();
                const name = rest.split(/\s+/)[0];
                const kv = parseKeyValuePairs(rest);
                block = { kind: 'code', item: { name, scope: clampScope(kv.scope, 1), priority: kv.priority || '', lines: [] } };
            } else if (trimmed.startsWith('@sfunc ')) {
                const rest = trimmed.slice(7).trim();
                const name = rest.split(/\s+/)[0];
                const kv = parseKeyValuePairs(rest);
                block = {
                    kind: 'sfunc',
                    item: {
                        name,
                        group: kv.group || '',
                        ret: kv.ret || 'void',
                        scope: clampScope(kv.scope, 1),
                        priority: kv.priority || '',
                        imports: kv.imports || '',
                        lines: []
                    }
                };
            } else if (trimmed.startsWith('@inline ')) {
                const rest = trimmed.slice(8).trim();
                const id = rest.split(/\s+/)[0];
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
                        lines: []
                    }
                };
            }
        } else {
            if (trimmed === '@end') {
                if (block.kind === 'space') result.spaces.push(block.item);
                else if (block.kind === 'code') result.codeNodes.push({ ...block.item, code: block.item.lines.join('\n') });
                else if (block.kind === 'sfunc') result.sFuncs.push({ ...block.item, code: block.item.lines.join('\n') });
                else if (block.kind === 'inline') result.inlines.set(block.item.id, { ...block.item, code: block.item.lines.join('\n') });
                block = null;
            } else if (block.kind === 'space') {
                if (trimmed.startsWith('@var ')) {
                    const kv = parseKeyValuePairs(trimmed.slice(5));
                    const vName = trimmed.slice(5).trim().split(/\s+/)[0];
                    block.item.vars.push({
                        name: vName,
                        type: kv.type || 'int',
                        val: kv.val ?? '',
                        locked: kv.locked === 'true'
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
        if (!line || line.startsWith('#') || line.startsWith('@flow-meta')) continue;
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
        if (!line || line.startsWith('#') || line.startsWith('@flow-meta')) continue;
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

export async function clearAndReconstructFromFlowFiles({ definitions = '', graph = '', layout = '' }, canvas) {
    const defs = parseDefinitionsFlow(definitions);
    const grp = parseGraphFlow(graph);
    const lay = parseLayoutFlow(layout);

    // 1. Clear existing canvas nodes & wires cleanly
    canvas.wires.slice().forEach(w => canvas.removeWire(w.id));
    canvas.worldCanvas.querySelectorAll('.bp-node').forEach(el => {
        if (el.dataset.nodeId) unregisterNode(el.dataset.nodeId);
        el.remove();
    });
    canvas.updateWires();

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

    // 3. Restore Variable Spaces & Variables
    for (const sp of defs.spaces) {
        if (sp.name !== 'Global') {
            await fetch(`app://func?Call=lSpace&SName=${encodeURIComponent(sp.name)}&CMD=C&Scope=${sp.scope}`);
            await fetch(`app://func?Call=lSpace&SName=${encodeURIComponent(sp.name)}&CMD=S&Scope=${sp.scope}`);
        } else {
            await fetch('app://func?Call=lSpace&SName=Global&CMD=R');
        }
        for (const v of sp.vars) {
            await fetch(`app://func?Call=lvSpace&SName=${encodeURIComponent(sp.name)}&VName=${encodeURIComponent(v.name)}&CMD=C&Type=${encodeURIComponent(v.type)}&Val=${encodeURIComponent(v.val)}`);
            await fetch(`app://func?Call=lvSpace&SName=${encodeURIComponent(sp.name)}&VName=${encodeURIComponent(v.name)}&CMD=S&Val=${encodeURIComponent(v.val)}`);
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
    for (const cn of defs.codeNodes) {
        try {
            const res = await fetch(`app://func?Call=cNode&Cmd=compile&Name=${encodeURIComponent(cn.name)}&Scope=${cn.scope}&Priority=${encodeURIComponent(cn.priority)}&Code=${encodeURIComponent(cn.code)}`);
            const parsed = JSON.parse((await res.text()).trim());
            if (parsed.ok) {
                setCustomFunctionsForNode(parsed.codeNode || cn.name, parsed.functions || []);
            }
        } catch (err) {
            logToConsole(`Load CodeNode [${cn.name}] failed: ${err.message}`, true);
        }
    }
    await syncCustomFuncsFromBackend();

    // 6. Compile SmartFunctions (sFunc)
    for (const sf of defs.sFuncs) {
        try {
            const url = `app://func?Call=iFunc&FName=${encodeURIComponent(sf.name)}&FGroup=${encodeURIComponent(sf.group)}&RType=${encodeURIComponent(sf.ret)}&Scope=${sf.scope}&Priority=${encodeURIComponent(sf.priority)}&Import=${encodeURIComponent(sf.imports)}&Code=${encodeURIComponent(sf.code)}`;
            const res = await fetch(url);
            const txt = (await res.text()).trim();
            if (res.ok && (txt === 'Successful' || txt === 'Updated')) {
                registerSFunc({ Name: sf.name, Group: sf.group, Type: sf.ret, Import: sf.imports });
            }
        } catch (err) {
            logToConsole(`Load sFunc [${sf.name}] failed: ${err.message}`, true);
        }
    }
    await syncSFuncsFromBackend();

    // 7. Spawn Canvas Nodes & Restore Positions
    const idMap = new Map();
    const astItems = getFullAstCache();
    const customItems = getRegisteredCustomFuncs();
    let autoIdx = 0;

    const defsCodeByName = new Map(defs.codeNodes.map(c => [c.name, c]));
    const defsSFuncByName = new Map(defs.sFuncs.map(f => [f.name, f]));

    for (const n of grp.nodes) {
        let el = null;
        let postSync = null;
        const a = n.attrs || {};

        if (n.kind === 'Start') {
            el = buildStartNode().element;
        } else if (n.kind === 'End') {
            el = buildEndNode().element;
        } else if (n.kind === 'WaitIdle') {
            el = buildWaitIdleNode().element;
        } else if (n.kind === 'ThreadFork') {
            el = buildThreadNode({ threadCount: a.count }).element;
        } else if (n.kind === 'IfElse') {
            el = buildIfElseNode({ operator: a.op || '==' }).element;
            const inps = el.querySelectorAll('.inp-ifelse-val');
            if (inps[0]) inps[0].value = a.valA || '';
            if (inps[1]) inps[1].value = a.valB || '';
        } else if (n.kind === 'LocalSpace') {
            const sName = a.spaceName || 'Local1';
            const spMatch = getCachedVarSpaces().find(s => s.Name === sName);
            el = buildLocalSpaceNode({
                name: sName,
                response: sName === 'Global' ? 'Global Space' : 'Loaded.',
                isOk: true,
                initialVars: spMatch?.Variables || []
            });
            const sInp = el.querySelector('.node-scope-inp');
            if (sInp && spMatch && sName !== 'Global') sInp.value = String(spMatch.ScopeId ?? 1);
        } else if (n.kind === 'CreateVar') {
            el = buildVariableNode({ mode: 'create', spaceName: a.space || 'Global', varName: a.varName || '', varType: a.varType || 'int' }).element;
            const vInp = el.querySelector('.inp-var-val');
            if (vInp && a.val !== undefined) vInp.value = a.val;
        } else if (n.kind === 'UseVar') {
            el = buildVariableNode({ mode: 'use', spaceName: a.space || 'Global', varName: a.varName || '' }).element;
            const vInp = el.querySelector('.inp-var-val');
            if (vInp && a.val !== undefined) vInp.value = a.val;
        } else if (n.kind === 'DeleteVar') {
            el = buildVariableNode({ mode: 'delete', spaceName: a.space || 'Global', varName: a.varName || '' }).element;
        } else if (n.kind === 'Include') {
            el = buildIncludeNode({ groupName: a.groupName || '', libs: a.libs || '' }).element;
        } else if (n.kind === 'CodeNode') {
            const obj = buildCodeNode();
            el = obj.element;
            postSync = obj.syncEditor;
            const cName = a.ref || 'Module1';
            const cDef = defsCodeByName.get(cName);
            const entry = getNodeEntry(el.dataset.nodeId);
            entry?.setName?.(cName);
            if (cDef) {
                const scInp = el.querySelector('.node-scope-inp');
                const prInp = el.querySelector('.inp-cn-priority');
                const ca = el.querySelector('.inp-code');
                if (scInp) scInp.value = String(cDef.scope ?? 1);
                if (prInp) prInp.value = cDef.priority || '';
                if (ca) ca.value = cDef.code || '';
            }
        } else if (n.kind === 'FuncInit') {
            const obj = buildInitializerNode();
            el = obj.element;
            postSync = obj.syncEditor;
            const fDef = defsSFuncByName.get(a.ref || '');
            if (fDef) {
                el.querySelector('.inp-fname').value = fDef.name;
                el.querySelector('.inp-fgroup').value = fDef.group || '';
                el.querySelector('.inp-rtype').value = fDef.ret || 'void';
                el.querySelector('.inp-import').value = fDef.imports || '';
                el.querySelector('.inp-init-priority').value = fDef.priority || '';
                el.querySelector('.node-scope-inp').value = String(fDef.scope ?? 1);
                el.querySelector('.inp-code').value = fDef.code || '';
                el.querySelector('.inp-fname').dispatchEvent(new Event('input'));
            }
        } else if (n.kind === 'InlineCode') {
            const obj = buildLineNode();
            el = obj.element;
            postSync = obj.syncEditor;
            const lDef = defs.inlines.get(a.ref || n.id);
            if (lDef) {
                el.querySelector('.inp-line-scope').value = lDef.space || 'Global';
                el.querySelector('.node-scope-inp').value = String(lDef.scope ?? 1);
                el.querySelector('.inp-line-rtype').value = lDef.rType || 'void';
                el.querySelector('.inp-line-import').value = lDef.imports || '';
                el.querySelector('.inp-line-priority').value = lDef.priority || '';
                el.querySelector('.inp-code').value = lDef.code || '';
                el.querySelector('.inp-line-rtype').dispatchEvent(new Event('input'));
            }
        } else if (n.kind === 'FunctionCall') {
            const obj = buildSFuncNode({ fName: a.fName || '', scopeName: a.space || 'Global' });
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
            el = buildFunctionCallNode(fnMeta);
            const argVals = parseArgsList(a.args);
            el.querySelectorAll('.inp-param').forEach((inp, idx) => {
                if (argVals[idx] !== undefined) inp.value = argVals[idx];
            });
        }

        if (!el) continue;
        const pos = lay.positions.get(n.id) || {
            x: 80 + (autoIdx % 4) * 380,
            y: 80 + Math.floor(autoIdx / 4) * 290
        };
        autoIdx++;
        canvas.addNode(el, pos.x, pos.y);
        postSync?.();
        idMap.set(n.id, el);
    }

    // 8. Reconnect Wires (src.outPin -> dst.inPin)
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

export async function saveWorkspaceProject(canvas, { forceBrowse = false } = {}) {
    await fetchWorkspaceState();
    const mode = wsState.mode || 'debug';
    let targetDir = '';

    if (mode === 'release') {
        if (forceBrowse || !wsState.lastProjectDir || wsState.lastProjectDir === wsState.cacheDir) {
            const picked = await new Promise((resolve) => {
                const initDir = wsState.projectsRoot || 'C:/';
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

    const bundle = await serializeCanvasToFlowFiles(canvas);
    const cfg = getProjectConfig();
    const includesJson = JSON.stringify(cfg.sfuncIncludes || []);
    const libsJson = JSON.stringify((cfg.loadedBuiltinLibs || []).map(x => `${x.scope}:${x.path}`));

    const url = `app://func?Call=ws&CMD=save&Mode=${encodeURIComponent(mode)}&Dir=${encodeURIComponent(targetDir)}&GlobalScope=${getGlobalScope()}&NodesCount=${bundle.nodesCount}&WiresCount=${bundle.wiresCount}&IncludesJson=${encodeURIComponent(includesJson)}&LibsJson=${encodeURIComponent(libsJson)}&Defs=${encodeURIComponent(bundle.defs)}&Graph=${encodeURIComponent(bundle.graph)}&Layout=${encodeURIComponent(bundle.layout)}`;
    const res = await fetch(url);
    const parsed = JSON.parse((await res.text()).trim());
    if (parsed?.ok) {
        await fetchWorkspaceState();
        logToConsole(`Saved [${parsed.mode.toUpperCase()}] -> ${parsed.dir} (${bundle.nodesCount} nodes, ${bundle.wiresCount} wires)`);
    } else {
        logToConsole(`Save failed: ${parsed?.error || 'Unknown error'}`, true);
    }
    return parsed;
}

export async function loadWorkspaceProject(canvas, { silentMissing = false } = {}) {
    await fetchWorkspaceState();
    const mode = wsState.mode || 'debug';
    let targetDir = '';

    if (mode === 'release') {
        const picked = await new Promise((resolve) => {
            const initDir = wsState.projectsRoot || 'C:/';
            fetch(`app://func?Call=browse&Mode=openproj&InitialDir=${encodeURIComponent(initDir)}`)
                .then(r => r.text())
                .then(t => resolve(t.trim()))
                .catch(() => resolve(''));
        });
        if (!picked) return { ok: false, cancelled: true };
        targetDir = picked;
    }

    const res = await fetch(`app://func?Call=ws&CMD=load&Mode=${encodeURIComponent(mode)}&Dir=${encodeURIComponent(targetDir)}`);
    const parsed = JSON.parse((await res.text()).trim());
    if (!parsed?.ok) {
        if (!silentMissing) logToConsole(`Load failed: ${parsed?.error || 'No project found'}`, true);
        return parsed;
    }

    const summary = await clearAndReconstructFromFlowFiles(parsed, canvas);
    await fetchWorkspaceState();
    logToConsole(`Loaded [${parsed.mode.toUpperCase()}] <- ${parsed.dir} (${summary.nodeCount} nodes, ${summary.wireCount} wires)`);
    return { ok: true, ...summary, dir: parsed.dir };
}
