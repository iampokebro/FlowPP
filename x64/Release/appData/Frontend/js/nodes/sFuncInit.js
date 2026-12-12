import { executeCefRequest } from './cefRequest.js';
import { getRegisteredSFuncs, registerSFunc, subscribeSFuncs } from '../sFuncRegistry.js';
import { escapeHtml, buildIdeEditorMarkup, attachIdeEditorBehavior } from './ideEditor.js';
import { bindHeaderScopeInput, getGlobalScope } from '../scopeRegistry.js';
import { createCompileState, ensureNodesCompiledForCall } from '../compileGuard.js';
import { generateNodeId, registerNode, unregisterNode } from '../getID.js';

let initNodeCounter = 0;

export function buildInitializerNode({ dimension = 'coding' } = {}) {
    initNodeCounter++;
    const dim = String(dimension || '').trim().toLowerCase() === 'gpu' ? 'gpu' : 'coding';
    const isGpu = dim === 'gpu';

    const nodeEl = document.createElement('div');
    const nodeId = generateNodeId('init');
    nodeEl.className = `bp-node init-node${isGpu ? ' gpu-dim-node' : ''}`;
    nodeEl.dataset.nodeId = nodeId;
    nodeEl.dataset.dimension = dim;

    nodeEl.innerHTML = `
        <div class="bp-header">
            <div class="bp-title">
                <span class="exec-pin"></span>
                <span class="init-node-title">${isGpu ? `GPU Function #${initNodeCounter}` : `Function #${initNodeCounter}`}</span>
                ${isGpu ? '<span class="ws-dim-badge is-gpu">GPU</span>' : ''}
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
                <div class="pin-row" style="${isGpu ? 'display:none;' : ''}">
                    <label class="pin-label"><span class="pin-label-left"><span class="pin-dot"></span>Import</span></label>
                    <input type="text" class="inp-import" placeholder="Header or $group">
                </div>
                <div class="pin-row" style="${isGpu ? 'display:none;' : 'grid-column:1/-1;'}">
                    <input type="text" class="inp-priority-mini inp-init-priority" placeholder="Module priority">
                </div>
            </div>
            <div class="pin-row ide-code-section">
                <label class="pin-label">
                    <span class="pin-label-left"><span class="pin-dot"></span>${isGpu ? 'Kernel Code' : 'Code'}</span>
                    <span class="pin-type-badge">${isGpu ? 'OpenCL C99' : 'C++'}</span>
                </label>
                ${buildIdeEditorMarkup({
                    placeholder: isGpu ? '// Kernel body...' : '// Function body...',
                    statusLabel: isGpu ? 'OpenCL C99' : 'C++'
                })}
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
            : (isGpu ? `GPU Function #${initNodeCounter}` : `Function #${initNodeCounter}`);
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

        // Compile any edited Code Nodes first so !fn() calls resolve against fresh modules
        const depCheck = await ensureNodesCompiledForCall({
            dimension: dim,
            targetKind: 'codeNode',
            excludeNodeId: nodeId
        });
        if (!depCheck.ok) {
            responseBox.style.color = '#f87171';
            responseBox.textContent = depCheck.error;
            return { ok: false, error: depCheck.error };
        }

        const isUpdate = rawFName && getRegisteredSFuncs().some(fn => fn.Name === rawFName);
        const url = isGpu
            ? `app://func?Call=gpu&CMD=compileFunc&FName=${encodeURIComponent(rawFName)}&FGroup=${encodeURIComponent(rawFGroup)}&RType=${encodeURIComponent(rawRType)}&Code=${encodeURIComponent(rawCode)}`
            : `app://func?Call=iFunc&FName=${encodeURIComponent(rawFName)}&FGroup=${encodeURIComponent(rawFGroup)}&RType=${encodeURIComponent(rawRType)}&Scope=${scopeVal}&Priority=${encodeURIComponent(modPrioVal)}&Import=${encodeURIComponent(rawImp)}&Code=${encodeURIComponent(rawCode)}`;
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
                Import: rawImp,
                Dimension: dim
            });
            syncButtonMode();
            return { ok: true };
        }
        return { ok: false, error: result.text || 'Compile failed' };
    };

    const compileGuard = createCompileState(
        () => JSON.stringify({
            fName: fnameInput.value.trim(),
            fGroup: fgroupInput.value.trim(),
            rType: rtypeInput.value.trim() || 'void',
            dim,
            scopeId: Math.max(0, parseInt(scopeInput?.value || '1', 10) || 0),
            priority: prioInput?.value.trim() || '',
            imports: importInput.value.trim(),
            code: codeArea.value
        }),
        compileSFunc,
        (dirty) => {
            compileBtn.classList.toggle('is-dirty', dirty);
        }
    );

    [fnameInput, fgroupInput, rtypeInput, importInput, prioInput, scopeInput, codeArea].forEach(el => {
        el?.addEventListener('input', () => compileGuard.syncDirtyUi());
    });
    compileGuard.syncDirtyUi();

    registerNode(nodeId, nodeEl, {
        getData: () => ({
            nodeType: 'funcInit',
            dimension: dim,
            fName: fnameInput.value.trim(),
            fGroup: fgroupInput.value.trim(),
            rType: rtypeInput.value.trim() || 'void',
            scopeId: Math.max(0, parseInt(scopeInput?.value || '1', 10) || 0),
            priority: prioInput?.value.trim() || '',
            imports: importInput.value.trim(),
            code: codeArea.value
        }),
        isDirty: compileGuard.isDirty,
        markCompiled: compileGuard.markCompiled,
        ensureCompiled: compileGuard.ensureCompiled,
        declare: () => compileGuard.ensureCompiled()
    });

    compileBtn.addEventListener('click', () => compileGuard.ensureCompiled({ force: true }));

    return { element: nodeEl, index: initNodeCounter, id: nodeId, syncEditor: ideCtrl.syncEditorVisuals };
}
