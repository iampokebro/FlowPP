import { executeCefRequest } from './cefRequest.js';
import { getRegisteredSFuncs, registerSFunc, subscribeSFuncs } from '../sFuncRegistry.js';

let initNodeCounter = 0;

export function buildInitializerNode() {
    initNodeCounter++;

    const nodeEl = document.createElement('div');
    nodeEl.className = 'bp-node init-node';

    nodeEl.innerHTML = `
        <div class="bp-header">
            <div class="bp-title">
                <span class="exec-pin"></span>
                <span>Function #${initNodeCounter}</span>
            </div>
            <button class="btn-remove" title="Remove Node">×</button>
        </div>
        <div class="bp-body">
            <div class="pin-row">
                <label class="pin-label"><span class="pin-label-left"><span class="pin-dot"></span>FName</span></label>
                <input type="text" class="inp-fname" placeholder="Function Name">
            </div>
            <div class="pin-row">
                <label class="pin-label"><span class="pin-label-left"><span class="pin-dot"></span>FGroup</span></label>
                <input type="text" class="inp-fgroup" placeholder="Function Group">
            </div>
            <div class="pin-row">
                <label class="pin-label"><span class="pin-label-left"><span class="pin-dot"></span>RType</span></label>
                <input type="text" class="inp-rtype" placeholder="Return Type">
            </div>
            <div class="pin-row">
                <label class="pin-label"><span class="pin-label-left"><span class="pin-dot"></span>Import</span></label>
                <input type="text" class="inp-import" placeholder="Imports">
            </div>
            <div class="pin-row">
                <label class="pin-label"><span class="pin-label-left"><span class="pin-dot"></span>Code</span></label>
                <textarea class="inp-code" placeholder="Code..."></textarea>
            </div>
        </div>
        <div class="bp-footer">
            <button class="btn-compile">Compile</button>
            <div class="node-timing">⏱ Ready</div>
            <div class="response-box">Ready.</div>
        </div>
    `;

    const fnameInput = nodeEl.querySelector('.inp-fname');
    const compileBtn = nodeEl.querySelector('.btn-compile');
    const timingEl = nodeEl.querySelector('.node-timing');
    const responseBox = nodeEl.querySelector('.response-box');

    const syncButtonMode = () => {
        const name = fnameInput.value.trim();
        const exists = name && getRegisteredSFuncs().some(fn => fn.Name === name);
        compileBtn.textContent = exists ? 'Update' : 'Compile';
    };

    const unsubscribe = subscribeSFuncs(syncButtonMode);
    fnameInput.addEventListener('input', syncButtonMode);

    nodeEl.querySelector('.btn-remove').addEventListener('click', () => {
        unsubscribe();
        nodeEl.remove();
    });

    compileBtn.addEventListener('click', async () => {
        const rawFName  = fnameInput.value.trim();
        const rawFGroup = nodeEl.querySelector('.inp-fgroup').value.trim();
        const rawRType  = nodeEl.querySelector('.inp-rtype').value.trim();
        const rawImp    = nodeEl.querySelector('.inp-import').value.trim();
        const rawCode   = nodeEl.querySelector('.inp-code').value;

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

    return { element: nodeEl, index: initNodeCounter };
}