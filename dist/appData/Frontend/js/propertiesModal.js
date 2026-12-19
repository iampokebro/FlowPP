import {
    browseNativePath,
    filterAstByLoadedLibs,
    getFullAstCache,
    getProjectConfig,
    getWarmupProgress,
    resetAllBuiltinsInBackend,
    runLoadAndRegisterPipeline,
    saveProjectConfig,
    scanProjectDirectory,
    subscribeProjectConfig,
    subscribeWarmupProgress,
    syncProjectConfigToBackend,
    unloadHeaderFromBackend
} from './projectRegistry.js';

function escapeHtml(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

export class ProjectPropertiesModal {
    constructor({ onApplied }) {
        this.onApplied = onApplied;
        this.activeTab = 'sfunc'; // 'sfunc' | 'builtin' | 'project'
        this.builtinScopeMode = 'global'; // 'local' | 'global'
        this.draft = getProjectConfig();
        this.scannedFolder = { dir: '', headers: [], libs: [] };
        this.initDom();

        subscribeWarmupProgress((prog) => {
            this.updateProgressIndicators(prog);
        });

        subscribeProjectConfig((cfg) => {
            if (!this.overlay || this.overlay.classList.contains('hidden')) return;
            this.draft.builtinLibs = cfg.builtinLibs;
            this.draft.loadedBuiltinLibs = cfg.loadedBuiltinLibs;
            if (this.activeTab === 'builtin') {
                const activeEl = document.activeElement;
                if (!activeEl || activeEl.id !== 'prefBuiltinInput') {
                    this.renderTab();
                }
            }
        });
    }

    updateProgressIndicators(prog) {
        const secs = (prog.elapsedMs / 1000).toFixed(1);
        const eta = prog.etaMs > 200 ? ` • ~${(prog.etaMs / 1000).toFixed(1)}s left` : '';
        const text = prog.active
            ? `${prog.message} (${secs}s)`
            : (prog.phase === 'done'
                ? (prog.message || `✓ AST Ready • ${secs}s`)
                : (prog.message || ''));

        const pill = document.getElementById('prefModalProgressPill');
        const spinner = document.getElementById('prefModalSpinner');
        const pillText = document.getElementById('prefModalProgressText');
        if (pill && spinner && pillText) {
            if (prog.phase === 'idle' || !text) {
                pill.classList.add('hidden');
            } else {
                pill.classList.remove('hidden', 'is-done', 'is-error');
                spinner.classList.toggle('hidden', !prog.active);
                if (prog.phase === 'done') pill.classList.add('is-done');
                if (prog.phase === 'error') pill.classList.add('is-error');
                pillText.textContent = text;
            }
        }

        const badge = document.getElementById('prefWarmupBadge');
        if (badge) {
            badge.textContent = text || '';
            badge.style.color = prog.active ? '#fbbf24' : (prog.phase === 'error' ? '#f87171' : '#4ade80');
        }
    }

    initDom() {
        let overlay = document.getElementById('projectPropsOverlay');
        if (!overlay) {
            overlay = document.createElement('div');
            overlay.id = 'projectPropsOverlay';
            overlay.className = 'lspace-overlay hidden';
            overlay.innerHTML = `
                <div class="pref-modal" role="dialog" aria-modal="true">
                    <div class="pref-header">
                        <span class="pref-title">Project Preferences — Flow++</span>
                        <div class="lib-progress-pill hidden" id="prefModalProgressPill" title="ManagerBase Global Registration Status">
                            <span class="flow-spinner hidden" id="prefModalSpinner"></span>
                            <span class="lib-progress-text" id="prefModalProgressText"></span>
                        </div>
                        <button type="button" class="lspace-close" id="prefCloseBtn" title="Close">×</button>
                    </div>
                    <div class="pref-body">
                        <aside class="pref-sidebar">
                            <button type="button" class="pref-nav-btn active" data-tab="sfunc">sFunc Includes</button>
                            <button type="button" class="pref-nav-btn" data-tab="builtin">Built-in Libs</button>
                            <button type="button" class="pref-nav-btn" data-tab="project">Project Folder</button>
                            <button type="button" class="pref-nav-btn" data-tab="runtime">Runtime &amp; GPU</button>
                        </aside>
                        <section class="pref-content" id="prefContentArea"></section>
                    </div>
                    <div class="pref-footer">
                        <span class="pref-status" id="prefStatusText">Ready.</span>
                        <div class="pref-footer-btns">
                            <button type="button" class="pref-btn-secondary" id="prefCloseFooterBtn">Close</button>
                            <button type="button" class="pref-btn-secondary" id="prefSaveBtn" title="Save settings without closing or restarting warmup">Save</button>
                            <button type="button" class="btn-add" id="prefApplyBtn" title="Apply config &amp; load pending libs without closing">Apply</button>
                        </div>
                    </div>
                </div>
            `;
            document.body.appendChild(overlay);
        }

        this.overlay = overlay;
        this.contentArea = document.getElementById('prefContentArea');
        this.statusText = document.getElementById('prefStatusText');
        this.saveBtn = document.getElementById('prefSaveBtn');
        this.applyBtn = document.getElementById('prefApplyBtn');
        this.navBtns = Array.from(overlay.querySelectorAll('.pref-nav-btn'));

        this.navBtns.forEach(btn => {
            btn.addEventListener('click', () => {
                this.commitPendingInputs();
                this.activeTab = btn.dataset.tab;
                this.navBtns.forEach(b => b.classList.toggle('active', b === btn));
                this.renderTab();
            });
        });

        overlay.querySelector('#prefCloseBtn').addEventListener('click', () => this.close());
        overlay.querySelector('#prefCloseFooterBtn').addEventListener('click', () => this.close());
        overlay.addEventListener('mousedown', (e) => {
            if (e.target === overlay) this.close();
        });
        this.saveBtn.addEventListener('click', () => this.saveOnly());
        this.applyBtn.addEventListener('click', () => this.apply());

        window.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && !this.overlay.classList.contains('hidden')) {
                e.preventDefault();
                this.close();
            }
        });
    }

    open(initialTab = 'sfunc') {
        this.draft = getProjectConfig();
        this.activeTab = initialTab;
        this.navBtns.forEach(b => b.classList.toggle('active', b.dataset.tab === this.activeTab));
        this.statusText.style.color = '#94a3b8';
        this.statusText.textContent = 'Ready.';
        this.renderTab();
        this.overlay.classList.remove('hidden');
        if (this.draft.projectDir && this.scannedFolder.dir !== this.draft.projectDir) {
            scanProjectDirectory(this.draft.projectDir).then(res => {
                this.scannedFolder = res;
                if (this.activeTab === 'project') this.renderTab();
            });
        }
    }

    commitPendingInputs() {
        const sfuncInp = document.getElementById('prefSFuncIncInput');
        if (sfuncInp && sfuncInp.value.trim()) {
            String(sfuncInp.value).split(/[,;\n]/).map(s => s.trim()).filter(Boolean).forEach(p => {
                if (!this.draft.sfuncIncludes.includes(p)) this.draft.sfuncIncludes.push(p);
            });
            sfuncInp.value = '';
        }
        const linkInp = document.getElementById('prefLinkerLibInput');
        if (linkInp && linkInp.value.trim()) {
            const p = linkInp.value.trim();
            if (!this.draft.linkerLibs.includes(p)) this.draft.linkerLibs.push(p);
            linkInp.value = '';
        }
        const biInp = document.getElementById('prefBuiltinInput');
        if (biInp && biInp.value.trim()) {
            const scope = this.builtinScopeMode;
            String(biInp.value).split(/[,;\n]/).map(s => s.trim()).filter(Boolean).forEach(p => {
                const clean = p.replace(/\\/g, '/');
                if (!this.draft.builtinLibs.some(b => b.path === clean && b.scope === scope)
                    && !this.draft.loadedBuiltinLibs.some(b => b.path === clean && b.scope === scope)) {
                    this.draft.builtinLibs.push({ path: clean, scope });
                }
            });
            biInp.value = '';
        }
        const projInp = document.getElementById('prefProjDirInput');
        if (projInp) {
            this.draft.projectDir = projInp.value.trim();
        }
        const pauseChk = document.getElementById('prefPauseOnExitCheck');
        if (pauseChk) {
            this.draft.pauseOnExit = Boolean(pauseChk.checked);
        }
        const autoResChk = document.getElementById('prefGpuAutoResizeCheck');
        if (autoResChk) {
            this.draft.gpuAutoResize = Boolean(autoResChk.checked);
        }
    }

    close() {
        this.overlay.classList.add('hidden');
    }

    renderStringListRows(items, listKey) {
        if (items.length === 0) {
            return `<div class="pref-empty">No entries added yet.</div>`;
        }
        return items.map((item, idx) => `
            <div class="pref-list-row">
                <span class="pref-list-path">${escapeHtml(item)}</span>
                <button type="button" class="lspace-var-del" data-remove-key="${listKey}" data-index="${idx}" title="Remove">×</button>
            </div>
        `).join('');
    }

    bindListRemoveHandlers() {
        this.contentArea.querySelectorAll('[data-remove-key]').forEach(btn => {
            btn.addEventListener('click', () => {
                const key = btn.dataset.removeKey;
                const idx = parseInt(btn.dataset.index, 10);
                if (Array.isArray(this.draft[key])) {
                    this.draft[key].splice(idx, 1);
                    this.renderTab();
                }
            });
        });
    }

    renderTab() {
        if (this.activeTab === 'sfunc') {
            this.contentArea.innerHTML = `
                <div class="pref-section-title">Global SmartFunction Includes</div>
                <p class="pref-help">Headers listed here are automatically <code>#include</code>d in every <strong>sFunc</strong> (e.g. <code>iostream.h</code>, <code>cmath</code>, or browsed files).</p>
                <div class="pref-input-row">
                    <input type="text" id="prefSFuncIncInput" placeholder="Type header (e.g. iostream.h, vector, C:/.../lib.h)...">
                    <button type="button" class="pref-btn-secondary" id="prefSFuncAddBtn">Add</button>
                    <button type="button" class="pref-btn-secondary" id="prefSFuncBrowseBtn">Browse File...</button>
                </div>
                <div class="pref-list">${this.renderStringListRows(this.draft.sfuncIncludes, 'sfuncIncludes')}</div>

                <div class="pref-section-title" style="margin-top:6px;">Linked Libraries (.a / .lib / .dll)</div>
                <div class="pref-input-row">
                    <input type="text" id="prefLinkerLibInput" placeholder="Static/DLL library path (e.g. libmylib.a)...">
                    <button type="button" class="pref-btn-secondary" id="prefLinkerAddBtn">Add</button>
                    <button type="button" class="pref-btn-secondary" id="prefLinkerBrowseBtn">Browse Lib...</button>
                </div>
                <div class="pref-list">${this.renderStringListRows(this.draft.linkerLibs, 'linkerLibs')}</div>
            `;
            const inp = document.getElementById('prefSFuncIncInput');
            const addInc = (val) => {
                String(val || '').split(/[,;\n]/).map(s => s.trim()).filter(Boolean).forEach(p => {
                    if (!this.draft.sfuncIncludes.includes(p)) this.draft.sfuncIncludes.push(p);
                });
                this.renderTab();
            };
            document.getElementById('prefSFuncAddBtn').addEventListener('click', () => addInc(inp.value));
            inp.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') { e.preventDefault(); addInc(inp.value); }
            });
            document.getElementById('prefSFuncBrowseBtn').addEventListener('click', async () => {
                const p = await browseNativePath('file');
                if (p) addInc(p);
                else inp.focus();
            });

            const linkInp = document.getElementById('prefLinkerLibInput');
            const addLib = (val) => {
                const p = String(val || '').trim();
                if (p && !this.draft.linkerLibs.includes(p)) this.draft.linkerLibs.push(p);
                this.renderTab();
            };
            document.getElementById('prefLinkerAddBtn').addEventListener('click', () => addLib(linkInp.value));
            document.getElementById('prefLinkerBrowseBtn').addEventListener('click', async () => {
                const p = await browseNativePath('file');
                if (p) addLib(p);
            });
            this.bindListRemoveHandlers();
            return;
        }

        if (this.activeTab === 'builtin') {
            const pendingRows = this.draft.builtinLibs.length === 0
                ? `<div class="pref-empty">Add headers above (e.g. <code>cmath</code>, <code>math.h</code>) then click <strong>Load</strong>.</div>`
                : this.draft.builtinLibs.map((item, idx) => `
                    <div class="pref-list-row">
                        <span class="pref-list-left">
                            <button type="button" class="pref-scope-pill ${item.scope === 'global' ? 'is-global' : 'is-local'}" data-toggle-pending-scope="${idx}" title="Click to toggle Local / Global">
                                ${item.scope === 'global' ? 'Global' : 'Local'}
                            </button>
                            <span class="pref-list-path">${escapeHtml(item.path)}</span>
                        </span>
                        <button type="button" class="lspace-var-del" data-remove-key="builtinLibs" data-index="${idx}" title="Remove from pending">×</button>
                    </div>
                `).join('');

            const loadedRows = this.draft.loadedBuiltinLibs.length === 0
                ? `<div class="pref-empty">No extra headers loaded yet. Loaded headers auto-load at startup.</div>`
                : this.draft.loadedBuiltinLibs.map((item, idx) => `
                    <div class="pref-list-row">
                        <span class="pref-list-left">
                            <span class="pref-scope-pill ${item.scope === 'global' ? 'is-global' : 'is-local'}">${item.scope === 'global' ? 'Global' : 'Local'}</span>
                            <span class="pref-list-path">${escapeHtml(item.path)}</span>
                        </span>
                        <button type="button" class="lspace-var-del" data-unload-loaded="${idx}" title="Unload from Search & Global Registry">×</button>
                    </div>
                `).join('');

            const prog = getWarmupProgress();
            const warmupLabel = prog.active
                ? `Warming Global: ${prog.registered} / ${prog.total}`
                : (prog.total > 0 ? `Global Ready: ${prog.registered} / ${prog.total}` : '');

            this.contentArea.innerHTML = `
                <div class="pref-section-title">1. Add Built-in Libraries (Pending Queue)</div>
                <div class="pref-scope-switch">
                    <span class="lspace-label">Resolution Mode</span>
                    <div class="pref-scope-btns">
                        <button type="button" class="pref-scope-btn ${this.builtinScopeMode === 'local' ? 'active' : ''}" data-mode="local">Local (Relative)</button>
                        <button type="button" class="pref-scope-btn ${this.builtinScopeMode === 'global' ? 'active' : ''}" data-mode="global">Global (System / MSVC / MinGW)</button>
                    </div>
                </div>
                <div class="pref-input-row">
                    <input type="text" id="prefBuiltinInput" placeholder="${this.builtinScopeMode === 'global' ? 'e.g. cmath, math.h, cstdlib...' : 'Relative path or browse local header...'}">
                    <button type="button" class="pref-btn-secondary" id="prefBuiltinAddBtn">Add</button>
                    <button type="button" class="pref-btn-secondary" id="prefBuiltinBrowseBtn">Browse File...</button>
                </div>
                <div class="pref-list pref-list--compact">${pendingRows}</div>
                <div class="pref-scan-actions">
                    <span class="pref-scan-summary" id="prefWarmupBadge">${escapeHtml(warmupLabel)}</span>
                    <button type="button" class="btn-add" id="prefBuiltinLoadBtn">Load</button>
                </div>

                <div class="pref-loaded-hdr">
                    <div class="pref-section-title">2. Loaded Libraries (Active in Search • Lazy Load on Run)</div>
                    <div class="pref-footer-btns">
                        <button type="button" class="pref-btn-secondary" id="prefBuiltinReloadBtn" title="Clear JSON AST & functions, then re-parse & warm all headers">Reload</button>
                        <button type="button" class="pref-btn-secondary pref-btn-danger" id="prefBuiltinResetBtn" title="Remove all loaded user headers from Search & Global Registry">Reset All</button>
                    </div>
                </div>
                <div class="pref-list pref-list--compact">
                    <div class="pref-list-row pref-list-row--locked">
                        <span class="pref-list-left">
                            <span class="pref-scope-pill is-local">Default</span>
                            <span class="pref-list-path">G1.hpp (Addition, Substract, Multiply, Divide, Print)</span>
                        </span>
                    </div>
                    ${loadedRows}
                </div>
            `;

            this.contentArea.querySelectorAll('.pref-scope-btn').forEach(btn => {
                btn.addEventListener('click', () => {
                    const typed = document.getElementById('prefBuiltinInput')?.value || '';
                    this.builtinScopeMode = btn.dataset.mode;
                    this.renderTab();
                    const restored = document.getElementById('prefBuiltinInput');
                    if (restored && typed) {
                        restored.value = typed;
                        restored.focus();
                    }
                });
            });

            const inp = document.getElementById('prefBuiltinInput');
            const addLib = (rawVal, explicitScope = null) => {
                const scope = explicitScope || this.builtinScopeMode;
                String(rawVal || '').split(/[,;\n]/).map(s => s.trim()).filter(Boolean).forEach(p => {
                    const clean = p.replace(/\\/g, '/');
                    if (!this.draft.builtinLibs.some(b => b.path === clean && b.scope === scope)
                        && !this.draft.loadedBuiltinLibs.some(b => b.path === clean && b.scope === scope)) {
                        this.draft.builtinLibs.push({ path: clean, scope });
                    }
                });
                this.renderTab();
            };

            document.getElementById('prefBuiltinAddBtn').addEventListener('click', () => addLib(inp.value));
            inp.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') { e.preventDefault(); addLib(inp.value); }
            });
            document.getElementById('prefBuiltinBrowseBtn').addEventListener('click', async () => {
                const p = await browseNativePath('file');
                if (p) addLib(p, 'local');
            });

            this.contentArea.querySelectorAll('[data-toggle-pending-scope]').forEach(btn => {
                btn.addEventListener('click', () => {
                    const idx = parseInt(btn.dataset.togglePendingScope, 10);
                    const entry = this.draft.builtinLibs[idx];
                    if (entry) {
                        entry.scope = entry.scope === 'global' ? 'local' : 'global';
                        this.renderTab();
                    }
                });
            });

            this.contentArea.querySelectorAll('[data-unload-loaded]').forEach(btn => {
                btn.addEventListener('click', async () => {
                    const idx = parseInt(btn.dataset.unloadLoaded, 10);
                    const [removed] = this.draft.loadedBuiltinLibs.splice(idx, 1);
                    if (removed) {
                        saveProjectConfig(this.draft);
                        await unloadHeaderFromBackend(removed);
                        const filtered = filterAstByLoadedLibs(getFullAstCache(), this.draft.loadedBuiltinLibs);
                        if (this.onApplied) await this.onApplied({ ast: filtered });
                        this.statusText.style.color = '#fbbf24';
                        this.statusText.textContent = `Unloaded ${removed.path} (JSON AST kept cached)`;
                        this.renderTab();
                    }
                });
            });

            this.bindListRemoveHandlers();
            document.getElementById('prefBuiltinLoadBtn')?.addEventListener('click', () => this.loadAndRegisterBuiltins());
            document.getElementById('prefBuiltinReloadBtn')?.addEventListener('click', () => this.reloadAllBuiltins());
            document.getElementById('prefBuiltinResetBtn')?.addEventListener('click', () => this.resetAllBuiltins());
            return;
        }

        // Project Folder tab: automatically scans folder for .h / .hpp / .a / .lib files
        if (this.activeTab === 'runtime') {
            this.contentArea.innerHTML = `
                <div class="pref-section-title">Standalone C++20 &amp; OpenCL Runtime Options</div>
                <p class="pref-help">Control parity between live JIT execution, OpenCL strictness, and standalone compiled binaries.</p>
                <div class="pref-list" style="padding:12px; display:flex; flex-direction:column; gap:12px;">
                    <label style="display:flex; align-items:flex-start; gap:10px; cursor:pointer;">
                        <input type="checkbox" id="prefPauseOnExitCheck" ${this.draft.pauseOnExit !== false ? 'checked' : ''}>
                        <span>
                            <strong>Pause Standalone EXE on Exit (<code>_getch()</code>)</strong><br>
                            <span style="color:#94a3b8; font-size:12px;">When unchecked (or <code>pauseOnExit=false</code> / <code>--no-pause</code>), compiled binaries exit immediately for CI and headless automation.</span>
                        </span>
                    </label>
                    <label style="display:flex; align-items:flex-start; gap:10px; cursor:pointer;">
                        <input type="checkbox" id="prefGpuAutoResizeCheck" ${this.draft.gpuAutoResize ? 'checked' : ''}>
                        <span>
                            <strong>Allow Legacy GPU MatMul Auto-Resize</strong><br>
                            <span style="color:#94a3b8; font-size:12px;">Disabled by default so shape mismatches fail loudly with explicit dimension errors instead of mutating buffers.</span>
                        </span>
                    </label>
                </div>
            `;
            document.getElementById('prefPauseOnExitCheck')?.addEventListener('change', (e) => {
                this.draft.pauseOnExit = Boolean(e.target.checked);
            });
            document.getElementById('prefGpuAutoResizeCheck')?.addEventListener('change', (e) => {
                this.draft.gpuAutoResize = Boolean(e.target.checked);
            });
            return;
        }

        const foundHeaders = this.scannedFolder.headers || [];
        const foundLibs = this.scannedFolder.libs || [];
        const foundHtml = (foundHeaders.length === 0 && foundLibs.length === 0)
            ? `<div class="pref-empty">${this.draft.projectDir ? 'No .h/.hpp/.a/.lib files found in this folder.' : 'Select a folder to scan for .h, .hpp, .a, .lib files.'}</div>`
            : [
                ...foundHeaders.map(h => `<div class="pref-list-row"><span class="pref-list-left"><span class="pref-scope-pill is-local">Header</span><span class="pref-list-path">${escapeHtml(h)}</span></span></div>`),
                ...foundLibs.map(l => `<div class="pref-list-row"><span class="pref-list-left"><span class="pref-scope-pill is-global">Lib</span><span class="pref-list-path">${escapeHtml(l)}</span></span></div>`)
            ].join('');

        this.contentArea.innerHTML = `
            <div class="pref-section-title">Project Folder Scanner (.h / .hpp / .a / .lib)</div>
            <p class="pref-help">Select a project folder to automatically scan for headers and libraries (<code>.h</code>, <code>.hpp</code>, <code>.a</code>, <code>.lib</code>) and add them to your project.</p>
            <div class="pref-input-row">
                <input type="text" id="prefProjDirInput" value="${escapeHtml(this.draft.projectDir)}" placeholder="Select project root folder...">
                <button type="button" class="pref-btn-secondary" id="prefProjBrowseBtn">Browse Folder...</button>
                <button type="button" class="pref-btn-secondary" id="prefProjScanBtn">Scan</button>
            </div>
            <div class="pref-scan-actions">
                <span class="pref-scan-summary">Found ${foundHeaders.length} headers, ${foundLibs.length} libraries</span>
                <div class="pref-footer-btns">
                    <button type="button" class="pref-btn-secondary" id="prefAddScanSFuncBtn" ${foundHeaders.length === 0 ? 'disabled' : ''}>+ Include All in sFunc</button>
                    <button type="button" class="pref-btn-secondary" id="prefAddScanBuiltinBtn" ${foundHeaders.length === 0 ? 'disabled' : ''}>+ Add to Built-in Libs</button>
                </div>
            </div>
            <div class="pref-list">${foundHtml}</div>
        `;

        const dirInput = document.getElementById('prefProjDirInput');
        const runScan = async (dir) => {
            if (!dir) return;
            this.statusText.style.color = '#fbbf24';
            this.statusText.textContent = 'Scanning folder...';
            this.scannedFolder = await scanProjectDirectory(dir);
            this.statusText.style.color = '#4ade80';
            this.statusText.textContent = `Scanned ${this.scannedFolder.headers.length} headers, ${this.scannedFolder.libs.length} libs`;
            this.scannedFolder.libs.forEach(l => {
                if (!this.draft.linkerLibs.includes(l)) this.draft.linkerLibs.push(l);
            });
            this.renderTab();
        };

        dirInput.addEventListener('input', () => {
            this.draft.projectDir = dirInput.value.trim();
        });
        document.getElementById('prefProjScanBtn').addEventListener('click', () => runScan(dirInput.value.trim()));
        document.getElementById('prefProjBrowseBtn').addEventListener('click', async () => {
            const p = await browseNativePath('dir');
            if (p) {
                this.draft.projectDir = p;
                await runScan(p);
            }
        });

        document.getElementById('prefAddScanSFuncBtn')?.addEventListener('click', () => {
            foundHeaders.forEach(h => {
                if (!this.draft.sfuncIncludes.includes(h)) this.draft.sfuncIncludes.push(h);
            });
            this.statusText.style.color = '#4ade80';
            this.statusText.textContent = `Added ${foundHeaders.length} headers to sFunc Includes`;
        });
        document.getElementById('prefAddScanBuiltinBtn')?.addEventListener('click', () => {
            foundHeaders.forEach(h => {
                const clean = h.replace(/\\/g, '/');
                if (!this.draft.builtinLibs.some(b => b.path === clean) && !this.draft.loadedBuiltinLibs.some(b => b.path === clean)) {
                    this.draft.builtinLibs.push({ path: clean, scope: 'local' });
                }
            });
            this.statusText.style.color = '#4ade80';
            this.statusText.textContent = `Added ${foundHeaders.length} headers to Pending Built-in Libs`;
        });
    }

    async loadAndRegisterBuiltins() {
        this.commitPendingInputs();
        saveProjectConfig(this.draft, true);
        this.renderTab();

        const btn = document.getElementById('prefBuiltinLoadBtn');
        if (btn) btn.disabled = true;
        this.statusText.style.color = '#fbbf24';
        this.statusText.textContent = 'Loading complete Base.json AST & registering to Global...';

        const res = await runLoadAndRegisterPipeline({ forceReload: false });
        if (btn) btn.disabled = false;

        this.draft = getProjectConfig();
        this.renderTab();

        if (res.ok) {
            this.statusText.style.color = '#4ade80';
            this.statusText.textContent = `AST JSON loaded (${res.functionCount} functions) • Lazy-loads each on Run`;
            if (this.onApplied) await this.onApplied(res);
        } else {
            this.statusText.style.color = '#f87171';
            this.statusText.textContent = `AST load error: ${res.raw}`;
        }
    }

    async reloadAllBuiltins() {
        this.commitPendingInputs();
        // Step 4: Keep all lib names via temp queue (moved to pending), clear JSON + Global ManagerBase, then load & register again
        const tempList = [...this.draft.loadedBuiltinLibs];
        for (const item of this.draft.builtinLibs) {
            if (!tempList.some(b => b.path === item.path && b.scope === item.scope)) {
                tempList.push({ ...item });
            }
        }
        this.draft.builtinLibs = tempList;
        this.draft.loadedBuiltinLibs = [];
        saveProjectConfig(this.draft, true);
        this.renderTab();

        const btn = document.getElementById('prefBuiltinReloadBtn');
        if (btn) btn.disabled = true;
        this.statusText.style.color = '#fbbf24';
        this.statusText.textContent = 'Resetting JSON & Global ManagerBase, then reloading...';

        const res = await runLoadAndRegisterPipeline({ forceReload: true });
        if (btn) btn.disabled = false;

        this.draft = getProjectConfig();
        this.renderTab();

        if (res.ok) {
            this.statusText.style.color = '#4ade80';
            this.statusText.textContent = `Reloaded AST JSON (${res.functionCount} functions) • Lazy-loads on Run`;
            if (this.onApplied) await this.onApplied(res);
        } else {
            this.statusText.style.color = '#f87171';
            this.statusText.textContent = `Reload error: ${res.raw}`;
        }
    }

    async resetAllBuiltins() {
        this.draft.builtinLibs = [];
        this.draft.loadedBuiltinLibs = [];
        saveProjectConfig(this.draft, true);
        await resetAllBuiltinsInBackend();
        const filtered = filterAstByLoadedLibs(getFullAstCache(), []);
        if (this.onApplied) await this.onApplied({ ast: filtered });
        this.statusText.style.color = '#fbbf24';
        this.statusText.textContent = 'Reset complete — only Default G1.hpp remains active.';
        this.renderTab();
    }

    async saveOnly() {
        this.commitPendingInputs();
        this.saveBtn.disabled = true;
        saveProjectConfig(this.draft, true);
        const res = await syncProjectConfigToBackend(false);
        this.saveBtn.disabled = false;
        this.draft = getProjectConfig();
        this.renderTab();

        if (res.ok) {
            this.statusText.style.color = '#4ade80';
            this.statusText.textContent = 'Saved preferences (popup kept open).';
        } else {
            this.statusText.style.color = '#f87171';
            this.statusText.textContent = `Save error: ${res.raw}`;
        }
    }

    async apply() {
        this.commitPendingInputs();
        this.applyBtn.disabled = true;
        this.saveBtn.disabled = true;
        saveProjectConfig(this.draft, true);

        const prog = getWarmupProgress();
        const hasPendingLibs = this.draft.builtinLibs.length > 0;
        if (!hasPendingLibs && prog.active) {
            // Do not restart an active Global registration warmup if only non-builtin settings were adjusted
            const res = await syncProjectConfigToBackend(false);
            this.applyBtn.disabled = false;
            this.saveBtn.disabled = false;
            this.draft = getProjectConfig();
            this.renderTab();
            this.statusText.style.color = res.ok ? '#4ade80' : '#f87171';
            this.statusText.textContent = res.ok
                ? 'Applied settings (background Global registration continuing).'
                : `Apply error: ${res.raw}`;
            return;
        }

        this.statusText.style.color = '#fbbf24';
        this.statusText.textContent = 'Applying project settings & loading libs...';

        const res = await syncProjectConfigToBackend(true);
        this.applyBtn.disabled = false;
        this.saveBtn.disabled = false;
        this.draft = getProjectConfig();
        this.renderTab();

        if (res.ok) {
            this.statusText.style.color = '#4ade80';
            this.statusText.textContent = `Applied • ${res.functionCount} functions active in Search`;
            if (this.onApplied) await this.onApplied(res);
        } else {
            this.statusText.style.color = '#f87171';
            this.statusText.textContent = `Sync error: ${res.raw}`;
        }
    }
}
