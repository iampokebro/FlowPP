# Flow++ User Guide (Beginner to Intermediate)

**Visual C++ & OpenCL Node IDE — Built for Fast Prototyping**

> *Copyright © 2026 Himanshu Prem Singh Mahar (`IAMPOKEBRO`).*

---

## Table of Contents
1. [Getting Started & Modes](#1-getting-started--modes)
2. [Workspace Layout & Navigation](#2-workspace-layout--navigation)
3. [Finding & Adding Nodes (Search Palette)](#3-finding--adding-nodes-search-palette)
4. [Wires, Pins & Execution Flow](#4-wires-pins--execution-flow)
5. [Running, Pausing & Debugging Graphs](#5-running-pausing--debugging-graphs)
6. [Variables, Spaces, Containers & Structs](#6-variables-spaces-containers--structs)
7. [Logic & Loops (`If / Else`, `For`, `While`)](#7-logic--loops-if--else-for-while)
8. [Multi-Threading (`Thread Fork`, `Merge`, `Wait Idle`)](#8-multi-threading-thread-fork-merge-wait-idle)
9. [Writing C++ Code & Visual Graph Functions](#9-writing-c-code--visual-graph-functions)
10. [Cross-Workspace Calls & GPU (OpenCL) Acceleration](#10-cross-workspace-calls--gpu-opencl-acceleration)
11. [Project Properties & Standalone `.exe` Compilation](#11-project-properties--standalone-exe-compilation)
12. [Complete Keyboard Shortcuts Reference](#12-complete-keyboard-shortcuts-reference)

---

## 1. Getting Started & Modes

### Launch Modes
Flow++ supports two workspace modes selectable from **File**:

- **Debug Mode**: Opens the IDE immediately using a fast local disk cache so you can experiment without picking project folders each launch. Toggle **File -> Auto-Load Debug Cache** to restore your cached graph on startup.
- **Release Mode**: Opens the compact **Project Launcher** at startup (similar to Godot / Inkscape), displaying your recent projects with:
  - **+ New Project**: Pick a parent folder and enter a project name. Flow++ creates a clean project folder containing project metadata and a `Space/` directory (`coding/` and `gpu/`).
  - **Open Project Folder...**: Load an existing project folder directly from disk.
  - **Delete**: Permanently deletes the selected project folder from disk after an **"Are you sure?"** confirmation dialog.

---

## 2. Workspace Layout & Navigation

```
+-------------------------------------------------------------------------+
| Menu Bar (File Edit Project)   | [▶ Start] [⏭ Forward] [⚙ Compile Run]  |
+-------------------------------------------------------------------------+
| Dimension: [Coding | GPU] | Scope: [S--] [1] [S++] | Tabs: [main] [+]   |
+-------------------+-----------------------------------------------------+
| Workspace         |                                                     |
| Explorer          |                 Infinite Node Canvas                |
|  - coding/main    |        (Drag nodes, wire pins, zoom & pan)          |
|  - ...            |                                                     |
+-------------------+-----------------------------------------------------+
| Docked Console Output (Drag top border to resize, Hide / Show toggle)   |
+-------------------------------------------------------------------------+
```

- **Top Center Controls**:
  - **Start** (`▶`): Validates the graph from `End` to `Start`, initializes all setup nodes, and runs the graph from every `Start` node.
  - **Forward** (`⏭`): If a multi-threaded run pauses on an error, fix the issue and press **Forward** to resume from each thread's last completed checkpoint without re-running earlier nodes.
  - **Compile Run** (`⚙`): Converts your project graph into standalone C++ (`-O3` optimized) and builds and launches a native executable.
- **Dimension Switcher**: Switch between **Coding** (blue theme — CPU C++) and **GPU** (emerald green theme — OpenCL parallel kernels).
- **Scope (`S--` / `S` / `S++`)**: Adjusts the global default `ScopeId` assigned to newly added functions, spaces, and structs.
- **Bottom Console Dock**: Displays `std::cout` output, JIT diagnostics, OpenCL kernel feedback, and C++ build messages inside the main window. Drag its top edge to resize or click the hide/show toggle.

---

## 3. Finding & Adding Nodes (Search Palette)

Press **`Space`** anywhere on blank canvas (or right-click / drop a dragged wire on empty canvas) to open the **Search Palette**.

### Search Categories
Use **`←` / `→`** or click the section tabs to switch categories:

| Category | What Appears Here |
| :--- | :--- |
| **Main** | Core flow control & containers (`If / Else`, `For Loop`, `While Loop`, `Include`, `LocalSpace`, `Global`). **Tip:** Typing in *Main* searches across **every** category and function globally. |
| **Vars** | `Create Var`, `Use Var`, `Delete Var`, `Create Array`, `Create Vector`, `Create Matrix`, `Push Back`, `Struct`, GPU variable nodes, and spaces. |
| **Thread** | `Thread Fork`, `Wait Idle`, `Merge`. |
| **Dimension** | `Send Signal` (between workshops) and `Send Dimension` (between Coding and GPU). |
| **Codes** | Nodes where you author code or subgraphs: `Function Init`, `Code Node`, `Inline Code`, `Graph Function` (plus GPU equivalents in GPU view). |
| **Call** | Nodes that call existing logic or instantiate templates: `Function Call`, `Graph Function Call`, `Use Struct`, plus all compiled functions & defined structs by name. |
| **App Function** | C/C++ library functions indexed from Project Properties headers (plus OpenCL built-ins like `GpuMatMul` on GPU side). |

The top of Search also shows up to **3 recent nodes** for quick reuse. Typo-tolerant fuzzy search shows exact, `~Spell`, and `Related` matches.

---

## 4. Wires, Pins & Execution Flow

Flow++ uses two distinct pin shapes and colors:

- **Green Square Pins (`Sig`) — Execution Signals**: Control *when* nodes run and carry a cycle & thread token.
  - `exec_in` (left) -> `exec_out` (right)
  - `Start` has a run signal output; `End` halts all active threads when reached.
  - **Safety rule**: A node will refuse to run if its signal input is connected to a non-signal (data/return) pin.
- **Blue Circle Pins — Data / Snapshots**: Pass values, `$var` references, Space/Struct pointers, or Container types (`var_out`, `return_out`, `in_a`, `in_b`, `arg_0..N`, `space_in`, `type_in`).

### Smart Wiring Productivity
- **Wire Splice on Drop**: Drag a compatible node directly onto an existing wire and drop it to automatically splice the node inline (hold `Shift` while dropping to skip splicing, or toggle in **Edit -> Wire Splice on Drop**).
- **Drag Wire to Empty Space**: Drag a wire off any pin and release it on blank canvas to open Search — selecting a node automatically wires it!
- **Keyboard Wiring**: Press **`Shift + W/A/S/D`** to select an output pin, **`Alt + Arrow Keys`** to draw a wire with a movable keyboard cursor, and release on an input pin (or press **`Space`** mid-wire to cancel / delete).

---

## 5. Running, Pausing & Debugging Graphs

- **Strict Pre-Flight Linter (`✓ Lint` or Project -> Validate Graph)**: Before execution begins, Flow++ checks broken wires, pin-kind mismatches (`signal` vs `data`), missing `Start`/`End` paths, missing `@code`/`@sfunc`/`@struct` definitions, and prints actionable hints with clickable `[nodeId]` links in the Console Dock. Click any `[nodeId]` pill to center the camera on that exact node.
- **Start (`▶`) — 3-Phase Execution**:
  1. **Phase 1 — Reverse Path Check**: Walks backward along signal wires from `End` to `Start` to confirm your graph has a valid execution route.
  2. **Phase 2 — Non-Signal Setup Pass**: Automatically initializes standalone nodes without signal inputs (`Include`, `Create Var`, `Create Array` / `Vector` / `Matrix`, `Code Node`, `Function Init`, `Graph Function`).
  3. **Phase 3 — Execution & Checkpointing**: Fires `Start` signal(s) and displays live runtime value badges on output pins (highlighting `prev -> current` diffs in green). If any node fails mid-run, execution halts cleanly, highlights the error node, checkpoints every active thread's last working edge, and lets you resume via **Forward** after fixing the problem.
- **Surgical Run (`▶|` beside Start)**: Select any node on the canvas and click **Surgical Run** to re-compile only dirty blocks and execute starting directly from that node.
- **Auto-Layout (`⊞ Layout` / Edit -> Auto-Layout Canvas)**: Automatically arranges graph nodes topologically from left to right without overlapping wires.
- **Live `.flow` Sync (`update` / `updated`)**: External editors or AI agents can modify `.flow` files on disk freely while line 1 reads `updated`, then place `update` on line 1 when finished to trigger an instant hot-reload inside the IDE.

---

## 6. Variables, Spaces, Containers & Structs

### Variable Lifecycle & Safety
Flow++ separates creating and updating variables to avoid silent bugs:
- **`Create Var`**: Setup node (no signal pins). Declares a typed variable (`int`, `float`, `double`, `string`, `char`, `bool`, `array`, `vector`, `matrix`, or a defined `Struct`) inside `Global` or a named `LocalSpace`.
- **`Use Var`**: Mid-flow signal node. Updates or reads an **existing** variable (errors if it does not exist yet). Connect a snapshot pin to `var_in` or type a literal value.
- **`Delete Var`**: Mid-flow signal node that deletes a variable from its space.

### Spaces, `ScopeId` & Priority
- **`Global`** is shared across the Coding workspace.
- **`LocalSpace`** isolates variables inside a named scope (wire its `Addr` output to `space_in`, or type its name).
- **Scope Safety (`S:number`)**: A node with `ScopeId = 2` can inspect scopes up to `2`, prioritizing the highest allowed scope down to `1`, unless you provide an explicit **Space / Struct priority list** (e.g. `LocalA, LocalB`). If you lock a variable in a space card, writes from outside are blocked safely.

### Arrays, Vectors, Matrices & Instance Type Chaining
- **`Create Array` / `Create Vector` / `Create Matrix`**:
  - Vectors support dynamic growth via the **`Push Back`** node anywhere in the flow.
  - Matrices render an interactive **2D Heatmap Grid**: edit cells inline, use quick fill buttons (`0`, `I`, `1..N`, `Rnd`), drag to pan large grids without scrollbars, or click **⛶** for an expanded modal view.
- **`type_in` Pin (Instance Type Chaining)**:
  - Next to the element type field on `Create Array`, `Create Vector`, and `Create Matrix` sits a **`type_in`** data pin.
  - Instead of picking nested combinations manually from a long menu, simply wire another container's output (`Vector` -> `type_in`, or `Use Struct` -> `type_in`)!
  - Example: Creating a `Vector<int>` and wiring its `Vec` pin into a second `Create Vector`'s `type_in` pin automatically configures the second vector as `vector<vector<int>>`. Chaining a third creates 3D nested vectors!

### Structs (`Struct` & `Use Struct`)
- **`Struct`**: A pure template node (no signal pins, no Compile button). Add named typed fields using `+ Field`.
- **`Use Struct`**: Instantiates a named copy of a Parent `Struct` (e.g. `p1` from `Player`) inside a host space.
  - Access fields in C++ nodes with dot syntax: `$p1.hp = 100;` or `return $p1.speed;`.
  - Pass a `Use Struct` output pin (`Struct`) directly into **`Function Call`** `space_in` to execute a function using that struct instance as its local space!

---

## 7. Logic & Loops (`If / Else`, `For`, `While`)

- **`If / Else`**: Evaluated only when triggered by its `Exec` signal pin. Supports `==`, `!=`, `<`, `>`, `<=`, `>=`, `&&`, `||`. Wire its `If` or `Else` outputs (chain multiple `If / Else` nodes off `Else` for `else if`).
- **`For Loop`**: Loops a variable (`i`) from `Start` while condition holds with `Step`, emitting `Body` sequentially per iteration, then `Done`.
- **`While Loop`**: Re-evaluates `$vars` and connected data pins on every step, emitting `Body` while true (guarded by `MaxIter`), then `Done`.

---

## 8. Multi-Threading (`Thread Fork`, `Merge`, `Wait Idle`)

- **`Thread Fork`**: Takes 1 incoming signal and launches N parallel lanes (`thread_0` ... `thread_N-1`) under the same cycle ID so graphs are portable regardless of CPU core count.
- **`Merge`**: Combines `2..32` incoming signal pins into 1 outgoing signal (`All` barrier waits for all wired branches; `Any` forwards on the first signal to arrive).
- **`Wait Idle`**: Waits asynchronously until all currently running worker nodes finish (without blocking worker threads), then triggers the next step.
- **`End`**: Stops the active cycle and halts all parallel branches cleanly.

---

## 9. Writing C++ Code & Visual Graph Functions

| Node | Best Use Case | Key Features |
| :--- | :--- | :--- |
| **Include** | Header groups | Store headers like `cmath, vector` under a name (e.g. `mathgrp`) and import them in other nodes using `$mathgrp`. |
| **Function Init** | Reusable C++ function | Define `FName`, `FGroup`, `RType`, `Import`, optional Priority, and C++ body using `$var` access and plain `return ...;`. Compiled live via JIT. |
| **Code Node** | Multi-function C++ module | Full C++ with `#include`, `constexpr`, classes/structs, and functions. Click **Compile** (or double-click title bar to rename). Call functions anywhere via `!funcName(args)` or `Function Call`. |
| **Inline Code** | Live notebook snippet | Signal-driven C++ block supporting `$var`, `!func()`, `space_in`, and `return`. |
| **Graph Function** | Visual subgraph function | A resizable area containing `Entry` (parameters) and `End` (return values). Drop nodes or press `Enter` while selected to add nodes inside, use `Area Local Var` for stack locals, click **Compile**, and invoke via **Graph Function Call**. |

All code editors support **`Alt + F`** (fullscreen IDE mode) and **`Ctrl + F`** (in-editor Find & Replace).

---

## 10. Cross-Workspace Calls & GPU (OpenCL) Acceleration

### Multi-Workspace & Portals
- Use **File -> New Workshop** or the **`+`** tab button to organize large programs across tabs inside the **Workspace Explorer**.
- **`Send Signal`**: Creates a paired `Get Signal` and `End Signal` in another Coding workspace, transfers execution there, and returns the result automatically.

### GPU Dimension (OpenCL)
Switch the top bar to **GPU** (green theme) and choose any available OpenCL CPU/GPU device from the device picker:
- **`GPU Create Var` / `GPU Create Array` / `GPU Create Vector` / `GPU Create Matrix` / `GPU Buffer`**: Live in shared `GPU` memory and are accessible from both GPU kernels and Coding nodes.
- **`Send Dimension`**: Bridges a Coding `main` workspace to the `GPU` `main` workspace (`Get Dimension` / `End Dimension` auto-paired).
- **`GPU Dispatch Grid`**: Launches downstream GPU nodes across `N` OpenCL work-items (`get_global_id(0)`).
- **`GpuMatMul` & Strict GPU Diagnostics**: Available in **App Function** (e.g. `GpuMatMul(store, matA, matB)`). Logs CPU-to-OpenCL buffer casts and H2D/D2H/kernel telemetry in the console, and fails explicitly on mismatched matrix dimensions by default (opt-in legacy auto-resize is toggleable in **Project -> Properties -> Runtime & GPU**).

---

## 11. Project Properties & Standalone `.exe` Compilation

### Project Properties (**Project -> Properties**)
- **SmartFunction Includes**: Add headers or scan an entire project directory for `.h` / `.a` files.
- **Built-In Libraries (App Function)**: Add headers like `cmath`. Flow++ parses their AST via `libclang` into `Base.json` and only JIT-compiles individual library functions on first execution.
- **Runtime & GPU**: Toggle **Pause Standalone EXE on Exit (`_getch()`)** (`pauseOnExit`) and **Legacy GPU MatMul Auto-Resize**, or run **Project -> Toolchain Health Check** to inspect CEF, LLVM JIT, `libclang`, OpenCL devices, and C++20 compilers.

### Escape Hatch Preview (`C++`) & Standalone Build (`⚙ Compile Run`)
- Click **`C++`** on the workspace bar (or **Project -> View Generated C++ / OpenCL**) to inspect and copy generated C++20 standalone source and OpenCL C99 kernels side-by-side.
- Clicking **Compile Run** translates your active graph into standalone C++20 (`#include`s, Globals & `Lc<Space>_<Var>` locals, zero-division/modulo parity checks, `MatMul` dimension checks, forward declarations, `int main()` with optional `getch()` pause, and function bodies) and compiles it with `-O3` optimization into a native executable.
- For CLI / CI automation, `Flow++.exe` supports `--health`, `--validate <dir>`, `--compile <dir> [--no-pause]`, and `--run <dir> [--assert "<text>"] [--json]`.

---

## 12. Complete Keyboard Shortcuts Reference

| Shortcut | Action |
| :--- | :--- |
| `Space` | Open Search Palette (or delete active/selected wire) |
| `Arrow Keys` | Snap selection to nearest node along that axis (centers view) |
| `Ctrl + W / A / S / D` | Pan canvas camera smoothly |
| `Ctrl + Arrow Keys` | Move selected node cleanly |
| `Shift + Arrow Keys` | Navigate between input fields inside selected node |
| `Enter` | Focus first input, step to next input, or open Search after last input (when a `Graph Function` Area is selected, inserts node inside it) |
| `Shift + W / A / S / D` | Cycle active output pin on selected node |
| `Alt + W / A / S / D` | Cycle existing wires on active output pin |
| `Alt + Arrow Keys` | Start or detach a wire using keyboard cursor; snap onto input pins |
| `Ctrl + Space` | Delete selected node and all connected wires |
| `Escape` | Exit input focus / cancel keyboard wire |
| `Ctrl + Shift + S` | Save current workshop |
| `Ctrl + O` | Open project / workshop |
| `Alt + F` / `Ctrl + F` | Toggle code node Fullscreen / Find inside editor |
| `Ctrl + =` / `Ctrl + -` / `Ctrl + 0` | Zoom in / Zoom out / Reset zoom |
