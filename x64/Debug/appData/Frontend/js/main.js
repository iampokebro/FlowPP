import { loadASTData } from './astLoader.js';
import { GraphCanvas } from './canvas.js';
import { bindKeyboardNavigation } from './keyboardNav.js';
import {
    bindFlowCanvas,
    declareWorkspaceInitializers,
    focusNodeOnCanvas,
    resumeFromCheckpoint,
    runPartialFromNode,
    runThreePhaseStart,
    subscribePauseState
} from './flowEngine.js';
import { getNodeEntry, unregisterNode } from './getID.js';
import {
    promptTargetDimension,
    promptTargetWorkspace,
    provisionDimensionPortalPair,
    provisionPortalPairForNode,
    registerDimensionHandlers
} from './dimensionEngine.js';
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
    buildLineNode,
    buildSendSignalNode,
    buildGetSignalNode,
    buildEndSignalNode,
    buildSendDimensionNode,
    buildGetDimensionNode,
    buildEndDimensionNode,
    buildGpuBufferNode,
    buildGpuDispatchNode,
    buildCollectionVarNode,
    buildVectorPushBackNode,
    buildForLoopNode,
    buildWhileLoopNode,
    buildGraphFuncAreaNode,
    buildGraphFuncCallNode,
    buildAreaVarNode,
    buildMergeNode,
    buildStructNode,
    buildUseStructNode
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
    browseMasterFolder,
    cleanupCanvasHostNodes,
    clearAndReconstructFromFlowFiles,
    fetchWorkspaceState,
    getWorkspaceState,
    pollLiveWorkspaceUpdates,
    readFlowFile,
    saveWorkspaceBundleToDir,
    saveWorkspaceProject,
    scanMasterWorkspaces,
    serializeCanvasToFlowFiles,
    setWorkspaceMode,
    subscribeWorkspaceState,
    writeFlowFile
} from './workspaceIO.js';
import { compileFlowBundleToCpp } from './flowToCppCompiler.js';
import { validateFlowBundle } from './flowValidator.js';
import { applyAutoLayoutToCanvas } from './autoLayout.js';
import { CppPreviewModal } from './cppPreviewModal.js';
import { WorkspaceTabManager } from './workspaceTabs.js';
import { FlowFileEditorModal, WorkspaceExplorer } from './workspaceExplorer.js';
import { showProjectLauncher } from './launcher.js';

function populateStarterBlueprint(canvas) {
    const startObj = buildStartNode();
    const endObj = buildEndNode();
    canvas.addNode(startObj.element, 110, 130);
    canvas.addNode(endObj.element, 520, 130);

    const outPin = startObj.element.querySelector('.wire-pin[data-pin="out"][data-pin-kind="signal"]');
    const inPin = endObj.element.querySelector('.wire-pin[data-pin="in"][data-pin-kind="signal"]');
    if (outPin && inPin) {
        canvas.createWire(outPin, inPin);
        requestAnimationFrame(() => canvas.updateWires());
    }
}

