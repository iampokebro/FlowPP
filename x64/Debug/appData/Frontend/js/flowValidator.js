import { parseKeyValuePairs } from './flowToCppCompiler.js';

const SIGNAL_OUT_PINS_BY_KIND = {
    Start: (a) => [`thread_0`],
    End: () => ['exec_out'],
    WaitIdle: () => ['exec_out'],
    ThreadFork: (a) => {
        const c = Math.max(1, parseInt(a?.count, 10) || 4);
        return Array.from({ length: c }, (_, i) => `thread_${i}`);
    },
    Merge: () => ['exec_out'],
    IfElse: () => ['if_out', 'else_out'],
    ForLoop: () => ['loop_body', 'done_out'],
    WhileLoop: () => ['loop_body', 'done_out'],
    SendSignal: () => ['exec_out'],
    GetSignal: () => ['exec_out'],
    EndSignal: () => ['exec_out'],
    SendDimension: (a) => {
        const c = Math.max(1, parseInt(a?.pinCount, 10) || 1);
        return Array.from({ length: c }, (_, i) => `sig_out_${i + 1}`);
    },
    GetDimension: (a) => {
        const c = Math.max(1, parseInt(a?.pinCount, 10) || 1);
        return Array.from({ length: c }, (_, i) => `sig_out_${i + 1}`);
    },
    EndDimension: (a) => {
        const c = Math.max(1, parseInt(a?.pinCount, 10) || 1);
        return Array.from({ length: c }, (_, i) => `sig_out_${i + 1}`);
    },
    GpuDispatch: () => ['exec_out'],
    InlineCode: () => ['exec_out'],
    FunctionCall: () => ['exec_out'],
    CallFunc: () => ['exec_out'],
    GraphFuncCall: () => ['exec_out'],
    UseVar: () => ['exec_out'],
    GpuUseVar: () => ['exec_out'],
    DeleteVar: () => ['exec_out'],
    GpuDeleteVar: () => ['exec_out'],
    UseStruct: () => ['exec_out'],
    VectorPushBack: () => ['exec_out'],
    GpuVectorPushBack: () => ['exec_out']
};

const DATA_OUT_PINS_BY_KIND = {
    LocalSpace: ['space_out'],
    GpuSpace: ['space_out'],
    CreateVar: ['var_out'],
    GpuCreateVar: ['var_out'],
    UseVar: ['var_out'],
    GpuUseVar: ['var_out'],
    AreaVar: ['var_out'],
    CreateArray: ['var_out'],
    CreateVector: ['var_out'],
    CreateMatrix: ['var_out'],
    GpuCreateArray: ['var_out'],
    GpuCreateVector: ['var_out'],
    GpuCreateMatrix: ['var_out'],
    VectorPushBack: ['var_out'],
    GpuVectorPushBack: ['var_out'],
    GpuBuffer: ['buf_out'],
    ForLoop: ['iter_out'],
    WhileLoop: ['iter_out'],
    UseStruct: ['struct_out', 'space_out'],
    InlineCode: ['return_out'],
    FunctionCall: ['return_out'],
    CallFunc: ['return_out'],
    GraphFuncCall: ['return_out'],
    SendSignal: ['return_out'],
    GetSignal: ['val_out'],
    EndSignal: ['return_out']
};

const SIGNAL_IN_PINS_BY_KIND = {
    End: ['exec_in'],
    WaitIdle: ['exec_in'],
    ThreadFork: ['exec_in'],
    Merge: (a) => {
        const c = Math.max(2, parseInt(a?.count, 10) || 2);
        return Array.from({ length: c }, (_, i) => `in_${i}`);
    },
    IfElse: ['exec_in'],
    ForLoop: ['exec_in'],
    WhileLoop: ['exec_in'],
    SendSignal: ['exec_in'],
    EndSignal: ['exec_in'],
    SendDimension: (a) => {
        const c = Math.max(1, parseInt(a?.pinCount, 10) || 1);
        return Array.from({ length: c }, (_, i) => `sig_in_${i + 1}`);
    },
    EndDimension: (a) => {
        const c = Math.max(1, parseInt(a?.pinCount, 10) || 1);
        return Array.from({ length: c }, (_, i) => `sig_in_${i + 1}`);
    },
    GpuDispatch: ['exec_in'],
    InlineCode: ['exec_in'],
    FunctionCall: ['exec_in'],
    CallFunc: ['exec_in'],
    GraphFuncCall: ['exec_in'],
    UseVar: ['exec_in'],
    GpuUseVar: ['exec_in'],
    DeleteVar: ['exec_in'],
    GpuDeleteVar: ['exec_in'],
    UseStruct: ['exec_in'],
    VectorPushBack: ['exec_in'],
    GpuVectorPushBack: ['exec_in']
};

