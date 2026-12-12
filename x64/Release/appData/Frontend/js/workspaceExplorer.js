import { logToConsole } from './consoleDock.js';
import { showPromptDialog } from './uiDialogs.js';
import {
    browseMasterFolder,
    clearAndReconstructFromFlowFiles,
    readFlowFile,
    renameWorkspaceFolder,
    scanMasterWorkspaces,
    serializeCanvasToFlowFiles,
    writeFlowFile
} from './workspaceIO.js';

const FLOW_FILES = ['definitions.flow', 'graph.flow', 'layout.flow'];

function normPath(p) {
    return String(p || '').trim().replace(/\\/g, '/').replace(/\/+$/, '');
}

export class FlowFileEditorModal {
    constructor({ canvas, tabManager, onSaved = null }) {
        this.canvas = canvas;
        this.tabManager = tabManager;
        this.onSaved = onSaved;

        this.dir = '';
        this.title = '';
        this.activeFile = 'definitions.flow';
        this.buffers = {
            'definitions.flow': '',
            'graph.flow': '',
            'layout.flow': ''
        };
        this.dirtyFiles = new Set();

        this.overlay = this.buildDom();
        document.body.appendChild(this.overlay);
    }

    buildDom() {
        const overlay = document.createElement('div');
        overlay.className = 'flow-file-editor-overlay hidden';

        const card = document.createElement('div');
        card.className = 'flow-file-editor-card';

        const hdr = document.createElement('div');
        hdr.className = 'flow-file-editor-header';
        hdr.innerHTML = `
            <div class="flow-file-editor-title-wrap">
                <span class="flow-file-editor-badge">.FLOW</span>
                <span class="flow-file-editor-title" id="ffeTitle">Workshop</span>
                <span class="flow-file-editor-path" id="ffePath"></span>
            </div>
            <div class="flow-file-editor-actions">
                <button type="button" class="ffe-btn" id="ffeRefreshBtn" title="Reload current view from canvas or disk">↻ Refresh</button>
                <button type="button" class="ffe-btn is-accent" id="ffeSaveApplyBtn" title="Save & Apply changes to Canvas">Save &amp; Apply</button>
                <button type="button" class="ffe-close" id="ffeCloseBtn" title="Close (Esc)">×</button>
            </div>
        `;

        const tabsRow = document.createElement('div');
        tabsRow.className = 'flow-file-editor-tabs';
        for (const fn of FLOW_FILES) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'ffe-file-tab';
            btn.dataset.file = fn;
            btn.textContent = fn;
            btn.addEventListener('click', () => this.selectFile(fn));
            tabsRow.appendChild(btn);
        }

        const ta = document.createElement('textarea');
        ta.className = 'ffe-textarea';
        ta.spellcheck = false;
        ta.addEventListener('input', () => {
            this.buffers[this.activeFile] = ta.value;
            this.dirtyFiles.add(this.activeFile);
            this.updateStatus();
        });

        const footer = document.createElement('div');
        footer.className = 'flow-file-editor-footer';
        footer.innerHTML = `
            <span id="ffeMetaStats">0 lines</span>
            <span id="ffeSaveStatus" class="ffe-status"></span>
        `;

        card.append(hdr, tabsRow, ta, footer);
        overlay.appendChild(card);

        this.titleEl = hdr.querySelector('#ffeTitle');
        this.pathEl = hdr.querySelector('#ffePath');
        this.saveApplyBtn = hdr.querySelector('#ffeSaveApplyBtn');
        this.statsEl = footer.querySelector('#ffeMetaStats');
        this.statusEl = footer.querySelector('#ffeSaveStatus');
        this.tabsRow = tabsRow;
        this.textarea = ta;

        hdr.querySelector('#ffeCloseBtn').addEventListener('click', () => this.close());
        hdr.querySelector('#ffeRefreshBtn').addEventListener('click', () => this.reloadCurrentSource());
        this.saveApplyBtn.addEventListener('click', () => this.saveAndApply());

        overlay.addEventListener('mousedown', (e) => {
            if (e.target === overlay) this.close();
        });

