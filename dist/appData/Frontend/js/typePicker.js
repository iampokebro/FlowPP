import { rankFuzzyItems } from './fuzzySearch.js';
import { getRegisteredStructs } from './structRegistry.js';

function esc(s) {
    return String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

export const SCALAR_TYPE_OPTIONS = [
    { value: 'double', group: 'Scalar', keywords: 'double float64 real number' },
    { value: 'float', group: 'Scalar', keywords: 'float float32 single precision' },
    { value: 'int', group: 'Scalar', keywords: 'int integer int32 whole' },
    { value: 'string', group: 'Scalar', keywords: 'string text str std::string' },
    { value: 'char', group: 'Scalar', keywords: 'char character letter byte' },
    { value: 'bool', group: 'Scalar', keywords: 'bool boolean true false' }
];

export const CONTAINER_ELEMENT_PRESETS = [
    ...SCALAR_TYPE_OPTIONS,
    { value: 'array', group: 'Container', keywords: 'array list collection' },
    { value: 'vector', group: 'Container', keywords: 'vector dynamic list' }
];

export const FULL_VAR_TYPE_PRESETS = [
    ...SCALAR_TYPE_OPTIONS,
    { value: 'array', group: 'Collection', keywords: 'array fixed list collection' },
    { value: 'vector', group: 'Collection', keywords: 'vector dynamic list' },
    { value: 'matrix', group: 'Collection', keywords: 'matrix 2d grid table' }
];

export function buildTypeOptionList({
    mode = 'collectionElem', // 'collectionElem' | 'varType' | 'gpuType' | 'structField'
    dimension = 'coding',
    excludeStructName = ''
} = {}) {
    const dim = String(dimension || 'coding').trim().toLowerCase() === 'gpu' ? 'gpu' : 'coding';
    const base = mode === 'gpuType'
        ? [
            { value: 'float', group: 'GPU Scalar', keywords: 'float f32' },
            { value: 'int', group: 'GPU Scalar', keywords: 'int integer' },
            { value: 'double', group: 'GPU Scalar', keywords: 'double f64' },
            { value: 'uchar', group: 'GPU Scalar', keywords: 'uchar unsigned byte' },
            { value: 'char', group: 'GPU Scalar', keywords: 'char byte' },
            { value: 'array', group: 'GPU Buffer', keywords: 'array buffer' },
            { value: 'vector', group: 'GPU Buffer', keywords: 'vector buffer' },
            { value: 'matrix', group: 'GPU Buffer', keywords: 'matrix 2d buffer' }
        ]
        : (mode === 'varType' || mode === 'structField' ? FULL_VAR_TYPE_PRESETS : CONTAINER_ELEMENT_PRESETS);

    const structs = getRegisteredStructs().filter(s => {
        if (!s.name) return false;
        if (excludeStructName && s.name === excludeStructName) return false;
        return (s.dimension || 'coding') === dim || dim === 'coding';
    });

    const structItems = structs.map(s => ({
        value: s.name,
        group: 'Struct',
        keywords: `struct record ${s.name} ${(s.fields || []).map(f => f.name).join(' ')}`
    }));

    const seen = new Set();
    const combined = [];
    for (const item of [...base, ...structItems]) {
        if (seen.has(item.value)) continue;
        seen.add(item.value);
        combined.push(item);
    }
    return combined;
}

/**
 * Attaches a Shift-at-Midnight fuzzy searchable dropdown onto an <input> element
 * + sibling .sfunc-dropdown container. Supports typing custom nested types too.
 */
export function attachSearchableTypePicker({
    inputEl,
    dropdownEl,
    getOptions,
    onPicked = null
}) {
    if (!inputEl || !dropdownEl) return () => {};

    let activeIdx = 0;
    let currentItems = [];
    let filterText = '';
    let userTypedSinceOpen = false;

    const close = () => {
        dropdownEl.classList.add('hidden');
        userTypedSinceOpen = false;
    };

    const render = (query = '') => {
        const opts = typeof getOptions === 'function' ? getOptions() : [];
        const q = String(query || '').trim();
        const ranked = q
            ? rankFuzzyItems(opts, q, (o) => [
                { text: o.value, weight: 1.5 },
                { text: o.group, weight: 0.9, tag: 'related' },
                { text: o.keywords, weight: 0.75, tag: 'related' }
            ], { limit: 32 })
            : opts.slice(0, 32).map(item => ({ item, matchKind: 'exact' }));

        currentItems = ranked.map(r => r.item);
        if (q && !currentItems.some(i => i.value === q)) {
            currentItems.push({ value: q, group: 'Custom', keywords: q });
        }

        if (activeIdx >= currentItems.length) activeIdx = 0;
        if (currentItems.length === 0) {
            dropdownEl.innerHTML = `<div class="sfunc-option-empty">No matching type</div>`;
            return;
        }

        dropdownEl.innerHTML = currentItems.map((it, idx) => {
            const pill = ranked[idx]?.matchKind === 'spell' ? ` <span class="search-match-pill">~Spell</span>`
                : (ranked[idx]?.matchKind === 'fuzzy' || ranked[idx]?.matchKind === 'related')
                    ? ` <span class="search-match-pill is-related">Related</span>` : '';
            return `
                <div class="sfunc-option${idx === activeIdx ? ' active' : ''}" data-idx="${idx}">
                    <span class="sfunc-option-name">${esc(it.value)}${pill}</span>
                    <span class="sfunc-option-meta">${esc(it.group || '')}</span>
                </div>
            `;
        }).join('');

        dropdownEl.querySelectorAll('.sfunc-option').forEach((row) => {
            row.addEventListener('mousedown', (e) => {
                e.preventDefault();
                e.stopPropagation();
                const i = parseInt(row.dataset.idx, 10);
                const chosen = currentItems[i];
                if (chosen) {
                    inputEl.value = chosen.value;
                    close();
                    inputEl.dispatchEvent(new Event('change', { bubbles: true }));
                    onPicked?.(chosen.value);
                }
            });
        });
    };

    const openAll = () => {
        activeIdx = 0;
        filterText = '';
        userTypedSinceOpen = false;
        render('');
        dropdownEl.classList.remove('hidden');
    };

    const onFocus = () => {
        openAll();
        inputEl.select?.();
    };
    const onClick = (e) => {
        e.stopPropagation();
        if (dropdownEl.classList.contains('hidden')) {
            openAll();
        }
    };
    const onInput = () => {
        userTypedSinceOpen = true;
        filterText = inputEl.value;
        activeIdx = 0;
        render(filterText);
        dropdownEl.classList.remove('hidden');
    };
    const onBlur = () => {
        setTimeout(() => {
            close();
            if (userTypedSinceOpen) {
                onPicked?.(inputEl.value.trim());
            }
        }, 130);
    };
    const onKeyDown = (e) => {
        if (e.key === 'Escape') {
            if (!dropdownEl.classList.contains('hidden')) {
                e.stopPropagation();
                close();
            }
            return;
        }
        if (dropdownEl.classList.contains('hidden')) {
            if (e.key === 'ArrowDown') {
                e.preventDefault();
                openAll();
            }
            return;
        }
        if (e.key === 'ArrowDown' && currentItems.length > 0) {
            e.preventDefault();
            e.stopPropagation();
            activeIdx = (activeIdx + 1) % currentItems.length;
            render(userTypedSinceOpen ? filterText : '');
        } else if (e.key === 'ArrowUp' && currentItems.length > 0) {
            e.preventDefault();
            e.stopPropagation();
            activeIdx = (activeIdx - 1 + currentItems.length) % currentItems.length;
            render(userTypedSinceOpen ? filterText : '');
        } else if (e.key === 'Enter' && currentItems.length > 0) {
            e.preventDefault();
            e.stopPropagation();
            const chosen = currentItems[activeIdx];
            if (chosen) {
                inputEl.value = chosen.value;
                close();
                inputEl.dispatchEvent(new Event('change', { bubbles: true }));
                onPicked?.(chosen.value);
            }
        }
    };

    inputEl.addEventListener('focus', onFocus);
    inputEl.addEventListener('click', onClick);
    inputEl.addEventListener('input', onInput);
    inputEl.addEventListener('blur', onBlur);
    inputEl.addEventListener('keydown', onKeyDown);

    return () => {
        inputEl.removeEventListener('focus', onFocus);
        inputEl.removeEventListener('click', onClick);
        inputEl.removeEventListener('input', onInput);
        inputEl.removeEventListener('blur', onBlur);
        inputEl.removeEventListener('keydown', onKeyDown);
    };
}
