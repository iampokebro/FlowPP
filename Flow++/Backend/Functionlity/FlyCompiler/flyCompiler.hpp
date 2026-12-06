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
    using CompileFn = void*(*)(FlyJitHandle, const char*, const char*, const char*, char*, size_t);

#if defined(_WIN32)
    HMODULE m_jitModule = nullptr;
#else
    void* m_jitModule = nullptr;
#endif
    FlyJitHandle m_jitHandle = nullptr;
    CreateFn m_createFn = nullptr;
    DestroyFn m_destroyFn = nullptr;
    CompileFn m_compileFn = nullptr;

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
            m_compileFn = reinterpret_cast<CompileFn>(GetProcAddress(m_jitModule, "FlyJit_CompileAndLookup"));
#else
            m_jitModule = dlopen(libPath.c_str(), RTLD_NOW | RTLD_LOCAL);
            if (!m_jitModule) {
                std::cerr << "Failed to load " << libPath << ": " << (dlerror() ? dlerror() : "unknown") << "\n";
                return false;
            }
            m_createFn = reinterpret_cast<CreateFn>(dlsym(m_jitModule, "FlyJit_Create"));
            m_destroyFn = reinterpret_cast<DestroyFn>(dlsym(m_jitModule, "FlyJit_Destroy"));
            m_compileFn = reinterpret_cast<CompileFn>(dlsym(m_jitModule, "FlyJit_CompileAndLookup"));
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
            std::cerr << "FlyJit_Create failed: " << errBuf << "\n";
            return false;
        }
        return true;
    }

public:
    ~FlyCompiler() {
        if (m_jitHandle && m_destroyFn) {
            m_destroyFn(m_jitHandle);
            m_jitHandle = nullptr;
        }
#if defined(_WIN32)
        if (m_jitModule) {
            FreeLibrary(m_jitModule);
            m_jitModule = nullptr;
        }
#else
        if (m_jitModule) {
            dlclose(m_jitModule);
            m_jitModule = nullptr;
        }
#endif
    }

    bool compileFunction(ManagerBase& MB, std::string& FnName, std::string& GroupName, std::string& sourceCode) {
        using fn = void(*)(ManagerVariableBridge* Local, ManagerVariableBridge* Global);

        if (!ensureJitInitialized()) {
            return false;
        }

        std::cout << sourceCode << "\n";

        ++s_compilationCounter;
        std::string unitId = FnName;
        char errBuf[4096] = {};
        void* symAddr = m_compileFn(
            m_jitHandle,
            unitId.c_str(),
            sourceCode.c_str(),
            FnName.c_str(),
            errBuf,
            sizeof(errBuf)
        );

        if (!symAddr) {
            std::cerr << "In-process Clang/LLVM JIT compilation failed for " << FnName << ":\n"
                      << errBuf << "\n";
            return false;
        }

        fn Func = reinterpret_cast<fn>(symAddr);
        MB.Register(FnName, Func);
        return true;
    }
};
