const SVG_NS = 'http://www.w3.org/2000/svg';
const MIN_ZOOM = 0.25;
const MAX_ZOOM = 2.5;

export class GraphCanvas {
    constructor(viewportId, worldCanvasId, optsOrCallback = null) {
        this.viewport = typeof viewportId === 'string' ? document.getElementById(viewportId) : viewportId;
        this.worldCanvas = typeof worldCanvasId === 'string' ? document.getElementById(worldCanvasId) : worldCanvasId;
        if (typeof optsOrCallback === 'function') {
            this.onZoomChange = optsOrCallback;
            this.onDropWireOnBlank = null;
            this.onInvalidWire = null;
            this.onWireSpliced = null;
            this.isSubCanvas = false;
        } else {
            const opts = optsOrCallback || {};
            this.onZoomChange = opts.onZoomChange || null;
            this.onDropWireOnBlank = opts.onDropWireOnBlank || null;
            this.onInvalidWire = opts.onInvalidWire || null;
            this.onWireSpliced = opts.onWireSpliced || null;
            this.isSubCanvas = Boolean(opts.isSubCanvas);
        }

        this.spliceWireOnDrop = true;
        this.hoverSpliceWire = null;

        this.panX = 0;
        this.panY = 0;
        this.zoom = 1;
        this.targetPanX = 0;
        this.targetPanY = 0;
        this.targetZoom = 1;
        this.zoomAnimId = null;

        this.isPanning = false;
        this.panStartX = 0;
        this.panStartY = 0;
        this.topZIndex = 10;

        this.lastMouseClientX = window.innerWidth / 2;
        this.lastMouseClientY = window.innerHeight / 2;

        this.wires = [];
        this.selectedWireId = null;
        this.dragWire = null;
        this.dragNode = null;
        this.wireRafPending = false;
        this.wireIdCounter = 0;

        this.initWireLayer();
        this.initPanEvents();
        this.initDragEvents();
        this.initZoomEvents();
        this.initWireEvents();
        this.initNodeRemovalObserver();
        this.updateTransform();
    }

    initNodeRemovalObserver() {
        this.nodeObserver = new MutationObserver((mutations) => {
            let removedAny = false;
            for (const mut of mutations) {
                for (const removed of mut.removedNodes) {
                    if (removed.nodeType === 1 && removed.classList?.contains('bp-node')) {
                        this.removeWiresForNode(removed);
                        removedAny = true;
                    }
                }
            }
            if (removedAny) this.updateWires();
        });
        this.nodeObserver.observe(this.worldCanvas, { childList: true });
    }

    removeWiresForNode(nodeEl) {
        if (!nodeEl) return;
        const stale = this.wires.filter(w =>
            nodeEl.contains(w.outPin) || nodeEl.contains(w.inPin) ||
            !w.outPin?.isConnected || !w.inPin?.isConnected
        );
        for (const w of stale) {
            if (this.selectedWireId === w.id) this.selectedWireId = null;
            this.removeWire(w.id);
        }
    }

    initWireLayer() {
        const svg = document.createElementNS(SVG_NS, 'svg');
        svg.classList.add('wire-layer');
        svg.style.cssText = `
            position: absolute;
            inset: 0;
            width: 1px;
            height: 1px;
            overflow: visible;
            pointer-events: none;
            z-index: 99999;
        `;

        const defs = document.createElementNS(SVG_NS, 'defs');
        defs.innerHTML = `
            <style>
                @keyframes wireFlow {
                    to { stroke-dashoffset: -28; }
                }
                .wire-path-flow {
                    stroke-dasharray: none;
                }
                .wire-path-selected {
                    stroke: #facc15 !important;
                    stroke-dasharray: 8 4;
                    animation: wireFlow 0.75s linear infinite;
                }
                .wire-path-executing {
                    stroke: #fde047 !important;
                    stroke-width: 3.5 !important;
                    stroke-dasharray: 10 4;
                    animation: wireFlow 0.55s linear infinite;
                }
                .wire-path-splice-hover {
                    stroke: #f59e0b !important;
                    stroke-width: 4 !important;
                    stroke-dasharray: 7 4;
                    animation: wireFlow 0.5s linear infinite;
                }
            </style>
        `;

        this.previewPath = document.createElementNS(SVG_NS, 'path');
        this.previewPath.setAttribute('fill', 'none');
        this.previewPath.setAttribute('stroke', '#38bdf8');
        this.previewPath.setAttribute('stroke-width', '2.5');
        this.previewPath.setAttribute('stroke-dasharray', '6 6');
        this.previewPath.style.display = 'none';

        svg.appendChild(defs);
        svg.appendChild(this.previewPath);
        this.worldCanvas.appendChild(svg);
        this.svg = svg;
    }

