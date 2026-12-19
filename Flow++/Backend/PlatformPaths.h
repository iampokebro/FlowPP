#pragma once

#include <cstdlib>
#include <filesystem>
#include <string>

#if defined(_WIN32)
  #ifndef NOMINMAX
    #define NOMINMAX
  #endif
  #include <windows.h>
#else
  #include <unistd.h>
#endif

namespace flow_paths {

inline std::filesystem::path getExecutablePath() {
    namespace fs = std::filesystem;
    std::error_code ec;
#if defined(_WIN32)
    char buf[MAX_PATH] = {};
    DWORD len = GetModuleFileNameA(nullptr, buf, MAX_PATH);
    if (len > 0 && len < MAX_PATH) {
        return fs::path(buf);
    }
#else
    fs::path exe = fs::read_symlink("/proc/self/exe", ec);
    if (!ec && !exe.empty()) {
        return exe;
    }
#endif
    return fs::current_path(ec) / "Flow++.exe";
}

inline std::filesystem::path getExecutableDir() {
    namespace fs = std::filesystem;
    std::error_code ec;
#if defined(_WIN32)
    char buf[MAX_PATH] = {};
    DWORD len = GetModuleFileNameA(nullptr, buf, MAX_PATH);
    if (len > 0 && len < MAX_PATH) {
        return fs::path(buf).parent_path();
    }
#else
    fs::path exe = fs::read_symlink("/proc/self/exe", ec);
    if (!ec && !exe.empty()) {
        return exe.parent_path();
    }
#endif
    return fs::current_path(ec);
}

inline std::filesystem::path getAppDataDir() {
    namespace fs = std::filesystem;
    std::error_code ec;
    const fs::path exeDir = getExecutableDir();
    const fs::path cwd = fs::current_path(ec);
    if (const char* flowHome = std::getenv("FLOWPP_HOME"); flowHome && flowHome[0] != '\0') {
        const fs::path homeAppData = fs::path(flowHome) / "appData";
        if (fs::exists(homeAppData, ec) && fs::is_directory(homeAppData, ec)) {
            return fs::weakly_canonical(homeAppData, ec);
        }
    }
    const fs::path candidates[] = {
        exeDir / "appData",
        cwd / "appData",
        exeDir / ".." / "appData",
        exeDir / ".." / ".." / "x64" / "Release" / "appData",
        exeDir / ".." / ".." / "x64" / "Debug" / "appData",
        cwd / "dist" / "appData",
        cwd / ".." / "x64" / "Debug" / "appData"
    };
    for (const auto& cand : candidates) {
        if (fs::exists(cand, ec) && fs::is_directory(cand, ec)) {
            return fs::weakly_canonical(cand, ec);
        }
    }
    return exeDir / "appData";
}

inline std::filesystem::path getWritableDataDir() {
    namespace fs = std::filesystem;
    std::error_code ec;
    fs::path base;
#if defined(_WIN32)
    if (const char* localAppData = std::getenv("LOCALAPPDATA"); localAppData && localAppData[0] != '\0') {
        base = fs::path(localAppData) / "Flow++";
    } else {
        base = getExecutableDir() / "user_data";
    }
#else
    if (const char* xdg = std::getenv("XDG_DATA_HOME"); xdg && xdg[0] != '\0') {
        base = fs::path(xdg) / "Flow++";
    } else if (const char* home = std::getenv("HOME"); home && home[0] != '\0') {
        base = fs::path(home) / ".local" / "share" / "Flow++";
    } else {
        base = getExecutableDir() / "user_data";
    }
#endif
    fs::create_directories(base, ec);
    return base;
}

} // namespace flow_paths
