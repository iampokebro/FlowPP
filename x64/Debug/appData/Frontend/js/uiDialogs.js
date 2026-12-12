function createDialogShell(title, bodyEl, footerBtns) {
    return new Promise((resolve) => {
        const overlay = document.createElement('div');
        overlay.className = 'flow-dialog-overlay';

        const card = document.createElement('div');
        card.className = 'flow-dialog-card';

        const hdr = document.createElement('div');
        hdr.className = 'flow-dialog-header';
        hdr.textContent = title;

        const body = document.createElement('div');
        body.className = 'flow-dialog-body';
        body.appendChild(bodyEl);

        const ftr = document.createElement('div');
        ftr.className = 'flow-dialog-footer';

        const finish = (val) => {
            window.removeEventListener('keydown', onKey, true);
            overlay.remove();
            resolve(val);
        };

        for (const btnSpec of footerBtns) {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = `flow-dialog-btn ${btnSpec.cls || ''}`.trim();
            b.textContent = btnSpec.label;
            b.addEventListener('click', () => finish(btnSpec.onClick()));
            ftr.appendChild(b);
        }

        const onKey = (e) => {
            if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                finish(null);
            } else if (e.key === 'Enter' && !e.shiftKey) {
                const okBtn = footerBtns.find(b => b.isDefault);
                if (okBtn) {
                    e.preventDefault();
                    e.stopPropagation();
                    finish(okBtn.onClick());
                }
            }
        };
        window.addEventListener('keydown', onKey, true);

        overlay.addEventListener('mousedown', (e) => {
            if (e.target === overlay) finish(null);
        });

        card.append(hdr, body, ftr);
        overlay.appendChild(card);
        document.body.appendChild(overlay);
    });
}

export async function showPromptDialog({ title = 'Input', label = 'Name', value = '', placeholder = '' } = {}) {
    const wrap = document.createElement('div');
    const lbl = document.createElement('label');
    lbl.className = 'flow-dialog-label';
    lbl.textContent = label;
    const inp = document.createElement('input');
    inp.type = 'text';
    inp.className = 'flow-dialog-input';
    inp.value = value;
    inp.placeholder = placeholder;
    wrap.append(lbl, inp);

    requestAnimationFrame(() => {
        inp.focus();
        inp.select();
    });

    const res = await createDialogShell(title, wrap, [
        { label: 'Cancel', cls: 'is-secondary', onClick: () => null },
        { label: 'Confirm', cls: 'is-primary', isDefault: true, onClick: () => inp.value }
    ]);
    return res === null ? null : String(res);
}

export async function showConfirmDialog({ title = 'Confirm', message = '', confirmLabel = 'Confirm', danger = false } = {}) {
    const p = document.createElement('p');
    p.className = 'flow-dialog-msg';
    p.textContent = message;

    const res = await createDialogShell(title, p, [
        { label: 'Cancel', cls: 'is-secondary', onClick: () => false },
        { label: confirmLabel, cls: danger ? 'is-danger' : 'is-primary', isDefault: true, onClick: () => true }
    ]);
    return res === true;
}

export async function showTwoFieldDialog({
    title = 'New Workshop',
    labelA = 'Subfolder',
    valueA = '',
    placeholderA = 'e.g. MathModules',
    suggestionsA = [],
    labelB = 'Workshop Name',
    valueB = '',
    placeholderB = 'e.g. VectorOps'
} = {}) {
    const wrap = document.createElement('div');
    wrap.className = 'flow-dialog-fields';

    const lbl1 = document.createElement('label');
    lbl1.className = 'flow-dialog-label';
    lbl1.textContent = labelA;
    const inp1 = document.createElement('input');
    inp1.type = 'text';
    inp1.className = 'flow-dialog-input';
    inp1.value = valueA;
    inp1.placeholder = placeholderA;

    const dlId = `dl_${Date.now()}`;
    if (suggestionsA.length > 0) {
        const dl = document.createElement('datalist');
        dl.id = dlId;
        for (const s of suggestionsA) {
            const opt = document.createElement('option');
            opt.value = s;
            dl.appendChild(opt);
        }
        wrap.appendChild(dl);
        inp1.setAttribute('list', dlId);
    }

    const lbl2 = document.createElement('label');
    lbl2.className = 'flow-dialog-label';
    lbl2.textContent = labelB;
    const inp2 = document.createElement('input');
    inp2.type = 'text';
    inp2.className = 'flow-dialog-input';
    inp2.value = valueB;
    inp2.placeholder = placeholderB;

    wrap.append(lbl1, inp1, lbl2, inp2);

    requestAnimationFrame(() => {
        if (valueA) {
            inp2.focus();
            inp2.select();
        } else {
            inp1.focus();
            inp1.select();
        }
    });

    const res = await createDialogShell(title, wrap, [
        { label: 'Cancel', cls: 'is-secondary', onClick: () => null },
        {
            label: 'Create',
            cls: 'is-primary',
            isDefault: true,
            onClick: () => ({ valueA: inp1.value.trim(), valueB: inp2.value.trim() })
        }
    ]);
    return res;
}

