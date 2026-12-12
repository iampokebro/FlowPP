import { getRegisteredSFuncs, subscribeSFuncs } from './sFuncRegistry.js';
import { getRegisteredCustomFuncs, subscribeCustomFuncs } from './customFuncRegistry.js';
import { getRegisteredGraphFuncs, subscribeGraphFuncs } from './graphFuncRegistry.js';
import { getRegisteredStructs, subscribeStructs } from './structRegistry.js';
import { fetchVarSpaces, getCachedVarSpaces, subscribeVarSpaces } from './varSpaceRegistry.js';
import { evaluateFuzzyMatch, rankFuzzyItems } from './fuzzySearch.js';

const RECENT_STORAGE_KEY = 'flowpp_recent_search_v1';
const MAX_RECENT_ITEMS = 3;

const LOCAL_SPACE_ITEM = {
    __key: 'builtin:LocalSpace',
    __isLocalSpace: true,
    Name: 'LocalSpace',
    Kind: 'LocalSpace',
    Type: 'Scope',
    Keywords: 'local scope space variable memory container namespace',
    Description: 'Create a scoped local variable container.'
};

const GLOBAL_SPACE_ITEM = {
    __key: 'builtin:Global',
    __isGlobalSpace: true,
    Name: 'Global',
    Kind: 'GlobalSpace',
    Type: 'Scope',
    Keywords: 'global scope root shared variable memory container',
    Description: 'Inspect and manage variables in Global space.'
};

const FUNC_INIT_ITEM = {
    __key: 'builtin:FunctionInit',
    __isFuncInit: true,
    Name: 'Function Init',
    Kind: 'sFunc',
    Type: 'Create',
    Keywords: 'sfunc compile cpp define initializer function custom',
    Description: 'Define and compile a custom C++ function.'
};

const START_NODE_ITEM = {
    __key: 'builtin:Start',
    __isStartNode: true,
    Name: 'Start',
    Kind: 'Flow',
    Type: 'Multi-Thread',
    Keywords: 'begin entry run core continuous loop launch',
    Description: 'Entry node that starts execution.'
};

const END_NODE_ITEM = {
    __key: 'builtin:End',
    __isEndNode: true,
    Name: 'End',
    Kind: 'Flow',
    Type: 'Stop',
    Keywords: 'stop halt terminate exit finish cycle return',
    Description: 'Terminates execution and active threads.'
};

const WAIT_IDLE_ITEM = {
    __key: 'builtin:WaitIdle',
    __isWaitIdleNode: true,
    Name: 'Wait Idle',
    Kind: 'Thread',
    Type: 'Sync',
    Keywords: 'wait join barrier idle thread synchronize done finish',
    Description: 'Waits until active worker nodes finish, then emits.'
};

const IF_ELSE_ITEM = {
    __key: 'builtin:IfElse',
    __isIfElseNode: true,
    Name: 'If / Else',
    Kind: 'Logic',
    Type: 'Condition',
    Keywords: 'branch compare condition else if bool equals greater less',
    Description: 'Conditional branch for Signal execution.'
};

const THREAD_NODE_ITEM = {
    __key: 'builtin:ThreadFork',
    __isThreadNode: true,
    Name: 'Thread Fork',
    Kind: 'Threading',
    Type: 'Multi-Thread',
    Keywords: 'thread fork parallel split worker async core concurrency',
    Description: 'Splits incoming signal into parallel thread lanes.'
};

const SFUNC_ITEM = {
    __key: 'builtin:sFunc',
    __isSFunc: true,
    Name: 'Function Call',
    Kind: 'Call Function',
    Type: 'Call',
    Keywords: 'call invoke execute sfunc module custom function',
    Description: 'Execute a compiled or module function.'
};

const CREATE_VAR_ITEM = {
    __key: 'builtin:CreateVar',
    __isVarNode: true,
    __varMode: 'create',
    Name: 'Create Var',
    Kind: 'Variable',
    Type: 'Create',
    Keywords: 'var create init variable int float double string char bool declare upsert',
    Description: 'Declare a variable in Global or LocalSpace.'
};

const USE_VAR_ITEM = {
    __key: 'builtin:UseVar',
    __isVarNode: true,
    __varMode: 'use',
    Name: 'Use Var',
    Kind: 'Variable',
    Type: 'Use',
    Keywords: 'var set update write read variable assign snapshot',
    Description: 'Read or update an existing variable.'
};

const DELETE_VAR_ITEM = {
    __key: 'builtin:DeleteVar',
    __isVarNode: true,
    __varMode: 'delete',
    Name: 'Delete Var',
    Kind: 'Variable',
    Type: 'Delete',
    Keywords: 'var delete remove erase free cleanup variable',
    Description: 'Remove an existing variable from a space.'
};

const INCLUDE_NODE_ITEM = {
    __key: 'builtin:Include',
    __isIncludeNode: true,
    Name: 'Include',
    Kind: 'Include',
    Type: '$Group',
    Keywords: 'include import header library cmath iostream vector group',
    Description: 'Group C++ headers under a reusable $group.'
};

const CODE_NODE_ITEM = {
    __key: 'builtin:CodeNode',
    __isCodeNode: true,
    Name: 'Code Node',
    Kind: 'C++ Module',
    Type: 'Custom',
    Keywords: 'code module cpp struct class constexpr include header !func',
    Description: 'Write C++ headers, structs, classes, and functions.'
};

const LINE_NODE_ITEM = {
    __key: 'builtin:LineInstruction',
    __isLineNode: true,
    Name: 'Inline Code',
    Kind: 'Live C++',
    Type: 'Execute',
    Keywords: 'inline code snippet live cpp expression line instruction return',
    Description: 'Execute an inline C++ snippet and return output.'
};

const GPU_SPACE_ITEM = {
    __key: 'builtin:GpuSpace',
    __isGpuSpace: true,
    Name: 'GPU Space',
    Kind: 'GpuSpace',
    Type: 'Scope',
    Keywords: 'gpu space shared memory variable container vram kernel',
    Description: 'Inspect and manage variables in GPU space.'
};

const GPU_FUNC_INIT_ITEM = {
    __key: 'builtin:GpuFunctionInit',
    __isFuncInit: true,
    __isGpuReplica: true,
    __dimTarget: 'gpu',
    Name: 'GPU Function Init',
    Kind: 'GPU sFunc',
    Type: 'GPU Create',
    Keywords: 'gpu function init define custom kernel',
    Description: 'Define and compile a custom GPU function.'
};

const GPU_CODE_NODE_ITEM = {
    __key: 'builtin:GpuCodeNode',
    __isCodeNode: true,
    __isGpuReplica: true,
    __dimTarget: 'gpu',
    Name: 'GPU Code Node',
    Kind: 'GPU Module',
    Type: 'GPU Custom',
    Keywords: 'gpu code module custom struct !func',
    Description: 'Write OpenCL C99 structs and helper kernels.'
};

const GPU_LINE_NODE_ITEM = {
    __key: 'builtin:GpuLineInstruction',
    __isLineNode: true,
    __isGpuReplica: true,
    __dimTarget: 'gpu',
    Name: 'GPU Inline Code',
    Kind: 'GPU Inline',
    Type: 'GPU Exec',
    Keywords: 'gpu inline code snippet live execution',
    Description: 'Execute an inline OpenCL C99 kernel snippet.'
};

const GPU_SFUNC_ITEM = {
    __key: 'builtin:GpusFunc',
    __isSFunc: true,
    __isGpuReplica: true,
    __dimTarget: 'gpu',
    Name: 'GPU Function Call',
    Kind: 'GPU Call',
    Type: 'GPU Call',
    Keywords: 'gpu call invoke execute function sfunc custom',
    Description: 'Execute a compiled GPU function.'
};

