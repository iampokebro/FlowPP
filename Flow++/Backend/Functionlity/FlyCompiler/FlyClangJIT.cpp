#define _CRT_SECURE_NO_WARNINGS
#define FLY_CLANG_JIT_EXPORTS
#include "FlyClangJIT.h"

#ifdef FLOW_LLVM_NO_ZLIB_STATIC
#include <cstdint>
// Fallback definitions when prebuilt LLVM static archives omit third-party zlib/zstd static libs.
extern "C" {
    unsigned long crc32(unsigned long crc, const unsigned char* buf, unsigned int len) {
        if (!buf) return 0UL;
        uint32_t c = static_cast<uint32_t>(crc) ^ 0xFFFFFFFFu;
        for (unsigned int i = 0; i < len; ++i) {
            c ^= buf[i];
            for (int b = 0; b < 8; ++b) {
                c = (c >> 1) ^ (0xEDB88320u & (~(c & 1u) + 1u));
            }
        }
        return static_cast<unsigned long>(c ^ 0xFFFFFFFFu);
    }
    unsigned long compressBound(unsigned long sourceLen) { return sourceLen + (sourceLen >> 12) + (sourceLen >> 14) + 11; }
    int compress2(unsigned char*, unsigned long*, const unsigned char*, unsigned long, int) { return -4; /* Z_MEM_ERROR */ }
    int uncompress(unsigned char*, unsigned long*, const unsigned char*, unsigned long) { return -4; }

    struct ZSTD_CCtx_s;
    ZSTD_CCtx_s* ZSTD_createCCtx(void) { return nullptr; }
    size_t ZSTD_freeCCtx(ZSTD_CCtx_s*) { return 0; }
    size_t ZSTD_CCtx_setParameter(ZSTD_CCtx_s*, int, int) { return static_cast<size_t>(-1); }
    unsigned int ZSTD_isError(size_t code) { return code == static_cast<size_t>(-1) ? 1u : 0u; }
    size_t ZSTD_compressBound(size_t srcSize) { return srcSize + (srcSize >> 8) + 64; }
    size_t ZSTD_compress2(ZSTD_CCtx_s*, void*, size_t, const void*, size_t) { return static_cast<size_t>(-1); }
    size_t ZSTD_decompress(void*, size_t, const void*, size_t) { return static_cast<size_t>(-1); }
    const char* ZSTD_getErrorName(size_t) { return "zstd unavailable"; }
}
#endif

#include "clang/Basic/Diagnostic.h"
#include "clang/Basic/DiagnosticIDs.h"
#include "clang/Basic/DiagnosticOptions.h"
#include "clang/CodeGen/CodeGenAction.h"
#include "clang/Driver/CreateInvocationFromArgs.h"
#include "clang/Frontend/CompilerInstance.h"
#include "clang/Frontend/CompilerInvocation.h"
#include "clang/Frontend/FrontendOptions.h"
#include "clang/Lex/PreprocessorOptions.h"

#include "llvm/ExecutionEngine/Orc/AbsoluteSymbols.h"
#include "llvm/ExecutionEngine/Orc/ExecutionUtils.h"
#include "llvm/ExecutionEngine/Orc/LLJIT.h"
#include "llvm/ExecutionEngine/Orc/ThreadSafeModule.h"
#include "llvm/IR/LLVMContext.h"
#include "llvm/IR/Module.h"
#include "llvm/Support/MemoryBuffer.h"
#include "llvm/Support/Path.h"
#include "llvm/Support/TargetSelect.h"
#include "llvm/Support/VirtualFileSystem.h"
#include "llvm/Support/raw_ostream.h"

#include <algorithm>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <memory>
#include <mutex>
#include <string>
#include <typeinfo>
#include <unordered_set>
#include <vector>

#if defined(_WIN32)
#ifndef NOMINMAX
#define NOMINMAX
#endif
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#endif

