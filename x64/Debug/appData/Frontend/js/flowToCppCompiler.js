import { getNodeEntry } from './getID.js';
import { compileSubgraphToCode, formatAreaVarDeclaration } from './graphFuncCompiler.js';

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

export function parseKeyValuePairs(str) {
    const out = {};
    const s = String(str || '');
    const n = s.length;
    let i = 0;

    while (i < n) {
        while (i < n && /\s/.test(s[i])) i++;
        if (i >= n) break;

        let keyEnd = i;
        if (/[A-Za-z_]/.test(s[i])) {
            keyEnd++;
            while (keyEnd < n && /[A-Za-z0-9_]/.test(s[keyEnd])) keyEnd++;
        }
        if (keyEnd === i || keyEnd >= n || s[keyEnd] !== '=') {
            while (i < n && !/\s/.test(s[i])) i++;
            continue;
        }

        const key = s.slice(i, keyEnd);
        i = keyEnd + 1;
        if (i >= n || /\s/.test(s[i])) {
            out[key] = '';
            continue;
        }

        let val = '';
        if (s[i] === '"') {
            i++;
            const start = i;
            while (i < n) {
                if (s[i] === '\\' && i + 1 < n) { i += 2; continue; }
                if (s[i] === '"') break;
                i++;
            }
            val = unqAttr(s.slice(start, i));
            if (i < n && s[i] === '"') i++;
        } else if (s[i] === '(' || s[i] === '[' || s[i] === '{') {
            const openCh = s[i];
            const closeCh = openCh === '(' ? ')' : (openCh === '[' ? ']' : '}');
            const start = i;
            let depth = 0;
            let inQ = false;
            let qChar = '';
            while (i < n) {
                const ch = s[i];
                if (inQ) {
                    if (ch === '\\' && i + 1 < n) { i += 2; continue; }
                    if (ch === qChar) inQ = false;
                    i++;
                } else {
                    if (ch === '"' || ch === "'") {
                        inQ = true;
                        qChar = ch;
                        i++;
                    } else if (ch === openCh) {
                        depth++;
                        i++;
                    } else if (ch === closeCh) {
                        depth--;
                        i++;
                        if (depth === 0) break;
                    } else {
                        i++;
                    }
                }
            }
            val = s.slice(start, i);
        } else {
            const start = i;
            while (i < n && !/\s/.test(s[i])) i++;
            val = s.slice(start, i);
        }
        out[key] = val;
    }
    return out;
}

export function parseArgsList(raw) {
    if (!raw || !raw.startsWith('(') || !raw.endsWith(')')) return [];
    const inner = raw.slice(1, -1).trim();
    if (!inner) return [];
    const out = [];
    let cur = '';
    let depth = 0;
    let inQ = false;
    let qChar = '';

    const pushTok = () => {
        let tok = cur.trim();
        cur = '';
        if (!tok) return;
        if (tok.startsWith('"') && tok.endsWith('"') && tok.length >= 2) {
            tok = unqAttr(tok.slice(1, -1));
        }
        out.push(tok);
    };

    for (let i = 0; i < inner.length; i++) {
        const ch = inner[i];
        if (inQ) {
            cur += ch;
            if (ch === '\\' && i + 1 < inner.length) {
                cur += inner[++i];
                continue;
            }
            if (ch === qChar) inQ = false;
            continue;
        }
        if (ch === '"' || ch === "'") {
            inQ = true;
            qChar = ch;
            cur += ch;
        } else if (ch === '(' || ch === '[' || ch === '{') {
            depth++;
            cur += ch;
        } else if (ch === ')' || ch === ']' || ch === '}') {
            depth = Math.max(0, depth - 1);
            cur += ch;
        } else if (depth === 0 && ch === ',') {
            pushTok();
        } else {
            cur += ch;
        }
    }
    pushTok();
    return out;
}

function sanitizeIdent(raw, fallback = 'id') {
    const cleaned = String(raw || '').trim().replace(/[^A-Za-z0-9_]/g, '_');
    if (!cleaned) return fallback;
    return /^[0-9]/.test(cleaned) ? `_${cleaned}` : cleaned;
}

function mapCppType(typeStr, elemType = '') {
    const raw = String(typeStr || 'double').trim();
    const t = raw.toLowerCase();
    if (t === 'int' || t === 'long' || t === 'long long' || t === 'float' || t === 'double' || t === 'bool' || t === 'char' || t === 'void') {
        return t;
    }
    if (t === 'string' || t === 'std::string') return 'std::string';
    if (t.startsWith('vector<') && raw.endsWith('>')) {
        return `std::vector<${mapCppType(raw.slice(7, -1))}>`;
    }
    if (t.startsWith('array<') && raw.endsWith('>')) {
        return `std::vector<${mapCppType(raw.slice(6, -1))}>`;
    }
    if (t.startsWith('matrix<') && raw.endsWith('>')) {
        return `std::vector<std::vector<${mapCppType(raw.slice(7, -1))}>>`;
    }
    if (t === 'array' || t === 'vector') {
        return `std::vector<${mapCppType(elemType || 'double')}>`;
    }
    if (t === 'matrix') {
        return `std::vector<std::vector<${mapCppType(elemType || 'double')}>>`;
    }
    return raw || 'double';
}

function splitBalancedCppItems(raw) {
    const text = String(raw ?? '').trim();
    if (!text) return [];
    let body = text;
    if ((body.startsWith('[') && body.endsWith(']')) || (body.startsWith('{') && body.endsWith('}'))) {
        body = body.slice(1, -1);
    }
    const out = [];
    let cur = '';
    let depth = 0;
    let inQuote = false;
    let qChar = '';
    const flush = () => {
        const t = cur.trim();
        cur = '';
        if (t) out.push(t);
    };
    for (let i = 0; i < body.length; i++) {
        const ch = body[i];
        if (!inQuote && (ch === '"' || ch === "'")) {
            inQuote = true;
            qChar = ch;
            cur += ch;
            continue;
        }
        if (inQuote) {
            if (ch === '\\' && i + 1 < body.length) { cur += ch + body[++i]; continue; }
            if (ch === qChar) inQuote = false;
            cur += ch;
            continue;
        }
        if (ch === '[' || ch === '{' || ch === '(') { depth++; cur += ch; continue; }
        if (ch === ']' || ch === '}' || ch === ')') { depth = Math.max(0, depth - 1); cur += ch; continue; }
        if (depth === 0 && (ch === ',' || ch === ';' || ch === '\n' || ch === '\r')) { flush(); continue; }
        cur += ch;
    }
    flush();
    return out;
}

function normalizeIncludeDirective(rawLib) {
    const s = String(rawLib || '').trim();
    if (!s || s.startsWith('$')) return '';
    if (s.startsWith('#include')) return s;
    const stripped = s.replace(/^["<]/, '').replace(/[">]$/, '').trim();
    if (!stripped) return '';
    if (stripped.includes('/') || stripped.includes('\\')) {
        return `#include "${stripped.replace(/\\/g, '/')}"`;
    }
    return `#include <${stripped}>`;
}

