import { generateNodeId, registerNode, unregisterNode } from '../getID.js';
import { formatAreaVarDeclaration } from '../graphFuncCompiler.js';
import { attachSearchableTypePicker, buildTypeOptionList } from '../typePicker.js';
import { escapeHtml } from './ideEditor.js';

let areaVarCounter = 0;

const CODING_AREA_VAR_TYPES = ['double', 'int', 'float', 'bool', 'char', 'string', 'array', 'vector', 'matrix'];
const GPU_AREA_VAR_TYPES = ['float', 'int', 'double', 'uchar', 'char', 'array', 'vector'];

const DEFAULT_VALUES = {
    double: '0.0',
    int: '0',
    float: '0.0f',
    bool: 'false',
    uchar: '0',
    char: "'a'",
    string: '',
    array: '0, 0, 0, 0',
    vector: '1, 2, 3',
    matrix: '{1, 0}, {0, 1}'
};

function sanitizeIdent(raw, fallback = 'localVar') {
    const cleaned = String(raw || '').trim().replace(/[^A-Za-z0-9_]/g, '_');
    if (!cleaned) return fallback;
    return /^[0-9]/.test(cleaned) ? `_${cleaned}` : cleaned;
}

export function buildAreaVarNode({
    dimension = 'coding',
    varName = '',
    varType = '',
    value = ''
} = {}) {
    areaVarCounter++;
    const dim = String(dimension || '').trim().toLowerCase() === 'gpu' ? 'gpu' : 'coding';
    const isGpu = dim === 'gpu';
    const typeChoices = isGpu ? GPU_AREA_VAR_TYPES : CODING_AREA_VAR_TYPES;
    const rawVarType = String(varType || '').trim();
    const initType = rawVarType || (isGpu ? 'float' : 'double');
    const initName = sanitizeIdent(varName || `local_${areaVarCounter}`, `local_${areaVarCounter}`);
    const initVal = value !== '' && value !== undefined ? String(value) : '';

    const nodeEl = document.createElement('div');
    const nodeId = generateNodeId('areavar');
    nodeEl.className = `bp-node var-node area-var-node${isGpu ? ' gpu-dim-node' : ''}`;
    nodeEl.dataset.nodeId = nodeId;
    nodeEl.dataset.dimension = dim;

    nodeEl.innerHTML = `
        <div class="bp-header">
            <div class="bp-title">
                <span class="exec-pin"></span>
                <span class="areavar-title">${isGpu ? 'GPU Area Var' : 'Area Local Var'}</span>
                ${isGpu ? '<span class="ws-dim-badge is-gpu">GPU</span>' : ''}
            </div>
            <div class="lspace-header-actions">
                <div class="bp-socket-row">
                    <span class="socket-label socket-label--data areavar-pin-badge">${escapeHtml(initName)}</span>
                    <span class="wire-pin wire-pin--data wire-pin--out wire-out"
                          data-pin="out"
                          data-pin-kind="data"
                          data-pin-name="var_out"
                          title="Local Variable Reference (inside this Area only)"></span>
                </div>
                <button type="button" class="btn-remove" title="Remove Node">×</button>
            </div>
        </div>
        <div class="bp-body">
            <div class="pin-row">
                <label class="pin-label">
                    <span class="pin-label-left"><span class="pin-dot"></span>Scope</span>
                    <span class="pin-type-badge">Area-Only Decl</span>
                </label>
            </div>
            <div class="pin-row">
                <label class="pin-label">
                    <span class="pin-label-left"><span class="pin-dot"></span>Type &amp; Name</span>
                    <span class="pin-type-badge">C++ / CL Local</span>
                </label>
                <div class="areavar-type-row">
                    <div class="sfunc-picker areavar-type-picker">
                        <input type="text" class="gf-type-select inp-areavar-type" value="${escapeHtml(initType)}" placeholder="type..." autocomplete="off" spellcheck="false">
                        <div class="sfunc-dropdown areavar-type-dropdown hidden"></div>
                    </div>
                    <input type="text" class="inp-areavar-name" value="${escapeHtml(initName)}" placeholder="varName" spellcheck="false">
                </div>
            </div>
            <div class="pin-row">
                <label class="pin-label">
                    <span class="pin-label-left"><span class="pin-dot"></span>Initial Value</span>
                </label>
                <input type="text" class="inp-areavar-val" value="${escapeHtml(initVal)}" placeholder="Initial value" spellcheck="false">
            </div>
        </div>
        <div class="bp-footer areavar-footer">
            <code class="areavar-decl-preview"></code>
        </div>
    `;

    const typeSel = nodeEl.querySelector('.inp-areavar-type');
    const typeDropdown = nodeEl.querySelector('.areavar-type-dropdown');
    const nameInp = nodeEl.querySelector('.inp-areavar-name');
    const valInp = nodeEl.querySelector('.inp-areavar-val');
    const pinBadge = nodeEl.querySelector('.areavar-pin-badge');
    const varOutPin = nodeEl.querySelector('.wire-pin[data-pin-name="var_out"]');
    const declPreview = nodeEl.querySelector('.areavar-decl-preview');

    const syncPreviewAndPlacement = () => {
        const insideArea = Boolean(nodeEl.closest('.gf-area-node'));
        const cleanName = sanitizeIdent(nameInp.value, `local_${areaVarCounter}`);
        pinBadge.textContent = cleanName;
        if (varOutPin) varOutPin.dataset.storedValue = valInp.value.trim();

        if (!insideArea && nodeEl.isConnected) {
            nodeEl.classList.add('bp-node--error');
            declPreview.style.color = '#f87171';
            declPreview.textContent = 'Area-only: move inside a Graph Function Area.';
        } else {
            nodeEl.classList.remove('bp-node--error');
            declPreview.style.color = isGpu ? '#6ee7b7' : '#93c5fd';
            declPreview.textContent = formatAreaVarDeclaration({
                varName: cleanName,
                varType: typeSel.value,
                value: valInp.value,
                isGpu
            });
        }
    };

    const detachTypePicker = attachSearchableTypePicker({
        inputEl: typeSel,
        dropdownEl: typeDropdown,
        getOptions: () => buildTypeOptionList({
            mode: isGpu ? 'gpuType' : 'varType',
            dimension: dim
        }),
        onPicked: () => {
            syncPreviewAndPlacement();
        }
    });

    typeSel.addEventListener('change', () => {
        if (!valInp.value.trim() || Object.values(DEFAULT_VALUES).includes(valInp.value.trim())) {
            valInp.value = DEFAULT_VALUES[typeSel.value.trim().toLowerCase()] ?? '0';
        }
        syncPreviewAndPlacement();
    });
    nameInp.addEventListener('input', syncPreviewAndPlacement);
    valInp.addEventListener('input', syncPreviewAndPlacement);

    requestAnimationFrame(syncPreviewAndPlacement);

    nodeEl.querySelector('.btn-remove').addEventListener('click', () => {
        detachTypePicker?.();
        unregisterNode(nodeId);
        nodeEl.remove();
    });

    registerNode(nodeId, nodeEl, {
        getData: () => {
            const insideArea = Boolean(nodeEl.closest('.gf-area-node'));
            const cleanName = sanitizeIdent(nameInp.value, `local_${areaVarCounter}`);
            return {
                nodeType: 'areaVar',
                dimension: dim,
                varName: cleanName,
                varType: typeSel.value,
                value: valInp.value,
                insideArea
            };
        },
        getPinValue: (pinName) => {
            if (pinName === 'var_out') return valInp.value.trim();
            return undefined;
        }
    });

    return {
        element: nodeEl,
        id: nodeId,
        index: areaVarCounter,
        syncPreview: syncPreviewAndPlacement
    };
}