namespace {

void writeError(char* errBuf, size_t errBufSize, const std::string& msg) {
    if (!errBuf || errBufSize == 0) return;
    size_t n = (msg.size() < errBufSize - 1) ? msg.size() : (errBufSize - 1);
    std::memcpy(errBuf, msg.data(), n);
    errBuf[n] = '\0';
}

void ensureNativeTargetInitialized() {
    static std::once_flag flag;
    std::call_once(flag, []() {
        llvm::InitializeNativeTarget();
        llvm::InitializeNativeTargetAsmPrinter();
        llvm::InitializeNativeTargetAsmParser();
    });
}

struct FlyJitContext {
    std::unique_ptr<llvm::orc::LLJIT> jit;
    std::string resourceDir;
    std::vector<std::string> systemIncludeDirs;
    std::vector<std::string> userIncludeDirs;
    std::unordered_set<std::string> loadedLibraries;
    std::mutex mtx;
};

#if defined(_WIN32)
std::filesystem::path getCurrentModuleDir() {
    HMODULE hm = nullptr;
    if (GetModuleHandleExA(
            GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT,
            reinterpret_cast<LPCSTR>(&getCurrentModuleDir), &hm) && hm) {
        char buf[MAX_PATH] = {};
        DWORD len = GetModuleFileNameA(hm, buf, MAX_PATH);
        if (len > 0 && len < MAX_PATH) {
            return std::filesystem::path(buf).parent_path();
        }
    }
    return {};
}

std::vector<std::string> discoverWindowsSystemIncludes() {
    namespace fs = std::filesystem;
    std::vector<std::string> dirs;
    std::error_code ec;

    // 0. Check for bundled portable sysroot headers next to FlyClangJIT.dll or cwd
    std::vector<fs::path> baseDirs;
    if (fs::path modDir = getCurrentModuleDir(); !modDir.empty()) {
        baseDirs.push_back(modDir);
    }
    if (fs::path cwd = fs::current_path(ec); !cwd.empty()) {
        baseDirs.push_back(cwd);
    }
    for (const auto& base : baseDirs) {
        const fs::path bundledIncludes[] = {
            base / "appData" / "Backend" / "Sysroot" / "include",
            base / "sysroot" / "include"
        };
        for (const auto& inc : bundledIncludes) {
            if (fs::exists(inc / "cstdint", ec)) {
                dirs.push_back(inc.generic_string());
            }
        }
        if (!dirs.empty()) return dirs;
    }

    // 1. Respect INCLUDE env var if already configured
    if (const char* incEnv = std::getenv("INCLUDE"); incEnv && incEnv[0] != '\0') {
        std::string envStr(incEnv);
        size_t pos = 0;
        while (pos < envStr.size()) {
            size_t next = envStr.find(';', pos);
            std::string entry = (next == std::string::npos) ? envStr.substr(pos) : envStr.substr(pos, next - pos);
            if (!entry.empty() && fs::exists(entry, ec)) {
                dirs.push_back(entry);
            }
            if (next == std::string::npos) break;
            pos = next + 1;
        }
        if (!dirs.empty()) return dirs;
    }

    // 2. Auto-discover latest Visual Studio MSVC STL headers
    const fs::path vsRoots[] = {
        "C:/Program Files/Microsoft Visual Studio",
        "C:/Program Files (x86)/Microsoft Visual Studio"
    };
    fs::path bestMsvcInclude;
    std::string bestMsvcVer;
    for (const auto& vsRoot : vsRoots) {
        if (!fs::is_directory(vsRoot, ec)) continue;
        for (const auto& yearDir : fs::directory_iterator(vsRoot, ec)) {
            if (!yearDir.is_directory(ec)) continue;
            for (const auto& edDir : fs::directory_iterator(yearDir.path(), ec)) {
                fs::path msvcRoot = edDir.path() / "VC" / "Tools" / "MSVC";
                if (!fs::is_directory(msvcRoot, ec)) continue;
                for (const auto& verDir : fs::directory_iterator(msvcRoot, ec)) {
                    fs::path inc = verDir.path() / "include";
                    if (fs::exists(inc / "cstdint", ec)) {
                        std::string ver = verDir.path().filename().string();
                        if (ver > bestMsvcVer) {
                            bestMsvcVer = ver;
                            bestMsvcInclude = inc;
                        }
                    }
                }
            }
        }
    }
    if (!bestMsvcInclude.empty()) {
        dirs.push_back(bestMsvcInclude.generic_string());
    }

    // 3. Auto-discover latest Windows 10/11 Kits UCRT/UM/Shared headers
    fs::path kitsRoot = "C:/Program Files (x86)/Windows Kits/10/Include";
    fs::path bestKitDir;
    std::string bestKitVer;
    if (fs::is_directory(kitsRoot, ec)) {
        for (const auto& verDir : fs::directory_iterator(kitsRoot, ec)) {
            if (fs::exists(verDir.path() / "ucrt" / "string.h", ec)) {
                std::string ver = verDir.path().filename().string();
                if (ver > bestKitVer) {
                    bestKitVer = ver;
                    bestKitDir = verDir.path();
                }
            }
        }
    }
    if (!bestKitDir.empty()) {
        for (const char* sub : { "ucrt", "um", "shared" }) {
            fs::path p = bestKitDir / sub;
            if (fs::is_directory(p, ec)) {
                dirs.push_back(p.generic_string());
            }
        }
    }

    // 4. Add MinGW / MSYS2 include roots as fallback when MSVC/Kits are absent
    if (dirs.empty()) {
        const fs::path mingwRoots[] = {
            "C:/msys64/ucrt64/include",
            "C:/msys64/mingw64/include",
            "C:/mingw64/include",
            "C:/MinGW/include"
        };
        for (const auto& mg : mingwRoots) {
            if (fs::is_directory(mg, ec)) {
                dirs.push_back(mg.generic_string());
            }
        }
    }

    return dirs;
}
#endif

} // namespace

