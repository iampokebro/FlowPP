import { getNodeEntry } from './getID.js';

function mapTypeForLang(typeStr, isGpu) {
    const raw = String(typeStr || 'double').trim();
    const t = raw.toLowerCase();
    if (isGpu) {
        if (t === 'int' || t === 'long') return 'int';
        if (t === 'double') return 'double';
        if (t === 'bool' || t === 'uchar') return 'uchar';
        if (t === 'char') return 'char';
        if (t === 'array' || t === 'vector' || t === 'matrix' || t.startsWith('array<') || t.startsWith('vector<') || t.startsWith('matrix<')) return '__global float*';
        if (t === 'void') return 'void';
        return 'float';
    }
    if (t === 'int' || t === 'float' || t === 'double' || t === 'bool' || t === 'char' || t === 'void') return t;
    if (t === 'string' || t === 'std::string') return 'std::string';
    if (t.startsWith('vector<') && raw.endsWith('>')) {
        return `std::vector<${mapTypeForLang(raw.slice(7, -1), false)}>`;
    }
    if (t.startsWith('array<') && raw.endsWith('>')) {
        return `std::vector<${mapTypeForLang(raw.slice(6, -1), false)}>`;
    }
    if (t.startsWith('matrix<') && raw.endsWith('>')) {
        return `std::vector<std::vector<${mapTypeForLang(raw.slice(7, -1), false)}>>`;
    }
    if (t === 'array' || t === 'vector') return 'std::vector<double>';
    if (t === 'matrix') return 'std::vector<std::vector<double>>';
    return raw || 'double';
}

function defaultLiteral(typeStr, isGpu) {
    const t = String(typeStr || 'double').trim().toLowerCase();
    if (t === 'bool' || t === 'uchar') return isGpu ? '0' : 'false';
    if (t === 'char') return "'\\0'";
    if (t === 'string' || t === 'std::string') return 'std::string("")';
    if (t === 'int' || t === 'long') return '0';
    if (t === 'float') return '0.0f';
    return '0.0';
}

function formatFallbackExpr(raw, expectedType, isGpu) {
    const s = String(raw ?? '').trim();
    if (!s) return defaultLiteral(expectedType, isGpu);
    if (s.startsWith('$') && s.length > 1) return s;
    const t = String(expectedType || '').trim().toLowerCase();
    if ((t === 'string' || t === 'std::string') && !s.startsWith('"')) {
        return `std::string("${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}")`;
    }
    if (t === 'bool') {
        if (s.toLowerCase() === 'true' || s === '1') return isGpu ? '1' : 'true';
        if (s.toLowerCase() === 'false' || s === '0') return isGpu ? '0' : 'false';
    }
    return s;
}

