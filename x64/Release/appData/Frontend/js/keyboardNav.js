import { logToConsole } from './consoleDock.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

export function bindKeyboardNavigation({ canvas, search, onRequestAddNextNode, onDropWireOnBlank }) {
    if (!canvas || !canvas.worldCanvas) return null;

    let selectedNodeEl = null;
    let selectedOutPin = null;
    let selectedWireIdx = 0;
    let kbdWire = null; // { fromPin, cursorWorld, detachedPin, leftDetached, snapInPin }

    const heldKeys = new Set();
    let motionRafId = null;
    let lastFrameTs = 0;

    // SVG cursor marker for keyboard wire placement/detaching
    const cursorGroup = document.createElementNS(SVG_NS, 'g');
    cursorGroup.setAttribute('class', 'kbd-wire-cursor');
    cursorGroup.style.display = 'none';
    cursorGroup.style.pointerEvents = 'none';

    const cursorRing = document.createElementNS(SVG_NS, 'circle');
    cursorRing.setAttribute('r', '9');
    cursorRing.setAttribute('fill', 'rgba(56, 189, 248, 0.18)');
    cursorRing.setAttribute('stroke', '#38bdf8');
    cursorRing.setAttribute('stroke-width', '2');

    const cursorDot = document.createElementNS(SVG_NS, 'circle');
    cursorDot.setAttribute('r', '3');
    cursorDot.setAttribute('fill', '#ffffff');

    cursorGroup.append(cursorRing, cursorDot);
    canvas.svg?.appendChild(cursorGroup);

    const isModalBlocked = () => {
        if (search?.isOpen() || search?.isLocalSpaceModalOpen()) return true;
        if (document.querySelector('.props-overlay:not(.hidden), .lspace-overlay:not(.hidden), .init-node--fullscreen, .flow-dialog-overlay, .flow-file-editor-overlay:not(.hidden)')) {
            return true;
        }
        return false;
    };

    const getAllNodes = () => Array.from(canvas.worldCanvas.querySelectorAll('.bp-node'))
        .filter(el => el.closest('.world-canvas') === canvas.worldCanvas);

    const getNodeRectWorld = (el) => ({
        x: parseFloat(el.style.left) || 0,
        y: parseFloat(el.style.top) || 0,
        w: el.offsetWidth || 300,
        h: el.offsetHeight || 120
    });

    const getNodeCenterWorld = (el) => {
        const r = getNodeRectWorld(el);
        return { x: r.x + r.w / 2, y: r.y + r.h / 2 };
    };

    const getOutputPins = (nodeEl) => {
        if (!nodeEl || nodeEl.classList.contains('gf-area-node')) return [];
        return Array.from(nodeEl.querySelectorAll('.wire-pin[data-pin="out"]'));
    };

    const getNodeInputControls = (nodeEl) => {
        if (!nodeEl) return [];
        const list = nodeEl.classList.contains('gf-area-node')
            ? Array.from(nodeEl.querySelectorAll(':scope > .bp-header input:not([type="hidden"]), :scope > .bp-header select'))
            : Array.from(nodeEl.querySelectorAll('input:not([type="hidden"]), select, textarea'));
        return list.filter(el => {
            if (el.disabled) return false;
            const style = window.getComputedStyle(el);
            if (style.display === 'none' || style.visibility === 'hidden') return false;
            return el.offsetParent !== null;
        });
    };

    const clearPinHighlight = () => {
        canvas.worldCanvas.querySelectorAll('.wire-pin--kbd-active').forEach(p => {
            p.classList.remove('wire-pin--kbd-active');
        });
    };

    const clearSnapPinHighlight = () => {
        canvas.worldCanvas.querySelectorAll('.wire-pin--kbd-snap').forEach(p => {
            p.classList.remove('wire-pin--kbd-snap');
        });
    };

    const selectOutPin = (pinEl) => {
        clearPinHighlight();
        selectedOutPin = (pinEl && pinEl.isConnected) ? pinEl : null;
        selectedWireIdx = 0;
        if (selectedOutPin) {
            selectedOutPin.classList.add('wire-pin--kbd-active');
        }
    };

    const smoothPanBy = (dx, dy) => {
        canvas.cancelZoomAnimation();
        canvas.panX += dx;
        canvas.panY += dy;
        canvas.targetPanX = canvas.panX;
        canvas.targetPanY = canvas.panY;
        canvas.updateTransform();
    };

    const animateCameraTo = (nextPanX, nextPanY) => {
        canvas.targetPanX = nextPanX;
        canvas.targetPanY = nextPanY;
        canvas.targetZoom = canvas.zoom;
        if (canvas.zoomAnimId === null) {
            const step = () => {
                const ease = 0.28;
                const dx = canvas.targetPanX - canvas.panX;
                const dy = canvas.targetPanY - canvas.panY;
                if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) {
                    canvas.panX = canvas.targetPanX;
                    canvas.panY = canvas.targetPanY;
                    canvas.updateTransform();
                    canvas.zoomAnimId = null;
                    return;
                }
                canvas.panX += dx * ease;
                canvas.panY += dy * ease;
                canvas.updateTransform();
                canvas.zoomAnimId = requestAnimationFrame(step);
            };
            canvas.zoomAnimId = requestAnimationFrame(step);
        }
    };

    const ensureWorldPointInView = (worldPt, marginPx = 90, immediate = false) => {
        if (!worldPt || !canvas.viewport) return;
        const rect = canvas.viewport.getBoundingClientRect();
        const screenX = worldPt.x * canvas.zoom + canvas.panX;
        const screenY = worldPt.y * canvas.zoom + canvas.panY;

        let shiftX = 0;
        let shiftY = 0;
        if (screenX < marginPx) shiftX = marginPx - screenX;
        else if (screenX > rect.width - marginPx) shiftX = (rect.width - marginPx) - screenX;

        if (screenY < marginPx) shiftY = marginPx - screenY;
        else if (screenY > rect.height - marginPx) shiftY = (rect.height - marginPx) - screenY;

        if (shiftX !== 0 || shiftY !== 0) {
            if (immediate) {
                smoothPanBy(shiftX, shiftY);
            } else {
                animateCameraTo(canvas.panX + shiftX, canvas.panY + shiftY);
            }
        }
    };

    const focusCameraOnNode = (nodeEl) => {
        if (!nodeEl || !canvas.viewport) return;
        const c = getNodeCenterWorld(nodeEl);
        const rect = canvas.viewport.getBoundingClientRect();
        const nextPanX = (rect.width / 2) - c.x * canvas.zoom;
        const nextPanY = (rect.height / 2) - c.y * canvas.zoom;
        animateCameraTo(nextPanX, nextPanY);
    };

    const selectNode = (nodeEl, { panTo = false } = {}) => {
        canvas.worldCanvas.querySelectorAll('.bp-node--kbd-selected').forEach(n => {
            n.classList.remove('bp-node--kbd-selected');
        });
        selectedNodeEl = (nodeEl && nodeEl.isConnected) ? nodeEl : null;
        if (!selectedNodeEl) {
            selectOutPin(null);
            return null;
        }
        selectedNodeEl.classList.add('bp-node--kbd-selected');
        canvas.bringToFront(selectedNodeEl);

        const outs = getOutputPins(selectedNodeEl);
        if (!selectedOutPin || !selectedNodeEl.contains(selectedOutPin)) {
            selectOutPin(outs[0] || null);
        }
        if (panTo) focusCameraOnNode(selectedNodeEl);
        return selectedNodeEl;
    };

    const findBestNodeInDirection = (fromNode, dirKey) => {
        const nodes = getAllNodes();
        if (nodes.length === 0) return null;
        if (!fromNode || !fromNode.isConnected) {
            const rect = canvas.viewport.getBoundingClientRect();
            const vCenter = canvas.clientToWorld(rect.left + rect.width / 2, rect.top + rect.height / 2);
            return nodes.slice().sort((a, b) => {
                const ca = getNodeCenterWorld(a);
                const cb = getNodeCenterWorld(b);
                return Math.hypot(ca.x - vCenter.x, ca.y - vCenter.y) - Math.hypot(cb.x - vCenter.x, cb.y - vCenter.y);
            })[0];
        }

        const origin = getNodeCenterWorld(fromNode);
        let best = null;
        let bestScore = Infinity;

        for (const cand of nodes) {
            if (cand === fromNode) continue;
            const c = getNodeCenterWorld(cand);
            const dx = c.x - origin.x;
            const dy = c.y - origin.y;

            let primary = 0;
            let perp = 0;
            if (dirKey === 'ArrowRight') {
                if (dx <= 10) continue;
                primary = dx;
                perp = Math.abs(dy);
            } else if (dirKey === 'ArrowLeft') {
                if (dx >= -10) continue;
                primary = -dx;
                perp = Math.abs(dy);
            } else if (dirKey === 'ArrowDown') {
                if (dy <= 10) continue;
                primary = dy;
                perp = Math.abs(dx);
            } else if (dirKey === 'ArrowUp') {
                if (dy >= -10) continue;
                primary = -dy;
                perp = Math.abs(dx);
            }

            const score = primary + perp * 2.1;
            if (score < bestScore) {
                bestScore = score;
                best = cand;
            }
        }
        return best;
    };

    const findPinInDirection = (pins, curPin, dirKey) => {
        if (pins.length === 0) return null;
        if (!curPin || !pins.includes(curPin)) return pins[0];
        if (pins.length === 1) return pins[0];

        const curPos = canvas.getPinWorldCenter(curPin);
        let best = null;
        let bestScore = Infinity;

        for (const p of pins) {
            if (p === curPin) continue;
            const pos = canvas.getPinWorldCenter(p);
            const dx = pos.x - curPos.x;
            const dy = pos.y - curPos.y;
            let primary = 0;
            let perp = 0;
            if (dirKey === 'w') {
                if (dy >= -2) continue;
                primary = -dy; perp = Math.abs(dx);
            } else if (dirKey === 's') {
                if (dy <= 2) continue;
                primary = dy; perp = Math.abs(dx);
            } else if (dirKey === 'a') {
                if (dx >= -2) continue;
                primary = -dx; perp = Math.abs(dy);
            } else if (dirKey === 'd') {
                if (dx <= 2) continue;
                primary = dx; perp = Math.abs(dy);
            }
            const score = primary + perp * 2.2;
            if (score < bestScore) {
                bestScore = score;
                best = p;
            }
        }

        if (best) return best;
        const idx = pins.indexOf(curPin);
        const step = (dirKey === 's' || dirKey === 'd') ? 1 : -1;
        return pins[(idx + step + pins.length) % pins.length];
    };

    const cancelKbdWire = () => {
        delete document.body.dataset.kbdWireActive;
        if (!kbdWire) return;
        kbdWire = null;
        cursorGroup.style.display = 'none';
        canvas.previewPath.style.display = 'none';
        clearSnapPinHighlight();
    };

    const isCompatibleKbdTarget = (fromPin, inPin) => {
        if (!fromPin || !inPin || inPin.dataset.pin !== 'in') return false;
        if (fromPin.closest('.bp-node') === inPin.closest('.bp-node')) return false;
        const outKind = fromPin.dataset.pinKind || 'data';
        const inKind = inPin.dataset.pinKind || 'data';
        const isIfElseSync = Boolean(inPin.closest('.ifelse-node')) &&
            (inPin.dataset.pinName === 'in_a' || inPin.dataset.pinName === 'in_b');
        if (inKind === 'signal' && outKind !== 'signal') return false;
        if (outKind === 'signal' && inKind !== 'signal' && !isIfElseSync) return false;
        return true;
    };

    const renderKbdWireVisual = () => {
        if (!kbdWire || !kbdWire.fromPin?.isConnected) {
            cancelKbdWire();
            return;
        }
        const start = canvas.getPinWorldCenter(kbdWire.fromPin);
        const cur = kbdWire.cursorWorld;
        const isSig = kbdWire.fromPin.dataset.pinKind === 'signal';
        const color = isSig ? '#10b981' : '#38bdf8';

        canvas.previewPath.setAttribute('stroke', color);
        canvas.previewPath.style.display = '';
        canvas.previewPath.setAttribute('d', canvas.makeBezier(start, cur));

        canvas.keepWireLayerOnTop();
        if (cursorGroup.parentNode !== canvas.svg) {
            canvas.svg.appendChild(cursorGroup);
        }
        cursorRing.setAttribute('cx', cur.x);
        cursorRing.setAttribute('cy', cur.y);
        cursorRing.setAttribute('stroke', color);
        cursorDot.setAttribute('cx', cur.x);
        cursorDot.setAttribute('cy', cur.y);
        cursorGroup.style.display = '';

        // Snap & highlight closest compatible input pin within generous magnet radius
        clearSnapPinHighlight();
        const inPins = Array.from(canvas.worldCanvas.querySelectorAll('.wire-pin[data-pin="in"]'));
        let closestIn = null;
        let closestDist = Infinity;
        let closestCenter = null;

        for (const ip of inPins) {
            if (!isCompatibleKbdTarget(kbdWire.fromPin, ip)) continue;
            const ipCenter = canvas.getPinWorldCenter(ip);
            const dist = Math.hypot(cur.x - ipCenter.x, cur.y - ipCenter.y);
            if (dist < closestDist) {
                closestDist = dist;
                closestIn = ip;
                closestCenter = ipCenter;
            }
        }

        if (kbdWire.detachedPin && !kbdWire.leftDetached) {
            const dpCenter = canvas.getPinWorldCenter(kbdWire.detachedPin);
            if (Math.hypot(cur.x - dpCenter.x, cur.y - dpCenter.y) > 26) {
                kbdWire.leftDetached = true;
            }
        }

        const allowSnap = closestIn && (closestIn !== kbdWire.detachedPin || kbdWire.leftDetached);
        if (allowSnap && closestDist <= 52 && closestCenter) {
            closestIn.classList.add('wire-pin--kbd-snap');
            kbdWire.snapInPin = closestIn;

            // Visually magnet-snap preview line & cursor directly onto input pin center for exact alignment
            canvas.previewPath.setAttribute('d', canvas.makeBezier(start, closestCenter));
            cursorRing.setAttribute('cx', closestCenter.x);
            cursorRing.setAttribute('cy', closestCenter.y);
            cursorDot.setAttribute('cx', closestCenter.x);
            cursorDot.setAttribute('cy', closestCenter.y);
        } else {
            kbdWire.snapInPin = null;
        }
    };

    const dropKbdWire = () => {
        if (!kbdWire) return;
        const { fromPin, cursorWorld, snapInPin } = kbdWire;
        const dropPos = { x: cursorWorld.x, y: cursorWorld.y };
        cancelKbdWire();
        if (!fromPin?.isConnected) return;

        if (snapInPin && snapInPin.isConnected) {
            const wire = canvas.createWire(fromPin, snapInPin);
            if (wire) {
                requestAnimationFrame(() => canvas.updateWires());
                const targetNode = snapInPin.closest('.bp-node');
                if (targetNode) selectNode(targetNode, { panTo: true });
            }
            return;
        }

        // Dropped on blank canvas space -> open Search bar to add & auto-connect node
        onDropWireOnBlank?.({ fromPin, worldPos: dropPos });
    };

    const startOrDetachKbdWire = (initialDirKey) => {
        if (!selectedNodeEl || !selectedNodeEl.isConnected) {
            selectNode(findBestNodeInDirection(null, 'ArrowRight'));
        }
        if (!selectedNodeEl) return;

        canvas.cancelZoomAnimation();

        // If a wire connected to selectedOutPin (or any selected wire) is active, detach it cleanly
        const activeWire = canvas.selectedWireId
            ? canvas.wires.find(w => w.id === canvas.selectedWireId)
            : null;

        let fromPin = null;
        let initCursor = null;
        let detachedPin = null;

        if (activeWire && (!selectedOutPin || activeWire.outPin === selectedOutPin)) {
            fromPin = activeWire.outPin;
            detachedPin = activeWire.inPin;
            initCursor = canvas.getPinWorldCenter(activeWire.inPin);
            canvas.removeWire(activeWire.id);
            canvas.selectedWireId = null;
            selectOutPin(fromPin);
            logToConsole('Detached wire — move with Alt+Arrows, release Alt to connect/search, or press Space to delete.');
        } else {
            fromPin = selectedOutPin || getOutputPins(selectedNodeEl)[0];
            if (!fromPin) return;
            selectOutPin(fromPin);
            initCursor = canvas.getPinWorldCenter(fromPin);
        }

        const step = 24;
        if (initialDirKey === 'ArrowLeft') initCursor.x -= step;
        else if (initialDirKey === 'ArrowRight') initCursor.x += step;
        else if (initialDirKey === 'ArrowUp') initCursor.y -= step;
        else if (initialDirKey === 'ArrowDown') initCursor.y += step;

        kbdWire = {
            fromPin,
            cursorWorld: initCursor,
            detachedPin,
            leftDetached: !detachedPin,
            snapInPin: null
        };
        document.body.dataset.kbdWireActive = '1';
        ensureWorldPointInView(kbdWire.cursorWorld, 110, true);
        renderKbdWireVisual();
    };

    const stepMotionLoop = (ts) => {
        if (heldKeys.size === 0 || isModalBlocked()) {
            heldKeys.clear();
            motionRafId = null;
            lastFrameTs = 0;
            return;
        }
        const dt = lastFrameTs ? Math.min(0.05, (ts - lastFrameTs) / 1000) : 0.016;
        lastFrameTs = ts;

        // 1. Move selected node (Ctrl + Arrows)
        if (selectedNodeEl?.isConnected && !canvas.dragNode) {
            let nDx = 0, nDy = 0;
            const nodeSpeed = 420 / Math.max(0.4, canvas.zoom);
            if (heldKeys.has('node:ArrowLeft')) nDx -= nodeSpeed;
            if (heldKeys.has('node:ArrowRight')) nDx += nodeSpeed;
            if (heldKeys.has('node:ArrowUp')) nDy -= nodeSpeed;
            if (heldKeys.has('node:ArrowDown')) nDy += nodeSpeed;
            if (nDx !== 0 || nDy !== 0) {
                const curL = parseFloat(selectedNodeEl.style.left) || 0;
                const curT = parseFloat(selectedNodeEl.style.top) || 0;
                selectedNodeEl.style.left = `${curL + nDx * dt}px`;
                selectedNodeEl.style.top = `${curT + nDy * dt}px`;
                canvas.scheduleWireUpdate();
                ensureWorldPointInView(getNodeCenterWorld(selectedNodeEl), 85, true);
            }
        }

        // 3. Move live wire cursor (Alt + Arrows)
        if (kbdWire) {
            let wDx = 0, wDy = 0;
            const wireSpeed = 460 / Math.max(0.4, canvas.zoom);
            if (heldKeys.has('wire:ArrowLeft')) wDx -= wireSpeed;
            if (heldKeys.has('wire:ArrowRight')) wDx += wireSpeed;
            if (heldKeys.has('wire:ArrowUp')) wDy -= wireSpeed;
            if (heldKeys.has('wire:ArrowDown')) wDy += wireSpeed;
            if (wDx !== 0 || wDy !== 0) {
                kbdWire.cursorWorld.x += wDx * dt;
                kbdWire.cursorWorld.y += wDy * dt;
                ensureWorldPointInView(kbdWire.cursorWorld, 110, true);
                renderKbdWireVisual();
            }
        }

        motionRafId = requestAnimationFrame(stepMotionLoop);
    };

    const startHoldKey = (token) => {
        heldKeys.add(token);
        if (motionRafId === null) {
            lastFrameTs = 0;
            motionRafId = requestAnimationFrame(stepMotionLoop);
        }
    };

    // Click / drop sync with mouse interactions
    canvas.worldCanvas.addEventListener('mousedown', (e) => {
        const nodeEl = e.target.closest?.('.bp-node');
        if (nodeEl) {
            selectNode(nodeEl);
            const outPin = e.target.closest?.('.wire-pin[data-pin="out"]');
            if (outPin) selectOutPin(outPin);
        }
    });

    canvas.viewport.addEventListener('mousedown', (e) => {
        if (e.target === canvas.viewport || e.target === canvas.worldCanvas) {
            cancelKbdWire();
            selectNode(null);
        }
    });

    const nodeDeletionObserver = new MutationObserver(() => {
        if (selectedNodeEl && !selectedNodeEl.isConnected) {
            const replacement = findBestNodeInDirection(null, 'ArrowRight');
            selectNode(replacement);
        }
    });
    nodeDeletionObserver.observe(canvas.worldCanvas, { childList: true });

    window.addEventListener('keyup', (e) => {
        heldKeys.delete(`node:${e.key}`);
        heldKeys.delete(`wire:${e.key}`);
        if (!e.ctrlKey) {
            for (const k of Array.from(heldKeys)) {
                if (k.startsWith('node:')) heldKeys.delete(k);
            }
            camMask = 0;
        }
        if (e.key === 'Alt' || !e.altKey) {
            for (const k of Array.from(heldKeys)) {
                if (k.startsWith('wire:')) heldKeys.delete(k);
            }
            if (kbdWire) {
                dropKbdWire();
            }
        }
    }, true);

    const clearControlHolds = () => {
        for (const k of Array.from(heldKeys)) {
            if (k.startsWith('node:')) heldKeys.delete(k);
        }
        camMask = 0;
    };

    // Fresh hardware-backed Ctrl+WASD free camera engine (1=W, 2=S, 4=A, 8=D)
    let camMask = 0;
    let camRafId = null;
    let camLastTs = 0;

    const stepCameraLoop = (ts) => {
        const active = document.activeElement;
        const t = active?.tagName?.toLowerCase() || '';
        const inInput = t === 'input' || t === 'textarea' || t === 'select';
        if (!camMask || inInput || isModalBlocked()) {
            camMask = 0;
            camRafId = null;
            camLastTs = 0;
            return;
        }
        const dt = camLastTs ? Math.min(0.05, (ts - camLastTs) / 1000) : 0.016;
        camLastTs = ts;
        const camSpeed = 680;
        let vx = 0;
        let vy = 0;
        if (camMask & 1) vy += camSpeed; // W -> up
        if (camMask & 2) vy -= camSpeed; // S -> down
        if (camMask & 4) vx += camSpeed; // A -> left
        if (camMask & 8) vx -= camSpeed; // D -> right
        if (vx !== 0 || vy !== 0) {
            smoothPanBy(vx * dt, vy * dt);
        }
        camRafId = requestAnimationFrame(stepCameraLoop);
    };

    window.__flowCamMask = (mask) => {
        const next = Number(mask) || 0;
        if (next === 0) {
            camMask = 0;
            return;
        }
        if (isModalBlocked()) {
            camMask = 0;
            return;
        }
        const active = document.activeElement;
        const t = active?.tagName?.toLowerCase() || '';
        if (t === 'input' || t === 'textarea' || t === 'select') {
            camMask = 0;
            return;
        }
        const newlyPressed = next & ~camMask;
        camMask = next;
        const nudge = 28;
        if (newlyPressed & 1) smoothPanBy(0, nudge);
        if (newlyPressed & 2) smoothPanBy(0, -nudge);
        if (newlyPressed & 4) smoothPanBy(nudge, 0);
        if (newlyPressed & 8) smoothPanBy(-nudge, 0);
        if (camRafId === null) {
            camLastTs = 0;
            camRafId = requestAnimationFrame(stepCameraLoop);
        }
    };

    window.addEventListener('blur', () => {
        heldKeys.clear();
        camMask = 0;
        cancelKbdWire();
    });

    document.addEventListener('visibilitychange', () => {
        if (document.hidden) {
            heldKeys.clear();
            camMask = 0;
            cancelKbdWire();
        }
    });

    // Native CEF keyboard bridge for Alt+Space ghost-wire cancellation
    window.__flowCefKey = (tag, isDown) => {
        if (tag === 'alt_space' && isDown && kbdWire) {
            cancelKbdWire();
        }
    };

    window.addEventListener('keydown', (e) => {
        if (!e.ctrlKey) clearControlHolds();
        if (isModalBlocked()) return;

        const active = document.activeElement;
        const activeTag = active?.tagName?.toLowerCase() || '';
        const isEditingInput = activeTag === 'input' || activeTag === 'textarea' || activeTag === 'select';
        const key = e.key;
        const lk = (key || '').toLowerCase();

        // Ctrl + Space -> Delete selected node immediately (works from canvas OR inside a node input)
        if (e.ctrlKey && !e.altKey && !e.shiftKey && e.code === 'Space') {
            e.preventDefault();
            e.stopImmediatePropagation();
            const targetDel = selectedNodeEl?.isConnected ? selectedNodeEl : active?.closest?.('.bp-node');
            if (targetDel?.isConnected) {
                if (targetDel.dataset.lockedPortal === '1' || targetDel.dataset.lockedCore === '1') {
                    logToConsole('Start, End, Get and End Portal nodes are protected and cannot be deleted.', true);
                    return;
                }
                if (isEditingInput) active.blur();
                cancelKbdWire();
                const rmBtn = targetDel.querySelector('.btn-remove');
                if (rmBtn) rmBtn.click();
                else targetDel.remove();
            }
            return;
        }

        // Escape inside a node input returns focus cleanly to the selected node / canvas system
        if (key === 'Escape') {
            if (kbdWire) {
                e.preventDefault();
                cancelKbdWire();
                return;
            }
            if (isEditingInput) {
                e.preventDefault();
                const ownerNode = active.closest('.bp-node');
                if (ownerNode) selectNode(ownerNode);
                active.blur();
                return;
            }
        }

        // Shift + Arrow inside single-line input/select or node focus switches between node inputs
        if (e.shiftKey && !e.ctrlKey && !e.altKey && (key === 'ArrowUp' || key === 'ArrowDown' || key === 'ArrowLeft' || key === 'ArrowRight')) {
            if (activeTag === 'textarea') return; // preserve text selection inside multiline code editors
            const targetNode = active?.closest?.('.bp-node') || selectedNodeEl;
            if (targetNode) {
                const ctrls = getNodeInputControls(targetNode);
                if (ctrls.length > 0) {
                    e.preventDefault();
                    selectNode(targetNode);
                    const curIdx = isEditingInput ? ctrls.indexOf(active) : -1;
                    const delta = (key === 'ArrowDown' || key === 'ArrowRight') ? 1 : -1;
                    const nextIdx = curIdx === -1
                        ? (delta > 0 ? 0 : ctrls.length - 1)
                        : (curIdx + delta + ctrls.length) % ctrls.length;
                    const nextEl = ctrls[nextIdx];
                    nextEl.focus();
                    if (nextEl.select) nextEl.select();
                    return;
                }
            }
        }

        // Enter while moving a keyboard wire drops/connects or opens Search
        if (key === 'Enter' && kbdWire) {
            e.preventDefault();
            e.stopImmediatePropagation();
            dropKbdWire();
            return;
        }

        // Enter inside a node advances inputs or, on Area / last input, opens Search
        if (key === 'Enter' && !e.shiftKey && !e.altKey) {
            if (activeTag === 'textarea' && !e.ctrlKey) return; // keep newline in code editors unless Ctrl+Enter
            const ownerArea = active?.closest?.('.gf-viewport') ? active.closest('.gf-area-node') : null;
            const targetNode = active?.closest?.('.bp-node') || (isEditingInput ? null : selectedNodeEl);
            if (!targetNode) return;

            e.preventDefault();
            if (!ownerArea) selectNode(targetNode);

            if (!isEditingInput && targetNode.classList.contains('gf-area-node')) {
                onRequestAddNextNode?.(targetNode, null);
                return;
            }

            const ctrls = getNodeInputControls(targetNode);
            if (!isEditingInput) {
                if (ctrls.length > 0) {
                    ctrls[0].focus();
                    ctrls[0].select?.();
                } else {
                    onRequestAddNextNode?.(targetNode, selectedOutPin || getOutputPins(targetNode)[0]);
                }
                return;
            }

            const idx = ctrls.indexOf(active);
            if (idx >= 0 && idx + 1 < ctrls.length) {
                const nxt = ctrls[idx + 1];
                nxt.focus();
                nxt.select?.();
            } else {
                active.blur();
                if (ownerArea) {
                    onRequestAddNextNode?.(ownerArea, null);
                } else {
                    onRequestAddNextNode?.(targetNode, selectedOutPin || getOutputPins(targetNode)[0]);
                }
            }
            return;
        }

        if (isEditingInput) return;

        // Space (or Alt+Space while dragging wire) cancels/deletes active ghost wire before Search opens
        if (e.code === 'Space' && !e.ctrlKey && !e.shiftKey) {
            if (kbdWire) {
                e.preventDefault();
                e.stopImmediatePropagation();
                cancelKbdWire();
                return;
            }
            return; // let canvas wire-delete or search open handle Space cleanly
        }

        // Ctrl + WASD -> Prevent default page actions (motion handled cleanly by window.__flowCamMask)
        if (e.ctrlKey && !e.altKey && !e.shiftKey && (e.code === 'KeyW' || e.code === 'KeyA' || e.code === 'KeyS' || e.code === 'KeyD')) {
            e.preventDefault();
            e.stopImmediatePropagation();
            return;
        }

        // Ctrl + Arrows -> Move selected node around
        if (e.ctrlKey && !e.altKey && !e.shiftKey && (key === 'ArrowLeft' || key === 'ArrowRight' || key === 'ArrowUp' || key === 'ArrowDown')) {
            e.preventDefault();
            if (!selectedNodeEl?.isConnected) selectNode(findBestNodeInDirection(null, 'ArrowRight'));
            if (!selectedNodeEl) return;
            if (!e.repeat) {
                const nudge = 18;
                const l = parseFloat(selectedNodeEl.style.left) || 0;
                const t = parseFloat(selectedNodeEl.style.top) || 0;
                if (key === 'ArrowLeft') selectedNodeEl.style.left = `${l - nudge}px`;
                if (key === 'ArrowRight') selectedNodeEl.style.left = `${l + nudge}px`;
                if (key === 'ArrowUp') selectedNodeEl.style.top = `${t - nudge}px`;
                if (key === 'ArrowDown') selectedNodeEl.style.top = `${t + nudge}px`;
                canvas.scheduleWireUpdate();
                ensureWorldPointInView(getNodeCenterWorld(selectedNodeEl), 85, true);
            }
            startHoldKey(`node:${key}`);
            return;
        }

        // Shift + WASD -> Switch active output pin on selected node
        if (e.shiftKey && !e.ctrlKey && !e.altKey && (lk === 'w' || lk === 'a' || lk === 's' || lk === 'd')) {
            e.preventDefault();
            if (!selectedNodeEl?.isConnected) selectNode(findBestNodeInDirection(null, 'ArrowRight'));
            if (!selectedNodeEl) return;
            const pins = getOutputPins(selectedNodeEl);
            if (pins.length === 0) return;
            const nextPin = findPinInDirection(pins, selectedOutPin, lk);
            if (nextPin) {
                selectOutPin(nextPin);
                canvas.clearSelectedWire();
            }
            return;
        }

        // Alt + WASD -> Switch between wires attached to selected output pin & focus camera
        if (e.altKey && !e.ctrlKey && !e.shiftKey && (lk === 'w' || lk === 'a' || lk === 's' || lk === 'd')) {
            e.preventDefault();
            if (!selectedNodeEl?.isConnected) selectNode(findBestNodeInDirection(null, 'ArrowRight'));
            if (!selectedNodeEl) return;
            if (!selectedOutPin || !selectedNodeEl.contains(selectedOutPin)) {
                selectOutPin(getOutputPins(selectedNodeEl)[0] || null);
            }
            if (!selectedOutPin) return;
            const wires = canvas.wires.filter(w => w.outPin === selectedOutPin && w.inPin?.isConnected);
            if (wires.length === 0) {
                logToConsole('No outgoing wires on selected output pin.');
                return;
            }
            const delta = (lk === 's' || lk === 'd') ? 1 : -1;
            selectedWireIdx = (selectedWireIdx + delta + wires.length) % wires.length;
            const chosenWire = wires[selectedWireIdx];
            canvas.selectWire(chosenWire.id);
            const pOut = canvas.getPinWorldCenter(chosenWire.outPin);
            const pIn = canvas.getPinWorldCenter(chosenWire.inPin);
            ensureWorldPointInView({ x: (pOut.x + pIn.x) / 2, y: (pOut.y + pIn.y) / 2 }, 120);
            return;
        }

        // Alt + Arrows -> Create or Detach wire onto movable keyboard cursor (auto-connects on input pin)
        if (e.altKey && !e.ctrlKey && !e.shiftKey && (key === 'ArrowLeft' || key === 'ArrowRight' || key === 'ArrowUp' || key === 'ArrowDown')) {
            e.preventDefault();
            if (!kbdWire) {
                startOrDetachKbdWire(key);
            } else if (!e.repeat) {
                const step = 16;
                if (key === 'ArrowLeft') kbdWire.cursorWorld.x -= step;
                if (key === 'ArrowRight') kbdWire.cursorWorld.x += step;
                if (key === 'ArrowUp') kbdWire.cursorWorld.y -= step;
                if (key === 'ArrowDown') kbdWire.cursorWorld.y += step;
                ensureWorldPointInView(kbdWire.cursorWorld, 110, true);
                renderKbdWireVisual();
            }
            if (kbdWire) startHoldKey(`wire:${key}`);
            return;
        }

        // Plain Arrow Keys -> Snap selection to nearest node along axis & focus camera
        if (!e.ctrlKey && !e.altKey && !e.shiftKey && (key === 'ArrowLeft' || key === 'ArrowRight' || key === 'ArrowUp' || key === 'ArrowDown')) {
            e.preventDefault();
            const nextNode = findBestNodeInDirection(selectedNodeEl, key);
            if (nextNode) {
                selectNode(nextNode, { panTo: true });
            }
        }
    }, true);

    return {
        selectNode,
        getSelectedNode: () => selectedNodeEl,
        getSelectedOutPin: () => selectedOutPin,
        cancelKbdWire,
        resetWorkspaceNav: () => {
            heldKeys.clear();
            camMask = 0;
            cancelKbdWire();
            selectNode(null);
        }
    };
}
