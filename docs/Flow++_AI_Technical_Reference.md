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

### 2.0 Live External Sync Protocol (`update` / `updated` Top-of-File Flag)

**CRITICAL RULE FOR AI AGENTS & EXTERNAL TOOLS:**
Modifying `.flow` files while Flow++ has a workshop open can corrupt state if Flow++ hot-reloads mid-edit. Flow++ enforces an explicit top-of-file handshake on `definitions.flow`, `graph.flow`, and `layout.flow`:

- **`updated` (Idle / Applied)**: Flow++ automatically writes `updated` on line 1 whenever it saves a workshop or finishes applying an external edit.
- **`update` (Reload Trigger)**: While editing or building `.flow` files across multiple writes, leave line 1 as `updated` (or wait until all files are saved). **When your operation or query is completely finished, put `update` on line 1 of the modified `.flow` file(s).**
- Within ~750 ms, the Flow++ IDE detects line 1 == `update`, reloads that workshop's `definitions.flow` + `graph.flow` + `layout.flow`, reconstructs open tabs cleanly, and immediately resets line 1 back to `updated` so no duplicate reload occurs.

```text
update
@flow-meta type=graph version=1
...
```

---

### 2.1 Simplified DSL, Attribute Quoting & Deterministic Serialization
Key-value attributes accept:
- **Unquoted JSON arrays/objects** (recommended for structured fields): `params=[{"name":"x","type":"int"}]` or `fields={"hp":100}` — avoids fragile `\"` escaping.
- **Double-quoted strings** `"..."` with escapes `\\`, `\"`, `\n`, `\r`, `\t` for free-text values containing spaces/newlines.
- **Argument tuples**: `args=("arg0", 42)` or `args=["arg0", 42]`.
- Comments start with `#`. Blank lines are ignored outside multiline blocks.
- **Optional `layout.flow`**: If `layout.flow` is omitted or lacks `@pos` entries for nodes, Flow++ runs an automatic topological DAG **Auto-Layout** pass instead of stacking nodes at `(0, 0)`.
- **Optional `<areaId>__` child prefix in `@graphfunc`**: Inside `@graphfunc gfa_1`, child IDs like `step_1` without `gfa_1__` are automatically normalized to `gfa_1__step_1` on load.
- **Deterministic Ordering**: Flow++ sorts spaces, variables, includes, structs, code blocks, smart functions, `@node` declarations, and `@wires` alphabetically by ID/name on every save to keep Git diffs minimal and noise-free.

> *(Parser details implemented identically in JS `parseKeyValuePairs` / `parseFlowBundleRaw` and C++ `flow_validator::parseKeyValueAttrs`.)*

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
| `ws` | `getState`, `setMode`, `createProject`, `openProject`, `deleteProject`, `scanMaster`, `save`, `load`, `pollLiveUpdate`, `validate`, `health`, `readFlowFile`, `writeFlowFile`, `resetRuntime`, `pushContext`, `popContext` | Workspace persistence, `update`->`updated` live polling, strict linter (`validate`), toolchain health (`health`), context isolation. |
| `lvSpace` | `C` (`Upsert=1`), `S`, `SET_CELL`, `PUSH`, `D`, `G`, `G_JSON`, `K` (lock/unlock), `L` (list) | Variable & container (`array`, `vector`, `matrix`) CRUD & live push/cell edits. |
| `struct` | `define`, `remove`, `use`, `list` | Register Struct templates and instantiate scoped struct copies (`UseStruct`). |
| `iFunc` | *(Function Init)* | JIT-compile SmartFunction into `HandlerSmartFunction` & `ManagerBase`. |
| `sFunc` | *(Call SmartFunction)* | Execute compiled SmartFunction with `Scope=`, `LName=`, priority, `Struct`, and `Para=` args. |
| `cNode` | *(default=compile)*, `remove` | Compile C++ module (`!fn`) into Custom `HandlerMasterFunction` via `FlyClangJIT.dll` / `ClangCL`. |
| `Func` | *(Call Built-In / App Function)* | Lazily compiles AST-indexed header functions (`Base.json`) via LLVM ORC JIT on first execution, then invokes cached symbol. |
| `lineExec` | *(default)* | Compile and execute inline C++ snippet live (`return ...;`). |
| `gFunc` | `compile`, `run`, `remove` | Compile serialized visual `GraphFuncArea` subgraph to C++ DLL/JIT symbol and execute in `Global`. |
| `gpu` | `getDevices`, `selectDevice`, `setBuffer`, `getBuffer`, `setBufferCell`, `pushBuffer`, `removeBuffer`, `compileModule`, `compileSFunc`, `compileGraphFunc`, `runLine`, `runSFunc`, `runBuiltin`, `telemetry`, `setDiagnostics`, `reset` | OpenCL device selection, `cl_mem` buffer management, C99 AST checks (`libclang`), kernel launch + H2D/D2H telemetry (`telemetry`), explicit CPU->OpenCL cast logs, and strict `GpuMatMul` dimension errors (legacy resize off by default unless `AutoResize=1`). |
| `proj` | `getAST`, `setConfig`, `scanDir`, `setIncGroup`, `delIncGroup`, `parseBuiltinLibsAST`, `registerBuiltinStep`, `unloadBuiltinHeader`, `resetBuiltinLibs` | Project includes, `$group` macro registry, and on-demand header AST indexing. |
| `build` | `compileRun` (`Launch=0` optional) | Receives C++ text generated by `flowToCppCompiler.js`, invokes compiler discovery, compiles `-O3` and optionally launches executable. |