export function formatAreaVarDeclaration({ varName = 'localVar', varType = 'double', value = '', isGpu = false } = {}) {
    const cleanName = String(varName || 'localVar').trim().replace(/[^A-Za-z0-9_]/g, '_') || 'localVar';
    const vn = /^[0-9]/.test(cleanName) ? `_${cleanName}` : cleanName;
    const rawType = String(varType || (isGpu ? 'float' : 'double')).trim();
    const t = rawType.toLowerCase();
    const raw = String(value ?? '').trim();

    if (t === 'array' || t === 'vector' || t.startsWith('array<') || t.startsWith('vector<')) {
        const items = raw ? raw.replace(/^[\[{]|[\]}]$/g, '').trim() : '';
        if (isGpu) {
            const list = items ? items.split(',').map(s => s.trim()).filter(Boolean) : ['0.0f'];
            return `float ${vn}[${Math.max(1, list.length)}] = { ${list.join(', ')} };`;
        }
        const cppT = mapTypeForLang(rawType, false);
        return items
            ? `${cppT} ${vn} = { ${items} };`
            : `${cppT} ${vn};`;
    }

    if ((t === 'matrix' || t.startsWith('matrix<')) && !isGpu) {
        const cppT = mapTypeForLang(rawType, false);
        if (!raw) return `${cppT} ${vn};`;
        const normalized = raw.startsWith('{') ? raw : `{ ${raw} }`;
        return `${cppT} ${vn} = ${normalized};`;
    }

    if (t === 'string' || t === 'std::string') {
        const strLit = raw.startsWith('"') ? raw : `"${raw.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
        return `std::string ${vn} = ${strLit};`;
    }

    if (t === 'char') {
        const ch = raw
            ? (raw.startsWith("'") ? raw : `'${raw[0].replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`)
            : "'\\0'";
        return `char ${vn} = ${ch};`;
    }

    if (t === 'bool' || t === 'uchar') {
        let lit = raw || (isGpu ? '0' : 'false');
        if (isGpu) {
            if (lit.toLowerCase() === 'true') lit = '1';
            else if (lit.toLowerCase() === 'false') lit = '0';
            return `uchar ${vn} = ${lit};`;
        }
        if (lit === '1') lit = 'true';
        else if (lit === '0') lit = 'false';
        return `bool ${vn} = ${lit};`;
    }

    if (t === 'int' || t === 'long') {
        return `int ${vn} = ${raw || '0'};`;
    }

    if (t === 'float') {
        let fLit = raw || '0.0f';
        if (/^-?\d+(\.\d+)?$/.test(fLit)) fLit = `${fLit}f`;
        return `float ${vn} = ${fLit};`;
    }

    if (t === 'double') {
        return `double ${vn} = ${raw || '0.0'};`;
    }

    return raw ? `${rawType} ${vn} = ${raw};` : `${rawType} ${vn}{};`;
}

function replaceAreaLocalDollars(code, namesSet) {
    if (!namesSet || namesSet.size === 0) return code;
    return code.replace(/("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|\$([A-Za-z_]\w*)/g, (full, strLit, id) => {
        if (strLit) return strLit;
        return namesSet.has(id) ? id : full;
    });
}

/**
 * Compiles a Graph Function Area's internal sub-canvas nodes & wires into native C++ (Coding)
 * or OpenCL C99 (GPU) code ready for Base Master / OpenCL registration.
 */
