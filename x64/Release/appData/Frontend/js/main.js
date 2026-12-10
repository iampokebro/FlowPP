import { loadASTData } from './astLoader.js';
import { GraphCanvas } from './canvas.js';
import {
    bindFlowCanvas,
    resumeFromCheckpoint,
    runThreePhaseStart,
    subscribePauseState
} from './flowEngine.js';
import {
    buildInitializerNode,
    buildFunctionCallNode,
    buildLocalSpaceNode,
    buildSFuncNode,
    buildVariableNode,
    buildStartNode,
    buildEndNode,
    buildIfElseNode,
    buildThreadNode,
    buildWaitIdleNode,
    buildIncludeNode,
    buildCodeNode,
    buildLineNode
} from './nodes.js';
import { SearchPalette } from './search.js';
import { syncSFuncsFromBackend } from './sFuncRegistry.js';
import { syncCustomFuncsFromBackend } from './customFuncRegistry.js';
import { fetchVarSpaces } from './varSpaceRegistry.js';
import { syncAllIncludeGroupsToBackend } from './includeGroupRegistry.js';
import {
    filterAstByLoadedLibs,
    getProjectConfig,
    runLoadAndRegisterPipeline,
    saveProjectConfig,
    setFullAstCache,
    subscribeAstUpdates,
    subscribeWarmupProgress
} from './projectRegistry.js';
import { ProjectPropertiesModal } from './propertiesModal.js';
import { ConsoleDock, logToConsole } from './consoleDock.js';
import { clampScope, getGlobalScope, setGlobalScope, stepGlobalScope, subscribeGlobalScope } from './scopeRegistry.js';
import {
    fetchWorkspaceState,
    getWorkspaceState,
    loadWorkspaceProject,
    saveWorkspaceProject,
    setWorkspaceMode,
    subscribeWorkspaceState
} from './workspaceIO.js';

function populateStarterBlueprint(canvas) {
    const fnNodeObj = buildInitializerNode();
    const fnEl = fnNodeObj.element;
    const fnNameInp = fnEl.querySelector('input[placeholder*="Function"], .inp-fname, input[type="text"]');
    const rTypeInp = fnEl.querySelector('input[placeholder*="Return"], .inp-rtype');
    const codeArea = fnEl.querySelector('textarea');

    if (fnNameInp) fnNameInp.value = 'add';
    if (rTypeInp) rTypeInp.value = 'int';
    if (codeArea) codeArea.value = 'return 2 + 2;';
    fnNodeObj.syncEditor?.();
    canvas.addNode(fnEl, 45, 75);

    const sfuncObj = buildSFuncNode({ fName: 'add', scopeName: 'Global' });
    canvas.addNode(sfuncObj.element, 510, 95);
}

function initCustomTitlebar() {
    if (!navigator.userAgent.includes('Windows')) {
        document.body.classList.add('platform-linux');
    }
    const dragBar = document.getElementById('titlebarDrag');
    const minBtn = document.getElementById('winMinBtn');
    const maxBtn = document.getElementById('winMaxBtn');
    const closeBtn = document.getElementById('winCloseBtn');

    const sendWinCmd = async (cmd) => {
        try {
            const res = await fetch(`app://func?Call=win&CMD=${cmd}`);
            return (await res.text()).trim();
        } catch (_) {
            return '0';
        }
    };

    const syncMaxIcon = (isMax) => {
        if (!maxBtn) return;
        maxBtn.innerHTML = isMax === '1'
            ? '<svg width="10" height="10" viewBox="0 0 10 10"><rect x="2.5" y="1" width="6.5" height="6.5" fill="none" stroke="currentColor" stroke-width="1.2"/><rect x="1" y="2.5" width="6.5" height="6.5" fill="#0e1118" stroke="currentColor" stroke-width="1.2"/></svg>'
            : '<svg width="10" height="10" viewBox="0 0 10 10"><rect x="1.5" y="1.5" width="7" height="7" fill="none" stroke="currentColor" stroke-width="1.3"/></svg>';
    };

    dragBar?.addEventListener('mousedown', (e) => {
        if (e.button !== 0 || e.target.closest('button, input, .zoom-controls, .menubar, .menu-dropdown')) return;
        sendWinCmd('Drag');
    });

    dragBar?.addEventListener('dblclick', async (e) => {
        if (e.target.closest('button, input, .zoom-controls, .menubar, .menu-dropdown')) return;
        syncMaxIcon(await sendWinCmd('Max'));
    });

    minBtn?.addEventListener('click', () => sendWinCmd('Min'));
    maxBtn?.addEventListener('click', async () => syncMaxIcon(await sendWinCmd('Max')));
    closeBtn?.addEventListener('click', () => sendWinCmd('Close'));
    return sendWinCmd;
}

