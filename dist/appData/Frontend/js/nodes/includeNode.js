import { generateNodeId, registerNode, unregisterNode } from '../getID.js';
import {
    normalizeGroupName,
    registerIncludeGroup,
    unregisterIncludeGroup
} from '../includeGroupRegistry.js';
import { browseNativePath } from '../projectRegistry.js';

let includeCounter = 0;

function escapeHtml(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

export function buildIncludeNode({ groupName = '', libs = '' } = {}) {
    includeCounter++;
    const defaultGroup = normalizeGroupName(groupName) || `inc${includeCounter}`;
    let lastSyncedName = defaultGroup;

    const nodeEl = document.createElement('div');
    const nodeId = generateNodeId('inc');
    nodeEl.className = 'bp-node flow-node include-node';
    nodeEl.dataset.nodeId = nodeId;

    nodeEl.innerHTML = `
        <div class="bp-header">
            <div class="bp-title">
                <span class="exec-pin"></span>
                <span class="inc-node-title">Include : $${escapeHtml(defaultGroup)}</span>
            </div>
            <div class="lspace-header-actions">
                <div class="bp-socket-stack">
                    <div class="bp-socket-row">
                        <span class="socket-label socket-label--data">Inc</span>
                        <span class="wire-pin wire-pin--data wire-pin--out wire-out"
                              data-pin="out"
                              data-pin-kind="data"
                              data-pin-name="include_out"
                              title="Include Group Reference ($${escapeHtml(defaultGroup)})"></span>
                    </div>
                </div>
                <button type="button" class="btn-remove" title="Remove Node">×</button>
            </div>
        </div>
        <div class="bp-body var-body-compact">
            <div class="pin-row">
                <label class="pin-label">
                    <span class="pin-label-left"><span class="pin-dot pin-dot--data"></span>Common Name</span>
                    <span class="pin-type-badge inc-group-badge">$${escapeHtml(defaultGroup)}</span>
                </label>
                <input type="text" class="inp-inc-name" value="${escapeHtml(defaultGroup)}" placeholder="Group name (use $name in sFunc)...">
            </div>
            <div class="pin-row">
                <label class="pin-label">
                    <span class="pin-label-left"><span class="pin-dot"></span>Libraries / Headers</span>
                    <button type="button" class="btn-ide-find-opt btn-inc-browse" title="Browse Header File">+ Browse</button>
                </label>
                <textarea class="inp-inc-libs" placeholder="iostream.h, cmath, vector...">${escapeHtml(libs)}</textarea>
            </div>
            <div class="var-row-action">
                <span class="node-timing">⏱ Ready</span>
                <button type="button" class="btn-var-exec btn-inc-save">Register</button>
            </div>
        </div>
    `;

    const titleEl = nodeEl.querySelector('.inc-node-title');
    const badgeEl = nodeEl.querySelector('.inc-group-badge');
    const nameInput = nodeEl.querySelector('.inp-inc-name');
    const libsInput = nodeEl.querySelector('.inp-inc-libs');
    const browseBtn = nodeEl.querySelector('.btn-inc-browse');
    const saveBtn = nodeEl.querySelector('.btn-inc-save');
    const timingEl = nodeEl.querySelector('.node-timing');

    const updateLabels = () => {
        const clean = normalizeGroupName(nameInput.value) || `inc${includeCounter}`;
        titleEl.textContent = `Include : $${clean}`;
        badgeEl.textContent = `$${clean}`;
        return clean;
    };

    const syncGroup = async () => {
        const cleanName = updateLabels();
        const libsRaw = libsInput.value.trim();
        const t0 = performance.now();

        if (lastSyncedName && lastSyncedName !== cleanName) {
            await unregisterIncludeGroup(lastSyncedName);
        }
        const res = await registerIncludeGroup(cleanName, libsRaw);
        lastSyncedName = cleanName;
        const elapsed = (performance.now() - t0).toFixed(2);
        if (res.ok) {
            timingEl.style.color = '#4ade80';
            timingEl.textContent = `⏱ $${cleanName} • ${elapsed} ms`;
            return { ok: true };
        }
        timingEl.style.color = '#f87171';
        timingEl.textContent = res.text || 'Sync failed';
        return { ok: false, error: res.text || 'Include group sync failed' };
    };

    nameInput.addEventListener('input', updateLabels);
    nameInput.addEventListener('blur', syncGroup);
    libsInput.addEventListener('blur', syncGroup);
    saveBtn.addEventListener('click', syncGroup);

    browseBtn.addEventListener('click', async () => {
        const path = await browseNativePath('file');
        if (!path) return;
        const cur = libsInput.value.trim();
        libsInput.value = cur ? `${cur}, "${path}"` : `"${path}"`;
        syncGroup();
    });

    registerNode(nodeId, nodeEl, {
        getData: () => ({
            nodeType: 'includeGroup',
            groupName: normalizeGroupName(nameInput.value),
            libs: libsInput.value.trim()
        }),
        getPinValue: (pinName) => (pinName === 'include_out' ? `$${normalizeGroupName(nameInput.value)}` : undefined),
        declare: syncGroup
    });

    nodeEl.querySelector('.btn-remove').addEventListener('click', () => {
        unregisterIncludeGroup(lastSyncedName);
        unregisterNode(nodeId);
        nodeEl.remove();
    });

    if (libs.trim()) syncGroup();

    return { element: nodeEl, index: includeCounter, id: nodeId };
}