function isSyncFlagLine(trimmed) {
    const low = String(trimmed || '').trim().toLowerCase();
    return low === 'update' || low === 'updated' ||
        low === '# update' || low === '# updated' ||
        low === '@update' || low === '@updated' ||
        low === '@flow-sync update' || low === '@flow-sync updated';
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

function parseFlowBundleRaw(defsText, graphText) {
    const defs = {
        globalScope: 1,
        dimension: 'coding',
        pauseOnExit: undefined,
        spaces: [],
        structs: [],
        includes: new Map(),
        codeNodes: [],
        sFuncs: [],
        inlines: new Map(),
        graphFuncs: new Map()
    };

    let block = null;
    for (const rawLine of String(defsText || '').replace(/\r\n/g, '\n').split('\n')) {
        const trimmed = rawLine.trim();
        if (!block) {
            if (!trimmed || trimmed.startsWith('#') || isSyncFlagLine(trimmed)) continue;
            if (trimmed.startsWith('@flow-meta')) {
                const kv = parseKeyValuePairs(trimmed);
                if (kv.dimension) defs.dimension = kv.dimension;
                if (kv.pauseOnExit !== undefined) {
                    defs.pauseOnExit = String(kv.pauseOnExit).toLowerCase() !== 'false' && kv.pauseOnExit !== '0';
                }
            } else if (trimmed.startsWith('@pauseOnExit')) {
                const rest = trimmed.slice(12).trim().toLowerCase();
                defs.pauseOnExit = (rest !== 'false' && rest !== '0');
            } else if (trimmed.startsWith('@space ')) {
                const rest = trimmed.slice(7).trim();
                const spName = readBlockHeaderName(rest);
                const kv = parseKeyValuePairs(rest);
                block = { kind: 'space', item: { name: spName, scope: parseInt(kv.scope || '1', 10) || 0, vars: [] } };
            } else if (trimmed.startsWith('@include ')) {
                const m = trimmed.match(/^@include\s+(\S+)\s+("(?:\\.|[^"\\])*")/);
                if (m) defs.includes.set(m[1], unqAttr(m[2].slice(1, -1)));
            } else if (trimmed.startsWith('@code ')) {
                const rest = trimmed.slice(6).trim();
                const name = readBlockHeaderName(rest);
                const kv = parseKeyValuePairs(rest);
                block = { kind: 'code', item: { name: kv.name || name, scope: parseInt(kv.scope || '1', 10) || 0, priority: kv.priority || '', dim: kv.dim || 'coding', lines: [] } };
            } else if (trimmed.startsWith('@struct ')) {
                const rest = trimmed.slice(8).trim();
                const sName = readBlockHeaderName(rest);
                const kv = parseKeyValuePairs(rest);
                block = { kind: 'struct', item: { name: sName, dim: kv.dim || 'coding', fields: [] } };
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
                        scope: parseInt(kv.scope || '1', 10) || 0,
                        priority: kv.priority || '',
                        targetStruct: kv.struct || '',
                        imports: kv.imports || '',
                        dim: kv.dim || 'coding',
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
                        scope: parseInt(kv.scope || '1', 10) || 0,
                        rType: kv.rType || 'void',
                        imports: kv.imports || '',
                        priority: kv.priority || '',
                        dim: kv.dim || 'coding',
                        lines: []
                    }
                };
            } else if (trimmed.startsWith('@graphfunc ')) {
                const rest = trimmed.slice(11).trim();
                const id = readBlockHeaderName(rest);
                block = { kind: 'graphfunc', item: { id, nodes: [], wires: [] } };
            }
        } else {
            if (trimmed === '@end') {
                if (block.kind === 'space') defs.spaces.push(block.item);
                else if (block.kind === 'struct') defs.structs.push(block.item);
                else if (block.kind === 'code') defs.codeNodes.push({ ...block.item, code: block.item.lines.join('\n') });
                else if (block.kind === 'sfunc') defs.sFuncs.push({ ...block.item, code: block.item.lines.join('\n') });
                else if (block.kind === 'inline') defs.inlines.set(block.item.id, { ...block.item, code: block.item.lines.join('\n') });
                else if (block.kind === 'graphfunc') {
                    // Normalize bare child IDs inside @graphfunc (allow omitting <areaId>__ prefix)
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
                    defs.graphFuncs.set(block.item.id, block.item);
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
                        val: kv.val ?? '',
                        rows: kv.rows ? parseInt(kv.rows, 10) : 3,
                        cols: kv.cols ? parseInt(kv.cols, 10) : 4
                    });
                }
            } else if (block.kind === 'graphfunc') {
                if (trimmed.startsWith('@gfnode ')) {
                    const arrowIdx = trimmed.lastIndexOf('->');
                    const head = (arrowIdx >= 0 ? trimmed.slice(8, arrowIdx) : trimmed.slice(8)).trim();
                    const m = head.match(/^([A-Za-z0-9_]+)\s*:\s*([A-Za-z0-9_]+)\s*(.*)$/);
                    if (m) block.item.nodes.push({ id: m[1], kind: m[2], attrs: parseKeyValuePairs(m[3] || '') });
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
                        type: kv.type || 'double',
                        val: kv.val ?? '',
                        elemType: kv.elemType || 'double',
                        rows: kv.rows ? parseInt(kv.rows, 10) : 1,
                        cols: kv.cols ? parseInt(kv.cols, 10) : 0
                    });
                }
            } else {
                block.item.lines.push(rawLine);
            }
        }
    }

    const nodes = [];
    const wires = [];
    let inWires = false;
    for (const rawLine of String(graphText || '').replace(/\r\n/g, '\n').split('\n')) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#') || line.startsWith('@flow-meta') || isSyncFlagLine(line)) continue;
        if (line === '@wires') { inWires = true; continue; }
        if (line === '@end') { inWires = false; continue; }
        if (inWires) {
            const wm = line.match(/^([A-Za-z0-9_]+)\.([A-Za-z0-9_]+)\s*->\s*([A-Za-z0-9_]+)\.([A-Za-z0-9_]+)$/);
            if (wm) wires.push({ srcNode: wm[1], srcPin: wm[2], dstNode: wm[3], dstPin: wm[4] });
        } else if (line.startsWith('@node ')) {
            const arrowIdx = line.lastIndexOf('->');
            const head = (arrowIdx >= 0 ? line.slice(6, arrowIdx) : line.slice(6)).trim();
            const tail = arrowIdx >= 0 ? line.slice(arrowIdx + 2).trim() : '';
            const retMatch = tail.match(/return_out:([A-Za-z0-9_:*<>]+)/);
            const m = head.match(/^([A-Za-z0-9_]+)\s*:\s*([A-Za-z0-9_]+)\s*(.*)$/);
            if (m) nodes.push({ id: m[1], kind: m[2], retType: retMatch ? retMatch[1] : '', attrs: parseKeyValuePairs(m[3] || '') });
        }
    }

    return { defs, nodes, wires };
}

/**
 * Splits a CodeNode body into top includes, non-function type/constexpr decls,
 * forward function declarations (`int foo(int a);`), and function definitions (`int foo(int a) { ... }`).
 */
function splitCppModuleDeclarations(code) {
    const srcLines = String(code || '').replace(/\r\n/g, '\n').split('\n');
    const includes = [];
    const bodyLines = [];
    for (const l of srcLines) {
        if (l.trim().startsWith('#include')) {
            includes.push(l.trim());
        } else {
            bodyLines.push(l);
        }
    }

    const src = bodyLines.join('\n');
    const typeDecls = [];
    const fnForwardDecls = [];
    const fnDefinitions = [];

    let i = 0;
    const n = src.length;
    let stmtStart = 0;
    let braceDepth = 0;
    let parenDepth = 0;
    let sawFunctionParensAtZero = false;

    const flushTopChunk = (endIdx, isFuncDef) => {
        const chunk = src.slice(stmtStart, endIdx).trim();
        stmtStart = endIdx;
        if (!chunk) return;
        if (isFuncDef) {
            const bracePos = chunk.indexOf('{');
            if (bracePos > 0) {
                const sig = chunk.slice(0, bracePos).trim().replace(/\s+/g, ' ');
                fnForwardDecls.push(`${sig};`);
                fnDefinitions.push(chunk);
                return;
            }
        }
        typeDecls.push(chunk);
    };

    while (i < n) {
        const ch = src[i];
        const next = i + 1 < n ? src[i + 1] : '';

        if (ch === '/' && next === '/') {
            while (i < n && src[i] !== '\n') i++;
            continue;
        }
        if (ch === '/' && next === '*') {
            i += 2;
            while (i + 1 < n && !(src[i] === '*' && src[i + 1] === '/')) i++;
            i += 2;
            continue;
        }
        if (ch === '"' || ch === '\'') {
            const q = ch;
            i++;
            while (i < n) {
                if (src[i] === '\\') { i += 2; continue; }
                if (src[i] === q) { i++; break; }
                i++;
            }
            continue;
        }
        if (braceDepth === 0 && ch === '(') {
            parenDepth++;
            sawFunctionParensAtZero = true;
        } else if (braceDepth === 0 && ch === ')') {
            parenDepth = Math.max(0, parenDepth - 1);
        } else if (ch === '{') {
            if (braceDepth === 0 && parenDepth === 0 && sawFunctionParensAtZero) {
                // Distinguish struct/class/namespace/constexpr array init from free function
                const header = src.slice(stmtStart, i).trim();
                const isRecord = /\b(struct|class|enum|union|namespace)\b/.test(header) || header.includes('=');
                braceDepth++;
                i++;
                while (i < n && braceDepth > 0) {
                    const c2 = src[i];
                    const n2 = i + 1 < n ? src[i + 1] : '';
                    if (c2 === '/' && n2 === '/') { while (i < n && src[i] !== '\n') i++; continue; }
                    if (c2 === '/' && n2 === '*') { i += 2; while (i + 1 < n && !(src[i] === '*' && src[i + 1] === '/')) i++; i += 2; continue; }
                    if (c2 === '"' || c2 === '\'') {
                        const q2 = c2; i++;
                        while (i < n) { if (src[i] === '\\') { i += 2; continue; } if (src[i] === q2) { i++; break; } i++; }
                        continue;
                    }
                    if (c2 === '{') braceDepth++;
                    else if (c2 === '}') braceDepth--;
                    i++;
                }
                if (isRecord && i < n && src[i] === ';') i++;
                flushTopChunk(i, !isRecord);
                sawFunctionParensAtZero = false;
                continue;
            }
            braceDepth++;
        } else if (ch === '}') {
            braceDepth = Math.max(0, braceDepth - 1);
            if (braceDepth === 0) {
                if (i + 1 < n && src[i + 1] === ';') i++;
                flushTopChunk(i + 1, false);
                sawFunctionParensAtZero = false;
            }
        } else if (ch === ';' && braceDepth === 0 && parenDepth === 0) {
            flushTopChunk(i + 1, false);
            sawFunctionParensAtZero = false;
        }
        i++;
    }
    const tail = src.slice(stmtStart).trim();
    if (tail) typeDecls.push(tail);

    return { includes, typeDecls, fnForwardDecls, fnDefinitions };
}

