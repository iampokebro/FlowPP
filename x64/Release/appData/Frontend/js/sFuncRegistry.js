const registry = new Map();
const listeners = new Set();

function notify() {
    const items = getRegisteredSFuncs();
    listeners.forEach((fn) => fn(items));
}

export function registerSFunc({ Name, Group = '', Type = 'void', Import = '', Dimension = '' }) {
    const cleanName = (Name || '').trim();
    if (!cleanName) return;
    const prevDim = registry.get(cleanName)?.Dimension;
    const rawDim = String(Dimension || prevDim || 'coding').trim().toLowerCase();
    const dim = rawDim === 'gpu' ? 'gpu' : 'coding';
    registry.set(cleanName, {
        __isCustomSFunc: true,
        Name: cleanName,
        Group: (Group || '').trim(),
        Type: (Type || 'void').trim() || 'void',
        Import: (Import || '').trim(),
        Dimension: dim,
        Kind: 'sFunc'
    });
    notify();
}

export function getRegisteredSFuncs() {
    return Array.from(registry.values()).sort((a, b) => a.Name.localeCompare(b.Name));
}

export function clearRegisteredSFuncs() {
    if (registry.size === 0) return;
    registry.clear();
    notify();
}

export function subscribeSFuncs(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

export async function syncSFuncsFromBackend() {
    try {
        const res = await fetch('app://func?Call=lSFunc');
        if (!res.ok) return;
        const list = await res.json();
        if (!Array.isArray(list)) return;
        for (const item of list) {
            if (item && item.Name) {
                registerSFunc(item);
            }
        }
    } catch (_) {
        // Ignore when running outside CEF backend
    }
}