function isSyncFlagLine(trimmed) {
    const low = String(trimmed || '').trim().toLowerCase();
    return low === 'update' || low === 'updated' ||
        low === '# update' || low === '# updated' ||
        low === '@update' || low === '@updated' ||
        low === '@flow-sync update' || low === '@flow-sync updated';
}

function unquoteName(rest) {
    const t = String(rest || '').trim();
    if (t.startsWith('"')) {
        const m = t.match(/^"((?:\\.|[^"\\])*)"/);
        return m ? m[1].replace(/\\"/g, '"').replace(/\\\\/g, '\\') : '';
    }
    return t.split(/\s+/)[0] || '';
}

function classifyOutPinKind(node, pinName) {
    const sigFn = SIGNAL_OUT_PINS_BY_KIND[node.kind];
    if (sigFn) {
        const sigs = sigFn(node.attrs);
        if (sigs.includes(pinName)) return 'signal';
    }
    if (pinName === 'exec_out' || pinName === 'if_out' || pinName === 'else_out' ||
        pinName === 'loop_body' || pinName === 'done_out' ||
        pinName.startsWith('thread_') || pinName.startsWith('sig_out_')) {
        return 'signal';
    }
    const dataPins = DATA_OUT_PINS_BY_KIND[node.kind];
    if (dataPins && (dataPins.includes(pinName) || pinName.startsWith('ret_'))) return 'data';
    if (node.declaredOutputs?.has(pinName)) {
        return node.declaredOutputs.get(pinName) === 'sig' ? 'signal' : 'data';
    }
    return 'unknown';
}

function classifyInPinKind(node, pinName) {
    const sigEntry = SIGNAL_IN_PINS_BY_KIND[node.kind];
    if (typeof sigEntry === 'function') {
        if (sigEntry(node.attrs).includes(pinName)) return 'signal';
    } else if (Array.isArray(sigEntry)) {
        if (sigEntry.includes(pinName)) return 'signal';
    }
    if (pinName === 'exec_in' || pinName.startsWith('in_') && node.kind === 'Merge' || pinName.startsWith('sig_in_')) {
        return 'signal';
    }
    return 'data';
}

function parseOutputsSignature(sigText) {
    const map = new Map();
    const m = String(sigText || '').match(/\(([^)]*)\)/);
    if (!m || !m[1].trim()) return map;
    for (const part of m[1].split(',')) {
        const seg = part.trim();
        const colon = seg.indexOf(':');
        if (colon > 0) {
            map.set(seg.slice(0, colon).trim(), seg.slice(colon + 1).trim());
        }
    }
    return map;
}