function initTopMenubar({ canvas, search, propsModal, sendWinCmd, reloadBuiltins }) {
    const bar = document.getElementById('topMenubar');
    if (!bar) return;

    const closeAllMenus = () => {
        bar.querySelectorAll('.menu-dropdown').forEach(d => d.classList.add('hidden'));
        bar.querySelectorAll('.menu-trigger').forEach(t => t.classList.remove('active'));
    };

    bar.querySelectorAll('.menu-trigger').forEach(btn => {
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const targetName = btn.dataset.menu;
            const dropdown = bar.querySelector(`.menu-dropdown[data-dropdown="${targetName}"]`);
            const wasOpen = dropdown && !dropdown.classList.contains('hidden');
            closeAllMenus();
            if (!wasOpen && dropdown) {
                dropdown.classList.remove('hidden');
                btn.classList.add('active');
            }
        });
    });

    bar.addEventListener('click', async (e) => {
        const item = e.target.closest('.menu-dropdown-item');
        if (!item) return;
        e.stopPropagation();
        const act = item.dataset.action;
        closeAllMenus();

        if (act === 'file-new') {
            canvas.wires.slice().forEach(w => canvas.removeWire(w.id));
            canvas.worldCanvas.querySelectorAll('.bp-node').forEach(n => n.remove());
            canvas.updateWires();
        } else if (act === 'file-save') {
            saveProjectConfig(getProjectConfig());
            await saveWorkspaceProject(canvas, { forceBrowse: false });
        } else if (act === 'file-save-as') {
            saveProjectConfig(getProjectConfig());
            await saveWorkspaceProject(canvas, { forceBrowse: true });
        } else if (act === 'file-open') {
            await loadWorkspaceProject(canvas);
        } else if (act === 'file-mode-debug') {
            await setWorkspaceMode({ mode: 'debug' });
        } else if (act === 'file-mode-release') {
            await setWorkspaceMode({ mode: 'release' });
        } else if (act === 'file-toggle-autoload') {
            const st = getWorkspaceState();
            await setWorkspaceMode({ autoLoadCache: !st.autoLoadCache });
        } else if (act === 'file-exit') {
            sendWinCmd('Close');
        } else if (act === 'edit-search') {
            search.open();
        } else if (act === 'edit-del-wire') {
            if (canvas.selectedWireId) {
                canvas.removeWire(canvas.selectedWireId);
                canvas.selectedWireId = null;
            }
        } else if (act === 'edit-toggle-splice') {
            canvas.spliceWireOnDrop = !canvas.spliceWireOnDrop;
            item.textContent = `${canvas.spliceWireOnDrop ? '✓ ' : ''}Wire Splice on Drop`;
            logToConsole(`Wire Splice on Drop: ${canvas.spliceWireOnDrop ? 'Enabled (hold Shift to bypass)' : 'Disabled'}`);
        } else if (act === 'edit-reset-zoom') {
            canvas.resetZoom();
        } else if (act === 'proj-properties') {
            propsModal.open('sfunc');
        } else if (act === 'proj-reload-libs') {
            const syncRes = await runLoadAndRegisterPipeline({ forceReload: true });
            await reloadBuiltins(syncRes?.ast || null);
        }
    });

    window.addEventListener('mousedown', (e) => {
        if (!e.target.closest('#topMenubar')) closeAllMenus();
    });
}

