import { escapeHtml, buildIdeEditorMarkup, attachIdeEditorBehavior } from './ideEditor.js';
import { removeCodeNodeFunctions, setCustomFunctionsForNode } from '../customFuncRegistry.js';
import { bindHeaderScopeInput, getGlobalScope } from '../scopeRegistry.js';
import { generateNodeId, registerNode, unregisterNode } from '../getID.js';
import { logToConsole } from '../consoleDock.js';

let codeNodeCounter = 0;

export function buildCodeNode() {
    codeNodeCounter++;
    let currentNodeName = `Module${codeNodeCounter}`;

    const nodeEl = document.createElement('div');
    const nodeId = generateNodeId('code');
    nodeEl.className = 'bp-node init-node code-module-node';
    nodeEl.dataset.nodeId = nodeId;

    nodeEl.innerHTML = `
        <div class="bp-header">
            <div class="bp-title">
                <span class="exec-pin exec-pin--custom"></span>
                <span class="node-type-tag">Code</span>
                <span class="code-node-title" title="Double-click to rename">${escapeHtml(currentNodeName)}</span>
                <span class="node-scope-wrap" title="Module Scope ID">S:<input type="number" class="node-scope-inp" min="0" value="${getGlobalScope()}"></span>
            </div>
            <div class="lspace-header-actions">
                <button type="button" class="btn-ide-win btn-ide-find" title="Find in Code (Ctrl+F)">⌕</button>
                <button type="button" class="btn-ide-win btn-ide-min" title="Minimize / Restore">_</button>
                <button type="button" class="btn-ide-win btn-ide-max" title="Fullscreen IDE (Alt+F)">⛶</button>
                <button type="button" class="btn-remove" title="Remove Node">×</button>
            </div>
        </div>
        <div class="bp-body init-body">
            <input type="text" class="inp-priority-mini inp-cn-priority" placeholder="Module Priority (optional, e.g. ModB, ModA)">
            <div class="pin-row ide-code-section">
                <label class="pin-label">
                    <span class="pin-label-left"><span class="pin-dot"></span>C++ Source (#include, constexpr, class, functions)</span>
                    <span class="pin-type-badge">Alt+F Fullscreen • Ctrl+F Find • !func()</span>
                </label>
                ${buildIdeEditorMarkup({
                    placeholder: '// #include <cmath>\n// constexpr double PI = 3.14159265358979;\n// struct Vec2 { double x, y; };\n// double circleArea(double r) { return PI * r * r; }',
                    statusLabel: 'C++20 Module • JIT -> Custom'
                })}
            </div>
            <div class="codenode-fn-list">No compiled functions yet.</div>
        </div>
        <div class="bp-footer init-footer">
            <div class="init-footer-actions">
                <button type="button" class="btn-compile">Compile</button>
                <div class="node-timing">⏱ Ready</div>
            </div>
            <div class="response-box">Ready.</div>
        </div>
    `;

    const titleEl = nodeEl.querySelector('.code-node-title');
    const scopeInp = nodeEl.querySelector('.node-scope-inp');
    const prioInp = nodeEl.querySelector('.inp-cn-priority');
    const codeArea = nodeEl.querySelector('.inp-code');
    const fnListEl = nodeEl.querySelector('.codenode-fn-list');
    const compileBtn = nodeEl.querySelector('.btn-compile');
    const timingEl = nodeEl.querySelector('.node-timing');
    const responseBox = nodeEl.querySelector('.response-box');

    const ideCtrl = attachIdeEditorBehavior(nodeEl);
    const unsubScope = bindHeaderScopeInput(scopeInp);
    let lastCompiledName = currentNodeName;

    // Double-click titlebar name to edit inline
    titleEl.addEventListener('dblclick', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (titleEl.querySelector('.inp-header-rename')) return;

        const prevName = currentNodeName;
        const inp = document.createElement('input');
        inp.type = 'text';
        inp.className = 'inp-header-rename';
        inp.value = prevName;
        titleEl.textContent = '';
        titleEl.appendChild(inp);
        inp.focus();
        inp.select();

        let done = false;
        const finish = (commit) => {
            if (done) return;
            done = true;
            const next = commit ? (inp.value.trim() || prevName) : prevName;
            currentNodeName = next;
            titleEl.textContent = currentNodeName;
        };

        inp.addEventListener('mousedown', (ev) => ev.stopPropagation());
        inp.addEventListener('dblclick', (ev) => ev.stopPropagation());
        inp.addEventListener('keydown', (ev) => {
            ev.stopPropagation();
            if (ev.key === 'Enter') { ev.preventDefault(); finish(true); }
            else if (ev.key === 'Escape') { ev.preventDefault(); finish(false); }
        });
        inp.addEventListener('blur', () => finish(true));
    });

    const renderRegisteredFns = (funcs) => {
        if (!Array.isArray(funcs) || funcs.length === 0) {
            fnListEl.innerHTML = 'Module compiled (types/constexpr only; 0 free functions exported).';
            return;
        }
        fnListEl.innerHTML = funcs.map(f => {
            const pStr = (f.Parameter || []).map(p => `${p[0]} ${p[1]}`).join(', ');
            return `<span class="codenode-fn-pill" title="Call with !${escapeHtml(f.Name)}(...) @ ${escapeHtml(f.Address)}">${escapeHtml(f.Type)} <strong>!${escapeHtml(f.Name)}</strong>(${escapeHtml(pStr)}) <span class="codenode-addr">${escapeHtml(f.Address)}</span></span>`;
        }).join('');
    };

    const compileCodeNode = async () => {
        const nodeName = currentNodeName;
        const code = codeArea.value;
        compileBtn.disabled = true;
        compileBtn.textContent = 'Compiling...';
        timingEl.textContent = '⏱ Compiling...';
        responseBox.style.color = '#fbbf24';
        responseBox.textContent = `Compiling ${nodeName}...`;

        const t0 = performance.now();
        try {
            if (lastCompiledName && lastCompiledName !== nodeName) {
                removeCodeNodeFunctions(lastCompiledName);
                fetch(`app://func?Call=cNode&Cmd=remove&Name=${encodeURIComponent(lastCompiledName)}`).catch(() => {});
            }
            lastCompiledName = nodeName;
            const scopeVal = Math.max(0, parseInt(scopeInp?.value || '1', 10) || 0);
            const modPrioVal = prioInp?.value.trim() || '';
            const url = `app://func?Call=cNode&Cmd=compile&Name=${encodeURIComponent(nodeName)}&Scope=${scopeVal}&Priority=${encodeURIComponent(modPrioVal)}&Code=${encodeURIComponent(code)}`;
            const res = await fetch(url);
            const raw = (await res.text()).trim();
            const elapsed = (performance.now() - t0).toFixed(2);
            timingEl.textContent = `⏱ ${elapsed} ms`;

            const parsed = JSON.parse(raw);
            if (parsed.ok) {
                const count = (parsed.functions || []).length;
                setCustomFunctionsForNode(parsed.codeNode || nodeName, parsed.functions || []);
                renderRegisteredFns(parsed.functions || []);
                responseBox.style.color = '#4ade80';
                responseBox.textContent = `Compiled to Custom (${count} fn${count === 1 ? '' : 's'})`;
                logToConsole(`Code Node [${parsed.codeNode}] compiled in ${elapsed} ms (${count} functions registered to Custom).`);
                return { ok: true };
            }
            const errMsg = parsed.error || 'Compilation failed';
            responseBox.style.color = '#f87171';
            responseBox.textContent = errMsg;
            logToConsole(`Code Node [${nodeName}] Error: ${errMsg}`, true);
            return { ok: false, error: errMsg };
        } catch (err) {
            timingEl.textContent = `⏱ Failed in ${(performance.now() - t0).toFixed(2)} ms`;
            responseBox.style.color = '#f87171';
            responseBox.textContent = `Error: ${err.message}`;
            logToConsole(`Code Node Error: ${err.message}`, true);
            return { ok: false, error: err.message };
        } finally {
            compileBtn.disabled = false;
            compileBtn.textContent = 'Compile';
        }
    };

    compileBtn.addEventListener('click', () => compileCodeNode());

    nodeEl.querySelector('.btn-remove').addEventListener('click', () => {
        removeCodeNodeFunctions(lastCompiledName || currentNodeName);
        fetch(`app://func?Call=cNode&Cmd=remove&Name=${encodeURIComponent(lastCompiledName || currentNodeName)}`).catch(() => {});
        unsubScope();
        ideCtrl.destroy();
        unregisterNode(nodeId);
        nodeEl.remove();
    });

    registerNode(nodeId, nodeEl, {
        getData: () => ({
            nodeType: 'codeNode',
            name: currentNodeName,
            scopeId: Math.max(0, parseInt(scopeInp?.value || '1', 10) || 0),
            priority: prioInp?.value.trim() || '',
            code: codeArea.value
        }),
        setName: (nextName) => {
            currentNodeName = String(nextName || '').trim() || currentNodeName;
            titleEl.textContent = currentNodeName;
        },
        declare: compileCodeNode
    });

    return { element: nodeEl, index: codeNodeCounter, id: nodeId, syncEditor: ideCtrl.syncEditorVisuals };
}
