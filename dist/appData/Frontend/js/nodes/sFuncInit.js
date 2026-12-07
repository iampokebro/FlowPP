import { executeCefRequest } from './cefRequest.js';
import { getRegisteredSFuncs, registerSFunc, subscribeSFuncs } from '../sFuncRegistry.js';

let initNodeCounter = 0;

const CPP_KEYWORDS = new Set([
    'if', 'else', 'for', 'while', 'do', 'switch', 'case', 'default', 'break', 'continue',
    'return', 'auto', 'const', 'constexpr', 'consteval', 'static', 'inline', 'extern',
    'struct', 'class', 'enum', 'union', 'public', 'private', 'protected', 'virtual',
    'override', 'final', 'namespace', 'using', 'typedef', 'template', 'typename',
    'sizeof', 'alignof', 'decltype', 'nullptr', 'true', 'false', 'this', 'new', 'delete',
    'try', 'catch', 'throw', 'noexcept', 'operator'
]);

const CPP_TYPES = new Set([
    'void', 'int', 'float', 'double', 'char', 'bool', 'long', 'short', 'unsigned',
    'signed', 'size_t', 'ptrdiff_t', 'int8_t', 'int16_t', 'int32_t', 'int64_t',
    'uint8_t', 'uint16_t', 'uint32_t', 'uint64_t', 'string', 'vector', 'std',
    'ManagerVariable', 'Var'
]);

