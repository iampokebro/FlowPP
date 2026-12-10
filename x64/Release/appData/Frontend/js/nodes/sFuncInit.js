import { executeCefRequest } from './cefRequest.js';
import { getRegisteredSFuncs, registerSFunc, subscribeSFuncs } from '../sFuncRegistry.js';
import { escapeHtml, buildIdeEditorMarkup, attachIdeEditorBehavior } from './ideEditor.js';
import { bindHeaderScopeInput, getGlobalScope } from '../scopeRegistry.js';
import { generateNodeId, registerNode, unregisterNode } from '../getID.js';

let initNodeCounter = 0;

export function buildInitializerNode() {
    initNodeCounter++;

    const nodeEl = document.createElement('div');
    const nodeId = generateNodeId('init');
    nodeEl.className = 'bp-node init-node';
    nodeEl.dataset.nodeId = nodeId;

    nodeEl.innerHTML = `
        <div class="bp-header">
            <div class="bp-title">
                <span class="exec-pin"></span>
                <span class="init-node-title">Function #${initNodeCounter}</span>
                <span class="node-scope-wrap" title="Caller Scope ID">S:<input type="number" class="node-scope-inp" min="0" value="${getGlobalScope()}"></span>
            </div>
            <div class="lspace-header-actions">
                <button type="button" class="btn-ide-win btn-ide-find" title="Find in Code (Ctrl+F)">⌕</button>
                <button type="button" class="btn-ide-win btn-ide-min" title="Minimize / Restore">_</button>
                <button type="button" class="btn-ide-win btn-ide-max" title="Fullscreen IDE (Alt+F)">⛶</button>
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
                    <label class="pin-label"><span class="pin-label-left"><span class="pin-dot"></span>Import (#include / $group)</span></label>
                    <input type="text" class="inp-import" placeholder="iostream.h, cmath, $mygroup">
                </div>
                <div class="pin-row" style="grid-column:1/-1;">
                    <input type="text" class="inp-priority-mini inp-init-priority" placeholder="Module Priority (optional, e.g. ModB, ModA)">
                </div>
            </div>
            <div class="pin-row ide-code-section">
                <label class="pin-label">
                    <span class="pin-label-left"><span class="pin-dot"></span>Code (C++ / $var / !fn)</span>
                    <span class="pin-type-badge">Alt+F Fullscreen • Ctrl+F Find • $var</span>
                </label>
                ${buildIdeEditorMarkup({ placeholder: '// int k = $varName; return k + 1;\n// or call Code Node: return !customFunc(...);' })}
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
    const prioInput = nodeEl.querySelector('.inp-init-priority');
    const scopeInput = nodeEl.querySelector('.node-scope-inp');
    const codeArea = nodeEl.querySelector('.inp-code');
    const compileBtn = nodeEl.querySelector('.btn-compile');
    const timingEl = nodeEl.querySelector('.node-timing');
    const responseBox = nodeEl.querySelector('.response-box');

    const ideCtrl = attachIdeEditorBehavior(nodeEl);
    const unsubScope = bindHeaderScopeInput(scopeInput);

    const syncButtonMode = () => {
        const name = fnameInput.value.trim();
        const rtype = rtypeInput.value.trim();
        const exists = name && getRegisteredSFuncs().some(fn => fn.Name === name);
        compileBtn.textContent = exists ? 'Update' : 'Compile';
        titleEl.innerHTML = name
            ? `<span class="node-type-tag">${escapeHtml(rtype || 'void')}</span> : ${escapeHtml(name)}`
            : `Function #${initNodeCounter}`;
    };

    const unsubscribe = subscribeSFuncs(syncButtonMode);
    fnameInput.addEventListener('input', syncButtonMode);
    rtypeInput.addEventListener('input', syncButtonMode);

    nodeEl.querySelector('.btn-remove').addEventListener('click', () => {
        unsubScope();
        ideCtrl.destroy();
        unsubscribe();
        unregisterNode(nodeId);
        nodeEl.remove();
    });

    const compileSFunc = async () => {
        const rawFName = fnameInput.value.trim();
        const rawFGroup = fgroupInput.value.trim();
        const rawRType = rtypeInput.value.trim();
        const rawImp = importInput.value.trim();
        const modPrioVal = prioInput?.value.trim() || '';
        const scopeVal = Math.max(0, parseInt(scopeInput?.value || '1', 10) || 0);
        const rawCode = codeArea.value;

        if (!rawFName) {
            responseBox.style.color = '#f87171';
            responseBox.textContent = 'Function name required';
            return { ok: false, error: 'Function name required' };
        }

        const isUpdate = rawFName && getRegisteredSFuncs().some(fn => fn.Name === rawFName);
        const url = `app://func?Call=iFunc&FName=${encodeURIComponent(rawFName)}&FGroup=${encodeURIComponent(rawFGroup)}&RType=${encodeURIComponent(rawRType)}&Scope=${scopeVal}&Priority=${encodeURIComponent(modPrioVal)}&Import=${encodeURIComponent(rawImp)}&Code=${encodeURIComponent(rawCode)}`;
        const result = await executeCefRequest(
            url,
            compileBtn,
            responseBox,
            isUpdate ? 'Updating...' : 'Compiling...',
            timingEl,
            isUpdate ? 'Updated' : 'Compiled'
        );
        if (result.ok && (result.text === 'Successful' || result.text === 'Updated')) {
            registerSFunc({
                Name: rawFName,
                Group: rawFGroup,
                Type: rawRType || 'void',
                Import: rawImp
            });
            syncButtonMode();
            return { ok: true };
        }
        return { ok: false, error: result.text || 'Compile failed' };
    };

    registerNode(nodeId, nodeEl, {
        getData: () => ({
            nodeType: 'funcInit',
            fName: fnameInput.value.trim(),
            fGroup: fgroupInput.value.trim(),
            rType: rtypeInput.value.trim() || 'void',
            scopeId: Math.max(0, parseInt(scopeInput?.value || '1', 10) || 0),
            priority: prioInput?.value.trim() || '',
            imports: importInput.value.trim(),
            code: codeArea.value
        }),
        declare: compileSFunc
    });

    compileBtn.addEventListener('click', () => compileSFunc());

    return { element: nodeEl, index: initNodeCounter, id: nodeId, syncEditor: ideCtrl.syncEditorVisuals };
}
