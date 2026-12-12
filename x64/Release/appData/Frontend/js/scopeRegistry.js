// Tracks global Scope++, Scope-- ribbon counter and syncs all node scope inputs (clamped >= 0).
import { rankFuzzyItems } from './fuzzySearch.js';

let currentGlobalScope = 1;
const scopeListeners = new Set();

export function clampScope(val, fallback = 0) {
    const n = parseInt(String(val ?? ''), 10);
    if (!Number.isFinite(n)) return Math.max(0, fallback);
    return Math.max(0, n);
}

export function getGlobalScope() {
    return currentGlobalScope;
}

export function setGlobalScope(nextVal) {
    const next = clampScope(nextVal, 1);
    const delta = next - currentGlobalScope;
    currentGlobalScope = next;
    for (const cb of scopeListeners) {
        try { cb({ scope: currentGlobalScope, delta }); } catch (err) { console.error(err); }
    }
    return currentGlobalScope;
}

export function stepGlobalScope(delta) {
    return setGlobalScope(currentGlobalScope + delta);
}

export function subscribeGlobalScope(cb) {
    scopeListeners.add(cb);
    return () => scopeListeners.delete(cb);
}

// Binds a compact header <input type="number" class="node-scope-inp"> to global Scope++ / Scope--
export function bindHeaderScopeInput(inputEl, { lockedZero = false, onSync = null } = {}) {
    if (!inputEl) return () => {};
    if (lockedZero) {
        inputEl.value = '0';
        inputEl.disabled = true;
        return () => {};
    }
    inputEl.value = String(clampScope(inputEl.value || currentGlobalScope, currentGlobalScope));

    inputEl.addEventListener('mousedown', (e) => e.stopPropagation());
    inputEl.addEventListener('dblclick', (e) => e.stopPropagation());
    inputEl.addEventListener('change', () => {
        const clamped = clampScope(inputEl.value, 0);
        inputEl.value = String(clamped);
        if (onSync) onSync(clamped);
    });

    const unsub = subscribeGlobalScope(({ delta }) => {
        if (!delta) return;
        const cur = clampScope(inputEl.value, 0);
        const next = Math.max(0, cur + delta);
        if (next !== cur) {
            inputEl.value = String(next);
            if (onSync) onSync(next);
        }
    });
    return unsub;
}

export function parseSpacePriorityList(raw) {
    const items = String(raw ?? '')
        .split(/[,|;]/)
        .map(s => s.trim())
        .filter(Boolean);
    return items.length > 0 ? items : ['Global'];
}

export function attachSpacePriorityPicker({ inputEl, dropdownEl, fetchVarSpaces, getCachedVarSpaces, onUpdate }) {
    if (!inputEl || !dropdownEl) return;

    const escapeH = (s) => String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');

    const renderDropdown = () => {
        const val = inputEl.value || '';
        const lastComma = val.lastIndexOf(',');
        const activeToken = (lastComma >= 0 ? val.slice(lastComma + 1) : val).trim();

        const ranked = rankFuzzyItems(getCachedVarSpaces(), activeToken, (s) => [
            { text: s.Name, weight: 1.4 },
            { text: s.ParentStruct, weight: 1.1 },
            { text: s.Address, weight: 0.7 },
            { text: s.IsStruct ? `struct ${s.ParentStruct || ''}` : (s.Global ? 'global' : `local scope ${s.ScopeId ?? 1}`), weight: 0.85, tag: 'related' }
        ]);
        if (ranked.length === 0) {
            dropdownEl.innerHTML = `<div class="sfunc-option-empty">No matching space or struct</div>`;
            return;
        }
        dropdownEl.innerHTML = ranked.map(({ item: s, matchKind }) => {
            const pill = matchKind === 'spell' ? ` <span class="search-match-pill">~Spell</span>`
                : (matchKind === 'fuzzy' || matchKind === 'related') ? ` <span class="search-match-pill is-related">Related</span>` : '';
            const metaText = s.IsStruct
                ? `struct:${escapeH(s.ParentStruct || 'Struct')} • S:${s.ScopeId ?? 1}`
                : (s.Global ? 'global • S:0' : `local • S:${s.ScopeId ?? 1}`);
            return `
                <div class="sfunc-option" data-space="${escapeH(s.Name)}">
                    <span class="sfunc-option-name">${escapeH(s.Name)}${pill}</span>
                    <span class="sfunc-option-meta">${metaText}</span>
                </div>
            `;
        }).join('');

        dropdownEl.querySelectorAll('.sfunc-option').forEach(opt => {
            opt.addEventListener('mousedown', (e) => {
                e.preventDefault();
                const chosen = opt.dataset.space;
                const cur = inputEl.value || '';
                const idx = cur.lastIndexOf(',');
                if (idx >= 0) {
                    const prefix = cur.slice(0, idx + 1).trimEnd();
                    inputEl.value = `${prefix} ${chosen}`;
                } else {
                    inputEl.value = chosen;
                }
                if (onUpdate) onUpdate(inputEl.value);
                dropdownEl.classList.add('hidden');
            });
        });
    };

    inputEl.addEventListener('focus', async () => {
        await fetchVarSpaces();
        renderDropdown();
        dropdownEl.classList.remove('hidden');
    });
    inputEl.addEventListener('click', async () => {
        await fetchVarSpaces();
        renderDropdown();
        dropdownEl.classList.remove('hidden');
    });
    inputEl.addEventListener('input', () => {
        if (onUpdate) onUpdate(inputEl.value);
        renderDropdown();
        dropdownEl.classList.remove('hidden');
    });
    inputEl.addEventListener('blur', () => {
        setTimeout(() => dropdownEl.classList.add('hidden'), 120);
        if (!inputEl.value.trim()) inputEl.value = 'Global';
        if (onUpdate) onUpdate(inputEl.value);
    });
}

export async function resolvePrimarySpaceAddress(spaceList, { fetchVarSpaces, getCachedVarSpaces }) {
    const primaryLocal = spaceList.find(s => s.toLowerCase() !== 'global');
    const targetName = primaryLocal || 'Global';
    if (targetName === 'Global') {
        const gRes = await fetch('app://func?Call=lSpace&SName=Global&CMD=P');
        const gAddr = (await gRes.text()).trim();
        return { spaceMode: 'Global', primaryName: 'Global', addr: gAddr || '0' };
    }

    let spaces = getCachedVarSpaces();
    let target = spaces.find(s => s.Name === targetName);
    if (!target) {
        spaces = await fetchVarSpaces();
        target = spaces.find(s => s.Name === targetName);
    }
    if (target?.Address) {
        return { spaceMode: 'Local', primaryName: targetName, addr: target.Address };
    }

    const pRes = await fetch(`app://func?Call=lSpace&SName=${encodeURIComponent(targetName)}&CMD=P`);
    let addr = (await pRes.text()).trim();
    if (!addr || addr.toLowerCase() === 'fail') {
        await fetch(`app://func?Call=lSpace&SName=${encodeURIComponent(targetName)}&CMD=C`);
        const pRes2 = await fetch(`app://func?Call=lSpace&SName=${encodeURIComponent(targetName)}&CMD=P`);
        addr = (await pRes2.text()).trim();
    }
    await fetchVarSpaces();
    return { spaceMode: 'Local', primaryName: targetName, addr };
}