    keepWireLayerOnTop() {
        if (this.svg && this.worldCanvas.lastElementChild !== this.svg) {
            this.worldCanvas.appendChild(this.svg);
        }
    }

    getAncestorScale() {
        const rect = this.viewport.getBoundingClientRect();
        return this.viewport.offsetWidth > 0 ? (rect.width / this.viewport.offsetWidth) : 1;
    }

    initPanEvents() {
        this._onWinMouseMove = (e) => {
            this.lastMouseClientX = e.clientX;
            this.lastMouseClientY = e.clientY;

            if (this.dragNode) {
                const { nodeEl, offsetX, offsetY } = this.dragNode;
                const world = this.clientToWorld(e.clientX, e.clientY);
                nodeEl.style.left = `${world.x - offsetX}px`;
                nodeEl.style.top = `${world.y - offsetY}px`;
                this.scheduleWireUpdate();
                this.updateSpliceHover(nodeEl, e.shiftKey);
                return;
            }

            if (this.dragWire) {
                const end = this.clientToWorld(e.clientX, e.clientY);
                const d = this.dragWire.fromPin.dataset.pin === 'in'
                    ? this.makeBezier(end, this.dragWire.start)
                    : this.makeBezier(this.dragWire.start, end);
                this.previewPath.setAttribute('d', d);
                return;
            }

            if (!this.isPanning) return;
            const scale = this.getAncestorScale();
            this.panX = this.panOriginX + (e.clientX - this.panStartClientX) / scale;
            this.panY = this.panOriginY + (e.clientY - this.panStartClientY) / scale;
            this.targetPanX = this.panX;
            this.targetPanY = this.panY;
            this.updateTransform();
        };
        window.addEventListener('mousemove', this._onWinMouseMove);

        this.viewport.addEventListener('mousedown', (e) => {
            if (this.isSubCanvas) e.stopPropagation();
            if (e.target !== this.viewport && e.target !== this.worldCanvas) return;
            this.clearSelectedWire();
            this.cancelZoomAnimation();
            this.isPanning = true;
            this.panStartClientX = e.clientX;
            this.panStartClientY = e.clientY;
            this.panOriginX = this.panX;
            this.panOriginY = this.panY;
        });

        this._onWinMouseUp = (e) => {
            this.isPanning = false;

            if (this.dragNode) {
                const droppedNode = this.dragNode.nodeEl;
                droppedNode.classList.remove('is-dragging');
                this.dragNode = null;
                this.clearSpliceHover();
                this.updateWires();
                if (this.spliceWireOnDrop && !e.shiftKey) {
                    this.trySpliceNodeIntoWire(droppedNode);
                }
            }

            if (!this.dragWire) return;
            const dragInfo = this.dragWire;
            this.previewPath.style.display = 'none';
            this.dragWire = null;

            const targetPin = e.target.closest?.('.wire-pin');
            if (targetPin && dragInfo.fromPin !== targetPin && targetPin.closest('.world-canvas') === this.worldCanvas) {
                this.createWire(dragInfo.fromPin, targetPin);
                return;
            }
            if (targetPin && targetPin.closest('.world-canvas') !== this.worldCanvas) {
                this.onInvalidWire?.('Blocked: Cannot connect across Graph Function boundary.');
                return;
            }

            const movedDist = Math.hypot(
                (e.clientX ?? dragInfo.startClientX) - dragInfo.startClientX,
                (e.clientY ?? dragInfo.startClientY) - dragInfo.startClientY
            );
            if (movedDist > 8 && !e.target.closest?.('.bp-node:not(.gf-area-node)')) {
                if (this.viewport.contains(e.target) || !this.isSubCanvas) {
                    const worldPos = this.clientToWorld(e.clientX, e.clientY);
                    this.onDropWireOnBlank?.({
                        fromPin: dragInfo.fromPin,
                        worldPos,
                        clientX: e.clientX,
                        clientY: e.clientY
                    });
                }
            }
        };
        window.addEventListener('mouseup', this._onWinMouseUp);
    }

