const STORAGE_KEY = 'flowpp_project_config_v3';

function normalizeBuiltinEntry(item) {
    if (item && typeof item === 'object' && typeof item.path === 'string') {
        const cleanPath = item.path.trim().replace(/\\/g, '/');
        if (!cleanPath) return null;
        return {
            path: cleanPath,
            scope: item.scope === 'global' ? 'global' : 'local'
        };
    }
    const raw = String(item || '').trim().replace(/\\/g, '/');
    if (!raw) return null;
    if (raw.startsWith('global:')) return { path: raw.slice(7).trim(), scope: 'global' };
    if (raw.startsWith('local:')) return { path: raw.slice(6).trim(), scope: 'local' };
    return { path: raw, scope: 'local' };
}

export function makeBuiltinKey(item) {
    const n = normalizeBuiltinEntry(item);
    return n ? `${n.scope}:${n.path}` : '';
}

export function makeBuiltinLabel(item) {
    const n = normalizeBuiltinEntry(item);
    if (!n) return '';
    const parts = n.path.split('/');
    return parts[parts.length - 1] || n.path;
}

const defaultConfig = () => ({
    sfuncIncludes: [],
    builtinLibs: [],        // Box 1: Pending headers to add/load
    loadedBuiltinLibs: [],  // Box 2: Active loaded headers
    linkerLibs: [],
    projectDir: '',
    includeEntireProject: false,
    pauseOnExit: true,
    gpuAutoResize: false
});

let currentConfig = loadProjectConfig();
let fullAstCache = [];
let warmupGeneration = 0;
let warmupTimer = null;
let tickTimer = null;

let warmupProgress = {
    phase: 'idle', // 'idle' | 'clearing' | 'parsing' | 'registering' | 'done' | 'error'
    active: false,
    registered: 0,
    total: 0,
    percent: 0,
    elapsedMs: 0,
    etaMs: 0,
    startedAt: 0,
    message: ''
};

const warmupListeners = new Set();
const configListeners = new Set();
const astUpdateListeners = new Set();

function notifyWarmupListeners() {
    if (warmupProgress.active && warmupProgress.startedAt > 0) {
        warmupProgress.elapsedMs = Math.max(0, performance.now() - warmupProgress.startedAt);
        if (warmupProgress.registered > 0 && warmupProgress.total > warmupProgress.registered) {
            const rate = warmupProgress.elapsedMs / warmupProgress.registered;
            warmupProgress.etaMs = Math.round(rate * (warmupProgress.total - warmupProgress.registered));
        } else {
            warmupProgress.etaMs = 0;
        }
    }
    const snap = { ...warmupProgress };
    warmupListeners.forEach(fn => {
        try { fn(snap); } catch (_) {}
    });
}

function ensureTickTimer() {
    if (tickTimer) return;
    tickTimer = setInterval(() => {
        if (!warmupProgress.active) {
            clearInterval(tickTimer);
            tickTimer = null;
            return;
        }
        notifyWarmupListeners();
    }, 150);
}

export function subscribeWarmupProgress(fn) {
    warmupListeners.add(fn);
    fn({ ...warmupProgress });
    return () => warmupListeners.delete(fn);
}

export function subscribeProjectConfig(fn) {
    configListeners.add(fn);
    return () => configListeners.delete(fn);
}

export function subscribeAstUpdates(fn) {
    astUpdateListeners.add(fn);
    return () => astUpdateListeners.delete(fn);
}

function notifyConfigListeners() {
    const snap = getProjectConfig();
    configListeners.forEach(fn => {
        try { fn(snap); } catch (_) {}
    });
}

function notifyAstUpdateListeners(filteredAst) {
    astUpdateListeners.forEach(fn => {
        try { fn(filteredAst); } catch (_) {}
    });
}

export function getWarmupProgress() {
    return { ...warmupProgress };
}

export function setFullAstCache(astList) {
    fullAstCache = Array.isArray(astList) ? astList : [];
}

export function getFullAstCache() {
    return fullAstCache;
}

