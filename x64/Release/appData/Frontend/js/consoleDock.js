const HEIGHT_STORAGE_KEY = 'flowpp_console_height_v1';
const VISIBLE_STORAGE_KEY = 'flowpp_console_visible_v1';

let consoleInstance = null;

function escapeHtml(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function formatConsoleLineHtml(text) {
    const escaped = escapeHtml(text);
    return escaped.replace(/\[([A-Za-z0-9_:-]+)\]/g, (full, token) => {
        if (/^(Validate|GPU|Concurrency|Surgical|Flow|Sync|Live|Error|WARN|ERROR|INFO)$/i.test(token)) {
            return full;
        }
        return `<button type="button" class="console-node-link" data-jump-node-id="${token}" title="Jump to node ${token}">[${token}]</button>`;
    });
}

export function logToConsole(text, isErr = false) {
    if (consoleInstance) {
        consoleInstance.appendLine(text, isErr);
    }
}

export class ConsoleDock {
    constructor({ dockId, showBtnId }) {
        this.dock = document.getElementById(dockId);
        this.showBtn = document.getElementById(showBtnId);
        this.lastSeq = 0;
        this.filter = 'all'; // 'all' | 'out' | 'err'
        this.lines = [];
        this.lastHeight = this.loadHeight();
        this.visible = this.loadVisible();
        this.pollTimer = null;

        consoleInstance = this;
        this.initDom();
        this.applyState();
        this.startPolling();
    }

    loadHeight() {
        const saved = parseInt(localStorage.getItem(HEIGHT_STORAGE_KEY) || '185', 10);
        return Number.isFinite(saved) && saved >= 90 ? saved : 185;
    }

    saveHeight(h) {
        this.lastHeight = Math.max(90, Math.min(Math.round(window.innerHeight * 0.72), Math.round(h)));
        try {
            localStorage.setItem(HEIGHT_STORAGE_KEY, String(this.lastHeight));
        } catch (_) {}
    }

    loadVisible() {
        const raw = localStorage.getItem(VISIBLE_STORAGE_KEY);
        return raw === null ? true : raw === '1';
    }

    saveVisible(v) {
        this.visible = Boolean(v);
        try {
            localStorage.setItem(VISIBLE_STORAGE_KEY, this.visible ? '1' : '0');
        } catch (_) {}
    }

    initDom() {
        if (!this.dock) return;
        this.dock.innerHTML = `
            <div class="console-resizer" id="consoleResizer" title="Drag to resize Console"></div>
            <div class="console-header">
                <div class="console-header-left">
                    <span class="console-title">Console / Output</span>
                    <div class="console-filters">
                        <button type="button" class="console-filter-btn active" data-filter="all">All</button>
                        <button type="button" class="console-filter-btn" data-filter="out">Output</button>
                        <button type="button" class="console-filter-btn" data-filter="err">Errors</button>
                    </div>
                </div>
                <div class="console-header-actions">
                    <button type="button" class="console-hdr-btn" id="consoleClearBtn" title="Clear Console">Clear</button>
                    <button type="button" class="console-hdr-btn" id="consoleHideBtn" title="Hide to Bottom">▾ Hide</button>
                </div>
            </div>
            <div class="console-body" id="consoleOutputBody"></div>
        `;

        this.resizer = document.getElementById('consoleResizer');
        this.bodyEl = document.getElementById('consoleOutputBody');
        this.clearBtn = document.getElementById('consoleClearBtn');
        this.hideBtn = document.getElementById('consoleHideBtn');
        this.filterBtns = Array.from(this.dock.querySelectorAll('.console-filter-btn'));

        this.filterBtns.forEach(btn => {
            btn.addEventListener('click', () => {
                this.filter = btn.dataset.filter;
                this.filterBtns.forEach(b => b.classList.toggle('active', b === btn));
                this.renderAll();
            });
        });

        this.bodyEl?.addEventListener('click', (e) => {
            const btn = e.target.closest('.console-node-link');
            if (!btn) return;
            const nodeId = btn.dataset.jumpNodeId || '';
            if (nodeId) {
                window.dispatchEvent(new CustomEvent('flowpp:jump-to-node', { detail: { nodeId } }));
            }
        });

        this.clearBtn.addEventListener('click', async () => {
            this.lines = [];
            this.renderAll();
            try { await fetch('app://func?Call=logs&CMD=clear'); } catch (_) {}
        });

        this.hideBtn.addEventListener('click', () => this.toggle(false));
        this.showBtn?.addEventListener('click', () => this.toggle(true));

        let dragging = false;
        let startY = 0;
        let startH = this.lastHeight;

        this.resizer.addEventListener('mousedown', (e) => {
            if (e.button !== 0) return;
            e.preventDefault();
            dragging = true;
            startY = e.clientY;
            startH = this.dock.getBoundingClientRect().height || this.lastHeight;
            document.body.classList.add('is-resizing-console');
        });

        window.addEventListener('mousemove', (e) => {
            if (!dragging) return;
            const dy = startY - e.clientY;
            this.saveHeight(startH + dy);
            this.dock.style.height = `${this.lastHeight}px`;
        });

        window.addEventListener('mouseup', () => {
            if (!dragging) return;
            dragging = false;
            document.body.classList.remove('is-resizing-console');
        });

        window.addEventListener('keydown', (e) => {
            if (e.ctrlKey && e.code === 'Backquote') {
                e.preventDefault();
                this.toggle();
            }
        });
    }

    toggle(forceState = null) {
        const next = forceState !== null ? Boolean(forceState) : !this.visible;
        this.saveVisible(next);
        this.applyState();
    }

    applyState() {
        if (!this.dock) return;
        if (this.visible) {
            this.dock.classList.remove('hidden');
            this.dock.style.height = `${this.lastHeight}px`;
            this.showBtn?.classList.add('hidden');
        } else {
            this.dock.classList.add('hidden');
            this.showBtn?.classList.remove('hidden');
        }
    }

    appendLine(text, isErr = false) {
        if (!text) return;
        const entry = { text: String(text), isErr: Boolean(isErr) };
        this.lines.push(entry);
        if (this.lines.length > 600) {
            this.lines.splice(0, this.lines.length - 600);
        }
        if (this.shouldShow(entry)) {
            this.appendDomLine(entry);
        }
    }

    shouldShow(entry) {
        if (this.filter === 'err') return entry.isErr;
        if (this.filter === 'out') return !entry.isErr;
        return true;
    }

    appendDomLine(entry) {
        if (!this.bodyEl) return;
        const nearBottom = (this.bodyEl.scrollHeight - this.bodyEl.scrollTop - this.bodyEl.clientHeight) < 36;
        const div = document.createElement('div');
        div.className = `console-line ${entry.isErr ? 'console-line--err' : 'console-line--out'}`;
        div.innerHTML = formatConsoleLineHtml(entry.text);
        this.bodyEl.appendChild(div);
        while (this.bodyEl.children.length > 600) {
            this.bodyEl.firstElementChild.remove();
        }
        if (nearBottom) {
            this.bodyEl.scrollTop = this.bodyEl.scrollHeight;
        }
    }

    renderAll() {
        if (!this.bodyEl) return;
        this.bodyEl.innerHTML = this.lines
            .filter(e => this.shouldShow(e))
            .map(e => `<div class="console-line ${e.isErr ? 'console-line--err' : 'console-line--out'}">${formatConsoleLineHtml(e.text)}</div>`)
            .join('');
        this.bodyEl.scrollTop = this.bodyEl.scrollHeight;
    }

    async pollOnce() {
        try {
            const res = await fetch(`app://func?Call=logs&Since=${this.lastSeq}`);
            if (!res.ok) return;
            const data = await res.json();
            if (typeof data.nextSeq === 'number') {
                this.lastSeq = data.nextSeq;
            }
            if (Array.isArray(data.lines) && data.lines.length > 0) {
                for (const item of data.lines) {
                    this.appendLine(item.text, Boolean(item.err));
                }
            }
        } catch (_) {
            // Ignore outside CEF
        }
    }

    startPolling() {
        this.pollOnce();
        this.pollTimer = setInterval(() => this.pollOnce(), 450);
    }
}