async function init() {
    const sendWinCmd = initCustomTitlebar();
    new ConsoleDock({ dockId: 'consoleDock', showBtnId: 'consoleFloatingShowBtn' });
    logToConsole('Flow++ Beta 1.0 IDE ready.');

    const scopeDecBtn = document.getElementById('scopeDecBtn');
    const scopeIncBtn = document.getElementById('scopeIncBtn');
    const globalScopeInput = document.getElementById('globalScopeInput');
    if (globalScopeInput) {
        globalScopeInput.value = String(getGlobalScope());
        subscribeGlobalScope(({ scope }) => { globalScopeInput.value = String(scope); });
        globalScopeInput.addEventListener('change', () => {
            globalScopeInput.value = String(setGlobalScope(clampScope(globalScopeInput.value, 0)));
        });
    }
    scopeDecBtn?.addEventListener('click', () => stepGlobalScope(-1));
    scopeIncBtn?.addEventListener('click', () => stepGlobalScope(1));

    const wsModePill = document.getElementById('wsModePill');
    const menuModeDebug = document.getElementById('menuModeDebug');
    const menuModeRelease = document.getElementById('menuModeRelease');
    const menuAutoLoad = document.getElementById('menuAutoLoadCache');
    const syncWsModeUi = (st) => {
        const isDebug = st.mode !== 'release';
        if (wsModePill) {
            wsModePill.textContent = isDebug ? 'DEBUG' : 'RELEASE';
            wsModePill.classList.toggle('is-debug', isDebug);
            wsModePill.classList.toggle('is-release', !isDebug);
            wsModePill.title = isDebug
                ? `Debug Mode (dist Cache: ${st.cacheDir}) — click to switch to Release`
                : `Release Mode (Explorer root: ${st.projectsRoot}) — click to switch to Debug`;
        }
        if (menuModeDebug) menuModeDebug.textContent = `${isDebug ? '✓ ' : ''}Mode: Debug (dist Cache)`;
        if (menuModeRelease) menuModeRelease.textContent = `${!isDebug ? '✓ ' : ''}Mode: Release (Explorer)`;
        if (menuAutoLoad) menuAutoLoad.textContent = `${st.autoLoadCache ? '✓ ' : ''}Auto-Load Debug Cache`;
    };
    subscribeWorkspaceState(syncWsModeUi);
    wsModePill?.addEventListener('click', async () => {
        const cur = getWorkspaceState();
        await setWorkspaceMode({ mode: cur.mode === 'debug' ? 'release' : 'debug' });
    });

    let pendingDropWire = null;

    const canvas = new GraphCanvas('viewport', 'worldCanvas', {
        onInvalidWire: (msg) => logToConsole(msg, true),
        onWireSpliced: ({ wireKind }) => logToConsole(`Spliced node into ${wireKind} wire.`),
        onDropWireOnBlank: ({ fromPin, worldPos }) => {
            pendingDropWire = { fromPin, worldPos };
            const isSig = fromPin?.dataset.pinKind === 'signal';
            search.open({
                section: isSig ? 'main' : 'call',
                placeholder: 'Select a node to add & connect wire...',
                onCancel: () => { pendingDropWire = null; }
            });
        }
    });
    bindFlowCanvas(canvas);
    canvas.viewport.addEventListener('mousedown', () => {
        if (!search.isOpen() && !search.isLocalSpaceModalOpen()) {
            pendingDropWire = null;
        }
    });

    const btnRunStart = document.getElementById('btnRunStart');
    const btnRunForward = document.getElementById('btnRunForward');
    const btnRunCompile = document.getElementById('btnRunCompile');

    btnRunStart?.addEventListener('click', async () => {
        if (btnRunStart.disabled) return;
        btnRunStart.disabled = true;
        try {
            await runThreePhaseStart(canvas);
        } finally {
            btnRunStart.disabled = false;
        }
    });

    btnRunForward?.addEventListener('click', async () => {
        if (btnRunForward.disabled) return;
        btnRunForward.disabled = true;
        try {
            await resumeFromCheckpoint();
        } finally {
            const st = btnRunForward.classList.contains('has-checkpoint');
            btnRunForward.disabled = !st;
        }
    });

    btnRunCompile?.addEventListener('click', () => {
        logToConsole('Compile & Run: placeholder (dummy) — build pipeline coming soon.');
    });

    subscribePauseState((paused) => {
        if (!btnRunForward) return;
        const hasCheckpoint = Boolean(paused?.frontiers?.length);
        btnRunForward.disabled = !hasCheckpoint;
        btnRunForward.classList.toggle('has-checkpoint', hasCheckpoint);
        btnRunForward.title = hasCheckpoint
            ? `Forward: Resume ${paused.frontiers.length} stopped thread wire(s) (Cycle #${paused.cycleId ?? '?'})`
            : 'Forward (Resume stopped threads from last worked nodes)';
    });

    const findAutoConnectPin = (nodeEl, fromPin) => {
        const fromDir = fromPin.dataset.pin;
        const fromKind = fromPin.dataset.pinKind || 'data';
        const wantDir = fromDir === 'out' ? 'in' : 'out';

        if (fromKind === 'signal') {
            const sigMatch = nodeEl.querySelector(`.wire-pin[data-pin="${wantDir}"][data-pin-kind="signal"]`);
            if (sigMatch) return sigMatch;
            if (wantDir === 'in' && nodeEl.classList.contains('ifelse-node')) {
                return nodeEl.querySelector('.wire-pin[data-pin="in"][data-pin-name="in_a"]');
            }
            return null;
        }
        return nodeEl.querySelector(`.wire-pin[data-pin="${wantDir}"][data-pin-kind="data"]`)
            || (wantDir === 'out' ? nodeEl.querySelector('.wire-pin.wire-out[data-space]') : null);
    };

    const spawnAtCursor = (el) => {
        if (pendingDropWire?.fromPin?.isConnected) {
            const { fromPin, worldPos } = pendingDropWire;
            pendingDropWire = null;
            const spawnX = fromPin.dataset.pin === 'in' ? worldPos.x - 320 : worldPos.x + 20;
            const spawnY = worldPos.y - 24;
            canvas.addNode(el, spawnX, spawnY);
            const targetPin = findAutoConnectPin(el, fromPin);
            if (targetPin) {
                canvas.createWire(fromPin, targetPin);
            } else {
                logToConsole('Node added, but no compatible pin found to auto-connect wire.', true);
            }
            return;
        }
        pendingDropWire = null;
        const { x, y } = canvas.getSpawnCoordsFromCursor();
        canvas.addNode(el, x, y);
    };

    const search = new SearchPalette({
        overlayId: 'searchOverlay',
        inputId: 'searchInput',
        resultsId: 'searchResults',
        onSelect: (fnMeta) => spawnAtCursor(buildFunctionCallNode(fnMeta)),
        onLocalSpaceCreated: (payload) => spawnAtCursor(buildLocalSpaceNode(payload)),
        onSFuncCreated: (fnMeta) => {
            const fName = fnMeta?.__isCustomSFunc ? fnMeta.Name : '';
            spawnAtCursor(buildSFuncNode({ fName, scopeName: 'Global' }).element);
        },
        onVarNodeCreated: (opts) => spawnAtCursor(buildVariableNode(opts).element),
        onFuncInitCreated: () => spawnAtCursor(buildInitializerNode().element),
        onStartCreated: () => spawnAtCursor(buildStartNode().element),
        onEndCreated: () => spawnAtCursor(buildEndNode().element),
        onWaitIdleCreated: () => spawnAtCursor(buildWaitIdleNode().element),
        onIfElseCreated: () => spawnAtCursor(buildIfElseNode().element),
        onThreadCreated: () => spawnAtCursor(buildThreadNode().element),
        onIncludeCreated: () => spawnAtCursor(buildIncludeNode().element),
        onCodeNodeCreated: () => spawnAtCursor(buildCodeNode().element),
        onLineNodeCreated: () => spawnAtCursor(buildLineNode().element)
    });

    const reloadBuiltins = async (overrideAst = null) => {
        if (Array.isArray(overrideAst)) {
            search.setItems(overrideAst);
            return;
        }
        const astFunctions = await loadASTData();
        setFullAstCache(astFunctions);
        search.setItems(filterAstByLoadedLibs(astFunctions, getProjectConfig().loadedBuiltinLibs));
    };

    const propsModal = new ProjectPropertiesModal({
        onApplied: async (res) => {
            await reloadBuiltins(res?.ast || null);
        }
    });

    initTopMenubar({ canvas, search, propsModal, sendWinCmd, reloadBuiltins });

    subscribeAstUpdates((filteredAst) => {
        if (Array.isArray(filteredAst)) {
            search.setItems(filteredAst);
        }
    });

    const topProgressPill = document.getElementById('topLibProgressPill');
    const topProgressSpinner = document.getElementById('topLibSpinner');
    const topProgressText = document.getElementById('topLibProgressText');
    let hideDoneTimer = null;

    subscribeWarmupProgress((prog) => {
        if (!topProgressPill || !topProgressText || !topProgressSpinner) return;
        if (hideDoneTimer) { clearTimeout(hideDoneTimer); hideDoneTimer = null; }

        if (prog.phase === 'idle') {
            topProgressPill.classList.add('hidden');
            return;
        }
        topProgressPill.classList.remove('hidden', 'is-done', 'is-error');
        const secs = (prog.elapsedMs / 1000).toFixed(1);
        if (prog.active) {
            topProgressSpinner.classList.remove('hidden');
            const eta = prog.etaMs > 200 ? ` • ~${(prog.etaMs / 1000).toFixed(1)}s left` : '';
            topProgressText.textContent = prog.phase === 'registering'
                ? `Registering Global: ${prog.percent}% (${prog.registered}/${prog.total}) • ${secs}s${eta}`
                : `${prog.message} (${secs}s)`;
        } else if (prog.phase === 'done') {
            topProgressSpinner.classList.add('hidden');
            topProgressPill.classList.add('is-done');
            topProgressText.textContent = prog.message || `✓ AST Ready (${prog.total}) • ${secs}s`;
            hideDoneTimer = setTimeout(() => topProgressPill.classList.add('hidden'), 4500);
        } else if (prog.phase === 'error') {
            topProgressSpinner.classList.add('hidden');
            topProgressPill.classList.add('is-error');
            topProgressText.textContent = prog.message || 'Load error';
        }
    });

    // Keyboard Save (Ctrl+S) and Open (Ctrl+O)
    window.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
            e.preventDefault();
            saveProjectConfig(getProjectConfig());
            saveWorkspaceProject(canvas, { forceBrowse: e.shiftKey });
        } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'o') {
            e.preventDefault();
            loadWorkspaceProject(canvas);
        }
    });

    // Load non-blocking AST, registries, and workspace mode; auto-load Debug cache if enabled
    const settled = await Promise.allSettled([
        loadASTData(),
        syncSFuncsFromBackend(),
        syncCustomFuncsFromBackend(),
        fetchVarSpaces(),
        syncAllIncludeGroupsToBackend(),
        fetchWorkspaceState()
    ]);
    const baseAst = settled[0].status === 'fulfilled' && Array.isArray(settled[0].value) ? settled[0].value : [];
    const initWsState = settled[5].status === 'fulfilled' && settled[5].value ? settled[5].value : getWorkspaceState();
    syncWsModeUi(initWsState);
    setFullAstCache(baseAst);

    if (initWsState.mode === 'debug' && initWsState.autoLoadCache && initWsState.hasCache) {
        try {
            const loaded = await loadWorkspaceProject(canvas, { silentMissing: true });
            if (!loaded?.ok) populateStarterBlueprint(canvas);
        } catch (err) {
            logToConsole(`Auto-load cache failed: ${err.message}`, true);
            populateStarterBlueprint(canvas);
        }
    } else {
        populateStarterBlueprint(canvas);
    }

    const activeCfg = getProjectConfig();
    search.setItems(filterAstByLoadedLibs(baseAst, activeCfg.loadedBuiltinLibs));

    if (activeCfg.sfuncIncludes.length > 0 || activeCfg.loadedBuiltinLibs.length > 0 || activeCfg.includeEntireProject || activeCfg.projectDir) {
        runLoadAndRegisterPipeline({ forceReload: false });
    }
}

init().catch((err) => {
    console.error('Flow++ init error:', err);
    try { logToConsole(`Startup error: ${err?.message || err}`, true); } catch (_) {}
});