### 5.1 Pre-Execution Linter Contract (`validateFlowBundle` / `ws&CMD=validate`)
Returns deterministic JSON:
```json
{
  "ok": true,
  "dimension": "coding",
  "nodeCount": 9,
  "wireCount": 7,
  "errors": [ { "severity": "error", "code": "E_PIN_KIND_MISMATCH", "nodeId": "...", "pin": "exec_in", "wire": "...", "message": "...", "hint": "..." } ],
  "warnings": [ { "severity": "warning", "code": "W_MISSING_END", "nodeId": "", "pin": "", "wire": "", "message": "...", "hint": "..." } ]
}
```

### 5.2 Headless CLI Runner (`Flow++.exe`)
Run Flow++ without spawning Chromium for CI pipelines, health verification, or agent-driven test loops:
- `Flow++.exe --health [--json]` — Checks `appData`, `libcef`, `FlyClangJIT`, `libclang`, OpenCL devices, and `g++`/`clang++`/`cl.exe`.
- `Flow++.exe --validate <workshop_dir> [--json]` — Validates `definitions.flow`, `graph.flow`, `layout.flow` with exact node/pin error codes and hints.
- `Flow++.exe --compile <workshop_dir> [--out <dir>] [--no-pause] [--json]` — Transpiles `.flow` -> C++20 and builds `-O3` native binary.
- `Flow++.exe --run <workshop_dir> [--no-pause] [--assert "<substr>"] [--json]` — Validates, compiles `-O3`, executes, captures stdout, and fails if exit code != 0 or `--assert` substring is missing.

### 3-Phase Runtime Orchestration (`flowEngine.js`)
1. Walk reverse from `End` nodes over signal edges to confirm reachability from `Start`.
2. Execute `declare()` on non-signal initialization nodes (`Include`, `CreateVar`, `CreateArray`/`Vector`/`Matrix`, `CodeNode`, `FuncInit`, `GraphFuncArea`) when dirty/modified (`compileGuard.js`).
3. Start cycle tokens (`runEpoch`, `cycleId`, `threadId`) at `Start` -> `ThreadFork` -> `Merge` / `WaitIdle` -> `End`. Errors trigger `haltProgram()` and save `checkpoints` (exact failing predecessor edges) for **Forward** resume.

---

## 6. Standalone Flow-to-C++ Compiler Pipeline (`-O3`)

Entrypoint: `compileFlowBundleToCpp({ definitions, graph, projectConfig, targetName })` in `x64/Debug/appData/Frontend/js/flowToCppCompiler.js`.