export function filterAstByLoadedLibs(astList, loadedList = currentConfig.loadedBuiltinLibs) {
    const list = Array.isArray(astList) ? astList : [];
    const activeKeys = new Set((loadedList || []).map(x => makeBuiltinKey(x).toLowerCase()).filter(Boolean));
    const activeNames = new Set((loadedList || []).map(x => makeBuiltinLabel(x).toLowerCase()).filter(Boolean));

    return list.filter(fn => {
        if (!fn) return false;
        const hdr = String(fn.Header || '').trim().toLowerCase();
        const hdrKey = String(fn.HeaderKey || '').trim().replace(/\\/g, '/').toLowerCase();
        if (!hdr || hdr === 'g1.hpp' || String(fn.Workspace || '').trim().toLowerCase() === 'gpu') return true;
        if (hdrKey && activeKeys.has(hdrKey)) return true;
        if (hdr && activeNames.has(hdr)) return true;
        return false;
    });
}

export function loadProjectConfig() {
    try {
        const raw = localStorage.getItem(STORAGE_KEY)
            || localStorage.getItem('flowpp_project_config_v2')
            || localStorage.getItem('flowpp_project_config_v1');
        if (!raw) return defaultConfig();
        const parsed = JSON.parse(raw);
        const pending = Array.isArray(parsed.builtinLibs)
            ? parsed.builtinLibs.map(normalizeBuiltinEntry).filter(Boolean)
            : [];
        const hasLoadedField = Array.isArray(parsed.loadedBuiltinLibs);
        const loaded = hasLoadedField
            ? parsed.loadedBuiltinLibs.map(normalizeBuiltinEntry).filter(Boolean)
            : pending;
        return {
            sfuncIncludes: Array.isArray(parsed.sfuncIncludes) ? parsed.sfuncIncludes : [],
            builtinLibs: hasLoadedField ? pending : [],
            loadedBuiltinLibs: loaded,
            linkerLibs: Array.isArray(parsed.linkerLibs) ? parsed.linkerLibs : [],
            projectDir: typeof parsed.projectDir === 'string' ? parsed.projectDir : '',
            includeEntireProject: Boolean(parsed.includeEntireProject),
            pauseOnExit: parsed.pauseOnExit !== false,
            gpuAutoResize: Boolean(parsed.gpuAutoResize)
        };
    } catch (_) {
        return defaultConfig();
    }
}

export function getProjectConfig() {
    return {
        ...currentConfig,
        sfuncIncludes: [...currentConfig.sfuncIncludes],
        builtinLibs: currentConfig.builtinLibs.map(b => ({ ...b })),
        loadedBuiltinLibs: currentConfig.loadedBuiltinLibs.map(b => ({ ...b })),
        linkerLibs: [...currentConfig.linkerLibs]
    };
}

export function saveProjectConfig(nextCfg, silent = false) {
    currentConfig = {
        sfuncIncludes: Array.isArray(nextCfg.sfuncIncludes) ? [...nextCfg.sfuncIncludes] : [],
        builtinLibs: Array.isArray(nextCfg.builtinLibs) ? nextCfg.builtinLibs.map(normalizeBuiltinEntry).filter(Boolean) : [],
        loadedBuiltinLibs: Array.isArray(nextCfg.loadedBuiltinLibs) ? nextCfg.loadedBuiltinLibs.map(normalizeBuiltinEntry).filter(Boolean) : [],
        linkerLibs: Array.isArray(nextCfg.linkerLibs) ? [...nextCfg.linkerLibs] : [],
        projectDir: String(nextCfg.projectDir || '').trim(),
        includeEntireProject: Boolean(nextCfg.includeEntireProject),
        pauseOnExit: nextCfg.pauseOnExit !== false,
        gpuAutoResize: Boolean(nextCfg.gpuAutoResize)
    };
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(currentConfig));
    } catch (_) {}
    if (!silent) notifyConfigListeners();
    return getProjectConfig();
}

export async function browseNativePath(mode = 'file') {
    try {
        const res = await fetch(`app://func?Call=browse&Mode=${encodeURIComponent(mode)}`);
        if (!res.ok) return '';
        return (await res.text()).trim();
    } catch (_) {
        return '';
    }
}

