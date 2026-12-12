# Flow++ AI Technical Reference
## `.flow` File Specification, Project Filesystem, Runtime Execution & C++ Compilation

**Target Audience:** Coding agents, automated graph synthesizers, compilers, and tooling integrating directly with Flow++ project directories and backend services.

---

## Table of Contents
1. [Filesystem & Project Structure](#1-filesystem--project-structure)
2. [Three-File `.flow` Grammar (`definitions`, `graph`, `layout`)](#2-three-file-flow-grammar-definitions-graph-layout)
3. [Complete Node, Attribute & Pin Contract](#3-complete-node-attribute--pin-contract)
4. [Variable Scope, Priority, `$var` & `!func` Semantics](#4-variable-scope-priority-var--func-semantics)
5. [Runtime Execution & `app://func` Protocol](#5-runtime-execution--appfunc-protocol)
6. [Standalone Flow-to-C++ Compiler Pipeline (`-O3`)](#6-standalone-flow-to-cpp-compiler-pipeline--o3)
7. [Complete End-to-End Valid Example](#7-complete-end-to-end-valid-example)
8. [AI Authoring Checklist & Hard Invariants](#8-ai-authoring-checklist--hard-invariants)

---

## 1. Filesystem & Project Structure

### Global Application Metadata
Stored in `flow_paths::getAppDataDir()`:
- `flowpp_workspace_meta.json`:
  ```json
  {
    "mode": "release",
    "autoLoadCache": false,
    "projectsRoot": "C:/Projects",
    "lastProjectDir": "C:/Projects/MyApp",
    "masterDir": "C:/Projects/MyApp/Space",
    "recentProjects": ["C:/Projects/MyApp"]
  }
  ```
- **Debug Cache Workshop (`mode == "debug"`)**: `<appDataDir>/Cache/Workspace/{definitions.flow, graph.flow, layout.flow}`

### Release Project Hierarchy
```text
<ProjectRoot>/
├── flowpp_project.json           # Project metadata {"version":1,"name":"MyApp","workspacesSubfolder":"Space","masterDir":"..."}
└── Space/
    ├── coding/
    │   ├── main/                 # Default coding workspace (must contain Start & End for Start/Compile)
    │   │   ├── definitions.flow
    │   │   ├── graph.flow
    │   │   └── layout.flow
    │   └── <sub_workspace>/
    │       ├── definitions.flow
    │       ├── graph.flow
    │       └── layout.flow
    └── gpu/
        └── main/                 # Default GPU OpenCL C99 workspace (no Start/End required)
            ├── definitions.flow
            ├── graph.flow
            └── layout.flow
```
*(In addition, `flowpp_projects.json` is written in the parent directory of saved workshops tracking node/wire counts, global scope, and timestamps).*

---

## 2. Three-File `.flow` Grammar (`definitions`, `graph`, `layout`)

Every workshop directory MUST store 3 UTF-8 text files serialized/parsed by `workspaceIO.js` and `flowToCppCompiler.js`.

### 2.1 Attribute Quoting Rules (`qAttr` / `unqAttr`)
Key-value regex used by both `workspaceIO.js` and `flowToCppCompiler.js`:
```regex
/([A-Za-z_][A-Za-z0-9_]*)=("(?:\\.|[^"\\])*"|\([^\)]*\)|[^\s]+)/g
```
- **Strings containing spaces, quotes, newlines, or special characters** MUST be double-quoted `"..."` with escapes `\\`, `\"`, `\n`, `\r`, `\t`.
- **Argument lists** use unquoted parenthesized tuples `args=("arg0", "arg1")`.
- Comments start with `#`. Blank lines are ignored outside multiline blocks.

---

### 2.2 `definitions.flow` Grammar
Header:
```text
@flow-meta type=definitions version=1 globalScope=1 dimension=coding
```
(`dimension` is `coding` or `gpu`).

Supported top-level blocks:

#### A. `@space` / `@var`
```text
@space Global scope=0
  @var count type=int val="10" locked=false
  @var arr type=array val="1, 2, 3, 4" locked=false elemType="double" rows=1 cols=4
  @var mat type=matrix val="1, 0, 0, 1" locked=false elemType="float" rows=2 cols=2
@end
```
- `Global` and `GPU` always use `scope=0`.
- Container types (`array`, `vector`, `matrix`) include `elemType`, `rows`, `cols`. `elemType` may be a scalar (`double`, `float`, `int`, `string`, `char`, `bool`), a defined struct name (`Player`), or a nested container (`vector<int>`, `array<Player>`, etc.).

#### B. `@include`
```text
@include mathgrp "cmath, vector"
```
Defines `$groupname` reusable in `@sfunc imports="$mathgrp"` or Project C++ includes.

#### C. `@struct` / `@field`
```text
@struct Player dim=coding
  @field hp type="int" elemType="" val="100" rows=3 cols=4
  @field inv type="vector<int>" elemType="int" val="" rows=3 cols=4
@end
```

#### D. `@code` (Raw C++ / OpenCL Module Block)
```text
@code MathMod scope=1 priority="" dim=coding
#include <cmath>
constexpr double PI = 3.14159265358979;
double square(double x) { return x * x; }
@end
```

#### E. `@sfunc` (SmartFunction Block)
```text
@sfunc addToCount group="" ret="int" scope=1 priority="" imports="" dim=coding
int k = $count;
return k + 1;
@end
```

#### F. `@inline` (Inline Code Node Body)
```text
@inline inline_1 space="Global" scope=1 rType="int" imports="" priority="" dim=coding
return $count * 2;
@end
```

#### G. `@graphfunc` (Visual Graph Function Subgraph)
```text
@graphfunc gfa_1
  @gfnode gfa_1__varu_1 : UseVar space="Global" varName="x" val="$param0" -> (exec_out:sig, var_out:int)
  @gfpos gfa_1__varu_1 x=180 y=60
  @gfwire __entry__.exec_out -> gfa_1__varu_1.exec_in
  @gfwire __entry__.param_0 -> gfa_1__varu_1.var_in
  @gfwire gfa_1__varu_1.exec_out -> __end__.exec_in
@end
```
- Boundary pseudo-IDs inside `@gfwire`: `__entry__` (pins: `exec_out`, `param_0`, `param_1`, ...) and `__end__` (pins: `exec_in`, `ret_0`, `ret_1`, ...).
- Subnode IDs inside a `GraphFuncArea` are prefixed with `<areaNodeId>__`.

---

### 2.3 `graph.flow` Grammar
Header:
```text
@flow-meta type=graph version=1
```

Node records (must come before `@wires`):
```text
@node <nodeId> : <Kind> <key=val...> -> (<outPin>:<type>, ...)
```

Wire records:
```text
@wires
<srcNodeId>.<srcPinName> -> <dstNodeId>.<dstPinName>
@end
```

---

### 2.4 `layout.flow` Grammar
```text
@flow-meta type=layout version=1
@viewport panX=0 panY=0 zoom=1 globalScope=1

@pos start_1 x=120 y=180
@pos end_2 x=640 y=180
```

---

## 3. Complete Node, Attribute & Pin Contract

### Coding & Shared Control / Logic / Threading Nodes

| `@node` Kind | Key Attributes | Input Pins (`kind`) | Output Pins (`kind`) |
| :--- | :--- | :--- | :--- |
| `Start` | *(none)* | *(none)* | `thread_0` (`sig`) |
| `End` | *(none)* | `exec_in` (`sig`) | `exec_out` (`sig`) |
| `WaitIdle` | *(none)* | `exec_in` (`sig`) | `exec_out` (`sig`) |
| `ThreadFork` | `count=4` | `exec_in` (`sig`) | `thread_0` ... `thread_<N-1>` (`sig`) |
| `Merge` | `count=2 mode="all"\|"any"` | `in_0` ... `in_<N-1>` (`sig`) | `exec_out` (`sig`) |
| `IfElse` | `dim=coding op="=="\|"!="\|"<"\|">"\|"<="\|">="\|"&&"\|"\|\|" valA="" valB=""` | `exec_in` (`sig`), `in_a` (`data`), `in_b` (`data`) | `if_out` (`sig`), `else_out` (`sig`) |
| `ForLoop` | `dim=coding space="Global" varName="i" start="0" op="<" end="5" step="1"` | `exec_in` (`sig`), `start_in` (`data`), `end_in` (`data`), `step_in` (`data`) | `loop_body` (`sig`), `done_out` (`sig`), `iter_out` (`data`) |
| `WhileLoop` | `dim=coding space="Global" valA="$i" op="<" valB="5" maxIter=1000` | `exec_in` (`sig`), `in_a` (`data`), `in_b` (`data`) | `loop_body` (`sig`), `done_out` (`sig`), `iter_out` (`data`) |

### Variables, Containers & Struct Nodes

| `@node` Kind | Key Attributes | Input Pins (`kind`) | Output Pins (`kind`) |
| :--- | :--- | :--- | :--- |
| `LocalSpace` / `GpuSpace` | `spaceName="Local1"` | *(none)* | `space_out` (`data`) |
| `CreateVar` / `GpuCreateVar` | `space="Global" varName="x" varType="int" val="0"` | *(none)* | `var_out` (`data`) |
| `UseVar` / `GpuUseVar` | `space="Global" varName="x" val=""` | `exec_in` (`sig`), `var_in` (`data`) | `exec_out` (`sig`), `var_out` (`data`) |
| `DeleteVar` / `GpuDeleteVar` | `space="Global" varName="x"` | `exec_in` (`sig`), `var_in` (`data`) | `exec_out` (`sig`) |
| `CreateArray` / `GpuCreateArray` | `space="Global" varName="arr1" elemType="double" rows=1 cols=4 fill=""` | `space_in` (`data`, coding only), `type_in` (`data`) | `var_out` (`data`) |
| `CreateVector` / `GpuCreateVector` | `space="Global" varName="vec1" elemType="double" rows=1 cols=4 fill=""` | `space_in` (`data`, coding only), `type_in` (`data`) | `var_out` (`data`) |
| `CreateMatrix` / `GpuCreateMatrix` | `space="Global" varName="mat1" elemType="double" rows=3 cols=3 fill=""` | `space_in` (`data`, coding only), `type_in` (`data`) | `var_out` (`data`) |
| `VectorPushBack` / `GpuVectorPushBack` | `dim=coding space="Global" varName="vec1" val=""` | `exec_in` (`sig`), `vec_in` (`data`), `val_in` (`data`) | `exec_out` (`sig`), `var_out` (`data`) |
| `StructDef` | `ref="Player" dim=coding` *(schema in `@struct`)* | *(none)* | *(none)* |
| `UseStruct` | `parent="Player" name="p1" space="Global" scopeId=1 overrides="{}" dim=coding` | `exec_in` (`sig`) | `exec_out` (`sig`), `var_out` (`data`) |
| `AreaVar` | `dim=coding varName="tmp" varType="double" val=""` *(inside `@graphfunc` only)* | *(none)* | `var_out` (`data`) |
| `GpuBuffer` | `name="buf1" elemType="float" size=64 fill=""` | *(none)* | `buf_out` (`data`) |
| `GpuDispatch` | `globalSize=256 localSize=0` | `exec_in` (`sig`) | `exec_out` (`sig`) |

**Instance Chaining Rule (`type_in`)**: Connecting any `CreateArray` / `CreateVector` / `CreateMatrix` / `UseStruct` / `CreateVar` `var_out` pin into a downstream container's `type_in` sets the downstream `elemType` dynamically to `<srcKind><srcElemType>` (e.g., `vector<int>`) or `<StructName>` both at runtime and inside `flowToCppCompiler.js`.

### Code, Call & Cross-Dimension Nodes

| `@node` Kind | Key Attributes | Input Pins (`kind`) | Output Pins (`kind`) |
| :--- | :--- | :--- | :--- |
| `Include` | `groupName="mathgrp" libs="cmath, vector"` | *(none)* | *(none)* |
| `CodeNode` | `ref="Module1" dim=coding` *(code in `@code`)* | *(none)* | *(none)* |
| `FuncInit` | `ref="fnName" scope=1 dim=coding` *(code in `@sfunc`)* | *(none)* | *(none)* |
| `InlineCode` | `ref="<nodeId>" dim=coding` *(code in `@inline`)* | `exec_in` (`sig`), `space_in` (`data`) | `exec_out` (`sig`), `return_out` (`data`) |
| `FunctionCall` | `fName="fn" space="Global" scopeId=1 codeNode="" dim=coding args=(...)` | `exec_in` (`sig`), `space_in` (`data`), `arg_0..N` (`data`) | `exec_out` (`sig`), `return_out` (`data`) |
| `CallFunc` | `fName="Print" space="Global" codeNode="" dim=coding args=(...)` | `exec_in` (`sig`), `arg_0..N` (`data`) | `exec_out` (`sig`), `return_out` (`data`) |
| `GraphFuncArea` | `fnName="fn" dim=coding scope=1 width=760 height=440 min=false compiled=true entryX=... entryY=... endX=... endY=... params="[...]" outputs="[...]"` | *(none externally)* | *(none)* |
| `GraphFuncCall` | `fName="fn" scopeId=1 dim=coding args=(...)` | `exec_in` (`sig`), `arg_0..N` (`data`) | `exec_out` (`sig`), `return_out` (`data`) |
| `SendSignal` | `dim=coding targetWs="worker" portalId="p1" payload=""` | `exec_in` (`sig`), `payload_in` (`data`) | `exec_out` (`sig`), `return_out` (`data`) |
| `GetSignal` / `EndSignal` | `portalId="p1" fromWs="main"` *(auto-created in `targetWs`)* | `EndSignal`: `exec_in`, `ret_in` | `GetSignal`: `exec_out`, `payload_out` / `EndSignal`: `exec_out`, `return_out` |
| `SendDimension` | `targetDim="gpu" portalId="d1" pinCount=1` | `in_0..N` (`sig`) | `out_0..N` (`sig`) |
| `GetDimension` / `EndDimension` | `portalId="d1" fromDim="coding" targetDim="gpu" pinCount=1` | `EndDimension`: `in_0..N` (`sig`) | `in_0..N` (`sig`) / `out_0..N` (`sig`) |

**Strict Pin Type Invariant**: `exec_in` / `in_N` reject connections whose source pin `kind` is not `signal`. Non-signal pins must not drive execution edges.

---

## 4. Variable Scope, Priority, `$var` & `!func` Semantics

1. **Resolution Order**:
   - Explicit priority comma list (e.g., `space="Struct1, LocalA"`): checks each named `ManagerVariable` / struct instance left-to-right before falling back to scope scan.
   - Numeric `ScopeId`: inspects spaces matching `Space.ScopeId <= Caller.ScopeId` from highest `ScopeId` down to `1`, then `Global` (`ScopeId == 0`).
   - Wiring a `LocalSpace` (`space_out`) or `UseStruct` (`var_out`) into `space_in` binds that container directly (struct instance pointer semantics).
2. **`$var` Syntax (inside C++ & OpenCL blocks)**:
   - `$x` -> reads or assigns scalar/container `x`. Both read (`int k = $x;`) and write (`$x = 12;`) use `$` uniformly (`%` prefix is retired).
   - `$p1.hp` -> accesses member `hp` of `UseStruct` instance `p1`.
   - `$mat(r, c)` -> 2D matrix cell indexing in C++ / OpenCL C99.
3. **`!func(...)` Syntax**: Invokes a custom function compiled in a `CodeNode` (`Custom` ManagerBase) or registered in C++ module definitions.

---

## 5. Runtime Execution & `app://func` Protocol

All backend actions use CEF custom scheme requests handled by `QuerryHandler.h` -> `DataManager::Manage`:

| Query `Call=` | Primary `CMD=` Actions | Purpose |
| :--- | :--- | :--- |
| `ws` | `getState`, `setMode`, `createProject`, `openProject`, `deleteProject`, `scanMaster`, `save`, `load`, `readFlowFile`, `writeFlowFile`, `resetRuntime`, `pushContext`, `popContext` | Workspace persistence, mode state, runtime context isolation (`SendSignal` / `SendDimension`). |
| `lvSpace` | `C` (`Upsert=1`), `S`, `SET_CELL`, `PUSH`, `D`, `G`, `G_JSON`, `K` (lock/unlock), `L` (list) | Variable & container (`array`, `vector`, `matrix`) CRUD & live push/cell edits. |
| `struct` | `define`, `remove`, `use`, `list` | Register Struct templates and instantiate scoped struct copies (`UseStruct`). |
| `iFunc` | *(Function Init)* | JIT-compile SmartFunction into `HandlerSmartFunction` & `ManagerBase`. |
| `sFunc` | *(Call SmartFunction)* | Execute compiled SmartFunction with `Scope=`, `LName=`, priority, `Struct`, and `Para=` args. |
| `cNode` | *(default=compile)*, `remove` | Compile C++ module (`!fn`) into Custom `HandlerMasterFunction` via `FlyClangJIT.dll` / `ClangCL`. |
| `Func` | *(Call Built-In / App Function)* | Lazily compiles AST-indexed header functions (`Base.json`) via LLVM ORC JIT on first execution, then invokes cached symbol. |
| `lineExec` | *(default)* | Compile and execute inline C++ snippet live (`return ...;`). |
| `gFunc` | `compile`, `run`, `remove` | Compile serialized visual `GraphFuncArea` subgraph to C++ DLL/JIT symbol and execute in `Global`. |
| `gpu` | `getDevices`, `selectDevice`, `setBuffer`, `getBuffer`, `setBufferCell`, `pushBuffer`, `removeBuffer`, `compileModule`, `compileSFunc`, `compileGraphFunc`, `runLine`, `runSFunc`, `runBuiltin`, `reset` | OpenCL device selection, `cl_mem` buffer management, C99 AST syntax checks (`validateWithLibClangC99`), kernel launch (`clEnqueueNDRangeKernel`), and `GpuMatMul` auto-resizing via `resizeMatrixSlotPreservingData`. |
| `proj` | `getAST`, `setConfig`, `scanDir`, `setIncGroup`, `delIncGroup`, `parseBuiltinLibsAST`, `registerBuiltinStep`, `unloadBuiltinHeader`, `resetBuiltinLibs` | Project includes, `$group` macro registry, and on-demand header AST indexing. |
| `build` | `compile` | Receives C++ text generated by `flowToCppCompiler.js`, invokes compiler discovery, compiles & runs executable. |

### 3-Phase Runtime Orchestration (`flowEngine.js`)
1. Walk reverse from `End` nodes over signal edges to confirm reachability from `Start`.
2. Execute `declare()` on non-signal initialization nodes (`Include`, `CreateVar`, `CreateArray`/`Vector`/`Matrix`, `CodeNode`, `FuncInit`, `GraphFuncArea`) when dirty/modified (`compileGuard.js`).
3. Start cycle tokens (`runEpoch`, `cycleId`, `threadId`) at `Start` -> `ThreadFork` -> `Merge` / `WaitIdle` -> `End`. Errors trigger `haltProgram()` and save `checkpoints` (exact failing predecessor edges) for **Forward** resume.

---

## 6. Standalone Flow-to-C++ Compiler Pipeline (`-O3`)

Entrypoint: `compileFlowBundleToCpp({ definitions, graph, projectConfig, targetName })` in `x64/Debug/appData/Frontend/js/flowToCppCompiler.js`.

### Emitted 5-Section C++ Output Order
1. **`// === 1. Total Includes ===`**: Standard headers (`<iostream>`, `<string>`, `<vector>`, `<cmath>`, `<sstream>`, `<algorithm>`, `<thread>`, `<mutex>`, `<atomic>`, `<cassert>`) + Project Properties includes + `@include` groups + `@sfunc`/`@inline`/`@code` includes + `<conio.h>` (or POSIX `termios` `getch()`).
2. **Type & Constexpr Definitions** + **Topological `struct` Declarations**: Structs ordered so nested struct types appear before enclosing structs, plus `std::thread` & module type declarations.
3. **`// === 2. Globals & Locals (LcNAME_VarName) Declarations ===`**:
   - Global variable `x` -> `Type x;`
   - LocalSpace `Local1` variable `x` -> `Type LcLocal1_x;`
   - `CreateVector` / `CreateArray` / `CreateMatrix` resolve recursive `type_in` chains (`preNodeById` / `inWireMapPre`) to exact nested `std::vector<...>` types.
4. **`// === 3. Function Forward Declarations (no bodies) ===`**: e.g., `int hello();` emitted above `int main()`.
5. **`// === 4. Main Program ===`**: Initializes all declared globals/locals, traverses graph control flow from `Start` (threads, loops, branches, `UseStruct` member ops, `CallFunc` including `<cassert>` dimension checks on `MatMul`/`GpuMatMul` + multiplication loops, `goto __flow_end;` on `End`, thread `.join()`, `getch(); return 0;`).
6. **`// === 5. Function Definitions (below int main) ===`**: Full bodies for `CodeNode`, `FuncInit`, and `GraphFuncArea` (with `AreaVar` stack declarations emitted at function top).

### Backend Compilation (`StandaloneBuilder.h`)
1. `build` query writes `<stem>.cpp` into `OutDir` (or `<appDataDir>/Cache/Build`).
2. Discovers toolchains (`g++`, `clang++`, `cl.exe`).
3. Compiles with `-std=c++20 -O3` (or `/std:c++20 /O2 /EHsc` on MSVC).
4. Launches `<stem>.exe` in a native console window.

---

## 7. Complete End-to-End Valid Example

### `definitions.flow`
```text
@flow-meta type=definitions version=1 globalScope=1 dimension=coding

@space Global scope=0
  @var a type=int val="4" locked=false
  @var b type=int val="5" locked=false
@end

@sfunc AddInts group="" ret="int" scope=1 priority="" imports="" dim=coding
return $a + $b;
@end
```

### `graph.flow`
```text
@flow-meta type=graph version=1

@node start_1 : Start -> (thread_0:sig)
@node varc_1 : CreateVar space="Global" varName="a" varType="int" val="4" -> (var_out:int)
@node varc_2 : CreateVar space="Global" varName="b" varType="int" val="5" -> (var_out:int)
@node sfunc_init_1 : FuncInit ref="AddInts" scope=1 dim=coding -> ()
@node sfunc_call_1 : FunctionCall fName="AddInts" space="Global" scopeId=1 codeNode="" dim=coding args=() -> (exec_out:sig, return_out:int)
@node ifelse_1 : IfElse dim=coding op="==" valA="" valB="9" -> (if_out:sig, else_out:sig)
@node call_ok : CallFunc fName="Print" space="Global" codeNode="" dim=coding args=("Passed") -> (exec_out:sig, return_out:std::string)
@node call_fail : CallFunc fName="Print" space="Global" codeNode="" dim=coding args=("Failed") -> (exec_out:sig, return_out:std::string)
@node end_1 : End -> (exec_out:sig)

@wires
start_1.thread_0 -> sfunc_call_1.exec_in
sfunc_call_1.exec_out -> ifelse_1.exec_in
sfunc_call_1.return_out -> ifelse_1.in_a
ifelse_1.if_out -> call_ok.exec_in
ifelse_1.else_out -> call_fail.exec_in
call_ok.exec_out -> end_1.exec_in
call_fail.exec_out -> end_1.exec_in
@end
```

### `layout.flow`
```text
@flow-meta type=layout version=1
@viewport panX=0 panY=0 zoom=1 globalScope=1

@pos varc_1 x=120 y=40
@pos varc_2 x=120 y=190
@pos sfunc_init_1 x=120 y=340
@pos start_1 x=420 y=120
@pos sfunc_call_1 x=760 y=120
@pos ifelse_1 x=1120 y=120
@pos call_ok x=1480 y=40
@pos call_fail x=1480 y=220
@pos end_1 x=1840 y=120
```

---

## 8. AI Authoring Checklist & Hard Invariants

1. **Always maintain 3 files together** (`definitions.flow`, `graph.flow`, `layout.flow`) — orphan node IDs without `@pos` default to `(0, 0)` overlapping on canvas.
2. **Every Coding workspace run via `Start` or standalone compiler MUST have `Start` connected along valid signal edges (`sig` -> `sig`) to `End`**. GPU workspaces (`dimension=gpu`) omit `Start`/`End` and use `GetDimension` -> `EndDimension` or `GpuDispatch`.
3. **Strict Signal Discipline**: Never wire `var_out` or `return_out` into `exec_in` or `in_N`.
4. **Match `CreateVar` -> `UseVar`**: Never emit `UseVar` for an undeclared variable unless a matching `@var` or `CreateVar` exists in `@space` or `graph.flow`.
5. **Preserve `@gfnode` ID prefix**: Nodes inside `GraphFuncArea` `gfa_1` MUST be named `gfa_1__<subId>` inside `definitions.flow` `@graphfunc gfa_1`, and `@wires` inside MUST use `@gfwire __entry__.pin -> ...` / `... -> __end__.pin`.
6. **Chained Containers**: To type a container from another container/struct instance cleanly, emit `<srcId>.var_out -> <dstId>.type_in` in `@wires`; do not bloat dropdown metadata.
7. **Matrix Operations**: Use `GpuMatMul(storeMat, matA, matB)` with explicit `@var` / `CreateMatrix` definitions. At runtime, mismatched sizes auto-resize preserving data; standalone C++ validates dimensions via `<cassert>` `assert(...)`.