export function compileSubgraphToCode({
    fnName = 'GraphFn',
    dimension = 'coding',
    params = [],
    outputs = [],
    subCanvas
} = {}) {
    const isGpu = dimension === 'gpu';
    if (!subCanvas?.worldCanvas) {
        return { ok: false, error: 'Subgraph canvas is not initialized.' };
    }

    const nodeEls = Array.from(subCanvas.worldCanvas.querySelectorAll('.bp-node'));
    const dataById = new Map();
    const elById = new Map();
    let entryId = null;
    let endId = null;

    for (const el of nodeEls) {
        const nid = el.dataset.nodeId;
        if (!nid) continue;
        elById.set(nid, el);
        const entry = getNodeEntry(nid);
        const data = (typeof entry?.getData === 'function' ? entry.getData() : null) || {};
        dataById.set(nid, data);
        if (data.nodeType === 'gfEntry') entryId = nid;
        else if (data.nodeType === 'gfEnd') endId = nid;
    }

    if (!entryId || !endId) {
        return { ok: false, error: 'Missing internal Entry or End node inside Graph Function Area.' };
    }

    // Build wire lookup tables strictly inside this sub-canvas
    const inWireMap = new Map();  // `${dstId}.${dstPin}` -> { srcId, srcPin }
    const outWiresMap = new Map(); // `${srcId}.${srcPin}` -> [ { dstId, dstPin } ]

    for (const w of subCanvas.wires) {
        if (!w.outPin?.isConnected || !w.inPin?.isConnected) continue;
        const srcId = w.outPin.closest('.bp-node')?.dataset.nodeId;
        const dstId = w.inPin.closest('.bp-node')?.dataset.nodeId;
        const srcPin = w.outPin.dataset.pinName || 'out';
        const dstPin = w.inPin.dataset.pinName || 'in';
        if (!srcId || !dstId) continue;
        inWireMap.set(`${dstId}.${dstPin}`, { srcId, srcPin });
        const oKey = `${srcId}.${srcPin}`;
        if (!outWiresMap.has(oKey)) outWiresMap.set(oKey, []);
        outWiresMap.get(oKey).push({ dstId, dstPin });
    }

    const paramNamesSet = new Set(params.map(p => p.name));
    const localVarDecls = new Set();
    const areaVarNamesSet = new Set();
    const areaDeclLines = [];

    for (const [nid, data] of dataById.entries()) {
        if (data.nodeType !== 'areaVar') continue;
        const rawVn = String(data.varName || '').trim().replace(/[^A-Za-z0-9_]/g, '_');
        if (!rawVn) {
            return { ok: false, error: `Area Local Var [${nid}] is missing a variable name.` };
        }
        const cleanVn = /^[0-9]/.test(rawVn) ? `_${rawVn}` : rawVn;
        if (paramNamesSet.has(cleanVn)) {
            return { ok: false, error: `Area Local Var "${cleanVn}" conflicts with an Entry parameter name.` };
        }
        if (areaVarNamesSet.has(cleanVn)) {
            return { ok: false, error: `Duplicate Area Local Var "${cleanVn}" inside Graph Function Area.` };
        }
        areaVarNamesSet.add(cleanVn);
        localVarDecls.add(cleanVn);
        areaDeclLines.push(`    ${formatAreaVarDeclaration({ varName: cleanVn, varType: data.varType, value: data.value, isGpu })}`);
    }
    const resultVarByNode = new Map(); // nodeId -> C++/CL variable name holding its return value
    const loopVarByNode = new Map();   // loopNodeId -> C++/CL loop counter variable name
    let tempSeq = 0;
    const nextTemp = (prefix = '__gf_t') => `${prefix}_${++tempSeq}`;

    const resolveDataPin = (nodeId, pinName, fallbackRaw = '', fallbackType = 'double') => {
        const wire = inWireMap.get(`${nodeId}.${pinName}`);
        if (!wire) {
            return formatFallbackExpr(fallbackRaw, fallbackType, isGpu);
        }
        const srcData = dataById.get(wire.srcId) || {};
        if (srcData.nodeType === 'gfEntry') {
            if (wire.srcPin.startsWith('param_')) {
                const idx = parseInt(wire.srcPin.slice(6), 10);
                const p = params[idx];
                if (p?.name) return p.name;
            }
        }
        if (loopVarByNode.has(wire.srcId)) {
            return loopVarByNode.get(wire.srcId);
        }
        if (resultVarByNode.has(wire.srcId)) {
            return resultVarByNode.get(wire.srcId);
        }
        if (srcData.nodeType === 'areaVar') {
            const vn = (srcData.varName || '').trim().replace(/[^A-Za-z0-9_]/g, '_');
            if (vn) return /^[0-9]/.test(vn) ? `_${vn}` : vn;
        }
        if (srcData.nodeType === 'varUse' || srcData.nodeType === 'varCreate' || srcData.nodeType === 'structUse') {
            const vn = (srcData.varName || srcData.instanceName || '').trim();
            if (vn) return (paramNamesSet.has(vn) || localVarDecls.has(vn)) ? vn : `$${vn}`;
        }
        if (srcData.nodeType === 'createArray' || srcData.nodeType === 'createVector' || srcData.nodeType === 'createMatrix' ||
            srcData.nodeType === 'gpuCreateArray' || srcData.nodeType === 'gpuCreateVector' || srcData.nodeType === 'gpuCreateMatrix' ||
            srcData.nodeType === 'gpuBuffer') {
            const vn = (srcData.varName || srcData.name || '').trim();
            if (vn) return isGpu ? `$${vn}` : `Local->var("${vn}")`;
        }
        return formatFallbackExpr(fallbackRaw, fallbackType, isGpu);
    };

    const rawRetType = outputs.length === 0
        ? 'void'
        : (outputs.length > 1 ? (isGpu ? mapTypeForLang(outputs[0].type, true) : 'std::string') : mapTypeForLang(outputs[0].type, isGpu));
    const returnTypeForBackend = (outputs.length === 0)
        ? 'void'
        : (outputs.length > 1 && !isGpu ? 'std::string' : (outputs[0].type || 'double'));

    let reachedEnd = false;

    const emitBranch = (srcId, outPinName, indent, activeStack) => {
        const edges = outWiresMap.get(`${srcId}.${outPinName}`) || [];
        const lines = [];
        for (const edge of edges) {
            const nid = edge.dstId;
            if (activeStack.has(nid)) {
                lines.push(`${indent}// Cycle skipped back to ${nid}`);
                continue;
            }
            const nextStack = new Set(activeStack);
            nextStack.add(nid);
            const nd = dataById.get(nid) || {};
            const el = elById.get(nid);
            const nt = nd.nodeType || '';

            if (nt === 'gfEnd') {
                reachedEnd = true;
                if (outputs.length === 0 || returnTypeForBackend === 'void') {
                    lines.push(`${indent}return;`);
                } else if (outputs.length === 1) {
                    const out0 = outputs[0];
                    const expr = resolveDataPin(nid, 'ret_0', out0.fallback, out0.type);
                    const castT = mapTypeForLang(out0.type, isGpu);
                    if (!isGpu && (castT === 'std::string')) {
                        lines.push(`${indent}return static_cast<std::string>(${expr});`);
                    } else {
                        lines.push(`${indent}return (${castT})(${expr});`);
                    }
                } else {
                    if (isGpu) {
                        const out0 = outputs[0];
                        const expr = resolveDataPin(nid, 'ret_0', out0.fallback, out0.type);
                        lines.push(`${indent}return (${rawRetType})(${expr});`);
                    } else {
                        const ss = nextTemp('__gf_oss');
                        lines.push(`${indent}std::ostringstream ${ss};`);
                        outputs.forEach((o, oi) => {
                            const expr = resolveDataPin(nid, `ret_${oi}`, o.fallback, o.type);
                            if (oi > 0) lines.push(`${indent}${ss} << ", ";`);
                            lines.push(`${indent}${ss} << (${expr});`);
                        });
                        lines.push(`${indent}return ${ss}.str();`);
                    }
                }
                continue;
            }

            if (nt === 'funcCall') {
                const fn = (nd.fName || '').trim();
                const paramInputs = el ? Array.from(el.querySelectorAll('.inp-param')) : [];
                const callArgs = paramInputs.map((inp, idx) => {
                    const ptype = inp.dataset.ptype || 'double';
                    return resolveDataPin(nid, `arg_${idx}`, inp.value, ptype);
                });
                const rt = String(nd.returnType || 'void').trim();
                const callExpr = `${fn}(${callArgs.join(', ')})`;
                if (!rt || rt === 'void') {
                    lines.push(`${indent}${callExpr};`);
                } else {
                    const tv = nextTemp('__gf_fn');
                    resultVarByNode.set(nid, tv);
                    const declT = isGpu ? mapTypeForLang(rt, true) : 'auto';
                    lines.push(`${indent}${declT} ${tv} = ${callExpr};`);
                }
                lines.push(...emitBranch(nid, 'exec_out', indent, nextStack));
                continue;
            }

            if (nt === 'sFuncCall' || nt === 'graphFuncCall') {
                const fn = (nd.fName || '').trim();
                const argInputs = el ? Array.from(el.querySelectorAll('.inp-sfunc-arg, .inp-gf-arg')) : [];
                const callArgs = argInputs.map((inp, idx) => resolveDataPin(nid, `arg_${idx}`, inp.value, inp.dataset.ptype || 'double'));
                const rt = String(nd.returnType || 'double').trim();
                if (!isGpu && nd.codeNode) {
                    const tv = nextTemp('__gf_cf');
                    const callExpr = `!${fn}(${callArgs.join(', ')})`;
                    if (!rt || rt === 'void') {
                        lines.push(`${indent}${callExpr};`);
                    } else {
                        resultVarByNode.set(nid, tv);
                        lines.push(`${indent}auto ${tv} = ${callExpr};`);
                    }
                } else {
                    const callExpr = `${fn}(${callArgs.join(', ')})`;
                    if (!rt || rt === 'void') {
                        lines.push(`${indent}${callExpr};`);
                    } else {
                        const tv = nextTemp('__gf_cf');
                        resultVarByNode.set(nid, tv);
                        const declT = isGpu ? mapTypeForLang(rt, true) : 'auto';
                        lines.push(`${indent}${declT} ${tv} = ${callExpr};`);
                    }
                }
                lines.push(...emitBranch(nid, 'exec_out', indent, nextStack));
                continue;
            }

            if (nt === 'ifElse') {
                const op = nd.operator || '==';
                const inA = el?.querySelector('.inp-if-a')?.value ?? '';
                const inB = el?.querySelector('.inp-if-b')?.value ?? '';
                const exprA = resolveDataPin(nid, 'in_a', inA, 'double');
                const exprB = resolveDataPin(nid, 'in_b', inB, 'double');
                lines.push(`${indent}if ((${exprA}) ${op} (${exprB})) {`);
                lines.push(...emitBranch(nid, 'if_out', `${indent}    `, nextStack));
                const elseEdges = outWiresMap.get(`${nid}.else_out`) || [];
                if (elseEdges.length > 0) {
                    lines.push(`${indent}} else {`);
                    lines.push(...emitBranch(nid, 'else_out', `${indent}    `, nextStack));
                }
                lines.push(`${indent}}`);
                continue;
            }

            if (nt === 'forLoop') {
                const rawVar = (nd.varName || '').trim() || `i_${nid}`;
                const op = nd.op || '<';
                const startExpr = resolveDataPin(nid, 'start_in', nd.startVal ?? '0', 'int');
                const endExpr = resolveDataPin(nid, 'end_in', nd.endVal ?? '5', 'int');
                const stepExpr = resolveDataPin(nid, 'step_in', nd.stepVal ?? '1', 'int');
                const cVar = paramNamesSet.has(rawVar) ? rawVar : `${rawVar}_${++tempSeq}`;
                loopVarByNode.set(nid, cVar);
                const declT = isGpu ? 'int' : 'long long';
                lines.push(`${indent}for (${declT} ${cVar} = (${startExpr}); ${cVar} ${op} (${endExpr}); ${cVar} += (${stepExpr})) {`);
                lines.push(...emitBranch(nid, 'loop_body', `${indent}    `, nextStack));
                lines.push(`${indent}}`);
                lines.push(...emitBranch(nid, 'done_out', indent, nextStack));
                continue;
            }

            if (nt === 'whileLoop') {
                const op = nd.operator || '<';
                const maxIter = Math.max(1, parseInt(nd.maxIter, 10) || 1000);
                const exprA = resolveDataPin(nid, 'in_a', nd.valA ?? '0', 'double');
                const exprB = resolveDataPin(nid, 'in_b', nd.valB ?? '0', 'double');
                const iterVar = nextTemp('__gf_witer');
                loopVarByNode.set(nid, iterVar);
                lines.push(`${indent}int ${iterVar} = 0;`);
                lines.push(`${indent}while (((${exprA}) ${op} (${exprB})) && ${iterVar} < ${maxIter}) {`);
                lines.push(...emitBranch(nid, 'loop_body', `${indent}    `, nextStack));
                lines.push(`${indent}    ${iterVar}++;`);
                lines.push(`${indent}}`);
                lines.push(...emitBranch(nid, 'done_out', indent, nextStack));
                continue;
            }

            if (nt === 'varUse') {
                const vn = (nd.varName || '').trim();
                const valExpr = resolveDataPin(nid, 'var_in', nd.value ?? '0', nd.varType || 'double');
                if (vn) {
                    if (paramNamesSet.has(vn) || localVarDecls.has(vn)) {
                        lines.push(`${indent}${vn} = (${valExpr});`);
                        resultVarByNode.set(nid, vn);
                    } else {
                        lines.push(`${indent}$${vn} = (${valExpr});`);
                        resultVarByNode.set(nid, `$${vn}`);
                    }
                }
                lines.push(...emitBranch(nid, 'exec_out', indent, nextStack));
                continue;
            }

            if (nt === 'vectorPushBack') {
                const vn = (nd.varName || '').trim();
                const valExpr = resolveDataPin(nid, 'val_in', nd.val ?? '0', 'double');
                const targetRef = inWireMap.has(`${nid}.vec_in`)
                    ? resolveDataPin(nid, 'vec_in', vn, 'vector')
                    : (vn ? ((paramNamesSet.has(vn) || localVarDecls.has(vn)) ? vn : `$${vn}`) : '');
                if (targetRef && !isGpu) {
                    lines.push(`${indent}${targetRef}.push_back(${valExpr});`);
                    resultVarByNode.set(nid, targetRef);
                }
                lines.push(...emitBranch(nid, 'exec_out', indent, nextStack));
                continue;
            }

            if (nt === 'lineInstruction') {
                const codeBody = (nd.code || '').trim();
                const rt = String(nd.rType || 'void').trim();
                const cRet = mapTypeForLang(rt, isGpu);
                if (isGpu) {
                    if (codeBody.includes('return')) {
                        if (cRet !== 'void') {
                            const tv = nextTemp('__gf_in');
                            resultVarByNode.set(nid, tv);
                            lines.push(`${indent}${cRet} ${tv} = 0;`);
                            lines.push(`${indent}{ ${codeBody.replace(/\breturn\s+([^;]+);/g, `${tv} = ($1);`)} }`);
                        } else {
                            lines.push(`${indent}{ ${codeBody.replace(/\breturn\s*;/g, '')} }`);
                        }
                    } else if (codeBody) {
                        lines.push(`${indent}{ ${codeBody} }`);
                    }
                } else {
                    if (cRet !== 'void') {
                        const tv = nextTemp('__gf_in');
                        resultVarByNode.set(nid, tv);
                        lines.push(`${indent}auto ${tv} = ([&]() -> ${cRet} {\n${indent}    ${codeBody}\n${indent}})();`);
                    } else {
                        lines.push(`${indent}([&]() -> void {\n${indent}    ${codeBody}\n${indent}})();`);
                    }
                }
                lines.push(...emitBranch(nid, 'exec_out', indent, nextStack));
                continue;
            }

            // Default passthrough
            lines.push(...emitBranch(nid, 'exec_out', indent, nextStack));
        }
        return lines;
    };

    const branchLines = emitBranch(entryId, 'exec_out', '    ', new Set([entryId]));
    if (!reachedEnd) {
        return {
            ok: false,
            error: 'Signal path from Entry node did not reach the End node inside the Graph Function Area.'
        };
    }

    const bodyLines = [...areaDeclLines, ...branchLines];

    // Add safety fallback return if any control-flow branch omits End
    if (returnTypeForBackend !== 'void') {
        if (isGpu) {
            bodyLines.push(`    return (${rawRetType})(${defaultLiteral(returnTypeForBackend, true)});`);
        } else if (outputs.length > 1) {
            bodyLines.push(`    return std::string("");`);
        } else {
            bodyLines.push(`    return (${rawRetType})(${defaultLiteral(returnTypeForBackend, false)});`);
        }
    }

    const bodyCode = replaceAreaLocalDollars(bodyLines.join('\n'), new Set([...paramNamesSet, ...areaVarNamesSet]));
    const sigStr = params.map(p => `${mapTypeForLang(p.type, isGpu)} ${p.name}`).join(', ');
    const previewHeader = isGpu
        ? `inline ${rawRetType} ${fnName}(${sigStr})`
        : `${rawRetType} ${fnName}(${sigStr})`;

    return {
        ok: true,
        fnName,
        dimension,
        returnType: returnTypeForBackend,
        paramsSpec: params.map(p => `${p.type}:${p.name}`).join('|'),
        bodyCode,
        previewSource: `${previewHeader} {\n${bodyCode}\n}`
    };
}
