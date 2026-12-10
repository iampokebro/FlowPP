#pragma once

#include <cstddef>

#if defined(_WIN32)
  #if defined(FLY_CLANG_JIT_EXPORTS)
    #define FLY_JIT_API __declspec(dllexport)
  #else
    #define FLY_JIT_API __declspec(dllimport)
  #endif
#else
  #define FLY_JIT_API __attribute__((visibility("default")))
#endif

#ifdef __cplusplus
extern "C" {
#endif

typedef void* FlyJitHandle;

FLY_JIT_API FlyJitHandle FlyJit_Create(const char* resourceDir, char* errBuf, size_t errBufSize);
FLY_JIT_API void         FlyJit_Destroy(FlyJitHandle handle);
FLY_JIT_API void         FlyJit_SetIncludeDirs(FlyJitHandle handle, const char* dirsJoined);
FLY_JIT_API int          FlyJit_AddLibraryFile(FlyJitHandle handle, const char* libPath, char* errBuf, size_t errBufSize);
FLY_JIT_API void*        FlyJit_CompileAndLookup(
    FlyJitHandle handle,
    const char* unitId,
    const char* code,
    const char* symbolName,
    char* errBuf,
    size_t errBufSize
);
FLY_JIT_API int          FlyJit_CompileUnit(
    FlyJitHandle handle,
    const char* unitId,
    const char* code,
    char* errBuf,
    size_t errBufSize
);
FLY_JIT_API void*        FlyJit_LookupSymbol(
    FlyJitHandle handle,
    const char* unitId,
    const char* symbolName,
    char* errBuf,
    size_t errBufSize
);

#ifdef __cplusplus
}
#endif