const GPU_CREATE_VAR_ITEM = {
    __key: 'builtin:GpuCreateVar',
    __isVarNode: true,
    __isGpuVar: true,
    __varMode: 'create',
    Name: 'GPU Create Var',
    Kind: 'GPU Variable',
    Type: 'GPU Create',
    Keywords: 'gpu var create init variable int float double bool shared global',
    Description: 'Declare a variable in GPU space.'
};

const GPU_USE_VAR_ITEM = {
    __key: 'builtin:GpuUseVar',
    __isVarNode: true,
    __isGpuVar: true,
    __varMode: 'use',
    Name: 'GPU Use Var',
    Kind: 'GPU Variable',
    Type: 'GPU Use',
    Keywords: 'gpu var set update write read variable assign snapshot',
    Description: 'Read or update a GPU variable.'
};

const GPU_DELETE_VAR_ITEM = {
    __key: 'builtin:GpuDeleteVar',
    __isVarNode: true,
    __isGpuVar: true,
    __varMode: 'delete',
    Name: 'GPU Delete Var',
    Kind: 'GPU Variable',
    Type: 'GPU Delete',
    Keywords: 'gpu var delete remove erase free cleanup variable',
    Description: 'Remove a variable from GPU space.'
};

const GPU_BUFFER_ITEM = {
    __key: 'builtin:GpuBuffer',
    __isGpuBufferNode: true,
    Name: 'GPU Buffer',
    Kind: 'GPU Memory',
    Type: 'GPU VRAM',
    Keywords: 'gpu buffer array cl_mem vram float int double memory allocate',
    Description: 'Allocate an array buffer in GPU memory.'
};

const GPU_DISPATCH_ITEM = {
    __key: 'builtin:GpuDispatch',
    __isGpuDispatchNode: true,
    Name: 'GPU Dispatch Grid',
    Kind: 'GPU Grid',
    Type: 'NDRange',
    Keywords: 'gpu dispatch grid threads workgroup global_id ndrange parallel loop',
    Description: 'Dispatch downstream GPU kernels across parallel work-items.'
};

const CREATE_ARRAY_ITEM = {
    __key: 'builtin:CreateArray',
    __isCollectionVarNode: true,
    __collectionKind: 'array',
    __isGpuVar: false,
    Name: 'Create Array',
    Kind: 'Variable',
    Type: 'Array',
    Keywords: 'array list fixed buffer collection elements index global local',
    Description: 'Create a typed Array container.'
};

const CREATE_VECTOR_ITEM = {
    __key: 'builtin:CreateVector',
    __isCollectionVarNode: true,
    __collectionKind: 'vector',
    __isGpuVar: false,
    Name: 'Create Vector',
    Kind: 'Variable',
    Type: 'Vector',
    Keywords: 'vector dynamic list push_back resize array collection global local',
    Description: 'Create a growable Vector container.'
};

const CREATE_MATRIX_ITEM = {
    __key: 'builtin:CreateMatrix',
    __isCollectionVarNode: true,
    __collectionKind: 'matrix',
    __isGpuVar: false,
    Name: 'Create Matrix',
    Kind: 'Variable',
    Type: 'Matrix Grid',
    Keywords: 'matrix 2d grid heatmap table tensor rows cols linear algebra',
    Description: 'Create a 2D visual Matrix container.'
};

const STRUCT_DEF_ITEM = {
    __key: 'builtin:StructDef',
    __isStructDefNode: true,
    Name: 'Struct',
    Kind: 'Struct',
    Type: 'Template',
    Keywords: 'struct schema record class manager var structure fields template',
    Description: 'Define a typed Struct template.'
};

const USE_STRUCT_ITEM = {
    __key: 'builtin:UseStruct',
    __isUseStructNode: true,
    Name: 'Use Struct',
    Kind: 'Struct',
    Type: 'Instance',
    Keywords: 'use struct caller instance copy parent struct object global anywhere',
    Description: 'Instantiate a named copy of a Struct.'
};

const VECTOR_PUSH_BACK_ITEM = {
    __key: 'builtin:VectorPushBack',
    __isVectorPushBackNode: true,
    __isGpuVar: false,
    Name: 'Push Back',
    Kind: 'Variable',
    Type: 'Vector Push',
    Keywords: 'vector push back append insert add element dynamic list array collection',
    Description: 'Append a value to a Vector.'
};

const GPU_VECTOR_PUSH_BACK_ITEM = {
    __key: 'builtin:GpuVectorPushBack',
    __isVectorPushBackNode: true,
    __isGpuVar: true,
    Name: 'GPU Push Back',
    Kind: 'GPU Variable',
    Type: 'GPU Push',
    Keywords: 'gpu vector push back append vram opencl buffer',
    Description: 'Append a value to a GPU Vector.'
};

const GPU_CREATE_ARRAY_ITEM = {
    __key: 'builtin:GpuCreateArray',
    __isCollectionVarNode: true,
    __collectionKind: 'array',
    __isGpuVar: true,
    Name: 'GPU Create Array',
    Kind: 'GPU Variable',
    Type: 'GPU Array',
    Keywords: 'gpu array cl_mem vram opencl buffer collection',
    Description: 'Create a typed Array in GPU memory.'
};

const GPU_CREATE_VECTOR_ITEM = {
    __key: 'builtin:GpuCreateVector',
    __isCollectionVarNode: true,
    __collectionKind: 'vector',
    __isGpuVar: true,
    Name: 'GPU Create Vector',
    Kind: 'GPU Variable',
    Type: 'GPU Vector',
    Keywords: 'gpu vector cl_mem dynamic list vram opencl',
    Description: 'Create a Vector in GPU memory.'
};

const GPU_CREATE_MATRIX_ITEM = {
    __key: 'builtin:GpuCreateMatrix',
    __isCollectionVarNode: true,
    __collectionKind: 'matrix',
    __isGpuVar: true,
    Name: 'GPU Create Matrix',
    Kind: 'GPU Variable',
    Type: 'GPU Matrix',
    Keywords: 'gpu matrix 2d grid heatmap vram opencl GpuMatMul',
    Description: 'Create a 2D Matrix in GPU memory.'
};

const FOR_LOOP_ITEM = {
    __key: 'builtin:ForLoop',
    __isLoopNode: true,
    __loopKind: 'for',
    __dimTarget: 'coding',
    Name: 'For Loop',
    Kind: 'Flow',
    Type: 'Loop',
    Keywords: 'for loop iterate range counter index repeat sequential',
    Description: 'Iterate loop variable from Start to End.'
};

const WHILE_LOOP_ITEM = {
    __key: 'builtin:WhileLoop',
    __isLoopNode: true,
    __loopKind: 'while',
    __dimTarget: 'coding',
    Name: 'While Loop',
    Kind: 'Flow',
    Type: 'Loop',
    Keywords: 'while loop condition repeat until $var compare',
    Description: 'Repeat Body while condition holds.'
};

const GPU_FOR_LOOP_ITEM = {
    __key: 'builtin:GpuForLoop',
    __isLoopNode: true,
    __loopKind: 'for',
    __dimTarget: 'gpu',
    Name: 'GPU For Loop',
    Kind: 'GPU Flow',
    Type: 'GPU Loop',
    Keywords: 'gpu for loop iterate kernel dispatch repeat sequential',
    Description: 'GPU-scoped For Loop.'
};

const GPU_WHILE_LOOP_ITEM = {
    __key: 'builtin:GpuWhileLoop',
    __isLoopNode: true,
    __loopKind: 'while',
    __dimTarget: 'gpu',
    Name: 'GPU While Loop',
    Kind: 'GPU Flow',
    Type: 'GPU Loop',
    Keywords: 'gpu while loop condition kernel repeat until',
    Description: 'GPU-scoped While Loop.'
};

