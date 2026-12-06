import { loadASTData } from './astLoader.js';
import { GraphCanvas } from './canvas.js';
import {
    buildInitializerNode,
    buildFunctionCallNode,
    buildLocalSpaceNode,
    buildSFuncNode,
    buildVariableNode
} from './nodes.js';
import { SearchPalette } from './search.js';
import { syncSFuncsFromBackend } from './sFuncRegistry.js';
import { fetchVarSpaces } from './varSpaceRegistry.js';

function populateStarterBlueprint(canvas) {
    const fnNodeObj = buildInitializerNode();
    const fnEl = fnNodeObj.element;
    const fnNameInp = fnEl.querySelector('input[placeholder*="Function"], .inp-fname, input[type="text"]');
    const rTypeInp = fnEl.querySelector('input[placeholder*="Return"], .inp-rtype');
    const codeArea = fnEl.querySelector('textarea');

    if (fnNameInp) fnNameInp.value = 'add';
    if (rTypeInp) rTypeInp.value = 'int';
    if (codeArea) codeArea.value = 'int i = 2;';
    canvas.addNode(fnEl, 45, 75);

    const sfuncObj = buildSFuncNode({ fName: 'add' });
    canvas.addNode(sfuncObj.element, 735, 95);
}

function initCustomTitlebar() {
    if (!navigator.userAgent.includes('Windows')) {
        document.body.classList.add('platform-linux');
    }
    const dragBar = document.getElementById('titlebarDrag');
    const minBtn = document.getElementById('winMinBtn');
    const maxBtn = document.getElementById('winMaxBtn');
    const closeBtn = document.getElementById('winCloseBtn');

    const sendWinCmd = async (cmd) => {
        try {
            const res = await fetch(`app://func?Call=win&CMD=${cmd}`);
            return (await res.text()).trim();
        } catch (_) {
            return '0';
        }
    };

    const syncMaxIcon = (isMax) => {
        if (!maxBtn) return;
        maxBtn.innerHTML = isMax === '1'
            ? '<svg width="10" height="10" viewBox="0 0 10 10"><rect x="2.5" y="1" width="6.5" height="6.5" fill="none" stroke="currentColor" stroke-width="1.2"/><rect x="1" y="2.5" width="6.5" height="6.5" fill="#0e1118" stroke="currentColor" stroke-width="1.2"/></svg>'
            : '<svg width="10" height="10" viewBox="0 0 10 10"><rect x="1.5" y="1.5" width="7" height="7" fill="none" stroke="currentColor" stroke-width="1.3"/></svg>';
    };

    dragBar?.addEventListener('mousedown', (e) => {
        if (e.button !== 0 || e.target.closest('button, input, .zoom-controls')) return;
        sendWinCmd('Drag');
    });

    dragBar?.addEventListener('dblclick', async (e) => {
        if (e.target.closest('button, input, .zoom-controls')) return;
        syncMaxIcon(await sendWinCmd('Max'));
    });

    minBtn?.addEventListener('click', () => sendWinCmd('Min'));
    maxBtn?.addEventListener('click', async () => syncMaxIcon(await sendWinCmd('Max')));
    closeBtn?.addEventListener('click', () => sendWinCmd('Close'));
}

async function init() {
    initCustomTitlebar();

    const zoomLabel = document.getElementById('zoomLabel');
    const canvas = new GraphCanvas('viewport', 'worldCanvas', (zoom) => {
        if (zoomLabel) zoomLabel.textContent = `${Math.round(zoom * 100)}%`;
    });

    const search = new SearchPalette({
        overlayId: 'searchOverlay',
        inputId: 'searchInput',
        resultsId: 'searchResults',
        onSelect: (fnMeta) => {
            const { x, y } = canvas.getSpawnCoordsFromCursor();
            const nodeEl = buildFunctionCallNode(fnMeta);
            canvas.addNode(nodeEl, x, y);
        },
        onLocalSpaceCreated: (payload) => {
            const { x, y } = canvas.getSpawnCoordsFromCursor();
            const nodeEl = buildLocalSpaceNode(payload);
            canvas.addNode(nodeEl, x, y);
        },
        onSFuncCreated: (fnMeta) => {
            const { x, y } = canvas.getSpawnCoordsFromCursor();
            const fName = fnMeta?.__isCustomSFunc ? fnMeta.Name : '';
            const { element } = buildSFuncNode({ fName });
            canvas.addNode(element, x, y);
        },
        onVarNodeCreated: (opts) => {
            const { x, y } = canvas.getSpawnCoordsFromCursor();
            const { element } = buildVariableNode(opts);
            canvas.addNode(element, x, y);
        }
    });

    const [astFunctions] = await Promise.all([
        loadASTData(),
        syncSFuncsFromBackend(),
        fetchVarSpaces()
    ]);
    search.setItems(astFunctions);

    document.getElementById('openSearchBtn')?.addEventListener('click', () => search.open());
    document.getElementById('zoomInBtn')?.addEventListener('click', () => canvas.zoomBy(1.18));
    document.getElementById('zoomOutBtn')?.addEventListener('click', () => canvas.zoomBy(1 / 1.18));
    zoomLabel?.addEventListener('click', () => canvas.resetZoom());

    document.getElementById('addNodeBtn')?.addEventListener('click', () => {
        const { element, index } = buildInitializerNode();
        const offset = (index % 6) * 32;
        const pos = canvas.clientToWorld(60 + offset, 95 + offset);
        canvas.addNode(element, pos.x, pos.y);
    });

    populateStarterBlueprint(canvas);
}

init();
