import { getRegisteredSFuncs, subscribeSFuncs } from './sFuncRegistry.js';
import { fetchVarSpaces, getCachedVarSpaces, subscribeVarSpaces } from './varSpaceRegistry.js';

const RECENT_STORAGE_KEY = 'flowpp_recent_search_v1';
const MAX_RECENT_ITEMS = 5;

const LOCAL_SPACE_ITEM = {
    __key: 'builtin:LocalSpace',
    __isLocalSpace: true,
    Name: 'LocalSpace',
    Kind: 'LocalSpace',
    Type: 'Scope',
    Description: 'Create a scoped local variable container addressable by name or pointer.'
};

const GLOBAL_SPACE_ITEM = {
    __key: 'builtin:Global',
    __isGlobalSpace: true,
    Name: 'Global',
    Kind: 'GlobalSpace',
    Type: 'Scope',
    Description: 'Inspect and manage variables in the shared Global space across nodes.'
};

const FUNC_INIT_ITEM = {
    __key: 'builtin:FunctionInit',
    __isFuncInit: true,
    Name: 'Function Init',
    Kind: 'sFunc',
    Type: 'Create',
    Description: 'Write, compile, or update a custom C++ SmartFunction in-process via JIT.'
};

const START_NODE_ITEM = {
    __key: 'builtin:Start',
    __isStartNode: true,
    Name: 'Start',
    Kind: 'Flow',
    Type: 'Multi-Thread',
    Description: 'Entry node with per-CPU-core signal outputs to launch parallel & continuous cycles.'
};

const END_NODE_ITEM = {
    __key: 'builtin:End',
    __isEndNode: true,
    Name: 'End',
    Kind: 'Flow',
    Type: 'Stop',
    Description: 'Halts active cycles and all running threads when reached, then emits end signal.'
};

const WAIT_IDLE_ITEM = {
    __key: 'builtin:WaitIdle',
    __isWaitIdleNode: true,
    Name: 'Wait Idle',
    Kind: 'Flow',
    Type: 'Sync',
    Description: 'Waits until all active worker nodes have finished without blocking threads, then emits.'
};

const IF_ELSE_ITEM = {
    __key: 'builtin:IfElse',
    __isIfElseNode: true,
    Name: 'If / Else',
    Kind: 'Logic',
    Type: 'Condition',
    Description: 'Signal-triggered condition (==, !=, &&, ||, >, <, >=, <=); chain Else for else-if.'
};

const THREAD_NODE_ITEM = {
    __key: 'builtin:ThreadFork',
    __isThreadNode: true,
    Name: 'Thread Fork',
    Kind: 'Threading',
    Type: 'Multi-Thread',
    Description: 'Splits 1 incoming signal into multiple parallel thread lanes with same cycle ID.'
};

const SFUNC_ITEM = {
    __key: 'builtin:sFunc',
    __isSFunc: true,
    Name: 'sFunc',
    Kind: 'Call Function',
    Type: 'Call',
    Description: 'Execute a registered SmartFunction with Global/Local search, signal & return snapshot.'
};

const CREATE_VAR_ITEM = {
    __key: 'builtin:CreateVar',
    __isVarNode: true,
    __varMode: 'create',
    Name: 'Create Var',
    Kind: 'Variable',
    Type: 'Create',
    Description: 'Create a typed variable inside Global or LocalSpace with signal pass-through.'
};

const USE_VAR_ITEM = {
    __key: 'builtin:UseVar',
    __isVarNode: true,
    __varMode: 'use',
    Name: 'Use Var',
    Kind: 'Variable',
    Type: 'Use',
    Description: 'Update or read a variable mid-flow from inline text or a connected snapshot.'
};

const MAIN_ITEMS = [
    START_NODE_ITEM,
    END_NODE_ITEM,
    WAIT_IDLE_ITEM,
    THREAD_NODE_ITEM,
    IF_ELSE_ITEM,
    FUNC_INIT_ITEM,
    SFUNC_ITEM,
    CREATE_VAR_ITEM,
    USE_VAR_ITEM,
    LOCAL_SPACE_ITEM,
    GLOBAL_SPACE_ITEM
];