const GRAPH_FUNC_ITEM = {
    __key: 'builtin:GraphFuncArea',
    __isGraphFuncNode: true,
    __dimTarget: 'coding',
    Name: 'Graph Function',
    Kind: 'Visual Fn',
    Type: 'Area',
    Keywords: 'graph function area visual subgraph compile base master entry end params',
    Description: 'Visual function subgraph compiled to C++.'
};

const GRAPH_FUNC_CALL_ITEM = {
    __key: 'builtin:GraphFuncCall',
    __isGraphFuncCallNode: true,
    __dimTarget: 'coding',
    Name: 'Graph Function Call',
    Kind: 'Call Visual',
    Type: 'Call',
    Keywords: 'call invoke graph function area visual return snapshot params',
    Description: 'Call a compiled Graph Function.'
};

const GPU_GRAPH_FUNC_ITEM = {
    __key: 'builtin:GpuGraphFuncArea',
    __isGraphFuncNode: true,
    __dimTarget: 'gpu',
    Name: 'GPU Graph Function',
    Kind: 'GPU Visual Fn',
    Type: 'GPU Area',
    Keywords: 'gpu graph function area visual opencl c99 kernel subgraph entry end',
    Description: 'Visual GPU function subgraph compiled to OpenCL.'
};

const GPU_GRAPH_FUNC_CALL_ITEM = {
    __key: 'builtin:GpuGraphFuncCall',
    __isGraphFuncCallNode: true,
    __dimTarget: 'gpu',
    Name: 'GPU Graph Function Call',
    Kind: 'Call GPU Visual',
    Type: 'GPU Call',
    Keywords: 'call invoke gpu graph function area visual opencl return',
    Description: 'Call a compiled GPU Graph Function.'
};

const AREA_VAR_ITEM = {
    __key: 'builtin:AreaVar',
    __isAreaVarNode: true,
    __dimTarget: 'coding',
    Name: 'Area Local Var',
    Kind: 'Area Variable',
    Type: 'Local Decl',
    Keywords: 'area local variable scope declare stack cpp graph function inside only',
    Description: 'Declare a local variable scoped to this Area.'
};

const GPU_AREA_VAR_ITEM = {
    __key: 'builtin:GpuAreaVar',
    __isAreaVarNode: true,
    __dimTarget: 'gpu',
    Name: 'GPU Area Var',
    Kind: 'GPU Area Variable',
    Type: 'CL Local Decl',
    Keywords: 'gpu area local variable opencl c99 declare graph function inside only',
    Description: 'Declare an OpenCL local variable inside this Area.'
};

const MAIN_ONLY_ITEMS = [
    IF_ELSE_ITEM,
    FOR_LOOP_ITEM,
    WHILE_LOOP_ITEM,
    INCLUDE_NODE_ITEM,
    LOCAL_SPACE_ITEM,
    GLOBAL_SPACE_ITEM
];

const GPU_MAIN_ONLY_ITEMS = [
    GPU_DISPATCH_ITEM,
    IF_ELSE_ITEM,
    GPU_FOR_LOOP_ITEM,
    GPU_WHILE_LOOP_ITEM,
    GPU_SPACE_ITEM
];

const CODING_VARS_ITEMS = [
    CREATE_VAR_ITEM,
    USE_VAR_ITEM,
    DELETE_VAR_ITEM,
    CREATE_ARRAY_ITEM,
    CREATE_VECTOR_ITEM,
    CREATE_MATRIX_ITEM,
    VECTOR_PUSH_BACK_ITEM,
    STRUCT_DEF_ITEM,
    USE_STRUCT_ITEM,
    GPU_CREATE_VAR_ITEM,
    GPU_USE_VAR_ITEM,
    GPU_DELETE_VAR_ITEM,
    GPU_CREATE_ARRAY_ITEM,
    GPU_CREATE_VECTOR_ITEM,
    GPU_CREATE_MATRIX_ITEM,
    GPU_VECTOR_PUSH_BACK_ITEM,
    GPU_BUFFER_ITEM,
    GPU_SPACE_ITEM
];

const GPU_VARS_ITEMS = [
    GPU_CREATE_VAR_ITEM,
    GPU_USE_VAR_ITEM,
    GPU_DELETE_VAR_ITEM,
    GPU_CREATE_ARRAY_ITEM,
    GPU_CREATE_VECTOR_ITEM,
    GPU_CREATE_MATRIX_ITEM,
    GPU_VECTOR_PUSH_BACK_ITEM,
    GPU_BUFFER_ITEM,
    GPU_SPACE_ITEM,
    STRUCT_DEF_ITEM,
    USE_STRUCT_ITEM
];

const THREAD_ITEMS = [
    THREAD_NODE_ITEM,
    WAIT_IDLE_ITEM,
    {
        __key: 'builtin:Merge',
        __isMergeNode: true,
        Name: 'Merge',
        Kind: 'Thread',
        Type: 'Join',
        Keywords: 'merge join sync barrier combine signals thread branches converge',
        Description: 'Merges incoming signals into one output signal.'
    }
];

const SEND_SIGNAL_ITEM = {
    __key: 'builtin:SendSignal',
    __isSendSignalNode: true,
    Name: 'Send Signal',
    Kind: 'Dimension',
    Type: 'Cross-WS',
    Keywords: 'dimension send signal jump workspace remote call cross tab portal return',
    Description: 'Send a signal into another workspace.'
};

const SEND_DIMENSION_ITEM = {
    __key: 'builtin:SendDimension',
    __isSendDimensionNode: true,
    Name: 'Send Dimension',
    Kind: 'Dimension',
    Type: 'Connector',
    Keywords: 'send dimension connector gpu coding main signal add pin bridge',
    Description: 'Connect dimensions across coding and GPU workspaces.'
};

const DIMENSION_ITEMS = [
    SEND_SIGNAL_ITEM,
    SEND_DIMENSION_ITEM
];

const CODE_ITEMS = [
    FUNC_INIT_ITEM,
    CODE_NODE_ITEM,
    LINE_NODE_ITEM,
    GRAPH_FUNC_ITEM
];

const CALL_BASE_ITEMS = [
    SFUNC_ITEM,
    GRAPH_FUNC_CALL_ITEM,
    USE_STRUCT_ITEM
];

const GPU_CODE_ITEMS = [
    GPU_FUNC_INIT_ITEM,
    GPU_CODE_NODE_ITEM,
    GPU_LINE_NODE_ITEM,
    GPU_GRAPH_FUNC_ITEM
];

const ALL_BUILTIN_ITEMS = [
    ...MAIN_ONLY_ITEMS,
    ...CODING_VARS_ITEMS,
    ...THREAD_ITEMS,
    ...DIMENSION_ITEMS,
    ...CODE_ITEMS,
    ...CALL_BASE_ITEMS
];

const ALL_GPU_BUILTIN_ITEMS = [
    ...GPU_MAIN_ONLY_ITEMS,
    ...GPU_VARS_ITEMS,
    ...DIMENSION_ITEMS,
    ...GPU_CODE_ITEMS,
    GPU_SFUNC_ITEM,
    GPU_GRAPH_FUNC_CALL_ITEM
];

function matchesAppWorkspace(fn, dim) {
    const wsRaw = String(fn?.Workspace ?? 'coding').trim().toLowerCase();
    if (!wsRaw) return dim === 'coding';
    if (wsRaw === 'all' || wsRaw === 'both') return true;
    return wsRaw.split(/[,\s|/+]+/).includes(dim);
}

const SECTION_ORDER = ['main', 'vars', 'thread', 'dimension', 'codes', 'call', 'app'];
const SECTION_LABELS = {
    main: 'Main',
    vars: 'Vars',
    thread: 'Thread',
    dimension: 'Dimension',
    codes: 'Codes',
    call: 'Call',
    app: 'App Function'
};