export async function scanProjectDirectory(dirPath) {
    if (!dirPath) return { dir: '', headers: [], libs: [] };
    try {
        const res = await fetch(`app://func?Call=proj&CMD=scanDir&Dir=${encodeURIComponent(dirPath)}`);
        if (!res.ok) return { dir: dirPath, headers: [], libs: [] };
        const data = await res.json();
        return {
            dir: data.dir || dirPath,
            headers: Array.isArray(data.headers) ? data.headers : [],
            libs: Array.isArray(data.libs) ? data.libs : []
        };
    } catch (_) {
        return { dir: dirPath, headers: [], libs: [] };
    }
}

export function cancelBuiltinWarmup() {
    warmupGeneration++;
    if (warmupTimer) {
        clearTimeout(warmupTimer);
        warmupTimer = null;
    }
    if (tickTimer) {
        clearInterval(tickTimer);
        tickTimer = null;
    }
    warmupProgress = {
        phase: 'idle',
        active: false,
        registered: 0,
        total: 0,
        percent: 0,
        elapsedMs: 0,
        etaMs: 0,
        startedAt: 0,
        message: ''
    };
    notifyWarmupListeners();
}

export function startBuiltinWarmupLoop(totalEligible = 0, existingStartAt = 0) {
    const gen = ++warmupGeneration;
    if (warmupTimer) {
        clearTimeout(warmupTimer);
        warmupTimer = null;
    }
    if (!totalEligible || currentConfig.loadedBuiltinLibs.length === 0) {
        warmupProgress = {
            phase: 'done',
            active: false,
            registered: 0,
            total: 0,
            percent: 100,
            elapsedMs: existingStartAt ? Math.max(0, performance.now() - existingStartAt) : 0,
            etaMs: 0,
            startedAt: existingStartAt || performance.now(),
            message: 'Global ManagerBase ready'
        };
        notifyWarmupListeners();
        return;
    }

    const startedAt = existingStartAt || performance.now();
    warmupProgress = {
        phase: 'registering',
        active: true,
        registered: 0,
        total: totalEligible,
        percent: 0,
        elapsedMs: Math.max(0, performance.now() - startedAt),
        etaMs: 0,
        startedAt,
        message: 'Registering into Global ManagerBase...'
    };
    ensureTickTimer();
    notifyWarmupListeners();

    const step = async (startIdx, retry = 0) => {
        if (gen !== warmupGeneration) return;
        try {
            const res = await fetch(`app://func?Call=proj&CMD=registerBuiltinStep&Start=${startIdx}&Count=6`);
            if (gen !== warmupGeneration) return;
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const raw = (await res.text()).trim();
            if (!raw) throw new Error('Empty step response');
            let data = null;
            try {
                data = JSON.parse(raw);
            } catch (_) {
                throw new Error(raw.slice(0, 120));
            }
            if (gen !== warmupGeneration) return;

            const total = Math.max(1, Number(data.totalEligible) || totalEligible);
            const nextIdx = Math.min(total, Number(data.nextStart) || (startIdx + 6));
            const reg = Number(data.totalRegistered) || 0;
            const pct = data.done ? 100 : Math.min(99, Math.round((nextIdx / total) * 100));

            warmupProgress = {
                phase: data.done ? 'done' : 'registering',
                active: !data.done,
                registered: reg,
                total,
                percent: pct,
                elapsedMs: Math.max(0, performance.now() - startedAt),
                etaMs: 0,
                startedAt,
                message: data.done
                    ? `Registered ${reg} functions in Global ManagerBase`
                    : `Registering Global (${reg}/${total})`
            };
            notifyWarmupListeners();

            if (!data.done && nextIdx > startIdx) {
                warmupTimer = setTimeout(() => step(nextIdx, 0), 110);
            }
        } catch (err) {
            if (gen !== warmupGeneration) return;
            if (retry < 4) {
                warmupTimer = setTimeout(() => step(startIdx, retry + 1), 250);
                return;
            }
            warmupProgress.phase = 'error';
            warmupProgress.active = false;
            warmupProgress.message = `Registration interrupted (${err?.message || 'step error'})`;
            notifyWarmupListeners();
        }
    };

    warmupTimer = setTimeout(() => step(0, 0), 100);
}

