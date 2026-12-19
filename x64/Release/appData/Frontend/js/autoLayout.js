/**
 * Topological Auto-Layout Pass (Roadmap 1.3)
 * Assigns clean layered (x, y) positions whenever layout.flow is missing,
 * nodes lack @pos coordinates, or saved positions overlap heavily.
 */

const DECL_NODE_KINDS = new Set([
    'Include', 'CodeNode', 'FuncInit', 'StructDef', 'LocalSpace', 'GpuSpace',
    'CreateVar', 'GpuCreateVar', 'CreateArray', 'CreateVector', 'CreateMatrix',
    'GpuCreateArray', 'GpuCreateVector', 'GpuCreateMatrix', 'GpuBuffer', 'GraphFuncArea'
]);

export function computeAutoLayoutPositions(nodes = [], wires = [], {
    startX = 90,
    startY = 90,
    colStep = 410,
    rowStep = 240,
    declRowY = 70
} = {}) {
    const positions = new Map();
    if (!Array.isArray(nodes) || nodes.length === 0) return positions;

    const nodeIds = new Set(nodes.map(n => n.id));
    const nodeMap = new Map(nodes.map(n => [n.id, n]));
    const inDeg = new Map();
    const adj = new Map();

    for (const n of nodes) {
        inDeg.set(n.id, 0);
        adj.set(n.id, []);
    }

    for (const w of (wires || [])) {
        if (!nodeIds.has(w.srcNode) || !nodeIds.has(w.dstNode) || w.srcNode === w.dstNode) continue;
        adj.get(w.srcNode).push(w.dstNode);
        inDeg.set(w.dstNode, (inDeg.get(w.dstNode) || 0) + 1);
    }

    // Separate pure declaration nodes (no incoming/outgoing wires) into a clean top/bottom shelf
    const declNodes = [];
    const flowNodes = [];
    for (const n of nodes) {
        const hasOut = (adj.get(n.id)?.length || 0) > 0;
        const hasIn = (inDeg.get(n.id) || 0) > 0;
        if (DECL_NODE_KINDS.has(n.kind) && !hasIn && !hasOut) {
            declNodes.push(n);
        } else {
            flowNodes.push(n);
        }
    }

    // Topological BFS layering for flow nodes
    const layer = new Map();
    const queue = [];
    for (const n of flowNodes) {
        if ((inDeg.get(n.id) || 0) === 0 || n.kind === 'Start' || n.kind === 'GetSignal' || n.kind === 'GetDimension') {
            layer.set(n.id, 0);
            queue.push(n.id);
        }
    }
    if (queue.length === 0 && flowNodes.length > 0) {
        layer.set(flowNodes[0].id, 0);
        queue.push(flowNodes[0].id);
    }

    const remDeg = new Map(inDeg);
    let head = 0;
    while (head < queue.length) {
        const u = queue[head++];
        const uLayer = layer.get(u) || 0;
        for (const v of (adj.get(u) || [])) {
            const nextLayer = uLayer + 1;
            if ((layer.get(v) ?? -1) < nextLayer) {
                layer.set(v, nextLayer);
            }
            remDeg.set(v, (remDeg.get(v) || 1) - 1);
            if (remDeg.get(v) <= 0 && !queue.includes(v)) {
                queue.push(v);
            }
        }
    }

    // Place any cycle leftovers
    for (const n of flowNodes) {
        if (!layer.has(n.id)) layer.set(n.id, 0);
    }

    const byLayer = new Map();
    for (const n of flowNodes) {
        const l = layer.get(n.id) || 0;
        if (!byLayer.has(l)) byLayer.set(l, []);
        byLayer.get(l).push(n);
    }

    const flowTopOffset = declNodes.length > 0 ? (declRowY + Math.ceil(declNodes.length / 4) * 320 + 60) : startY;
    const sortedLayers = Array.from(byLayer.keys()).sort((a, b) => a - b);
    for (const l of sortedLayers) {
        const colNodes = byLayer.get(l);
        colNodes.forEach((n, rowIdx) => {
            positions.set(n.id, {
                x: startX + l * colStep,
                y: flowTopOffset + rowIdx * rowStep
            });
        });
    }

    // Place standalone declaration nodes neatly along the top shelf
    declNodes.forEach((n, idx) => {
        const col = idx % 4;
        const row = Math.floor(idx / 4);
        const wStep = n.kind === 'GraphFuncArea' ? 800 : 420;
        positions.set(n.id, {
            x: startX + col * wStep,
            y: declRowY + row * 320
        });
    });

    return positions;
}

export function needsAutoLayout(nodes = [], existingPosMap = new Map()) {
    if (!Array.isArray(nodes) || nodes.length === 0) return false;
    let missingCount = 0;
    const seenCoords = [];
    let overlapCount = 0;

    for (const n of nodes) {
        const p = existingPosMap.get(n.id);
        if (!p) {
            missingCount++;
            continue;
        }
        for (const prev of seenCoords) {
            if (Math.abs(prev.x - p.x) < 90 && Math.abs(prev.y - p.y) < 60) {
                overlapCount++;
                break;
            }
        }
        seenCoords.push(p);
    }

    return missingCount > 0 || overlapCount > 0;
}

export function applyAutoLayoutToCanvas(canvas, getNodeEntryFn) {
    if (!canvas?.worldCanvas) return 0;
    const nodeEls = Array.from(canvas.worldCanvas.querySelectorAll('.bp-node'))
        .filter(el => el.closest('.world-canvas') === canvas.worldCanvas);
    if (nodeEls.length === 0) return 0;

    const nodes = nodeEls.map(el => {
        const nid = el.dataset.nodeId;
        const entry = nid ? getNodeEntryFn?.(nid) : null;
        const d = (typeof entry?.getData === 'function' ? entry.getData() : null) || {};
        const typeMap = {
            start: 'Start', end: 'End', codeNode: 'CodeNode', funcInit: 'FuncInit',
            structDef: 'StructDef', LocalSpace: 'LocalSpace', GpuSpace: 'GpuSpace',
            varCreate: 'CreateVar', gpuBuffer: 'GpuBuffer', gpuDispatch: 'GpuDispatch',
            graphFuncArea: 'GraphFuncArea', includeGroup: 'Include'
        };
        return { id: nid, kind: typeMap[d.nodeType] || d.nodeType || 'Node', el };
    });

    const wires = [];
    for (const w of (canvas.wires || [])) {
        if (!w.outPin?.isConnected || !w.inPin?.isConnected) continue;
        const srcNode = w.outPin.closest('.bp-node')?.dataset.nodeId;
        const dstNode = w.inPin.closest('.bp-node')?.dataset.nodeId;
        if (srcNode && dstNode) wires.push({ srcNode, dstNode });
    }

    const posMap = computeAutoLayoutPositions(nodes, wires);
    for (const n of nodes) {
        const p = posMap.get(n.id);
        if (p && n.el) {
            n.el.style.left = `${Math.round(p.x)}px`;
            n.el.style.top = `${Math.round(p.y)}px`;
        }
    }
    requestAnimationFrame(() => canvas.updateWires());
    return nodes.length;
}
