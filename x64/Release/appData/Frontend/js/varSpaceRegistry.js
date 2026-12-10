let cachedSpaces = [
    { Name: 'Global', Address: '', Global: true, Variables: [] }
];
const listeners = new Set();

function notify() {
    const snap = getCachedVarSpaces();
    listeners.forEach((fn) => fn(snap));
}

export function getCachedVarSpaces() {
    return cachedSpaces.map(s => ({
        ...s,
        Variables: Array.isArray(s.Variables) ? [...s.Variables] : []
    }));
}

export function subscribeVarSpaces(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

export async function fetchVarSpaces() {
    try {
        const res = await fetch('app://func?Call=lSpaces');
        if (!res.ok) return getCachedVarSpaces();
        const data = await res.json();
        if (Array.isArray(data) && data.length > 0) {
            cachedSpaces = data;
            notify();
        }
    } catch (_) {
        // Ignore outside CEF
    }
    return getCachedVarSpaces();
}

export async function fetchSpaceVars(spaceName = 'Global') {
    const sname = (spaceName || 'Global').trim() || 'Global';
    try {
        const res = await fetch(`app://func?Call=lvSpace&SName=${encodeURIComponent(sname)}&CMD=L`);
        if (!res.ok) return [];
        const vars = await res.json();
        if (Array.isArray(vars)) {
            const idx = cachedSpaces.findIndex(s => s.Name === sname);
            if (idx >= 0) {
                cachedSpaces[idx] = { ...cachedSpaces[idx], Variables: vars };
            }
            return vars;
        }
    } catch (_) {
        // Ignore outside CEF
    }
    const existing = cachedSpaces.find(s => s.Name === sname);
    return existing?.Variables || [];
}
