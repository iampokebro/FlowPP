import { logToConsole } from './consoleDock.js';
import { clearPausedState } from './flowEngine.js';
import { getGlobalScope, setGlobalScope } from './scopeRegistry.js';
import { showConfirmDialog, showPromptDialog } from './uiDialogs.js';
import {
    clearAndReconstructFromFlowFiles,
    clearWorkspaceCanvas,
    getWorkspaceState,
    loadWorkspaceProject,
    saveWorkspaceBundleToDir,
    saveWorkspaceProject,
    serializeCanvasToFlowFiles
} from './workspaceIO.js';

function normalizePath(p) {
    return String(p || '').trim().replace(/\\/g, '/').replace(/\/+$/, '');
}

function sanitizeFolderNameClient(raw) {
    return String(raw || '')
        .trim()
        .replace(/[\/\\:*?"<>|]/g, '')
        .replace(/^\.+|\.+$/g, '')
        .trim();
}

function getSpaceRootDir() {
    const ws = getWorkspaceState();
    return normalizePath(ws.masterDir || ws.spaceDir || '');
}

function splitSubfolderAndName(dir, cacheDir = '') {
    const clean = normalizePath(dir);
    const cleanCache = normalizePath(cacheDir);
    if (!clean) return { title: 'Workspace', subfolder: '', dimension: 'coding', isDebugCache: false };
    if (cleanCache && clean.toLowerCase() === cleanCache.toLowerCase()) {
        return { title: 'Debug Cache', subfolder: '', dimension: 'coding', isDebugCache: true };
    }
    const parts = clean.split('/').filter(Boolean);
    const title = parts.length >= 1 ? parts[parts.length - 1] : clean;
    const parent = parts.length >= 2 ? parts[parts.length - 2] : '';
    const spaceName = getSpaceRootDir().split('/').filter(Boolean).pop() || 'Space';
    const parentLow = parent.toLowerCase();
    const isDimParent = parentLow === 'coding' || parentLow === 'gpu';
    const dimension = (/(^|\/)gpu(\/|$)/i.test(clean) || parentLow === 'gpu') ? 'gpu' : 'coding';
    const subfolder = (parent && !isDimParent && parentLow !== spaceName.toLowerCase()) ? parent : '';
    return { title, subfolder, dimension, isDebugCache: false };
}

function inferDimensionFromPath(dir, fallback = 'coding') {
    const clean = normalizePath(dir).toLowerCase();
    if (/(^|\/)gpu(\/|$)/.test(clean)) return 'gpu';
    if (/(^|\/)coding(\/|$)/.test(clean)) return 'coding';
    return fallback === 'gpu' ? 'gpu' : 'coding';
}

function structuralSignature(bundle) {
    if (!bundle) return '';
    const layoutPosOnly = String(bundle.layout || '')
        .split('\n')
        .filter(l => l.trim().startsWith('@pos '))
        .join('\n');
    return `${bundle.defs || ''}\n---\n${bundle.graph || ''}\n---\n${layoutPosOnly}`;
}

export class WorkspaceTabManager {
    constructor({
        tabStripId = 'tabsStrip',
        addBtnId = 'btnNewWorkspaceTab',
        canvas,
        getKbdNav = () => null,
        onActiveChanged = null,
        onSaved = null,
        onDimensionChanged = null
    }) {
        this.tabStrip = document.getElementById(tabStripId);
        this.addBtn = document.getElementById(addBtnId);
        this.canvas = canvas;
        this.getKbdNav = getKbdNav;
        this.onActiveChanged = onActiveChanged;
        this.onSaved = onSaved;
        this.onDimensionChanged = onDimensionChanged;

        this.tabs = [];
        this.activeTabId = null;
        this.activeDimension = 'coding';
        this.lastActiveByDim = { coding: null, gpu: null };
        this.seq = 0;
        this.busy = false;
        this.dirtyTimer = null;

        this.addBtn?.addEventListener('click', () => this.createNewTab({ promptName: true }));
        this.bindCanvasMutationTracking();
    }

    bindCanvasMutationTracking() {
        if (!this.canvas?.worldCanvas) return;
        const scheduleDirtyCheck = () => {
            if (this.busy || !this.activeTabId) return;
            if (this.dirtyTimer) clearTimeout(this.dirtyTimer);
            this.dirtyTimer = setTimeout(() => {
                const tab = this.getActiveTab();
                if (!tab || tab.dirty) return;
                tab.dirty = true;
                this.render();
            }, 220);
        };

        const observer = new MutationObserver(() => scheduleDirtyCheck());
        observer.observe(this.canvas.worldCanvas, { childList: true, subtree: false });
        this.canvas.worldCanvas.addEventListener('input', scheduleDirtyCheck);
        this.canvas.worldCanvas.addEventListener('change', scheduleDirtyCheck);
        window.addEventListener('flowpp:wires-changed', scheduleDirtyCheck);
    }

    getTabs() {
        return this.tabs.map(t => ({ ...t }));
    }

    getActiveTab() {
        return this.tabs.find(t => t.id === this.activeTabId) || null;
    }

    findTabByDir(dir) {
        const clean = normalizePath(dir).toLowerCase();
        if (!clean) return null;
        return this.tabs.find(t => normalizePath(t.dir).toLowerCase() === clean) || null;
    }

    findTabByName(name) {
        const clean = String(name || '').trim().toLowerCase();
        if (!clean) return null;
        return this.tabs.find(t => {
            const title = String(t.title || '').trim().toLowerCase();
            const dirBase = normalizePath(t.dir).split('/').pop()?.toLowerCase() || '';
            return title === clean || dirBase === clean;
        }) || null;
    }

    findTabByDimensionMain(dim) {
        const d = dim === 'gpu' ? 'gpu' : 'coding';
        return this.tabs.find(t => {
            if ((t.dimension || 'coding') !== d) return false;
            const title = String(t.title || '').trim().toLowerCase();
            const dirLow = normalizePath(t.dir).toLowerCase();
            return title === 'main' || dirLow.endsWith(`/${d}/main`);
        }) || null;
    }

    async getLiveBundleForName(name) {
        const match = this.findTabByName(name);
        if (!match) return null;
        if (match.id === this.activeTabId) {
            return await serializeCanvasToFlowFiles(this.canvas);
        }
        return match.snapshot || null;
    }

    async getLiveBundleForDimensionMain(dim) {
        const match = this.findTabByDimensionMain(dim);
        if (!match) return null;
        if (match.id === this.activeTabId) {
            return await serializeCanvasToFlowFiles(this.canvas, { dimension: dim });
        }
        return match.snapshot || null;
    }

    mutateBackgroundTabFlow(name, mutatorFn) {
        const match = this.findTabByName(name);
        if (!match || match.id === this.activeTabId) return false;
        const base = match.snapshot || { defs: '', graph: '', layout: '', nodesCount: 0, wiresCount: 0 };
        const updated = mutatorFn({ graph: base.graph || '', layout: base.layout || '' });
        if (!updated) return false;
        match.snapshot = { ...base, graph: updated.graph, layout: updated.layout };
        match.dirty = true;
        this.render();
        return true;
    }

    mutateBackgroundDimensionMain(dim, mutatorFn) {
        const match = this.findTabByDimensionMain(dim);
        if (!match || match.id === this.activeTabId) return false;
        const base = match.snapshot || { defs: '', graph: '', layout: '', nodesCount: 0, wiresCount: 0 };
        const updated = mutatorFn({ graph: base.graph || '', layout: base.layout || '' });
        if (!updated) return false;
        match.snapshot = { ...base, graph: updated.graph, layout: updated.layout };
        match.dirty = true;
        this.render();
        return true;
    }

    markActiveDirty() {
        const tab = this.getActiveTab();
        if (!tab || this.busy) return;
        if (!tab.dirty) {
            tab.dirty = true;
            this.render();
        }
    }

    getActiveDimension() {
        return this.activeDimension;
    }

    getTabsForDimension(dim = this.activeDimension) {
        const d = dim === 'gpu' ? 'gpu' : 'coding';
        return this.tabs.filter(t => (t.dimension || 'coding') === d);
    }

    async setActiveDimension(dim, { savedSubfolders = [], seedStarterFn = null } = {}) {
        const nextDim = dim === 'gpu' ? 'gpu' : 'coding';
        if (nextDim === this.activeDimension) return this.getActiveTab();
        if (this.busy) return null;

        await this.captureActiveSnapshot();
        const cur = this.getActiveTab();
        if (cur) this.lastActiveByDim[cur.dimension || 'coding'] = cur.id;

        this.activeDimension = nextDim;
        this.onDimensionChanged?.(nextDim);

        const dimTabs = this.getTabsForDimension(nextDim);
        const preferredId = this.lastActiveByDim[nextDim];
        const targetTab = dimTabs.find(t => t.id === preferredId) || dimTabs[0] || null;
        if (targetTab) {
            await this.switchTab(targetTab.id, { skipCapture: true });
            return targetTab;
        }

        // Open existing Space/<dim>/main (or first saved workshop in this dimension)
        const spaceRoot = getSpaceRootDir();
        const dimMainDir = spaceRoot ? `${spaceRoot}/${nextDim}/main` : '';
        if (dimMainDir) {
            const openedMain = await this.openWorkshopFromDisk(dimMainDir, { silentMissing: true, reuseEmptyTab: false });
            if (openedMain) return openedMain;
        }

        const matchSub = (savedSubfolders || []).find(s => String(s.name || '').toLowerCase() === nextDim);
        const mainInSub = (matchSub?.workshops || []).find(w => String(w.name || '').toLowerCase() === 'main');
        const firstSaved = mainInSub || matchSub?.workshops?.[0];
        if (firstSaved?.dir) {
            return await this.openWorkshopFromDisk(firstSaved.dir, { silentMissing: true, reuseEmptyTab: false });
        }

        // No saved main exists yet -> seed Start->End for Coding only; GPU main starts empty (no Start/End)
        const created = await this.createNewTab({
            promptName: false,
            title: 'main',
            plannedDir: dimMainDir,
            dimension: nextDim
        });
        if (created) {
            if (nextDim === 'coding' && typeof seedStarterFn === 'function') {
                seedStarterFn(this.canvas);
            }
            if (dimMainDir) {
                await this.saveActiveTab({ forceBrowse: false, explicitDir: dimMainDir });
            }
        }
        return created;
    }

    nextAvailableNumber(dim = this.activeDimension) {
        const used = new Set(this.getTabsForDimension(dim).map(t => t.title.toLowerCase()));
        let n = 1;
        const prefix = dim === 'gpu' ? 'gpu' : 'workshop';
        while (used.has(`${prefix} ${n}`) || used.has(`workshop ${n}`) || used.has(`workspace ${n}`)) n++;
        return n;
    }

    async initInitialTab({ title = '', dir = '', plannedDir = '', dimension = '', defs = '', graph = '', layout = '', markClean = true } = {}) {
        const ws = getWorkspaceState();
        const meta = dir
            ? splitSubfolderAndName(dir, ws.cacheDir)
            : { title: title || 'main', subfolder: '', dimension: dimension || this.activeDimension, isDebugCache: false };
        const resolvedDim = dimension || meta.dimension || 'coding';
        this.activeDimension = resolvedDim;
        if (this.seq < 1) this.seq = 1;
        const bundle = await serializeCanvasToFlowFiles(this.canvas);
        const tab = {
            id: `tab_${Date.now()}_${++this.seq}`,
            title: title || meta.title,
            dir: normalizePath(dir),
            plannedDir: dir ? '' : normalizePath(plannedDir),
            subfolder: meta.subfolder,
            dimension: resolvedDim,
            isDebugCache: meta.isDebugCache,
            dirty: !markClean,
            savedSig: structuralSignature({
                defs: defs || bundle.defs,
                graph: graph || bundle.graph,
                layout: layout || bundle.layout
            }),
            snapshot: bundle
        };
        this.tabs = [tab];
        this.activeTabId = tab.id;
        this.lastActiveByDim[resolvedDim] = tab.id;
        this.render();
        this.onDimensionChanged?.(resolvedDim);
        this.onActiveChanged?.(tab);
        return tab;
    }

    async captureActiveSnapshot() {
        const cur = this.getActiveTab();
        if (!cur) return null;
        const bundle = await serializeCanvasToFlowFiles(this.canvas, {
            dimension: cur.dimension || this.activeDimension || 'coding'
        });
        cur.snapshot = bundle;
        const curSig = structuralSignature(bundle);
        cur.dirty = cur.dir ? (curSig !== cur.savedSig) : (cur.dirty || bundle.nodesCount > 0 || bundle.wiresCount > 0);
        return cur;
    }

    async createNewTab({ promptName = true, title = '', dir = '', plannedDir = '', subfolder = '', dimension = '', isDebugCache = false, initialBundle = null } = {}) {
        if (this.busy) return null;

        const targetDim = dimension
            ? (dimension === 'gpu' ? 'gpu' : 'coding')
            : (dir ? inferDimensionFromPath(dir, this.activeDimension) : this.activeDimension);

        let chosenTitle = String(title || '').trim();
        let nextPlannedDir = normalizePath(plannedDir);
        const suggestedNum = this.nextAvailableNumber(targetDim);
        if (promptName && !chosenTitle && !dir) {
            const defaultLabel = targetDim === 'gpu' ? `GPU ${suggestedNum}` : `Workshop ${suggestedNum}`;
            const entered = await showPromptDialog({
                title: targetDim === 'gpu' ? 'New GPU Workshop' : 'New Coding Workshop',
                label: `Workshop Name (saved in Space/${targetDim} only when you press Save)`,
                value: defaultLabel,
                placeholder: targetDim === 'gpu' ? 'e.g. MatrixKernel' : 'e.g. VectorEngine'
            });
            if (entered === null) return null;
            chosenTitle = entered.trim() || defaultLabel;
            const safeFolder = sanitizeFolderNameClient(chosenTitle);
            const spaceRoot = getSpaceRootDir();
            if (safeFolder && spaceRoot) {
                nextPlannedDir = `${spaceRoot}/${targetDim}/${safeFolder}`;
            }
        }

        this.busy = true;
        try {
            await this.captureActiveSnapshot();
            this.getKbdNav()?.resetWorkspaceNav?.();
            clearPausedState();

            if (initialBundle) {
                await clearAndReconstructFromFlowFiles({
                    definitions: initialBundle.defs || initialBundle.definitions || '',
                    graph: initialBundle.graph || '',
                    layout: initialBundle.layout || ''
                }, this.canvas, { resetRuntime: true });
            } else {
                await clearWorkspaceCanvas(this.canvas, { resetRuntime: true });
                this.canvas.resetZoom();
                setGlobalScope(1);
            }

            const uid = ++this.seq;
            const bundle = initialBundle || await serializeCanvasToFlowFiles(this.canvas);
            const fallbackTitle = targetDim === 'gpu' ? `GPU ${suggestedNum}` : `Workspace ${suggestedNum}`;
            const resolvedTitle = chosenTitle || fallbackTitle;
            if (!dir && !nextPlannedDir && !isDebugCache) {
                const safeFolder = sanitizeFolderNameClient(resolvedTitle);
                const spaceRoot = getSpaceRootDir();
                if (safeFolder && spaceRoot) nextPlannedDir = `${spaceRoot}/${targetDim}/${safeFolder}`;
            }
            const tab = {
                id: `tab_${Date.now()}_${uid}`,
                title: resolvedTitle,
                dir: normalizePath(dir),
                plannedDir: dir ? '' : nextPlannedDir,
                subfolder,
                dimension: targetDim,
                isDebugCache,
                dirty: false,
                savedSig: structuralSignature(bundle),
                snapshot: bundle
            };
            this.tabs.push(tab);
            if (this.activeDimension !== targetDim) {
                this.activeDimension = targetDim;
                this.onDimensionChanged?.(targetDim);
            }
            this.activeTabId = tab.id;
            this.lastActiveByDim[targetDim] = tab.id;
            this.render();
            this.onActiveChanged?.(tab);
            logToConsole(`Opened new ${targetDim.toUpperCase()} workshop: ${tab.title} (unsaved until Save)`);
            return tab;
        } finally {
            this.busy = false;
        }
    }

    async switchTab(tabId, { skipCapture = false } = {}) {
        if (this.busy || tabId === this.activeTabId) return;
        const target = this.tabs.find(t => t.id === tabId);
        if (!target) return;

        this.busy = true;
        try {
            if (!skipCapture) {
                await this.captureActiveSnapshot();
            }
            this.getKbdNav()?.resetWorkspaceNav?.();
            clearPausedState();

            const targetDim = target.dimension || 'coding';
            if (targetDim !== this.activeDimension) {
                logToConsole(`Use the top Coding / GPU switcher button to change dimensions.`, true);
                return;
            }
            this.activeTabId = target.id;
            this.lastActiveByDim[targetDim] = target.id;
            const snap = target.snapshot;
            if (snap) {
                await clearAndReconstructFromFlowFiles({
                    definitions: snap.defs || '',
                    graph: snap.graph || '',
                    layout: snap.layout || ''
                }, this.canvas, { resetRuntime: true });
                const firstNode = this.canvas.worldCanvas.querySelector('.bp-node');
                if (firstNode) this.getKbdNav()?.selectNode(firstNode);
            } else {
                await clearWorkspaceCanvas(this.canvas, { resetRuntime: true });
            }
            this.render();
            this.onActiveChanged?.(target);
        } finally {
            this.busy = false;
        }
    }

    async openWorkshopFromDisk(dir, { silentMissing = false, reuseEmptyTab = true, allowSwitchDimension = false } = {}) {
        if (this.busy) return null;
        const existing = this.findTabByDir(dir);
        if (existing) {
            if (!allowSwitchDimension && (existing.dimension || 'coding') !== this.activeDimension) {
                logToConsole(`Cannot switch dimensions from Explorer — use the top Coding / GPU button.`, true);
                return null;
            }
            await this.switchTab(existing.id);
            return existing;
        }

        const ws = getWorkspaceState();
        this.busy = true;
        try {
            const cur = await this.captureActiveSnapshot();
            const canReuse = reuseEmptyTab && cur && !cur.dir && !cur.dirty &&
                this.canvas.worldCanvas.querySelectorAll('.bp-node').length === 0;

            const preMeta = splitSubfolderAndName(dir, ws.cacheDir);
            if (!allowSwitchDimension && !preMeta.isDebugCache && preMeta.dimension !== this.activeDimension) {
                logToConsole(`Only the top Coding / GPU button switches dimensions.`, true);
                return null;
            }

            this.getKbdNav()?.resetWorkspaceNav?.();
            clearPausedState();

            const loaded = await loadWorkspaceProject(this.canvas, {
                silentMissing,
                targetDir: dir,
                browseIfRelease: false
            });
            if (!loaded?.ok) return null;

            const resolvedDir = normalizePath(loaded.dir || dir);
            const meta = splitSubfolderAndName(resolvedDir, ws.cacheDir);
            const dim = meta.isDebugCache ? this.activeDimension : meta.dimension;
            const bundle = await serializeCanvasToFlowFiles(this.canvas);
            const sig = structuralSignature(bundle);

            if (canReuse && cur && (cur.dimension || 'coding') === dim) {
                cur.title = meta.title;
                cur.dir = resolvedDir;
                cur.subfolder = meta.subfolder;
                cur.dimension = dim;
                cur.isDebugCache = meta.isDebugCache;
                cur.dirty = false;
                cur.savedSig = sig;
                cur.snapshot = bundle;
                this.render();
                this.onActiveChanged?.(cur);
                return cur;
            }

            const tab = {
                id: `tab_${Date.now()}_${++this.seq}`,
                title: meta.title,
                dir: resolvedDir,
                subfolder: meta.subfolder,
                dimension: dim,
                isDebugCache: meta.isDebugCache,
                dirty: false,
                savedSig: sig,
                snapshot: bundle
            };
            this.tabs.push(tab);
            if (allowSwitchDimension && this.activeDimension !== dim) {
                this.activeDimension = dim;
                this.onDimensionChanged?.(dim);
            }
            this.activeTabId = tab.id;
            this.lastActiveByDim[dim] = tab.id;
            const firstNode = this.canvas.worldCanvas.querySelector('.bp-node');
            if (firstNode) this.getKbdNav()?.selectNode(firstNode);
            this.render();
            this.onActiveChanged?.(tab);
            return tab;
        } finally {
            this.busy = false;
        }
    }

    async openPromptWorkshop(canvas) {
        const res = await loadWorkspaceProject(canvas, { silentMissing: false, browseIfRelease: true });
        if (!res?.ok) return null;
        const existing = this.findTabByDir(res.dir);
        if (existing && existing.id !== this.activeTabId) {
            // Re-sync existing tab with loaded state and remove duplicate if needed
            const ws = getWorkspaceState();
            const meta = splitSubfolderAndName(res.dir, ws.cacheDir);
            const bundle = await serializeCanvasToFlowFiles(this.canvas);
            existing.snapshot = bundle;
            existing.savedSig = structuralSignature(bundle);
            existing.dirty = false;
            existing.title = meta.title;
            existing.subfolder = meta.subfolder;
            this.activeTabId = existing.id;
            this.render();
            this.onActiveChanged?.(existing);
            return existing;
        }
        const cur = this.getActiveTab();
        const ws = getWorkspaceState();
        const meta = splitSubfolderAndName(res.dir, ws.cacheDir);
        const dim = meta.isDebugCache ? this.activeDimension : meta.dimension;
        if (dim !== this.activeDimension) {
            logToConsole(`Opened ${dim.toUpperCase()} workshop kept under ${dim.toUpperCase()} dimension — switch via top button to view it.`);
        }
        const bundle = await serializeCanvasToFlowFiles(this.canvas, { dimension: dim });
        if (cur && !cur.dir && !cur.dirty && (cur.dimension || this.activeDimension) === dim) {
            cur.title = meta.title;
            cur.dir = normalizePath(res.dir);
            cur.subfolder = meta.subfolder;
            cur.dimension = dim;
            cur.isDebugCache = meta.isDebugCache;
            cur.dirty = false;
            cur.savedSig = structuralSignature(bundle);
            cur.snapshot = bundle;
            this.render();
            this.onActiveChanged?.(cur);
            return cur;
        }
        const tab = {
            id: `tab_${Date.now()}_${++this.seq}`,
            title: meta.title,
            dir: normalizePath(res.dir),
            subfolder: meta.subfolder,
            dimension: dim,
            isDebugCache: meta.isDebugCache,
            dirty: false,
            savedSig: structuralSignature(bundle),
            snapshot: bundle
        };
        this.tabs.push(tab);
        this.activeTabId = tab.id;
        this.render();
        this.onActiveChanged?.(tab);
        return tab;
    }

    async closeTab(tabId) {
        if (this.busy) return;
        const idx = this.tabs.findIndex(t => t.id === tabId);
        if (idx < 0) return;
        const tab = this.tabs[idx];
        if (tab.id === this.activeTabId) {
            await this.captureActiveSnapshot();
        }
        if (tab.dirty) {
            const ok = await showConfirmDialog({
                title: 'Close Workspace Tab',
                message: `Workspace "${tab.title}" has unsaved changes. Close anyway?`,
                confirmLabel: 'Close',
                danger: true
            });
            if (!ok) return;
        }

        const wasActive = tab.id === this.activeTabId;
        const closedDim = tab.dimension || this.activeDimension;
        this.tabs.splice(idx, 1);

        const remainingSameDim = this.getTabsForDimension(closedDim);
        if (remainingSameDim.length === 0) {
            await this.createNewTab({
                promptName: false,
                title: closedDim === 'gpu' ? 'GPU 1' : 'Workspace 1',
                dimension: closedDim
            });
            return;
        }

        if (wasActive) {
            const nextTab = remainingSameDim[remainingSameDim.length - 1];
            await this.switchTab(nextTab.id);
        } else {
            this.render();
        }
    }

    async saveActiveTab({ forceBrowse = false, explicitDir = '' } = {}) {
        const cur = this.getActiveTab();
        if (!cur) return null;
        const dim = cur.dimension || this.activeDimension || 'coding';
        let fallbackSpaceDir = '';
        if (!forceBrowse && !explicitDir && !cur.dir && !cur.plannedDir && !cur.isDebugCache) {
            const safeFolder = sanitizeFolderNameClient(cur.title) || 'Workspace';
            const spaceRoot = getSpaceRootDir();
            if (spaceRoot) fallbackSpaceDir = `${spaceRoot}/${dim}/${safeFolder}`;
        }
        const targetSaveDir = forceBrowse ? '' : (explicitDir || cur.dir || cur.plannedDir || fallbackSpaceDir || '');
        const res = await saveWorkspaceProject(this.canvas, {
            forceBrowse,
            targetDir: targetSaveDir,
            dimension: dim
        });
        if (!res?.ok) return res;

        const ws = getWorkspaceState();
        const savedDir = normalizePath(res.dir);
        const meta = splitSubfolderAndName(savedDir, ws.cacheDir);
        const resolvedDim = meta.isDebugCache ? (cur.dimension || this.activeDimension) : meta.dimension;
        const bundle = await serializeCanvasToFlowFiles(this.canvas, { dimension: resolvedDim });
        cur.dir = savedDir;
        cur.plannedDir = '';
        if (!meta.isDebugCache || cur.isDebugCache) {
            cur.title = meta.title;
        }
        cur.subfolder = meta.subfolder;
        cur.dimension = resolvedDim;
        cur.isDebugCache = meta.isDebugCache;
        cur.dirty = false;
        cur.savedSig = structuralSignature(bundle);
        cur.snapshot = bundle;
        this.render();
        this.onActiveChanged?.(cur);
        this.onSaved?.(cur);
        return res;
    }

    async saveAllTabs() {
        await this.captureActiveSnapshot();
        const ws = getWorkspaceState();
        let savedCount = 0;
        for (const tab of this.tabs) {
            const tabDim = tab.dimension || 'coding';
            const targetDir = tab.dir || tab.plannedDir || ((ws.mode === 'debug' && tab.isDebugCache && tabDim === 'coding') ? ws.cacheDir : '');
            if (!targetDir) continue;
            const bundle = tab.id === this.activeTabId
                ? await serializeCanvasToFlowFiles(this.canvas, { dimension: tabDim })
                : tab.snapshot;
            if (!bundle) continue;
            const res = await saveWorkspaceBundleToDir(bundle, {
                mode: targetDir === ws.cacheDir ? 'debug' : 'release',
                targetDir
            });
            if (res?.ok) {
                tab.dir = normalizePath(res.dir);
                tab.plannedDir = '';
                tab.dirty = false;
                tab.savedSig = structuralSignature(bundle);
                savedCount++;
            }
        }
        this.render();
        this.onSaved?.(this.getActiveTab());
        logToConsole(`Saved ${savedCount} open workspace tab(s).`);
        return savedCount;
    }

    async reloadTabIfOpen(dir) {
        const match = this.findTabByDir(dir);
        if (!match) return false;
        if (match.id === this.activeTabId) {
            const loaded = await loadWorkspaceProject(this.canvas, { targetDir: dir, browseIfRelease: false });
            if (loaded?.ok) {
                const bundle = await serializeCanvasToFlowFiles(this.canvas, {
                    dimension: match.dimension || this.activeDimension || 'coding'
                });
                match.snapshot = bundle;
                match.savedSig = structuralSignature(bundle);
                match.dirty = false;
                this.render();
                this.onActiveChanged?.(match);
                return true;
            }
        } else {
            // Clear stale cached snapshot and reload on disk lazily via openWorkshopFromDisk
            await this.openWorkshopFromDisk(dir, { silentMissing: false, reuseEmptyTab: false });
            return true;
        }
        return false;
    }

    async applyLiveUpdateFromDisk(updateObj) {
        if (!updateObj?.dir || this.busy) return false;
        const match = this.findTabByDir(updateObj.dir);
        if (!match) return false;

        const defs = updateObj.definitions || '';
        const graph = updateObj.graph || '';
        const layout = updateObj.layout || '';

        if (match.id === this.activeTabId) {
            this.busy = true;
            try {
                this.getKbdNav()?.resetWorkspaceNav?.();
                clearPausedState();
                await clearAndReconstructFromFlowFiles({ definitions: defs, graph, layout }, this.canvas, { resetRuntime: true });
                const bundle = await serializeCanvasToFlowFiles(this.canvas, {
                    dimension: match.dimension || this.activeDimension || 'coding'
                });
                match.snapshot = bundle;
                match.savedSig = structuralSignature(bundle);
                match.dirty = false;
                const firstNode = this.canvas.worldCanvas.querySelector('.bp-node');
                if (firstNode) this.getKbdNav()?.selectNode(firstNode);
                this.render();
                this.onActiveChanged?.(match);
                return true;
            } finally {
                this.busy = false;
            }
        } else {
            const nextSnap = {
                defs,
                graph,
                layout,
                nodesCount: (graph.match(/^@node\s+/gm) || []).length,
                wiresCount: 0
            };
            match.snapshot = nextSnap;
            match.savedSig = structuralSignature(nextSnap);
            match.dirty = false;
            this.render();
            return true;
        }
    }

    renameOpenTabByDir(oldDir, newDir, newName) {
        const cleanOld = normalizePath(oldDir).toLowerCase();
        const cleanNew = normalizePath(newDir);
        const ws = getWorkspaceState();
        for (const tab of this.tabs) {
            const curDir = normalizePath(tab.dir);
            if (curDir.toLowerCase() === cleanOld) {
                tab.dir = cleanNew;
                const meta = splitSubfolderAndName(cleanNew, ws.cacheDir);
                tab.title = newName || meta.title;
                tab.subfolder = meta.subfolder;
            } else if (curDir.toLowerCase().startsWith(`${cleanOld}/`)) {
                const rel = curDir.slice(cleanOld.length);
                tab.dir = `${cleanNew}${rel}`;
                const meta = splitSubfolderAndName(tab.dir, ws.cacheDir);
                tab.title = meta.title;
                tab.subfolder = meta.subfolder;
            }
        }
        this.render();
        this.onActiveChanged?.(this.getActiveTab());
    }

    render() {
        if (!this.tabStrip) return;
        this.tabStrip.innerHTML = '';

        const visibleTabs = this.getTabsForDimension(this.activeDimension);
        for (const tab of visibleTabs) {
            const el = document.createElement('div');
            el.className = `ws-tab${tab.id === this.activeTabId ? ' active' : ''}${tab.dirty ? ' is-dirty' : ''}`;
            el.title = tab.dir
                ? `${tab.title} — ${tab.dir}`
                : (tab.plannedDir ? `${tab.title} (Not saved yet — will save to ${tab.plannedDir})` : `${tab.title} (Unsaved in memory)`);

            const iconSpan = document.createElement('span');
            iconSpan.className = 'ws-tab-icon';
            iconSpan.textContent = tab.isDebugCache ? '⚙' : (tab.dir ? '📁' : '◇');

            const labelWrap = document.createElement('span');
            labelWrap.className = 'ws-tab-label';
            labelWrap.textContent = tab.title;

            el.append(iconSpan, labelWrap);

            if (tab.subfolder) {
                const subBadge = document.createElement('span');
                subBadge.className = 'ws-tab-sub';
                subBadge.textContent = tab.subfolder;
                el.appendChild(subBadge);
            }

            if (tab.dirty) {
                const dot = document.createElement('span');
                dot.className = 'ws-tab-dirty';
                dot.textContent = '●';
                dot.title = 'Unsaved changes';
                el.appendChild(dot);
            }

            const closeBtn = document.createElement('button');
            closeBtn.type = 'button';
            closeBtn.className = 'ws-tab-close';
            closeBtn.textContent = '×';
            closeBtn.title = 'Close Tab';
            closeBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                this.closeTab(tab.id);
            });
            el.appendChild(closeBtn);

            el.addEventListener('click', () => this.switchTab(tab.id));
            el.addEventListener('auxclick', (e) => {
                if (e.button === 1) {
                    e.preventDefault();
                    this.closeTab(tab.id);
                }
            });
            labelWrap.addEventListener('dblclick', async (e) => {
                if (tab.dir) return; // On-disk workshop folders rename via Explorer
                e.stopPropagation();
                const next = await showPromptDialog({
                    title: 'Rename Workspace Tab',
                    label: 'Tab Title',
                    value: tab.title
                });
                if (next && next.trim()) {
                    tab.title = next.trim();
                    this.render();
                }
            });

            this.tabStrip.appendChild(el);
        }
    }
}