        window.addEventListener('keydown', (e) => {
            if (overlay.classList.contains('hidden')) return;
            if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                this.close();
            } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 's') {
                e.preventDefault();
                e.stopPropagation();
                this.saveAndApply();
            }
        }, true);

        return overlay;
    }

    async openForActiveTab(initialFile = 'definitions.flow') {
        const activeTab = this.tabManager?.getActiveTab();
        this.dir = activeTab?.dir || '';
        this.title = activeTab?.title || 'Active Workshop';
        this.dirtyFiles.clear();

        if (this.dir) {
            await this.loadAllFromDisk();
        } else {
            await this.loadFromLiveCanvas();
        }

        this.overlay.classList.remove('hidden');
        this.selectFile(FLOW_FILES.includes(initialFile) ? initialFile : 'definitions.flow');
    }

    async loadAllFromDisk() {
        for (const fn of FLOW_FILES) {
            try {
                const res = await readFlowFile(this.dir, fn);
                this.buffers[fn] = res?.ok ? (res.content || '') : '';
            } catch (_) {
                this.buffers[fn] = '';
            }
        }
    }

    async loadFromLiveCanvas() {
        const bundle = await serializeCanvasToFlowFiles(this.canvas);
        this.buffers['definitions.flow'] = bundle.defs || '';
        this.buffers['graph.flow'] = bundle.graph || '';
        this.buffers['layout.flow'] = bundle.layout || '';
    }

    async reloadCurrentSource() {
        this.dirtyFiles.clear();
        if (this.dir) await this.loadAllFromDisk();
        else await this.loadFromLiveCanvas();
        this.selectFile(this.activeFile);
        this.statusEl.textContent = 'Reloaded';
    }

    selectFile(fileName) {
        if (!FLOW_FILES.includes(fileName)) return;
        this.activeFile = fileName;
        this.titleEl.textContent = this.title;
        this.pathEl.textContent = this.dir || '(Unsaved in memory — press Ctrl+Shift+S to save)';
        this.saveApplyBtn.textContent = this.dir ? 'Save to Disk & Apply' : 'Apply to Canvas';

        this.tabsRow.querySelectorAll('.ffe-file-tab').forEach(btn => {
            const fn = btn.dataset.file;
            btn.classList.toggle('active', fn === fileName);
            btn.textContent = this.dirtyFiles.has(fn) ? `${fn} ●` : fn;
        });

        this.textarea.value = this.buffers[fileName] ?? '';
        this.updateStatus();
        requestAnimationFrame(() => this.textarea.focus());
    }

    updateStatus() {
        const txt = this.buffers[this.activeFile] ?? '';
        const lines = txt ? txt.split('\n').length : 0;
        this.statsEl.textContent = `${lines} lines • ${txt.length} chars`;
        this.tabsRow.querySelectorAll('.ffe-file-tab').forEach(btn => {
            const fn = btn.dataset.file;
            btn.textContent = this.dirtyFiles.has(fn) ? `${fn} ●` : fn;
        });
        this.statusEl.textContent = this.dirtyFiles.size > 0 ? 'Modified' : '';
    }

    async saveAndApply() {
        this.buffers[this.activeFile] = this.textarea.value;

        if (this.dir) {
            for (const fn of FLOW_FILES) {
                const res = await writeFlowFile(this.dir, fn, this.buffers[fn] ?? '');
                if (!res?.ok) {
                    this.statusEl.textContent = `Save failed (${fn})`;
                    logToConsole(`Failed saving ${fn}: ${res?.error || 'Error'}`, true);
                    return;
                }
            }
            this.dirtyFiles.clear();
            this.updateStatus();
            this.statusEl.textContent = '✓ Saved to disk';
            logToConsole(`Updated .flow files in ${this.dir}`);

            const openTab = this.tabManager?.findTabByDir(this.dir);
            if (openTab) {
                await this.tabManager.reloadTabIfOpen(this.dir);
            }
            this.onSaved?.();
            return;
        }

        // Unsaved in-memory tab: apply edited .flow text straight to active canvas!
        await clearAndReconstructFromFlowFiles({
            definitions: this.buffers['definitions.flow'] || '',
            graph: this.buffers['graph.flow'] || '',
            layout: this.buffers['layout.flow'] || ''
        }, this.canvas, { resetRuntime: true });
        this.dirtyFiles.clear();
        this.tabManager?.markActiveDirty();
        this.updateStatus();
        this.statusEl.textContent = '✓ Applied to active canvas';
        logToConsole('Applied edited .flow source directly to active workspace.');
    }

    close() {
        this.overlay.classList.add('hidden');
    }
}

