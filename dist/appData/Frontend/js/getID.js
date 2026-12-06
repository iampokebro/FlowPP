const nodeRegistry = new Map();
let nodeIdCounter = 0;

export function generateNodeId(prefix = 'node') {
    nodeIdCounter++;
    return `${prefix}_${nodeIdCounter}`;
}

export function registerNode(id, nodeEl, getDataFn) {
    nodeEl.dataset.nodeId = id;
    nodeRegistry.set(id, {
        id,
        element: nodeEl,
        getData: getDataFn
    });
    return id;
}

export function unregisterNode(id) {
    nodeRegistry.delete(id);
}

/**
 * Pass any node ID to retrieve its current state and data in JSON format.
 */
export function getID(id) {
    const entry = nodeRegistry.get(id);
    if (!entry || !entry.element.isConnected) {
        if (entry) nodeRegistry.delete(id);
        return null;
    }

    const connectedInputs = {};
    entry.element.querySelectorAll('.wire-pin[data-pin="in"]').forEach((pin, idx) => {
        const key = pin.dataset.pinName || `in_${idx}`;
        connectedInputs[key] = pin.dataset.connectedFromId || null;
    });

    return {
        id: entry.id,
        connectedFromIds: connectedInputs,
        ...(typeof entry.getData === 'function' ? entry.getData() : {})
    };
}