function ensureMainCodingStartEnd(canvas, dim = 'coding') {
    if (dim !== 'coding' || !canvas?.worldCanvas) return false;
    let changed = false;
    const directNodes = Array.from(canvas.worldCanvas.querySelectorAll('.bp-node'))
        .filter(el => el.closest('.world-canvas') === canvas.worldCanvas);
    let startEl = directNodes.find(el => el.classList.contains('start-node')) || null;
    let endEl = directNodes.find(el => el.classList.contains('end-node')) || null;

    if (!startEl) {
        startEl = buildStartNode().element;
        canvas.addNode(startEl, 110, 130);
        changed = true;
    }
    if (!endEl) {
        endEl = buildEndNode().element;
        canvas.addNode(endEl, 520, 130);
        changed = true;
    }
    if (changed) {
        requestAnimationFrame(() => canvas.updateWires?.());
    }
    return changed;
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

function initTopMenubar({ canvas, search, propsModal, sendWinCmd, reloadBuiltins, tabManager, explorer, onValidate, onAutoLayout, onViewCpp, onHealthCheck }) {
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
            await tabManager.createNewTab({ promptName: true });
        } else if (act === 'file-save') {
            saveProjectConfig(getProjectConfig());
            await tabManager.saveActiveTab({ forceBrowse: false });
        } else if (act === 'file-save-as') {
            saveProjectConfig(getProjectConfig());
            await tabManager.saveActiveTab({ forceBrowse: true });
        } else if (act === 'file-save-all') {
            saveProjectConfig(getProjectConfig());
            await tabManager.saveAllTabs();
        } else if (act === 'file-open') {
            await tabManager.openPromptWorkshop(canvas);
        } else if (act === 'file-open-master') {
            const picked = await browseMasterFolder();
            if (picked) {
                explorer.setOpen(true);
                await explorer.refresh(picked);
            }
        } else if (act === 'file-close-tab') {
            const active = tabManager.getActiveTab();
            if (active) await tabManager.closeTab(active.id);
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
        } else if (act === 'edit-auto-layout') {
            await onAutoLayout?.();
        } else if (act === 'edit-reset-zoom') {
            canvas.resetZoom();
        } else if (act === 'proj-properties') {
            propsModal.open('sfunc');
        } else if (act === 'proj-validate') {
            await onValidate?.();
        } else if (act === 'proj-view-cpp') {
            await onViewCpp?.();
        } else if (act === 'proj-health') {
            await onHealthCheck?.();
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
    let pendingSubCanvas = null;
    let kbdNav = null;

    const openSearchForDroppedWire = ({ fromPin, worldPos, targetCanvas = null }) => {
        pendingDropWire = { fromPin, worldPos, targetCanvas: targetCanvas || canvas };
        pendingSubCanvas = targetCanvas || null;
        const isSig = !fromPin || fromPin.dataset.pinKind === 'signal';
        search.open({
            section: isSig ? 'main' : 'call',
            inArea: Boolean(targetCanvas),
            placeholder: targetCanvas ? 'Add node inside Graph Function Area...' : 'Select a node to add & connect wire...',
            onCancel: () => {
                pendingDropWire = null;
                pendingSubCanvas = null;
            }
        });
    };

    const openGraphFuncAddSearch = ({ subCanvas, areaNodeEl = null, fromPin = null, worldPos = null } = {}) => {
        if (areaNodeEl && kbdNav?.getSelectedNode?.() !== areaNodeEl) {
            kbdNav?.selectNode(areaNodeEl);
        }
        if (fromPin && worldPos) {
            openSearchForDroppedWire({ fromPin, worldPos, targetCanvas: subCanvas });
            return;
        }
        pendingDropWire = null;
        pendingSubCanvas = subCanvas || null;
        search.open({
            section: 'main',
            inArea: true,
            placeholder: 'Add node inside Graph Function Area...',
            onCancel: () => { pendingSubCanvas = null; }
        });
    };

    document.addEventListener('flowpp:gf-open-search', (ev) => {
        if (ev?.detail?.subCanvas) openGraphFuncAddSearch(ev.detail);
    });
    document.addEventListener('flowpp:gf-activate', (ev) => {
        if (ev?.detail?.areaNodeEl) kbdNav?.selectNode(ev.detail.areaNodeEl);
    });

    const canvas = new GraphCanvas('viewport', 'worldCanvas', {
        onInvalidWire: (msg) => logToConsole(msg, true),
        onWireSpliced: ({ wireKind }) => logToConsole(`Spliced node into ${wireKind} wire.`),
        onDropWireOnBlank: openSearchForDroppedWire
    });
    bindFlowCanvas(canvas);
    canvas.viewport.addEventListener('mousedown', () => {
        if (!search.isOpen() && !search.isLocalSpaceModalOpen()) {
            pendingDropWire = null;
            pendingSubCanvas = null;
        }
    });

    const btnRunStart = document.getElementById('btnRunStart');
    const btnRunPartial = document.getElementById('btnRunPartial');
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

    btnRunPartial?.addEventListener('click', async () => {
        if (btnRunPartial.disabled) return;
        const selEl = kbdNav?.getSelectedNode?.()
            || canvas.worldCanvas.querySelector('.bp-node.bp-node--kbd-selected');
        const nid = selEl?.dataset?.nodeId;
        if (!nid) {
            logToConsole('[Surgical Run] Select a node on the canvas first, then click Surgical Run.', true);
            return;
        }
        btnRunPartial.disabled = true;
        try {
            await runPartialFromNode(nid, canvas);
        } finally {
            btnRunPartial.disabled = false;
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

    btnRunCompile?.addEventListener('click', async () => {
        if (btnRunCompile.disabled) return;
        btnRunCompile.disabled = true;
        try {
            const activeTab = typeof tabManager !== 'undefined' ? tabManager?.getActiveTab?.() : null;
            const dim = activeTab?.dimension || document.body?.dataset?.dimension || 'coding';
            if (dim === 'gpu') {
                logToConsole('Standalone C++ (-O3) Compile & Run converts Coding workspaces; switch to Coding dimension to build an EXE.', true);
                return;
            }
            const targetName = activeTab?.title || 'main';
            const wsBuildDir = activeTab?.dir ? `${activeTab.dir}/build` : '';
            logToConsole(`[Compile & Run] Converting "${targetName}" (.flow -> .cpp)...`);

            const bundle = await serializeCanvasToFlowFiles(canvas, { dimension: dim });
            let combinedDefs = bundle.defs;
            const seenSf = new Set();
            const seenCn = new Set();
            const seenSt = new Set();
            for (const m of String(bundle.defs || '').matchAll(/^@(sfunc|code|struct)\s+(\S+)/gm)) {
                if (m[1] === 'sfunc') seenSf.add(m[2]);
                else if (m[1] === 'code') seenCn.add(m[2]);
                else if (m[1] === 'struct') seenSt.add(m[2]);
            }
            const extraChunks = [];
            const appendUnseenDefBlocks = (defsText) => {
                if (!defsText) return;
                let cur = null;
                for (const line of String(defsText).replace(/\r\n/g, '\n').split('\n')) {
                    const tr = line.trim();
                    if (!cur) {
                        if (/^@include\s+\S+/.test(tr)) { extraChunks.push(line); continue; }
                        const blkM = tr.match(/^@(sfunc|code|struct)\s+(\S+)/);
                        if (blkM) {
                            const seenSet = blkM[1] === 'sfunc' ? seenSf : (blkM[1] === 'code' ? seenCn : seenSt);
                            cur = { take: !seenSet.has(blkM[2]), lines: [line] };
                            seenSet.add(blkM[2]);
                        }
                    } else {
                        cur.lines.push(line);
                        if (tr === '@end') {
                            if (cur.take) extraChunks.push(cur.lines.join('\n'));
                            cur = null;
                        }
                    }
                }
            };

            const scannedDirs = new Set();
            if (activeTab?.dir) {
                scannedDirs.add(activeTab.dir.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase());
                try {
                    const activeDf = await readFlowFile(activeTab.dir, 'definitions.flow');
                    if (activeDf?.ok && activeDf.content) appendUnseenDefBlocks(activeDf.content);
                } catch (_) {}
            }
            if (typeof tabManager !== 'undefined' && tabManager?.getTabs) {
                for (const tab of tabManager.getTabs()) {
                    if (tab.id === activeTab?.id || (tab.dimension || 'coding') !== 'coding') continue;
                    if (tab.dir) scannedDirs.add(tab.dir.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase());
                    if (tab.snapshot?.defs) {
                        appendUnseenDefBlocks(tab.snapshot.defs);
                    } else if (tab.dir) {
                        try {
                            const tdf = await readFlowFile(tab.dir, 'definitions.flow');
                            if (tdf?.ok && tdf.content) appendUnseenDefBlocks(tdf.content);
                        } catch (_) {}
                    }
                }
            }
            try {
                const scanRes = await scanMasterWorkspaces();
                const codingSub = (scanRes?.subfolders || []).find(s => String(s.name || '').toLowerCase() === 'coding');
                for (const ws of (codingSub?.workshops || [])) {
                    const cleanDir = String(ws.dir || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
                    if (!cleanDir || scannedDirs.has(cleanDir)) continue;
                    scannedDirs.add(cleanDir);
                    const df = await readFlowFile(ws.dir, 'definitions.flow');
                    if (df?.ok && df.content) appendUnseenDefBlocks(df.content);
                }
            } catch (_) {}
            if (extraChunks.length > 0) combinedDefs = `${combinedDefs}\n\n${extraChunks.join('\n')}`;
            const transpiled = compileFlowBundleToCpp({
                definitions: combinedDefs,
                graph: bundle.graph,
                projectConfig: getProjectConfig(),
                canvas,
                targetName
            });

            if (!transpiled.ok || !transpiled.cppCode) {
                logToConsole(`[Compile & Run] C++ generation failed: ${transpiled.error || 'Unknown error'}`, true);
                return;
            }

            logToConsole(`[Compile & Run] Generated ${targetName}.cpp (${transpiled.varsCount} vars, ${transpiled.funcsCount} decls). Compiling with -O3...`);
            const buildUrl = `app://func?Call=build&CMD=compileRun&Name=${encodeURIComponent(targetName)}&WsDir=${encodeURIComponent(wsBuildDir)}&Code=${encodeURIComponent(transpiled.cppCode)}`;
            const res = await fetch(buildUrl);
            const raw = (await res.text()).trim();
            let parsed = null;
            try { parsed = JSON.parse(raw); } catch (_) {}

            if (!res.ok || !parsed?.ok) {
                const err = parsed?.error || raw || 'Compilation failed.';
                logToConsole(`[Compile & Run] Error (${parsed?.cppPath || targetName}):\n${err}`, true);
                return;
            }

            logToConsole(
                `[Compile & Run] Built in ${Number(parsed.elapsedMs || 0).toFixed(0)} ms [${parsed.compiler}] (${parsed.flags})\n` +
                `  C++: ${parsed.cppPath}\n` +
                `  EXE: ${parsed.exePath}\n` +
                `  Status: ${parsed.launched ? 'Running in console window (press any key there to close).' : 'Built (launch skipped).'}`
            );
        } catch (err) {
            logToConsole(`[Compile & Run] Failed: ${err.message}`, true);
        } finally {
            btnRunCompile.disabled = false;
        }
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
        const subTarget = el.classList.contains('gf-area-node') ? null : (pendingDropWire?.targetCanvas || pendingSubCanvas);
        const destCanvas = subTarget || canvas;
        pendingSubCanvas = null;

        if (pendingDropWire?.fromPin?.isConnected) {
            const { fromPin, worldPos } = pendingDropWire;
            pendingDropWire = null;
            const spawnX = fromPin.dataset.pin === 'in' ? worldPos.x - 320 : worldPos.x + 20;
            const spawnY = worldPos.y - 24;
            destCanvas.addNode(el, spawnX, spawnY);
            const targetPin = findAutoConnectPin(el, fromPin);
            if (targetPin) {
                destCanvas.createWire(fromPin, targetPin);
            } else {
                logToConsole('Node added, but no compatible pin found to auto-connect wire.', true);
            }
            if (destCanvas === canvas) kbdNav?.selectNode(el, { panTo: true });
            return;
        }
        pendingDropWire = null;
        let coords;
        if (destCanvas === canvas) {
            coords = canvas.getSpawnCoordsFromCursor();
        } else {
            const subCount = Math.max(0, destCanvas.worldCanvas.querySelectorAll('.bp-node').length - 2);
            const col = subCount % 3;
            const row = Math.floor(subCount / 3);
            const invZ = 1 / Math.max(0.25, destCanvas.zoom || 1);
            coords = {
                x: Math.round(230 + col * 235 - (destCanvas.panX || 0) * invZ),
                y: Math.round(42 + row * 165 - (destCanvas.panY || 0) * invZ)
            };
        }
        destCanvas.addNode(el, coords.x, coords.y);
        if (destCanvas === canvas) {
            kbdNav?.selectNode(el);
        } else {
            destCanvas.viewport?.dispatchEvent(new Event('change'));
        }
    };

    const search = new SearchPalette({
        overlayId: 'searchOverlay',
        inputId: 'searchInput',
        resultsId: 'searchResults',
        onSelect: (fnMeta) => spawnAtCursor(buildFunctionCallNode(fnMeta, { dimension: fnMeta?.__dimTarget || '' })),
        onLocalSpaceCreated: (payload) => spawnAtCursor(buildLocalSpaceNode(payload)),
        onSFuncCreated: (fnMeta) => {
            const fName = fnMeta?.__isCustomSFunc ? fnMeta.Name : '';
            const dim = fnMeta?.__dimTarget || fnMeta?.Dimension || tabManager?.getActiveDimension?.() || 'coding';
            spawnAtCursor(buildSFuncNode({ fName, dimension: dim }).element);
        },
        onVarNodeCreated: (opts) => spawnAtCursor(buildVariableNode(opts).element),
        onFuncInitCreated: (opts = {}) => spawnAtCursor(buildInitializerNode({ dimension: opts.dimension || tabManager?.getActiveDimension?.() || 'coding' }).element),
        onStartCreated: () => spawnAtCursor(buildStartNode().element),
        onEndCreated: () => spawnAtCursor(buildEndNode().element),
        onWaitIdleCreated: () => spawnAtCursor(buildWaitIdleNode().element),
        onIfElseCreated: (opts = {}) => spawnAtCursor(buildIfElseNode({ dimension: opts.dimension || tabManager?.getActiveDimension?.() || 'coding' }).element),
        onThreadCreated: () => spawnAtCursor(buildThreadNode().element),
        onMergeCreated: () => spawnAtCursor(buildMergeNode().element),
        onIncludeCreated: () => spawnAtCursor(buildIncludeNode().element),
        onCodeNodeCreated: (opts = {}) => spawnAtCursor(buildCodeNode({ dimension: opts.dimension || tabManager?.getActiveDimension?.() || 'coding' }).element),
        onLineNodeCreated: (opts = {}) => spawnAtCursor(buildLineNode({ dimension: opts.dimension || tabManager?.getActiveDimension?.() || 'coding' }).element),
        onSendSignalCreated: async (opts = {}) => {
            const heldDrop = pendingDropWire;
            pendingDropWire = null;
            const targetWs = await promptTargetWorkspace({ excludeActive: true });
            if (!targetWs) return;
            pendingDropWire = heldDrop;
            const portalId = `p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
            const curDim = opts?.dimension || tabManager?.getActiveDimension?.() || 'coding';
            const nodeObj = buildSendSignalNode({ targetWorkspace: targetWs, portalId, dimension: curDim });
            spawnAtCursor(nodeObj.element);
            const activeTab = tabManager.getActiveTab();
            await provisionPortalPairForNode({
                targetWorkspace: targetWs,
                portalId,
                sourceWorkspace: activeTab?.title || 'main'
            });
        },
        onSendDimensionCreated: async () => {
            const heldDrop = pendingDropWire;
            pendingDropWire = null;
            const targetDim = await promptTargetDimension();
            if (!targetDim) return;
            pendingDropWire = heldDrop;
            const portalId = `dim_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
            const nodeObj = buildSendDimensionNode({ targetDimension: targetDim, portalId, pinCount: 1 });
            spawnAtCursor(nodeObj.element);
            const fromDim = tabManager.getActiveDimension?.() || 'coding';
            await provisionDimensionPortalPair({
                targetDimension: targetDim,
                portalId,
                fromDimension: fromDim,
                pinCount: 1
            });
        },
        onGpuBufferCreated: () => spawnAtCursor(buildGpuBufferNode().element),
        onGpuDispatchCreated: () => spawnAtCursor(buildGpuDispatchNode().element),
        onCollectionVarCreated: (opts = {}) => spawnAtCursor(buildCollectionVarNode(opts).element),
        onVectorPushBackCreated: (opts = {}) => spawnAtCursor(buildVectorPushBackNode(opts).element),
        onForLoopCreated: (opts = {}) => spawnAtCursor(buildForLoopNode({ dimension: opts.dimension || tabManager?.getActiveDimension?.() || 'coding' }).element),
        onWhileLoopCreated: (opts = {}) => spawnAtCursor(buildWhileLoopNode({ dimension: opts.dimension || tabManager?.getActiveDimension?.() || 'coding' }).element),
        onGraphFuncCreated: (opts = {}) => spawnAtCursor(buildGraphFuncAreaNode({
            dimension: opts.dimension || tabManager?.getActiveDimension?.() || 'coding',
            onOpenAddSearch: openGraphFuncAddSearch,
            onActivateSubCanvas: ({ areaNodeEl }) => {
                if (areaNodeEl) kbdNav?.selectNode(areaNodeEl);
            }
        }).element),
        onGraphFuncCallCreated: (opts = {}) => spawnAtCursor(buildGraphFuncCallNode({
            fName: opts.fName || '',
            dimension: opts.dimension || tabManager?.getActiveDimension?.() || 'coding'
        }).element),
        onAreaVarCreated: (opts = {}) => spawnAtCursor(buildAreaVarNode({
            dimension: opts.dimension || tabManager?.getActiveDimension?.() || 'coding'
        }).element),
        onStructDefCreated: (opts = {}) => spawnAtCursor(buildStructNode({
            dimension: opts.dimension || tabManager?.getActiveDimension?.() || 'coding'
        }).element),
        onUseStructCreated: (opts = {}) => spawnAtCursor(buildUseStructNode({
            parentStruct: opts.parentStruct || '',
            dimension: opts.dimension || tabManager?.getActiveDimension?.() || 'coding'
        }).element),
        onBeforeOpen: (opts) => {
            if (pendingSubCanvas || pendingDropWire) {
                return { inArea: Boolean(pendingSubCanvas) };
            }
            if (typeof opts?.inArea === 'boolean') return null;
            const sel = kbdNav?.getSelectedNode?.();
            if (sel?.isConnected && sel.classList.contains('gf-area-node')) {
                const sub = getNodeEntry(sel.dataset.nodeId)?.getSubCanvas?.();
                if (sub) {
                    pendingSubCanvas = sub;
                    return {
                        inArea: true,
                        placeholder: 'Add node inside selected Graph Function Area...',
                        onCancel: () => { pendingSubCanvas = null; }
                    };
                }
            }
            return { inArea: false };
        }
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

    let explorer = null;
    const dimSwitchEl = document.getElementById('dimensionSwitcher');
    const gpuDeviceBar = document.getElementById('gpuDeviceBar');
    const gpuDeviceSelect = document.getElementById('gpuDeviceSelect');
    const gpuDeviceRefreshBtn = document.getElementById('gpuDeviceRefreshBtn');

    const refreshGpuDevices = async () => {
        if (!gpuDeviceSelect) return;
        try {
            const res = await fetch('app://func?Call=gpu&CMD=listDevices');
            const data = JSON.parse((await res.text()).trim());
            gpuDeviceSelect.innerHTML = '';
            const devs = Array.isArray(data?.devices) ? data.devices : [];
            if (devs.length === 0) {
                const opt = document.createElement('option');
                opt.value = '';
                opt.textContent = data?.error ? `No OpenCL (${data.error})` : 'No OpenCL device found';
                gpuDeviceSelect.appendChild(opt);
                return;
            }
            const allOpt = document.createElement('option');
            allOpt.value = '-1';
            allOpt.textContent = `All Available Devices (${devs.length})`;
            if (data.selectedIndex === -1 || data.selectedIndex === undefined) allOpt.selected = true;
            gpuDeviceSelect.appendChild(allOpt);
            for (const d of devs) {
                const opt = document.createElement('option');
                opt.value = String(d.index);
                opt.textContent = `[${d.type}] ${d.name} (${d.computeUnits} CU · ${d.globalMemMB}MB)`;
                if (d.index === data.selectedIndex) opt.selected = true;
                gpuDeviceSelect.appendChild(opt);
            }
        } catch (_) {
            gpuDeviceSelect.innerHTML = '<option value="">OpenCL Offline</option>';
        }
    };

    gpuDeviceRefreshBtn?.addEventListener('click', () => refreshGpuDevices());
    gpuDeviceSelect?.addEventListener('change', async () => {
        const idx = gpuDeviceSelect.value;
        if (idx === '') return;
        try {
            const res = await fetch(`app://func?Call=gpu&CMD=selectDevice&Index=${encodeURIComponent(idx)}`);
            const data = JSON.parse((await res.text()).trim());
            if (data?.ok) {
                logToConsole(`OpenCL Device selected: [${data.type}] ${data.name}`);
            } else {
                logToConsole(`Device switch failed: ${data?.error || 'Error'}`, true);
            }
        } catch (err) {
            logToConsole(`Device switch error: ${err.message}`, true);
        }
    });

    const applyDimensionUi = (dim) => {
        const d = dim === 'gpu' ? 'gpu' : 'coding';
        document.body.dataset.dimension = d;
        document.body.classList.toggle('dim-coding', d === 'coding');
        document.body.classList.toggle('dim-gpu', d === 'gpu');
        dimSwitchEl?.querySelectorAll('.dim-switch-btn[data-dim]').forEach(btn => {
            btn.classList.toggle('active', btn.dataset.dim === d);
        });
        gpuDeviceBar?.classList.toggle('hidden', d !== 'gpu');
        if (d === 'gpu') refreshGpuDevices();
        explorer?.setDimension(d);
        search?.setDimension?.(d);
    };

    const tabManager = new WorkspaceTabManager({
        tabStripId: 'tabsStrip',
        addBtnId: 'btnNewWorkspaceTab',
        canvas,
        getKbdNav: () => kbdNav,
        onActiveChanged: () => explorer?.renderTree(),
        onSaved: () => explorer?.refresh(),
        onDimensionChanged: (dim) => applyDimensionUi(dim)
    });
    const fileEditor = new FlowFileEditorModal({
        canvas,
        tabManager,
        onSaved: () => explorer?.refresh()
    });
    const cppPreviewModal = new CppPreviewModal({ canvas, tabManager });
    explorer = new WorkspaceExplorer({
        paneId: 'workspaceExplorerPane',
        toggleBtnId: 'btnToggleExplorer',
        tabManager,
        canvas
    });
    applyDimensionUi('coding');

    const runValidateActiveGraph = async () => {
        canvas.worldCanvas.querySelectorAll('.bp-node--error').forEach(el => el.classList.remove('bp-node--error'));
        const snap = await serializeCanvasToFlowFiles(canvas);
        const res = validateFlowBundle({
            definitions: snap.defs || snap.definitions || '',
            graph: snap.graph,
            layout: snap.layout
        });
        for (const w of (res.warnings || [])) {
            const loc = w.nodeId ? `[${w.nodeId}] ` : '';
            logToConsole(`[Validate WARN] ${loc}${w.message}${w.hint ? ` — Hint: ${w.hint}` : ''}`);
        }
        if (res.ok) {
            logToConsole(`[Validate] OK (${res.dimension}): ${res.nodeCount} node(s), ${res.wireCount} wire(s), ${res.warnings.length} warning(s).`);
        } else {
            for (const err of res.errors) {
                const loc = err.nodeId ? `[${err.nodeId}] ` : '';
                const pin = err.pin ? ` (pin: ${err.pin})` : '';
                logToConsole(`[Validate ERROR] ${loc}${err.message}${pin}${err.hint ? ` — Hint: ${err.hint}` : ''}`, true);
                if (err.nodeId) {
                    const el = Array.from(canvas.worldCanvas.querySelectorAll('.bp-node'))
                        .find(n => n.dataset.nodeId === err.nodeId || n.dataset.flowId === err.nodeId);
                    el?.classList.add('bp-node--error');
                }
            }
        }
        return res;
    };

    const runAutoLayoutActiveCanvas = async () => {
        const res = applyAutoLayoutToCanvas(canvas, getNodeEntry);
        tabManager.markActiveDirty();
        logToConsole(`[Auto-Layout] Positioned ${res.movedCount || 0} node(s).`);
        return res;
    };

    const runToolchainHealthCheck = async () => {
        try {
            const res = await fetch('app://func?Call=ws&CMD=health');
            const txt = (await res.text()).trim();
            const data = JSON.parse(txt);
            const lines = [
                `[Toolchain Health] OK=${data.ok}`,
                `  AppDir: ${data.exeDir || ''}`,
                `  appData: ${data.appDataDir || ''} (exists=${data.appDataOk})`,
                `  FlyClangJIT.dll: ${data.jitDllOk ? 'OK' : 'MISSING'}`,
                `  libclang.dll: ${data.libclangOk ? 'OK' : 'MISSING'}`,
                `  OpenCL Devices: ${data.openclDeviceCount ?? 0} (${data.openclSummary || 'none'})`,
                `  C++20 Compilers: ${(data.compilers || []).map(c => c.label || c.id || c.path).join(', ') || 'none found'}`
            ];
            logToConsole(lines.join('\n'), !data.ok);
            return data;
        } catch (err) {
            logToConsole(`[Toolchain Health] Check failed: ${err.message}`, true);
            return { ok: false, error: err.message };
        }
    };

    window.addEventListener('flowpp:jump-to-node', (e) => {
        const nodeId = e?.detail?.nodeId;
        if (!nodeId) return;
        const ok = focusNodeOnCanvas(nodeId, canvas);
        if (ok) {
            const el = Array.from(canvas.worldCanvas.querySelectorAll('.bp-node'))
                .find(n => n.dataset.nodeId === nodeId || n.dataset.flowId === nodeId)
                || getNodeEntry(nodeId)?.element;
            if (el) kbdNav?.selectNode?.(el, false);
        }
    });

    document.getElementById('btnAutoLayout')?.addEventListener('click', () => runAutoLayoutActiveCanvas());
    document.getElementById('btnValidateFlow')?.addEventListener('click', () => runValidateActiveGraph());
    document.getElementById('btnViewCppEscape')?.addEventListener('click', () => cppPreviewModal.open());

    dimSwitchEl?.addEventListener('click', async (e) => {
        const btn = e.target.closest('.dim-switch-btn[data-dim]');
        if (!btn) return;
        const targetDim = btn.dataset.dim;
        if (!explorer?.treeData) await explorer?.refresh();
        await tabManager.setActiveDimension(targetDim, {
            savedSubfolders: explorer?.treeData?.subfolders || [],
            seedStarterFn: populateStarterBlueprint
        });
        await explorer?.refresh();
    });

    document.getElementById('btnInspectFlowFiles')?.addEventListener('click', () => {
        fileEditor.openForActiveTab('definitions.flow');
    });

    const ensureDimensionMainDir = async (dim) => {
        const d = dim === 'gpu' ? 'gpu' : 'coding';
        const ws = getWorkspaceState();
        const root = String(ws.masterDir || ws.spaceDir || '').trim().replace(/\\/g, '/').replace(/\/+$/, '');
        if (!root) return '';
        const targetDir = `${root}/${d}/main`;
        try {
            const check = await fetch(`app://func?Call=ws&CMD=load&Mode=release&Dir=${encodeURIComponent(targetDir)}`);
            const parsed = JSON.parse((await check.text()).trim());
            if (parsed?.ok) {
                const g = String(parsed.graph || '');
                const nodeMatches = g.match(/^@node\s+/gm) || [];
                const isLegacyStarterGpu = d === 'gpu' && nodeMatches.length === 2
                    && g.includes('@node start_1 : Start') && g.includes('@node end_1 : End');
                if (!isLegacyStarterGpu) return targetDir;
            }
        } catch (_) {}

        const starterBundle = d === 'gpu'
            ? {
                defs: `@flow-meta type=definitions version=1 globalScope=1 dimension=gpu\n`,
                graph: `@flow-meta type=graph version=1\n\n@wires\n@end\n`,
                layout: `@flow-meta type=layout version=1\n@viewport panX=0 panY=0 zoom=1 globalScope=1\n\n`
            }
            : {
                defs: `@flow-meta type=definitions version=1 globalScope=1 dimension=coding\n`,
                graph: `@flow-meta type=graph version=1\n\n@node start_1 : Start -> (thread_0:sig)\n@node end_1 : End -> ()\n\n@wires\nstart_1.thread_0 -> end_1.exec_in\n@end\n`,
                layout: `@flow-meta type=layout version=1\n@viewport panX=0 panY=0 zoom=1 globalScope=1\n\n@pos start_1 x=110 y=130\n@pos end_1 x=520 y=130\n`
            };
        await saveWorkspaceBundleToDir(starterBundle, { mode: 'release', targetDir });
        await explorer?.refresh();
        return targetDir;
    };

    registerDimensionHandlers({
        getActiveWorkspaceMeta: () => {
            const t = tabManager.getActiveTab();
            return { title: t?.title || 'main', dir: t?.dir || '' };
        },
        getActiveDimension: () => tabManager.getActiveDimension?.() || 'coding',
        getAllWorkspaceTargets: async () => {
            const names = new Set();
            for (const t of tabManager.getTabs()) {
                if (t?.title) names.add(t.title);
            }
            try {
                const tree = await scanMasterWorkspaces();
                if (tree?.ok) {
                    for (const w of (tree.directWorkshops || [])) names.add(w.name);
                    for (const sub of (tree.subfolders || [])) {
                        for (const w of (sub.workshops || [])) names.add(w.name);
                    }
                }
            } catch (_) {}
            return Array.from(names);
        },
        resolveWorkspaceFlowBundle: async (wsName) => {
            const openBundle = await tabManager.getLiveBundleForName(wsName);
            if (openBundle) return openBundle;
            try {
                const ws = getWorkspaceState();
                const root = String(ws.masterDir || ws.spaceDir || '').trim().replace(/\\/g, '/').replace(/\/+$/, '');
                if (root) {
                    const directRes = await fetch(`app://func?Call=ws&CMD=load&Mode=release&Dir=${encodeURIComponent(`${root}/${wsName}`)}`);
                    const directJson = JSON.parse((await directRes.text()).trim());
                    if (directJson?.ok) return directJson;
                }
                const tree = await scanMasterWorkspaces();
                if (tree?.ok) {
                    const allWs = [
                        ...(tree.directWorkshops || []),
                        ...(tree.subfolders || []).flatMap(s => s.workshops || [])
                    ];
                    const match = allWs.find(w => w.name.toLowerCase() === String(wsName).trim().toLowerCase());
                    if (match) {
                        const res = await fetch(`app://func?Call=ws&CMD=load&Mode=release&Dir=${encodeURIComponent(match.dir)}`);
                        const parsed = JSON.parse((await res.text()).trim());
                        if (parsed?.ok) return parsed;
                    }
                }
            } catch (_) {}
            return null;
        },
        reconstructIntoHost: (bundle, hostCanvas, opts) => clearAndReconstructFromFlowFiles(bundle, hostCanvas, opts),
        mutateWorkspaceFlow: async (targetName, mutatorFn, meta = {}) => {
            const tab = tabManager.findTabByName(targetName);
            if (tab) {
                if (tab.id === tabManager.activeTabId) {
                    if (meta.action === 'provision') {
                        const getEl = buildGetSignalNode({ portalId: meta.portalId, fromWorkspace: meta.sourceWorkspace || tab.title }).element;
                        const endEl = buildEndSignalNode({ portalId: meta.portalId, fromWorkspace: meta.sourceWorkspace || tab.title }).element;
                        canvas.addNode(getEl, 100, 140);
                        canvas.addNode(endEl, 520, 140);
                        const getOutPin = getEl.querySelector('.wire-pin[data-pin="out"][data-pin-name="sig_out_1"]');
                        const endInPin = endEl.querySelector('.wire-pin[data-pin="in"][data-pin-name="sig_in_1"]');
                        if (getOutPin && endInPin) {
                            canvas.createWire(getOutPin, endInPin);
                        }
                        tabManager.markActiveDirty();
                        return true;
                    }
                    if (meta.action === 'remove') {
                        canvas.worldCanvas.querySelectorAll('.get-signal-node, .end-signal-node').forEach(el => {
                            const entry = el.dataset.nodeId ? getNodeEntry(el.dataset.nodeId) : null;
                            const d = typeof entry?.getData === 'function' ? entry.getData() : null;
                            if (d?.portalId === meta.portalId) {
                                if (el.dataset.nodeId) unregisterNode(el.dataset.nodeId);
                                el.remove();
                            }
                        });
                        canvas.updateWires();
                        tabManager.markActiveDirty();
                        return true;
                    }
                    return false;
                }
                return tabManager.mutateBackgroundTabFlow(targetName, mutatorFn);
            }

            // Target is not currently open in tabs -> update saved workshop .flow files in Space
            try {
                const tree = await scanMasterWorkspaces();
                if (!tree?.ok) return false;
                const allWs = [
                    ...(tree.directWorkshops || []),
                    ...(tree.subfolders || []).flatMap(s => s.workshops || [])
                ];
                const match = allWs.find(w => w.name.toLowerCase() === String(targetName).trim().toLowerCase());
                if (!match) return false;
                const gRes = await readFlowFile(match.dir, 'graph.flow');
                const lRes = await readFlowFile(match.dir, 'layout.flow');
                const updated = mutatorFn({
                    graph: gRes?.ok ? (gRes.content || '') : '',
                    layout: lRes?.ok ? (lRes.content || '') : ''
                });
                if (!updated) return false;
                await writeFlowFile(match.dir, 'graph.flow', updated.graph);
                await writeFlowFile(match.dir, 'layout.flow', updated.layout);
                await explorer?.refresh();
                return true;
            } catch (_) {
                return false;
            }
        },
        resolveDimensionMainBundle: async (targetDim) => {
            const d = String(targetDim || '').toLowerCase() === 'gpu' ? 'gpu' : 'coding';
            const openBundle = await tabManager.getLiveBundleForDimensionMain(d);
            if (openBundle) return openBundle;
            try {
                const dimDir = await ensureDimensionMainDir(d);
                if (!dimDir) return null;
                const res = await fetch(`app://func?Call=ws&CMD=load&Mode=release&Dir=${encodeURIComponent(dimDir)}`);
                const parsed = JSON.parse((await res.text()).trim());
                if (parsed?.ok) return parsed;
            } catch (_) {}
            return null;
        },
        mutateDimensionMainFlow: async (targetDim, mutatorFn, meta = {}) => {
            const d = String(targetDim || '').toLowerCase() === 'gpu' ? 'gpu' : 'coding';
            const tab = tabManager.findTabByDimensionMain(d);
            if (tab) {
                if (tab.id === tabManager.activeTabId) {
                    if (meta.action === 'provisionDim') {
                        const getEl = buildGetDimensionNode({
                            portalId: meta.portalId,
                            fromDimension: meta.fromDimension || 'coding',
                            targetDimension: d,
                            pinCount: meta.pinCount || 1
                        }).element;
                        const endEl = buildEndDimensionNode({
                            portalId: meta.portalId,
                            fromDimension: meta.fromDimension || 'coding',
                            targetDimension: d,
                            pinCount: meta.pinCount || 1
                        }).element;
                        canvas.addNode(getEl, 100, 140);
                        canvas.addNode(endEl, 520, 140);
                        const getOutPin = getEl.querySelector('.wire-pin[data-pin="out"][data-pin-name="sig_out_1"]');
                        const endInPin = endEl.querySelector('.wire-pin[data-pin="in"][data-pin-name="sig_in_1"]');
                        if (getOutPin && endInPin) {
                            canvas.createWire(getOutPin, endInPin);
                        }
                        tabManager.markActiveDirty();
                        return true;
                    }
                    if (meta.action === 'syncPins') {
                        canvas.worldCanvas.querySelectorAll('.get-dimension-node, .end-dimension-node').forEach(el => {
                            const entry = el.dataset.nodeId ? getNodeEntry(el.dataset.nodeId) : null;
                            const nd = typeof entry?.getData === 'function' ? entry.getData() : null;
                            if (nd?.portalId === meta.portalId && typeof entry?.syncPinCount === 'function') {
                                entry.syncPinCount(meta.pinCount);
                            }
                        });
                        canvas.updateWires();
                        tabManager.markActiveDirty();
                        return true;
                    }
                    if (meta.action === 'removeDim') {
                        canvas.worldCanvas.querySelectorAll('.get-dimension-node, .end-dimension-node').forEach(el => {
                            const entry = el.dataset.nodeId ? getNodeEntry(el.dataset.nodeId) : null;
                            const nd = typeof entry?.getData === 'function' ? entry.getData() : null;
                            if (nd?.portalId === meta.portalId) {
                                if (el.dataset.nodeId) unregisterNode(el.dataset.nodeId);
                                el.remove();
                            }
                        });
                        canvas.updateWires();
                        tabManager.markActiveDirty();
                        return true;
                    }
                    return false;
                }
                return tabManager.mutateBackgroundDimensionMain(d, mutatorFn);
            }

            try {
                const dimDir = await ensureDimensionMainDir(d);
                if (!dimDir) return false;
                const gRes = await readFlowFile(dimDir, 'graph.flow');
                const lRes = await readFlowFile(dimDir, 'layout.flow');
                const updated = mutatorFn({
                    graph: gRes?.ok ? (gRes.content || '') : '',
                    layout: lRes?.ok ? (lRes.content || '') : ''
                });
                if (!updated) return false;
                await writeFlowFile(dimDir, 'graph.flow', updated.graph);
                await writeFlowFile(dimDir, 'layout.flow', updated.layout);
                await explorer?.refresh();
                return true;
            } catch (_) {
                return false;
            }
        },
        declareInitializers: (hostCanvas) => declareWorkspaceInitializers(hostCanvas),
        cleanupHostNodes: (worldEl) => cleanupCanvasHostNodes(worldEl),
        syncGlobalVarSpacesUI: () => fetchVarSpaces()
    });

    initTopMenubar({
        canvas,
        search,
        propsModal,
        sendWinCmd,
        reloadBuiltins,
        tabManager,
        explorer,
        onValidate: runValidateActiveGraph,
        onAutoLayout: runAutoLayoutActiveCanvas,
        onViewCpp: () => cppPreviewModal.open(),
        onHealthCheck: runToolchainHealthCheck
    });

    kbdNav = bindKeyboardNavigation({
        canvas,
        search,
        onDropWireOnBlank: openSearchForDroppedWire,
        onRequestAddNextNode: (nodeEl, outPin) => {
            if (nodeEl?.classList?.contains('gf-area-node')) {
                const sub = getNodeEntry(nodeEl.dataset.nodeId)?.getSubCanvas?.();
                if (sub) {
                    openGraphFuncAddSearch({ subCanvas: sub, areaNodeEl: nodeEl });
                    return;
                }
            }
            const left = (parseFloat(nodeEl.style.left) || 0) + (nodeEl.offsetWidth || 320) + 90;
            const top = parseFloat(nodeEl.style.top) || 80;
            if (outPin && outPin.isConnected) {
                pendingDropWire = { fromPin: outPin, worldPos: { x: left - 20, y: top + 24 } };
            }
            const isSig = !outPin || outPin.dataset.pinKind === 'signal';
            search.open({
                section: isSig ? 'main' : 'call',
                inArea: false,
                placeholder: 'Add next node (auto-connects if compatible)...',
                onCancel: () => { pendingDropWire = null; }
            });
        }
    });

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

    // Keyboard shortcuts: Ctrl+N (New Tab), Ctrl+Shift+S (Save Tab — Ctrl+S is free camera), Ctrl+O (Open Workshop)
    window.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'n') {
            e.preventDefault();
            tabManager.createNewTab({ promptName: true });
        } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 's') {
            e.preventDefault();
            saveProjectConfig(getProjectConfig());
            tabManager.saveActiveTab({ forceBrowse: false });
        } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'o') {
            e.preventDefault();
            tabManager.openPromptWorkshop(canvas);
        }
    });

    const splashEl = document.getElementById('flowSplashScreen');
    const splashStatusEl = document.getElementById('flowSplashStatus');
    const setSplashStatus = (txt) => {
        if (splashStatusEl) splashStatusEl.textContent = txt;
    };
    const hideSplashScreen = () => {
        if (!splashEl) return;
        splashEl.classList.add('is-fade-out');
        setTimeout(() => splashEl.classList.add('hidden'), 260);
    };

    // Load non-blocking AST, registries, and workspace mode; auto-load Debug cache if enabled
    setSplashStatus('Loading C++ AST & OpenCL runtimes...');
    const settled = await Promise.allSettled([
        loadASTData(),
        syncSFuncsFromBackend(),
        syncCustomFuncsFromBackend(),
        fetchVarSpaces(),
        syncAllIncludeGroupsToBackend(),
        fetchWorkspaceState()
    ]);
    const baseAst = settled[0].status === 'fulfilled' && Array.isArray(settled[0].value) ? settled[0].value : [];
    let initWsState = settled[5].status === 'fulfilled' && settled[5].value ? settled[5].value : getWorkspaceState();
    syncWsModeUi(initWsState);
    setFullAstCache(baseAst);

    // Release EXE / Release Mode shows the compact Godot/Inkscape-inspired Project Launcher
    const useLauncher = Boolean(initWsState.isReleaseBuild) || initWsState.mode === 'release';
    if (useLauncher) {
        setSplashStatus('Opening Project Launcher...');
        hideSplashScreen();
        const chosenProject = await showProjectLauncher({ initialWsState: initWsState });
        if (chosenProject?.state) {
            initWsState = chosenProject.state;
        } else {
            initWsState = await fetchWorkspaceState();
        }
        syncWsModeUi(initWsState);
    }

    setSplashStatus('Opening coding/main workspace...');
    const spaceRoot = String(initWsState.masterDir || initWsState.spaceDir || '').trim().replace(/\\/g, '/').replace(/\/+$/, '');
    const codingMainDir = spaceRoot ? `${spaceRoot}/coding/main` : '';
    const legacyMainDir = spaceRoot ? `${spaceRoot}/main` : '';

    if (!useLauncher && initWsState.mode === 'debug' && initWsState.autoLoadCache && initWsState.hasCache) {
        try {
            const loaded = await tabManager.openWorkshopFromDisk(initWsState.cacheDir, { silentMissing: true, reuseEmptyTab: false });
            if (!loaded) {
                populateStarterBlueprint(canvas);
                await tabManager.initInitialTab({ title: 'main', plannedDir: codingMainDir, dimension: 'coding', markClean: true });
            }
        } catch (err) {
            logToConsole(`Auto-load cache failed: ${err.message}`, true);
            populateStarterBlueprint(canvas);
            await tabManager.initInitialTab({ title: 'main', plannedDir: codingMainDir, dimension: 'coding', markClean: true });
        }
    } else if (codingMainDir) {
        let loadedMain = await tabManager.openWorkshopFromDisk(codingMainDir, { silentMissing: true, reuseEmptyTab: false });
        if (!loadedMain && legacyMainDir) {
            loadedMain = await tabManager.openWorkshopFromDisk(legacyMainDir, { silentMissing: true, reuseEmptyTab: false });
        }
        if (!loadedMain) {
            // New Flow++ project Space -> seed & auto-save default 'main' workshop in Space/coding/main with Start -> End
            populateStarterBlueprint(canvas);
            const saved = await saveWorkspaceProject(canvas, { targetDir: codingMainDir });
            await tabManager.initInitialTab({
                title: 'main',
                dir: saved?.ok ? saved.dir : codingMainDir,
                dimension: 'coding',
                markClean: true
            });
        } else if (ensureMainCodingStartEnd(canvas, tabManager.getActiveDimension())) {
            await saveWorkspaceProject(canvas, { targetDir: codingMainDir });
        }
    } else {
        populateStarterBlueprint(canvas);
        await tabManager.initInitialTab({ title: 'main', dimension: 'coding', markClean: true });
    }
    ensureMainCodingStartEnd(canvas, tabManager.getActiveDimension());
    await ensureDimensionMainDir('gpu');
    await explorer.refresh();

    const firstNode = canvas.worldCanvas.querySelector('.bp-node');
    if (firstNode) kbdNav?.selectNode(firstNode);

    const activeCfg = getProjectConfig();
    search.setItems(filterAstByLoadedLibs(baseAst, activeCfg.loadedBuiltinLibs));

    if (activeCfg.sfuncIncludes.length > 0 || activeCfg.loadedBuiltinLibs.length > 0 || activeCfg.includeEntireProject || activeCfg.projectDir) {
        runLoadAndRegisterPipeline({ forceReload: false });
    }

    // Live `.flow` file reloader: watches open workshop folders for top-of-file `update` flag
    // and automatically rewrites the flag back to `updated` once applied.
    let liveSyncInFlight = false;
    setInterval(async () => {
        if (liveSyncInFlight) return;
        liveSyncInFlight = true;
        try {
            const dirs = new Set();
            for (const t of tabManager.getTabs()) {
                if (t?.dir) dirs.add(t.dir);
            }
            const wsCur = getWorkspaceState();
            const root = String(wsCur.masterDir || wsCur.spaceDir || '').trim().replace(/\\/g, '/').replace(/\/+$/, '');
            if (root) {
                dirs.add(`${root}/coding/main`);
                dirs.add(`${root}/gpu/main`);
            }
            if (dirs.size === 0) return;

            const updates = await pollLiveWorkspaceUpdates(Array.from(dirs));
            if (updates.length > 0) {
                for (const upd of updates) {
                    const applied = await tabManager.applyLiveUpdateFromDisk(upd);
                    logToConsole(
                        `[Live Sync] Applied external \`update\` from ${(upd.triggeredFiles || []).join(', ')} in "${upd.dir}" (reset top flag to \`updated\`, tabUpdated=${applied}).`
                    );
                }
                await explorer?.refresh();
            }
        } catch (_) {
            // keep background watcher quiet on transient disk errors
        } finally {
            liveSyncInFlight = false;
        }
    }, 750);

    hideSplashScreen();
}

init().catch((err) => {
    console.error('Flow++ init error:', err);
    try { logToConsole(`Startup error: ${err?.message || err}`, true); } catch (_) {}
});
