import { generateNodeId, registerNode, unregisterNode } from '../getID.js';
import { rankFuzzyItems } from '../fuzzySearch.js';
import { fetchVarSpaces, getCachedVarSpaces, subscribeVarSpaces } from '../varSpaceRegistry.js';
import { bindHeaderScopeInput, getGlobalScope } from '../scopeRegistry.js';
import {
    getRegisteredStructs,
    getStructByName,
    upsertStructDef,
    removeStructDef,
    subscribeStructs,
    pushStructToBackend,
    sanitizeStructIdent
} from '../structRegistry.js';
import { attachSearchableTypePicker, buildTypeOptionList } from '../typePicker.js';
import {
    beginWork,
    emitSignal,
    endWork,
    getRunEpoch,
    isCycleStopped,
    nextCycleId,
    reportNodeError
} from '../flowEngine.js';

let structNodeCounter = 0;
let useStructCounter = 0;

function esc(s) {
    return String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function defaultForFieldType(t) {
    const low = String(t || 'double').trim().toLowerCase();
    if (low === 'int' || low === 'long') return '0';
    if (low === 'float' || low === 'double') return '0.0';
    if (low === 'bool') return 'false';
    if (low === 'char') return 'a';
    if (low === 'string') return '';
    if (low.startsWith('array') || low.startsWith('vector')) return '';
    if (low.startsWith('matrix')) return '1, 0, 0, 0, 1, 0, 0, 0, 1';
    return '';
}

function splitFieldTypeMeta(rawType) {
    const t = String(rawType || 'double').trim() || 'double';
    const low = t.toLowerCase();
    if (low.startsWith('array<') || low.startsWith('vector<') || low.startsWith('matrix<')) {
        const lt = t.indexOf('<');
        const gt = t.lastIndexOf('>');
        const elemType = (lt !== -1 && gt > lt + 1) ? t.slice(lt + 1, gt).trim() : 'double';
        return { baseType: low.slice(0, lt), fullType: t, elemType };
    }
    if (low === 'array' || low === 'vector' || low === 'matrix') {
        return { baseType: low, fullType: t, elemType: 'double' };
    }
    return { baseType: t, fullType: t, elemType: '' };
}

/**
 * Pure Schema / Structure Definition Node:
 * - No input pins, no output pins, no Compile button.
 * - Defines a local-variable layout template registered under its primary name.
 */
export function buildStructNode({ structName = '', fields = null, dimension = 'coding' } = {}) {
    structNodeCounter++;
    const dim = String(dimension || 'coding').trim().toLowerCase() === 'gpu' ? 'gpu' : 'coding';
    const isGpu = dim === 'gpu';
    const initialName = sanitizeStructIdent(structName || `Struct${structNodeCounter}`, `Struct${structNodeCounter}`);

    let fieldList = Array.isArray(fields)
        ? fields.map((f, idx) => ({
            name: sanitizeStructIdent(f.name || `f${idx}`, `f${idx}`),
            type: String(f.type || (isGpu ? 'float' : 'double')).trim() || 'double',
            elemType: String(f.elemType || '').trim(),
            value: String(f.value ?? ''),
            rows: Math.max(1, parseInt(f.rows, 10) || 3),
            cols: Math.max(1, parseInt(f.cols, 10) || 4)
        }))
        : [];

    const nodeEl = document.createElement('div');
    const nodeId = generateNodeId('struct');
    nodeEl.className = `bp-node var-node struct-def-node${isGpu ? ' gpu-dim-node' : ''}`;
    nodeEl.dataset.nodeId = nodeId;
    nodeEl.dataset.dimension = dim;

    nodeEl.innerHTML = `
        <div class="bp-header">
            <div class="bp-title">
                <span class="exec-pin"></span>
                <span class="struct-node-title">Struct : ${esc(initialName)}</span>
                <span class="ws-dim-badge is-struct">Template</span>
            </div>
            <div class="lspace-header-actions">
                <button type="button" class="btn-gf-row-add btn-struct-add-field" title="Add Member Field">+ Field</button>
                <button type="button" class="btn-remove" title="Remove Struct">×</button>
            </div>
        </div>
        <div class="bp-body struct-body">
            <div class="pin-row">
                <label class="pin-label">
                    <span class="pin-label-left"><span class="pin-dot"></span>Name</span>
                    <span class="pin-type-badge">Struct</span>
                </label>
                <input type="text" class="inp-var-name inp-struct-name" value="${esc(initialName)}" placeholder="Struct name" spellcheck="false">
            </div>
            <div class="struct-fields-list"></div>
        </div>
        <div class="bp-footer struct-footer">
            <span class="struct-status-msg">Struct Schema • ${fieldList.length} field(s)</span>
        </div>
    `;

    const titleEl = nodeEl.querySelector('.struct-node-title');
    const nameInput = nodeEl.querySelector('.inp-struct-name');
    const fieldsListEl = nodeEl.querySelector('.struct-fields-list');
    const addFieldBtn = nodeEl.querySelector('.btn-struct-add-field');
    const statusEl = nodeEl.querySelector('.struct-status-msg');
    const rowCleanups = [];

    let lastRegisteredName = initialName;

    const getSnapshotDef = () => {
        const cleanName = sanitizeStructIdent(nameInput.value, `Struct${structNodeCounter}`);
        return {
            id: nodeId,
            name: cleanName,
            dimension: dim,
            fields: fieldList.map(f => {
                const meta = splitFieldTypeMeta(f.type);
                return {
                    name: sanitizeStructIdent(f.name, 'field'),
                    type: f.type || 'double',
                    elemType: f.elemType || meta.elemType || '',
                    value: f.value ?? '',
                    rows: f.rows || 3,
                    cols: f.cols || 4
                };
            })
        };
    };

    let pushTimer = null;
    const syncDef = (immediatePush = false) => {
        const def = getSnapshotDef();
        titleEl.textContent = `Struct : ${def.name}`;
        statusEl.textContent = `Struct Schema • ${def.fields.length} field${def.fields.length === 1 ? '' : 's'}`;

        if (lastRegisteredName && lastRegisteredName !== def.name) {
            fetch(`app://func?Call=struct&CMD=remove&Name=${encodeURIComponent(lastRegisteredName)}`).catch(() => {});
            lastRegisteredName = def.name;
        }
        upsertStructDef(def);

        if (immediatePush) {
            return pushStructToBackend(def);
        }
        clearTimeout(pushTimer);
        pushTimer = setTimeout(() => {
            pushStructToBackend(def);
        }, 120);
        return Promise.resolve({ ok: true });
    };

    function appendFieldRow(fieldObj, idx) {
        const row = document.createElement('div');
        row.className = 'struct-field-row';
        const dispType = fieldObj.elemType && !String(fieldObj.type).includes('<')
            ? `${fieldObj.type}<${fieldObj.elemType}>`
            : (fieldObj.type || 'double');
        row.innerHTML = `
            <div class="sfunc-picker struct-type-picker">
                <input type="text" class="lspace-input inp-struct-ftype" value="${esc(dispType)}" placeholder="type..." autocomplete="off" spellcheck="false">
                <div class="sfunc-dropdown struct-ftype-dropdown hidden"></div>
            </div>
            <input type="text" class="inp-var-name inp-struct-fname" value="${esc(fieldObj.name || `f${idx}`)}" placeholder="field" spellcheck="false">
            <input type="text" class="inp-var-val inp-struct-fval" value="${esc(fieldObj.value ?? '')}" placeholder="value" spellcheck="false">
            <button type="button" class="gf-io-del btn-struct-fdel" title="Remove Field">×</button>
        `;

        const typeInp = row.querySelector('.inp-struct-ftype');
        const typeDrop = row.querySelector('.struct-ftype-dropdown');
        const fnameInp = row.querySelector('.inp-struct-fname');
        const fvalInp = row.querySelector('.inp-struct-fval');
        const delBtn = row.querySelector('.btn-struct-fdel');

        const readIdx = () => Array.from(fieldsListEl.children).indexOf(row);

        const detachPicker = attachSearchableTypePicker({
            inputEl: typeInp,
            dropdownEl: typeDrop,
            getOptions: () => buildTypeOptionList({
                mode: isGpu ? 'gpuType' : 'structField',
                dimension: dim,
                excludeStructName: nameInput.value.trim()
            }),
            onPicked: (chosen) => {
                const cur = readIdx();
                if (cur < 0 || !fieldList[cur]) return;
                const meta = splitFieldTypeMeta(chosen);
                fieldList[cur].type = chosen || 'double';
                fieldList[cur].elemType = meta.elemType;
                syncDef();
            }
        });
        rowCleanups.push(detachPicker);

        fnameInp.addEventListener('input', () => {
            const cur = readIdx();
            if (cur >= 0 && fieldList[cur]) {
                fieldList[cur].name = sanitizeStructIdent(fnameInp.value, `f${cur}`);
                syncDef();
            }
        });
        fvalInp.addEventListener('input', () => {
            const cur = readIdx();
            if (cur >= 0 && fieldList[cur]) {
                fieldList[cur].value = fvalInp.value;
                syncDef();
            }
        });
        delBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            const cur = readIdx();
            if (cur < 0) return;
            detachPicker();
            fieldList.splice(cur, 1);
            row.remove();
            syncDef();
        });

        fieldsListEl.appendChild(row);
    }

    fieldList.forEach((f, i) => appendFieldRow(f, i));

    addFieldBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const nextIdx = fieldList.length;
        const nf = { name: `field${nextIdx}`, type: isGpu ? 'float' : 'double', elemType: '', value: '', rows: 3, cols: 4 };
        fieldList.push(nf);
        appendFieldRow(nf, nextIdx);
        syncDef();
    });

    nameInput.addEventListener('input', () => syncDef());

    syncDef(true);

    registerNode(nodeId, nodeEl, {
        getData: () => {
            const def = getSnapshotDef();
            return {
                nodeType: 'structDef',
                dimension: dim,
                structName: def.name,
                fields: def.fields
            };
        },
        declare: () => syncDef(true)
    });

    nodeEl.querySelector('.btn-remove').addEventListener('click', () => {
        clearTimeout(pushTimer);
        rowCleanups.forEach(fn => { try { fn(); } catch (_) {} });
        const curName = nameInput.value.trim();
        removeStructDef(nodeId);
        if (curName) {
            removeStructDef(curName);
            fetch(`app://func?Call=struct&CMD=remove&Name=${encodeURIComponent(curName)}`).catch(() => {});
        }
        unregisterNode(nodeId);
        nodeEl.remove();
    });

    return { element: nodeEl, index: structNodeCounter, id: nodeId };
}