### Emitted 5-Section C++ Output Order
1. **`// === 1. Total Includes ===`**: Standard headers (`<iostream>`, `<string>`, `<vector>`, `<cmath>`, `<sstream>`, `<algorithm>`, `<thread>`, `<mutex>`, `<atomic>`, `<cassert>`, `<stdexcept>`, `<type_traits>`) + Project Properties includes + `@include` groups + `@sfunc`/`@inline`/`@code` includes + `<conio.h>` (only when `pauseOnExit !== false`).
2. **Type, Parity & Constexpr Definitions** + **Topological `struct` Declarations**: Checked runtime helpers `__flow_div` / `__flow_mod` (throwing `std::runtime_error` on zero divisor), structs ordered so nested struct types appear before enclosing structs, plus `std::thread` & module type declarations.
3. **`// === 2. Globals & Locals (LcNAME_VarName) Declarations ===`**:
   - Global variable `x` -> `Type x;`
   - LocalSpace `Local1` variable `x` -> `Type LcLocal1_x;`
   - `CreateVector` / `CreateArray` / `CreateMatrix` resolve recursive `type_in` chains (`preNodeById` / `inWireMapPre`) to exact nested `std::vector<...>` types.
4. **`// === 3. Function Forward Declarations (no bodies) ===`**: e.g., `int hello();`, `Divide(int, int)` / `Modulo(int, int)` with zero-divisor throws, emitted above `int main()`.
5. **`// === 4. Main Program ===`**: Initializes all declared globals/locals, traverses graph control flow from `Start` (threads, loops, branches, `UseStruct` member ops, `CallFunc` including `std::runtime_error` dimension checks on `MatMul`/`GpuMatMul` + multiplication loops, `goto __flow_end;` on `End`, thread `.join()`, optional `getch()` when `pauseOnExit` is enabled, `return 0;`).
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

1. **Put `update` at line 1 ONLY when finished editing**: Keep line 1 as `updated` while making edits; once an operation or query is complete, write `update` on line 1 of the modified `.flow` file so Flow++ reloads cleanly and resets line 1 back to `updated`.
2. **Optional `layout.flow` & Clean JSON Attributes**: You may omit `layout.flow` (Auto-Layout places nodes topologically) and pass unquoted JSON attributes like `params=[{"name":"x","type":"int"}]`.
3. **Every Coding workspace run via `Start` or standalone compiler MUST have `Start` connected along valid signal edges (`sig` -> `sig`) to `End`**. GPU workspaces (`dimension=gpu`) omit `Start`/`End` and use `GetDimension` -> `EndDimension` or `GpuDispatch`.
4. **Strict Signal Discipline**: Never wire `var_out` or `return_out` into `exec_in` or `in_N`.
5. **Match `CreateVar` -> `UseVar`**: Never emit `UseVar` for an undeclared variable unless a matching `@var` or `CreateVar` exists in `@space` or `graph.flow`.
6. **Child IDs inside `@graphfunc`**: Child nodes inside `@graphfunc gfa_1` should use `gfa_1__<subId>` (or bare `<subId>`, which is auto-prefixed on load), and internal wires use `@gfwire __entry__.pin -> ...` / `... -> __end__.pin`.
7. **Chained Containers**: To type a container from another container/struct instance cleanly, emit `<srcId>.var_out -> <dstId>.type_in` in `@wires`; do not bloat dropdown metadata.
8. **Matrix Operations & Headless Automation**: `GpuMatMul(storeMat, matA, matB)` fails explicitly on mismatched matrix dimensions by default (`AutoResize=0`) and logs CPU->OpenCL staging casts. Use `@pauseOnExit false` (or `pauseOnExit=false` in `@flow-meta`) and `Flow++.exe --validate` / `--run --no-pause --assert "..." --json` for automated testing.

---

## 9. Custom Types, Inspected Nodes & High-Flow GUI / SFML Architecture

### 9.1 Any C++ Data Type, Structs, Classes & `Struct` Node
Flow++ is no longer restricted to primitive scalar types (`int`, `float`, `double`, `string`, `bool`):
- Any user-defined `@struct`, C++ `struct`/`class` inside a `@code` block, STL container (`std::vector<T>`), or external library class (`sf::RenderWindow`, `sf::RectangleShape`, `sf::Text`, `sf::Font`, etc.) can be used directly as a variable type in `@space` declarations, `CreateVar`, `InspectedValue`, and `InspectedFunc`.
- **`Struct` Definition Node (`Struct`)**:
  - Graph node attrs: `name="<StructName>" fieldsSpec="int x=0; float y=0"` and output pin `struct_out`.
  - Syncs two-way with `@struct "<StructName>"` / `@field` definitions in `definitions.flow`. Users can edit fields on-node (`Fields` well + `+ Field` button) or connect `Struct.struct_out -> CreateVar.type_in` / `InspectedValue.type_in`.