function escapeHtml(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function getItemKey(fn) {
    if (fn.__key) return fn.__key;
    if (fn.__isCustomSFunc) return `sfunc:${fn.Name}`;
    return `ast:${fn.Name}:${fn.Type || 'void'}`;
}

function getItemDescription(fn) {
    if (fn.Description) return fn.Description;
    if (fn.__isCustomSFunc) {
        const grp = fn.Group ? `Group: ${fn.Group} • ` : '';
        return `${grp}Custom JIT SmartFunction (${fn.Import || 'no imports'})`;
    }
    const kind = fn.Kind || 'Function';
    const ret = fn.Type || 'void';
    const params = (fn.Parameter || []).map(p => `${p.Type} ${p.Name}`).join(', ');
    return `C++ ${kind} (${params || 'void'}) → ${ret}`;
}

export class SearchPalette {
    constructor({
        overlayId,
        inputId,
        resultsId,
        onSelect,
        onLocalSpaceCreated,
        onSFuncCreated,
        onVarNodeCreated,
        onFuncInitCreated,
        onStartCreated,
        onEndCreated,
        onWaitIdleCreated,
        onIfElseCreated,
        onThreadCreated
    }) {
        this.overlay = document.getElementById(overlayId);
        this.input = document.getElementById(inputId);
        this.resultsContainer = document.getElementById(resultsId);
        this.sidebar = document.getElementById('searchSidebar');
        this.sectionTabs = Array.from(document.querySelectorAll('.search-section-tab'));
        this.onSelect = onSelect;
        this.onLocalSpaceCreated = onLocalSpaceCreated;
        this.onSFuncCreated = onSFuncCreated;
        this.onVarNodeCreated = onVarNodeCreated;
        this.onFuncInitCreated = onFuncInitCreated;
        this.onStartCreated = onStartCreated;
        this.onEndCreated = onEndCreated;
        this.onWaitIdleCreated = onWaitIdleCreated;
        this.onIfElseCreated = onIfElseCreated;
        this.onThreadCreated = onThreadCreated;

        this.items = [];
        this.customSFuncs = getRegisteredSFuncs();
        this.varSpaces = getCachedVarSpaces();
        this.filtered = [];
        this.recentKeys = this.loadRecentKeys();
        this.selectedIndex = 0;
        this.activeSection = 'main'; // 'main' | 'app'

        subscribeSFuncs((list) => {
            this.customSFuncs = list;
            if (this.isOpen()) {
                this.render(this.input.value);
            }
        });

        subscribeVarSpaces((spaces) => {
            this.varSpaces = spaces;
        });

        this.initLocalSpaceModal();
        this.initEvents();
    }

    loadRecentKeys() {
        try {
            const raw = localStorage.getItem(RECENT_STORAGE_KEY);
            const parsed = JSON.parse(raw || '[]');
            return Array.isArray(parsed) ? parsed.slice(0, MAX_RECENT_ITEMS) : [];
        } catch (_) {
            return [];
        }
    }

    saveRecentKey(fn) {
        const key = getItemKey(fn);
        if (!key) return;
        this.recentKeys = [key, ...this.recentKeys.filter(k => k !== key)].slice(0, MAX_RECENT_ITEMS);
        try {
            localStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(this.recentKeys));
        } catch (_) {
            // Ignore storage quota errors
        }
    }

    clearRecentKeys() {
        this.recentKeys = [];
        try {
            localStorage.removeItem(RECENT_STORAGE_KEY);
        } catch (_) {
            // Ignore
        }
        this.selectedIndex = 0;
        this.render(this.input.value);
    }

    setItems(items) {
        this.items = items || [];
    }

    setSection(section) {
        this.activeSection = section === 'app' ? 'app' : 'main';
        this.selectedIndex = 0;
        this.sectionTabs.forEach((tab) => {
            tab.classList.toggle('active', tab.dataset.section === this.activeSection);
        });
        this.render(this.input.value);
    }

    toggleSection(direction = 1) {
        const order = ['main', 'app'];
        const cur = order.indexOf(this.activeSection);
        const next = (cur + direction + order.length) % order.length;
        this.setSection(order[next]);
    }

    getItemsForActiveSection() {
        if (this.activeSection === 'app') {
            return [...this.customSFuncs, ...this.items];
        }
        return MAIN_ITEMS;
    }

    getAllSearchableItems() {
        return [...MAIN_ITEMS, ...this.customSFuncs, ...this.items];
    }

    matchesQuery(fn, q) {
        if (!q) return true;
        return (
            (fn.Name || '').toLowerCase().includes(q) ||
            (fn.Kind || '').toLowerCase().includes(q) ||
            (fn.Type || '').toLowerCase().includes(q) ||
            (fn.Import || '').toLowerCase().includes(q) ||
            getItemDescription(fn).toLowerCase().includes(q)
        );
    }

    open() {
        this.closeLocalSpaceModal();
        this.overlay.classList.remove('hidden');
        this.input.value = '';
        this.setSection('main');
        fetchVarSpaces();
        setTimeout(() => this.input.focus(), 10);
    }

    close() {
        this.overlay.classList.add('hidden');
    }

    isOpen() {
        return !this.overlay.classList.contains('hidden');
    }

    isLocalSpaceModalOpen() {
        return this.spaceModalOverlay && !this.spaceModalOverlay.classList.contains('hidden');
    }

    initLocalSpaceModal() {
        let modalEl = document.getElementById('localSpaceOverlay');
        if (!modalEl) {
            modalEl = document.createElement('div');
            modalEl.id = 'localSpaceOverlay';
            modalEl.className = 'lspace-overlay hidden';
            modalEl.innerHTML = `
                <div class="lspace-modal" id="localSpaceModal">
                    <div class="lspace-header">
                        <span class="lspace-title">Create LocalSpace</span>
                        <button type="button" class="lspace-close" id="lspaceCloseBtn" title="Close">×</button>
                    </div>
                    <div class="lspace-body">
                        <label class="lspace-label" for="lspaceNameInput">Space Name</label>
                        <input type="text" id="lspaceNameInput" class="lspace-input" value="Local1" placeholder="Enter LocalSpace name...">
                        <button type="button" id="lspaceAddBtn" class="lspace-btn-add">Add</button>
                    </div>
                    <div class="lspace-footer">
                        <span class="lspace-resp-label">Response</span>
                        <div id="lspaceResponseBox" class="lspace-response-box">Ready.</div>
                    </div>
                </div>
            `;
            document.body.appendChild(modalEl);
        }

        this.spaceModalOverlay = modalEl;
        this.spaceNameInput = document.getElementById('lspaceNameInput');
        this.spaceAddBtn = document.getElementById('lspaceAddBtn');
        this.spaceCloseBtn = document.getElementById('lspaceCloseBtn');
        this.spaceResponseBox = document.getElementById('lspaceResponseBox');

        this.spaceCloseBtn.addEventListener('click', () => this.closeLocalSpaceModal());
        this.spaceModalOverlay.addEventListener('mousedown', (e) => {
            if (e.target === this.spaceModalOverlay) this.closeLocalSpaceModal();
        });
        this.spaceNameInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                this.submitLocalSpace();
            } else if (e.key === 'Escape') {
                e.preventDefault();
                this.closeLocalSpaceModal();
            }
        });
        this.spaceAddBtn.addEventListener('click', () => this.submitLocalSpace());
    }

    openLocalSpaceModal(defaultName = 'Local1') {
        this.close();
        this.spaceModalOverlay.classList.remove('hidden');
        this.spaceNameInput.value = defaultName;
        this.spaceResponseBox.style.color = '#94a3b8';
        this.spaceResponseBox.textContent = 'Ready.';
        setTimeout(() => {
            this.spaceNameInput.focus();
            this.spaceNameInput.select();
        }, 10);
    }

    closeLocalSpaceModal() {
        if (this.spaceModalOverlay) {
            this.spaceModalOverlay.classList.add('hidden');
        }
    }

    async submitLocalSpace() {
        const rawName = this.spaceNameInput.value.trim() || 'Local1';
        const encodedName = encodeURIComponent(rawName);
        const url = `app://func?Call=lSpace&SName=${encodedName}&CMD=C`;

        this.spaceAddBtn.disabled = true;
        this.spaceResponseBox.style.color = '#fbbf24';
        this.spaceResponseBox.textContent = 'Creating...';

        try {
            const res = await fetch(url);
            const textResponse = (await res.text()).trim();
            const isSuccess = res.ok && textResponse === 'Successful';

            this.spaceResponseBox.style.color = isSuccess ? '#4ade80' : '#f87171';
            this.spaceResponseBox.textContent = textResponse || '(empty response)';

            if (isSuccess) {
                this.closeLocalSpaceModal();
                fetchVarSpaces();
                if (this.onLocalSpaceCreated) {
                    this.onLocalSpaceCreated({
                        name: rawName,
                        response: textResponse,
                        isOk: true
                    });
                }
            }
        } catch (err) {
            this.spaceResponseBox.style.color = '#f87171';
            this.spaceResponseBox.textContent = `Error: ${err.message}`;
        } finally {
            this.spaceAddBtn.disabled = false;
        }
    }

    renderItemMarkup(fn, idx) {
        const desc = escapeHtml(getItemDescription(fn));
        if (fn.__isLocalSpace || fn.__isGlobalSpace) {
            return `
                <div class="search-item ${idx === this.selectedIndex ? 'selected' : ''}" data-index="${idx}">
                    <div class="search-item-main">
                        <div class="search-scope-title">${escapeHtml(fn.Type)} : ${escapeHtml(fn.Name)}</div>
                        <div class="search-item-desc">${desc}</div>
                    </div>
                    <span class="search-gray-badge">${escapeHtml(fn.Kind)}</span>
                </div>
            `;
        }

        if (
            fn.__isVarNode || fn.__isFuncInit || fn.__isStartNode ||
            fn.__isEndNode || fn.__isWaitIdleNode || fn.__isIfElseNode || fn.__isThreadNode || fn.__isSFunc
        ) {
            return `
                <div class="search-item ${idx === this.selectedIndex ? 'selected' : ''}" data-index="${idx}">
                    <div class="search-item-main">
                        <div class="search-fn-title">${escapeHtml(fn.Name)}</div>
                        <div class="search-item-desc">${desc}</div>
                    </div>
                    <span class="search-kind-badge">${escapeHtml(fn.Type)}</span>
                </div>
            `;
        }

        if (fn.__isCustomSFunc) {
            return `
                <div class="search-item sfunc-search-item ${idx === this.selectedIndex ? 'selected' : ''}" data-index="${idx}">
                    <div class="search-item-main">
                        <div class="search-fn-title">${escapeHtml(fn.Type)} : ${escapeHtml(fn.Name)}</div>
                        <div class="search-item-desc">${desc}</div>
                    </div>
                    <span class="search-kind-badge">sFunc</span>
                </div>
            `;
        }

        const kindLabel = fn.Kind || 'Function';
        const retType = fn.Type || 'void';

        return `
            <div class="search-item ${idx === this.selectedIndex ? 'selected' : ''}" data-index="${idx}">
                <div class="search-item-main">
                    <div class="search-fn-title">${escapeHtml(retType)} : ${escapeHtml(fn.Name)}</div>
                    <div class="search-item-desc">${desc}</div>
                </div>
                <span class="search-kind-badge">${escapeHtml(kindLabel)}</span>
            </div>
        `;
    }

    render(query) {
        const q = query.trim().toLowerCase();
        const sectionItems = this.getItemsForActiveSection().filter(fn => this.matchesQuery(fn, q));

        const allByKey = new Map();
        this.getAllSearchableItems().forEach(item => {
            allByKey.set(getItemKey(item), item);
        });

        const recentMatches = this.recentKeys
            .map(key => allByKey.get(key))
            .filter(item => item && this.matchesQuery(item, q));

        this.filtered = [...recentMatches, ...sectionItems];

        if (this.selectedIndex >= this.filtered.length) {
            this.selectedIndex = 0;
        }

        if (this.filtered.length === 0) {
            const emptyMsg = this.activeSection === 'app'
                ? 'No matching functions in App Function'
                : 'No matching nodes';
            this.resultsContainer.innerHTML = `<div class="search-empty">${emptyMsg}</div>`;
            return;
        }

        const chunks = [];
        let cursor = 0;

        if (recentMatches.length > 0) {
            chunks.push(`
                <div class="search-group-header">
                    <span>Recent</span>
                    <button type="button" class="search-recent-clear" id="clearRecentBtn" title="Clear recent items">Clear</button>
                </div>
            `);
            recentMatches.forEach(item => {
                chunks.push(this.renderItemMarkup(item, cursor++));
            });
            chunks.push(`
                <div class="search-group-header">
                    <span>${this.activeSection === 'app' ? 'App Function' : 'Nodes'}</span>
                </div>
            `);
        }

        sectionItems.forEach(item => {
            chunks.push(this.renderItemMarkup(item, cursor++));
        });

        this.resultsContainer.innerHTML = chunks.join('');

        this.resultsContainer.querySelector('#clearRecentBtn')?.addEventListener('click', (e) => {
            e.stopPropagation();
            this.clearRecentKeys();
            this.input.focus();
        });

        this.resultsContainer.querySelectorAll('.search-item').forEach(el => {
            el.addEventListener('click', () => {
                const idx = parseInt(el.dataset.index, 10);
                this.confirmSelection(this.filtered[idx]);
            });
        });

        const selectedEl = this.resultsContainer.querySelector('.search-item.selected');
        selectedEl?.scrollIntoView({ block: 'nearest' });
    }

    confirmSelection(fnMeta) {
        if (!fnMeta) return;
        this.saveRecentKey(fnMeta);

        if (fnMeta.__isLocalSpace) {
            this.openLocalSpaceModal('Local1');
            return;
        }

        if (fnMeta.__isGlobalSpace) {
            this.close();
            if (this.onLocalSpaceCreated) {
                const glob = this.varSpaces.find(s => s.Name === 'Global');
                this.onLocalSpaceCreated({
                    name: 'Global',
                    response: 'Global Space',
                    isOk: true,
                    initialVars: glob?.Variables || []
                });
            }
            return;
        }

        if (fnMeta.__isFuncInit) {
            this.close();
            if (this.onFuncInitCreated) this.onFuncInitCreated();
            return;
        }

        if (fnMeta.__isStartNode) {
            this.close();
            if (this.onStartCreated) this.onStartCreated();
            return;
        }

        if (fnMeta.__isEndNode) {
            this.close();
            if (this.onEndCreated) this.onEndCreated();
            return;
        }

        if (fnMeta.__isWaitIdleNode) {
            this.close();
            if (this.onWaitIdleCreated) this.onWaitIdleCreated();
            return;
        }

        if (fnMeta.__isIfElseNode) {
            this.close();
            if (this.onIfElseCreated) this.onIfElseCreated();
            return;
        }

        if (fnMeta.__isThreadNode) {
            this.close();
            if (this.onThreadCreated) this.onThreadCreated();
            return;
        }

        if (fnMeta.__isVarNode) {
            this.close();
            if (this.onVarNodeCreated) this.onVarNodeCreated({ mode: fnMeta.__varMode });
            return;
        }

        if (fnMeta.__isSFunc || fnMeta.__isCustomSFunc) {
            this.close();
            if (this.onSFuncCreated) this.onSFuncCreated(fnMeta);
            return;
        }

        this.close();
        if (this.onSelect) this.onSelect(fnMeta);
    }

    initEvents() {
        this.sectionTabs.forEach((tab) => {
            tab.addEventListener('click', () => {
                this.setSection(tab.dataset.section);
                this.input.focus();
            });
        });

        this.input.addEventListener('input', (e) => {
            this.selectedIndex = 0;
            this.render(e.target.value);
        });

        this.overlay.addEventListener('mousedown', (e) => {
            if (e.target === this.overlay) this.close();
        });

        window.addEventListener('keydown', (e) => {
            const activeTag = document.activeElement?.tagName?.toLowerCase();
            const isTyping = activeTag === 'input' || activeTag === 'textarea';

            if (e.code === 'Space' && !isTyping && !this.isOpen() && !this.isLocalSpaceModalOpen()) {
                e.preventDefault();
                this.open();
                return;
            }

            if (!this.isOpen()) return;

            if (e.key === 'Escape') {
                e.preventDefault();
                this.close();
            } else if (e.key === 'ArrowLeft') {
                e.preventDefault();
                this.toggleSection(-1);
            } else if (e.key === 'ArrowRight') {
                e.preventDefault();
                this.toggleSection(1);
            } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                if (this.filtered.length > 0) {
                    this.selectedIndex = (this.selectedIndex + 1) % this.filtered.length;
                    this.render(this.input.value);
                }
            } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                if (this.filtered.length > 0) {
                    this.selectedIndex = (this.selectedIndex - 1 + this.filtered.length) % this.filtered.length;
                    this.render(this.input.value);
                }
            } else if (e.key === 'Enter') {
                e.preventDefault();
                this.confirmSelection(this.filtered[this.selectedIndex]);
            }
        }, true);
    }
}