    initDragEvents() {
        // Single delegated drag handler on worldCanvas avoids per-node global listeners
        this.worldCanvas.addEventListener('mousedown', (e) => {
            const nodeEl = e.target.closest?.('.bp-node');
            if (!nodeEl || nodeEl.closest('.world-canvas') !== this.worldCanvas) return;
            this.bringToFront(nodeEl);

            const header = e.target.closest?.('.bp-header');
            if (!header || header.closest('.bp-node') !== nodeEl || nodeEl.classList.contains('init-node--fullscreen')) return;
            if (e.target.closest('.btn-remove, .btn-ide-win, .wire-pin, button, input, select')) return;

            e.stopPropagation();
            nodeEl.classList.add('is-dragging');
            const startWorld = this.clientToWorld(e.clientX, e.clientY);
            const currentLeft = parseFloat(nodeEl.style.left) || 0;
            const currentTop = parseFloat(nodeEl.style.top) || 0;
            this.dragNode = {
                nodeEl,
                offsetX: startWorld.x - currentLeft,
                offsetY: startWorld.y - currentTop
            };
        });
    }

    scheduleWireUpdate() {
        if (this.wireRafPending) return;
        this.wireRafPending = true;
        requestAnimationFrame(() => {
            this.wireRafPending = false;
            this.updateWires();
        });
    }

    canScrollInsideTarget(target) {
        const scrollable = target?.closest?.('textarea, .response-box, .lspace-response-box, .search-results, .sfunc-dropdown, .mviz-table-scroll');
        if (!scrollable) return false;
        return scrollable.scrollHeight > scrollable.clientHeight + 1 ||
            scrollable.scrollWidth > scrollable.clientWidth + 1;
    }

    initZoomEvents() {
        this.viewport.addEventListener('wheel', (e) => {
            if (this.isSubCanvas) e.stopPropagation();
            if (!e.ctrlKey && this.canScrollInsideTarget(e.target)) {
                return;
            }
            e.preventDefault();
            const factor = Math.exp(-e.deltaY * 0.0014);
            this.zoomAt(this.targetZoom * factor, e.clientX, e.clientY, true);
        }, { passive: false });

        if (!this.isSubCanvas) {
            this._onZoomKey = (e) => {
                if (!e.ctrlKey) return;
                const cx = window.innerWidth / 2;
                const cy = window.innerHeight / 2;
                if (e.key === '=' || e.key === '+') {
                    e.preventDefault();
                    this.zoomAt(this.targetZoom * 1.15, cx, cy, true);
                } else if (e.key === '-') {
                    e.preventDefault();
                    this.zoomAt(this.targetZoom / 1.15, cx, cy, true);
                } else if (e.key === '0') {
                    e.preventDefault();
                    this.resetZoom();
                }
            };
            window.addEventListener('keydown', this._onZoomKey);
        }
    }

    cancelZoomAnimation() {
        if (this.zoomAnimId !== null) {
            cancelAnimationFrame(this.zoomAnimId);
            this.zoomAnimId = null;
        }
        this.targetZoom = this.zoom;
        this.targetPanX = this.panX;
        this.targetPanY = this.panY;
    }

