cmake_minimum_required(VERSION 3.20)
project(FlyClangJIT LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

if(MSVC)
    # Prebuilt LLVM/Clang Windows archives omit third-party static libs; FlyClangJIT.cpp provides fallbacks.
    foreach(_llvm_ext_target ZLIB::ZLIB zstd::libzstd_static LibXml2::LibXml2)
        if(NOT TARGET ${_llvm_ext_target})
            add_library(${_llvm_ext_target} INTERFACE IMPORTED)
        endif()
    endforeach()
endif()

find_package(LLVM REQUIRED CONFIG)
find_package(Clang REQUIRED CONFIG)

add_library(FlyClangJIT SHARED FlyClangJIT.cpp FlyClangJIT.h)

target_include_directories(FlyClangJIT PRIVATE
    ${LLVM_INCLUDE_DIRS}
    ${CLANG_INCLUDE_DIRS}
)
target_compile_definitions(FlyClangJIT PRIVATE ${LLVM_DEFINITIONS})

if(MSVC)
    set_property(TARGET FlyClangJIT PROPERTY MSVC_RUNTIME_LIBRARY "MultiThreaded")
    target_compile_definitions(FlyClangJIT PRIVATE FLOW_LLVM_NO_ZLIB_STATIC)
endif()

llvm_map_components_to_libnames(LLVM_LIBS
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
    ${LLVM_LIBS}
)
