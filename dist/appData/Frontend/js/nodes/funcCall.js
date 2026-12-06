import { executeCefRequest } from './cefRequest.js';

export function buildFunctionCallNode(fnMeta) {
    const returnType = fnMeta.Type || 'void';
    const fnName = fnMeta.Name || 'Unnamed';
    const params = Array.isArray(fnMeta.Parameter) ? fnMeta.Parameter : [];

    const nodeEl = document.createElement('div');
    nodeEl.className = 'bp-node exec-node';

    const paramsHTML = params.length === 0
        ? `<div class="no-params-msg">No input parameters</div>`
        : params.map((p, idx) => `
            <div class="pin-row">
                <label class="pin-label">
                    <span class="pin-label-left">
                        <span class="pin-dot"></span>
                        <span>${p.Name || `arg${idx}`}</span>
                    </span>
                    <span class="pin-type-badge">${p.Type || 'auto'}</span>
                </label>
                <input type="text" 
                       class="inp-param" 
                       data-ptype="${p.Type || 'auto'}" 
                       placeholder="Enter ${p.Type || 'value'}...">
            </div>
        `).join('');

    nodeEl.innerHTML = `
        <div class="bp-header">
            <div class="bp-title">
                <span class="exec-pin"></span>
                <span><span class="node-type-tag">${returnType}</span> : ${fnName}</span>
            </div>
            <button class="btn-remove" title="Remove Node">×</button>
        </div>
        <div class="bp-body">
            ${paramsHTML}
        </div>
        <div class="bp-footer">
            <button class="btn-run">Run</button>
            <div class="node-timing">⏱ Ready</div>
            <div class="response-box">Idle.</div>
        </div>
    `;

    nodeEl.querySelector('.btn-remove').addEventListener('click', () => nodeEl.remove());

    const runBtn = nodeEl.querySelector('.btn-run');
    const timingEl = nodeEl.querySelector('.node-timing');
    const responseBox = nodeEl.querySelector('.response-box');

    runBtn.addEventListener('click', () => {
        const paramInputs = Array.from(nodeEl.querySelectorAll('.inp-param'));
        const paraValues = paramInputs.map(inp => inp.value.trim());
        const paraTypes  = paramInputs.map(inp => inp.dataset.ptype);

        const paraString = `{${paraValues.join(', ')}}`;
        const typeString = `{${paraTypes.join(', ')}}`;

        const url = `app://func?Call=Func&para=${encodeURIComponent(paraString)}&type=${encodeURIComponent(typeString)}&FName=${encodeURIComponent(fnName)}`;
        executeCefRequest(url, runBtn, responseBox, 'Running...', timingEl, 'Ran');
    });

    return nodeEl;
}