    zoomAt(nextZoom, clientX, clientY, animate = true) {
        const clamped = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, nextZoom));
        const rect = this.viewport.getBoundingClientRect();
        const scale = this.getAncestorScale();
        const vx = (clientX - rect.left) / scale;
        const vy = (clientY - rect.top) / scale;

        // Anchor zoom around the world point currently under (vx, vy)
        const worldX = (vx - this.targetPanX) / this.targetZoom;
        const worldY = (vy - this.targetPanY) / this.targetZoom;

        this.targetZoom = clamped;
        this.targetPanX = vx - worldX * clamped;
        this.targetPanY = vy - worldY * clamped;

        if (!animate) {
            this.zoom = this.targetZoom;
            this.panX = this.targetPanX;
            this.panY = this.targetPanY;
            this.updateTransform();
            return;
        }

        if (this.zoomAnimId === null) {
            const step = () => {
                const ease = 0.28;
                const dz = this.targetZoom - this.zoom;
                const dx = this.targetPanX - this.panX;
                const dy = this.targetPanY - this.panY;

                if (Math.abs(dz) < 0.001 && Math.abs(dx) < 0.25 && Math.abs(dy) < 0.25) {
                    this.zoom = this.targetZoom;
                    this.panX = this.targetPanX;
                    this.panY = this.targetPanY;
                    this.updateTransform();
                    this.zoomAnimId = null;
                    return;
                }

                this.zoom += dz * ease;
                this.panX += dx * ease;
                this.panY += dy * ease;
                this.updateTransform();
                this.zoomAnimId = requestAnimationFrame(step);
            };
            this.zoomAnimId = requestAnimationFrame(step);
        }
    }

    zoomBy(multiplier) {
        const rect = this.viewport.getBoundingClientRect();
        this.zoomAt(this.targetZoom * multiplier, rect.left + rect.width / 2, rect.top + rect.height / 2, true);
    }

    resetZoom() {
        const rect = this.viewport.getBoundingClientRect();
        this.zoomAt(1, rect.left + rect.width / 2, rect.top + rect.height / 2, true);
    }

    initWireEvents() {
        this.worldCanvas.addEventListener('mousedown', (e) => {
            const pin = e.target.closest?.('.wire-pin');
            if (!pin || pin.closest('.world-canvas') !== this.worldCanvas) return;
            e.stopPropagation();
            this.clearSelectedWire();
            const start = this.getPinWorldCenter(pin);
            this.dragWire = {
                fromPin: pin,
                start,
                startClientX: e.clientX,
                startClientY: e.clientY
            };
            this.previewPath.setAttribute('stroke', pin.dataset.pinKind === 'signal' ? '#10b981' : '#38bdf8');
            this.previewPath.style.display = '';
            this.previewPath.setAttribute('d', this.makeBezier(start, start));
        });

        this._onWireKey = (e) => {
            if (e.code !== 'Space' || !this.selectedWireId) return;
            const tag = document.activeElement?.tagName?.toLowerCase();
            if (tag === 'input' || tag === 'textarea' || tag === 'select') return;

            e.preventDefault();
            e.stopImmediatePropagation();
            this.removeWire(this.selectedWireId);
            this.selectedWireId = null;
        };
        window.addEventListener('keydown', this._onWireKey, true);
    }

    destroy() {
        if (this._onWinMouseMove) window.removeEventListener('mousemove', this._onWinMouseMove);
        if (this._onWinMouseUp) window.removeEventListener('mouseup', this._onWinMouseUp);
        if (this._onZoomKey) window.removeEventListener('keydown', this._onZoomKey);
        if (this._onWireKey) window.removeEventListener('keydown', this._onWireKey, true);
        this.nodeObserver?.disconnect();
    }

    clientToWorld(clientX, clientY) {
        const rect = this.viewport.getBoundingClientRect();
        const scale = this.getAncestorScale();
        return {
            x: ((clientX - rect.left) / scale - this.panX) / this.zoom,
            y: ((clientY - rect.top) / scale - this.panY) / this.zoom
        };
    }

    getPinWorldCenter(pinEl) {
        const pinRect = pinEl.getBoundingClientRect();
        return this.clientToWorld(
            pinRect.left + pinRect.width / 2,
            pinRect.top + pinRect.height / 2
        );
    }

    makeBezier(a, b) {
        const dx = Math.max(60, Math.abs(b.x - a.x) * 0.5);
        return `M ${a.x} ${a.y} C ${a.x + dx} ${a.y}, ${b.x - dx} ${b.y}, ${b.x} ${b.y}`;
    }

    sampleBezierPoints(a, b, steps = 18) {
        const dx = Math.max(60, Math.abs(b.x - a.x) * 0.5);
        const c1x = a.x + dx, c1y = a.y;
        const c2x = b.x - dx, c2y = b.y;
        const pts = [];
        for (let i = 0; i <= steps; i++) {
            const t = i / steps;
            const u = 1 - t;
            const x = (u * u * u * a.x) + (3 * u * u * t * c1x) + (3 * u * t * t * c2x) + (t * t * t * b.x);
            const y = (u * u * u * a.y) + (3 * u * u * t * c1y) + (3 * u * t * t * c2y) + (t * t * t * b.y);
            pts.push({ x, y });
        }
        return pts;
    }

    getSplicePinsForKind(nodeEl, wireKind) {
        if (!nodeEl) return null;
        if (wireKind === 'signal') {
            const inPin = nodeEl.querySelector('.wire-pin[data-pin="in"][data-pin-kind="signal"]');
            const outPin = nodeEl.querySelector('.wire-pin[data-pin="out"][data-pin-kind="signal"]');
            return (inPin && outPin) ? { inPin, outPin } : null;
        }
        const inPin = nodeEl.querySelector('.wire-pin[data-pin="in"][data-pin-kind="data"]');
        const outPin = nodeEl.querySelector('.wire-pin[data-pin="out"][data-pin-kind="data"], .wire-pin.wire-out[data-space]');
        return (inPin && outPin) ? { inPin, outPin } : null;
    }

    findWireUnderNode(nodeEl) {
        if (!nodeEl || this.wires.length === 0) return null;
        const x0 = (parseFloat(nodeEl.style.left) || 0) - 8;
        const y0 = (parseFloat(nodeEl.style.top) || 0) - 8;
        const w = (nodeEl.offsetWidth || 260) + 16;
        const h = (nodeEl.offsetHeight || 120) + 16;
        const x1 = x0 + w;
        const y1 = y0 + h;
        const cx = x0 + w / 2;
        const cy = y0 + h / 2;

        let bestWire = null;
        let bestDist = Infinity;

        for (const wire of this.wires) {
            if (!wire.outPin?.isConnected || !wire.inPin?.isConnected) continue;
            if (nodeEl.contains(wire.outPin) || nodeEl.contains(wire.inPin)) continue;

            const wireKind = (wire.outPin.dataset.pinKind === 'signal' && wire.inPin.dataset.pinKind === 'signal')
                ? 'signal'
                : 'data';
            if (!this.getSplicePinsForKind(nodeEl, wireKind)) continue;

            const a = this.getPinWorldCenter(wire.outPin);
            const b = this.getPinWorldCenter(wire.inPin);
            const pts = this.sampleBezierPoints(a, b, 18);
            for (const p of pts) {
                if (p.x >= x0 && p.x <= x1 && p.y >= y0 && p.y <= y1) {
                    const d = Math.hypot(p.x - cx, p.y - cy);
                    if (d < bestDist) {
                        bestDist = d;
                        bestWire = wire;
                    }
                }
            }
        }
        return bestWire;
    }

    clearSpliceHover() {
        if (this.hoverSpliceWire?.animPath) {
            this.hoverSpliceWire.animPath.classList.remove('wire-path-splice-hover');
        }
        this.hoverSpliceWire = null;
    }

    updateSpliceHover(nodeEl, shiftHeld = false) {
        this.clearSpliceHover();
        if (!this.spliceWireOnDrop || shiftHeld) return;
        const hit = this.findWireUnderNode(nodeEl);
        if (hit?.animPath) {
            hit.animPath.classList.add('wire-path-splice-hover');
            this.hoverSpliceWire = hit;
        }
    }

    trySpliceNodeIntoWire(nodeEl) {
        const hit = this.findWireUnderNode(nodeEl);
        if (!hit) return false;
        const wireKind = (hit.outPin.dataset.pinKind === 'signal' && hit.inPin.dataset.pinKind === 'signal')
            ? 'signal'
            : 'data';
        const pins = this.getSplicePinsForKind(nodeEl, wireKind);
        if (!pins) return false;

        const origOut = hit.outPin;
        const origIn = hit.inPin;
        this.removeWire(hit.id);
        this.createWire(origOut, pins.inPin);
        this.createWire(pins.outPin, origIn);
        this.onWireSpliced?.({ nodeEl, wireKind });
        return true;
    }

    syncNodeConnectionMetadata(outPin, inPin, isConnecting) {
        const outNode = outPin.closest('.bp-node');
        const inNode = inPin.closest('.bp-node');
        const sourceId = isConnecting ? (outNode?.dataset.nodeId || '') : '';
        const sourcePin = isConnecting ? (outPin.dataset.pinName || '') : '';
        const sourceKind = isConnecting ? (outPin.dataset.pinKind || 'data') : '';

        if (isConnecting && sourceId) {
            inPin.dataset.connectedFromId = sourceId;
            inPin.dataset.connectedFromPin = sourcePin;
            inPin.dataset.connectedFromKind = sourceKind;
            if (inNode) inNode.dataset.sourceNodeId = sourceId;
        } else {
            delete inPin.dataset.connectedFromId;
            delete inPin.dataset.connectedFromPin;
            delete inPin.dataset.connectedFromKind;
            if (inNode) {
                const remainingInPin = inNode.querySelector('.wire-pin[data-pin="in"][data-connected-from-id]');
                if (remainingInPin) {
                    inNode.dataset.sourceNodeId = remainingInPin.dataset.connectedFromId;
                } else {
                    delete inNode.dataset.sourceNodeId;
                }
            }
        }

        if (inNode) {
            inNode.dispatchEvent(new CustomEvent('wire-connection-change', {
                detail: {
                    sourceNodeId: sourceId || null,
                    sourcePinName: sourcePin || null,
                    sourcePinKind: sourceKind || null,
                    inPin,
                    outPin
                }
            }));
        }
    }

    getWiresFromPin(nodeId, outPinName = null) {
        return this.wires.filter(w => {
            if (!w.outPin?.isConnected || !w.inPin?.isConnected) return false;
            const srcId = w.outPin.closest('.bp-node')?.dataset.nodeId;
            if (srcId !== nodeId) return false;
            if (outPinName && w.outPin.dataset.pinName !== outPinName) return false;
            return true;
        });
    }

    createWire(pinA, pinB) {
        if (!pinA || !pinB || pinA === pinB) return null;

        const dirA = pinA.dataset.pin;
        const dirB = pinB.dataset.pin;

        let outPin = null;
        let inPin = null;
        if (dirA === 'out' && dirB === 'in') {
            outPin = pinA;
            inPin = pinB;
        } else if (dirA === 'in' && dirB === 'out') {
            outPin = pinB;
            inPin = pinA;
        } else {
            return null;
        }

        if (outPin.closest('.bp-node') === inPin.closest('.bp-node')) return null;
        if (outPin.closest('.world-canvas') !== this.worldCanvas || inPin.closest('.world-canvas') !== this.worldCanvas) {
            this.onInvalidWire?.('Blocked: Graph Function pins cannot connect across area boundary.');
            return null;
        }

        const outKind = outPin.dataset.pinKind || 'data';
        const inKind = inPin.dataset.pinKind || 'data';
        const isIfElseSyncPin = Boolean(inPin.closest('.ifelse-node')) && (inPin.dataset.pinName === 'in_a' || inPin.dataset.pinName === 'in_b');

        if (inKind === 'signal' && outKind !== 'signal') {
            this.onInvalidWire?.('Blocked: Signal input pin must connect to a Signal output pin (cannot connect data/return pin).');
            return null;
        }
        if (outKind === 'signal' && inKind !== 'signal' && !isIfElseSyncPin) {
            this.onInvalidWire?.('Blocked: Signal output pin must connect to a Signal input pin.');
            return null;
        }

        const existingOnInput = this.wires.find(w => w.inPin === inPin);
        if (existingOnInput) {
            if (existingOnInput.outPin === outPin) return existingOnInput;
            this.removeWire(existingOnInput.id);
        }

        const id = `wire_${++this.wireIdCounter}`;
        const group = document.createElementNS(SVG_NS, 'g');
        group.style.pointerEvents = 'auto';
        group.style.cursor = 'pointer';

        const hitPath = document.createElementNS(SVG_NS, 'path');
        hitPath.setAttribute('fill', 'none');
        hitPath.setAttribute('stroke', 'transparent');
        hitPath.setAttribute('stroke-width', '14');

        const isSignalWire = outPin.dataset.pinKind === 'signal';
        const wireColor = isSignalWire ? '#10b981' : '#38bdf8';

        const basePath = document.createElementNS(SVG_NS, 'path');
        basePath.setAttribute('fill', 'none');
        basePath.setAttribute('stroke', `${wireColor}44`);
        basePath.setAttribute('stroke-width', '3');

        const animPath = document.createElementNS(SVG_NS, 'path');
        animPath.setAttribute('fill', 'none');
        animPath.setAttribute('stroke', wireColor);
        animPath.setAttribute('stroke-width', '2.5');
        animPath.classList.add('wire-path-flow');

        const selectHandler = (e) => {
            e.stopPropagation();
            this.selectWire(id);
        };
        hitPath.addEventListener('mousedown', selectHandler);
        animPath.addEventListener('mousedown', selectHandler);

        group.append(hitPath, basePath, animPath);
        this.svg.appendChild(group);
        this.keepWireLayerOnTop();

        const wire = { id, outPin, inPin, group, hitPath, basePath, animPath };
        this.wires.push(wire);

        this.syncNodeConnectionMetadata(outPin, inPin, true);
        this.updateWires();
        window.dispatchEvent(new CustomEvent('flowpp:wires-changed'));
        return wire;
    }

    selectWire(id) {
        this.clearSelectedWire();
        this.selectedWireId = id;
        const wire = this.wires.find(w => w.id === id);
        if (wire) {
            wire.animPath.classList.add('wire-path-selected');
            wire.basePath.classList.add('wire-path-selected');
        }
    }

    clearSelectedWire() {
        if (!this.selectedWireId) return;
        const prev = this.wires.find(w => w.id === this.selectedWireId);
        if (prev) {
            prev.animPath.classList.remove('wire-path-selected');
            prev.basePath.classList.remove('wire-path-selected');
        }
        this.selectedWireId = null;
    }

    removeWire(id) {
        const idx = this.wires.findIndex(w => w.id === id);
        if (idx === -1) return;
        const wire = this.wires[idx];
        this.syncNodeConnectionMetadata(wire.outPin, wire.inPin, false);
        wire.group.remove();
        this.wires.splice(idx, 1);
        window.dispatchEvent(new CustomEvent('flowpp:wires-changed'));
    }

    updateWires() {
        // Read all pin coordinates first before writing SVG attributes to avoid layout thrashing
        const nextList = [];
        const paths = [];
        for (const w of this.wires) {
            if (!w.outPin.isConnected || !w.inPin.isConnected) {
                this.syncNodeConnectionMetadata(w.outPin, w.inPin, false);
                w.group.remove();
                continue;
            }
            nextList.push(w);
            paths.push({
                wire: w,
                d: this.makeBezier(this.getPinWorldCenter(w.outPin), this.getPinWorldCenter(w.inPin))
            });
        }
        this.wires = nextList;
        for (const item of paths) {
            item.wire.hitPath.setAttribute('d', item.d);
            item.wire.basePath.setAttribute('d', item.d);
            item.wire.animPath.setAttribute('d', item.d);
        }
    }

    updateTransform() {
        this.worldCanvas.style.transform = `translate3d(${this.panX}px, ${this.panY}px, 0) scale(${this.zoom})`;

        const major = 120 * this.zoom;
        const minor = 24 * this.zoom;
        this.viewport.style.backgroundSize =
            `100% 100%, ${major}px ${major}px, ${major}px ${major}px, ${minor}px ${minor}px, ${minor}px ${minor}px`;
        this.viewport.style.backgroundPosition =
            `0 0, ${this.panX}px ${this.panY}px, ${this.panX}px ${this.panY}px, ${this.panX}px ${this.panY}px, ${this.panX}px ${this.panY}px`;

        const minorAlpha = Math.max(0, Math.min(0.035, (this.zoom - 0.35) * 0.05));
        this.viewport.style.setProperty('--grid-minor', `rgba(255, 255, 255, ${minorAlpha.toFixed(4)})`);

        if (this.onZoomChange) {
            this.onZoomChange(this.zoom);
        }
    }

    getSpawnCoordsFromCursor() {
        const world = this.clientToWorld(this.lastMouseClientX, this.lastMouseClientY);
        return {
            x: world.x - 150,
            y: world.y - 40
        };
    }

    bringToFront(nodeEl) {
        this.topZIndex++;
        if (this.topZIndex >= 99998) this.topZIndex = 99998;
        nodeEl.style.zIndex = this.topZIndex;
        this.keepWireLayerOnTop();
    }

    addNode(nodeEl, x, y) {
        nodeEl.style.left = `${x}px`;
        nodeEl.style.top = `${y}px`;
        nodeEl._flowCanvas = this;
        this.worldCanvas.appendChild(nodeEl);
        this.bringToFront(nodeEl);
        this.updateWires();
        requestAnimationFrame(() => this.updateWires());
    }
}
