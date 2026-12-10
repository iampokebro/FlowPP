const STORAGE_KEY = 'flowpp_include_groups_v1';
const groups = new Map();
const listeners = new Set();

function loadStored() {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        const list = JSON.parse(raw || '[]');
        if (Array.isArray(list)) {
            list.forEach(item => {
                if (item?.name) groups.set(item.name, { name: item.name, libs: item.libs || '' });
            });
        }
    } catch (_) {
        // Ignore
    }
}
loadStored();

function persist() {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(Array.from(groups.values())));
    } catch (_) {
        // Ignore
    }
}

function notify() {
    const snap = getRegisteredIncludeGroups();
    listeners.forEach(fn => {
        try { fn(snap); } catch (_) { /* ignore */ }
    });
}

export function normalizeGroupName(raw) {
    return String(raw ?? '').trim().replace(/^\$+/, '');
}

export function getRegisteredIncludeGroups() {
    return Array.from(groups.values()).map(g => ({ ...g }));
}

export function subscribeIncludeGroups(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

export async function registerIncludeGroup(rawName, libsRaw) {
    const name = normalizeGroupName(rawName);
    if (!name) return { ok: false, text: 'Group name required' };

    groups.set(name, { name, libs: String(libsRaw ?? '').trim() });
    persist();
    notify();

    try {
        const res = await fetch(
            `app://func?Call=proj&CMD=setIncGroup&Name=${encodeURIComponent(name)}&Libs=${encodeURIComponent(libsRaw || '')}`
        );
        const text = (await res.text()).trim();
        return { ok: res.ok && text === 'Successful', text, name };
    } catch (err) {
        return { ok: false, text: err.message, name };
    }
}

export async function unregisterIncludeGroup(rawName) {
    const name = normalizeGroupName(rawName);
    if (!name) return;
    groups.delete(name);
    persist();
    notify();

    try {
        await fetch(`app://func?Call=proj&CMD=delIncGroup&Name=${encodeURIComponent(name)}`);
    } catch (_) {
        // Ignore offline
    }
}

export async function syncAllIncludeGroupsToBackend() {
    const entries = getRegisteredIncludeGroups();
    for (const g of entries) {
        await registerIncludeGroup(g.name, g.libs);
    }
}
