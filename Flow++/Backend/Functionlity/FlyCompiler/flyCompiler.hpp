#pragma once

#define _CRT_SECURE_NO_WARNINGS

#include <atomic>
#include <filesystem>
#include <iostream>
#include <string>
#include <vector>

#if defined(_WIN32)
  #ifndef NOMINMAX
    #define NOMINMAX
  #endif
  #include <windows.h>
#else
  #include <dlfcn.h>
#endif

#include "../ManagerBase/ManagerBase.h"
#include "../ManagerVariable/ManagerVariable.h"
#include "../../PlatformPaths.h"
#include "FlyClangJIT.h"

extern std::string DllFolder;

struct FlyCompiler {
private:
    inline static std::atomic<int> s_compilationCounter{ 0 };

    using CreateFn = FlyJitHandle(*)(const char*, char*, size_t);
    using DestroyFn = void(*)(FlyJitHandle);
    using SetIncludesFn = void(*)(FlyJitHandle, const char*);
    using AddLibFileFn = int(*)(FlyJitHandle, const char*, char*, size_t);
    using CompileFn = void*(*)(FlyJitHandle, const char*, const char*, const char*, char*, size_t);
    using CompileUnitFn = int(*)(FlyJitHandle, const char*, const char*, char*, size_t);
    using LookupSymFn = void*(*)(FlyJitHandle, const char*, const char*, char*, size_t);

#if defined(_WIN32)
    HMODULE m_jitModule = nullptr;
#else
    void* m_jitModule = nullptr;
#endif
    FlyJitHandle m_jitHandle = nullptr;
    CreateFn m_createFn = nullptr;
    DestroyFn m_destroyFn = nullptr;
    SetIncludesFn m_setIncludesFn = nullptr;
    AddLibFileFn m_addLibFileFn = nullptr;
    CompileFn m_compileFn = nullptr;
    CompileUnitFn m_compileUnitFn = nullptr;
    LookupSymFn m_lookupSymFn = nullptr;
    std::vector<std::string> m_userIncludeDirs;
    std::vector<std::string> m_userLibraryFiles;
    std::string m_lastError;

    static std::string resolveResourceDir() {
        namespace fs = std::filesystem;
        std::error_code ec;
        const fs::path exeDir = flow_paths::getExecutableDir();
        const fs::path appDir = flow_paths::getAppDataDir();
        const fs::path clangBases[] = {
            exeDir / "clang",
            appDir / "Backend" / "clang",
            exeDir / "LLVM_DIR" / "lib" / "clang",
            fs::current_path() / "LLVM_DIR" / "lib" / "clang",
            fs::current_path() / ".." / ".." / "Flow++" / "LLVM_DIR" / "lib" / "clang",
            fs::path(__FILE__).parent_path().parent_path().parent_path().parent_path() / "LLVM_DIR" / "lib" / "clang"
        };
        for (const auto& clangBase : clangBases) {
            if (!fs::exists(clangBase, ec) || !fs::is_directory(clangBase, ec)) continue;
            for (const auto& entry : fs::directory_iterator(clangBase, ec)) {
                if (entry.is_directory(ec)) {
                    return fs::weakly_canonical(entry.path(), ec).generic_string();
                }
            }
        }
        return "";
    }

    static std::string resolveJitLibraryPath() {
        namespace fs = std::filesystem;
#if defined(_WIN32)
        const char* libName = "FlyClangJIT.dll";
#elif defined(__APPLE__)
        const char* libName = "libFlyClangJIT.dylib";
#else
        const char* libName = "libFlyClangJIT.so";
#endif
        std::error_code ec;
        const fs::path exeDir = flow_paths::getExecutableDir();
        const fs::path candidates[] = {
            exeDir / libName,
            fs::current_path() / libName,
            fs::current_path() / "x64" / "Debug" / libName,
            fs::current_path() / "x64" / "Release" / libName,
            exeDir / ".." / ".." / "x64" / "Debug" / libName,
            fs::path(__FILE__).parent_path().parent_path().parent_path().parent_path() / ".." / "x64" / "Debug" / libName
        };
        for (const auto& cand : candidates) {
            if (fs::exists(cand, ec)) {
                return fs::weakly_canonical(cand, ec).string();
            }
        }
        return libName;
    }