/**
 * Full 2-phase pipeline:
 * 1) Move pending/queued libs -> parse AST completely into Base.json first & update Search
 * 2) Move parsed headers into Box 2 (loadedBuiltinLibs) and slowly register into Global ManagerBase
 */
export async function runLoadAndRegisterPipeline({ forceReload = false } = {}) {
    const startAt = performance.now();
    cancelBuiltinWarmup();

    const cfg = getProjectConfig();
    const combinedTarget = [...cfg.loadedBuiltinLibs];
    for (const item of cfg.builtinLibs) {
        if (!combinedTarget.some(b => b.path === item.path && b.scope === item.scope)) {
            combinedTarget.push({ ...item });
        }
    }

    const incJoined = cfg.sfuncIncludes.join('|');
    const libsJoined = cfg.linkerLibs.join('|');
    const entire = cfg.includeEntireProject ? '1' : '0';

    try {
        await fetch(
            `app://func?Call=proj&CMD=setConfig&Includes=${encodeURIComponent(incJoined)}&Libs=${encodeURIComponent(libsJoined)}&ProjDir=${encodeURIComponent(cfg.projectDir)}&EntireProj=${entire}`
        );

        if (forceReload) {
            // Step 4: Move libs to temporary list (pending Box 1), clear JSON + Global ManagerBase first
            saveProjectConfig({
                ...cfg,
                builtinLibs: combinedTarget,
                loadedBuiltinLibs: []
            });
            warmupProgress = {
                phase: 'clearing',
                active: true,
                registered: 0,
                total: 0,
                percent: 5,
                elapsedMs: 0,
                etaMs: 0,
                startedAt: startAt,
                message: 'Resetting JSON & Global ManagerBase...'
            };
            ensureTickTimer();
            notifyWarmupListeners();
            setFullAstCache([]);
            notifyAstUpdateListeners([]);
            await fetch('app://func?Call=proj&CMD=resetAndClearAllJson');
        }

        const filesJoined = combinedTarget.map(b => `${b.scope}:${b.path}`).join('|');

        warmupProgress = {
            phase: 'parsing',
            active: true,
            registered: 0,
            total: 0,
            percent: 15,
            elapsedMs: Math.max(0, performance.now() - startAt),
            etaMs: 0,
            startedAt: startAt,
            message: 'Loading complete AST into Base.json...'
        };
        ensureTickTimer();
        notifyWarmupListeners();

        const res = await fetch(
            `app://func?Call=proj&CMD=parseBuiltinLibsAST&Files=${encodeURIComponent(filesJoined)}&Libs=${encodeURIComponent(libsJoined)}&ProjDir=${encodeURIComponent(cfg.projectDir)}&Reload=${forceReload ? '1' : '0'}`
        );
        const txt = (await res.text()).trim();
        let data = null;
        if (txt) {
            try { data = JSON.parse(txt); } catch (_) {}
        }

        if (data && Array.isArray(data.ast)) {
            setFullAstCache(data.ast);
        } else {
            // Fallback: read directly from written Base.json if JSON payload was empty/non-JSON
            try {
                const jsonRes = await fetch(`../Backend/AST/Base.json?t=${Date.now()}`);
                if (jsonRes.ok) {
                    const fallbackAst = await jsonRes.json();
                    if (Array.isArray(fallbackAst)) {
                        setFullAstCache(fallbackAst);
                    }
                }
            } catch (_) {}
        }

        if (!res.ok || (txt && txt.startsWith('C++ Error:')) || (data && data.ok === false)) {
            throw new Error(txt || `HTTP ${res.status}`);
        }

        // Only move headers into Box 2 (Loaded Built-in Libs) that actually resolved & parsed in backend AST
        const parsedHeaders = new Set();
        const parsedHeaderKeys = new Set(
            Array.isArray(data?.parsedKeys)
                ? data.parsedKeys.map(k => String(k).trim().replace(/\\/g, '/').toLowerCase())
                : []
        );
        for (const fn of fullAstCache) {
            if (fn?.Header) parsedHeaders.add(String(fn.Header).trim().toLowerCase());
            if (fn?.HeaderKey) parsedHeaderKeys.add(String(fn.HeaderKey).trim().replace(/\\/g, '/').toLowerCase());
        }

        const successfullyLoaded = [];
        const failedPending = [];
        for (const item of combinedTarget) {
            const k = makeBuiltinKey(item).toLowerCase();
            const l = makeBuiltinLabel(item).toLowerCase();
            if (parsedHeaderKeys.has(k) || parsedHeaders.has(l)) {
                successfullyLoaded.push(item);
            } else {
                failedPending.push(item);
            }
        }

        const nextCfg = saveProjectConfig({
            ...getProjectConfig(),
            builtinLibs: failedPending,
            loadedBuiltinLibs: successfullyLoaded
        });

        const filteredAst = filterAstByLoadedLibs(fullAstCache, nextCfg.loadedBuiltinLibs);
        notifyAstUpdateListeners(filteredAst);

        // AST-only mode (no upfront JIT preload): individual functions lazy-compile & register into ManagerBase on Run
        warmupProgress = {
            phase: 'done',
            active: false,
            registered: filteredAst.filter(fn => fn && fn.Loaded === true).length,
            total: filteredAst.length,
            percent: 100,
            elapsedMs: Math.max(0, performance.now() - startAt),
            etaMs: 0,
            startedAt: startAt,
            message: `AST Ready (${filteredAst.length} functions • loads per-node on Run)`
        };
        notifyWarmupListeners();

        return {
            ok: res.ok && (!data || data.ok !== false),
            functionCount: filteredAst.length,
            eligibleCount: 0,
            ast: filteredAst,
            raw: txt
        };
    } catch (err) {
        warmupProgress = {
            phase: 'error',
            active: false,
            registered: 0,
            total: 0,
            percent: 0,
            elapsedMs: Math.max(0, performance.now() - startAt),
            etaMs: 0,
            startedAt: startAt,
            message: `Error: ${err.message}`
        };
        notifyWarmupListeners();
        return { ok: false, functionCount: 0, eligibleCount: 0, ast: null, raw: err.message };
    }
}

