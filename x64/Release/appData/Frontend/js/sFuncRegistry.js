const registry = new Map();
const listeners = new Set();

function notify() {
    const items = getRegisteredSFuncs();
    listeners.forEach((fn) => fn(items));
}

export function registerSFunc({ Name, Group = '', Type = 'void', Import = '' }) {
    const cleanName = (Name || '').trim();
    if (!cleanName) return;
    registry.set(cleanName, {
        __isCustomSFunc: true,
        Name: cleanName,
        Group: (Group || '').trim(),
        Type: (Type || 'void').trim() || 'void',
        Import: (Import || '').trim(),
        Kind: 'sFunc'
    });
    notify();
}

export function getRegisteredSFuncs() {
    return Array.from(registry.values()).sort((a, b) => a.Name.localeCompare(b.Name));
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
