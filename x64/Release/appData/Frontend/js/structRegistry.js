let structDefs = []; // [{ id, name, dimension, fields: [{ name, type, elemType, value, rows, cols }] }]
const structListeners = new Set();

function notifyStructs() {
    const snap = getRegisteredStructs();
    structListeners.forEach((fn) => {
        try { fn(snap); } catch (err) { console.error(err); }
    });
}

export function sanitizeStructIdent(raw, fallback = 'MyStruct') {
    const cleaned = String(raw ?? '')
        .trim()
        .replace(/[^A-Za-z0-9_]/g, '_');
    if (!cleaned) return fallback;
    return /^[0-9]/.test(cleaned) ? `_${cleaned}` : cleaned;
}

export function getRegisteredStructs() {
    return structDefs.map(s => ({
        ...s,
        fields: Array.isArray(s.fields) ? s.fields.map(f => ({ ...f })) : []
    }));
}

export function getStructByName(name, dimension = '') {
    const clean = String(name || '').trim();
    if (!clean) return null;
    const dim = String(dimension || '').trim().toLowerCase();
    if (dim) {
        const exact = structDefs.find(s => s.name === clean && (s.dimension || 'coding') === dim);
        if (exact) return exact;
    }
    return structDefs.find(s => s.name === clean) || null;
}

export function subscribeStructs(listener) {
    structListeners.add(listener);
    return () => structListeners.delete(listener);
}

export function upsertStructDef(item) {
    if (!item || !item.name) return;
    const norm = {
        id: item.id || item.name,
        name: sanitizeStructIdent(item.name, 'MyStruct'),
        dimension: item.dimension === 'gpu' ? 'gpu' : 'coding',
        fields: Array.isArray(item.fields)
            ? item.fields.map(f => ({
                name: sanitizeStructIdent(f.name || 'field', 'field'),
                type: String(f.type || 'double').trim() || 'double',
                elemType: String(f.elemType || '').trim(),
                value: String(f.value ?? ''),
                rows: Math.max(1, parseInt(f.rows, 10) || 3),
                cols: Math.max(1, parseInt(f.cols, 10) || 4)
            }))
            : []
    };

    const idx = structDefs.findIndex(s => (item.id && s.id === item.id) || s.name === norm.name);
    if (idx >= 0) {
        structDefs[idx] = norm;
    } else {
        structDefs.push(norm);
    }
    notifyStructs();
}

export function removeStructDef(idOrName) {
    const next = structDefs.filter(s => s.id !== idOrName && s.name !== idOrName);
    if (next.length !== structDefs.length) {
        structDefs = next;
        notifyStructs();
    }
}

export function clearRegisteredStructs() {
    structDefs = [];
    notifyStructs();
}

export async function pushStructToBackend(def) {
    if (!def?.name) return { ok: false, error: 'Struct name required' };
    try {
        const fieldsPayload = JSON.stringify(def.fields || []);
        const url = `app://func?Call=struct&CMD=define&Name=${encodeURIComponent(def.name)}&Dim=${encodeURIComponent(def.dimension || 'coding')}&FieldsJson=${encodeURIComponent(fieldsPayload)}`;
        const res = await fetch(url);
        const parsed = JSON.parse((await res.text()).trim());
        return parsed || { ok: false };
    } catch (err) {
        return { ok: false, error: err.message };
    }
}

export async function syncStructsFromBackend() {
    try {
        const res = await fetch('app://func?Call=struct&CMD=list');
        if (!res.ok) return getRegisteredStructs();
        const data = JSON.parse((await res.text()).trim());
        if (Array.isArray(data?.structs)) {
            for (const s of data.structs) {
                upsertStructDef(s);
            }
        }
    } catch (_) {
        // Ignore outside CEF
    }
    return getRegisteredStructs();
}
