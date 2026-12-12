# Flow++

> **Copyright © 2026 Himanshu Prem Singh Mahar (`IAMPOKEBRO`). All rights reserved.**

**Flow++** is a visual C++ and OpenCL programming environment built for **fast prototyping**. Connect execution signals and data snapshots on an infinite canvas, compile C++23 code live in-process via **LLVM/Clang JIT**, offload parallel kernels to **OpenCL** CPU/GPU devices, and export standalone `-O3` native executables.

Built with a native **C++ / Chromium Embedded Framework (CEF)** backend (`Flow++.exe`, `FlyClangJIT.dll`, `libclang`, OpenCL runtime) paired with an HTML/CSS/JS node workspace.

---

## Documentation Guides

<<<<<<< HEAD
- **For Users (Beginner to Intermediate):**  
  - [Flow++ User Guide (PDF)](docs/Flow++_User_Guide.pdf) | [Markdown](docs/Flow++_User_Guide.md)  
  *Covers modes, keyboard/mouse controls, Search sections, signal vs snapshot wiring, multi-threading, structs, arrays/vectors/matrices, inline C++, Graph Functions, GPU acceleration, and standalone builds.*
- **For AI Agents & Tooling Developers:**  
  - [Flow++ AI Technical Reference (PDF)](docs/Flow++_AI_Technical_Reference.pdf) | [Markdown](docs/Flow++_AI_Technical_Reference.md)  
  *Covers workspace filesystem layout, 3-file `.flow` syntax (`definitions.flow`, `graph.flow`, `layout.flow`), node/pin schemas, `app://func` endpoints, runtime execution, and the standalone `-O3` C++ compiler pipeline.*
=======
### Live C++23 Compilation & JIT Execution
- **Code Node (`Code Node`)**: Write full C++ modules with manual `#include`s, `constexpr`, structs/classes, and free functions, JIT-compiled to custom namespaces and callable across nodes with `!func(...)`.
- **Function Initializer (`Function`)**: Author reusable SmartFunctions with `#include` / `$group` macro imports, module priority ordering, and scope access controls.
- **Inline Code (`Inline Code`)**: Signal-triggered live C++ snippets returning typed value snapshots mid-flow.
- **On-Demand Header AST Loading (`libclang`)**: Index C/C++ headers (e.g., `cmath`) into `Base.json` and lazily JIT-compile library functions only when executed.

### Visual Graph Execution, Multi-Threading & Debugging
  1. **Non-Signal Declaration Pass**: Automatically declares/compiles `Include`, `Create Var`, `Code Node`, and `Function` initializers into backend managers.
  2. **Start Execution**: Drives multi-core `Start` lanes and `Thread Fork` branches through `Wait Idle` barriers to `End`.
- **Multi-Thread Error Checkpointing & Forward Resume**: Halts execution on any node error, checkpoints every active thread's last working wire, and resumes from those exact edges via **Forward** without re-executing earlier nodes.
- **Variable & Scope Safety**: Enforces numeric `ScopeId` visibility boundaries, explicit space priority resolution lists, variable read-only locking, strict `Create Var` / `Use Var` / `Delete Var` separation, and signal-only wire validation.

### Modern Node IDE Workflow
- **4-Category Search Palette (`Space` / `←` `→`)**: Organized into **Main**, **Codes**, **Call**, and **App Function**, with isolated per-category recents.
- **Wire Splice on Drop**: Drag a node onto any compatible signal or data wire to splice it inline (hold `Shift` to bypass, or toggle in **Edit**).
- **Drag Wire to Search**: Drop any wire onto blank canvas space to open Search and auto-connect the newly added node.
- **Integrated IDE Editor & Console**: Syntax-highlighted code editor (`Alt+F` fullscreen, `Ctrl+F` find/replace), resizable bottom console dock, and Project Properties modal.

### Workspace Save & Load (`.flow` 3-File Format)
- **Structured `.flow` Format**: Saves projects cleanly into `definitions.flow`, `graph.flow`, and `layout.flow` for both human inspection and AI tooling.
- **Debug & Release Modes**: Save/load directly via the `Cache/Workspace` folder in **Debug Mode** (with optional auto-load on startup), or pick folders via the native OS Explorer in **Release Mode** with shared root metadata in `flowpp_projects.json`.
>>>>>>> 4cd680a85c64c55bd152b1e19404c516d4a3596a

---

## Core Highlights

