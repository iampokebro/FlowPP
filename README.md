# Flow++

> **Copyright © 2026 Himanshu Prem Singh Mahar (`IAMPOKEBRO`). All rights reserved.**

**Flow++** is a visual C++ and OpenCL programming environment built for **fast prototyping**. Connect execution signals and data snapshots on an infinite canvas, compile C++23 code live in-process via **LLVM/Clang JIT**, offload parallel kernels to **OpenCL** CPU/GPU devices, and export standalone `-O3` native executables.

Built with a native **C++23 + RmlUi (DirectX 11 + DirectWrite GPU)** desktop interface (`Flow++.exe`, `FlyClangJIT.dll`, `libclang`, OpenCL runtime) paired with declarative `.rml`/`.rcss` chrome and a hardware-accelerated custom node canvas (`<flowcanvas>`).

---

## Documentation Guides

- **For Users (Beginner to Intermediate):**  
  - [Flow++ User Guide (PDF)](docs/Flow++_User_Guide.pdf) | [Markdown](docs/Flow++_User_Guide.md)  
  *Covers modes, keyboard/mouse controls, Search sections, signal vs snapshot wiring, multi-threading, structs, arrays/vectors/matrices, inline C++, Graph Functions, GPU acceleration, live overlays, surgical run, and standalone builds.*
- **For AI Agents & Tooling Developers:**  
  - [Flow++ AI Technical Reference (PDF)](docs/Flow++_AI_Technical_Reference.pdf) | [Markdown](docs/Flow++_AI_Technical_Reference.md)  
  *Covers workspace filesystem layout, 3-file `.flow` syntax (`definitions.flow`, `graph.flow`, `layout.flow`), top-of-file `update`/`updated` live-sync handshake, simplified unquoted JSON attributes, strict pre-execution validation, `app://func` endpoints, `flow` CLI shortcuts (`h`, `ctx`, `v`, `b`, `r`, `vr`, `build/run from here/laststop to end`, `apply`), headless flags (`--validate`, `--run`, `--compile`, `--health`), and the standalone `-O3` C++ compiler pipeline.*

---

## Core Highlights

- **Release Launcher & Debug Mode**: Compact project launcher (`+ New Project`, `Open Project`, and `Delete` with confirmation) for organized disk projects, plus instant **Debug Cache Mode** for rapid experimentation.
- **Live C++23 Compilation & JIT Execution**: Author standalone modules (`Code Node` callable via `!func()`), reusable SmartFunctions (`Function Init` / `Function Call`), `Inline Code` snippets, header `$group`s (`Include`), visual `Graph Function` subgraphs, and on-demand `libclang` AST header indexing (`Base.json`).
- **Scoped Variables, Containers & Structs**: Strict `Create Var` / `Use Var` / `Delete Var` lifecycle, `LocalSpace` & numeric `ScopeId` visibility safety, read-only locking, `Struct` / `Use Struct` (`$obj.field`), `Array`, growable `Vector` (`Push Back`), interactive **2D Matrix Grid**, and `type_in` instance-based container chaining.
- **Multi-Threading, Checkpointing & Telemetry**: `Start`, `Thread Fork`, `Merge` (`All` / `Any`), `Wait Idle`, `If / Else`, `For Loop`, `While Loop`, `End`, multi-thread error checkpointing & **Forward** resume, plus concurrency timing telemetry.
- **Coding & GPU Dimensions + Cross-Workspace Portals**: Toggle between CPU C++ (**Coding**) and OpenCL C99 (**GPU**) dimensions, bridge workspaces via `Send Signal` / `Send Dimension`, run `GpuMatMul` with strict dimension verification & H2D/D2H telemetry, and inspect OpenCL buffer staging logs.
- **IDE Developer Velocity**:
  - **Pre-Execution Graph Linter & Auto-Layout (`✓ Lint` / `⊞ Layout`)**: Catches broken wires, pin-kind mismatches, missing references, or missing `Start`/`End` before execution, and auto-arranges DAG layouts when `layout.flow` is omitted or overlapping.
  - **Surgical Run & Live Pin Overlays**: Re-compile only dirty modules and execute directly from a selected node; inspect live runtime value badges (`prev -> current`) on output pins and click `[nodeId]` links in Console Dock to jump straight to errors.
  - **C++20 / OpenCL Escape Hatch (`C++`)**: Inspect, copy, and export the exact generated C++20 standalone source and OpenCL C99 kernels side-by-side.
  - **Live `.flow` External Sync (`update` / `updated`)**: AI agents or external editors can modify `.flow` files freely while line 1 reads `updated`, then write `update` on line 1 once complete so Flow++ hot-reloads the workshop cleanly and resets line 1 to `updated`.
