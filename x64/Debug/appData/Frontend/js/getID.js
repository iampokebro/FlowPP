const nodeRegistry = new Map();
let nodeIdCounter = 0;

export function generateNodeId(prefix = 'node') {
    nodeIdCounter++;
    return `${prefix}_${nodeIdCounter}`;
}

export function registerNode(id, nodeEl, handlersOrGetData) {
    nodeEl.dataset.nodeId = id;
    const entry = typeof handlersOrGetData === 'function'
        ? { id, element: nodeEl, getData: handlersOrGetData }
        : { id, element: nodeEl, ...(handlersOrGetData || {}) };

    nodeRegistry.set(id, entry);
    return id;
}

export function unregisterNode(id) {
    nodeRegistry.delete(id);
}

export function getNodeEntry(id) {
    const entry = nodeRegistry.get(id);
    if (!entry || !entry.element.isConnected) {
        if (entry) nodeRegistry.delete(id);
        return null;
    }
    return entry;
}

export function getNodePinValue(nodeId, pinName) {
    const entry = getNodeEntry(nodeId);
    if (!entry) return undefined;
    if (typeof entry.getPinValue === 'function') {
        return entry.getPinValue(pinName);
    }
    const pin = entry.element.querySelector(`.wire-pin[data-pin="out"][data-pin-name="${CSS.escape(pinName || '')}"]`);
    return pin?.dataset.storedValue;
}

/**
 * Pass any node ID to retrieve its current state and data in JSON format.
 */
export function getID(id) {
    const entry = getNodeEntry(id);
    if (!entry) return null;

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