- **Release Launcher & Debug Mode**: Compact project launcher (`+ New Project`, `Open Project`, and `Delete` with confirmation) for organized disk projects, plus instant **Debug Cache Mode** for rapid experimentation.
- **Live C++23 Coding Nodes**: Author standalone modules (`Code Node` callable via `!func()`), SmartFunctions (`Function Init` / `Function Call`), `Inline Code` cells, reusable header `$group`s (`Include`), and visual `Graph Function` subgraphs.
- **Scoped Variables, Containers & Structs**: Strict `Create Var` / `Use Var` / `Delete Var` lifecycle, `LocalSpace` & `ScopeId` visibility safety, `Struct` / `Use Struct` (`$obj.field`), `Array`, growable `Vector` (`Push Back`), interactive **2D Matrix Grid**, and `type_in` instance-based container chaining.
- **Multi-Threading & Synchronized Flow**: `Start`, `Thread Fork`, `Merge` (`All` / `Any`), `Wait Idle`, `If / Else`, `For Loop`, `While Loop`, `End`, plus multi-thread error checkpointing & **Forward** resume.
- **Coding & GPU Dimensions + Cross-Workspace Portals**: Toggle between CPU C++ (**Coding**) and OpenCL C99 (**GPU**) dimensions, bridge workspaces via `Send Signal` / `Send Dimension`, and run `GpuMatMul` with automatic size matching at runtime.
- **Standalone `-O3` Compiler (`Compile Run`)**: Translates your graph into clean standalone C++20 (includes, forward declarations, uninitialized Globals & `Lc<Space>_<Var>` locals, `int main()` with default variable initializations + graph execution, `assert` checks, and function bodies) and compiles/launches a native executable.

---

## Quick Controls

| Input | Action |
| :--- | :--- |
| `Space` | Open Search Palette (drag wires to empty canvas to add & auto-link, or drop node onto wire to splice) |
| `Arrow Keys` | Jump selection to nearest node on that axis |
| `Ctrl + W/A/S/D` / `Ctrl + Arrows` | Pan camera / Move selected node |
| `Shift + W/A/S/D` + `Alt + Arrows` | Select output pin & wire nodes entirely from the keyboard |
| `Ctrl + Space` | Delete selected node |
| `Alt + F` / `Ctrl + F` | Toggle fullscreen IDE editor / Find inside code node |
| `Ctrl + Shift + S` / `Ctrl + O` | Save / Open project |

*(See [docs/Flow++_User_Guide.pdf](docs/Flow++_User_Guide.pdf) for the full shortcut and workflow guide.)*

---

## Setup & Building from Source (Windows)

### Prerequisites
- **Visual Studio** (C++23 / `ClangCL` toolset, `x64`)
- **LLVM / `libclang` (C++23+)** headers, libraries, and runtime DLLs
- **Chromium Embedded Framework (CEF)** built with Visual Studio (`../cef/build`)

### Setup Steps
1. **Install LLVM / `libclang`**  
   Download a `libclang` / LLVM release supporting C++23+ and copy all internal contents into:
   ```text
   Flow++/LLVM_DIR/
   ```
   Add the `libclang` `bin` directory to your Windows `PATH` (or place `libclang.dll` beside `Flow++.exe`).

2. **Install CEF (`CEF_ROOT` & `lib`)**  
   - Copy CEF `include/` headers into `Flow++/CEF_ROOT/`
   - Copy `libcef.lib` and `libcef_dll_wrapper.lib` into `Flow++/lib/` (and `Flow++/lib/Release/` for Release)
   - Copy all CEF runtime binaries (`libcef.dll`, `chrome_elf.dll`, `icudtl.dat`, `resources.pak`, `v8_context_snapshot.bin`, `locales/`, etc.) into your executable output folder (`x64/Debug/`, `x64/Release/`, or `dist/`).

3. **Verify Runtime Folders (`appData` & `cef_cache`)**  
   - Ensure `appData/` (`Frontend/`, `Backend/`, `Externals/`) is copied alongside `Flow++.exe`.
   - Create `Flow++/cef_cache/` when running from source.

4. **Build & Run**  
   Open `Flow++.slnx` in Visual Studio, choose **Debug | x64** or **Release | x64**, and build.

---

## Packaging a Windows Installer (`.msi`)

Flow++ uses **WiX Toolset v5** (`wix.exe`) with [flow++ Beta 1.wxs](flow++%20Beta%201.wxs), which bundles everything inside `dist/`:

1. **Stage Release Files in `dist/`**  
   Build **Release | x64** and make sure `dist/` contains the latest `Flow++.exe`, `FlyClangJIT.dll`, `libclang.dll`, CEF runtime binaries (`libcef.dll`, `chrome_elf.dll`, `icudtl.dat`, `resources.pak`, `v8_context_snapshot.bin`, `locales/`, etc.), `clang/`, `Special/`, and synced `appData/`.

2. **Build the `.msi` with WiX**  
   Install WiX if needed (`dotnet tool install --global wix`), then run from the repository root:
   ```powershell
   wix build "flow++ Beta 1.wxs" -arch x64 -o "Flow++ Beta 1.0.msi"
   ```
   *(Bump `Version="..."` in `flow++ Beta 1.wxs` for new releases while keeping `UpgradeCode` unchanged so upgrades replace older versions automatically.)*

   
Use Of Compile Button Native C++ Speed
<img width="1576" height="823" alt="Screenshot 2026-12-12 095426" src="https://github.com/user-attachments/assets/c4cab654-a0d3-44fe-a441-1b21b1eede6d" />

Use of Run Button Fast Prototyping(like Python and Jupiter Notebook)
<img width="1597" height="702" alt="Screenshot 2026-12-12 095447" src="https://github.com/user-attachments/assets/5bcd3dfa-b3b7-4030-851f-7d54caf66562" />