export function showWorkspaceSearchDialog({
    title = 'Select Target Workspace',
    items = [],
    placeholder = 'Search workspace name (tabs or Space)...'
} = {}) {
    return new Promise((resolve) => {
        const overlay = document.createElement('div');
        overlay.className = 'flow-dialog-overlay';

        const card = document.createElement('div');
        card.className = 'search-modal ws-picker-modal';

        const hdr = document.createElement('div');
        hdr.className = 'search-header';
        hdr.innerHTML = `
            <span class="search-icon">⌕</span>
            <input type="text" class="ws-picker-input" placeholder="${String(placeholder).replace(/"/g, '&quot;')}" autocomplete="off">
            <kbd class="esc-hint">↑ / ↓</kbd>
            <kbd class="esc-hint">ENTER</kbd>
            <kbd class="esc-hint">ESC</kbd>
        `;

        const sub = document.createElement('div');
        sub.className = 'ws-picker-sub';
        sub.textContent = title;

        const results = document.createElement('div');
        results.className = 'search-results ws-picker-results';

        card.append(sub, hdr, results);
        overlay.appendChild(card);
        document.body.appendChild(overlay);

        const inp = hdr.querySelector('.ws-picker-input');
        let selectedIdx = 0;
        let filtered = [];

        const finish = (val) => {
            window.removeEventListener('keydown', onKey, true);
            overlay.remove();
            resolve(val);
        };

        const render = () => {
            const q = inp.value.trim().toLowerCase();
            filtered = (items || []).filter(it => {
                const name = String(it?.name || it || '').toLowerCase();
                return !q || name.includes(q);
            });
            if (selectedIdx >= filtered.length) selectedIdx = 0;

            results.innerHTML = '';
            if (filtered.length === 0) {
                const empty = document.createElement('div');
                empty.className = 'search-empty';
                empty.textContent = q
                    ? `No existing workspace matching "${inp.value.trim()}". Create or open that workspace tab first.`
                    : 'No other workspaces found. Create another tab or workshop first.';
                results.appendChild(empty);
                return;
            }

            filtered.forEach((it, idx) => {
                const name = typeof it === 'string' ? it : it.name;
                const badge = typeof it === 'string' ? 'Workspace' : (it.source || 'Workspace');
                const row = document.createElement('div');
                row.className = `search-item${idx === selectedIdx ? ' selected' : ''}`;
                row.innerHTML = `
                    <div class="search-item-main">
                        <div class="search-fn-title">${name.replace(/</g, '&lt;')}</div>
                    </div>
                    <span class="search-kind-badge">${badge.replace(/</g, '&lt;')}</span>
                `;
                row.addEventListener('click', () => finish(name));
                results.appendChild(row);
            });
            results.querySelector('.search-item.selected')?.scrollIntoView({ block: 'nearest' });
        };

        const onKey = (e) => {
            if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                finish(null);
            } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                e.stopPropagation();
                if (filtered.length > 0) {
                    selectedIdx = (selectedIdx + 1) % filtered.length;
                    render();
                }
            } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                e.stopPropagation();
                if (filtered.length > 0) {
                    selectedIdx = (selectedIdx - 1 + filtered.length) % filtered.length;
                    render();
                }
            } else if (e.key === 'Enter') {
                e.preventDefault();
                e.stopPropagation();
                const picked = filtered[selectedIdx];
                if (picked) {
                    finish(typeof picked === 'string' ? picked : picked.name);
                }
            }
        };

        window.addEventListener('keydown', onKey, true);
        inp.addEventListener('input', () => {
            selectedIdx = 0;
            render();
        });
        overlay.addEventListener('mousedown', (e) => {
            if (e.target === overlay) finish(null);
        });

        render();
        requestAnimationFrame(() => inp.focus());
    });
}
