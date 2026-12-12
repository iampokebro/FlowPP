cmake_minimum_required(VERSION 3.20)
project(FlowPlusPlus LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 23)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

# Paths to CEF and LLVM/Clang SDKs (override via -DCEF_ROOT=... -DLLVM_DIR=...)
set(CEF_ROOT "${CMAKE_CURRENT_SOURCE_DIR}/Flow++/CEF_ROOT" CACHE PATH "Path to CEF root")
set(LLVM_DIR "${CMAKE_CURRENT_SOURCE_DIR}/Flow++/LLVM_DIR/lib/cmake/llvm" CACHE PATH "Path to LLVM cmake config")
set(Clang_DIR "${CMAKE_CURRENT_SOURCE_DIR}/Flow++/LLVM_DIR/lib/cmake/clang" CACHE PATH "Path to Clang cmake config")

find_package(LLVM REQUIRED CONFIG)
find_package(Clang REQUIRED CONFIG)

# 1. In-process Clang + LLVM ORC JIT shared library
add_library(FlyClangJIT SHARED
    Flow++/Backend/Functionlity/FlyCompiler/FlyClangJIT.cpp
    Flow++/Backend/Functionlity/FlyCompiler/FlyClangJIT.h
)
target_include_directories(FlyClangJIT PRIVATE ${LLVM_INCLUDE_DIRS} ${CLANG_INCLUDE_DIRS})
target_compile_definitions(FlyClangJIT PRIVATE ${LLVM_DEFINITIONS})

if(MSVC)
    set_property(TARGET FlyClangJIT PROPERTY MSVC_RUNTIME_LIBRARY "MultiThreaded")
    target_compile_definitions(FlyClangJIT PRIVATE FLOW_LLVM_NO_ZLIB_STATIC)
endif()

llvm_map_components_to_libnames(FLY_LLVM_LIBS
    core executionengine orcjit support native ipo bitreader irreader passes
    plugins lto abi coverage frontenddriver extensions
)

target_link_libraries(FlyClangJIT PRIVATE
    clangFrontend
    clangCodeGen
    clangDriver
    clangDependencyScanning
    clangSerialization
    clangParse
    clangSema
    clangAnalysis
    clangAnalysisLifetimeSafety
    clangAPINotes
    clangAST
    clangASTMatchers
    clangEdit
    clangLex
    clangBasic
    clangOptions
    clangSupport
    clangUnifiedSymbolResolution
    ${FLY_LLVM_LIBS}
)

# 2. Flow++ Desktop Application (Windows & Linux)
add_executable(Flow++
    Flow++/main.cpp
    Flow++/Backend/Global Handlers/HandlerMasterFunction.cpp
)

target_include_directories(Flow++ PRIVATE
    "${CMAKE_CURRENT_SOURCE_DIR}/Flow++"
    "${CEF_ROOT}"
    ${LLVM_INCLUDE_DIRS}
    ${CLANG_INCLUDE_DIRS}
)

if(WIN32)
    set_property(TARGET Flow++ PROPERTY WIN32_EXECUTABLE TRUE)
    target_link_directories(Flow++ PRIVATE
        "${CEF_ROOT}/Release"
        "${CMAKE_CURRENT_SOURCE_DIR}/Flow++/lib"
        "${CMAKE_CURRENT_SOURCE_DIR}/Flow++/LLVM_DIR/lib"
    )
    target_link_libraries(Flow++ PRIVATE
        libcef libcef_dll_wrapper libclang
        user32 gdi32 kernel32 shell32 advapi32 ole32 oleaut32 uuid
    )
else()
    # Export host symbols so JIT-compiled SmartFunctions resolve process symbols on Linux
    target_link_options(Flow++ PRIVATE -rdynamic)
    find_package(Threads REQUIRED)
    target_link_directories(Flow++ PRIVATE
        "${CEF_ROOT}/Release"
        "${CMAKE_CURRENT_SOURCE_DIR}/Flow++/lib"
    )
    target_link_libraries(Flow++ PRIVATE
        cef cef_dll_wrapper clang
        ${CMAKE_DL_LIBS} Threads::Threads
    )
    set_target_properties(Flow++ PROPERTIES
        BUILD_RPATH "$ORIGIN"
        INSTALL_RPATH "$ORIGIN"
    )
endif()

add_dependencies(Flow++ FlyClangJIT)

# Copy runtime appData next to Flow++
add_custom_command(TARGET Flow++ POST_BUILD
    COMMAND ${CMAKE_COMMAND} -E copy_directory
        "${CMAKE_CURRENT_SOURCE_DIR}/x64/Debug/appData"
        "$<TARGET_FILE_DIR:Flow++>/appData"
    COMMENT "Copying appData assets next to Flow++ executable"
)