- **Standalone `-O3` Compiler, `flow` Shortcuts & Headless CLI**: Translates graphs into standalone C++20 with zero-division/modulo parity checks and configurable exit pause (`pauseOnExit=false` / `--no-pause`), plus Git/CMake-style **`flow` CLI shortcuts** (`flow h`, `flow ctx`, `flow v`, `flow b`, `flow r`, `flow vr`, `flow build from here to end`, `flow run laststop to end`, `flow apply "<code>"`) and `Flow++.exe --health`, `--validate`, `--compile`, and `--run [--assert ...] [--json]` for CI and automated agents.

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
- **Visual Studio** (C++23 / `ClangCL` toolset, `x64`, Windows 10/11 SDK for DirectX 11, DirectWrite, and WIC)
- **LLVM / `libclang` (C++23+)** headers, libraries, and runtime DLLs
- **RmlUi** (minimal runtime/build subset vendored in `Flow++/ThirdParty/RmlUi/` with static libs in `Flow++/lib/Debug/` & `Flow++/lib/Release/`, zero external FreeType/CEF DLLs)

### Setup Steps
1. **Install LLVM / `libclang`**  
   Download a `libclang` / LLVM release supporting C++23+ and copy all internal contents into:
   ```text
   Flow++/LLVM_DIR/
   ```
   Add the `libclang` `bin` directory to your Windows `PATH` (or place `libclang.dll` beside `Flow++.exe`).

2. **Verify Vendored RmlUi Static Libraries**  
   `Flow++/ThirdParty/RmlUi/` and prebuilt `Flow++/lib/{Debug,Release}/rmlui.lib` + `rmlui_debugger.lib` are already included in the repository. If you ever rebuild them cleanly with CMake + Ninja (using `RMLUI_FONT_ENGINE=none`, `RMLUI_SAMPLES=OFF`, `BUILD_SHARED_LIBS=OFF`), output them into `Flow++/lib/{Debug,Release}/`.

3. **Verify Runtime Folders (`appData`)**  
   - Ensure `appData/` (`RmlUI/`, `Backend/`, `Externals/`) is copied alongside `Flow++.exe`.

4. **Build & Run**  
   Open `Flow++.slnx` in Visual Studio, choose **Debug | x64** or **Release | x64**, and build.

---

## Packaging Separate Windows (`.msi`) & Linux Release Bundles

Windows and Linux artifacts are output into separate directories (`releases/windows/` and `releases/linux/`).

### Windows Installer (`releases/windows/Flow++-1.2-Windows-x64.msi`)

Flow++ uses **WiX Toolset v5** (`wix.exe`) with [flow++.wxs](flow++.wxs) and custom branding assets (`Flow++/Flow++.ico`, `wix/banner.bmp`, `wix/dialog.bmp`, `wix/License.rtf`). The per-machine wizard installs Flow++ into Program Files (or a custom directory), creates optional Start Menu & Desktop shortcuts, and **registers System Environment Variables (`PATH` + `FLOWPP_HOME`) directly from setup** so `flow` and `Flow++.exe` work globally in any terminal.

To minimize installer download size, `flow++.wxs` uses **high LZX CAB compression (`CompressionLevel="high"`)** and excludes non-x86 Clang target headers (`arm_*`, `riscv*`, `hexagon*`, `altivec*`, etc.), fuzzer/sanitizer/ROCm `.lib`s, and legacy `appData/Frontend/` files from the installer payload.

