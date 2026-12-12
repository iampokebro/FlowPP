const graphFuncMap = new Map(); // id -> entry
const listeners = new Set();

function notify() {
    const snap = getRegisteredGraphFuncs();
    listeners.forEach(fn => {
        try { fn(snap); } catch (_) {}
    });
}

export function getRegisteredGraphFuncs() {
    return Array.from(graphFuncMap.values()).map(item => ({
        ...item,
        params: (item.params || []).map(p => ({ ...p })),
        outputs: (item.outputs || []).map(o => ({ ...o }))
    }));
}

export function getGraphFuncByName(name, dimension = '') {
    const clean = String(name || '').trim();
    if (!clean) return null;
    const dim = dimension ? String(dimension).trim().toLowerCase() : '';
    for (const item of graphFuncMap.values()) {
        if (item.name === clean && (!dim || item.dimension === dim)) {
            return {
                ...item,
                params: (item.params || []).map(p => ({ ...p })),
                outputs: (item.outputs || []).map(o => ({ ...o }))
            };
        }
    }
    return null;
}

export function upsertGraphFunc(entry) {
    if (!entry || !entry.id) return;
    graphFuncMap.set(entry.id, {
        id: entry.id,
        name: String(entry.name || 'GraphFn').trim() || 'GraphFn',
        dimension: entry.dimension === 'gpu' ? 'gpu' : 'coding',
        scopeId: Number.isFinite(Number(entry.scopeId)) ? Number(entry.scopeId) : 1,
        params: Array.isArray(entry.params) ? entry.params.map(p => ({ name: p.name || 'p', type: p.type || 'double' })) : [],
        outputs: Array.isArray(entry.outputs) ? entry.outputs.map(o => ({ name: o.name || 'out', type: o.type || 'double', fallback: o.fallback ?? '' })) : [],
        compiled: Boolean(entry.compiled),
        generatedCode: String(entry.generatedCode || ''),
        address: String(entry.address || '')
    });
    notify();
}

export function removeGraphFunc(id) {
    if (graphFuncMap.delete(id)) {
        notify();
    }
}

export function clearGraphFuncs() {
    graphFuncMap.clear();
    notify();
}

export function subscribeGraphFuncs(cb) {
    listeners.add(cb);
    try { cb(getRegisteredGraphFuncs()); } catch (_) {}
    return () => listeners.delete(cb);
}