function escapeHtml(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function getItemKey(fn) {
    if (fn.__key) return fn.__key;
    if (fn.__isCustomStructUse) return `structuse:${fn.Name}`;
    if (fn.__isCustomSFunc) return `sfunc:${fn.Name}`;
    if (fn.__isCustomGraphFuncCall) return `graphfn:${fn.Dimension || 'coding'}:${fn.Name}`;
    if (fn.__isCustomCodeFunc) return `customfn:${fn.CodeNode || 'Custom'}:${fn.Name}`;
    return `ast:${fn.Name}:${fn.Type || 'void'}`;
}

function getItemSection(fn) {
    if (fn.__isVarNode || fn.__isAreaVarNode || fn.__isCollectionVarNode || fn.__isVectorPushBackNode || fn.__isStructDefNode || fn.__isLocalSpace || fn.__isGlobalSpace || fn.__isGpuSpace || fn.__isGpuBufferNode) return 'vars';
    if (fn.__isThreadNode || fn.__isWaitIdleNode || fn.__isMergeNode) return 'thread';
    if (fn.__isSendSignalNode || fn.__isSendDimensionNode) return 'dimension';
    if (fn.__isFuncInit || fn.__isCodeNode || fn.__isLineNode || fn.__isGraphFuncNode) return 'codes';
    if (fn.__isUseStructNode || fn.__isCustomStructUse || fn.__isSFunc || fn.__isCustomSFunc || fn.__isCustomCodeFunc || fn.__isGraphFuncCallNode || fn.__isCustomGraphFuncCall) return 'call';
    if (fn.__key && fn.__key.startsWith('builtin:')) return 'main';
    return 'app';
}

function getItemDescription(fn) {
    if (fn.Description) return fn.Description;
    if (fn.__isCustomGraphFuncCall) {
        const ps = (fn.Params || []).map(p => `${p.type} ${p.name}`).join(', ');
        const os = (fn.Outputs || []).map(o => `${o.type} ${o.name}`).join(', ');
        return `${fn.Compiled ? 'Compiled' : 'Draft'} Graph Function (${ps || 'void'}) → ${os || 'void'}`;
    }
    if (fn.__isCustomSFunc) {
        const grp = fn.Group ? `Group: ${fn.Group} • ` : '';
        return `${grp}Custom JIT SmartFunction (${fn.Import || 'no includes'})`;
    }
    const kind = fn.Kind || 'Function';
    const ret = fn.Type || 'void';
    const params = (fn.Parameter || []).map(p => `${p.Type} ${p.Name}`).join(', ');
    return `C++ ${kind} (${params || 'void'}) → ${ret}`;
}

export class SearchPalette {
    constructor({
        overlayId,
        inputId,
        resultsId,
        onSelect,
        onLocalSpaceCreated,
        onSFuncCreated,
        onVarNodeCreated,
        onFuncInitCreated,
        onStartCreated,
        onEndCreated,
        onWaitIdleCreated,
        onIfElseCreated,
        onThreadCreated,
        onMergeCreated,
        onIncludeCreated,
        onCodeNodeCreated,
        onLineNodeCreated,
        onSendSignalCreated,
        onSendDimensionCreated,
        onGpuBufferCreated,
        onGpuDispatchCreated,
        onCollectionVarCreated,
        onVectorPushBackCreated,
        onForLoopCreated,
        onWhileLoopCreated,
        onGraphFuncCreated,
        onGraphFuncCallCreated,
        onAreaVarCreated,
        onStructDefCreated,
        onUseStructCreated,
        onBeforeOpen
    }) {
        this.overlay = document.getElementById(overlayId);
        this.input = document.getElementById(inputId);
        this.resultsContainer = document.getElementById(resultsId);
        this.sidebar = document.getElementById('searchSidebar');
        this.sectionTabs = Array.from(document.querySelectorAll('.search-section-tab'));
        this.onSelect = onSelect;
        this.onLocalSpaceCreated = onLocalSpaceCreated;
        this.onSFuncCreated = onSFuncCreated;
        this.onVarNodeCreated = onVarNodeCreated;
        this.onFuncInitCreated = onFuncInitCreated;
        this.onStartCreated = onStartCreated;
        this.onEndCreated = onEndCreated;
        this.onWaitIdleCreated = onWaitIdleCreated;
        this.onIfElseCreated = onIfElseCreated;
        this.onThreadCreated = onThreadCreated;
        this.onMergeCreated = onMergeCreated;
        this.onIncludeCreated = onIncludeCreated;
        this.onCodeNodeCreated = onCodeNodeCreated;
        this.onLineNodeCreated = onLineNodeCreated;
        this.onSendSignalCreated = onSendSignalCreated;
        this.onSendDimensionCreated = onSendDimensionCreated;
        this.onGpuBufferCreated = onGpuBufferCreated;
        this.onGpuDispatchCreated = onGpuDispatchCreated;
        this.onCollectionVarCreated = onCollectionVarCreated;
        this.onVectorPushBackCreated = onVectorPushBackCreated;
        this.onForLoopCreated = onForLoopCreated;
        this.onWhileLoopCreated = onWhileLoopCreated;
        this.onGraphFuncCreated = onGraphFuncCreated;
        this.onGraphFuncCallCreated = onGraphFuncCallCreated;
        this.onAreaVarCreated = onAreaVarCreated;
        this.onStructDefCreated = onStructDefCreated;
        this.onUseStructCreated = onUseStructCreated;
        this.onBeforeOpen = onBeforeOpen;
        this.inAreaContext = false;

        this.items = [];
        this.customSFuncs = getRegisteredSFuncs();
        this.customCodeFuncs = getRegisteredCustomFuncs();
        this.graphFuncs = getRegisteredGraphFuncs();
        this.structDefs = getRegisteredStructs();
        this.varSpaces = getCachedVarSpaces();
        this.filtered = [];
        this.recentBySection = {
            main: this.loadRecentKeys('main'),
            vars: this.loadRecentKeys('vars'),
            thread: this.loadRecentKeys('thread'),
            dimension: this.loadRecentKeys('dimension'),
            codes: this.loadRecentKeys('codes'),
            call: this.loadRecentKeys('call'),
            app: this.loadRecentKeys('app')
        };
        this.selectedIndex = 0;
        this.activeDimension = 'coding';
        this.activeSection = 'main'; // 'main' | 'vars' | 'thread' | 'dimension' | 'codes' | 'call' | 'app'
        this.pendingCancelCb = null;
        this.defaultPlaceholder = this.input?.placeholder || 'Search nodes or press ←/→ to switch section...';

        subscribeSFuncs((list) => {
            this.customSFuncs = list;
            if (this.isOpen()) {
                this.render(this.input.value);
            }
        });
        subscribeCustomFuncs(() => {
            this.customCodeFuncs = getRegisteredCustomFuncs();
            if (this.isOpen()) {
                this.render(this.input.value);
            }
        });
        subscribeGraphFuncs((list) => {
            this.graphFuncs = list;
            if (this.isOpen()) {
                this.render(this.input.value);
            }
        });
        subscribeStructs((list) => {
            this.structDefs = list;
            if (this.isOpen()) {
                this.render(this.input.value);
            }
        });

        subscribeVarSpaces((spaces) => {
            this.varSpaces = spaces;
        });

        this.initLocalSpaceModal();
        this.initEvents();
    }

    loadRecentKeys(section = 'main') {
        try {
            const raw = localStorage.getItem(`${RECENT_STORAGE_KEY}_${section}`);
            const parsed = JSON.parse(raw || '[]');
            return Array.isArray(parsed) ? parsed.slice(0, MAX_RECENT_ITEMS) : [];
        } catch (_) {
            return [];
        }
    }

    saveRecentKey(fn) {
        const key = getItemKey(fn);
        if (!key) return;
        const ownedSec = getItemSection(fn);
        // Never leak App Function recents into Main; otherwise keep per-category recents
        const recSec = ownedSec === 'app' ? 'app' : this.activeSection;
        const cur = this.recentBySection[recSec] || [];
        this.recentBySection[recSec] = [key, ...cur.filter(k => k !== key)].slice(0, MAX_RECENT_ITEMS);
        try {
            localStorage.setItem(`${RECENT_STORAGE_KEY}_${recSec}`, JSON.stringify(this.recentBySection[recSec]));
        } catch (_) {}
    }

    clearRecentKeys() {
        const sec = this.activeSection;
        this.recentBySection[sec] = [];
        try { localStorage.removeItem(`${RECENT_STORAGE_KEY}_${sec}`); } catch (_) {}
        this.selectedIndex = 0;
        this.render(this.input.value);
    }

    getVisibleSections() {
        let secs = this.activeDimension === 'gpu'
            ? SECTION_ORDER.filter(s => s !== 'thread')
            : SECTION_ORDER.slice();
        if (this.inAreaContext) {
            secs = secs.filter(s => s !== 'codes');
        }
        return secs;
    }

    setDimension(dim) {
        this.activeDimension = dim === 'gpu' ? 'gpu' : 'coding';
        const visible = this.getVisibleSections();
        this.sectionTabs.forEach((tab) => {
            const sec = tab.dataset.section;
            tab.classList.toggle('hidden', !visible.includes(sec));
        });
        if (!visible.includes(this.activeSection)) {
            this.activeSection = 'main';
        }
        if (this.isOpen()) {
            this.setSection(this.activeSection);
        }
    }

    setItems(items) {
        this.items = items || [];
    }

    setSection(section) {
        const visible = this.getVisibleSections();
        this.activeSection = visible.includes(section) ? section : 'main';
        this.selectedIndex = 0;
        this.sectionTabs.forEach((tab) => {
            tab.classList.toggle('active', tab.dataset.section === this.activeSection);
        });
        this.render(this.input.value);
    }

    toggleSection(direction = 1) {
        const visible = this.getVisibleSections();
        const cur = visible.indexOf(this.activeSection);
        const next = (cur + direction + visible.length) % visible.length;
        this.setSection(visible[next]);
    }

    getItemsForSection(sec, query = '') {
        const hasQuery = String(query ?? '').trim().length > 0;
        const dim = this.activeDimension === 'gpu' ? 'gpu' : 'coding';
        const dimMatchesFn = (fn) => ((fn?.Dimension || 'coding').toLowerCase() === dim);
        const dimCustomCode = this.customCodeFuncs.filter(dimMatchesFn);
        const dimSFuncs = this.customSFuncs.filter(dimMatchesFn);
        const dimGraphFuncCalls = (this.graphFuncs || [])
            .filter(g => g.dimension === dim)
            .map(g => ({
                __isCustomGraphFuncCall: true,
                __dimTarget: g.dimension,
                Name: g.name,
                Dimension: g.dimension,
                Kind: g.dimension === 'gpu' ? 'GPU Graph Fn' : 'Graph Fn',
                Type: g.outputs?.[0]?.type || 'void',
                Params: g.params || [],
                Outputs: g.outputs || [],
                Compiled: Boolean(g.compiled),
                Keywords: `graph function visual call ${g.name} ${(g.params || []).map(p => p.name).join(' ')}`
            }));
        const dimStructCallers = (this.structDefs || [])
            .filter(s => (s.dimension || 'coding') === dim || dim === 'coding')
            .map(s => ({
                __isCustomStructUse: true,
                __dimTarget: dim,
                Name: `Use ${s.name}`,
                ParentStruct: s.name,
                Kind: 'Struct Instance',
                Type: s.name,
                Keywords: `struct use caller instance copy ${s.name} ${(s.fields || []).map(f => f.name).join(' ')}`,
                Description: `Instantiate Struct "${s.name}" (${(s.fields || []).map(f => `${f.type} ${f.name}`).join(', ') || 'empty'})`
            }));
        const dimAppItems = this.items.filter(fn => matchesAppWorkspace(fn, dim));

        const filterOutAreaForbidden = (list) => this.inAreaContext
            ? list.filter(it => !(it.__isCodeNode || it.__isFuncInit || it.__isLineNode || it.__isGraphFuncNode || it.__isStructDefNode || it.__isStartNode || it.__isEndNode))
            : list;

        if (dim === 'gpu') {
            const areaExtras = this.inAreaContext ? [GPU_AREA_VAR_ITEM] : [];
            if (sec === 'vars') return [...areaExtras, ...GPU_VARS_ITEMS];
            if (sec === 'thread') return [];
            if (sec === 'dimension') return DIMENSION_ITEMS;
            if (sec === 'codes') return this.inAreaContext ? [] : GPU_CODE_ITEMS;
            if (sec === 'call') return [GPU_SFUNC_ITEM, GPU_GRAPH_FUNC_CALL_ITEM, USE_STRUCT_ITEM, ...dimStructCallers, ...dimGraphFuncCalls, ...dimCustomCode, ...dimSFuncs];
            if (sec === 'app') return dimAppItems;
            if (!hasQuery) return filterOutAreaForbidden([...areaExtras, ...GPU_MAIN_ONLY_ITEMS]);
            return filterOutAreaForbidden([...areaExtras, ...ALL_GPU_BUILTIN_ITEMS, ...dimStructCallers, ...dimGraphFuncCalls, ...dimCustomCode, ...dimSFuncs, ...dimAppItems]);
        }

        const areaExtras = this.inAreaContext ? [AREA_VAR_ITEM] : [];
        if (sec === 'vars') return [...areaExtras, ...CODING_VARS_ITEMS];
        if (sec === 'thread') return THREAD_ITEMS;
        if (sec === 'dimension') return DIMENSION_ITEMS;
        if (sec === 'codes') return this.inAreaContext ? [] : CODE_ITEMS;
        if (sec === 'call') return [...CALL_BASE_ITEMS, ...dimStructCallers, ...dimGraphFuncCalls, ...dimCustomCode, ...dimSFuncs];
        if (sec === 'app') return dimAppItems;
        // Main shows only its own exclusive items when empty, and searches ALL coding-allowed nodes + GPU vars
        if (!hasQuery) return filterOutAreaForbidden([...areaExtras, ...MAIN_ONLY_ITEMS]);
        return filterOutAreaForbidden([...areaExtras, ...ALL_BUILTIN_ITEMS, ...dimStructCallers, ...dimGraphFuncCalls, ...dimCustomCode, ...dimSFuncs, ...dimAppItems]);
    }

    getItemsForActiveSection(query = this.input?.value || '') {
        return this.getItemsForSection(this.activeSection, query);
    }

    getAllSearchableItems() {
        return this.getItemsForSection('main', '*');
    }

    getSearchFields(fn) {
        return [
            { text: fn.Name, weight: 1.4 },
            { text: fn.CodeNode, weight: 1.1 },
            { text: fn.Group, weight: 1.05 },
            { text: fn.Header, weight: 0.95 },
            { text: fn.Kind, weight: 0.9 },
            { text: fn.Type, weight: 0.85 },
            { text: fn.Import, weight: 0.8 },
            { text: fn.Keywords, weight: 0.78, tag: 'related' },
            { text: getItemDescription(fn), weight: 0.55, tag: 'related' }
        ];
    }

    matchesQuery(fn, q) {
        if (!q) return true;
        return evaluateFuzzyMatch(q, this.getSearchFields(fn)).score > 0;
    }

    open(opts = {}) {
        const pre = (typeof this.onBeforeOpen === 'function' ? this.onBeforeOpen(opts) : null) || {};
        const { section = 'main', placeholder = null, onCancel = null, inArea = null } = opts || {};
        this.closeLocalSpaceModal();
        this.inAreaContext = typeof inArea === 'boolean' ? inArea : Boolean(pre.inArea);
        const effCancel = typeof onCancel === 'function' ? onCancel : (typeof pre.onCancel === 'function' ? pre.onCancel : null);
        this.pendingCancelCb = effCancel;
        this.overlay.classList.remove('hidden');
        this.input.value = '';
        this.input.placeholder = placeholder || pre.placeholder || this.defaultPlaceholder;
        this.setSection(section);
        fetchVarSpaces();
        setTimeout(() => this.input.focus(), 10);
    }

    close({ confirmed = false } = {}) {
        this.overlay.classList.add('hidden');
        this.inAreaContext = false;
        if (this.input) this.input.placeholder = this.defaultPlaceholder;
        if (!confirmed && this.pendingCancelCb) {
            const cb = this.pendingCancelCb;
            this.pendingCancelCb = null;
            cb();
        } else {
            this.pendingCancelCb = null;
        }
    }

    isOpen() {
        return !this.overlay.classList.contains('hidden');
    }

    isLocalSpaceModalOpen() {
        return this.spaceModalOverlay && !this.spaceModalOverlay.classList.contains('hidden');
    }

    initLocalSpaceModal() {
        let modalEl = document.getElementById('localSpaceOverlay');
        if (!modalEl) {
            modalEl = document.createElement('div');
            modalEl.id = 'localSpaceOverlay';
            modalEl.className = 'lspace-overlay hidden';
            modalEl.innerHTML = `
                <div class="lspace-modal" id="localSpaceModal">
                    <div class="lspace-header">
                        <span class="lspace-title">Create LocalSpace</span>
                        <button type="button" class="lspace-close" id="lspaceCloseBtn" title="Close">×</button>
                    </div>
                    <div class="lspace-body">
                        <label class="lspace-label" for="lspaceNameInput">Space Name</label>
                        <input type="text" id="lspaceNameInput" class="lspace-input" value="Local1" placeholder="Enter LocalSpace name...">
                        <button type="button" id="lspaceAddBtn" class="lspace-btn-add">Add</button>
                    </div>
                    <div class="lspace-footer">
                        <span class="lspace-resp-label">Response</span>
                        <div id="lspaceResponseBox" class="lspace-response-box">Ready.</div>
                    </div>
                </div>
            `;
            document.body.appendChild(modalEl);
        }

        this.spaceModalOverlay = modalEl;
        this.spaceNameInput = document.getElementById('lspaceNameInput');
        this.spaceAddBtn = document.getElementById('lspaceAddBtn');
        this.spaceCloseBtn = document.getElementById('lspaceCloseBtn');
        this.spaceResponseBox = document.getElementById('lspaceResponseBox');

        this.spaceCloseBtn.addEventListener('click', () => this.closeLocalSpaceModal());
        this.spaceModalOverlay.addEventListener('mousedown', (e) => {
            if (e.target === this.spaceModalOverlay) this.closeLocalSpaceModal();
        });
        this.spaceNameInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                this.submitLocalSpace();
            } else if (e.key === 'Escape') {
                e.preventDefault();
                this.closeLocalSpaceModal();
            }
        });
        this.spaceAddBtn.addEventListener('click', () => this.submitLocalSpace());
    }

    openLocalSpaceModal(defaultName = 'Local1') {
        this.close({ confirmed: true });
        this.spaceModalOverlay.classList.remove('hidden');
        this.spaceNameInput.value = defaultName;
        this.spaceResponseBox.style.color = '#94a3b8';
        this.spaceResponseBox.textContent = 'Ready.';
        setTimeout(() => {
            this.spaceNameInput.focus();
            this.spaceNameInput.select();
        }, 10);
    }

    closeLocalSpaceModal() {
        if (this.spaceModalOverlay) {
            this.spaceModalOverlay.classList.add('hidden');
        }
    }

    async submitLocalSpace() {
        const rawName = this.spaceNameInput.value.trim() || 'Local1';
        const encodedName = encodeURIComponent(rawName);
        const url = `app://func?Call=lSpace&SName=${encodedName}&CMD=C`;

        this.spaceAddBtn.disabled = true;
        this.spaceResponseBox.style.color = '#fbbf24';
        this.spaceResponseBox.textContent = 'Creating...';

        try {
            const res = await fetch(url);
            const textResponse = (await res.text()).trim();
            const isSuccess = res.ok && textResponse === 'Successful';

            this.spaceResponseBox.style.color = isSuccess ? '#4ade80' : '#f87171';
            this.spaceResponseBox.textContent = textResponse || '(empty response)';

            if (isSuccess) {
                this.closeLocalSpaceModal();
                fetchVarSpaces();
                if (this.onLocalSpaceCreated) {
                    this.onLocalSpaceCreated({
                        name: rawName,
                        response: textResponse,
                        isOk: true
                    });
                }
            }
        } catch (err) {
            this.spaceResponseBox.style.color = '#f87171';
            this.spaceResponseBox.textContent = `Error: ${err.message}`;
        } finally {
            this.spaceAddBtn.disabled = false;
        }
    }

    renderItemMarkup(fn, idx, matchKind = 'exact', isRecent = false) {
        const desc = escapeHtml(getItemDescription(fn));
        const hintPill = (matchKind === 'spell')
            ? `<span class="search-match-pill">~Spell</span>`
            : (matchKind === 'fuzzy' || matchKind === 'related')
                ? `<span class="search-match-pill is-related">Related</span>`
                : '';

        if (isRecent) {
            return `
                <div class="search-item search-item--recent ${idx === this.selectedIndex ? 'selected' : ''}" data-index="${idx}">
                    <div class="search-item-main">
                        <div class="search-fn-title">${escapeHtml(fn.Name)} ${hintPill}</div>
                    </div>
                    <span class="search-recent-tag">Recent</span>
                </div>
            `;
        }

        if (fn.__isLocalSpace || fn.__isGlobalSpace || fn.__isGpuSpace) {
            return `
                <div class="search-item ${idx === this.selectedIndex ? 'selected' : ''}" data-index="${idx}">
                    <div class="search-item-main">
                        <div class="search-scope-title">${escapeHtml(fn.Type)} : ${escapeHtml(fn.Name)} ${hintPill}</div>
                        <div class="search-item-desc">${desc}</div>
                    </div>
                    <span class="search-gray-badge">${escapeHtml(fn.Kind)}</span>
                </div>
            `;
        }

        if (
            fn.__isVarNode || fn.__isAreaVarNode || fn.__isCollectionVarNode || fn.__isVectorPushBackNode || fn.__isStructDefNode ||
            fn.__isUseStructNode || fn.__isCustomStructUse || fn.__isLoopNode ||
            fn.__isFuncInit || fn.__isStartNode ||
            fn.__isEndNode || fn.__isWaitIdleNode || fn.__isMergeNode || fn.__isIfElseNode || fn.__isThreadNode ||
            fn.__isIncludeNode || fn.__isSFunc || fn.__isCodeNode || fn.__isLineNode ||
            fn.__isSendSignalNode || fn.__isSendDimensionNode ||
            fn.__isGpuBufferNode || fn.__isGpuDispatchNode ||
            fn.__isGraphFuncNode || fn.__isGraphFuncCallNode || fn.__isCustomGraphFuncCall
        ) {
            return `
                <div class="search-item ${idx === this.selectedIndex ? 'selected' : ''}" data-index="${idx}">
                    <div class="search-item-main">
                        <div class="search-fn-title">${escapeHtml(fn.Name)} ${hintPill}</div>
                        <div class="search-item-desc">${desc}</div>
                    </div>
                    <span class="search-kind-badge">${escapeHtml(fn.Type)}</span>
                </div>
            `;
        }

        if (fn.__isCustomCodeFunc) {
            const cnBadge = fn.CodeNode ? `<span class="search-group-pill">${escapeHtml(fn.CodeNode)}</span>` : '';
            const scopeBadge = `<span class="search-group-pill" style="background:rgba(56,189,248,0.14);color:#38bdf8;border-color:rgba(56,189,248,0.3);">S:${fn.ScopeId ?? 1}</span>`;
            const addrBadge = fn.Address ? `<span class="search-group-pill" style="background:rgba(168,85,247,0.16);color:#d8b4fe;border-color:rgba(168,85,247,0.35);">!${escapeHtml(fn.Name)}</span>` : '';
            return `
                <div class="search-item sfunc-search-item ${idx === this.selectedIndex ? 'selected' : ''}" data-index="${idx}">
                    <div class="search-item-main">
                        <div class="search-fn-title">${escapeHtml(fn.Type || 'void')} : ${escapeHtml(fn.Name)} ${cnBadge} ${scopeBadge} ${addrBadge} ${hintPill}</div>
                        <div class="search-item-desc">${desc}</div>
                    </div>
                    <span class="search-kind-badge">Custom</span>
                </div>
            `;
        }

        if (fn.__isCustomSFunc) {
            const grpBadge = fn.Group ? `<span class="search-group-pill">${escapeHtml(fn.Group)}</span>` : '';
            return `
                <div class="search-item sfunc-search-item ${idx === this.selectedIndex ? 'selected' : ''}" data-index="${idx}">
                    <div class="search-item-main">
                        <div class="search-fn-title">${escapeHtml(fn.Type)} : ${escapeHtml(fn.Name)} ${grpBadge} ${hintPill}</div>
                        <div class="search-item-desc">${desc}</div>
                    </div>
                    <span class="search-kind-badge">sFunc</span>
                </div>
            `;
        }

        const kindLabel = fn.Kind || 'Function';
        const retType = fn.Type || 'void';
        const hdrBadge = fn.Header ? `<span class="search-group-pill">${escapeHtml(fn.Header)}</span>` : '';
        const loadedBadge = fn.Loaded === true
            ? `<span class="search-group-pill" style="background:rgba(16,185,129,0.16);color:#34d399;border-color:rgba(16,185,129,0.35);">Loaded</span>`
            : `<span class="search-group-pill" style="background:rgba(148,163,184,0.14);color:#94a3b8;border-color:rgba(148,163,184,0.3);">AST</span>`;

        return `
            <div class="search-item ${idx === this.selectedIndex ? 'selected' : ''}" data-index="${idx}">
                <div class="search-item-main">
                    <div class="search-fn-title">${escapeHtml(retType)} : ${escapeHtml(fn.Name)} ${hdrBadge} ${loadedBadge} ${hintPill}</div>
                    <div class="search-item-desc">${desc}</div>
                </div>
                <span class="search-kind-badge">${escapeHtml(kindLabel)}</span>
            </div>
        `;
    }

    render(query) {
        const q = query.trim().toLowerCase();
        const rawPool = this.getItemsForActiveSection(q);
        const rankedSection = rankFuzzyItems(
            rawPool,
            q,
            (fn) => this.getSearchFields(fn),
            { limit: this.activeSection === 'main' ? (q ? 140 : 60) : (q ? 150 : 250) }
        );

        const itemByKey = new Map();
        const sectionByKey = new Map();
        for (const item of this.getAllSearchableItems()) {
            const k = getItemKey(item);
            itemByKey.set(k, item);
            sectionByKey.set(k, getItemSection(item));
        }

        // Keep App Function recents isolated out of Main recent strip
        const activeRecentKeys = this.recentBySection[this.activeSection] || [];
        const recentEntries = activeRecentKeys
            .map(key => {
                const it = itemByKey.get(key);
                if (!it) return null;
                if (this.activeSection === 'main' && sectionByKey.get(key) === 'app') return null;
                return it;
            })
            .filter(Boolean)
            .map(item => ({ item, ...(q ? evaluateFuzzyMatch(q, this.getSearchFields(item)) : { score: 100, matchKind: 'exact' }) }))
            .filter(r => r.score > 0)
            .slice(0, MAX_RECENT_ITEMS);

        const recentMatches = recentEntries.map(e => e.item);
        const sectionItems = rankedSection.map(e => e.item);

        this.filtered = [...recentMatches, ...sectionItems];

        if (this.selectedIndex >= this.filtered.length) {
            this.selectedIndex = 0;
        }

        if (this.filtered.length === 0) {
            if (q) {
                const visible = this.getVisibleSections();
                const suggestOrder = ['vars', 'thread', 'dimension', 'codes', 'call', 'app', 'main'].filter(s => visible.includes(s));
                for (const otherSec of suggestOrder) {
                    if (otherSec === this.activeSection) continue;
                    const cnt = rankFuzzyItems(this.getItemsForSection(otherSec, q), q, (fn) => this.getSearchFields(fn)).length;
                    if (cnt > 0) {
                        const label = SECTION_LABELS[otherSec] || otherSec;
                        this.resultsContainer.innerHTML = `<div class="search-empty search-empty--switch" id="switchToOtherSection" style="cursor:pointer;">No matches in ${SECTION_LABELS[this.activeSection]} • Click or press <kbd>→</kbd> to view <strong>${cnt}</strong> match(es) in <strong>${label}</strong></div>`;
                        document.getElementById('switchToOtherSection')?.addEventListener('click', () => {
                            this.setSection(otherSec);
                            this.input.focus();
                        });
                        return;
                    }
                }
            }
            this.resultsContainer.innerHTML = `<div class="search-empty">No matching items in ${SECTION_LABELS[this.activeSection] || 'Search'}</div>`;
            return;
        }

        const chunks = [];
        let cursor = 0;

        if (recentEntries.length > 0) {
            chunks.push(`
                <div class="search-group-header">
                    <span>Recent</span>
                    <button type="button" class="search-recent-clear" id="clearRecentBtn" title="Clear recent items">Clear</button>
                </div>
            `);
            recentEntries.forEach(entry => {
                chunks.push(this.renderItemMarkup(entry.item, cursor++, entry.matchKind, true));
            });
            chunks.push(`
                <div class="search-group-header">
                    <span>${SECTION_LABELS[this.activeSection] || 'Items'}</span>
                </div>
            `);
        }

        rankedSection.forEach(entry => {
            chunks.push(this.renderItemMarkup(entry.item, cursor++, entry.matchKind));
        });

        this.resultsContainer.innerHTML = chunks.join('');

        this.resultsContainer.querySelector('#clearRecentBtn')?.addEventListener('click', (e) => {
            e.stopPropagation();
            this.clearRecentKeys();
            this.input.focus();
        });

        this.resultsContainer.querySelectorAll('.search-item').forEach(el => {
            el.addEventListener('click', () => {
                const idx = parseInt(el.dataset.index, 10);
                this.confirmSelection(this.filtered[idx]);
            });
        });

        const selectedEl = this.resultsContainer.querySelector('.search-item.selected');
        selectedEl?.scrollIntoView({ block: 'nearest' });
    }

    confirmSelection(fnMeta) {
        if (!fnMeta) return;
        this.saveRecentKey(fnMeta);

        if (fnMeta.__isLocalSpace) {
            this.openLocalSpaceModal('Local1');
            return;
        }

        if (fnMeta.__isGlobalSpace) {
            this.close({ confirmed: true });
            if (this.onLocalSpaceCreated) {
                const glob = this.varSpaces.find(s => s.Name === 'Global');
                this.onLocalSpaceCreated({
                    name: 'Global',
                    response: 'Global Space',
                    isOk: true,
                    initialVars: glob?.Variables || []
                });
            }
            return;
        }

        if (fnMeta.__isGpuSpace) {
            this.close({ confirmed: true });
            if (this.onLocalSpaceCreated) {
                const gpuSp = this.varSpaces.find(s => s.Name === 'GPU');
                this.onLocalSpaceCreated({
                    name: 'GPU',
                    response: 'GPU Shared Space',
                    isOk: true,
                    initialVars: gpuSp?.Variables || []
                });
            }
            return;
        }

        if (fnMeta.__isFuncInit) {
            this.close({ confirmed: true });
            if (this.onFuncInitCreated) this.onFuncInitCreated({ dimension: fnMeta.__dimTarget || this.activeDimension });
            return;
        }

        if (fnMeta.__isStartNode) {
            this.close({ confirmed: true });
            if (this.onStartCreated) this.onStartCreated();
            return;
        }

        if (fnMeta.__isEndNode) {
            this.close({ confirmed: true });
            if (this.onEndCreated) this.onEndCreated();
            return;
        }

        if (fnMeta.__isWaitIdleNode) {
            this.close({ confirmed: true });
            if (this.onWaitIdleCreated) this.onWaitIdleCreated();
            return;
        }

        if (fnMeta.__isIfElseNode) {
            this.close({ confirmed: true });
            if (this.onIfElseCreated) this.onIfElseCreated({ dimension: fnMeta.__dimTarget || this.activeDimension });
            return;
        }

        if (fnMeta.__isThreadNode) {
            this.close({ confirmed: true });
            if (this.onThreadCreated) this.onThreadCreated();
            return;
        }

        if (fnMeta.__isMergeNode) {
            this.close({ confirmed: true });
            if (this.onMergeCreated) this.onMergeCreated();
            return;
        }

        if (fnMeta.__isIncludeNode) {
            this.close({ confirmed: true });
            if (this.onIncludeCreated) this.onIncludeCreated();
            return;
        }

        if (fnMeta.__isCodeNode) {
            this.close({ confirmed: true });
            if (this.onCodeNodeCreated) this.onCodeNodeCreated({ dimension: fnMeta.__dimTarget || this.activeDimension });
            return;
        }

        if (fnMeta.__isLineNode) {
            this.close({ confirmed: true });
            if (this.onLineNodeCreated) this.onLineNodeCreated({ dimension: fnMeta.__dimTarget || this.activeDimension });
            return;
        }

        if (fnMeta.__isSendSignalNode) {
            this.close({ confirmed: true });
            if (this.onSendSignalCreated) this.onSendSignalCreated({ dimension: fnMeta.__dimTarget || this.activeDimension });
            return;
        }

        if (fnMeta.__isSendDimensionNode) {
            this.close({ confirmed: true });
            if (this.onSendDimensionCreated) this.onSendDimensionCreated();
            return;
        }

        if (fnMeta.__isGpuBufferNode) {
            this.close({ confirmed: true });
            if (this.onGpuBufferCreated) this.onGpuBufferCreated();
            return;
        }

        if (fnMeta.__isGpuDispatchNode) {
            this.close({ confirmed: true });
            if (this.onGpuDispatchCreated) this.onGpuDispatchCreated();
            return;
        }

        if (fnMeta.__isVarNode) {
            this.close({ confirmed: true });
            if (this.onVarNodeCreated) this.onVarNodeCreated({ mode: fnMeta.__varMode, isGpu: Boolean(fnMeta.__isGpuVar) });
            return;
        }

        if (fnMeta.__isCollectionVarNode) {
            this.close({ confirmed: true });
            if (this.onCollectionVarCreated) {
                this.onCollectionVarCreated({ kind: fnMeta.__collectionKind, isGpu: Boolean(fnMeta.__isGpuVar) });
            }
            return;
        }

        if (fnMeta.__isVectorPushBackNode) {
            this.close({ confirmed: true });
            if (this.onVectorPushBackCreated) {
                this.onVectorPushBackCreated({ isGpu: Boolean(fnMeta.__isGpuVar) });
            }
            return;
        }

        if (fnMeta.__isLoopNode) {
            this.close({ confirmed: true });
            const targetDim = fnMeta.__dimTarget || this.activeDimension;
            if (fnMeta.__loopKind === 'while') {
                if (this.onWhileLoopCreated) this.onWhileLoopCreated({ dimension: targetDim });
            } else {
                if (this.onForLoopCreated) this.onForLoopCreated({ dimension: targetDim });
            }
            return;
        }

        if (fnMeta.__isAreaVarNode) {
            this.close({ confirmed: true });
            if (this.onAreaVarCreated) this.onAreaVarCreated({ dimension: fnMeta.__dimTarget || this.activeDimension });
            return;
        }

        if (fnMeta.__isGraphFuncNode) {
            this.close({ confirmed: true });
            if (this.onGraphFuncCreated) this.onGraphFuncCreated({ dimension: fnMeta.__dimTarget || this.activeDimension });
            return;
        }

        if (fnMeta.__isStructDefNode) {
            this.close({ confirmed: true });
            if (this.onStructDefCreated) this.onStructDefCreated({ dimension: fnMeta.__dimTarget || this.activeDimension });
            return;
        }

        if (fnMeta.__isUseStructNode || fnMeta.__isCustomStructUse) {
            this.close({ confirmed: true });
            if (this.onUseStructCreated) {
                this.onUseStructCreated({
                    parentStruct: fnMeta.ParentStruct || '',
                    dimension: fnMeta.__dimTarget || this.activeDimension
                });
            }
            return;
        }

        if (fnMeta.__isGraphFuncCallNode || fnMeta.__isCustomGraphFuncCall) {
            this.close({ confirmed: true });
            if (this.onGraphFuncCallCreated) {
                this.onGraphFuncCallCreated({
                    fName: fnMeta.__isCustomGraphFuncCall ? fnMeta.Name : '',
                    dimension: fnMeta.__dimTarget || fnMeta.Dimension || this.activeDimension
                });
            }
            return;
        }

        if (fnMeta.__isSFunc || fnMeta.__isCustomSFunc) {
            this.close({ confirmed: true });
            if (this.onSFuncCreated) this.onSFuncCreated({ ...fnMeta, __dimTarget: fnMeta.__dimTarget || fnMeta.Dimension || this.activeDimension });
            return;
        }

        this.close({ confirmed: true });
        if (this.onSelect) this.onSelect({ ...fnMeta, __dimTarget: fnMeta.Workspace || this.activeDimension });
    }

    initEvents() {
        this.sectionTabs.forEach((tab) => {
            tab.addEventListener('click', () => {
                this.setSection(tab.dataset.section);
                this.input.focus();
            });
        });

        this.input.addEventListener('input', (e) => {
            this.selectedIndex = 0;
            this.render(e.target.value);
        });

        this.overlay.addEventListener('mousedown', (e) => {
            if (e.target === this.overlay) this.close();
        });

        window.addEventListener('keydown', (e) => {
            const activeTag = document.activeElement?.tagName?.toLowerCase();
            const isTyping = activeTag === 'input' || activeTag === 'textarea';

            if (
                e.code === 'Space' &&
                !e.ctrlKey && !e.altKey && !e.shiftKey &&
                !document.body.dataset.kbdWireActive &&
                !isTyping &&
                !this.isOpen() &&
                !this.isLocalSpaceModalOpen()
            ) {
                e.preventDefault();
                this.open();
                return;
            }

            if (!this.isOpen()) return;

            if (e.key === 'Escape') {
                e.preventDefault();
                this.close();
            } else if (e.key === 'ArrowLeft') {
                e.preventDefault();
                this.toggleSection(-1);
            } else if (e.key === 'ArrowRight') {
                e.preventDefault();
                this.toggleSection(1);
            } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                if (this.filtered.length > 0) {
                    this.selectedIndex = (this.selectedIndex + 1) % this.filtered.length;
                    this.render(this.input.value);
                }
            } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                if (this.filtered.length > 0) {
                    this.selectedIndex = (this.selectedIndex - 1 + this.filtered.length) % this.filtered.length;
                    this.render(this.input.value);
                }
            } else if (e.key === 'Enter') {
                e.preventDefault();
                this.confirmSelection(this.filtered[this.selectedIndex]);
            }
        }, true);
    }
}
