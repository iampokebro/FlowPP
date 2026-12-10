// Stores Custom Code Node functions registered in HMF.Handler["Custom"]
// so Search & Function Group nodes can reference them cleanly by name, group, and live address.
const customFuncs = new Map();
const customGroups = new Map(); // Manual/code Function Group -> Set<funcName>
const listeners = new Set();

function notifyListeners() {
    for (const cb of listeners) {
        try { cb(); } catch (err) { console.error(err); }
    }
}

export function setCustomFunctionsForNode(codeNodeName, fnList = []) {
    const nodeName = String(codeNodeName || '').trim();
    if (!nodeName) return;

    for (const [k, v] of customFuncs.entries()) {
        if (v.CodeNode === nodeName) customFuncs.delete(k);
    }

    const setForGroup = customGroups.get(nodeName) || new Set();
    for (const fn of fnList) {
        if (!fn || !fn.Name) continue;
        const entry = {
            Name: fn.Name,
            CodeNode: nodeName,
            Group: nodeName,
            ScopeId: fn.ScopeId ?? 1,
            Type: fn.Type || 'void',
            Address: fn.Address || '',
            SearchCallable: fn.SearchCallable !== false,
            Description: fn.Description || `Custom C++ function from Code Node "${nodeName}"`,
            Parameter: Array.isArray(fn.Parameter) ? fn.Parameter : [],
            __isCustomCodeFunc: true,
            __space: 'Custom'
        };
        customFuncs.set(`${nodeName}::${fn.Name}`, entry);
        setForGroup.add(fn.Name);
    }
    if (setForGroup.size > 0) customGroups.set(nodeName, setForGroup);
    notifyListeners();
}

export function registerCustomGroupAlias(funcName, codeNodeName) {
    const fn = String(funcName || '').trim();
    const cn = String(codeNodeName || '').trim();
    if (!fn || !cn) return;
    const setForGroup = customGroups.get(cn) || new Set();
    setForGroup.add(fn);
    customGroups.set(cn, setForGroup);

    const existing = customFuncs.get(`${cn}::${fn}`);
    if (existing) {
        existing.CodeNode = cn;
        existing.Group = cn;
    } else {
        customFuncs.set(`${cn}::${fn}`, {
            Name: fn,
            CodeNode: cn,
            Group: cn,
            ScopeId: 1,
            Type: 'auto',
            Address: '',
            SearchCallable: true,
            Description: `Registered via Function Group "${cn}"`,
            Parameter: [],
            __isCustomCodeFunc: true,
            __space: 'Custom'
        });
    }
    notifyListeners();
}

export function removeCodeNodeFunctions(codeNodeName) {
    const nodeName = String(codeNodeName || '').trim();
    if (!nodeName) return;
    for (const [k, v] of customFuncs.entries()) {
        if (v.CodeNode === nodeName) customFuncs.delete(k);
    }
    customGroups.delete(nodeName);
    notifyListeners();
}

export function getRegisteredCustomFuncs() {
    return Array.from(customFuncs.values());
}

export function getCustomGroupNames() {
    return Array.from(customGroups.keys());
}

export function subscribeCustomFuncs(cb) {
    listeners.add(cb);
    return () => listeners.delete(cb);
}

export async function syncCustomFuncsFromBackend() {
    if (!window.cefQuery) return [];
    try {
        const raw = await new Promise((resolve, reject) => {
            window.cefQuery({
                request: 'app://func?Call=lCFunc',
                onSuccess: resolve,
                onFailure: (_code, msg) => reject(new Error(msg))
            });
        });
        const list = JSON.parse(raw);
        if (!Array.isArray(list)) return [];

        customFuncs.clear();
        for (const fn of list) {
            if (!fn || !fn.Name) continue;
            const cn = fn.CodeNode || 'Custom';
            customFuncs.set(`${cn}::${fn.Name}`, {
                Name: fn.Name,
                CodeNode: cn,
                Group: cn,
                ScopeId: fn.ScopeId ?? 1,
                Type: fn.Type || 'void',
                Address: fn.Address || '',
                SearchCallable: fn.SearchCallable !== false,
                Description: fn.Description || `Custom C++ function from Code Node "${cn}"`,
                Parameter: Array.isArray(fn.Parameter) ? fn.Parameter : [],
                __isCustomCodeFunc: true,
                __space: 'Custom'
            });
            const grp = customGroups.get(cn) || new Set();
            grp.add(fn.Name);
            customGroups.set(cn, grp);
        }
        notifyListeners();
        return getRegisteredCustomFuncs();
    } catch (err) {
        console.warn('Could not sync Custom Code Node functions:', err);
        return [];
    }
}
