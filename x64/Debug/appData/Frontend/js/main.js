import { loadASTData } from './astLoader.js';
import { GraphCanvas } from './canvas.js';
import { bindFlowCanvas } from './flowEngine.js';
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
            canvas.worldCanvas.querySelectorAll('.bp-node').forEach(n => n.remove());
            canvas.updateWires();
        } else if (act === 'file-save') {
            saveProjectConfig(getProjectConfig());
        } else if (act === 'file-exit') {
            sendWinCmd('Close');
        } else if (act === 'edit-search') {
            search.open();
        } else if (act === 'edit-del-wire') {
            if (canvas.selectedWireId) {
                canvas.removeWire(canvas.selectedWireId);
                canvas.selectedWireId = null;
            }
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

    const canvas = new GraphCanvas('viewport', 'worldCanvas', () => {});
    bindFlowCanvas(canvas);

    const spawnAtCursor = (el) => {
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

    // Render starter template IMMEDIATELY so canvas never stalls waiting on header parsing/JIT
    populateStarterBlueprint(canvas);

    // Load default AST, custom sFuncs, and varSpaces non-blockingly (no upfront JIT preloading)
    const [baseAst] = await Promise.all([
        loadASTData(),
        syncSFuncsFromBackend(),
        syncCustomFuncsFromBackend(),
        fetchVarSpaces(),
        syncAllIncludeGroupsToBackend()
    ]);
    setFullAstCache(baseAst);

    const activeCfg = getProjectConfig();
    search.setItems(filterAstByLoadedLibs(baseAst, activeCfg.loadedBuiltinLibs));

    if (activeCfg.sfuncIncludes.length > 0 || activeCfg.loadedBuiltinLibs.length > 0 || activeCfg.includeEntireProject || activeCfg.projectDir) {
        runLoadAndRegisterPipeline({ forceReload: false });
    }
}

init();