1. **Stage Release Files in `dist/`**  
   Build **Release | x64** (`Flow++.slnx`), copy `Flow++/x64/Release/Flow++.exe` to `dist/Flow++.exe`, and ensure `dist/` contains synced `appData/RmlUI/`, `appData/Backend/`, `appData/Externals/`, `flow.cmd`, `FlyClangJIT.dll`, `libclang.dll`, `d3dcompiler_47.dll`, `clang/`, and license files (`LICENSE`, `THIRD_PARTY_LICENSES.md`, `RmlUi-LICENSE.txt`).

2. **Build the `.msi` with WiX**  
   Install .NET 8 SDK (`winget install Microsoft.DotNet.SDK.8`), WiX Toolset v5, and its UI extension if needed:
   ```powershell
   dotnet tool install --global wix --version 5.0.2
   wix extension add -g WixToolset.UI.wixext/5.0.2
   ```
   Then run from the repository root:
   ```powershell
   New-Item -ItemType Directory -Force releases\windows | Out-Null
   wix build "flow++.wxs" -arch x64 -ext WixToolset.UI.wixext -o "releases\windows\Flow++-1.2-Windows-x64.msi"
   ```
   *(Bump `Version="..."` in `flow++.wxs` for new releases while keeping `UpgradeCode` unchanged so upgrades replace older versions cleanly.)*

### Linux Headless CLI & JIT Package (`releases/linux/`)

On Linux (`Ubuntu 24.04` / WSL / Debian with `cmake`, `clang`, `llvm-dev`, `libclang-dev`), [packaging/linux/build-linux.sh](packaging/linux/build-linux.sh) compiles stripped Release binaries (`Flow++`, `libFlyClangJIT.so`), bundles slim `appData` + the `flow` launcher + [packaging/linux/install.sh](packaging/linux/install.sh) (which registers `/etc/profile.d/flowpp.sh` for `FLOWPP_HOME` & `PATH` and symlinks `/usr/local/bin/flow`), and writes `releases/linux/Flow++-1.2-Linux-x64.tar.gz` (plus `.tar.xz` when available):

```bash
chmod +x packaging/linux/*.sh packaging/linux/flow
./packaging/linux/build-linux.sh
```

A lightweight Linux source bundle (`releases/linux/Flow++-1.2-Linux-Source.tar.gz`) is also generated without Windows `.lib`/`.exe`/`.dll` binaries for fast download, and [.github/workflows/build-releases.yml](.github/workflows/build-releases.yml) builds both Windows and Linux packages automatically in CI.

---

## Licensing & Third-Party Notices

Flow++ is licensed under the **MIT License** ([LICENSE](LICENSE)).

- **RmlUi (`Flow++/ThirdParty/RmlUi/`)**: A minimal runtime/build subset of **RmlUi** (C++ HTML/CSS UI engine: `Core`, `Debugger`, CMake scripts, and native Win32 DX11/GL2 + X11 GL2 backends; excluding samples, unit tests, and unused scripting/SVG plugins) is vendored under the **MIT License** ([Flow++/ThirdParty/RmlUi/LICENSE.txt](Flow++/ThirdParty/RmlUi/LICENSE.txt)).
- **Embedded Components**: `robin_hood` and `itlib` (MIT License) inside `RmlUi/Core/Containers/`, and `'Courier Prime Code'` fonts (SIL Open Font License 1.1) inside `RmlUi/Source/Debugger/`. Full third-party texts are documented in [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).

   
Use Of Compile Button Native C++ Speed
<img width="1576" height="823" alt="Screenshot 2026-12-12 095426" src="https://github.com/user-attachments/assets/c4cab654-a0d3-44fe-a441-1b21b1eede6d" />

Use of Run Button Fast Prototyping(like Python and Jupiter Notebook)
<img width="1597" height="702" alt="Screenshot 2026-12-12 095447" src="https://github.com/user-attachments/assets/5bcd3dfa-b3b7-4030-851f-7d54caf66562" />