export function validateFlowBundle({ definitions = '', graph = '', layout = '' } = {}) {
    const errors = [];
    const warnings = [];
    const pushErr = (code, msg, { nodeId = '', pin = '', wire = '', hint = '' } = {}) => {
        errors.push({ severity: 'error', code, nodeId, pin, wire, message: msg, hint });
    };
    const pushWarn = (code, msg, { nodeId = '', pin = '', wire = '', hint = '' } = {}) => {
        warnings.push({ severity: 'warning', code, nodeId, pin, wire, message: msg, hint });
    };

    let dimension = 'coding';
    const spaces = new Map();
    const codeNodes = new Map();
    const sFuncs = new Map();
    const structs = new Map();
    const inlines = new Map();
    const graphFuncs = new Map();

    // Parse definitions.flow
    let block = null;
    const defLines = String(definitions || '').replace(/\r\n/g, '\n').split('\n');
    for (let ln = 0; ln < defLines.length; ln++) {
        const trimmed = defLines[ln].trim();
        if (!block) {
            if (!trimmed || trimmed.startsWith('#') || isSyncFlagLine(trimmed)) continue;
            if (trimmed.startsWith('@flow-meta')) {
                const kv = parseKeyValuePairs(trimmed);
                if (kv.dimension === 'gpu' || kv.dimension === 'coding') dimension = kv.dimension;
            } else if (trimmed.startsWith('@space ')) {
                const rest = trimmed.slice(7).trim();
                const name = unquoteName(rest);
                block = { kind: 'space', name, vars: [] };
            } else if (trimmed.startsWith('@code ')) {
                const rest = trimmed.slice(6).trim();
                const name = unquoteName(rest);
                const kv = parseKeyValuePairs(rest);
                const key = `${kv.dim === 'gpu' ? 'gpu' : 'coding'}:${kv.name || name}`;
                if (codeNodes.has(key)) {
                    pushWarn('W_DUP_CODE_DEF', `Duplicate @code block "${kv.name || name}" in ${kv.dim || 'coding'} dimension.`, { hint: 'Keep one unique @code definition per module name.' });
                }
                block = { kind: 'code', key, name: kv.name || name };
            } else if (trimmed.startsWith('@sfunc ')) {
                const rest = trimmed.slice(7).trim();
                const name = unquoteName(rest);
                const kv = parseKeyValuePairs(rest);
                const key = `${kv.dim === 'gpu' ? 'gpu' : 'coding'}:${name}`;
                block = { kind: 'sfunc', key, name };
            } else if (trimmed.startsWith('@struct ')) {
                const rest = trimmed.slice(8).trim();
                const name = unquoteName(rest);
                block = { kind: 'struct', name };
            } else if (trimmed.startsWith('@inline ')) {
                const rest = trimmed.slice(8).trim();
                const id = unquoteName(rest);
                block = { kind: 'inline', id };
            } else if (trimmed.startsWith('@graphfunc ')) {
                const rest = trimmed.slice(11).trim();
                const id = unquoteName(rest);
                block = { kind: 'graphfunc', id, nodes: [], wires: [] };
            }
        } else if (trimmed === '@end') {
            if (block.kind === 'space') spaces.set(block.name, block);
            else if (block.kind === 'code') codeNodes.set(block.key, block);
            else if (block.kind === 'sfunc') sFuncs.set(block.key, block);
            else if (block.kind === 'struct') structs.set(block.name, block);
            else if (block.kind === 'inline') inlines.set(block.id, block);
            else if (block.kind === 'graphfunc') graphFuncs.set(block.id, block);
            block = null;
        } else if (block.kind === 'graphfunc') {
            if (trimmed.startsWith('@gfnode ')) {
                const arrowIdx = trimmed.lastIndexOf('->');
                const head = (arrowIdx >= 0 ? trimmed.slice(8, arrowIdx) : trimmed.slice(8)).trim();
                const m = head.match(/^([A-Za-z0-9_]+)\s*:\s*([A-Za-z0-9_]+)\s*(.*)$/);
                if (m) {
                    block.nodes.push({
                        id: m[1],
                        kind: m[2],
                        attrs: parseKeyValuePairs(m[3] || ''),
                        declaredOutputs: arrowIdx >= 0 ? parseOutputsSignature(trimmed.slice(arrowIdx + 2)) : new Map()
                    });
                } else {
                    pushErr('E_GF_NODE_SYNTAX', `Malformed @gfnode inside @graphfunc ${block.id} at definitions.flow:${ln + 1}.`, {
                        nodeId: block.id,
                        hint: 'Expected "@gfnode <id> : <Kind> attrs... -> (out:type)".'
                    });
                }
            } else if (trimmed.startsWith('@gfwire ')) {
                const wm = trimmed.slice(8).trim().match(/^([A-Za-z0-9_]+)\.([A-Za-z0-9_]+)\s*->\s*([A-Za-z0-9_]+)\.([A-Za-z0-9_]+)$/);
                if (wm) {
                    block.wires.push({ srcNode: wm[1], srcPin: wm[2], dstNode: wm[3], dstPin: wm[4] });
                } else {
                    pushErr('E_GF_WIRE_SYNTAX', `Malformed @gfwire inside @graphfunc ${block.id} at definitions.flow:${ln + 1}.`, {
                        nodeId: block.id,
                        hint: 'Expected "@gfwire srcNode.srcPin -> dstNode.dstPin".'
                    });
                }
            }
        }
    }
    if (block) {
        pushErr('E_UNCLOSED_BLOCK', `Unclosed @${block.kind} block in definitions.flow (missing @end).`, {
            nodeId: block.id || block.name || '',
            hint: 'Add "@end" to close the block.'
        });
    }

    // Parse graph.flow
    const nodes = [];
    const nodeById = new Map();
    const wires = [];
    let inWires = false;
    const graphLines = String(graph || '').replace(/\r\n/g, '\n').split('\n');
    for (let ln = 0; ln < graphLines.length; ln++) {
        const line = graphLines[ln].trim();
        if (!line || line.startsWith('#') || line.startsWith('@flow-meta') || isSyncFlagLine(line)) continue;
        if (line === '@wires') { inWires = true; continue; }
        if (line === '@end') { inWires = false; continue; }

        if (inWires) {
            const wm = line.match(/^([A-Za-z0-9_]+)\.([A-Za-z0-9_]+)\s*->\s*([A-Za-z0-9_]+)\.([A-Za-z0-9_]+)$/);
            if (wm) {
                wires.push({ srcNode: wm[1], srcPin: wm[2], dstNode: wm[3], dstPin: wm[4], line: ln + 1 });
            } else {
                pushErr('E_WIRE_SYNTAX', `Invalid wire syntax at graph.flow:${ln + 1}: "${line}"`, {
                    wire: line,
                    hint: 'Use "<srcNodeId>.<srcPin> -> <dstNodeId>.<dstPin>".'
                });
            }
        } else if (line.startsWith('@node ')) {
            const arrowIdx = line.lastIndexOf('->');
            const head = (arrowIdx >= 0 ? line.slice(6, arrowIdx) : line.slice(6)).trim();
            const m = head.match(/^([A-Za-z0-9_]+)\s*:\s*([A-Za-z0-9_]+)\s*(.*)$/);
            if (!m) {
                pushErr('E_NODE_SYNTAX', `Malformed @node declaration at graph.flow:${ln + 1}: "${line}"`, {
                    hint: 'Use "@node <id> : <Kind> key=val -> (outPin:type)".'
                });
                continue;
            }
            const id = m[1];
            const kind = m[2];
            if (nodeById.has(id)) {
                pushErr('E_NODE_ID_COLLISION', `Duplicate node ID "${id}" at graph.flow:${ln + 1}.`, {
                    nodeId: id,
                    hint: `Rename one of the "${id}" nodes so every @node ID is unique.`
                });
                continue;
            }
            const nodeObj = {
                id,
                kind,
                attrs: parseKeyValuePairs(m[3] || ''),
                declaredOutputs: arrowIdx >= 0 ? parseOutputsSignature(line.slice(arrowIdx + 2)) : new Map()
            };
            nodes.push(nodeObj);
            nodeById.set(id, nodeObj);
        }
    }

    // Check cross-file references & schemas
    for (const n of nodes) {
        const nDim = n.attrs.dim === 'gpu' ? 'gpu' : (n.attrs.dim === 'coding' ? 'coding' : dimension);
        if (n.kind === 'CodeNode') {
            const ref = n.attrs.ref || '';
            if (!ref || (!codeNodes.has(`${nDim}:${ref}`) && !codeNodes.has(`coding:${ref}`) && !codeNodes.has(`gpu:${ref}`))) {
                pushErr('E_MISSING_CODE_DEF', `CodeNode "${n.id}" references missing @code "${ref}" in definitions.flow.`, {
                    nodeId: n.id,
                    hint: `Add "@code ${ref || 'Module1'} dim=${nDim} ... @end" to definitions.flow.`
                });
            }
        } else if (n.kind === 'FuncInit') {
            const ref = n.attrs.ref || '';
            if (ref && !sFuncs.has(`${nDim}:${ref}`) && !sFuncs.has(`coding:${ref}`) && !sFuncs.has(`gpu:${ref}`)) {
                pushErr('E_MISSING_SFUNC_DEF', `FuncInit "${n.id}" references missing @sfunc "${ref}" in definitions.flow.`, {
                    nodeId: n.id,
                    hint: `Add "@sfunc ${ref} ... @end" to definitions.flow.`
                });
            }
        } else if (n.kind === 'InlineCode') {
            const ref = n.attrs.ref || n.id;
            if (!inlines.has(ref)) {
                pushWarn('W_MISSING_INLINE_DEF', `InlineCode "${n.id}" has no matching @inline "${ref}" body in definitions.flow.`, {
                    nodeId: n.id,
                    hint: `Add "@inline ${ref} ... @end" in definitions.flow.`
                });
            }
        } else if (n.kind === 'UseStruct') {
            const p = n.attrs.parent || '';
            if (p && !structs.has(p)) {
                pushErr('E_MISSING_STRUCT_DEF', `UseStruct "${n.id}" references undefined @struct "${p}".`, {
                    nodeId: n.id,
                    hint: `Define "@struct ${p} ... @end" in definitions.flow.`
                });
            }
        } else if (n.kind === 'GraphFuncArea') {
            try {
                if (n.attrs.params) JSON.parse(n.attrs.params);
            } catch (_) {
                pushErr('E_INVALID_GF_PARAMS', `GraphFuncArea "${n.id}" has invalid JSON in params attribute.`, {
                    nodeId: n.id,
                    hint: 'Use valid JSON array syntax such as params=[{"name":"x","type":"double"}].'
                });
            }
            try {
                if (n.attrs.outputs) JSON.parse(n.attrs.outputs);
            } catch (_) {
                pushErr('E_INVALID_GF_OUTPUTS', `GraphFuncArea "${n.id}" has invalid JSON in outputs attribute.`, {
                    nodeId: n.id,
                    hint: 'Use valid JSON array syntax such as outputs=[{"name":"res","type":"double"}].'
                });
            }
            const gf = graphFuncs.get(n.id);
            if (!gf) {
                pushWarn('W_GF_EMPTY_SUBGRAPH', `GraphFuncArea "${n.id}" has no @graphfunc "${n.id}" block in definitions.flow.`, {
                    nodeId: n.id,
                    hint: `Add "@graphfunc ${n.id} ... @end" in definitions.flow.`
                });
            } else {
                const subIds = new Set(gf.nodes.map(sn => sn.id));
                const prefix = `${n.id}__`;
                const resolveGfId = (id) => {
                    if (id === '__entry__' || id === '__end__') return id;
                    if (subIds.has(id)) return id;
                    if (subIds.has(`${prefix}${id}`)) return `${prefix}${id}`;
                    return '';
                };
                for (const gw of gf.wires) {
                    const sId = resolveGfId(gw.srcNode);
                    const dId = resolveGfId(gw.dstNode);
                    if (!sId || !dId) {
                        pushErr('E_GF_BROKEN_WIRE', `Broken @gfwire "${gw.srcNode}.${gw.srcPin} -> ${gw.dstNode}.${gw.dstPin}" inside GraphFuncArea "${n.id}".`, {
                            nodeId: n.id,
                            wire: `${gw.srcNode}.${gw.srcPin} -> ${gw.dstNode}.${gw.dstPin}`,
                            hint: 'Check that both subnodes exist inside @graphfunc or use __entry__ / __end__.'
                        });
                    }
                    if (gw.srcNode === '__entry__' && gw.srcPin !== 'exec_out' && !gw.srcPin.startsWith('param_')) {
                        pushErr('E_GF_BOUNDARY_PIN', `Invalid __entry__ output pin "${gw.srcPin}" in @graphfunc "${n.id}".`, {
                            nodeId: n.id,
                            pin: gw.srcPin,
                            hint: 'Use "__entry__.exec_out" or "__entry__.param_0", "__entry__.param_1", ...'
                        });
                    }
                    if (gw.dstNode === '__end__' && gw.dstPin !== 'exec_in' && !gw.dstPin.startsWith('ret_')) {
                        pushErr('E_GF_BOUNDARY_PIN', `Invalid __end__ input pin "${gw.dstPin}" in @graphfunc "${n.id}".`, {
                            nodeId: n.id,
                            pin: gw.dstPin,
                            hint: 'Use "__end__.exec_in" or "__end__.ret_0", "__end__.ret_1", ...'
                        });
                    }
                }
            }
        }
    }

    // Validate top-level wires (missing nodes & pin compatibility)
    const incomingWireCounts = new Map();
    const outAdj = new Map();
    for (const w of wires) {
        const wireStr = `${w.srcNode}.${w.srcPin} -> ${w.dstNode}.${w.dstPin}`;
        const src = nodeById.get(w.srcNode);
        const dst = nodeById.get(w.dstNode);
        if (!src) {
            pushErr('E_WIRE_MISSING_SRC', `Wire "${wireStr}" references unknown source node "${w.srcNode}".`, {
                nodeId: w.srcNode,
                pin: w.srcPin,
                wire: wireStr,
                hint: `Ensure "@node ${w.srcNode} : ..." is declared in graph.flow.`
            });
            continue;
        }
        if (!dst) {
            pushErr('E_WIRE_MISSING_DST', `Wire "${wireStr}" references unknown destination node "${w.dstNode}".`, {
                nodeId: w.dstNode,
                pin: w.dstPin,
                wire: wireStr,
                hint: `Ensure "@node ${w.dstNode} : ..." is declared in graph.flow.`
            });
            continue;
        }
        if (w.srcNode === w.dstNode) {
            pushErr('E_SELF_WIRE', `Self-loop wire "${wireStr}" on node "${w.srcNode}" is invalid.`, {
                nodeId: w.srcNode,
                wire: wireStr,
                hint: 'Connect output pins to a different downstream node.'
            });
            continue;
        }

        const outKind = classifyOutPinKind(src, w.srcPin);
        const inKind = classifyInPinKind(dst, w.dstPin);
        if (outKind !== 'unknown' && outKind !== inKind) {
            pushErr('E_PIN_KIND_MISMATCH', `Pin kind mismatch on wire "${wireStr}": "${src.id}.${w.srcPin}" is ${outKind} but "${dst.id}.${w.dstPin}" expects ${inKind}.`, {
                nodeId: dst.id,
                pin: w.dstPin,
                wire: wireStr,
                hint: `Connect signal pins only to signal pins, and data pins only to data pins.`
            });
        }

        incomingWireCounts.set(dst.id, (incomingWireCounts.get(dst.id) || 0) + 1);
        if (outKind === 'signal' || inKind === 'signal') {
            if (!outAdj.has(src.id)) outAdj.set(src.id, []);
            outAdj.get(src.id).push(dst.id);
        }
    }

    // Check Start/End & Merge rules
    const starts = nodes.filter(n => n.kind === 'Start');
    const ends = nodes.filter(n => n.kind === 'End' || n.kind === 'EndSignal' || n.kind === 'EndDimension');
    if (dimension === 'coding' && nodes.length > 0) {
        if (starts.length === 0) {
            pushErr('E_MISSING_START', `Coding graph has no Start node.`, {
                hint: 'Add "@node start_1 : Start -> (thread_0:sig)" to graph.flow.'
            });
        }
        if (ends.length === 0) {
            pushWarn('W_MISSING_END', `Coding graph has no End / EndSignal / EndDimension node.`, {
                hint: 'Add "@node end_1 : End -> ()" and wire the execution path to End.'
            });
        } else if (starts.length > 0) {
            // BFS reachability from Start to any End
            const visited = new Set();
            const q = starts.map(s => s.id);
            while (q.length > 0) {
                const cur = q.shift();
                if (visited.has(cur)) continue;
                visited.add(cur);
                for (const nxt of (outAdj.get(cur) || [])) q.push(nxt);
            }
            const reachedEnd = ends.some(e => visited.has(e.id));
            if (!reachedEnd) {
                pushWarn('W_START_TO_END_DISCONNECTED', `No signal path connects Start to any End node.`, {
                    nodeId: starts[0].id,
                    hint: `Connect "${starts[0].id}.thread_0" through your execution nodes to an End node.`
                });
            }
        }
    }

    for (const mNode of nodes.filter(n => n.kind === 'Merge')) {
        const inc = wires.filter(w => w.dstNode === mNode.id && classifyInPinKind(mNode, w.dstPin) === 'signal').length;
        if (inc < 2) {
            pushWarn('W_MERGE_UNDERFLOW', `Merge node "${mNode.id}" only has ${inc} incoming signal wire(s).`, {
                nodeId: mNode.id,
                hint: 'Wire at least 2 signal branches into Merge (in_0, in_1, ...).'
            });
        }
    }

    // Layout overlap / missing coordinate notice
    if (nodes.length > 1 && String(layout || '').trim()) {
        const hasAnyPos = /@pos\s+/m.test(layout);
        if (!hasAnyPos) {
            pushWarn('W_NO_LAYOUT_POS', 'layout.flow has no @pos coordinates; Auto-Layout will arrange nodes.', {
                hint: 'Click "Auto-Layout" or omit layout.flow when generating graphs via AI.'
            });
        }
    }

    return {
        ok: errors.length === 0,
        dimension,
        nodeCount: nodes.length,
        wireCount: wires.length,
        errors,
        warnings
    };
}