function buildLiteralForScalar(typeStr, rawVal, structMap = null) {
    const rawT = String(typeStr || 'double').trim();
    const t = rawT.toLowerCase();
    const s = String(rawVal ?? '').trim();
    if (t === 'string' || t === 'std::string') {
        const inner = (s.startsWith('"') && s.endsWith('"') && s.length >= 2) ? s.slice(1, -1) : s;
        const escaped = inner
            .replace(/\\/g, '\\\\')
            .replace(/"/g, '\\"')
            .replace(/\r/g, '\\r')
            .replace(/\n/g, '\\n')
            .replace(/\t/g, '\\t');
        return `"${escaped}"`;
    }
    if (t === 'char') {
        if (!s) return "'\\0'";
        if (s.startsWith("'") && s.endsWith("'")) return s;
        const ch = (s.startsWith('"') && s.endsWith('"') && s.length >= 2) ? (s[1] || '\\0') : s[0];
        return `'${ch.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
    }
    if (t === 'bool') {
        if (!s || s === '0' || s.toLowerCase() === 'false') return 'false';
        if (s === '1' || s.toLowerCase() === 'true') return 'true';
        return s;
    }
    if (t === 'int' || t === 'long' || t === 'long long') return s || '0';
    if (t === 'float') {
        if (!s) return '0.0f';
        return /^-?\d+(\.\d+)?$/.test(s) ? `${s}f` : s;
    }
    if (t === 'double') return s || '0.0';
    if (t.startsWith('array<') || t.startsWith('vector<')) {
        const innerT = rawT.slice(rawT.indexOf('<') + 1, rawT.lastIndexOf('>')).trim();
        return buildCollectionInitializer(t.startsWith('vector') ? 'vector' : 'array', innerT, s, 1, 0, structMap);
    }
    if (t.startsWith('matrix<')) {
        const innerT = rawT.slice(rawT.indexOf('<') + 1, rawT.lastIndexOf('>')).trim();
        return buildCollectionInitializer('matrix', innerT, s, 1, 1, structMap);
    }
    if (structMap?.has(rawT)) {
        if (s.startsWith('{')) return `${rawT}${s}`;
        return `${rawT}{}`;
    }
    return s || '{}';
}

function buildCollectionInitializer(typeStr, elemType, rawVal, rows = 1, cols = 0, structMap = null) {
    const t = String(typeStr || '').trim().toLowerCase();
    const et = String(elemType || 'double').trim();
    const items = splitBalancedCppItems(rawVal);
    if (t === 'matrix') {
        const rCount = Math.max(1, Number(rows) || 1);
        const cCount = Math.max(1, Number(cols) || 1);
        const rowChunks = [];
        for (let r = 0; r < rCount; r++) {
            const rowItems = [];
            for (let c = 0; c < cCount; c++) {
                const idx = r * cCount + c;
                const rawCell = items[idx] !== undefined ? items[idx] : '';
                rowItems.push(buildLiteralForScalar(et, rawCell, structMap));
            }
            rowChunks.push(`{ ${rowItems.join(', ')} }`);
        }
        return `{ ${rowChunks.join(', ')} }`;
    }
    if (items.length === 0) return '{}';
    const formatted = items.map(it => buildLiteralForScalar(et, it, structMap));
    return `{ ${formatted.join(', ')} }`;
}

/**
 * Converts a .flow bundle (definitions.flow + graph.flow + Project Properties includes + optional live canvas)
 * into a standalone C++ source file formatted as:
 *   1) Total #includes
 *   2) Forward function declarations (no bodies / no initializations)
 *   3) Global & Local (`LcNAME_VarName`) uninitialized declarations
 *   4) int main() { default-value variable initializations + graph execution + getch(); return 0; }
 *   5) Function implementations below int main()
 */
export function compileFlowBundleToCpp({
    definitions = '',
    graph = '',
    projectConfig = {},
    canvas = null,
    targetName = 'FlowProgram',
    pauseOnExit = undefined
} = {}) {
    const { defs, nodes, wires } = parseFlowBundleRaw(definitions, graph);
    const shouldPause = pauseOnExit !== undefined
        ? Boolean(pauseOnExit)
        : (defs.pauseOnExit !== undefined
            ? Boolean(defs.pauseOnExit)
            : (projectConfig.pauseOnExit !== false));

    // Fallback: merge any live coding definitions mounted on canvas if omitted from bundle defs
    if (canvas?.worldCanvas) {
        const haveSf = new Set(defs.sFuncs.map(s => s.name));
        const haveCn = new Set(defs.codeNodes.map(c => c.name));
        const haveSt = new Set(defs.structs.map(s => s.name));
        const directNodes = Array.from(canvas.worldCanvas.querySelectorAll('.bp-node'))
            .filter(el => el.closest('.world-canvas') === canvas.worldCanvas);
        for (const el of directNodes) {
            const nid = el.dataset.nodeId;
            const entry = nid ? getNodeEntry(nid) : null;
            const d = entry?.getData?.();
            if (!d || d.dimension === 'gpu') continue;
            if (d.nodeType === 'funcInit' && d.fName && !haveSf.has(d.fName)) {
                haveSf.add(d.fName);
                defs.sFuncs.push({
                    name: d.fName,
                    group: d.fGroup || '',
                    ret: d.rType || 'void',
                    scope: d.scopeId ?? 1,
                    priority: d.priority || '',
                    targetStruct: '',
                    imports: d.imports || '',
                    dim: 'coding',
                    code: d.code || ''
                });
            } else if (d.nodeType === 'codeNode' && d.name && !haveCn.has(d.name)) {
                haveCn.add(d.name);
                defs.codeNodes.push({
                    name: d.name,
                    scope: d.scopeId ?? 1,
                    priority: d.priority || '',
                    dim: 'coding',
                    code: d.code || ''
                });
            } else if (d.nodeType === 'structDef' && d.structName && !haveSt.has(d.structName)) {
                haveSt.add(d.structName);
                defs.structs.push({
                    name: d.structName,
                    dim: 'coding',
                    fields: d.fields || []
                });
            } else if (d.nodeType === 'lineNode' && nid && !defs.inlines.has(nid)) {
                defs.inlines.set(nid, {
                    id: nid,
                    space: d.scope || 'Global',
                    scope: d.scopeId ?? 1,
                    rType: d.rType || 'void',
                    imports: d.imports || '',
                    priority: d.priority || '',
                    dim: 'coding',
                    code: d.code || ''
                });
            }
        }
    }

    // Collect includes cleanly from Project Properties, @include groups, @sfunc, @inline, @code
    const includeSet = new Set([
        '#include <iostream>',
        '#include <string>',
        '#include <vector>',
        '#include <cmath>',
        '#include <sstream>',
        '#include <algorithm>',
        '#include <thread>',
        '#include <mutex>',
        '#include <atomic>',
        '#include <cassert>',
        '#include <stdexcept>',
        '#include <type_traits>'
    ]);
    const addIncludesList = (rawList) => {
        for (const tok of String(rawList || '').split(/[,\s;]+/)) {
            const clean = tok.trim();
            if (!clean) continue;
            if (clean.startsWith('$')) {
                const grpName = clean.slice(1);
                const grpLibs = defs.includes.get(grpName);
                if (grpLibs) addIncludesList(grpLibs);
                continue;
            }
            const dir = normalizeIncludeDirective(clean);
            if (dir) includeSet.add(dir);
        }
    };

    for (const inc of (projectConfig.sfuncIncludes || [])) addIncludesList(inc);
    for (const lib of (projectConfig.loadedBuiltinLibs || [])) {
        if (lib?.path) addIncludesList(lib.path);
    }
    for (const libs of defs.includes.values()) addIncludesList(libs);
    for (const sf of defs.sFuncs) addIncludesList(sf.imports);
    for (const inl of defs.inlines.values()) addIncludesList(inl.imports);

    // Struct schemas (topologically sorted so nested structs precede outer structs)
    const structMap = new Map();
    for (const s of (defs.structs || [])) {
        if ((s.dim || 'coding') === 'gpu' || !s.name) continue;
        structMap.set(sanitizeIdent(s.name, 'Struct'), {
            name: sanitizeIdent(s.name, 'Struct'),
            fields: s.fields || []
        });
    }
    const sortedStructs = [];
    const visitedStructs = new Set();
    const visitStruct = (sName) => {
        if (visitedStructs.has(sName)) return;
        const sDef = structMap.get(sName);
        if (!sDef) return;
        visitedStructs.add(sName);
        for (const f of sDef.fields) {
            const ft = String(f.type || '').trim();
            for (const candName of structMap.keys()) {
                if (candName !== sName && (ft === candName || ft.includes(`<${candName}>`))) {
                    visitStruct(candName);
                }
            }
        }
        sortedStructs.push(sDef);
    };
    for (const sName of structMap.keys()) visitStruct(sName);

    // Variable table:
    //  Global variable `x` -> C++ symbol `x`
    //  LocalSpace `Local1` variable `x` -> C++ symbol `LcLocal1_x`
    const cppVars = []; // { cppName, cppType, initExpr, spaceName, varName }
    const varLookupBySpace = new Map(); // `${space}:${varName}` -> cppName
    const globalVarLookup = new Map();  // varName -> cppName
    const structInstances = new Map();  // instanceName -> { parentStruct, cppName, spaceName }

    const ensureVarRegistered = ({ spaceName = 'Global', varName, varType = 'double', val = '', elemType = 'double', rows = 1, cols = 0 }) => {
        const cleanSp = (spaceName || 'Global').trim() || 'Global';
        const cleanVar = sanitizeIdent(varName, '');
        if (!cleanVar) return '';
        const spKey = `${cleanSp}:${cleanVar}`;
        if (varLookupBySpace.has(spKey)) return varLookupBySpace.get(spKey);

        const isGlobal = cleanSp === 'Global';
        const cppName = isGlobal ? cleanVar : `Lc${sanitizeIdent(cleanSp, 'Local')}_${cleanVar}`;
        const rawT = String(varType || 'double').trim();
        const lowerT = rawT.toLowerCase();
        let cppType;
        let initExpr;
        if (lowerT === 'array' || lowerT === 'vector' || lowerT.startsWith('array<') || lowerT.startsWith('vector<')) {
            const innerEt = elemType || (rawT.includes('<') ? rawT.slice(rawT.indexOf('<') + 1, rawT.lastIndexOf('>')).trim() : 'double');
            cppType = mapCppType(rawT, innerEt);
            initExpr = buildCollectionInitializer(lowerT.startsWith('vector') ? 'vector' : 'array', innerEt, val, 1, cols, structMap);
        } else if (lowerT === 'matrix' || lowerT.startsWith('matrix<')) {
            const innerEt = elemType || (rawT.includes('<') ? rawT.slice(rawT.indexOf('<') + 1, rawT.lastIndexOf('>')).trim() : 'double');
            cppType = mapCppType(rawT, innerEt);
            initExpr = buildCollectionInitializer('matrix', innerEt, val, rows, cols, structMap);
        } else {
            cppType = mapCppType(rawT, elemType);
            initExpr = buildLiteralForScalar(rawT, val, structMap);
        }

        varLookupBySpace.set(spKey, cppName);
        if (isGlobal || !globalVarLookup.has(cleanVar)) {
            globalVarLookup.set(cleanVar, cppName);
        }
        cppVars.push({ cppName, cppType, initExpr, spaceName: cleanSp, varName: cleanVar });
        return cppName;
    };

    // Skip transient runtime Return variable unless explicitly used by graph nodes or code
    const usesReturnVar = nodes.some(n =>
        (n.attrs?.varName || '').trim() === 'Return'
        || /\$Return\b/.test(n.attrs?.args || '')
        || /\$Return\b/.test(n.attrs?.val || '')
    )
        || defs.sFuncs.some(sf => /\$Return\b/.test(sf.code || ''))
        || defs.codeNodes.some(cn => /\$Return\b/.test(cn.code || ''))
        || Array.from(defs.inlines.values()).some(inl => /\$Return\b/.test(inl.code || ''));

    // Register UseStruct nodes first so their parentStruct types & instance names exist before UseVar/Calls
    for (const n of nodes) {
        if (n.kind !== 'UseStruct') continue;
        const a = n.attrs || {};
        if ((a.dim || 'coding') === 'gpu') continue;
        const parentName = sanitizeIdent(a.parent || '', '');
        const instName = sanitizeIdent(a.name || '', '');
        const hostSp = (a.space || 'Global').trim() || 'Global';
        if (!parentName || !instName) continue;

        let overrides = {};
        try { overrides = JSON.parse(a.overrides || '{}'); } catch (_) {}
        const sDef = structMap.get(parentName);
        let initExpr = `${parentName}{}`;
        if (sDef && Array.isArray(sDef.fields) && sDef.fields.length > 0 && Object.keys(overrides).length > 0) {
            const fieldInits = sDef.fields.map(f => {
                const rawV = overrides[f.name] !== undefined ? overrides[f.name] : (f.val ?? '');
                return buildLiteralForScalar(f.type || 'double', rawV, structMap);
            });
            initExpr = `${parentName}{ ${fieldInits.join(', ')} }`;
        }
        const cppName = ensureVarRegistered({
            spaceName: hostSp,
            varName: instName,
            varType: parentName,
            val: initExpr.startsWith(`${parentName}{`) ? initExpr.slice(parentName.length) : ''
        });
        structInstances.set(instName, { parentStruct: parentName, cppName, spaceName: hostSp });
    }

    // Build graph index & wire maps once before resolving container types, struct bindings, and control flow
    const nodeById = new Map(nodes.map(n => [n.id, n]));
    const inWireMap = new Map();          // `${dstId}.${dstPin}` -> { srcNode, srcPin }
    const outWiresMap = new Map();        // `${srcId}.${srcPin}` -> [ { dstNode, dstPin } ]
    const wiredInSignalCount = new Map(); // dstNode -> number of wired signal inputs
    for (const w of wires) {
        inWireMap.set(`${w.dstNode}.${w.dstPin}`, { srcNode: w.srcNode, srcPin: w.srcPin });
        const oKey = `${w.srcNode}.${w.srcPin}`;
        if (!outWiresMap.has(oKey)) outWiresMap.set(oKey, []);
        outWiresMap.get(oKey).push({ dstNode: w.dstNode, dstPin: w.dstPin });
        if (w.dstPin === 'exec_in' || /^in_\d+$/.test(w.dstPin)) {
            wiredInSignalCount.set(w.dstNode, (wiredInSignalCount.get(w.dstNode) || 0) + 1);
        }
    }

    // Resolve container elemType recursively through type_in wires if present
    const resolveWiredContainerElemType = (nid, visited = new Set()) => {
        if (!nid || visited.has(nid)) return '';
        visited.add(nid);
        const curN = nodeById.get(nid);
        if (!curN) return '';
        const tw = inWireMap.get(`${nid}.type_in`);
        if (tw) {
            const srcN = nodeById.get(tw.srcNode);
            if (srcN) {
                if (srcN.kind === 'CreateArray' || srcN.kind === 'CreateVector' || srcN.kind === 'CreateMatrix') {
                    const inner = resolveWiredContainerElemType(srcN.id, visited) || srcN.attrs?.elemType || 'double';
                    const pfx = srcN.kind.endsWith('Matrix') ? 'matrix' : (srcN.kind.endsWith('Vector') ? 'vector' : 'array');
                    return `${pfx}<${inner}>`;
                }
                if (srcN.kind === 'UseStruct' && srcN.attrs?.parent) return srcN.attrs.parent;
                if (srcN.kind === 'CreateVar' && srcN.attrs?.varType) return srcN.attrs.varType;
            }
        }
        return curN.attrs?.elemType || '';
    };

    // Register CreateVar / CreateArray / CreateVector / CreateMatrix nodes FIRST so variables initialize to node defaults (not post-Run runtime state)
    for (const n of nodes) {
        const a = n.attrs || {};
        if (n.kind === 'CreateVar') {
            ensureVarRegistered({ spaceName: a.space || 'Global', varName: a.varName, varType: a.varType || 'double', val: a.val || '' });
        } else if (n.kind === 'CreateArray' || n.kind === 'CreateVector' || n.kind === 'CreateMatrix') {
            const cKind = n.kind.endsWith('Matrix') ? 'matrix' : (n.kind.endsWith('Vector') ? 'vector' : 'array');
            const wiredEt = resolveWiredContainerElemType(n.id);
            ensureVarRegistered({
                spaceName: a.space || 'Global',
                varName: a.varName,
                varType: cKind,
                val: a.fill || '',
                elemType: wiredEt || a.elemType || 'double',
                rows: parseInt(a.rows || '1', 10) || 1,
                cols: parseInt(a.cols || '4', 10) || 4
            });
        }
    }

    // Register any remaining space variables (e.g. LocalSpace inspector variables without CreateVar nodes)
    for (const sp of defs.spaces) {
        if (sp.name === 'GPU') continue;
        for (const v of sp.vars) {
            if (String(v.type).toLowerCase() === 'struct') continue;
            if (sp.name === 'Global' && v.name === 'Return' && !usesReturnVar) continue;
            ensureVarRegistered({
                spaceName: sp.name,
                varName: v.name,
                varType: v.type,
                val: v.val,
                elemType: v.elemType,
                rows: v.rows,
                cols: v.cols
            });
        }
    }

    const resolveVarCppName = (varNameRaw, spaceHintList = ['Global']) => {
        const rawStr = String(varNameRaw ?? '').trim();
        if (!rawStr) return '0';

        // Support struct member access e.g. p1.hp
        if (rawStr.includes('.')) {
            const dotIdx = rawStr.indexOf('.');
            const head = rawStr.slice(0, dotIdx).trim();
            const tail = rawStr.slice(dotIdx + 1).trim();
            const baseCpp = resolveVarCppName(head, spaceHintList);
            return `${baseCpp}.${tail}`;
        }

        const cleanVar = sanitizeIdent(rawStr, '');
        if (!cleanVar) return '0';
        for (const sp of spaceHintList) {
            const cleanSp = sp.trim();
            const instMeta = structInstances.get(cleanSp);
            if (instMeta) {
                const sDef = structMap.get(instMeta.parentStruct);
                if (sDef?.fields?.some(f => sanitizeIdent(f.name) === cleanVar)) {
                    return `${instMeta.cppName}.${cleanVar}`;
                }
            }
            const hit = varLookupBySpace.get(`${cleanSp}:${cleanVar}`);
            if (hit) return hit;
        }
        if (varLookupBySpace.has(`Global:${cleanVar}`)) {
            return varLookupBySpace.get(`Global:${cleanVar}`);
        }
        if (globalVarLookup.has(cleanVar)) {
            return globalVarLookup.get(cleanVar);
        }
        return ensureVarRegistered({ spaceName: 'Global', varName: cleanVar, varType: 'double', val: '0' });
    };

    const expandFlowSyntax = (exprOrCode, spaceHints = ['Global'], localShadowSet = new Set(), structFieldPrefix = null, structDefForPrefix = null) => {
        return String(exprOrCode ?? '').replace(
            /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|!([A-Za-z_]\w*(?:::[A-Za-z_]\w*)?)|\$([A-Za-z_]\w*)/g,
            (full, strLit, bangFn, dollarVar) => {
                if (strLit) return strLit;
                if (bangFn) return bangFn.replace(/^[A-Za-z_]\w*::/, '');
                if (dollarVar) {
                    if (localShadowSet.has(dollarVar)) return dollarVar;
                    if (structFieldPrefix && structDefForPrefix?.fields?.some(f => sanitizeIdent(f.name) === dollarVar)) {
                        return `${structFieldPrefix}.${dollarVar}`;
                    }
                    return resolveVarCppName(dollarVar, spaceHints);
                }
                return full;
            }
        );
    };

    // Function registry tracking declarations (Section 3) vs bodies (Section 5)
    const moduleTypeDecls = [
        `template <typename A, typename B>\ninline auto __flow_div(A x, B y) {\n    if (y == 0) throw std::runtime_error("Division by zero");\n    return x / y;\n}`,
        `template <typename A, typename B>\ninline auto __flow_mod(A x, B y) {\n    if (y == 0) throw std::runtime_error("Modulo by zero");\n    if constexpr (std::is_integral_v<A> && std::is_integral_v<B>) {\n        return x % y;\n    } else {\n        return std::fmod(static_cast<double>(x), static_cast<double>(y));\n    }\n}`
    ];
    for (const sDef of sortedStructs) {
        const lines = [`struct ${sDef.name} {`];
        for (const f of sDef.fields) {
            const fname = sanitizeIdent(f.name, 'field');
            const fCppType = mapCppType(f.type || 'double', f.elemType || '');
            const fInit = buildLiteralForScalar(f.type || 'double', f.val ?? '', structMap);
            lines.push(`    ${fCppType} ${fname} = ${fInit};`);
        }
        lines.push(`};`);
        moduleTypeDecls.push(lines.join('\n'));
    }
    const fnForwardDecls = [
        'int Addition(int x, int y);',
        'int Substract(int x, int y);',
        'int Multiply(int x, int y);',
        'int Divide(int x, int y);',
        'int Modulo(int x, int y);',
        'std::string Print(const std::string& text);',
        'std::string Print(const char* text);',
        'std::string Print(double val);',
        'std::string Print(int val);',
        'std::string Print(bool val);'
    ];
    const fnDefinitions = [
        `int Addition(int x, int y) {\n    return x + y;\n}`,
        `int Substract(int x, int y) {\n    return x - y;\n}`,
        `int Multiply(int x, int y) {\n    return x * y;\n}`,
        `int Divide(int x, int y) {\n    if (y == 0) throw std::runtime_error("Division by zero");\n    return x / y;\n}`,
        `int Modulo(int x, int y) {\n    if (y == 0) throw std::runtime_error("Modulo by zero");\n    return x % y;\n}`,
        `std::string Print(const std::string& text) {\n    std::cout << text << std::endl;\n    return text;\n}`,
        `std::string Print(const char* text) {\n    std::string s = text ? text : "";\n    std::cout << s << std::endl;\n    return s;\n}`,
        `std::string Print(double val) {\n    std::ostringstream oss;\n    oss << val;\n    std::cout << oss.str() << std::endl;\n    return oss.str();\n}`,
        `std::string Print(int val) {\n    std::string s = std::to_string(val);\n    std::cout << s << std::endl;\n    return s;\n}`,
        `std::string Print(bool val) {\n    std::string s = val ? "true" : "false";\n    std::cout << s << std::endl;\n    return s;\n}`
    ];

    // Process CodeNodes (@code)
    for (const cn of defs.codeNodes) {
        if ((cn.dim || 'coding') === 'gpu') continue;
        const split = splitCppModuleDeclarations(cn.code);
        for (const inc of split.includes) includeSet.add(inc);
        for (const td of split.typeDecls) moduleTypeDecls.push(td);
        for (const fd of split.fnForwardDecls) fnForwardDecls.push(fd);
        for (const fdef of split.fnDefinitions) fnDefinitions.push(expandFlowSyntax(fdef, ['Global']));
    }

    // Discover which structs each @sfunc is called with at FunctionCall sites (via space attr or wired space_in pointer)
    const resolveCallTargetStructInst = (callNode) => {
        const spPinWire = inWireMap.get(`${callNode.id}.space_in`);
        if (spPinWire) {
            const srcNode = nodeById.get(spPinWire.srcNode);
            if (srcNode?.kind === 'UseStruct') {
                const instMeta = structInstances.get(sanitizeIdent(srcNode.attrs?.name || '', ''));
                if (instMeta) return instMeta;
            }
        }
        const spList = String(callNode.attrs?.space || 'Global').split(',').map(s => s.trim()).filter(Boolean);
        return spList.map(s => structInstances.get(s)).find(Boolean) || null;
    };

    const structOverloadsNeeded = new Map(); // fname -> Set<structTypeName>
    for (const n of nodes) {
        if (n.kind !== 'FunctionCall') continue;
        const fn = sanitizeIdent(n.attrs?.fName || '', '');
        const firstInst = resolveCallTargetStructInst(n);
        if (fn && firstInst) {
            if (!structOverloadsNeeded.has(fn)) structOverloadsNeeded.set(fn, new Set());
            structOverloadsNeeded.get(fn).add(firstInst.parentStruct);
        }
    }

    // Process SmartFunctions (@sfunc) — always emit generic zero-arg version + struct-bound overload when called with Struct
    for (const sf of defs.sFuncs) {
        if ((sf.dim || 'coding') === 'gpu') continue;
        const ret = mapCppType(sf.ret || 'void');
        const fname = sanitizeIdent(sf.name, 'customFunc');
        const boundStructs = structOverloadsNeeded.get(fname);
        const body = expandFlowSyntax(sf.code || '', ['Global']);
        fnForwardDecls.push(`${ret} ${fname}();`);
        fnDefinitions.push(`${ret} ${fname}() {\n${body}\n}`);
        if (boundStructs) {
            for (const stType of boundStructs) {
                const sDef = structMap.get(stType);
                const sBody = expandFlowSyntax(sf.code || '', ['Global'], new Set(), '__self', sDef);
                fnForwardDecls.push(`${ret} ${fname}(${stType}& __self);`);
                fnDefinitions.push(`${ret} ${fname}(${stType}& __self) {\n${sBody}\n}`);
            }
        }
    }

    // Process Graph Functions (@graphfunc / live canvas GraphFuncAreas)
    const liveGraphAreasByName = new Map();
    if (canvas?.worldCanvas) {
        const directNodes = Array.from(canvas.worldCanvas.querySelectorAll('.bp-node'))
            .filter(el => el.closest('.world-canvas') === canvas.worldCanvas);
        for (const el of directNodes) {
            const nid = el.dataset.nodeId;
            const entry = nid ? getNodeEntry(nid) : null;
            const d = entry?.getData?.();
            if (d?.nodeType === 'graphFuncArea' && d.dimension !== 'gpu') {
                liveGraphAreasByName.set(d.fnName, { entry, data: d });
            }
        }
    }

    for (const n of nodes) {
        if (n.kind !== 'GraphFuncArea') continue;
        const a = n.attrs || {};
        if ((a.dim || 'coding') === 'gpu') continue;
        const fnName = sanitizeIdent(a.fnName || 'graphFn', 'graphFn');
        let params = [];
        let outputs = [];
        try { params = JSON.parse(a.params || '[]'); } catch (_) {}
        try { outputs = JSON.parse(a.outputs || '[]'); } catch (_) {}

        let sigBody = null;
        const liveMatch = liveGraphAreasByName.get(a.fnName || fnName);
        if (liveMatch?.entry?.getSubCanvas) {
            const res = compileSubgraphToCode({
                fnName,
                dimension: 'coding',
                params,
                outputs,
                subCanvas: liveMatch.entry.getSubCanvas()
            });
            if (res.ok) sigBody = res;
        }

        const paramNamesSet = new Set(params.map(p => sanitizeIdent(p.name, 'p')));
        const sigStr = params.map(p => `${mapCppType(p.type)} ${sanitizeIdent(p.name, 'p')}`).join(', ');
        const retCppType = outputs.length === 0
            ? 'void'
            : (outputs.length > 1 ? 'std::string' : mapCppType(outputs[0].type));

        fnForwardDecls.push(`${retCppType} ${fnName}(${sigStr});`);

        if (sigBody) {
            const expandedBody = expandFlowSyntax(sigBody.bodyCode, ['Global'], paramNamesSet);
            fnDefinitions.push(`${retCppType} ${fnName}(${sigStr}) {\n${expandedBody}\n}`);
        } else {
            // Fallback offline .flow translation for GraphFuncArea when no live canvas is mounted
            const gfSub = defs.graphFuncs.get(n.id);
            const subNodes = gfSub?.nodes || [];
            const areaDecls = [];
            const areaVarSet = new Set(paramNamesSet);
            for (const sn of subNodes) {
                if (sn.kind === 'AreaVar') {
                    const sa = sn.attrs || {};
                    const vn = sanitizeIdent(sa.varName, 'localVar');
                    areaVarSet.add(vn);
                    areaDecls.push(`    ${formatAreaVarDeclaration({ varName: vn, varType: sa.varType, value: sa.val, isGpu: false })}`);
                }
            }
            const bodyStr = areaDecls.join('\n') + (retCppType !== 'void' ? `\n    return ${retCppType}{};` : '');
            fnDefinitions.push(`${retCppType} ${fnName}(${sigStr}) {\n${bodyStr}\n}`);
        }
    }

    // Build main() control-flow code from graph.flow (reuses nodeById, inWireMap, outWiresMap, wiredInSignalCount built above)

    const DATA_INPUT_PINS_CHECK = (nid) => {
        const deps = new Set();
        for (const [k, w] of inWireMap.entries()) {
            if (!k.startsWith(`${nid}.`)) continue;
            const pin = k.slice(nid.length + 1);
            if (pin === 'exec_in' || /^in_\d+$/.test(pin)) continue;
            deps.add(w.srcNode);
        }
        return deps;
    };

    const sortSiblingEdgesByDataDep = (edges) => {
        if (!Array.isArray(edges) || edges.length <= 1) return edges;
        const dstIds = edges.map(e => e.dstNode);
        const dstSet = new Set(dstIds);
        const indeg = new Map();
        const adj = new Map();
        for (const id of dstIds) {
            indeg.set(id, 0);
            adj.set(id, []);
        }
        for (const id of dstIds) {
            const deps = DATA_INPUT_PINS_CHECK(id);
            for (const srcId of deps) {
                if (dstSet.has(srcId) && srcId !== id) {
                    adj.get(srcId).push(id);
                    indeg.set(id, (indeg.get(id) || 0) + 1);
                }
            }
        }
        const rankKind = (id) => {
            const k = nodeById.get(id)?.kind || '';
            if (k === 'CreateVar' || k === 'UseVar') return 0;
            if (k === 'CallFunc' || k === 'FunctionCall' || k === 'GraphFuncCall' || k === 'InlineCode') return 1;
            if (k === 'IfElse' || k === 'ForLoop' || k === 'WhileLoop') return 2;
            if (k === 'Merge') return 3;
            return 2;
        };
        const queue = dstIds.filter(id => (indeg.get(id) || 0) === 0);
        queue.sort((a, b) => rankKind(a) - rankKind(b));
        const ordered = [];
        const seen = new Set();
        while (queue.length > 0) {
            const cur = queue.shift();
            if (seen.has(cur)) continue;
            seen.add(cur);
            ordered.push(cur);
            for (const nxt of (adj.get(cur) || [])) {
                indeg.set(nxt, (indeg.get(nxt) || 1) - 1);
                if (indeg.get(nxt) === 0) {
                    queue.push(nxt);
                    queue.sort((a, b) => rankKind(a) - rankKind(b));
                }
            }
        }
        for (const id of dstIds) {
            if (!seen.has(id)) ordered.push(id);
        }
        const edgeByDst = new Map(edges.map(e => [e.dstNode, e]));
        return ordered.map(id => edgeByDst.get(id)).filter(Boolean);
    };

    const resultVarByNode = new Map();
    const mergeArrivals = new Map();
    const emittedMerges = new Set();
    let seqId = 0;
    const nextTmp = (p = '__v') => `${p}_${++seqId}`;

    const resolveInputExpr = (nodeId, pinName, fallbackRaw = '', spaceHints = ['Global']) => {
        const w = inWireMap.get(`${nodeId}.${pinName}`);
        if (w) {
            const srcNode = nodeById.get(w.srcNode);
            const sa = srcNode?.attrs || {};
            if (srcNode && (srcNode.kind === 'CreateVar' || srcNode.kind === 'UseVar')) {
                return resolveVarCppName(sa.varName, [sa.space || 'Global', ...spaceHints]);
            }
            if (srcNode && srcNode.kind === 'UseStruct') {
                return resolveVarCppName(sa.name, [sa.space || 'Global', ...spaceHints]);
            }
            if (resultVarByNode.has(w.srcNode)) {
                return resultVarByNode.get(w.srcNode);
            }
        }
        const raw = String(fallbackRaw ?? '').trim();
        if (!raw) return '0';
        return expandFlowSyntax(raw, spaceHints);
    };

    const resolveIndexedCallArgs = (nid, rawArgs, spaceHints = ['Global'], { quotePrintFirst = false } = {}) => {
        const argVals = parseArgsList(rawArgs);
        let maxWiredIdx = -1;
        const prefix = `${nid}.arg_`;
        for (const key of inWireMap.keys()) {
            if (key.startsWith(prefix)) {
                const idxNum = parseInt(key.slice(prefix.length), 10);
                if (Number.isFinite(idxNum) && idxNum > maxWiredIdx) maxWiredIdx = idxNum;
            }
        }
        const argCount = Math.max(argVals.length, maxWiredIdx + 1);
        const callArgs = [];
        for (let idx = 0; idx < argCount; idx++) {
            const val = idx < argVals.length ? argVals[idx] : '';
            const expr = resolveInputExpr(nid, `arg_${idx}`, val, spaceHints);
            if (quotePrintFirst && idx === 0 && !inWireMap.has(`${nid}.arg_0`)) {
                const rawT = String(val || '').trim();
                if (rawT && !rawT.startsWith('"') && !rawT.startsWith('$') && !/^-?\d+(\.\d+)?$/.test(rawT) && rawT !== 'true' && rawT !== 'false') {
                    const escaped = rawT
                        .replace(/\\/g, '\\\\')
                        .replace(/"/g, '\\"')
                        .replace(/\r/g, '\\r')
                        .replace(/\n/g, '\\n')
                        .replace(/\t/g, '\\t');
                    callArgs.push(`"${escaped}"`);
                    continue;
                }
            }
            callArgs.push(expr);
        }
        return callArgs;
    };

    let hasEndNode = false;
    let usesThreads = false;

    const emitMainBranch = (srcId, outPin, indent, activeStack, inLambda = false, convergenceSet = null) => {
        const rawEdges = outWiresMap.get(`${srcId}.${outPin}`) || [];
        const edges = sortSiblingEdgesByDataDep(rawEdges);
        const lines = [];

        for (const edge of edges) {
            const nid = edge.dstNode;
            if (activeStack.has(nid)) {
                lines.push(`${indent}// Cycle skipped -> ${nid}`);
                continue;
            }
            const nextStack = new Set(activeStack);
            nextStack.add(nid);

            const n = nodeById.get(nid);
            if (!n) continue;
            const a = n.attrs || {};
            const k = n.kind;

            if (k === 'End') {
                if (inLambda) {
                    lines.push(`${indent}return;`);
                } else {
                    hasEndNode = true;
                    lines.push(`${indent}goto __flow_end;`);
                }
                continue;
            }

            if (k === 'Merge') {
                if (convergenceSet) {
                    convergenceSet.add(nid);
                    continue;
                }
                if (emittedMerges.has(nid)) continue;
                const mode = (a.mode || 'all').toLowerCase();
                const expected = Math.max(1, wiredInSignalCount.get(nid) || 1);
                const arrived = (mergeArrivals.get(nid) || 0) + 1;
                mergeArrivals.set(nid, arrived);
                if (mode === 'any' || arrived >= expected) {
                    emittedMerges.add(nid);
                    lines.push(...emitMainBranch(nid, 'exec_out', indent, nextStack, inLambda, convergenceSet));
                }
                continue;
            }

            if (k === 'ThreadFork') {
                usesThreads = true;
                const count = Math.max(1, parseInt(a.count || '4', 10) || 4);
                const forkMerges = new Set();
                for (let ti = 0; ti < count; ti++) {
                    const tPin = `thread_${ti}`;
                    if ((outWiresMap.get(`${nid}.${tPin}`) || []).length > 0) {
                        lines.push(`${indent}__flow_threads.emplace_back([&]() {`);
                        lines.push(...emitMainBranch(nid, tPin, `${indent}    `, nextStack, true, forkMerges));
                        lines.push(`${indent}});`);
                    }
                }
                if (forkMerges.size > 0) {
                    lines.push(`${indent}for (auto& __th : __flow_threads) { if (__th.joinable()) __th.join(); }`);
                    lines.push(`${indent}__flow_threads.clear();`);
                    for (const mId of forkMerges) {
                        if (emittedMerges.has(mId)) continue;
                        emittedMerges.add(mId);
                        const mStack = new Set(nextStack);
                        mStack.add(mId);
                        lines.push(...emitMainBranch(mId, 'exec_out', indent, mStack, inLambda, convergenceSet));
                    }
                }
                continue;
            }

            if (k === 'WaitIdle') {
                usesThreads = true;
                lines.push(`${indent}for (auto& __th : __flow_threads) { if (__th.joinable()) __th.join(); }`);
                lines.push(`${indent}__flow_threads.clear();`);
                lines.push(...emitMainBranch(nid, 'exec_out', indent, nextStack, inLambda, convergenceSet));
                continue;
            }

            if (k === 'IfElse') {
                const op = a.op || '==';
                const exprA = resolveInputExpr(nid, 'in_a', a.valA || '0');
                const exprB = resolveInputExpr(nid, 'in_b', a.valB || '0');
                const branchMerges = new Set();
                lines.push(`${indent}if ((${exprA}) ${op} (${exprB})) {`);
                lines.push(...emitMainBranch(nid, 'if_out', `${indent}    `, nextStack, inLambda, branchMerges));
                const elseEdges = outWiresMap.get(`${nid}.else_out`) || [];
                if (elseEdges.length > 0) {
                    lines.push(`${indent}} else {`);
                    lines.push(...emitMainBranch(nid, 'else_out', `${indent}    `, nextStack, inLambda, branchMerges));
                }
                lines.push(`${indent}}`);
                for (const mId of branchMerges) {
                    if (emittedMerges.has(mId)) continue;
                    emittedMerges.add(mId);
                    const mStack = new Set(nextStack);
                    mStack.add(mId);
                    lines.push(...emitMainBranch(mId, 'exec_out', indent, mStack, inLambda, convergenceSet));
                }
                continue;
            }

            if (k === 'ForLoop') {
                const spList = String(a.space || 'Global').split(',').map(s => s.trim()).filter(Boolean);
                const cppLoopVar = a.varName ? resolveVarCppName(a.varName, spList) : null;
                const cVar = nextTmp('__idx');
                const startExpr = resolveInputExpr(nid, 'start_in', a.start || '0', spList);
                const endExpr = resolveInputExpr(nid, 'end_in', a.end || '5', spList);
                const stepExpr = resolveInputExpr(nid, 'step_in', a.step || '1', spList);
                const op = a.op || '<';
                lines.push(`${indent}for (long long ${cVar} = (${startExpr}); ${cVar} ${op} (${endExpr}); ${cVar} += (${stepExpr})) {`);
                if (cppLoopVar) lines.push(`${indent}    ${cppLoopVar} = ${cVar};`);
                lines.push(...emitMainBranch(nid, 'loop_body', `${indent}    `, nextStack, inLambda, null));
                lines.push(`${indent}}`);
                lines.push(...emitMainBranch(nid, 'done_out', indent, nextStack, inLambda, convergenceSet));
                continue;
            }

            if (k === 'WhileLoop') {
                const spList = String(a.space || 'Global').split(',').map(s => s.trim()).filter(Boolean);
                const exprA = resolveInputExpr(nid, 'in_a', a.valA || '0', spList);
                const exprB = resolveInputExpr(nid, 'in_b', a.valB || '0', spList);
                const op = a.op || '<';
                const maxIter = Math.max(1, parseInt(a.maxIter || '1000', 10) || 1000);
                const wIter = nextTmp('__w');
                lines.push(`${indent}for (int ${wIter} = 0; ((${exprA}) ${op} (${exprB})) && ${wIter} < ${maxIter}; ${wIter}++) {`);
                lines.push(...emitMainBranch(nid, 'loop_body', `${indent}    `, nextStack, inLambda, null));
                lines.push(`${indent}}`);
                lines.push(...emitMainBranch(nid, 'done_out', indent, nextStack, inLambda, convergenceSet));
                continue;
            }

            if (k === 'UseVar') {
                const spList = String(a.space || 'Global').split(',').map(s => s.trim()).filter(Boolean);
                const cppVar = resolveVarCppName(a.varName || 'var', spList);
                const valExpr = resolveInputExpr(nid, 'var_in', a.val || '0', spList);
                lines.push(`${indent}${cppVar} = (${valExpr});`);
                resultVarByNode.set(nid, cppVar);
                lines.push(...emitMainBranch(nid, 'exec_out', indent, nextStack, inLambda, convergenceSet));
                continue;
            }

            if (k === 'VectorPushBack') {
                const spList = String(a.space || 'Global').split(',').map(s => s.trim()).filter(Boolean);
                const wiredVec = inWireMap.get(`${nid}.vec_in`);
                let targetName = a.varName || 'vec';
                let targetSpaceHints = spList;
                if (wiredVec) {
                    const srcN = nodeById.get(wiredVec.srcNode);
                    if (srcN?.attrs?.varName) {
                        targetName = srcN.attrs.varName;
                        if (srcN.attrs.space) targetSpaceHints = [srcN.attrs.space, ...spList];
                    } else if (srcN?.kind === 'UseStruct' && srcN.attrs?.name) {
                        targetSpaceHints = [srcN.attrs.name, ...spList];
                    } else if (srcN?.kind === 'LocalSpace' && srcN.attrs?.spaceName) {
                        targetSpaceHints = [srcN.attrs.spaceName, ...spList];
                    }
                }
                const cppVar = resolveVarCppName(targetName, targetSpaceHints);
                const valExpr = resolveInputExpr(nid, 'val_in', a.val ?? '0', targetSpaceHints);
                lines.push(`${indent}${cppVar}.push_back(${valExpr});`);
                resultVarByNode.set(nid, cppVar);
                lines.push(...emitMainBranch(nid, 'exec_out', indent, nextStack, inLambda, convergenceSet));
                continue;
            }

            if (k === 'CallFunc') {
                const fn = sanitizeIdent(a.fName || 'Unnamed', 'Unnamed');
                const callArgs = resolveIndexedCallArgs(nid, a.args, ['Global'], { quotePrintFirst: fn === 'Print' });
                if (fn === 'MatMul' || fn === 'GpuMatMul') {
                    const cArg = callArgs[0] || 'matC';
                    const aArg = callArgs[1] || 'matA';
                    const bArg = callArgs[2] || 'matB';
                    lines.push(`${indent}if (${aArg}.empty() || ${bArg}.empty() || ${aArg}[0].empty() || ${aArg}[0].size() != ${bArg}.size()) throw std::runtime_error("MatMul dimension mismatch");`);
                    lines.push(`${indent}${cArg}.assign(${aArg}.size(), std::vector<double>(${bArg}[0].size(), 0.0));`);
                    lines.push(`${indent}for (size_t __r = 0; __r < ${aArg}.size(); ++__r) {`);
                    lines.push(`${indent}    for (size_t __c = 0; __c < ${bArg}[0].size(); ++__c) {`);
                    lines.push(`${indent}        double __sum = 0.0;`);
                    lines.push(`${indent}        for (size_t __k = 0; __k < ${bArg}.size(); ++__k) __sum += static_cast<double>(${aArg}[__r][__k]) * static_cast<double>(${bArg}[__k][__c]);`);
                    lines.push(`${indent}        ${cArg}[__r][__c] = __sum;`);
                    lines.push(`${indent}    }`);
                    lines.push(`${indent}}`);
                    lines.push(...emitMainBranch(nid, 'exec_out', indent, nextStack, inLambda, convergenceSet));
                    continue;
                }
                if ((n.retType || '').toLowerCase() === 'void') {
                    lines.push(`${indent}${fn}(${callArgs.join(', ')});`);
                } else {
                    const tv = nextTmp('__call');
                    resultVarByNode.set(nid, tv);
                    lines.push(`${indent}auto ${tv} = ${fn}(${callArgs.join(', ')});`);
                }
                lines.push(...emitMainBranch(nid, 'exec_out', indent, nextStack, inLambda, convergenceSet));
                continue;
            }

            if (k === 'UseStruct') {
                const instMeta = structInstances.get(sanitizeIdent(a.name || '', ''));
                if (instMeta) {
                    resultVarByNode.set(nid, instMeta.cppName);
                }
                lines.push(...emitMainBranch(nid, 'exec_out', indent, nextStack, inLambda, convergenceSet));
                continue;
            }

            if (k === 'FunctionCall' || k === 'GraphFuncCall') {
                const fn = sanitizeIdent(a.fName || '', 'fn');
                let spList = String(a.space || 'Global').split(',').map(s => s.trim()).filter(Boolean);
                const spWire = inWireMap.get(`${nid}.space_in`);
                let wiredInst = null;
                if (spWire) {
                    const srcN = nodeById.get(spWire.srcNode);
                    if (srcN?.kind === 'UseStruct' && srcN.attrs?.name) {
                        wiredInst = structInstances.get(sanitizeIdent(srcN.attrs.name, '')) || null;
                        spList = [srcN.attrs.name, ...spList];
                    } else if (srcN?.kind === 'LocalSpace' && srcN.attrs?.spaceName) {
                        spList = [srcN.attrs.spaceName, ...spList];
                    }
                }
                const callArgs = resolveIndexedCallArgs(nid, a.args, spList);
                if (k === 'FunctionCall' && callArgs.length === 0) {
                    const instMeta = wiredInst || spList.map(s => structInstances.get(s)).find(Boolean);
                    if (instMeta) {
                        callArgs.push(instMeta.cppName);
                    }
                }
                const tv = nextTmp('__res');
                const matchingSf = defs.sFuncs.find(s => sanitizeIdent(s.name) === fn);
                let isVoidRet = (n.retType || '').toLowerCase() === 'void' || (matchingSf && (matchingSf.ret || 'void').trim() === 'void');
                if (k === 'GraphFuncCall') {
                    const gArea = nodes.find(gn => gn.kind === 'GraphFuncArea' && sanitizeIdent(gn.attrs?.fnName) === fn);
                    if (gArea) {
                        try {
                            const outs = JSON.parse(gArea.attrs?.outputs || '[]');
                            isVoidRet = outs.length === 0;
                        } catch (_) {}
                    }
                }
                if (isVoidRet) {
                    lines.push(`${indent}${fn}(${callArgs.join(', ')});`);
                } else {
                    resultVarByNode.set(nid, tv);
                    lines.push(`${indent}auto ${tv} = ${fn}(${callArgs.join(', ')});`);
                }
                lines.push(...emitMainBranch(nid, 'exec_out', indent, nextStack, inLambda, convergenceSet));
                continue;
            }

            if (k === 'InlineCode') {
                const lDef = defs.inlines.get(a.ref || nid);
                const spList = String(lDef?.space || 'Global').split(',').map(s => s.trim()).filter(Boolean);
                const instMeta = spList.map(s => structInstances.get(s)).find(Boolean);
                const sDef = instMeta ? structMap.get(instMeta.parentStruct) : null;
                const rType = mapCppType(lDef?.rType || 'void');
                const codeBody = expandFlowSyntax(lDef?.code || '', spList, new Set(), instMeta?.cppName || null, sDef);
                if (rType === 'void') {
                    lines.push(`${indent}([&]() -> void {\n${codeBody}\n${indent}})();`);
                } else {
                    const tv = nextTmp('__inl');
                    resultVarByNode.set(nid, tv);
                    lines.push(`${indent}auto ${tv} = ([&]() -> ${rType} {\n${codeBody}\n${indent}})();`);
                }
                lines.push(...emitMainBranch(nid, 'exec_out', indent, nextStack, inLambda, convergenceSet));
                continue;
            }

            lines.push(...emitMainBranch(nid, 'exec_out', indent, nextStack, inLambda, convergenceSet));
        }

        return lines;
    };

    const startNodes = nodes.filter(n => n.kind === 'Start');
    const mainFlowLines = [];
    for (const st of startNodes) {
        const startPinKeys = Array.from(outWiresMap.keys())
            .filter(key => key.startsWith(`${st.id}.`))
            .map(key => key.slice(st.id.length + 1));
        for (const outPinName of startPinKeys) {
            mainFlowLines.push(...emitMainBranch(st.id, outPinName, '    ', new Set([st.id])));
        }
    }

    // Assemble final standalone C++ source in exact requested section order
    const out = [];
    out.push(`// Generated by Flow++ Standalone Compiler (-O3)`);
    out.push(`// Target: ${targetName}`);
    out.push(``);

    out.push(`// === 1. Total Includes ===`);
    for (const inc of includeSet) out.push(inc);
    if (shouldPause) {
        out.push(`#if defined(_WIN32)`);
        out.push(`#include <conio.h>`);
        out.push(`#if defined(_MSC_VER) && !defined(getch)`);
        out.push(`#define getch _getch`);
        out.push(`#endif`);
        out.push(`#else`);
        out.push(`#include <termios.h>`);
        out.push(`#include <unistd.h>`);
        out.push(`inline int getch() { struct termios o{}, n{}; tcgetattr(0, &o); n = o; n.c_lflag &= ~(ICANON | ECHO); tcsetattr(0, TCSANOW, &n); int c = getchar(); tcsetattr(0, TCSANOW, &o); return c; }`);
        out.push(`#endif`);
    }
    out.push(``);

    if (moduleTypeDecls.length > 0) {
        out.push(`// === Type & Constexpr Definitions ===`);
        for (const td of moduleTypeDecls) out.push(td);
        out.push(``);
    }

    out.push(`// === 2. Function Forward Declarations (no bodies) ===`);
    for (const fd of fnForwardDecls) out.push(fd);
    out.push(``);

    out.push(`// === 3. Globals & Locals (LcNAME_VarName) Declarations ===`);
    if (cppVars.length === 0) {
        out.push(`// (No workspace variables declared)`);
    } else {
        for (const v of cppVars) {
            out.push(`${v.cppType} ${v.cppName};`);
        }
    }
    out.push(``);

    out.push(`// === 4. Main Program ===`);
    out.push(`int main() {`);
    out.push(`    // Initialize Globals and Locals with default values`);
    for (const v of cppVars) {
        out.push(`    ${v.cppName} = ${v.initExpr};`);
    }
    if (usesThreads) {
        out.push(`    std::vector<std::thread> __flow_threads;`);
    }
    out.push(``);
    out.push(`    // Execute Flow Graph`);
    if (mainFlowLines.length === 0) {
        out.push(`    std::cout << "Flow++ program completed (no Start -> End path)." << std::endl;`);
    } else {
        out.push(...mainFlowLines);
    }
    out.push(``);
    if (hasEndNode || mainFlowLines.some(l => l.includes('goto __flow_end;'))) {
        out.push(`__flow_end:`);
    }
    if (usesThreads) {
        out.push(`    for (auto& __th : __flow_threads) { if (__th.joinable()) __th.join(); }`);
    }
    if (shouldPause) {
        out.push(`    std::cout << "\\nPress any key to exit...";`);
        out.push(`    getch();`);
    }
    out.push(`    return 0;`);
    out.push(`}`);
    out.push(``);

    out.push(`// === 5. Function Definitions (below int main) ===`);
    for (const fdef of fnDefinitions) {
        out.push(fdef);
        out.push(``);
    }

    return {
        ok: true,
        cppCode: out.join('\n'),
        varsCount: cppVars.length,
        funcsCount: fnForwardDecls.length
    };
}
