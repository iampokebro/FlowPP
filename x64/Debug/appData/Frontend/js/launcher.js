import { escapeHtml } from './nodes/ideEditor.js';
import { fetchWorkspaceState } from './workspaceIO.js';

function formatShortDate(iso) {
    if (!iso) return '';
    try {
        const d = new Date(iso);
        if (Number.isNaN(d.getTime())) return iso;
        return d.toLocaleDateString() + ' ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    } catch (_) {
        return String(iso);
    }
}

export function showProjectLauncher({ initialWsState = null } = {}) {
    return new Promise((resolve) => {
        const overlay = document.getElementById('flowLauncherOverlay');
        if (!overlay) {
            resolve(null);
            return;
        }

        const listEl = overlay.querySelector('#launcherRecentList');
        const newBtn = overlay.querySelector('#launcherNewBtn');
        const openBtn = overlay.querySelector('#launcherOpenBtn');
        const dragEl = overlay.querySelector('#launcherDragHeader');
        const closeBtn = overlay.querySelector('#launcherCloseBtn');
        const newStepBox = overlay.querySelector('#launcherNewStep');
        const listPane = overlay.querySelector('#launcherListPane');
        const locInp = overlay.querySelector('#launcherLocInput');
        const locBrowseBtn = overlay.querySelector('#launcherLocBrowseBtn');
        const nameInp = overlay.querySelector('#launcherNameInput');
        const previewPathEl = overlay.querySelector('#launcherPreviewPath');
        const createConfirmBtn = overlay.querySelector('#launcherCreateConfirmBtn');
        const createCancelBtn = overlay.querySelector('#launcherCreateCancelBtn');
        const statusEl = overlay.querySelector('#launcherStatusMsg');
        const confirmBackdrop = overlay.querySelector('#launcherConfirmBackdrop');
        const delProjNameEl = overlay.querySelector('#launcherDelProjName');
        const delProjPathEl = overlay.querySelector('#launcherDelProjPath');
        const delCancelBtn = overlay.querySelector('#launcherDelCancelBtn');
        const delConfirmBtn = overlay.querySelector('#launcherDelConfirmBtn');

        let wsState = initialWsState || {};
        let resolved = false;
        let pendingDeleteDir = '';

        const setStatus = (msg, isErr = false) => {
            if (!statusEl) return;
            statusEl.style.color = isErr ? '#f87171' : '#94a3b8';
            statusEl.textContent = msg || '';
        };

        const finishSuccess = async (projData) => {
            if (resolved) return;
            resolved = true;
            try {
                await fetch('app://func?Call=win&CMD=MaxForce');
            } catch (_) {}
            overlay.classList.add('hidden');
            resolve(projData);
        };

        const updatePreview = () => {
            const loc = (locInp?.value || '').trim().replace(/\\/g, '/').replace(/\/+$/, '');
            const nm = (nameInp?.value || '').trim().replace(/[\/\\:*?"<>|]/g, '') || 'NewProject';
            if (previewPathEl) {
                previewPathEl.textContent = loc ? `${loc}/${nm}  (flowpp_project.json + Space/)` : `Select a parent folder location first`;
            }
        };

        const showNewStep = (pickedDir = '') => {
            listPane?.classList.add('hidden');
            newStepBox?.classList.remove('hidden');
            if (pickedDir && locInp) locInp.value = pickedDir.replace(/\\/g, '/').replace(/\/+$/, '');
            if (nameInp && !nameInp.value.trim()) nameInp.value = '';
            updatePreview();
            setTimeout(() => {
                nameInp?.focus();
            }, 30);
        };

        const hideNewStep = () => {
            newStepBox?.classList.add('hidden');
            listPane?.classList.remove('hidden');
            setStatus('');
        };

        const openProjectDir = async (dir) => {
            if (!dir) return;
            setStatus('Opening project...');
            try {
                const res = await fetch(`app://func?Call=ws&CMD=openProject&Dir=${encodeURIComponent(dir)}`);
                const parsed = JSON.parse((await res.text()).trim());
                if (!parsed?.ok) {
                    setStatus(parsed?.error || 'Could not open project folder.', true);
                    return;
                }
                await finishSuccess(parsed);
            } catch (err) {
                setStatus(`Open error: ${err.message}`, true);
            }
        };

        const renderRecentList = () => {
            if (!listEl) return;
            const recents = Array.isArray(wsState.recentProjects) ? wsState.recentProjects.filter(p => p?.exists) : [];
            if (recents.length === 0 && wsState.lastProjectDir) {
                const fallbackName = String(wsState.lastProjectDir).split(/[\\/]/).filter(Boolean).pop() || 'Last Project';
                recents.push({
                    name: fallbackName,
                    path: wsState.lastProjectDir,
                    updatedAt: '',
                    exists: true
                });
            }

            if (recents.length === 0) {
                listEl.innerHTML = `
                    <div class="launcher-empty">
                        <div class="launcher-empty-title">No Recent Projects Yet</div>
                        <div class="launcher-empty-sub">Click <strong>New Project</strong> to choose a folder &amp; name, or <strong>Open Project</strong> to load an existing Flow++ directory.</div>
                    </div>
                `;
                return;
            }

            listEl.innerHTML = recents.map((proj, idx) => `
                <div class="launcher-proj-item${idx === 0 ? ' is-last' : ''}" data-path="${escapeHtml(proj.path)}" title="${escapeHtml(proj.path)}">
                    <div class="launcher-proj-icon">${idx === 0 ? '★' : '◈'}</div>
                    <div class="launcher-proj-info">
                        <div class="launcher-proj-name">
                            <span class="launcher-proj-title">${escapeHtml(proj.name)}</span>
                            ${idx === 0 ? '<span class="launcher-last-pill">Last Opened</span>' : ''}
                        </div>
                        <div class="launcher-proj-path">${escapeHtml(proj.path)}</div>
                        ${proj.updatedAt ? `<div class="launcher-proj-time">Opened ${escapeHtml(formatShortDate(proj.updatedAt))}</div>` : ''}
                    </div>
                    <div class="launcher-proj-meta">
                        <button type="button" class="launcher-row-del-btn" data-dir="${escapeHtml(proj.path)}" data-name="${escapeHtml(proj.name)}" title="Delete entire project folder from disk">Delete</button>
                        <button type="button" class="launcher-row-open-btn">Open</button>
                    </div>
                </div>
            `).join('');

            listEl.querySelectorAll('.launcher-proj-item').forEach(row => {
                const dir = row.dataset.path;
                row.addEventListener('click', (e) => {
                    if (e.target.closest('.launcher-row-del-btn')) return;
                    openProjectDir(dir);
                });
            });

            listEl.querySelectorAll('.launcher-row-del-btn').forEach(btn => {
                btn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    pendingDeleteDir = btn.dataset.dir || '';
                    if (!pendingDeleteDir || !confirmBackdrop) return;
                    if (delProjNameEl) delProjNameEl.textContent = btn.dataset.name || pendingDeleteDir;
                    if (delProjPathEl) delProjPathEl.textContent = pendingDeleteDir;
                    confirmBackdrop.classList.remove('hidden');
                });
            });
        };

        const closeDeleteConfirm = () => {
            pendingDeleteDir = '';
            confirmBackdrop?.classList.add('hidden');
        };

        delCancelBtn?.addEventListener('click', closeDeleteConfirm);
        confirmBackdrop?.addEventListener('click', (e) => {
            if (e.target === confirmBackdrop) closeDeleteConfirm();
        });
        delConfirmBtn?.addEventListener('click', async () => {
            const targetDir = pendingDeleteDir;
            if (!targetDir) return;
            delConfirmBtn.disabled = true;
            setStatus('Deleting project from disk...');
            try {
                const res = await fetch(`app://func?Call=ws&CMD=deleteProject&Dir=${encodeURIComponent(targetDir)}`);
                const parsed = JSON.parse((await res.text()).trim());
                if (!parsed?.ok) {
                    setStatus(parsed?.error || 'Could not delete project.', true);
                    return;
                }
                wsState = parsed.state || wsState;
                closeDeleteConfirm();
                renderRecentList();
                setStatus(`Deleted project from disk.`);
            } catch (err) {
                setStatus(`Delete error: ${err.message}`, true);
            } finally {
                delConfirmBtn.disabled = false;
            }
        });

        dragEl?.addEventListener('mousedown', (e) => {
            if (e.target.closest('button') || e.button !== 0) return;
            fetch('app://func?Call=win&CMD=Drag').catch(() => {});
        });

        closeBtn?.addEventListener('click', () => {
            fetch('app://func?Call=win&CMD=Close').catch(() => {});
        });

        const pickFolder = async () => {
            const init = locInp?.value || wsState.projectsRoot || 'C:/';
            const res = await fetch(`app://func?Call=browse&Mode=dir&InitialDir=${encodeURIComponent(init)}`);
            return (await res.text()).trim();
        };

        newBtn?.addEventListener('click', async () => {
            setStatus('Choose parent folder location for your new project...');
            const picked = await pickFolder();
            if (!picked) {
                setStatus('Folder selection cancelled.');
                return;
            }
            setStatus('');
            showNewStep(picked);
        });

        locBrowseBtn?.addEventListener('click', async () => {
            const picked = await pickFolder();
            if (picked) {
                locInp.value = picked.replace(/\\/g, '/').replace(/\/+$/, '');
                updatePreview();
            }
        });

        locInp?.addEventListener('input', updatePreview);
        nameInp?.addEventListener('input', updatePreview);
        nameInp?.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                createConfirmBtn?.click();
            } else if (e.key === 'Escape') {
                hideNewStep();
            }
        });

        createCancelBtn?.addEventListener('click', () => hideNewStep());

        createConfirmBtn?.addEventListener('click', async () => {
            const loc = (locInp?.value || '').trim();
            const pName = (nameInp?.value || '').trim();
            if (!loc) {
                setStatus('Please choose a folder location first.', true);
                return;
            }
            if (!pName) {
                setStatus('Please enter a project name.', true);
                nameInp?.focus();
                return;
            }
            createConfirmBtn.disabled = true;
            setStatus('Creating project folder, metadata & Space...');
            try {
                const res = await fetch(`app://func?Call=ws&CMD=createProject&Location=${encodeURIComponent(loc)}&Name=${encodeURIComponent(pName)}`);
                const parsed = JSON.parse((await res.text()).trim());
                if (!parsed?.ok) {
                    setStatus(parsed?.error || 'Failed creating project.', true);
                    return;
                }
                await finishSuccess(parsed);
            } catch (err) {
                setStatus(`Create error: ${err.message}`, true);
            } finally {
                createConfirmBtn.disabled = false;
            }
        });

        openBtn?.addEventListener('click', async () => {
            setStatus('Select a Flow++ project folder...');
            const picked = await pickFolder();
            if (!picked) {
                setStatus('Cancelled.');
                return;
            }
            await openProjectDir(picked);
        });

        (async () => {
            try {
                wsState = (await fetchWorkspaceState()) || wsState;
            } catch (_) {}
            renderRecentList();
            overlay.classList.remove('hidden');
        })();
    });
}