export async function parseAndLoadBuiltins({ forceReload = false } = {}) {
    return runLoadAndRegisterPipeline({ forceReload });
}

export async function unloadHeaderFromBackend(item) {
    const key = makeBuiltinKey(item);
    if (!key) return;
    try {
        await fetch(`app://func?Call=proj&CMD=unloadBuiltinHeader&HeaderKey=${encodeURIComponent(key)}`);
    } catch (_) {}
}

export async function resetAllBuiltinsInBackend() {
    cancelBuiltinWarmup();
    try {
        await fetch('app://func?Call=proj&CMD=resetBuiltinLibs');
    } catch (_) {}
}

export async function syncProjectConfigToBackend(reparseBuiltins = true) {
    if (reparseBuiltins) {
        return runLoadAndRegisterPipeline({ forceReload: false });
    }
    const cfg = getProjectConfig();
    const incJoined = cfg.sfuncIncludes.join('|');
    const libsJoined = cfg.linkerLibs.join('|');
    const entire = cfg.includeEntireProject ? '1' : '0';
    try {
        await fetch(
            `app://func?Call=proj&CMD=setConfig&Includes=${encodeURIComponent(incJoined)}&Libs=${encodeURIComponent(libsJoined)}&ProjDir=${encodeURIComponent(cfg.projectDir)}&EntireProj=${entire}`
        );
        await fetch(
            `app://func?Call=gpu&CMD=setDiagnostics&AutoResize=${cfg.gpuAutoResize ? 1 : 0}`
        );
        return { ok: true, functionCount: 0, ast: null, raw: 'Successful' };
    } catch (err) {
        return { ok: false, functionCount: 0, ast: null, raw: err.message };
    }
}