// Left Workspace Explorer — displays ONLY workspaces (no .flow file tree)
export class WorkspaceExplorer {
    constructor({
        paneId = 'workspaceExplorerPane',
        toggleBtnId = 'btnToggleExplorer',
        tabManager,
        canvas
    }) {
        this.pane = document.getElementById(paneId);
        this.toggleBtn = document.getElementById(toggleBtnId);
        this.tabManager = tabManager;
        this.canvas = canvas;

        this.isOpen = true;
        this.filterText = '';
        this.treeData = null;
        this.activeDimension = 'coding';
        this.expandedSubfolders = new Set();

        this.buildUi();
        this.bindEvents();
    }

    setDimension(dim) {
        this.activeDimension = dim === 'gpu' ? 'gpu' : 'coding';
        if (this.titleEl) {
            this.titleEl.textContent = this.activeDimension === 'gpu' ? 'GPU WORKSPACES' : 'CODING WORKSPACES';
        }
        if (this.masterPathEl && this.treeData?.masterDir) {
            const root = normPath(this.treeData.masterDir);
            this.masterPathEl.textContent = `${root}/${this.activeDimension}`;
            this.masterPathEl.title = `${root}/${this.activeDimension}`;
        }
        this.renderTree();
    }

    buildUi() {
        if (!this.pane) return;
        this.pane.innerHTML = `
            <div class="wse-header">
                <span class="wse-title" id="wseTitle">CODING WORKSPACES</span>
                <div class="wse-header-btns">
                    <button type="button" class="wse-icon-btn" id="wseBtnNew" title="New Workshop (asks name, unsaved until Save)">+ New</button>
                    <button type="button" class="wse-icon-btn" id="wseBtnSpace" title="Choose Space Folder">📂</button>
                    <button type="button" class="wse-icon-btn" id="wseBtnRefresh" title="Refresh Workspaces">↻</button>
                </div>
            </div>
            <div class="wse-master-path" id="wseMasterPath" title="Space Folder">—</div>
            <div class="wse-filter-wrap">
                <input type="text" class="wse-filter-input" id="wseFilterInput" placeholder="Filter workshops...">
            </div>
            <div class="wse-tree" id="wseTree"></div>
        `;

        this.titleEl = this.pane.querySelector('#wseTitle');
        this.masterPathEl = this.pane.querySelector('#wseMasterPath');
        this.filterInput = this.pane.querySelector('#wseFilterInput');
        this.treeEl = this.pane.querySelector('#wseTree');
    }

    bindEvents() {
        this.toggleBtn?.addEventListener('click', () => this.toggle());
        this.pane?.querySelector('#wseBtnNew')?.addEventListener('click', () => {
            this.tabManager?.createNewTab({ promptName: true });
        });
        this.pane?.querySelector('#wseBtnSpace')?.addEventListener('click', () => this.pickSpaceFolder());
        this.pane?.querySelector('#wseBtnRefresh')?.addEventListener('click', () => this.refresh());
        this.filterInput?.addEventListener('input', () => {
            this.filterText = this.filterInput.value.trim().toLowerCase();
            this.renderTree();
        });
    }

    setOpen(open) {
        this.isOpen = Boolean(open);
        this.pane?.classList.toggle('hidden', !this.isOpen);
        this.toggleBtn?.classList.toggle('active', this.isOpen);
        requestAnimationFrame(() => this.canvas?.updateWires());
    }

    toggle() {
        this.setOpen(!this.isOpen);
        if (this.isOpen) this.refresh();
    }

    async pickSpaceFolder() {
        const picked = await browseMasterFolder();
        if (picked) {
            await this.refresh(picked);
            logToConsole(`Space folder set to: ${picked}`);
        }
    }

    async promptRenameFolder(dir, currentName) {
        const nextName = await showPromptDialog({
            title: 'Rename Workshop',
            label: 'New Name',
            value: currentName
        });
        if (!nextName || !nextName.trim() || nextName.trim() === currentName) return;
        const res = await renameWorkspaceFolder(dir, nextName.trim());
        if (res?.ok) {
            this.tabManager?.renameOpenTabByDir(res.oldDir, res.newDir, res.newName);
            await this.refresh();
            logToConsole(`Renamed "${currentName}" -> "${res.newName}"`);
        } else {
            logToConsole(`Rename failed: ${res?.error || 'Error'}`, true);
        }
    }

