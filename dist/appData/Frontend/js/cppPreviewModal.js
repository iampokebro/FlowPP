import { compileFlowBundleToCpp } from './flowToCppCompiler.js';
import { getProjectConfig } from './projectRegistry.js';
import { logToConsole } from './consoleDock.js';
import { getNodeEntry } from './getID.js';
import {
    readFlowFile,
    scanMasterWorkspaces,
    serializeCanvasToFlowFiles
} from './workspaceIO.js';

function escapeHtml(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function collectOpenClModulesFromCanvas(canvas) {
    const modules = [];
    if (canvas?.worldCanvas) {
        const directNodes = Array.from(canvas.worldCanvas.querySelectorAll('.bp-node'))
            .filter(el => el.closest('.world-canvas') === canvas.worldCanvas);
        for (const el of directNodes) {
            const entry = el.dataset.nodeId ? getNodeEntry(el.dataset.nodeId) : null;
            const d = typeof entry?.getData === 'function' ? entry.getData() : null;
            if (d?.nodeType === 'codeNode' && d.dimension === 'gpu') {
                modules.push({
                    name: d.codeNodeName || d.name || el.dataset.nodeId,
                    code: String(d.code || '')
                });
            }
        }
    }
    return modules;
}

export async function buildCombinedCppFromWorkspace({ canvas, tabManager }) {
    const activeTab = tabManager?.getActiveTab?.() || null;
    const dim = activeTab?.dimension || document.body?.dataset?.dimension || 'coding';
    const targetName = activeTab?.title || 'main';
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
    if (tabManager?.getTabs) {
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

    if (extraChunks.length > 0) {
        combinedDefs = `${combinedDefs}\n\n${extraChunks.join('\n')}`;
    }

    const transpiled = compileFlowBundleToCpp({
        definitions: combinedDefs,
        graph: bundle.graph,
        projectConfig: getProjectConfig(),
        canvas,
        targetName
    });

    const gpuModules = collectOpenClModulesFromCanvas(canvas);
    return {
        ...transpiled,
        targetName,
        dimension: dim,
        activeTab,
        gpuModules,
        definitions: combinedDefs,
        graph: bundle.graph
    };
}

export class CppPreviewModal {
    constructor({ canvas, tabManager }) {
        this.canvas = canvas;
        this.tabManager = tabManager;
        this.activeView = 'cpp'; // 'cpp' | 'opencl'
        this.lastResult = null;
        this.initDom();
    }

    initDom() {
        let overlay = document.getElementById('cppPreviewOverlay');
        if (!overlay) {
            overlay = document.createElement('div');
            overlay.id = 'cppPreviewOverlay';
            overlay.className = 'lspace-overlay hidden';
            overlay.innerHTML = `
                <div class="cpp-escape-modal" role="dialog" aria-modal="true">
                    <div class="pref-header">
                        <span class="pref-title">Generated Source Preview (Escape Hatch)</span>
                        <div class="cpp-escape-tabs">
                            <button type="button" class="cpp-tab-btn active" data-view="cpp">C++20 Standalone</button>
                            <button type="button" class="cpp-tab-btn" data-view="opencl">OpenCL C99 (GPU)</button>
                        </div>
                        <button type="button" class="lspace-close" id="cppPreviewCloseBtn" title="Close">×</button>
                    </div>
                    <div class="cpp-escape-meta" id="cppEscapeMeta">Ready.</div>
                    <div class="cpp-escape-code-wrap">
                        <pre class="cpp-escape-pre" id="cppEscapeCodePre"></pre>
                    </div>
                    <div class="pref-footer">
                        <span class="pref-status" id="cppEscapeStatus">Live transpiler preview.</span>
                        <div class="pref-footer-btns">
                            <button type="button" class="pref-btn-secondary" id="cppEscapeRefreshBtn">↻ Regenerate</button>
                            <button type="button" class="pref-btn-secondary" id="cppEscapeCopyBtn">Copy</button>
                            <button type="button" class="btn-add" id="cppEscapeCompileBtn">Compile &amp; Run (-O3)</button>
                        </div>
                    </div>
                </div>
            `;
            document.body.appendChild(overlay);
        }
        this.overlay = overlay;
        this.metaEl = document.getElementById('cppEscapeMeta');
        this.preEl = document.getElementById('cppEscapeCodePre');
        this.statusEl = document.getElementById('cppEscapeStatus');
        this.tabBtns = Array.from(overlay.querySelectorAll('.cpp-tab-btn'));

        this.tabBtns.forEach(btn => {
            btn.addEventListener('click', () => {
                this.activeView = btn.dataset.view;
                this.tabBtns.forEach(b => b.classList.toggle('active', b === btn));
                this.renderCode();
            });
        });

        document.getElementById('cppPreviewCloseBtn')?.addEventListener('click', () => this.close());
        overlay.addEventListener('mousedown', (e) => {
            if (e.target === overlay) this.close();
        });
        document.getElementById('cppEscapeRefreshBtn')?.addEventListener('click', () => this.refresh());
        document.getElementById('cppEscapeCopyBtn')?.addEventListener('click', async () => {
            const text = this.getDisplayedSource();
            if (!text) return;
            try {
                await navigator.clipboard.writeText(text);
                this.statusEl.style.color = '#4ade80';
                this.statusEl.textContent = `Copied ${text.split('\n').length} lines to clipboard.`;
            } catch (_) {
                this.statusEl.style.color = '#fbbf24';
                this.statusEl.textContent = 'Clipboard unavailable; select text manually.';
            }
        });
        document.getElementById('cppEscapeCompileBtn')?.addEventListener('click', async () => {
            document.getElementById('btnRunCompile')?.click();
        });
        window.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && !this.overlay.classList.contains('hidden')) {
                e.preventDefault();
                this.close();
            }
        });
    }

    getDisplayedSource() {
        if (!this.lastResult) return '';
        if (this.activeView === 'opencl') {
            if (this.lastResult.gpuModules.length === 0) {
                return '// No GPU OpenCL C99 CodeNodes in the active workspace.';
            }
            return this.lastResult.gpuModules
                .map(m => `// === OpenCL C99 Module: ${m.name} ===\n${m.code}`)
                .join('\n\n');
        }
        return this.lastResult.cppCode || `// Transpiler error: ${this.lastResult.error || 'unknown'}`;
    }

    renderCode() {
        const src = this.getDisplayedSource();
        const lines = src.split('\n').length;
        if (this.lastResult) {
            this.metaEl.innerHTML =
                `Target: <strong>${escapeHtml(this.lastResult.targetName)}</strong> ` +
                `• Dimension: <strong>${escapeHtml(this.lastResult.dimension)}</strong> ` +
                `• Vars: <strong>${this.lastResult.varsCount ?? 0}</strong> ` +
                `• Func Decls: <strong>${this.lastResult.funcsCount ?? 0}</strong> ` +
                `• OpenCL Modules: <strong>${this.lastResult.gpuModules.length}</strong> ` +
                `• Lines: <strong>${lines}</strong>`;
        }
        this.preEl.textContent = src;
    }

    async refresh() {
        this.statusEl.style.color = '#fbbf24';
        this.statusEl.textContent = 'Generating standalone C++20 / OpenCL source...';
        try {
            this.lastResult = await buildCombinedCppFromWorkspace({
                canvas: this.canvas,
                tabManager: this.tabManager
            });
            if (this.lastResult.dimension === 'gpu' && this.lastResult.gpuModules.length > 0) {
                this.activeView = 'opencl';
            } else {
                this.activeView = 'cpp';
            }
            this.tabBtns.forEach(b => b.classList.toggle('active', b.dataset.view === this.activeView));
            this.renderCode();
            this.statusEl.style.color = this.lastResult.ok ? '#4ade80' : '#f87171';
            this.statusEl.textContent = this.lastResult.ok
                ? 'Source synchronized with current canvas.'
                : `Warning: ${this.lastResult.error || 'Transpiler issue'}`;
        } catch (err) {
            this.statusEl.style.color = '#f87171';
            this.statusEl.textContent = `Generation error: ${err.message}`;
            logToConsole(`[C++ Preview] Failed: ${err.message}`, true);
        }
    }

    async open() {
        this.overlay.classList.remove('hidden');
        await this.refresh();
    }

    close() {
        this.overlay.classList.add('hidden');
    }
}
