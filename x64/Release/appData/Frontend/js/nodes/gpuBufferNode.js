import { generateNodeId, registerNode, unregisterNode } from '../getID.js';

let gpuBufCounter = 0;

function esc(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
}

export function buildGpuBufferNode({
    name = '',
    elemType = 'float',
    size = 64,
    fill = ''
} = {}) {
    gpuBufCounter++;
    const initialName = (name || `buf${gpuBufCounter}`).trim();
    const initialType = (elemType === 'int' || elemType === 'double') ? elemType : 'float';
    const initialSize = Math.max(1, parseInt(size, 10) || 64);

    const nodeEl = document.createElement('div');
    const nodeId = generateNodeId('gpubuf');
    nodeEl.className = 'bp-node var-node var-init-node gpu-dim-node gpu-buffer-node';
    nodeEl.dataset.nodeId = nodeId;
    nodeEl.dataset.dimension = 'gpu';

    nodeEl.innerHTML = `
        <div class="bp-header">
            <div class="bp-title">
                <span class="exec-pin"></span>
                <span class="var-node-title">Buffer : ${esc(initialName)}</span>
                <span class="ws-dim-badge is-gpu">GPU VRAM</span>
            </div>
            <div class="lspace-header-actions">
                <div class="bp-socket-stack">
                    <div class="bp-socket-row">
                        <span class="socket-label socket-label--data">Ptr</span>
                        <span class="wire-pin wire-pin--data wire-pin--out wire-out"
                              data-pin="out"
                              data-pin-kind="data"
                              data-pin-name="buf_out"
                              title="Buffer Preview / Reference"></span>
                    </div>
                </div>
                <button type="button" class="btn-remove" title="Remove Node">×</button>
            </div>
        </div>
        <div class="bp-body var-body-compact">
            <div class="var-row-2col">
                <select class="lspace-input inp-gbuf-type">
                    <option value="float" ${initialType === 'float' ? 'selected' : ''}>float[]</option>
                    <option value="int" ${initialType === 'int' ? 'selected' : ''}>int[]</option>
                    <option value="double" ${initialType === 'double' ? 'selected' : ''}>double[]</option>
                </select>
                <input type="text" class="inp-var-name inp-gbuf-name" value="${esc(initialName)}" placeholder="Buffer name">
            </div>
            <div class="var-row-2col cvar-size-row" style="margin-top:4px;">
                <input type="number" class="lspace-input inp-gbuf-size" min="1" max="16777216" value="${initialSize}" title="Element Count">
                <input type="text" class="inp-var-val inp-gbuf-fill" value="${esc(fill)}" placeholder="Values">
            </div>
            <div class="var-row-action" style="margin-top:4px;">
                <button type="button" class="btn-var-exec btn-gbuf-upload">Upload</button>
                <button type="button" class="btn-var-exec btn-gbuf-read" style="background:rgba(16,185,129,0.2);color:#6ee7b7;border-color:rgba(16,185,129,0.4);">Read</button>
            </div>
            <div class="gpu-buf-preview">$${esc(initialName)}[${initialSize}] ready</div>
            <div class="var-status-bar">
                <span class="node-timing">⏱ Init</span>
                <span class="var-status-msg">cl_mem __global</span>
            </div>
        </div>
    `;

    const titleEl = nodeEl.querySelector('.var-node-title');
    const nameInp = nodeEl.querySelector('.inp-gbuf-name');
    const typeSel = nodeEl.querySelector('.inp-gbuf-type');
    const sizeInp = nodeEl.querySelector('.inp-gbuf-size');
    const fillInp = nodeEl.querySelector('.inp-gbuf-fill');
    const uploadBtn = nodeEl.querySelector('.btn-gbuf-upload');
    const readBtn = nodeEl.querySelector('.btn-gbuf-read');
    const previewEl = nodeEl.querySelector('.gpu-buf-preview');
    const timingEl = nodeEl.querySelector('.node-timing');
    const statusEl = nodeEl.querySelector('.var-status-msg');
    const outPin = nodeEl.querySelector('.wire-pin[data-pin-name="buf_out"]');

    let lastPreview = '';

    nameInp.addEventListener('input', () => {
        const v = nameInp.value.trim();
        titleEl.textContent = v ? `Buffer : ${v}` : `GPU Buffer #${gpuBufCounter}`;
    });

    const uploadBuffer = async () => {
        const bName = nameInp.value.trim();
        if (!bName) {
            statusEl.style.color = '#f87171';
            statusEl.textContent = 'Buffer name required';
            return { ok: false, error: 'Buffer name required' };
        }
        const t0 = performance.now();
        try {
            const url = `app://func?Call=gpu&CMD=setBuffer&Name=${encodeURIComponent(bName)}&Type=${encodeURIComponent(typeSel.value)}&Size=${encodeURIComponent(sizeInp.value || '64')}&Data=${encodeURIComponent(fillInp.value || '0')}`;
            const res = await fetch(url);
            const parsed = JSON.parse((await res.text()).trim());
            timingEl.textContent = `⏱ ${(performance.now() - t0).toFixed(2)} ms`;
            if (parsed?.ok) {
                lastPreview = parsed.preview || '';
                if (outPin) outPin.dataset.storedValue = lastPreview;
                previewEl.textContent = `$${bName}[${parsed.count}] = ${lastPreview}`;
                statusEl.style.color = '#4ade80';
                statusEl.textContent = 'Synced to GPU VRAM';
                return { ok: true };
            }
            statusEl.style.color = '#f87171';
            statusEl.textContent = parsed?.error || 'Upload failed';
            return { ok: false, error: parsed?.error || 'Upload failed' };
        } catch (err) {
            statusEl.style.color = '#f87171';
            statusEl.textContent = err.message;
            return { ok: false, error: err.message };
        }
    };

    const readBuffer = async () => {
        const bName = nameInp.value.trim();
        if (!bName) return;
        const t0 = performance.now();
        try {
            const res = await fetch(`app://func?Call=gpu&CMD=getBuffer&Name=${encodeURIComponent(bName)}`);
            const parsed = JSON.parse((await res.text()).trim());
            timingEl.textContent = `⏱ ${(performance.now() - t0).toFixed(2)} ms`;
            if (parsed?.ok) {
                lastPreview = parsed.preview || '';
                if (outPin) outPin.dataset.storedValue = lastPreview;
                previewEl.textContent = `$${bName}[${parsed.count}] = ${lastPreview}`;
                statusEl.style.color = '#4ade80';
                statusEl.textContent = 'Read from GPU';
            } else {
                statusEl.style.color = '#f87171';
                statusEl.textContent = parsed?.error || 'Not allocated';
            }
        } catch (err) {
            statusEl.style.color = '#f87171';
            statusEl.textContent = err.message;
        }
    };

    uploadBtn.addEventListener('click', () => uploadBuffer());
    readBtn.addEventListener('click', () => readBuffer());

    const onBufUpdated = () => {
        if (nameInp.value.trim()) readBuffer();
    };
    window.addEventListener('flow-buffers-updated', onBufUpdated);

    registerNode(nodeId, nodeEl, {
        getData: () => ({
            nodeType: 'gpuBuffer',
            dimension: 'gpu',
            name: nameInp.value.trim(),
            elemType: typeSel.value,
            size: Math.max(1, parseInt(sizeInp.value, 10) || 64),
            fill: fillInp.value
        }),
        getPinValue: (pinName) => {
            if (pinName !== 'buf_out') return undefined;
            const nm = nameInp.value.trim();
            return nm ? `$${nm}` : lastPreview;
        },
        declare: uploadBuffer
    });

    nodeEl.querySelector('.btn-remove').addEventListener('click', () => {
        window.removeEventListener('flow-buffers-updated', onBufUpdated);
        const bufName = nameInp.value.trim();
        if (bufName) {
            fetch(`app://func?Call=gpu&CMD=removeBuffer&Name=${encodeURIComponent(bufName)}`).catch(() => {});
        }
        unregisterNode(nodeId);
        nodeEl.remove();
    });

    return { element: nodeEl, index: gpuBufCounter, id: nodeId };
}