- In standalone `-O3` builds (`HeadlessRunner`), `@struct` blocks emit valid C++ `struct` definitions and custom class variables are default-constructed rather than initialized with `= 0`.

### 9.2 Two-Way Pins + On-Node Input Fields & Searchable Data Type Picker
- **Fast Git/CMake-Style CMD Shortcuts (`flow.cmd` in [dist/flow.cmd](file:///c:/Users/as885/Desktop/Programming/Apps/Flow++/FlowPP/dist/flow.cmd), project roots, & [flow.cmd](file:///c:/Users/as885/Desktop/Programming/Apps/Flow++/FlowPP/flow.cmd))**:
  - `flow h` — Toolchain health JSON
  - `flow ctx [dir]` — Dump active workshop context JSON (workshop dir auto-detected from `flowpp_workspace_meta.json` if omitted)
  - `flow v` / `flow check` — Validate workshop JSON
  - `flow b` / `flow build [dir]` — Compile `-O3` EXE
  - `flow r` / `flow run [dir]` / `flow vr` — Validate, compile, and run (`--no-pause`) in one call
  - `flow build from here to end` / `flow build laststop to end` (and `flow run from here to end` / `flow run laststop to end`) — Compiles/runs from selected node (`here`) or saved checkpoint (`laststop`) in `layout.flow` down to `End` (or any explicit `<fromId> to <toId>`)
  - `flow apply "<code_or_@file>" [dir]` — Applies raw C++ structs/functions (`CodeNode`), inline statements (auto-wired before `End`), or `.flow` directives, writes `update` on line 1, updates `checkpoint`, and validates in one command!
- **One-Call Inspection CLI**: `Flow++.exe --ai-context "<workshop_dir>" --json` dumps the active `definitions.flow` and `graph.flow` context in one fast headless call.
- **In-IDE AI Helper (`Ctrl+Shift+A` / `AI Helper`)**: Lets users copy a workshop-aware AI prompt in one click, export `FLOWPP_AI_GUIDE.md` into projects, or paste raw C++ / `.flow` responses straight back onto the live canvas (auto-creating `CodeNode` for structs/functions or auto-wired `InlineCode` before `End`).
- **Two-Way Pins and Fields**: Variable, inspection, call, and control nodes (`CreateVar`, `UseVar`, `Struct`, `UseStruct`, `InspectedValue`, `InspectedFunc`, `CallFunc`, `IfElse`, `ForLoop`, `WhileLoop`, `LocalSpace`, `CreateArray`/`Vector`/`Matrix`) expose BOTH **pins** on their edges AND **interactive on-node input fields** inside the node card (`#inlineNodeField`):
  - **Unwired field**: Click directly inside a field well on the node card to type values (`Space`, `Type`, `Name`, `Value`, `Fields`, `Args`, etc.)—edits sync live two-way with the Inspector and `.flow` files.
  - **Wired pin**: Connecting an upstream pin (`type_in`, `instance_in`, `var_in`, `space_in`, `val_in`, `arg_0`, etc.) supplies data dynamically from the wire and highlights the corresponding on-node field with a `<- source` link badge.
  - **Automated On-Click Search Suggestions & Caret-at-End**: Clicking any input field (on-node or Inspector: `Space`, `Type`, `Name`/`Var`, `Value`/`Set`, `Func`, `Args`, `Fields`, `Op`, loop bounds) places the caret at the end of existing text and automatically opens a clean single-line suggestion popup showing all matching items (available `@space`s, dynamically parsed `@struct`/`@code`/AST header types, variables, methods/functions, or `$var`/`field =` templates), filtering dynamically as you type. Data Type and Function fields also provide a `Find` Search Picker across `Primitives`, `Structs / Classes`, `STL / Headers` (dynamically discovered from active includes, with descriptions disabled for compact scanning), and `Functions / Methods`.

### 9.3 `InspectedValue`, `InspectedFunc` & `CreateVar` Reference Chaining
- **`CreateVar` (`instance` & `type_in` pins)**: Accepts a type from its on-node `Type` field (with `Find` picker) OR via wire (`Struct.struct_out -> CreateVar.type_in`). When `CreateVar` declares a struct or class variable, its `instance` pin (`type=ref`) automatically shares that instance reference downstream (in the IDE, setting a struct/class type auto-spawns a connected `InspectedValue` node).
- **`InspectedValue`**:
  - Pins: `exec_in:sig`, `type_in:type`, `instance_in:ref`, `val_in:val` -> `exec_out:sig`, `ref_out:ref`, plus on-node `Type`, `Var/Ref`, and `Set` fields + live member preview.
  - When connected via `instance_in`, no duplicate variable name is needed—it automatically inherits, inspects, and lists every member variable inside the struct/class and lets you copy/update member values by reference.
- **`InspectedFunc`**:
  - Pins: `exec_in:sig`, `instance_in:ref`, `arg_0:arg`, `arg_1:arg` -> `exec_out:sig`, `return_out:auto`, plus on-node `Type`, `Var`, `Func`, and `Args` fields.
  - Search by either target type/class or function name via its on-node `Find` buttons.
  - **Safe Dummy vs Live Mutation Rule**:
    - If a **variable name** (`varName`) or upstream **`instance_in` wire** is present, `InspectedFunc` mutates that **real variable** in `LocalSpace` / `Global`.
    - If **only a data type** (`varType`) is provided (no `varName`, no `instance_in`), it runs against an isolated **temporary dummy instance** (`__flow_dummy`) so local variables remain untouched.

### 9.4 Prefer `@space` (`LocalSpace` / `Global`) Over Excessive `CreateVar`/`UseVar` Clutter
**CRITICAL GRAPH-FLOW GUIDELINE FOR AI AGENTS:**
- **Use `@space Global` and `@space LocalSpace` declarations in `definitions.flow` as your primary way to organize variables and state** (`@var window type="sf::RenderWindow" ...`), instead of spawning a separate `CreateVar` + `UseVar` graph node for every single helper variable.
- Keep **graph nodes reserved for real execution flow** (`Start -> ... -> End`), control loops, high-level stage calls (`@code`, `InlineCode`, `CallFunc`), concurrency forks (`ThreadFork` / `Merge`), and selective `CreateVar` + `InspectedValue`/`InspectedFunc` reference inspection where visual inspection or cross-node ref-sharing adds genuine value.

### 9.5 Building GUI Applications Efficiently with SFML (or Native Graphics Libs)
When generating SFML GUI or interactive visualization apps in Flow++:
1. **Configure Headers & Libraries Once**:
   - Declare SFML headers via `@include sfml_hdrs "<SFML/Graphics.hpp>,<SFML/Window.hpp>"` (or Project Properties `Global Extra Include Headers`) and add `sfml-graphics`, `sfml-window`, `sfml-system` to Linked Libraries.
2. **Place Heavy Render/UI Boilerplate Inside Modular `@code` Structs/Classes**:
   - Put reusable UI widget structs, theme helpers, event dispatchers, and render helpers (`initWindow()`, `handleEvents()`, `renderFrame()`) cleanly inside one or two `@code` blocks (`AppState`, `UiRenderer`).
3. **Keep State in `LocalSpace` / `Global` & Keep Canvas Topological**:
   - Store persistent state (`AppState`, `sf::Clock`, button rects, selection index) in `LocalSpace` / `Global`, wire clean high-level signal stages (`Start -> InitGUI -> MainLoop (WhileLoop) -> Cleanup -> End`), and use `InspectedValue` / `InspectedFunc` to inspect live GUI state in **CONTROL OUTPUT** and on-node mini output strips without tangling dozens of tiny variable wires.
4. **Separate Program Output vs Compiler Diagnostics**:
   - Use **`CONTROL OUTPUT`** (left console) for live `std::cout` logs, frame/FPS telemetry, and node outputs, and **`TOOLCHAIN OUTPUT`** (right console) for JIT/OpenCL/C++ build verification.