extern "C" {

FLY_JIT_API FlyJitHandle FlyJit_Create(const char* resourceDir, char* errBuf, size_t errBufSize) {
    ensureNativeTargetInitialized();

    auto jitExp = llvm::orc::LLJITBuilder().create();
    if (!jitExp) {
        writeError(errBuf, errBufSize, llvm::toString(jitExp.takeError()));
        return nullptr;
    }

    auto ctx = std::make_unique<FlyJitContext>();
    ctx->jit = std::move(*jitExp);
    ctx->jit->getExecutionSession().setErrorReporter([](llvm::Error err) {
        llvm::consumeError(std::move(err));
    });
    if (resourceDir && resourceDir[0] != '\0') {
        ctx->resourceDir = resourceDir;
    }
#if defined(_WIN32)
    ctx->systemIncludeDirs = discoverWindowsSystemIncludes();
#endif

#if defined(_WIN32)
    static auto* s_ucrt = LoadLibraryA("ucrtbase.dll");
    using MallocFn = void*(*)(size_t);
    using FreeFn = void(*)(void*);
    using AlignedMallocFn = void*(*)(size_t, size_t);
    using AlignedFreeFn = void(*)(void*);
    static auto s_mallocFn = reinterpret_cast<MallocFn>(s_ucrt ? GetProcAddress(s_ucrt, "malloc") : nullptr);
    static auto s_freeFn = reinterpret_cast<FreeFn>(s_ucrt ? GetProcAddress(s_ucrt, "free") : nullptr);
    static auto s_alignedMallocFn = reinterpret_cast<AlignedMallocFn>(s_ucrt ? GetProcAddress(s_ucrt, "_aligned_malloc") : nullptr);
    static auto s_alignedFreeFn = reinterpret_cast<AlignedFreeFn>(s_ucrt ? GetProcAddress(s_ucrt, "_aligned_free") : nullptr);
    auto jitNew = +[](size_t sz) -> void* {
        if (s_mallocFn) return s_mallocFn(sz ? sz : 1);
        return ::operator new(sz);
    };
    auto jitDel = +[](void* p) noexcept -> void {
        if (!p) return;
        if (s_freeFn) { s_freeFn(p); return; }
        ::operator delete(p);
    };
    auto jitDelSz = +[](void* p, size_t) noexcept -> void {
        if (!p) return;
        if (s_freeFn) { s_freeFn(p); return; }
        ::operator delete(p);
    };
    auto jitNewAlign = +[](size_t sz, size_t align) -> void* {
        if (s_alignedMallocFn) return s_alignedMallocFn(sz ? sz : 1, align < sizeof(void*) ? sizeof(void*) : align);
        if (s_mallocFn) return s_mallocFn(sz ? sz : 1);
        return ::operator new(sz);
    };
    auto jitDelAlign = +[](void* p, size_t) noexcept -> void {
        if (!p) return;
        if (s_alignedFreeFn) { s_alignedFreeFn(p); return; }
        if (s_freeFn) { s_freeFn(p); return; }
        ::operator delete(p);
    };
    auto jitDelAlignSz = +[](void* p, size_t, size_t) noexcept -> void {
        if (!p) return;
        if (s_alignedFreeFn) { s_alignedFreeFn(p); return; }
        if (s_freeFn) { s_freeFn(p); return; }
        ::operator delete(p);
    };

    llvm::orc::SymbolMap runtimeSyms;
    auto& es = ctx->jit->getExecutionSession();
    auto addSym = [&](const char* name, void* addr) {
        runtimeSyms[es.intern(name)] = llvm::orc::ExecutorSymbolDef(
            llvm::orc::ExecutorAddr::fromPtr(addr),
            llvm::JITSymbolFlags::Exported
        );
    };
    // Route all JIT C++ heap allocations to ucrtbase.dll so they match msvcp140.dll and avoid msvcrt.dll mismatch
    addSym("??2@YAPEAX_K@Z", reinterpret_cast<void*>(jitNew));
    addSym("??_U@YAPEAX_K@Z", reinterpret_cast<void*>(jitNew));
    addSym("??2@YAPEAX_KAEBUnothrow_t@std@@@Z", reinterpret_cast<void*>(jitNew));
    addSym("??_U@YAPEAX_KAEBUnothrow_t@std@@@Z", reinterpret_cast<void*>(jitNew));
    addSym("??3@YAXPEAX@Z", reinterpret_cast<void*>(jitDel));
    addSym("??3@YAXPEAX_K@Z", reinterpret_cast<void*>(jitDelSz));
    addSym("??_V@YAXPEAX@Z", reinterpret_cast<void*>(jitDel));
    addSym("??_V@YAXPEAX_K@Z", reinterpret_cast<void*>(jitDelSz));
    addSym("??3@YAXPEAXAEBUnothrow_t@std@@@Z", reinterpret_cast<void*>(jitDel));
    addSym("??_V@YAXPEAXAEBUnothrow_t@std@@@Z", reinterpret_cast<void*>(jitDel));
    addSym("??2@YAPEAX_KW4align_val_t@std@@@Z", reinterpret_cast<void*>(jitNewAlign));
    addSym("??_U@YAPEAX_KW4align_val_t@std@@@Z", reinterpret_cast<void*>(jitNewAlign));
    addSym("??3@YAXPEAXW4align_val_t@std@@@Z", reinterpret_cast<void*>(jitDelAlign));
    addSym("??3@YAXPEAX_KW4align_val_t@std@@@Z", reinterpret_cast<void*>(jitDelAlignSz));
    addSym("??_V@YAXPEAXW4align_val_t@std@@@Z", reinterpret_cast<void*>(jitDelAlign));
    addSym("??_V@YAXPEAX_KW4align_val_t@std@@@Z", reinterpret_cast<void*>(jitDelAlignSz));
    addSym("??_7type_info@@6B@", *reinterpret_cast<void* const*>(&typeid(int)));
    if (auto err = ctx->jit->getMainJITDylib().define(llvm::orc::absoluteSymbols(std::move(runtimeSyms)))) {
        llvm::consumeError(std::move(err));
    }

    // Expose standard Windows CRT/STL DLLs before GetForCurrentProcess so ucrtbase takes precedence over msvcrt.dll
    for (const char* dll : { "ucrtbase.dll", "vcruntime140.dll", "vcruntime140_1.dll", "msvcp140.dll", "kernel32.dll" }) {
        if (auto gen = llvm::orc::DynamicLibrarySearchGenerator::Load(
                dll, ctx->jit->getDataLayout().getGlobalPrefix())) {
            ctx->jit->getMainJITDylib().addGenerator(std::move(*gen));
        } else {
            llvm::consumeError(gen.takeError());
        }
    }
#endif

    // Allow JIT code to resolve host symbols (e.g. Flow++ helpers) after explicit CRT/STL DLLs
    auto genExp = llvm::orc::DynamicLibrarySearchGenerator::GetForCurrentProcess(
        ctx->jit->getDataLayout().getGlobalPrefix()
    );
    if (!genExp) {
        writeError(errBuf, errBufSize, llvm::toString(genExp.takeError()));
        return nullptr;
    }
    ctx->jit->getMainJITDylib().addGenerator(std::move(*genExp));

    writeError(errBuf, errBufSize, "");
    return ctx.release();
}

FLY_JIT_API void FlyJit_Destroy(FlyJitHandle handle) {
    if (!handle) return;
    delete static_cast<FlyJitContext*>(handle);
}

FLY_JIT_API void FlyJit_SetIncludeDirs(FlyJitHandle handle, const char* dirsJoined) {
    if (!handle) return;
    auto* ctx = static_cast<FlyJitContext*>(handle);
    std::lock_guard<std::mutex> lock(ctx->mtx);
    ctx->userIncludeDirs.clear();
    if (!dirsJoined || dirsJoined[0] == '\0') return;

    std::string raw(dirsJoined);
    for (size_t i = 0; i < raw.size();) {
        size_t next = raw.find('|', i);
        std::string entry = (next == std::string::npos) ? raw.substr(i) : raw.substr(i, next - i);
        if (!entry.empty()) {
            ctx->userIncludeDirs.push_back(entry);
        }
        if (next == std::string::npos) break;
        i = next + 1;
    }
}

FLY_JIT_API int FlyJit_AddLibraryFile(FlyJitHandle handle, const char* libPath, char* errBuf, size_t errBufSize) {
    if (!handle || !libPath || libPath[0] == '\0') {
        writeError(errBuf, errBufSize, "Invalid library path");
        return 0;
    }
    auto* ctx = static_cast<FlyJitContext*>(handle);
    std::lock_guard<std::mutex> lock(ctx->mtx);
    std::string pathStr(libPath);
    if (!ctx->loadedLibraries.insert(pathStr).second) {
        return 1;
    }

    std::string ext = std::filesystem::path(pathStr).extension().string();
    std::transform(ext.begin(), ext.end(), ext.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
    if (ext == ".dll" || ext == ".so" || ext == ".dylib") {
        auto genExp = llvm::orc::DynamicLibrarySearchGenerator::Load(
            pathStr.c_str(), ctx->jit->getDataLayout().getGlobalPrefix());
        if (!genExp) {
            writeError(errBuf, errBufSize, llvm::toString(genExp.takeError()));
            return 0;
        }
        ctx->jit->getMainJITDylib().addGenerator(std::move(*genExp));
        return 1;
    }

    auto genExp = llvm::orc::StaticLibraryDefinitionGenerator::Load(
        ctx->jit->getObjLinkingLayer(), pathStr.c_str());
    if (!genExp) {
        writeError(errBuf, errBufSize, llvm::toString(genExp.takeError()));
        return 0;
    }
    ctx->jit->getMainJITDylib().addGenerator(std::move(*genExp));
    return 1;
}

class SilentBufferDiagConsumer : public clang::DiagnosticConsumer {
public:
    explicit SilentBufferDiagConsumer(std::string& out) : m_out(out) {}
    void HandleDiagnostic(clang::DiagnosticsEngine::Level diagLevel, const clang::Diagnostic& info) override {
        DiagnosticConsumer::HandleDiagnostic(diagLevel, info);
        if (diagLevel < clang::DiagnosticsEngine::Error) return;
        llvm::SmallString<256> msg;
        info.FormatDiagnostic(msg);
        if (!msg.empty()) {
            m_out.append(msg.data(), msg.size());
            m_out.push_back('\n');
        }
    }
private:
    std::string& m_out;
};

static llvm::orc::JITDylib* compileUnitIntoDylib(
    FlyJitContext* ctx,
    const char* unitId,
    const char* code,
    char* errBuf,
    size_t errBufSize
) {
    std::string diagOutput;

    clang::DiagnosticOptions diagOpts;
    diagOpts.IgnoreWarnings = true;
    auto* diagConsumer = new SilentBufferDiagConsumer(diagOutput);
    llvm::IntrusiveRefCntPtr<clang::DiagnosticIDs> diagID(new clang::DiagnosticIDs());
    llvm::IntrusiveRefCntPtr<clang::DiagnosticsEngine> diags(
        new clang::DiagnosticsEngine(diagID, diagOpts, diagConsumer, true)
    );
    diags->setIgnoreAllWarnings(true);

    auto realFS = llvm::vfs::getRealFileSystem();
    llvm::SmallString<256> virtPath;
    if (auto cwd = realFS->getCurrentWorkingDirectory()) {
        virtPath = *cwd;
    }
    llvm::sys::path::append(virtPath, "__fly_jit_unit__.cpp");
    const std::string virtualFile(virtPath.begin(), virtPath.end());

    std::vector<const char*> args;
    args.push_back("clang++");
    args.push_back("-std=c++23");
    args.push_back("-w");
    args.push_back("-O2");
    args.push_back("-DFLOW_SMART_FUNC_DLL");
#if defined(_WIN32)
    args.push_back("-fms-runtime-lib=dll");
#endif
    args.push_back("-fsyntax-only");
    if (!ctx->resourceDir.empty()) {
        args.push_back("-resource-dir");
        args.push_back(ctx->resourceDir.c_str());
    }
    for (const auto& uDir : ctx->userIncludeDirs) {
        args.push_back("-I");
        args.push_back(uDir.c_str());
    }
    for (const auto& incDir : ctx->systemIncludeDirs) {
        args.push_back("-isystem");
        args.push_back(incDir.c_str());
    }
    args.push_back(virtualFile.c_str());

    // Overlay in-memory source buffer so clang::createInvocation and CompilerInstance need no temp file on disk
    auto memFS = llvm::makeIntrusiveRefCnt<llvm::vfs::InMemoryFileSystem>();
    memFS->addFile(virtualFile, 0, llvm::MemoryBuffer::getMemBufferCopy(code, virtualFile));
    auto overlayFS = llvm::makeIntrusiveRefCnt<llvm::vfs::OverlayFileSystem>(realFS);
    overlayFS->pushOverlay(memFS);

    clang::CreateInvocationOptions invOpts;
    invOpts.Diags = diags;
    invOpts.VFS = overlayFS;

    std::unique_ptr<clang::CompilerInvocation> inv = clang::createInvocation(args, invOpts);
    if (!inv) {
        writeError(errBuf, errBufSize, diagOutput.empty() ? "Failed to create Clang invocation" : diagOutput);
        return nullptr;
    }

    clang::CompilerInstance ci(std::shared_ptr<clang::CompilerInvocation>(std::move(inv)));
    ci.setDiagnostics(diags.get());
    ci.setVirtualFileSystem(overlayFS);
    ci.createFileManager();
    ci.createSourceManager();

    auto llvmCtx = std::make_unique<llvm::LLVMContext>();
    clang::EmitLLVMOnlyAction action(llvmCtx.get());
    if (!ci.ExecuteAction(action)) {
        writeError(errBuf, errBufSize, diagOutput.empty() ? "Clang compilation failed" : diagOutput);
        return nullptr;
    }

    std::unique_ptr<llvm::Module> mod = action.takeModule();
    if (!mod) {
        writeError(errBuf, errBufSize, diagOutput.empty() ? "Clang produced no LLVM module" : diagOutput);
        return nullptr;
    }

    std::string jdName = std::string("fly_fn_") + ((unitId && unitId[0]) ? unitId : "unit");
    if (auto* existingJD = ctx->jit->getJITDylibByName(jdName)) {
        if (auto err = ctx->jit->getExecutionSession().removeJITDylib(*existingJD)) {
            writeError(errBuf, errBufSize, llvm::toString(std::move(err)));
            return nullptr;
        }
    }

    auto jdExp = ctx->jit->createJITDylib(jdName);
    if (!jdExp) {
        writeError(errBuf, errBufSize, llvm::toString(jdExp.takeError()));
        return nullptr;
    }
    llvm::orc::JITDylib& jd = *jdExp;

    // Search MainJITDylib (runtimeSyms + ucrtbase/msvcp140) BEFORE ProcessSymbols so msvcrt.dll cannot shadow new/delete/CRT
    llvm::orc::JITDylibSearchOrder order;
    order.push_back({ &ctx->jit->getMainJITDylib(), llvm::orc::JITDylibLookupFlags::MatchExportedSymbolsOnly });
    for (const auto& entry : ctx->jit->defaultLinkOrder()) {
        if (entry.first != &ctx->jit->getMainJITDylib()) {
            order.push_back(entry);
        }
    }
    jd.setLinkOrder(std::move(order), true);

    llvm::orc::ThreadSafeContext tsCtx(std::move(llvmCtx));
    llvm::orc::ThreadSafeModule tsm(std::move(mod), tsCtx);
    if (auto err = ctx->jit->addIRModule(jd, std::move(tsm))) {
        writeError(errBuf, errBufSize, llvm::toString(std::move(err)));
        return nullptr;
    }

    writeError(errBuf, errBufSize, "");
    return &jd;
}

FLY_JIT_API int FlyJit_CompileUnit(
    FlyJitHandle handle,
    const char* unitId,
    const char* code,
    char* errBuf,
    size_t errBufSize
) {
    if (!handle || !unitId || !code) {
        writeError(errBuf, errBufSize, "Invalid arguments to FlyJit_CompileUnit");
        return 0;
    }
    auto* ctx = static_cast<FlyJitContext*>(handle);
    std::lock_guard<std::mutex> lock(ctx->mtx);
    return compileUnitIntoDylib(ctx, unitId, code, errBuf, errBufSize) ? 1 : 0;
}

FLY_JIT_API void* FlyJit_LookupSymbol(
    FlyJitHandle handle,
    const char* unitId,
    const char* symbolName,
    char* errBuf,
    size_t errBufSize
) {
    if (!handle || !unitId || !symbolName) {
        writeError(errBuf, errBufSize, "Invalid arguments to FlyJit_LookupSymbol");
        return nullptr;
    }
    auto* ctx = static_cast<FlyJitContext*>(handle);
    std::lock_guard<std::mutex> lock(ctx->mtx);
    std::string jdName = std::string("fly_fn_") + unitId;
    auto* jd = ctx->jit->getJITDylibByName(jdName);
    if (!jd) {
        writeError(errBuf, errBufSize, "JITDylib not found: " + jdName);
        return nullptr;
    }
    auto symExp = ctx->jit->lookup(*jd, symbolName);
    if (!symExp) {
        writeError(errBuf, errBufSize, llvm::toString(symExp.takeError()));
        return nullptr;
    }
    writeError(errBuf, errBufSize, "");
    return symExp->toPtr<void*>();
}

FLY_JIT_API void* FlyJit_CompileAndLookup(
    FlyJitHandle handle,
    const char* unitId,
    const char* code,
    const char* symbolName,
    char* errBuf,
    size_t errBufSize
) {
    if (!handle || !code || !symbolName) {
        writeError(errBuf, errBufSize, "Invalid arguments to FlyJit_CompileAndLookup");
        return nullptr;
    }

    auto* ctx = static_cast<FlyJitContext*>(handle);
    std::lock_guard<std::mutex> lock(ctx->mtx);

    const char* effectiveUnit = (unitId && unitId[0]) ? unitId : symbolName;
    auto* jd = compileUnitIntoDylib(ctx, effectiveUnit, code, errBuf, errBufSize);
    if (!jd) return nullptr;

    auto symExp = ctx->jit->lookup(*jd, symbolName);
    if (!symExp) {
        writeError(errBuf, errBufSize, llvm::toString(symExp.takeError()));
        return nullptr;
    }

    writeError(errBuf, errBufSize, "");
    return symExp->toPtr<void*>();
}

} // extern "C"