/**
 * Caller / Instance Use Node for Structs ("caller struct use"):
 * - Searchable Parent Struct selector + Instance Name + Space target
 * - Copies the parent Struct's ManagerVariable schema into a live named copy usable anywhere
 *   (both as Struct target instead of LocalSpace in Functions, and via $instance.field).
 */
export function buildUseStructNode({
    parentStruct = '',
    instanceName = '',
    spaceName = 'Global',
    scopeId = null,
    overrides = null,
    dimension = 'coding'
} = {}) {
    useStructCounter++;
    const dim = String(dimension || 'coding').trim().toLowerCase() === 'gpu' ? 'gpu' : 'coding';
    const isGpu = dim === 'gpu';

    const structs = getRegisteredStructs();
    const initialParent = (parentStruct || structs[0]?.name || '').trim();
    const defaultInstBase = initialParent ? `${initialParent[0].toLowerCase()}${initialParent.slice(1)}${useStructCounter}` : `sObj${useStructCounter}`;
    const initialInst = sanitizeStructIdent(instanceName || defaultInstBase, defaultInstBase);
    const initialSpace = (spaceName ?? '').trim();
    const initialScope = scopeId !== null && scopeId !== undefined
        ? Math.max(0, parseInt(scopeId, 10) || 0)
        : getGlobalScope();

    let overrideMap = overrides && typeof overrides === 'object' ? { ...overrides } : {};
    let liveVars = [];
    let storedAddress = '';
    let snapshotVal = '';

    const nodeEl = document.createElement('div');
    const nodeId = generateNodeId('ustruct');
    nodeEl.className = `bp-node var-node struct-use-node${isGpu ? ' gpu-dim-node' : ''}`;
    nodeEl.dataset.nodeId = nodeId;
    nodeEl.dataset.dimension = dim;

    nodeEl.innerHTML = `
        <div class="bp-header">
            <div class="bp-title">
                <span class="wire-pin wire-pin--signal wire-in"
                      data-pin="in"
                      data-pin-kind="signal"
                      data-pin-name="exec_in"
                      title="Input Signal"></span>
                <span class="exec-pin"></span>
                <span class="var-node-title">${initialParent ? `${esc(initialParent)} : ${esc(initialInst)}` : `Use Struct : ${esc(initialInst)}`}</span>
                <span class="ws-dim-badge is-struct">Struct</span>
                <span class="node-scope-wrap" title="Scope">S:<input type="number" class="node-scope-inp" min="0" value="${initialScope}"></span>
            </div>
            <div class="lspace-header-actions">
                <div class="bp-socket-stack">
                    <div class="bp-socket-row">
                        <span class="socket-label socket-label--sig">Sig</span>
                        <span class="wire-pin wire-pin--signal wire-pin--out wire-out"
                              data-pin="out"
                              data-pin-kind="signal"
                              data-pin-name="exec_out"
                              title="Output Signal"></span>
                    </div>
                    <div class="bp-socket-row">
                        <span class="socket-label socket-label--data">Struct</span>
                        <span class="wire-pin wire-pin--data wire-pin--out wire-out"
                              data-pin="out"
                              data-pin-kind="data"
                              data-pin-name="var_out"
                              title="Struct Reference"></span>
                    </div>
                </div>
                <button type="button" class="btn-remove" title="Remove Node">×</button>
            </div>
        </div>
        <div class="bp-body var-body-compact">
            <div class="var-row-2col">
                <div class="sfunc-picker">
                    <input type="text" class="inp-ustruct-parent" value="${esc(initialParent)}" placeholder="Parent Struct" autocomplete="off" spellcheck="false">
                    <div class="sfunc-dropdown ustruct-parent-dropdown hidden"></div>
                </div>
                <input type="text" class="inp-var-name inp-ustruct-name" value="${esc(initialInst)}" placeholder="Instance name" spellcheck="false">
            </div>
            <div class="var-row-action">
                <div class="sfunc-picker" style="flex:1;">
                    <input type="text" class="inp-var-space inp-ustruct-space" value="${esc(initialSpace)}" placeholder="Space (${isGpu ? 'GPU' : 'Global'})" autocomplete="off" spellcheck="false">
                    <div class="sfunc-dropdown ustruct-space-dropdown hidden"></div>
                </div>
                <button type="button" class="btn-var-exec btn-ustruct-create">Sync</button>
            </div>
            <div class="ustruct-members-list"></div>
            <div class="var-status-bar">
                <span class="node-timing">⏱ Ready</span>
                <span class="var-status-msg">${initialParent ? `${esc(initialParent)} → ${esc(initialInst)}` : 'Select Parent Struct'}</span>
            </div>
        </div>
    `;

    const titleEl = nodeEl.querySelector('.var-node-title');
    const parentInput = nodeEl.querySelector('.inp-ustruct-parent');
    const parentDropdown = nodeEl.querySelector('.ustruct-parent-dropdown');
    const instInput = nodeEl.querySelector('.inp-ustruct-name');
    const spaceInput = nodeEl.querySelector('.inp-ustruct-space');
    const spaceDropdown = nodeEl.querySelector('.ustruct-space-dropdown');
    const scopeInp = nodeEl.querySelector('.node-scope-inp');
    const createBtn = nodeEl.querySelector('.btn-ustruct-create');
    const membersEl = nodeEl.querySelector('.ustruct-members-list');
    const timingEl = nodeEl.querySelector('.node-timing');
    const statusEl = nodeEl.querySelector('.var-status-msg');
    const outPin = nodeEl.querySelector('.wire-pin[data-pin-name="var_out"]');

    const unsubScope = bindHeaderScopeInput(scopeInp);

    const updateTitleAndPin = () => {
        const p = parentInput.value.trim();
        const nm = instInput.value.trim();
        titleEl.textContent = p && nm ? `${p} : ${nm}` : (nm ? `Use Struct : ${nm}` : `Use Struct #${useStructCounter}`);
        snapshotVal = storedAddress || (nm ? `$${nm}` : '');
        if (outPin) {
            outPin.dataset.storedValue = nm || snapshotVal;
            outPin.dataset.space = nm;
            outPin.dataset.structName = p;
            outPin.dataset.fullType = p;
        }
    };

    const renderMembersPreview = () => {
        const pName = parentInput.value.trim();
        const sDef = getStructByName(pName, dim);
        const displayRows = [];
        if (liveVars.length > 0) {
            for (const v of liveVars) {
                displayRows.push({
                    name: v.Name,
                    type: v.Type,
                    val: v.Value ?? ''
                });
            }
        } else if (sDef?.fields?.length) {
            for (const f of sDef.fields) {
                displayRows.push({
                    name: f.name,
                    type: f.type,
                    val: overrideMap[f.name] !== undefined ? overrideMap[f.name] : (f.value ?? '')
                });
            }
        }

        if (displayRows.length === 0) {
            membersEl.innerHTML = `<div class="ustruct-empty">Select a Parent Struct to preview its members.</div>`;
            return;
        }

        membersEl.innerHTML = displayRows.map(r => `
            <div class="ustruct-member-row" data-field="${esc(r.name)}">
                <span class="ustruct-m-type">${esc(r.type)}</span>
                <span class="ustruct-m-name">${esc(r.name)}</span>
                <input type="text" class="ustruct-m-val" data-field="${esc(r.name)}" value="${esc(r.val)}" spellcheck="false" title="Default / Live value for ${esc(r.name)}">
            </div>
        `).join('');

        membersEl.querySelectorAll('.ustruct-m-val').forEach((inp) => {
            inp.addEventListener('input', () => {
                overrideMap[inp.dataset.field] = inp.value;
            });
            inp.addEventListener('change', async () => {
                const nm = instInput.value.trim();
                const fieldName = inp.dataset.field;
                overrideMap[fieldName] = inp.value;
                if (nm) {
                    await fetch(`app://func?Call=lvSpace&SName=${encodeURIComponent(nm)}&VName=${encodeURIComponent(fieldName)}&CMD=S&Val=${encodeURIComponent(inp.value)}`).catch(() => {});
                    await fetchVarSpaces();
                }
            });
        });
    };

    const attachParentPicker = () => {
        let activeIdx = 0;
        let matches = [];
        const render = (q = '') => {
            const ranked = rankFuzzyItems(getRegisteredStructs(), q, (s) => [
                { text: s.name, weight: 1.5 },
                { text: (s.fields || []).map(f => f.name).join(' '), weight: 0.9, tag: 'related' }
            ]);
            matches = ranked.map(r => r.item);
            if (activeIdx >= matches.length) activeIdx = 0;
            if (matches.length === 0) {
                parentDropdown.innerHTML = `<div class="sfunc-option-empty">No Struct defined yet — create a Struct node first</div>`;
                return;
            }
            parentDropdown.innerHTML = ranked.map(({ item: s, matchKind }, idx) => {
                const pill = matchKind === 'spell' ? ` <span class="search-match-pill">~Spell</span>`
                    : (matchKind === 'fuzzy' || matchKind === 'related') ? ` <span class="search-match-pill is-related">Related</span>` : '';
                return `
                    <div class="sfunc-option${idx === activeIdx ? ' active' : ''}" data-idx="${idx}">
                        <span class="sfunc-option-name">${esc(s.name)}${pill}</span>
                        <span class="sfunc-option-meta">${(s.fields || []).length} fields</span>
                    </div>
                `;
            }).join('');
            parentDropdown.querySelectorAll('.sfunc-option').forEach(opt => {
                opt.addEventListener('mousedown', (e) => {
                    e.preventDefault();
                    const chosen = matches[parseInt(opt.dataset.idx, 10)];
                    if (chosen) {
                        parentInput.value = chosen.name;
                        parentDropdown.classList.add('hidden');
                        liveVars = [];
                        updateTitleAndPin();
                        renderMembersPreview();
                    }
                });
            });
        };
        parentInput.addEventListener('focus', () => { activeIdx = 0; render(''); parentDropdown.classList.remove('hidden'); });
        parentInput.addEventListener('click', () => { activeIdx = 0; render(parentInput.value); parentDropdown.classList.remove('hidden'); });
        parentInput.addEventListener('input', () => {
            liveVars = [];
            activeIdx = 0;
            render(parentInput.value);
            parentDropdown.classList.remove('hidden');
            updateTitleAndPin();
            renderMembersPreview();
        });
        parentInput.addEventListener('blur', () => setTimeout(() => parentDropdown.classList.add('hidden'), 130));
        parentInput.addEventListener('keydown', (e) => {
            if (parentDropdown.classList.contains('hidden')) return;
            if (e.key === 'ArrowDown' && matches.length > 0) {
                e.preventDefault();
                activeIdx = (activeIdx + 1) % matches.length;
                render(parentInput.value);
            } else if (e.key === 'ArrowUp' && matches.length > 0) {
                e.preventDefault();
                activeIdx = (activeIdx - 1 + matches.length) % matches.length;
                render(parentInput.value);
            } else if (e.key === 'Enter' && matches.length > 0) {
                e.preventDefault();
                e.stopPropagation();
                const chosen = matches[activeIdx];
                if (chosen) {
                    parentInput.value = chosen.name;
                    parentDropdown.classList.add('hidden');
                    liveVars = [];
                    updateTitleAndPin();
                    renderMembersPreview();
                }
            } else if (e.key === 'Escape') {
                parentDropdown.classList.add('hidden');
            }
        });
    };

    const attachHostSpacePicker = () => {
        const render = () => {
            const spaces = getCachedVarSpaces().filter(s => !s.IsStruct);
            const ranked = rankFuzzyItems(spaces, spaceInput.value.trim(), (s) => [
                { text: s.Name, weight: 1.4 },
                { text: s.Global ? 'global' : 'local', weight: 0.8 }
            ]);
            if (ranked.length === 0) {
                spaceDropdown.innerHTML = `<div class="sfunc-option-empty">Global</div>`;
                return;
            }
            spaceDropdown.innerHTML = ranked.map(({ item: s }) => `
                <div class="sfunc-option" data-space="${esc(s.Name)}">
                    <span class="sfunc-option-name">${esc(s.Name)}</span>
                    <span class="sfunc-option-meta">${s.Global ? 'global' : `local • S:${s.ScopeId ?? 1}`}</span>
                </div>
            `).join('');
            spaceDropdown.querySelectorAll('.sfunc-option').forEach(opt => {
                opt.addEventListener('mousedown', (e) => {
                    e.preventDefault();
                    spaceInput.value = opt.dataset.space;
                    spaceDropdown.classList.add('hidden');
                });
            });
        };
        spaceInput.addEventListener('focus', async () => { await fetchVarSpaces(); render(); spaceDropdown.classList.remove('hidden'); });
        spaceInput.addEventListener('input', () => { render(); spaceDropdown.classList.remove('hidden'); });
        spaceInput.addEventListener('blur', () => {
            setTimeout(() => spaceDropdown.classList.add('hidden'), 120);
            if (!spaceInput.value.trim()) spaceInput.value = isGpu ? 'GPU' : 'Global';
        });
    };

    attachParentPicker();
    attachHostSpacePicker();
    instInput.addEventListener('input', updateTitleAndPin);

    const instantiateStructCopy = async (signal = null) => {
        const pStruct = parentInput.value.trim();
        const instName = sanitizeStructIdent(instInput.value, '');
        const hostSpace = spaceInput.value.trim() || (isGpu ? 'GPU' : 'Global');
        const scVal = Math.max(0, parseInt(scopeInp?.value || '1', 10) || 0);
        const runEpoch = signal?.runEpoch ?? getRunEpoch();
        const cycleId = signal?.cycleId ?? nextCycleId();
        const threadId = signal?.threadId || 'Manual';

        if (signal && isCycleStopped(cycleId, runEpoch)) return { ok: false, error: 'Stopped' };

        if (!pStruct || !instName) {
            const msg = 'Parent Struct and Instance Name are required.';
            statusEl.style.color = '#f87171';
            statusEl.textContent = msg;
            if (signal) reportNodeError(nodeId, msg, signal);
            return { ok: false, error: msg };
        }
        instInput.value = instName;

        // Ensure parent struct definition is synced to backend first
        const localDef = getStructByName(pStruct, dim);
        if (localDef) {
            await pushStructToBackend(localDef);
        }

        const workToken = signal ? beginWork(nodeId, cycleId) : null;
        const t0 = performance.now();
        try {
            const url = `app://func?Call=struct&CMD=use&Parent=${encodeURIComponent(pStruct)}&Name=${encodeURIComponent(instName)}&Space=${encodeURIComponent(hostSpace)}&Scope=${scVal}&OverridesJson=${encodeURIComponent(JSON.stringify(overrideMap))}`;
            const res = await fetch(url);
            const parsed = JSON.parse((await res.text()).trim());
            const elapsed = (performance.now() - t0).toFixed(2);
            if (signal && isCycleStopped(cycleId, runEpoch)) return { ok: false, error: 'Stopped' };

            timingEl.textContent = `⏱ ${elapsed} ms`;
            if (parsed?.ok) {
                storedAddress = String(parsed.address || '');
                liveVars = Array.isArray(parsed.variables) ? parsed.variables : [];
                updateTitleAndPin();
                renderMembersPreview();
                statusEl.style.color = '#4ade80';
                statusEl.textContent = `${pStruct} → ${instName} (${liveVars.length} fields)`;
                await fetchVarSpaces();
                if (workToken != null) endWork(workToken);
                if (signal) {
                    await emitSignal(nodeId, 'exec_out', {
                        runEpoch,
                        cycleId,
                        threadId,
                        canvas: nodeEl._flowCanvas || signal?.canvas,
                        active: true,
                        value: instName
                    });
                }
                return { ok: true };
            }

            const errMsg = parsed?.error || 'Struct copy failed';
            statusEl.style.color = '#f87171';
            statusEl.textContent = errMsg;
            if (workToken != null) endWork(workToken);
            if (signal) reportNodeError(nodeId, errMsg, signal);
            return { ok: false, error: errMsg };
        } catch (err) {
            timingEl.textContent = `⏱ ${(performance.now() - t0).toFixed(2)} ms`;
            statusEl.style.color = '#f87171';
            statusEl.textContent = err.message;
            if (workToken != null) endWork(workToken);
            if (signal) reportNodeError(nodeId, err.message, signal);
            return { ok: false, error: err.message };
        } finally {
            if (workToken != null) endWork(workToken);
        }
    };

    createBtn.addEventListener('click', () => instantiateStructCopy());

    const unsubStructs = subscribeStructs(() => {
        renderMembersPreview();
    });
    const unsubSpaces = subscribeVarSpaces((spaces) => {
        const instName = instInput.value.trim();
        const match = spaces.find(s => s.Name === instName && s.IsStruct);
        if (match) {
            storedAddress = match.Address || storedAddress;
            liveVars = Array.isArray(match.Variables) ? match.Variables : liveVars;
            updateTitleAndPin();
            renderMembersPreview();
        }
    });

    updateTitleAndPin();
    renderMembersPreview();

    registerNode(nodeId, nodeEl, {
        getData: () => ({
            nodeType: 'structUse',
            dimension: dim,
            parentStruct: parentInput.value.trim(),
            instanceName: instInput.value.trim(),
            varName: instInput.value.trim(),
            varType: parentInput.value.trim() || 'struct',
            spaceName: spaceInput.value.trim() || (isGpu ? 'GPU' : 'Global'),
            scopeId: Math.max(0, parseInt(scopeInp?.value || '1', 10) || 0),
            overrides: { ...overrideMap },
            address: storedAddress
        }),
        getPinValue: (pinName) => {
            if (pinName !== 'var_out') return undefined;
            const nm = instInput.value.trim();
            if (storedAddress) return storedAddress;
            const match = nm ? getCachedVarSpaces().find(s => s.Name === nm && s.IsStruct) : null;
            return match?.Address || nm || snapshotVal;
        },
        declare: () => instantiateStructCopy(),
        onSignal: async (_pinName, signal) => {
            await instantiateStructCopy(signal);
        }
    });

    nodeEl.querySelector('.btn-remove').addEventListener('click', () => {
        const nm = instInput.value.trim();
        if (nm) fetch(`app://func?Call=lSpace&SName=${encodeURIComponent(nm)}&CMD=D`).catch(() => {});
        unsubScope();
        unsubStructs();
        unsubSpaces();
        unregisterNode(nodeId);
        nodeEl.remove();
    });

    return { element: nodeEl, index: useStructCounter, id: nodeId };
}
