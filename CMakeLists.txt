cmake_minimum_required(VERSION 3.20)
project(FlowPlusPlus LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 23)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

# Paths to RmlUi and LLVM/Clang SDKs (override via -DRMLUI_ROOT=... -DLLVM_DIR=...)
set(RMLUI_ROOT "${CMAKE_CURRENT_SOURCE_DIR}/Flow++/ThirdParty/RmlUi" CACHE PATH "Path to vendored RmlUi root")
set(LLVM_DIR "${CMAKE_CURRENT_SOURCE_DIR}/Flow++/LLVM_DIR/lib/cmake/llvm" CACHE PATH "Path to LLVM cmake config")
set(Clang_DIR "${CMAKE_CURRENT_SOURCE_DIR}/Flow++/LLVM_DIR/lib/cmake/clang" CACHE PATH "Path to Clang cmake config")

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

# 2. Flow++ Desktop Application (Windows RmlUi DX11 / Linux Headless CLI)
if(WIN32)
    add_executable(Flow++
        Flow++/main.cpp
        "Flow++/Backend/Global Handlers/HandlerMasterFunction.cpp"
        Flow++/RmlUI/FlowRmlBackend.cpp
        "${RMLUI_ROOT}/Backends/RmlUi_Platform_Win32.cpp"
        "${RMLUI_ROOT}/Backends/RmlUi_Renderer_DX11.cpp"
        Flow++/Flow++.rc
    )
    target_include_directories(Flow++ PRIVATE
        "${CMAKE_CURRENT_SOURCE_DIR}/Flow++"
        "${RMLUI_ROOT}/Include"
        "${RMLUI_ROOT}/Backends"
        ${LLVM_INCLUDE_DIRS}
        ${CLANG_INCLUDE_DIRS}
    )
    target_compile_definitions(Flow++ PRIVATE RMLUI_STATIC_LIB CINDEX_STATIC)
    set_property(TARGET Flow++ PROPERTY WIN32_EXECUTABLE TRUE)
    target_link_directories(Flow++ PRIVATE
        "${CMAKE_CURRENT_SOURCE_DIR}/Flow++/lib/$<CONFIG>"
        "${CMAKE_CURRENT_SOURCE_DIR}/Flow++/lib"
        "${CMAKE_CURRENT_SOURCE_DIR}/Flow++/LLVM_DIR/lib"
    )
    target_link_libraries(Flow++ PRIVATE
        rmlui rmlui_debugger libclang
        d3d11 dxgi d3dcompiler dwrite windowscodecs imm32
        user32 gdi32 kernel32 shell32 advapi32 ole32 oleaut32 uuid
    )
else()
    add_executable(Flow++
        Flow++/main.cpp
        "Flow++/Backend/Global Handlers/HandlerMasterFunction.cpp"
    )
    target_include_directories(Flow++ PRIVATE
        "${CMAKE_CURRENT_SOURCE_DIR}/Flow++"
        ${LLVM_INCLUDE_DIRS}
        ${CLANG_INCLUDE_DIRS}
    )
    # Export host symbols so JIT-compiled SmartFunctions resolve process symbols on Linux
    target_link_options(Flow++ PRIVATE -rdynamic)
    find_package(Threads REQUIRED)
    target_link_directories(Flow++ PRIVATE
        "${CMAKE_CURRENT_SOURCE_DIR}/Flow++/lib"
    )
    target_link_libraries(Flow++ PRIVATE
        clang
        ${CMAKE_DL_LIBS} Threads::Threads
    )
    set_target_properties(Flow++ PROPERTIES
        BUILD_RPATH "$ORIGIN"
        INSTALL_RPATH "$ORIGIN"
    )
endif()

add_dependencies(Flow++ FlyClangJIT)

# Resolve runtime appData source cleanly across Windows, Linux, and source bundles
set(FLOWPP_APPDATA_SRC "${CMAKE_CURRENT_SOURCE_DIR}/dist/appData")
if(NOT EXISTS "${FLOWPP_APPDATA_SRC}/RmlUI/flow_ide.rml")
    if(EXISTS "${CMAKE_CURRENT_SOURCE_DIR}/x64/Release/appData")
        set(FLOWPP_APPDATA_SRC "${CMAKE_CURRENT_SOURCE_DIR}/x64/Release/appData")
    elseif(EXISTS "${CMAKE_CURRENT_SOURCE_DIR}/x64/Debug/appData")
        set(FLOWPP_APPDATA_SRC "${CMAKE_CURRENT_SOURCE_DIR}/x64/Debug/appData")
    elseif(EXISTS "${CMAKE_CURRENT_SOURCE_DIR}/appData")
        set(FLOWPP_APPDATA_SRC "${CMAKE_CURRENT_SOURCE_DIR}/appData")
    endif()
endif()

# Copy runtime appData next to Flow++
if(EXISTS "${FLOWPP_APPDATA_SRC}")
    add_custom_command(TARGET Flow++ POST_BUILD
        COMMAND ${CMAKE_COMMAND} -E copy_directory
            "${FLOWPP_APPDATA_SRC}"
            "$<TARGET_FILE_DIR:Flow++>/appData"
        COMMENT "Copying appData assets next to Flow++ executable"
    )
endif()

if(UNIX AND NOT APPLE)
    install(TARGETS Flow++ FlyClangJIT
        RUNTIME DESTINATION .
        LIBRARY DESTINATION .
    )
    if(EXISTS "${FLOWPP_APPDATA_SRC}")
        install(DIRECTORY "${FLOWPP_APPDATA_SRC}/"
            DESTINATION appData
            PATTERN "Frontend" EXCLUDE
            PATTERN "flowpp_workspace_meta.json" EXCLUDE
        )
    endif()
    if(EXISTS "${CMAKE_CURRENT_SOURCE_DIR}/packaging/linux/flow")
        install(PROGRAMS "${CMAKE_CURRENT_SOURCE_DIR}/packaging/linux/flow"
            DESTINATION .
        )
    endif()
    if(EXISTS "${CMAKE_CURRENT_SOURCE_DIR}/packaging/linux/install.sh")
        install(PROGRAMS "${CMAKE_CURRENT_SOURCE_DIR}/packaging/linux/install.sh"
            DESTINATION .
        )
    endif()
endif()
