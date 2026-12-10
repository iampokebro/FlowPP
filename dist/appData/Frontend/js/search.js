import { getRegisteredSFuncs, subscribeSFuncs } from './sFuncRegistry.js';
import { getRegisteredCustomFuncs, subscribeCustomFuncs } from './customFuncRegistry.js';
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
    Name: 'Function Call',
    Kind: 'Call Function',
    Type: 'Call',
    Description: 'Execute a registered sFunc or Code Node function with Global/Local search, signal & return snapshot.'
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

const INCLUDE_NODE_ITEM = {
    __key: 'builtin:Include',
    __isIncludeNode: true,
    Name: 'Include',
    Kind: 'Include',
    Type: '$Group',
    Description: 'Store libraries/headers under a common $groupname for sFunc Imports.'
};

const CODE_NODE_ITEM = {
    __key: 'builtin:CodeNode',
    __isCodeNode: true,
    Name: 'Code Node',
    Kind: 'C++ Module',
    Type: 'Custom',
    Description: 'Write manual #include, constexpr, classes & free functions; compiles to Custom Manager & !func().'
};

const LINE_NODE_ITEM = {
    __key: 'builtin:LineInstruction',
    __isLineNode: true,
    Name: 'Inline Code',
    Kind: 'Live C++',
    Type: 'Execute',
    Description: 'Signal-driven inline C++ node that compiles & returns a typed snapshot output.'
};

const MAIN_ITEMS = [
    START_NODE_ITEM,
    END_NODE_ITEM,
    WAIT_IDLE_ITEM,
    THREAD_NODE_ITEM,
    IF_ELSE_ITEM,
    FUNC_INIT_ITEM,
    SFUNC_ITEM,
    CODE_NODE_ITEM,
    LINE_NODE_ITEM,
    INCLUDE_NODE_ITEM,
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
    if (fn.__isCustomCodeFunc) return `customfn:${fn.CodeNode || 'Custom'}:${fn.Name}`;
    return `ast:${fn.Name}:${fn.Type || 'void'}`;
}

function getItemSection(fn) {
    if (fn.__isCustomSFunc || fn.__isCustomCodeFunc) return 'app';
    if (fn.__key && fn.__key.startsWith('builtin:')) return 'main';
    return 'app';
}

