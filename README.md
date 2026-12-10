# Flow++

> **Copyright © 2026 Himanshu Prem Singh Mahar (`IAMPOKEBRO`). All rights reserved.**

**Flow++** is a visual C++ programming environment and fast-prototyping IDE that blends a node-graph workflow with live **Clang/LLVM ORC JIT** execution and notebook-style code cells.  
It pairs a native **C++ / Chromium Embedded Framework (CEF)** backend (`Flow++.exe`, `FlyClangJIT.dll`, `libclang`) with a responsive HTML/CSS/JavaScript graph workspace.

---

## Key Features

### Live C++23 Compilation & JIT Execution
- **Code Node (`Code Node`)**: Write full C++ modules with manual `#include`s, `constexpr`, structs/classes, and free functions, JIT-compiled to custom namespaces and callable across nodes with `!func(...)`.
- **Function Initializer (`Function`)**: Author reusable SmartFunctions with `#include` / `$group` macro imports, module priority ordering, and scope access controls.
- **Inline Code (`Inline Code`)**: Signal-triggered live C++ snippets returning typed value snapshots mid-flow.
- **On-Demand Header AST Loading (`libclang`)**: Index C/C++ headers (e.g., `cmath`) into `Base.json` and lazily JIT-compile library functions only when executed.

### Visual Graph Execution, Multi-Threading & Debugging
- **3-Phase Start Pipeline**:
  1. **Reverse Graph Validation**: Walks backward from `End` to `Start` over signal wires to verify a valid execution path.
  2. **Non-Signal Declaration Pass**: Automatically declares/compiles `Include`, `Create Var`, `Code Node`, and `Function` initializers into backend managers.
  3. **Start Execution**: Drives multi-core `Start` lanes and `Thread Fork` branches through `Wait Idle` barriers to `End`.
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

---

## Architecture Overview

| Component | Role |
| :--- | :--- |
| **`Flow++.exe`** (`Flow++/main.cpp`, CEF host) | Native frameless window, custom `app://` scheme/query router, file dialogs, and process host |
| **`FlyClangJIT.dll` + `libclang.dll`** | C++23 AST indexing and runtime LLVM ORC JIT compilation |
| **`Flow++/Backend/`** | `DataManager`, `HandlerMasterFunction`, `HandlerMasterVar`, `HandlerSmartFunction`, and `.flow` workspace serialization |
| **`appData/Frontend/`** | HTML/CSS/ES-Module node canvas, wire engine, execution orchestrator, and docked console |

---

## Building & Running from Source (Windows / Visual Studio)

### Prerequisites
- **Visual Studio** with C++23 / `ClangCL` toolset (`x64`)
- **LLVM / Clang (C++23+)** prebuilt headers and libraries
- **Chromium Embedded Framework (CEF)** built with Visual Studio

### Setup Steps
1. **Install LLVM / `libclang`**  
   Download a `libclang` / LLVM release supporting C++23+ and copy its contents into:
   ```text
   Flow++/LLVM_DIR/
   ```
   Ensure the LLVM/`libclang` `bin` directory is on your Windows `PATH` (or place `libclang.dll` alongside the executable).

2. **Install CEF (`CEF_ROOT` & `lib`)**  
   Build CEF in Visual Studio (`../cef/build`) and place the files as follows:
   - Copy CEF headers (`include/`, etc.) into `Flow++/CEF_ROOT/`
   - Copy `libcef.lib` and `libcef_dll_wrapper.lib` into `Flow++/lib/` (and `Flow++/lib/Release/` for Release builds)
   - Copy all CEF runtime redistributables (`libcef.dll`, `chrome_elf.dll`, `icudtl.dat`, `resources.pak`, `v8_context_snapshot.bin`, `locales/`, etc.) into your executable output directory (e.g., `x64/Debug/`, `x64/Release/`, or `dist/`).

3. **Copy `appData` & Verify Cache Folder**  
   Ensure `appData/` (containing `Frontend/`, `Backend/`, and `Externals/`) sits next to `Flow++.exe`.  
   If running from the repository development directory, keep `Flow++/cef_cache/` available (runtime cache/state is also stored in `%LOCALAPPDATA%\Flow++`).

4. **Build in Visual Studio**  
   Open `Flow++.vcxproj`, select **Debug | x64** or **Release | x64**, and build.

---

## Screenshots

<img width="1421" height="843" alt="Screenshot 2026-10-17 104737" src="https://github.com/user-attachments/assets/041aa847-3741-48d5-a0ce-32deff2ff9e5" />
<img width="1917" height="1015" alt="Screenshot 2026-12-07 010338" src="https://github.com/user-attachments/assets/4487a7ae-1933-4889-893a-738af8d9a50b" />
<img width="867" height="475" alt="Screenshot 2026-11-29 115646" src="https://github.com/user-attachments/assets/5feb9079-d52e-4246-87e3-f2dbb3ed63cc" />
<img width="777" height="497" alt="Screenshot 2026-12-07 010346" src="https://github.com/user-attachments/assets/32adbfe1-16dd-41a9-91b3-2bc1b9987e3c" />