    bool ensureJitInitialized() {
        if (m_jitHandle && m_compileFn) return true;

        if (!m_jitModule) {
            std::string libPath = resolveJitLibraryPath();
#if defined(_WIN32)
            m_jitModule = LoadLibraryA(libPath.c_str());
            if (!m_jitModule) {
                std::cerr << "Failed to load " << libPath << " (Error: " << GetLastError() << ")\n";
                return false;
            }
            m_createFn = reinterpret_cast<CreateFn>(GetProcAddress(m_jitModule, "FlyJit_Create"));
            m_destroyFn = reinterpret_cast<DestroyFn>(GetProcAddress(m_jitModule, "FlyJit_Destroy"));
            m_setIncludesFn = reinterpret_cast<SetIncludesFn>(GetProcAddress(m_jitModule, "FlyJit_SetIncludeDirs"));
            m_addLibFileFn = reinterpret_cast<AddLibFileFn>(GetProcAddress(m_jitModule, "FlyJit_AddLibraryFile"));
            m_compileFn = reinterpret_cast<CompileFn>(GetProcAddress(m_jitModule, "FlyJit_CompileAndLookup"));
            m_compileUnitFn = reinterpret_cast<CompileUnitFn>(GetProcAddress(m_jitModule, "FlyJit_CompileUnit"));
            m_lookupSymFn = reinterpret_cast<LookupSymFn>(GetProcAddress(m_jitModule, "FlyJit_LookupSymbol"));
#else
            m_jitModule = dlopen(libPath.c_str(), RTLD_NOW | RTLD_LOCAL);
            if (!m_jitModule) {
                std::cerr << "Failed to load " << libPath << ": " << (dlerror() ? dlerror() : "unknown") << "\n";
                return false;
            }
            m_createFn = reinterpret_cast<CreateFn>(dlsym(m_jitModule, "FlyJit_Create"));
            m_destroyFn = reinterpret_cast<DestroyFn>(dlsym(m_jitModule, "FlyJit_Destroy"));
            m_setIncludesFn = reinterpret_cast<SetIncludesFn>(dlsym(m_jitModule, "FlyJit_SetIncludeDirs"));
            m_addLibFileFn = reinterpret_cast<AddLibFileFn>(dlsym(m_jitModule, "FlyJit_AddLibraryFile"));
            m_compileFn = reinterpret_cast<CompileFn>(dlsym(m_jitModule, "FlyJit_CompileAndLookup"));
            m_compileUnitFn = reinterpret_cast<CompileUnitFn>(dlsym(m_jitModule, "FlyJit_CompileUnit"));
            m_lookupSymFn = reinterpret_cast<LookupSymFn>(dlsym(m_jitModule, "FlyJit_LookupSymbol"));
#endif
            if (!m_createFn || !m_destroyFn || !m_compileFn) {
                std::cerr << "Missing FlyClangJIT symbols inside " << libPath << "\n";
                return false;
            }
        }

        std::string resDir = resolveResourceDir();
        char errBuf[2048] = {};
        m_jitHandle = m_createFn(resDir.empty() ? nullptr : resDir.c_str(), errBuf, sizeof(errBuf));
        if (!m_jitHandle) {
            m_lastError = errBuf;
            std::cerr << "FlyJit_Create failed: " << errBuf << "\n";
            return false;
        }
        applyUserIncludeDirs();
        applyUserLibraryFiles();
        return true;
    }

    void applyUserIncludeDirs() {
        if (!m_jitHandle || !m_setIncludesFn) return;
        std::string joined;
        for (size_t i = 0; i < m_userIncludeDirs.size(); ++i) {
            if (i > 0) joined += "|";
            joined += m_userIncludeDirs[i];
        }
        m_setIncludesFn(m_jitHandle, joined.c_str());
    }

    void applyUserLibraryFiles() {
        if (!m_jitHandle || !m_addLibFileFn) return;
        for (const auto& lib : m_userLibraryFiles) {
            char errBuf[512] = {};
            if (!m_addLibFileFn(m_jitHandle, lib.c_str(), errBuf, sizeof(errBuf))) {
                std::cerr << "FlyClangJIT library load skipped (" << lib << "): " << errBuf << "\n";
            }
        }
    }

public:
    ~FlyCompiler() {
        // Defer OS DLL unload at process exit so JIT-registered CRT/LLVM callbacks stay valid until process teardown completes.
        if (m_jitHandle && m_destroyFn) {
            m_destroyFn(m_jitHandle);
            m_jitHandle = nullptr;
        }
    }

    void setIncludeDirs(const std::vector<std::string>& dirs) {
        m_userIncludeDirs = dirs;
        applyUserIncludeDirs();
    }

    void setLibraryFiles(const std::vector<std::string>& libs) {
        m_userLibraryFiles = libs;
        applyUserLibraryFiles();
    }

    const std::string& getLastError() const { return m_lastError; }

    void* compileRawSymbol(const std::string& unitId, const std::string& sourceCode, const std::string& symbolName) {
        if (!ensureJitInitialized()) return nullptr;
        char errBuf[4096] = {};
        void* symAddr = m_compileFn(
            m_jitHandle,
            unitId.c_str(),
            sourceCode.c_str(),
            symbolName.c_str(),
            errBuf,
            sizeof(errBuf)
        );
        m_lastError = symAddr ? "" : errBuf;
        return symAddr;
    }

    bool compileUnitAndLookupMany(
        const std::string& unitId,
        const std::string& sourceCode,
        const std::vector<std::string>& symbolNames,
        std::vector<void*>& outAddrs
    ) {
        outAddrs.clear();
        if (!ensureJitInitialized()) return false;
        if (!m_compileUnitFn || !m_lookupSymFn) {
            m_lastError = "FlyClangJIT batch symbols unavailable";
            return false;
        }
        char errBuf[4096] = {};
        if (!m_compileUnitFn(m_jitHandle, unitId.c_str(), sourceCode.c_str(), errBuf, sizeof(errBuf))) {
            m_lastError = errBuf;
            return false;
        }
        outAddrs.reserve(symbolNames.size());
        for (const auto& sym : symbolNames) {
            char symErr[512] = {};
            void* addr = m_lookupSymFn(m_jitHandle, unitId.c_str(), sym.c_str(), symErr, sizeof(symErr));
            outAddrs.push_back(addr);
        }
        m_lastError.clear();
        return true;
    }

    bool compileFunction(ManagerBase& MB, std::string& FnName, std::string& GroupName, std::string& sourceCode, const std::string& exportSymbol = "") {
        using fn = void(*)(ManagerVariableBridge* Local, ManagerVariableBridge* Global);

        ++s_compilationCounter;
        const std::string& sym = exportSymbol.empty() ? FnName : exportSymbol;
        void* symAddr = compileRawSymbol(sym, sourceCode, sym);
        if (!symAddr) {
            std::cerr << "In-process Clang/LLVM JIT compilation failed for " << FnName << ":\n"
                      << m_lastError << "\n";
            return false;
        }

        fn Func = reinterpret_cast<fn>(symAddr);
        MB.Register(FnName, Func);
        return true;
    }
};