    async refresh(overrideMaster = '') {
        try {
            const data = await scanMasterWorkspaces(overrideMaster);
            if (data?.ok) {
                this.treeData = data;
                if (this.masterPathEl) {
                    const root = normPath(data.masterDir || 'Space');
                    this.masterPathEl.textContent = `${root}/${this.activeDimension}`;
                    this.masterPathEl.title = `${root}/${this.activeDimension}`;
                }
                if (this.expandedSubfolders.size === 0 && Array.isArray(data.subfolders) && data.subfolders.length > 0) {
                    this.expandedSubfolders.add(data.subfolders[0].dir);
                }
                this.renderTree();
            }
        } catch (err) {
            console.warn('Workspace Explorer refresh error:', err);
        }
    }

    renderWorkshopRow(ws) {
        const openTab = this.tabManager?.findTabByDir(ws.dir);
        const activeTab = this.tabManager?.getActiveTab();
        const isActive = activeTab && normPath(activeTab.dir).toLowerCase() === normPath(ws.dir).toLowerCase();

        const row = document.createElement('div');
        row.className = `wse-row wse-ws-row${isActive ? ' is-active' : ''}${openTab ? ' is-open' : ''}`;
        row.title = ws.dir;

        const icon = document.createElement('span');
        icon.className = 'wse-node-icon';
        icon.textContent = ws.name === 'Debug Cache' ? '⚙' : '📦';

        const label = document.createElement('span');
        label.className = 'wse-node-name';
        label.textContent = ws.name;

        const stats = document.createElement('span');
        stats.className = 'wse-node-stats';
        stats.textContent = ws.exists ? `${ws.nodeCount}n·${ws.wireCount}w` : 'empty';

        row.append(icon, label, stats);

        if (ws.name !== 'Debug Cache') {
            const actions = document.createElement('div');
            actions.className = 'wse-row-actions';
            const renBtn = document.createElement('button');
            renBtn.type = 'button';
            renBtn.className = 'wse-mini-btn';
            renBtn.textContent = '✎';
            renBtn.title = 'Rename';
            renBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                this.promptRenameFolder(ws.dir, ws.name);
            });
            actions.appendChild(renBtn);
            row.appendChild(actions);
        }

        row.addEventListener('click', async () => {
            if (ws.dimension && ws.dimension !== this.activeDimension) {
                logToConsole(`Cannot open ${ws.dimension.toUpperCase()} workshop from ${this.activeDimension.toUpperCase()} view — use the top Coding / GPU button to switch.`, true);
                return;
            }
            await this.tabManager?.openWorkshopFromDisk(ws.dir, { silentMissing: false });
            this.renderTree();
        });
        return row;
    }

    renderTree() {
        if (!this.treeEl) return;
        this.treeEl.innerHTML = '';

        const data = this.treeData;
        if (!data) {
            this.treeEl.innerHTML = '<div class="wse-empty">Loading workspaces...</div>';
            return;
        }

        const q = this.filterText;
        const dim = this.activeDimension === 'gpu' ? 'gpu' : 'coding';
        let shownCount = 0;

        const matchesActiveDim = (w) => {
            const wDim = (w?.dimension || '').toLowerCase();
            if (wDim) return wDim === dim;
            return dim === 'coding';
        };

        // Show workshops belonging strictly to the active dimension (`Space/coding` OR `Space/gpu`)
        const dimSubfolder = (data.subfolders || []).find(
            sub => String(sub.name || '').toLowerCase() === dim
        );
        const dimWorkshops = (dimSubfolder?.workshops || []).filter(
            w => matchesActiveDim(w) && (!q || w.name.toLowerCase().includes(q))
        );
        if (dimWorkshops.length > 0) {
            const secDim = document.createElement('div');
            secDim.className = 'wse-section-label';
            secDim.textContent = dim === 'gpu' ? 'GPU WORKSHOPS' : 'CODING WORKSHOPS';
            this.treeEl.appendChild(secDim);
            for (const ws of dimWorkshops) {
                shownCount++;
                this.treeEl.appendChild(this.renderWorkshopRow(ws));
            }
        }

        // Legacy direct workshops (outside coding/gpu) remain visible only in matching dimension
        const matchingDirect = dim === 'coding'
            ? (data.directWorkshops || []).filter(w => matchesActiveDim(w) && (!q || w.name.toLowerCase().includes(q)))
            : [];
        if (matchingDirect.length > 0) {
            const secDirect = document.createElement('div');
            secDirect.className = 'wse-section-label';
            secDirect.textContent = 'OTHER WORKSHOPS';
            this.treeEl.appendChild(secDirect);
            for (const ws of matchingDirect) {
                shownCount++;
                this.treeEl.appendChild(this.renderWorkshopRow(ws));
            }
        }

        // Additional custom subfolders inside Space (excluding the sibling dimension folder)
        const subfolders = (data.subfolders || []).filter(sub => {
            const sName = String(sub.name || '').toLowerCase();
            if (sName === 'coding' || sName === 'gpu') return false;
            if (dim !== 'coding') return false;
            const subMatches = !q || sub.name.toLowerCase().includes(q);
            const hasMatchingWs = (sub.workshops || []).some(w => matchesActiveDim(w) && (!q || subMatches || w.name.toLowerCase().includes(q)));
            return (sub.workshops || []).some(matchesActiveDim) && (!q || subMatches || hasMatchingWs);
        });

        if (subfolders.length > 0) {
            const secSubs = document.createElement('div');
            secSubs.className = 'wse-section-label';
            secSubs.textContent = 'GROUPS';
            this.treeEl.appendChild(secSubs);

            for (const sub of subfolders) {
                shownCount++;
                const subMatches = !q || sub.name.toLowerCase().includes(q);
                const matchingWorkshops = (sub.workshops || []).filter(
                    w => !q || subMatches || w.name.toLowerCase().includes(q)
                );
                const isSubOpen = q ? true : this.expandedSubfolders.has(sub.dir);

                const subBlock = document.createElement('div');
                subBlock.className = 'wse-sub-block';

                const subRow = document.createElement('div');
                subRow.className = 'wse-row wse-sub-row';
                subRow.title = sub.dir;

                const caret = document.createElement('span');
                caret.className = 'wse-caret';
                caret.textContent = isSubOpen ? '▾' : '▸';

                const sIcon = document.createElement('span');
                sIcon.className = 'wse-node-icon';
                sIcon.textContent = '📁';

                const sName = document.createElement('span');
                sName.className = 'wse-node-name';
                sName.textContent = sub.name;

                const sCount = document.createElement('span');
                sCount.className = 'wse-node-stats';
                sCount.textContent = `${matchingWorkshops.length}`;

                const actions = document.createElement('div');
                actions.className = 'wse-row-actions';
                const renSubBtn = document.createElement('button');
                renSubBtn.type = 'button';
                renSubBtn.className = 'wse-mini-btn';
                renSubBtn.textContent = '✎';
                renSubBtn.title = 'Rename Group';
                renSubBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    this.promptRenameFolder(sub.dir, sub.name);
                });
                actions.appendChild(renSubBtn);

                subRow.append(caret, sIcon, sName, sCount, actions);
                subRow.addEventListener('click', () => {
                    if (this.expandedSubfolders.has(sub.dir)) this.expandedSubfolders.delete(sub.dir);
                    else this.expandedSubfolders.add(sub.dir);
                    this.renderTree();
                });
                subBlock.appendChild(subRow);

                if (isSubOpen) {
                    const wsList = document.createElement('div');
                    wsList.className = 'wse-ws-children';
                    for (const ws of matchingWorkshops) {
                        wsList.appendChild(this.renderWorkshopRow(ws));
                    }
                    subBlock.appendChild(wsList);
                }

                this.treeEl.appendChild(subBlock);
            }
        }

        // Debug Cache belongs to Coding view unless absent
        if (dim === 'coding' && data.cacheWorkshop?.exists && (!q || 'debug cache'.includes(q))) {
            shownCount++;
            const sec = document.createElement('div');
            sec.className = 'wse-section-label';
            sec.textContent = 'DEBUG CACHE';
            this.treeEl.appendChild(sec);
            this.treeEl.appendChild(this.renderWorkshopRow(data.cacheWorkshop));
        }

        if (shownCount === 0) {
            const emp = document.createElement('div');
            emp.className = 'wse-empty';
            emp.textContent = q
                ? 'No matching workshops.'
                : `No saved ${dim === 'gpu' ? 'GPU' : 'Coding'} workshops in Space/${dim} yet. Click + New and save with Ctrl+Shift+S.`;
            this.treeEl.appendChild(emp);
        }
    }
}