function escapeHtml(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

function getFullscreenHost() {
    let host = document.getElementById('ideFullscreenHost');
    if (!host) {
        host = document.createElement('div');
        host.id = 'ideFullscreenHost';
        host.className = 'ide-fullscreen-host hidden';
        document.body.appendChild(host);
    }
    return host;
}

function highlightCppLineAware(code) {
    // Single-pass lexical tokenizer so replacements never corrupt HTML spans
    const tokenRegex = /(\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|^\s*#[^\n]*|[%$][A-Za-z_]\w*|@\d*|\b0x[0-9a-fA-F]+\b|\b\d+(?:\.\d+)?[fFuUlL]*\b|\b[A-Za-z_]\w*\b)/gm;
    let out = '';
    let lastIndex = 0;
    let match;

    while ((match = tokenRegex.exec(code)) !== null) {
        if (match.index > lastIndex) {
            out += escapeHtml(code.slice(lastIndex, match.index));
        }
        const tok = match[0];
        let cls = '';
        if (tok.startsWith('//') || tok.startsWith('/*')) {
            cls = 'tok-comment';
        } else if (tok.startsWith('"') || tok.startsWith("'")) {
            cls = 'tok-string';
        } else if (tok.trimStart().startsWith('#')) {
            cls = 'tok-preproc';
        } else if (tok.startsWith('%') || tok.startsWith('$') || tok.startsWith('@')) {
            cls = 'tok-flow';
        } else if (/^\d|^0x/i.test(tok)) {
            cls = 'tok-number';
        } else if (CPP_KEYWORDS.has(tok)) {
            cls = 'tok-kw';
        } else if (CPP_TYPES.has(tok)) {
            cls = 'tok-type';
        }
        out += cls ? `<span class="${cls}">${escapeHtml(tok)}</span>` : escapeHtml(tok);
        lastIndex = tokenRegex.lastIndex;
    }

    if (lastIndex < code.length) {
        out += escapeHtml(code.slice(lastIndex));
    }
    // Preserve trailing empty line height cleanly in <pre>
    if (code.endsWith('\n') || code.length === 0) out += ' ';
    return out;
}

function highlightWithSearchOverlay(code, query, caseSensitive, currentStart, currentEnd) {
    if (!query) return highlightCppLineAware(code);

    const hay = caseSensitive ? code : code.toLowerCase();
    const needle = caseSensitive ? query : query.toLowerCase();
    const qLen = needle.length;
    if (qLen === 0) return highlightCppLineAware(code);

    let out = '';
    let pos = 0;
    while (pos <= hay.length) {
        const idx = hay.indexOf(needle, pos);
        if (idx === -1) {
            out += highlightCppLineAware(code.slice(pos));
            break;
        }
        if (idx > pos) {
            out += highlightCppLineAware(code.slice(pos, idx));
        }
        const hitText = escapeHtml(code.slice(idx, idx + qLen));
        const isCurrent = idx === currentStart && (idx + qLen) === currentEnd;
        out += `<mark class="ide-find-hit${isCurrent ? ' current' : ''}">${hitText}</mark>`;
        pos = idx + qLen;
    }
    return out;
}

export function buildInitializerNode() {
    initNodeCounter++;

    const nodeEl = document.createElement('div');
    nodeEl.className = 'bp-node init-node';

    nodeEl.innerHTML = `
        <div class="bp-header">
            <div class="bp-title">
                <span class="exec-pin"></span>
                <span class="init-node-title">Function #${initNodeCounter}</span>
            </div>
            <div class="lspace-header-actions">
                <button type="button" class="btn-ide-win btn-ide-find" title="Find in Code (Ctrl+F)">⌕</button>
                <button type="button" class="btn-ide-win btn-ide-min" title="Minimize / Restore">_</button>
                <button type="button" class="btn-ide-win btn-ide-max" title="Fullscreen IDE">⛶</button>
                <button type="button" class="btn-remove" title="Remove Node">×</button>
            </div>
        </div>
        <div class="bp-body init-body">
            <div class="init-meta-grid">
                <div class="pin-row">
                    <label class="pin-label"><span class="pin-label-left"><span class="pin-dot"></span>FName</span></label>
                    <input type="text" class="inp-fname" placeholder="Function Name">
                </div>
                <div class="pin-row">
                    <label class="pin-label"><span class="pin-label-left"><span class="pin-dot"></span>FGroup</span></label>
                    <input type="text" class="inp-fgroup" placeholder="Group">
                </div>
                <div class="pin-row">
                    <label class="pin-label"><span class="pin-label-left"><span class="pin-dot"></span>RType</span></label>
                    <input type="text" class="inp-rtype" placeholder="Return Type">
                </div>
                <div class="pin-row">
                    <label class="pin-label"><span class="pin-label-left"><span class="pin-dot"></span>Import</span></label>
                    <input type="text" class="inp-import" placeholder="Imports (e.g. int a)">
                </div>
            </div>
            <div class="pin-row ide-code-section">
                <label class="pin-label">
                    <span class="pin-label-left"><span class="pin-dot"></span>Code (C++ / SmartFunc)</span>
                    <span class="pin-type-badge">Ctrl+F Find • Tab Indent</span>
                </label>
                <div class="ide-editor-wrap">
                    <div class="ide-find-bar hidden">
                        <input type="text" class="inp-ide-find" placeholder="Find..." autocomplete="off">
                        <span class="ide-find-count">0/0</span>
                        <button type="button" class="btn-ide-find-opt btn-find-case" title="Match Case">Aa</button>
                        <button type="button" class="btn-ide-find-opt btn-find-prev" title="Previous Match">↑</button>
                        <button type="button" class="btn-ide-find-opt btn-find-next" title="Next Match (Enter)">↓</button>
                        <input type="text" class="inp-ide-replace" placeholder="Replace..." autocomplete="off">
                        <button type="button" class="btn-ide-find-opt btn-find-replace" title="Replace Current">Rep</button>
                        <button type="button" class="btn-ide-find-opt btn-find-replace-all" title="Replace All">All</button>
                        <button type="button" class="btn-ide-find-opt btn-find-close" title="Close (Esc)">×</button>
                    </div>
                    <div class="ide-editor-main">
                        <div class="ide-gutter" aria-hidden="true">1</div>
                        <div class="ide-code-stage">
                            <pre class="ide-highlight" aria-hidden="true"></pre>
                            <textarea class="inp-code ide-textarea" spellcheck="false" placeholder="// Write C++ SmartFunction code...&#10;// %localVar, $globalVar, @returnVal"></textarea>
                        </div>
                    </div>
                    <div class="ide-statusbar">
                        <span class="ide-cursor-pos">Ln 1, Col 1</span>
                        <span>C++23 • LLVM JIT • Spaces: 4</span>
                    </div>
                </div>
            </div>
        </div>
        <div class="bp-footer init-footer">
            <div class="init-footer-actions">
                <button type="button" class="btn-compile">Compile</button>
                <div class="node-timing">⏱ Ready</div>
            </div>
            <div class="response-box">Ready.</div>
        </div>
    `;

    const titleEl = nodeEl.querySelector('.init-node-title');
    const fnameInput = nodeEl.querySelector('.inp-fname');
    const fgroupInput = nodeEl.querySelector('.inp-fgroup');
    const rtypeInput = nodeEl.querySelector('.inp-rtype');
    const importInput = nodeEl.querySelector('.inp-import');
    const codeArea = nodeEl.querySelector('.inp-code');
    const highlightPre = nodeEl.querySelector('.ide-highlight');
    const gutterEl = nodeEl.querySelector('.ide-gutter');
    const cursorPosEl = nodeEl.querySelector('.ide-cursor-pos');

    const findBar = nodeEl.querySelector('.ide-find-bar');
    const findInput = nodeEl.querySelector('.inp-ide-find');
    const findCountEl = nodeEl.querySelector('.ide-find-count');
    const findCaseBtn = nodeEl.querySelector('.btn-find-case');
    const findPrevBtn = nodeEl.querySelector('.btn-find-prev');
    const findNextBtn = nodeEl.querySelector('.btn-find-next');
    const replaceInput = nodeEl.querySelector('.inp-ide-replace');
    const replaceBtn = nodeEl.querySelector('.btn-find-replace');
    const replaceAllBtn = nodeEl.querySelector('.btn-find-replace-all');
    const findCloseBtn = nodeEl.querySelector('.btn-find-close');

    const minBtn = nodeEl.querySelector('.btn-ide-min');
    const maxBtn = nodeEl.querySelector('.btn-ide-max');
    const findToggleBtn = nodeEl.querySelector('.btn-ide-find');
    const compileBtn = nodeEl.querySelector('.btn-compile');
    const timingEl = nodeEl.querySelector('.node-timing');
    const responseBox = nodeEl.querySelector('.response-box');

    let savedCanvasState = null;
    let isMinimized = false;
    let isFullscreen = false;
    let caseSensitive = false;
    let findMatches = [];
    let currentMatchIdx = -1;

    const syncButtonMode = () => {
        const name = fnameInput.value.trim();
        const rtype = rtypeInput.value.trim();
        const exists = name && getRegisteredSFuncs().some(fn => fn.Name === name);
        compileBtn.textContent = exists ? 'Update' : 'Compile';
        titleEl.innerHTML = name
            ? `<span class="node-type-tag">${escapeHtml(rtype || 'void')}</span> : ${escapeHtml(name)}`
            : `Function #${initNodeCounter}`;
    };

    const updateCursorInfo = () => {
        const val = codeArea.value;
        const pos = codeArea.selectionStart || 0;
        const before = val.slice(0, pos);
        const lines = before.split('\n');
        const ln = lines.length;
        const col = lines[lines.length - 1].length + 1;
        cursorPosEl.textContent = `Ln ${ln}, Col ${col}`;
    };

    const computeFindMatches = () => {
        const q = findInput.value;
        findMatches = [];
        if (findBar.classList.contains('hidden') || !q) {
            currentMatchIdx = -1;
            findCountEl.textContent = '0/0';
            return;
        }
        const text = codeArea.value;
        const hay = caseSensitive ? text : text.toLowerCase();
        const needle = caseSensitive ? q : q.toLowerCase();
        let idx = 0;
        while ((idx = hay.indexOf(needle, idx)) !== -1) {
            findMatches.push({ start: idx, end: idx + needle.length });
            idx += Math.max(1, needle.length);
        }
        if (findMatches.length === 0) {
            currentMatchIdx = -1;
            findCountEl.textContent = '0/0';
        } else {
            if (currentMatchIdx < 0 || currentMatchIdx >= findMatches.length) {
                currentMatchIdx = 0;
            }
            findCountEl.textContent = `${currentMatchIdx + 1}/${findMatches.length}`;
        }
    };

    const syncEditorVisuals = () => {
        const text = codeArea.value;
        const lineCount = Math.max(1, text.split('\n').length);

        let gutterHtml = '';
        for (let i = 1; i <= lineCount; i++) {
            gutterHtml += (i === lineCount ? `${i}` : `${i}\n`);
        }
        gutterEl.textContent = gutterHtml;

        const q = findBar.classList.contains('hidden') ? '' : findInput.value;
        const activeHit = (currentMatchIdx >= 0 && findMatches[currentMatchIdx]) ? findMatches[currentMatchIdx] : null;
        highlightPre.innerHTML = highlightWithSearchOverlay(
            text,
            q,
            caseSensitive,
            activeHit?.start ?? -1,
            activeHit?.end ?? -1
        );

        highlightPre.scrollTop = codeArea.scrollTop;
        highlightPre.scrollLeft = codeArea.scrollLeft;
        gutterEl.scrollTop = codeArea.scrollTop;
        updateCursorInfo();
    };

    const scrollMatchIntoView = (match) => {
        if (!match) return;
        codeArea.focus();
        codeArea.setSelectionRange(match.start, match.end);
        const lineBefore = codeArea.value.slice(0, match.start).split('\n').length - 1;
        const targetTop = Math.max(0, lineBefore * 20 - codeArea.clientHeight * 0.35);
        codeArea.scrollTop = targetTop;
        syncEditorVisuals();
    };

    const jumpFind = (delta) => {
        computeFindMatches();
        if (findMatches.length === 0) {
            syncEditorVisuals();
            return;
        }
        currentMatchIdx = (currentMatchIdx + delta + findMatches.length) % findMatches.length;
        findCountEl.textContent = `${currentMatchIdx + 1}/${findMatches.length}`;
        scrollMatchIntoView(findMatches[currentMatchIdx]);
    };

    const openFindBar = () => {
        if (isMinimized) toggleMinimize(false);
        findBar.classList.remove('hidden');
        const sel = codeArea.value.slice(codeArea.selectionStart, codeArea.selectionEnd);
        if (sel && !sel.includes('\n')) {
            findInput.value = sel;
        }
        computeFindMatches();
        syncEditorVisuals();
        findInput.focus();
        findInput.select();
    };

    const closeFindBar = () => {
        findBar.classList.add('hidden');
        findMatches = [];
        currentMatchIdx = -1;
        syncEditorVisuals();
        codeArea.focus();
    };

    const toggleMinimize = (forceState = null) => {
        const next = forceState !== null ? forceState : !isMinimized;
        if (next && isFullscreen) {
            toggleFullscreen(false);
        }
        isMinimized = next;
        nodeEl.classList.toggle('init-node--minimized', isMinimized);
        minBtn.textContent = isMinimized ? '▢' : '_';
        minBtn.title = isMinimized ? 'Restore' : 'Minimize';
    };

    const toggleFullscreen = (forceState = null) => {
        const next = forceState !== null ? forceState : !isFullscreen;
        if (next === isFullscreen) return;

        if (next) {
            if (isMinimized) toggleMinimize(false);
            savedCanvasState = {
                parent: nodeEl.parentNode,
                left: nodeEl.style.left,
                top: nodeEl.style.top,
                zIndex: nodeEl.style.zIndex
            };
            const host = getFullscreenHost();
            host.classList.remove('hidden');
            host.appendChild(nodeEl);
            nodeEl.classList.add('init-node--fullscreen');
            isFullscreen = true;
            maxBtn.textContent = '❐';
            maxBtn.title = 'Exit Fullscreen (Esc)';
            setTimeout(() => {
                syncEditorVisuals();
                codeArea.focus();
            }, 15);
        } else {
            const host = document.getElementById('ideFullscreenHost');
            nodeEl.classList.remove('init-node--fullscreen');
            if (savedCanvasState?.parent) {
                savedCanvasState.parent.appendChild(nodeEl);
                nodeEl.style.left = savedCanvasState.left;
                nodeEl.style.top = savedCanvasState.top;
                nodeEl.style.zIndex = savedCanvasState.zIndex;
            }
            if (host && host.children.length === 0) {
                host.classList.add('hidden');
            }
            isFullscreen = false;
            maxBtn.textContent = '⛶';
            maxBtn.title = 'Fullscreen IDE';
            syncEditorVisuals();
        }
    };

    // IDE Editor Keyboard Ergonomics: Tab indent, Shift+Tab unindent, Auto-indent, Auto-pairs, Ctrl+F
    codeArea.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
            e.preventDefault();
            e.stopPropagation();
            openFindBar();
            return;
        }

        const start = codeArea.selectionStart;
        const end = codeArea.selectionEnd;
        const val = codeArea.value;

        if (e.key === 'Tab') {
            e.preventDefault();
            if (e.shiftKey) {
                const lineStart = val.lastIndexOf('\n', start - 1) + 1;
                const lineSlice = val.slice(lineStart, end);
                const dedented = lineSlice.replace(/^ {1,4}|\t/gm, '');
                const diff = lineSlice.length - dedented.length;
                codeArea.value = val.slice(0, lineStart) + dedented + val.slice(end);
                codeArea.setSelectionRange(Math.max(lineStart, start - Math.min(4, diff)), Math.max(lineStart, end - diff));
            } else {
                codeArea.value = val.slice(0, start) + '    ' + val.slice(end);
                codeArea.setSelectionRange(start + 4, start + 4);
            }
            computeFindMatches();
            syncEditorVisuals();
            return;
        }

        if (e.key === 'Enter' && start === end) {
            const lineStart = val.lastIndexOf('\n', start - 1) + 1;
            const currentLine = val.slice(lineStart, start);
            const baseIndent = currentLine.match(/^\s*/)?.[0] || '';
            const extra = currentLine.trimEnd().endsWith('{') ? '    ' : '';
            const nextChar = val[start];

            e.preventDefault();
            if (extra && nextChar === '}') {
                const insert = `\n${baseIndent}${extra}\n${baseIndent}`;
                codeArea.value = val.slice(0, start) + insert + val.slice(end);
                const cursor = start + 1 + baseIndent.length + extra.length;
                codeArea.setSelectionRange(cursor, cursor);
            } else {
                const insert = `\n${baseIndent}${extra}`;
                codeArea.value = val.slice(0, start) + insert + val.slice(end);
                const cursor = start + insert.length;
                codeArea.setSelectionRange(cursor, cursor);
            }
            computeFindMatches();
            syncEditorVisuals();
            return;
        }

        const pairs = { '(': ')', '{': '}', '[': ']', '"': '"', "'": "'" };
        if (pairs[e.key] && !e.ctrlKey && !e.altKey) {
            e.preventDefault();
            const sel = val.slice(start, end);
            codeArea.value = val.slice(0, start) + e.key + sel + pairs[e.key] + val.slice(end);
            codeArea.setSelectionRange(start + 1, end + 1);
            computeFindMatches();
            syncEditorVisuals();
        }
    });

    // Global shortcut inside node & fullscreen IDE
    nodeEl.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
            e.preventDefault();
            e.stopPropagation();
            openFindBar();
        } else if (e.key === 'Escape') {
            if (!findBar.classList.contains('hidden')) {
                e.preventDefault();
                e.stopPropagation();
                closeFindBar();
            } else if (isFullscreen) {
                e.preventDefault();
                e.stopPropagation();
                toggleFullscreen(false);
            }
        }
    });

    const handleFindShortcutFullscreen = (e) => {
        if (!isFullscreen) return;
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
            e.preventDefault();
            e.stopPropagation();
            openFindBar();
        }
    };
    window.addEventListener('keydown', handleFindShortcutFullscreen);

    codeArea.addEventListener('input', () => {
        computeFindMatches();
        syncEditorVisuals();
    });
    codeArea.addEventListener('scroll', () => {
        highlightPre.scrollTop = codeArea.scrollTop;
        highlightPre.scrollLeft = codeArea.scrollLeft;
        gutterEl.scrollTop = codeArea.scrollTop;
    });
    codeArea.addEventListener('click', updateCursorInfo);
    codeArea.addEventListener('keyup', updateCursorInfo);

    findInput.addEventListener('input', () => {
        currentMatchIdx = 0;
        computeFindMatches();
        syncEditorVisuals();
    });
    findInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            jumpFind(e.shiftKey ? -1 : 1);
        } else if (e.key === 'Escape') {
            e.preventDefault();
            closeFindBar();
        }
    });
    findCaseBtn.addEventListener('click', () => {
        caseSensitive = !caseSensitive;
        findCaseBtn.classList.toggle('active', caseSensitive);
        currentMatchIdx = 0;
        computeFindMatches();
        syncEditorVisuals();
    });
    findPrevBtn.addEventListener('click', () => jumpFind(-1));
    findNextBtn.addEventListener('click', () => jumpFind(1));
    findCloseBtn.addEventListener('click', closeFindBar);

    replaceBtn.addEventListener('click', () => {
        computeFindMatches();
        if (currentMatchIdx < 0 || !findMatches[currentMatchIdx]) return;
        const m = findMatches[currentMatchIdx];
        const rep = replaceInput.value;
        codeArea.value = codeArea.value.slice(0, m.start) + rep + codeArea.value.slice(m.end);
        computeFindMatches();
        syncEditorVisuals();
    });

    replaceAllBtn.addEventListener('click', () => {
        const q = findInput.value;
        if (!q) return;
        const rep = replaceInput.value;
        if (caseSensitive) {
            codeArea.value = codeArea.value.split(q).join(rep);
        } else {
            const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            codeArea.value = codeArea.value.replace(new RegExp(escaped, 'gi'), rep);
        }
        computeFindMatches();
        syncEditorVisuals();
    });

    findToggleBtn.addEventListener('click', () => {
        if (findBar.classList.contains('hidden')) openFindBar();
        else closeFindBar();
    });
    minBtn.addEventListener('click', () => toggleMinimize());
    maxBtn.addEventListener('click', () => toggleFullscreen());

    const unsubscribe = subscribeSFuncs(syncButtonMode);
    fnameInput.addEventListener('input', syncButtonMode);
    rtypeInput.addEventListener('input', syncButtonMode);

    nodeEl.querySelector('.btn-remove').addEventListener('click', () => {
        if (isFullscreen) toggleFullscreen(false);
        window.removeEventListener('keydown', handleFindShortcutFullscreen);
        unsubscribe();
        nodeEl.remove();
    });

    compileBtn.addEventListener('click', async () => {
        const rawFName = fnameInput.value.trim();
        const rawFGroup = fgroupInput.value.trim();
        const rawRType = rtypeInput.value.trim();
        const rawImp = importInput.value.trim();
        const rawCode = codeArea.value;

        const isUpdate = rawFName && getRegisteredSFuncs().some(fn => fn.Name === rawFName);
        const url = `app://func?Call=iFunc&FName=${encodeURIComponent(rawFName)}&FGroup=${encodeURIComponent(rawFGroup)}&RType=${encodeURIComponent(rawRType)}&Import=${encodeURIComponent(rawImp)}&Code=${encodeURIComponent(rawCode)}`;
        const result = await executeCefRequest(
            url,
            compileBtn,
            responseBox,
            isUpdate ? 'Updating...' : 'Compiling...',
            timingEl,
            isUpdate ? 'Updated' : 'Compiled'
        );
        if (result.ok && (result.text === 'Successful' || result.text === 'Updated') && rawFName) {
            registerSFunc({
                Name: rawFName,
                Group: rawFGroup,
                Type: rawRType || 'void',
                Import: rawImp
            });
            syncButtonMode();
        }
    });

    // Expose refresh hook so callers populating initial code sync the highlight layer
    nodeEl._syncIdeEditor = syncEditorVisuals;
    setTimeout(syncEditorVisuals, 0);

    return { element: nodeEl, index: initNodeCounter, syncEditor: syncEditorVisuals };
}