function getItemDescription(fn) {
    if (fn.Description) return fn.Description;
    if (fn.__isCustomSFunc) {
        const grp = fn.Group ? `Group: ${fn.Group} • ` : '';
        return `${grp}Custom JIT SmartFunction (${fn.Import || 'no includes'})`;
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
        onThreadCreated,
        onIncludeCreated,
        onCodeNodeCreated,
        onLineNodeCreated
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
        this.onIncludeCreated = onIncludeCreated;
        this.onCodeNodeCreated = onCodeNodeCreated;
        this.onLineNodeCreated = onLineNodeCreated;

        this.items = [];
        this.customSFuncs = getRegisteredSFuncs();
        this.customCodeFuncs = getRegisteredCustomFuncs();
        this.varSpaces = getCachedVarSpaces();
        this.filtered = [];
        this.recentMainKeys = this.loadRecentKeys('main');
        this.recentAppKeys = this.loadRecentKeys('app');
        this.selectedIndex = 0;
        this.activeSection = 'main'; // 'main' | 'app'

        subscribeSFuncs((list) => {
            this.customSFuncs = list;
            if (this.isOpen()) {
                this.render(this.input.value);
            }
        });
        subscribeCustomFuncs(() => {
            this.customCodeFuncs = getRegisteredCustomFuncs();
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

    loadRecentKeys(section = 'main') {
        try {
            const raw = localStorage.getItem(`${RECENT_STORAGE_KEY}_${section}`);
            const parsed = JSON.parse(raw || '[]');
            return Array.isArray(parsed) ? parsed.slice(0, MAX_RECENT_ITEMS) : [];
        } catch (_) {
            return [];
        }
    }

    saveRecentKey(fn) {
        const key = getItemKey(fn);
        if (!key) return;
        const sec = getItemSection(fn);
        if (sec === 'main') {
            this.recentMainKeys = [key, ...this.recentMainKeys.filter(k => k !== key)].slice(0, MAX_RECENT_ITEMS);
            try { localStorage.setItem(`${RECENT_STORAGE_KEY}_main`, JSON.stringify(this.recentMainKeys)); } catch (_) {}
        } else {
            this.recentAppKeys = [key, ...this.recentAppKeys.filter(k => k !== key)].slice(0, MAX_RECENT_ITEMS);
            try { localStorage.setItem(`${RECENT_STORAGE_KEY}_app`, JSON.stringify(this.recentAppKeys)); } catch (_) {}
        }
    }

    clearRecentKeys() {
        if (this.activeSection === 'main') {
            this.recentMainKeys = [];
            try { localStorage.removeItem(`${RECENT_STORAGE_KEY}_main`); } catch (_) {}
        } else {
            this.recentAppKeys = [];
            try { localStorage.removeItem(`${RECENT_STORAGE_KEY}_app`); } catch (_) {}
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
            return [...this.customCodeFuncs, ...this.customSFuncs, ...this.items];
        }
        return MAIN_ITEMS;
    }

    getAllSearchableItems() {
        return [...MAIN_ITEMS, ...this.customCodeFuncs, ...this.customSFuncs, ...this.items];
    }

    matchesQuery(fn, q) {
        if (!q) return true;
        return (
            (fn.Name || '').toLowerCase().includes(q) ||
            (fn.CodeNode || '').toLowerCase().includes(q) ||
            (fn.Group || '').toLowerCase().includes(q) ||
            (fn.Header || '').toLowerCase().includes(q) ||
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
            fn.__isEndNode || fn.__isWaitIdleNode || fn.__isIfElseNode || fn.__isThreadNode ||
            fn.__isIncludeNode || fn.__isSFunc || fn.__isCodeNode || fn.__isLineNode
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

        if (fn.__isCustomCodeFunc) {
            const cnBadge = fn.CodeNode ? `<span class="search-group-pill">${escapeHtml(fn.CodeNode)}</span>` : '';
            const scopeBadge = `<span class="search-group-pill" style="background:rgba(56,189,248,0.14);color:#38bdf8;border-color:rgba(56,189,248,0.3);">S:${fn.ScopeId ?? 1}</span>`;
            const addrBadge = fn.Address ? `<span class="search-group-pill" style="background:rgba(168,85,247,0.16);color:#d8b4fe;border-color:rgba(168,85,247,0.35);">!${escapeHtml(fn.Name)}</span>` : '';
            return `
                <div class="search-item sfunc-search-item ${idx === this.selectedIndex ? 'selected' : ''}" data-index="${idx}">
                    <div class="search-item-main">
                        <div class="search-fn-title">${escapeHtml(fn.Type || 'void')} : ${escapeHtml(fn.Name)} ${cnBadge} ${scopeBadge} ${addrBadge}</div>
                        <div class="search-item-desc">${desc}</div>
                    </div>
                    <span class="search-kind-badge">Custom</span>
                </div>
            `;
        }

        if (fn.__isCustomSFunc) {
            const grpBadge = fn.Group ? `<span class="search-group-pill">${escapeHtml(fn.Group)}</span>` : '';
            return `
                <div class="search-item sfunc-search-item ${idx === this.selectedIndex ? 'selected' : ''}" data-index="${idx}">
                    <div class="search-item-main">
                        <div class="search-fn-title">${escapeHtml(fn.Type)} : ${escapeHtml(fn.Name)} ${grpBadge}</div>
                        <div class="search-item-desc">${desc}</div>
                    </div>
                    <span class="search-kind-badge">sFunc</span>
                </div>
            `;
        }

        const kindLabel = fn.Kind || 'Function';
        const retType = fn.Type || 'void';
        const hdrBadge = fn.Header ? `<span class="search-group-pill">${escapeHtml(fn.Header)}</span>` : '';
        const loadedBadge = fn.Loaded === true
            ? `<span class="search-group-pill" style="background:rgba(16,185,129,0.16);color:#34d399;border-color:rgba(16,185,129,0.35);">Loaded</span>`
            : `<span class="search-group-pill" style="background:rgba(148,163,184,0.14);color:#94a3b8;border-color:rgba(148,163,184,0.3);">AST</span>`;

        return `
            <div class="search-item ${idx === this.selectedIndex ? 'selected' : ''}" data-index="${idx}">
                <div class="search-item-main">
                    <div class="search-fn-title">${escapeHtml(retType)} : ${escapeHtml(fn.Name)} ${hdrBadge} ${loadedBadge}</div>
                    <div class="search-item-desc">${desc}</div>
                </div>
                <span class="search-kind-badge">${escapeHtml(kindLabel)}</span>
            </div>
        `;
    }

    render(query) {
        const q = query.trim().toLowerCase();
        const sectionItems = this.getItemsForActiveSection().filter(fn => this.matchesQuery(fn, q));

        const sectionByKey = new Map();
        const itemByKey = new Map();
        MAIN_ITEMS.forEach(item => {
            const k = getItemKey(item);
            itemByKey.set(k, item);
            sectionByKey.set(k, 'main');
        });
        [...this.customCodeFuncs, ...this.customSFuncs, ...this.items].forEach(item => {
            const k = getItemKey(item);
            itemByKey.set(k, item);
            sectionByKey.set(k, 'app');
        });

        // Strict section isolation: Built-in / App Function recents NEVER show in Main search
        const activeRecentKeys = this.activeSection === 'main' ? this.recentMainKeys : this.recentAppKeys;
        const recentMatches = activeRecentKeys
            .map(key => (sectionByKey.get(key) === this.activeSection ? itemByKey.get(key) : null))
            .filter(item => item && this.matchesQuery(item, q))
            .slice(0, MAX_RECENT_ITEMS);

        if (this.activeSection === 'app' && q) {
            sectionItems.sort((a, b) => {
                const ag = (a.Group || '').toLowerCase().includes(q) ? 0 : 1;
                const bg = (b.Group || '').toLowerCase().includes(q) ? 0 : 1;
                return ag - bg;
            });
        }

        this.filtered = [...recentMatches, ...sectionItems];

        if (this.selectedIndex >= this.filtered.length) {
            this.selectedIndex = 0;
        }

        if (this.filtered.length === 0) {
            if (this.activeSection === 'main' && q) {
                const appMatchCount = [...this.customCodeFuncs, ...this.customSFuncs, ...this.items].filter(fn => this.matchesQuery(fn, q)).length;
                if (appMatchCount > 0) {
                    this.resultsContainer.innerHTML = `<div class="search-empty search-empty--switch" id="switchToAppResults" style="cursor:pointer;">No nodes in Main • Click or press <kbd>→</kbd> to view <strong>${appMatchCount}</strong> match(es) in <strong>App Function</strong></div>`;
                    document.getElementById('switchToAppResults')?.addEventListener('click', () => {
                        this.setSection('app');
                        this.input.focus();
                    });
                    return;
                }
            }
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

        if (fnMeta.__isIncludeNode) {
            this.close();
            if (this.onIncludeCreated) this.onIncludeCreated();
            return;
        }

        if (fnMeta.__isCodeNode) {
            this.close();
            if (this.onCodeNodeCreated) this.onCodeNodeCreated();
            return;
        }

        if (fnMeta.__isLineNode) {
            this.close();
            if (this.onLineNodeCreated) this.onLineNodeCreated();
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
