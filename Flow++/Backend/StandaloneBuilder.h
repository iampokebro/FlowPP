#pragma once

#include <algorithm>
#include <chrono>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <sstream>
#include <string>
#include <vector>

#include "Cores/SmartFunction/StringParser.h"
#include "PlatformPaths.h"

#if defined(_WIN32)
  #ifndef NOMINMAX
    #define NOMINMAX
  #endif
  #include <windows.h>
#else
  #include <sys/wait.h>
  #include <unistd.h>
#endif

namespace flow_build {

inline std::string urlDecodeBuild(const std::string& str) {
    std::string ret;
    ret.reserve(str.size());
    for (size_t i = 0; i < str.length(); i++) {
        if (str[i] == '%') {
            if (i + 2 < str.length()) {
                try {
                    int value = std::stoi(str.substr(i + 1, 2), nullptr, 16);
                    ret += static_cast<char>(value);
                    i += 2;
                    continue;
                } catch (...) {}
            }
        } else if (str[i] == '+') {
            ret += ' ';
        } else {
            ret += str[i];
        }
    }
    return ret;
}

inline std::string escapeJsonBuild(const std::string& s) {
    std::string out;
    out.reserve(s.size() + 16);
    for (unsigned char c : s) {
        switch (c) {
        case '\\': out += "\\\\"; break;
        case '"':  out += "\\\""; break;
        case '\r': out += "\\r"; break;
        case '\n': out += "\\n"; break;
        case '\t': out += "\\t"; break;
        default:
            if (c < 0x20) {
                char buf[8];
                std::snprintf(buf, sizeof(buf), "\\u%04x", static_cast<unsigned int>(c));
                out += buf;
            } else {
                out += static_cast<char>(c);
            }
            break;
        }
    }
    return out;
}

inline std::string sanitizeFileStem(const std::string& raw, const std::string& fallback = "FlowProgram") {
    std::string out;
    for (unsigned char c : raw) {
        if (std::isalnum(c) || c == '_' || c == '-') out.push_back(static_cast<char>(c));
        else if (c == ' ') out.push_back('_');
    }
    return out.empty() ? fallback : out;
}

struct CompilerCandidate {
    std::string path;
    std::string label;
    bool isMsvc = false;
    bool allowStatic = false;
};

inline void addCandidateIfExists(std::vector<CompilerCandidate>& list, const std::filesystem::path& p, const std::string& label, bool isMsvc, bool allowStatic) {
    namespace fs = std::filesystem;
    std::error_code ec;
    if (p.empty() || !fs::exists(p, ec) || fs::is_directory(p, ec)) return;
    const std::string norm = fs::weakly_canonical(p, ec).string();
    const std::string finalPath = norm.empty() ? p.string() : norm;
    for (const auto& existing : list) {
        if (existing.path == finalPath) return;
    }
    list.push_back({ finalPath, label, isMsvc, allowStatic });
}

inline std::filesystem::path findInPath(const char* exeName) {
    namespace fs = std::filesystem;
#if defined(_WIN32)
    char buf[MAX_PATH * 2] = {};
    DWORD len = SearchPathA(nullptr, exeName, nullptr, sizeof(buf), buf, nullptr);
    if (len > 0 && len < sizeof(buf)) {
        return fs::path(buf);
    }
#else
    const char* pathEnv = std::getenv("PATH");
    if (pathEnv) {
        std::stringstream ss(pathEnv);
        std::string dir;
        while (std::getline(ss, dir, ':')) {
            if (dir.empty()) continue;
            fs::path cand = fs::path(dir) / exeName;
            if (::access(cand.c_str(), X_OK) == 0) return cand;
        }
    }
#endif
    return {};
}

inline std::filesystem::path findVsInstallDir() {
    namespace fs = std::filesystem;
    std::error_code ec;
#if defined(_WIN32)
    const char* years[] = { "18", "2022", "2019", "17" };
    const char* editions[] = { "Community", "Professional", "Enterprise", "BuildTools" };
    const char* progDirs[] = { "C:/Program Files/Microsoft Visual Studio", "C:/Program Files (x86)/Microsoft Visual Studio" };
    for (const char* root : progDirs) {
        for (const char* yr : years) {
            for (const char* ed : editions) {
                fs::path base = fs::path(root) / yr / ed;
                if (fs::exists(base / "VC" / "Auxiliary" / "Build" / "vcvars64.bat", ec)) {
                    return base;
                }
            }
        }
    }
#endif
    return {};
}

inline std::filesystem::path findVsVcvars64() {
    namespace fs = std::filesystem;
    std::error_code ec;
    fs::path vs = findVsInstallDir();
    if (!vs.empty()) {
        fs::path bat = vs / "VC" / "Auxiliary" / "Build" / "vcvars64.bat";
        if (fs::exists(bat, ec)) return bat;
    }
    return {};
}

inline std::filesystem::path findVsMsvcCompiler(const char* relExe) {
    namespace fs = std::filesystem;
    std::error_code ec;
    fs::path vs = findVsInstallDir();
    if (vs.empty()) return {};
    fs::path msvcRoot = vs / "VC" / "Tools" / "MSVC";
    if (!fs::exists(msvcRoot, ec) || !fs::is_directory(msvcRoot, ec)) return {};
    std::vector<fs::path> vers;
    for (const auto& ent : fs::directory_iterator(msvcRoot, fs::directory_options::skip_permission_denied, ec)) {
        if (ent.is_directory(ec)) vers.push_back(ent.path());
    }
    std::sort(vers.begin(), vers.end());
    for (auto it = vers.rbegin(); it != vers.rend(); ++it) {
        fs::path cand = *it / relExe;
        if (fs::exists(cand, ec)) return cand;
    }
    return {};
}

inline std::vector<CompilerCandidate> discoverCompilers() {
    namespace fs = std::filesystem;
    std::vector<CompilerCandidate> cands;
    const fs::path exeDir = flow_paths::getExecutableDir();

#if defined(_WIN32)
    addCandidateIfExists(cands, findInPath("g++.exe"), "g++", false, true);
    addCandidateIfExists(cands, "C:/msys64/ucrt64/bin/g++.exe", "g++ (MSYS2 UCRT64)", false, true);
    addCandidateIfExists(cands, "C:/msys64/mingw64/bin/g++.exe", "g++ (MSYS2 MinGW64)", false, true);
    addCandidateIfExists(cands, "C:/mingw64/bin/g++.exe", "g++ (MinGW64)", false, true);
    addCandidateIfExists(cands, "C:/MinGW/bin/g++.exe", "g++ (MinGW)", false, true);
    fs::path vs = findVsInstallDir();
    if (!vs.empty()) {
        addCandidateIfExists(cands, vs / "VC" / "Tools" / "Llvm" / "x64" / "bin" / "clang++.exe", "clang++ (VS LLVM)", false, false);
    }
    addCandidateIfExists(cands, findInPath("clang++.exe"), "clang++", false, false);
    addCandidateIfExists(cands, "C:/msys64/clang64/bin/clang++.exe", "clang++ (MSYS2 Clang64)", false, false);
    addCandidateIfExists(cands, exeDir / "LLVM_DIR" / "bin" / "clang++.exe", "clang++ (Bundled)", false, false);
    addCandidateIfExists(cands, "C:/Program Files/LLVM/bin/clang++.exe", "clang++ (LLVM)", false, false);
    addCandidateIfExists(cands, findInPath("cl.exe"), "cl.exe (MSVC)", true, false);
    addCandidateIfExists(cands, findVsMsvcCompiler("bin/Hostx64/x64/cl.exe"), "cl.exe (VS MSVC)", true, false);
#else
    addCandidateIfExists(cands, findInPath("g++"), "g++", false, false);
    addCandidateIfExists(cands, "/usr/bin/g++", "g++", false, false);
    addCandidateIfExists(cands, findInPath("clang++"), "clang++", false, false);
    addCandidateIfExists(cands, "/usr/bin/clang++", "clang++", false, false);
    addCandidateIfExists(cands, findInPath("c++"), "c++", false, false);
#endif
    return cands;
}

inline bool runHiddenCommandAndCapture(
    const std::string& cmdLine,
    const std::filesystem::path& workingDir,
    const std::filesystem::path& compilerBinDir,
    const std::filesystem::path& logFilePath,
    int& outExitCode,
    std::string& outLog,
    bool needsVcvars = false
) {
    outExitCode = -1;
    outLog.clear();
#if defined(_WIN32)
    std::string wrapped = "cmd.exe /C \"";
    if (needsVcvars) {
        const std::filesystem::path vcvars = findVsVcvars64();
        const char* incEnv = std::getenv("INCLUDE");
        if ((!incEnv || incEnv[0] == '\0') && !vcvars.empty()) {
            wrapped += "call \"" + vcvars.string() + "\" >NUL 2>&1 && ";
        }
    }
    if (!compilerBinDir.empty()) {
        wrapped += "set \"PATH=" + compilerBinDir.string() + ";%PATH%\" && ";
    }
    wrapped += cmdLine + " > \"" + logFilePath.string() + "\" 2>&1\"";

    STARTUPINFOA si{};
    si.cb = sizeof(si);
    si.dwFlags = STARTF_USESHOWWINDOW;
    si.wShowWindow = SW_HIDE;
    PROCESS_INFORMATION pi{};

    BOOL ok = CreateProcessA(
        nullptr,
        wrapped.data(),
        nullptr, nullptr, FALSE,
        CREATE_NO_WINDOW,
        nullptr,
        workingDir.empty() ? nullptr : workingDir.string().c_str(),
        &si, &pi
    );
    if (!ok) {
        outLog = "CreateProcessA failed (error " + std::to_string(GetLastError()) + ")";
        return false;
    }

    WaitForSingleObject(pi.hProcess, 120000);
    DWORD code = 1;
    GetExitCodeProcess(pi.hProcess, &code);
    outExitCode = static_cast<int>(code);
    CloseHandle(pi.hProcess);
    CloseHandle(pi.hThread);
#else
    std::string full = cmdLine + " > \"" + logFilePath.string() + "\" 2>&1";
    int rc = std::system(full.c_str());
    outExitCode = WIFEXITED(rc) ? WEXITSTATUS(rc) : rc;
#endif

    std::ifstream in(logFilePath, std::ios::binary);
    if (in.is_open()) {
        std::ostringstream ss;
        ss << in.rdbuf();
        outLog = ss.str();
    }
    return true;
}

inline bool launchExecutableWindow(const std::filesystem::path& exePath) {
#if defined(_WIN32)
    std::string cmd = "\"" + exePath.string() + "\"";
    STARTUPINFOA si{};
    si.cb = sizeof(si);
    PROCESS_INFORMATION pi{};
    BOOL ok = CreateProcessA(
        nullptr,
        cmd.data(),
        nullptr, nullptr, FALSE,
        CREATE_NEW_CONSOLE,
        nullptr,
        exePath.parent_path().string().c_str(),
        &si, &pi
    );
    if (!ok) return false;
    CloseHandle(pi.hProcess);
    CloseHandle(pi.hThread);
    return true;
#else
    std::string cmd = "x-terminal-emulator -e \"" + exePath.string() + "\" >/dev/null 2>&1 || "
                      "gnome-terminal -- \"" + exePath.string() + "\" >/dev/null 2>&1 || "
                      "xterm -e \"" + exePath.string() + "\" >/dev/null 2>&1 &";
    return std::system(cmd.c_str()) == 0;
#endif
}

struct CompileBuildResult {
    bool ok = false;
    std::string compiler;
    std::string flags;
    std::string cppPath;
    std::string exePath;
    bool launched = false;
    double elapsedMs = 0.0;
    std::string error;
};

inline CompileBuildResult buildCppSourceToExe(
    const std::string& cppCode,
    const std::string& rawName,
    const std::filesystem::path& targetOutDir,
    bool shouldLaunch = false,
    bool fastBuild = false
) {
    namespace fs = std::filesystem;
    CompileBuildResult res;
    if (cppCode.empty()) {
        res.error = "Generated C++ source is empty";
        return res;
    }

    const auto t0 = std::chrono::steady_clock::now();
    const std::string stem = sanitizeFileStem(rawName, "FlowProgram");
    std::error_code ec;

    fs::path outDir = !targetOutDir.empty()
        ? targetOutDir
        : (flow_paths::getAppDataDir() / "Cache" / "Build");
    fs::create_directories(outDir, ec);
    if (ec) {
        outDir = flow_paths::getWritableDataDir() / "Build";
        fs::create_directories(outDir, ec);
    }

    const fs::path cppPath = outDir / (stem + ".cpp");
    const fs::path logPath = outDir / (stem + "_build.log");
#if defined(_WIN32)
    const fs::path exePath = outDir / (stem + ".exe");
#else
    const fs::path exePath = outDir / stem;
#endif
    res.cppPath = cppPath.generic_string();
    res.exePath = exePath.generic_string();

    {
        std::ofstream out(cppPath, std::ios::binary | std::ios::trunc);
        if (!out.is_open()) {
            res.error = "Failed to write C++ output file: " + cppPath.generic_string();
            return res;
        }
        out.write(cppCode.data(), static_cast<std::streamsize>(cppCode.size()));
    }

    const auto compilers = discoverCompilers();
    if (compilers.empty()) {
        res.error = "No C++ compiler found (g++, clang++, or cl.exe).";
        return res;
    }

    std::string lastErrorLog;
    bool buildSuccess = false;
    for (const auto& comp : compilers) {
        std::vector<std::string> attempts;
        if (comp.isMsvc) {
            attempts.push_back("\"" + comp.path + "\" /nologo /std:c++20 " + std::string(fastBuild ? "/Od" : "/O2") + " /EHsc \"" + cppPath.string() + "\" /Fe:\"" + exePath.string() + "\"");
        } else {
            if (fastBuild) {
                if (comp.allowStatic) {
                    attempts.push_back("\"" + comp.path + "\" -std=c++20 -O0 -static \"" + cppPath.string() + "\" -o \"" + exePath.string() + "\"");
                }
                attempts.push_back("\"" + comp.path + "\" -std=c++20 -O0 \"" + cppPath.string() + "\" -o \"" + exePath.string() + "\"");
            } else {
                if (comp.allowStatic) {
                    attempts.push_back("\"" + comp.path + "\" -std=c++20 -O3 -static \"" + cppPath.string() + "\" -o \"" + exePath.string() + "\"");
                }
                attempts.push_back("\"" + comp.path + "\" -std=c++20 -O3 \"" + cppPath.string() + "\" -o \"" + exePath.string() + "\"");
            }
        }

        const fs::path binDir = fs::path(comp.path).parent_path();
        bool toolchainMissingHeaders = false;
        for (size_t ai = 0; ai < attempts.size(); ++ai) {
            int exitCode = -1;
            std::string log;
            runHiddenCommandAndCapture(attempts[ai], outDir, binDir, logPath, exitCode, log, comp.isMsvc);
            if (exitCode == 0 && fs::exists(exePath, ec)) {
                buildSuccess = true;
                res.compiler = comp.label + " (" + comp.path + ")";
                res.flags = comp.isMsvc ? (fastBuild ? "/std:c++20 /Od /EHsc" : "/std:c++20 /O2 /EHsc")
                                        : (fastBuild ? ((comp.allowStatic && ai == 0) ? "-std=c++20 -O0 -static" : "-std=c++20 -O0")
                                                       : ((comp.allowStatic && ai == 0) ? "-std=c++20 -O3 -static" : "-std=c++20 -O3"));
                break;
            }
            lastErrorLog = log;
            if (log.find("file not found") != std::string::npos ||
                log.find("No such file or directory") != std::string::npos ||
                log.find("cannot find -l") != std::string::npos ||
                log.find("ld returned") != std::string::npos) {
                toolchainMissingHeaders = true;
            }
        }
        if (buildSuccess) break;
        if (!toolchainMissingHeaders && compilers.size() == 1) break;
    }

    fs::remove(logPath, ec);
    res.elapsedMs = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();

    if (!buildSuccess) {
        res.error = lastErrorLog.empty() ? "Compilation failed." : lastErrorLog;
        return res;
    }

    res.ok = true;
    res.launched = shouldLaunch ? launchExecutableWindow(exePath) : false;
    return res;
}

inline void handleBuildCommand(std::string& querry, std::string& respone) {
    namespace fs = std::filesystem;
    std::string cmd = urlDecodeBuild(ExtractPhrase(querry, "CMD="));
    if (cmd.empty()) cmd = urlDecodeBuild(ExtractPhrase(querry, "Cmd="));
    std::string rawName = urlDecodeBuild(ExtractPhrase(querry, "Name="));
    std::string rawWsDir = urlDecodeBuild(ExtractPhrase(querry, "WsDir="));
    std::string cppCode = urlDecodeBuild(ExtractPhrase(querry, "Code="));
    if (cppCode.empty()) cppCode = urlDecodeBuild(ExtractPhrase(querry, "Cpp="));
    bool skipLaunch = (ExtractPhrase(querry, "Launch=") == "0");

    if (cmd != "compileRun") {
        respone = "{\"ok\":false,\"error\":\"Unsupported build CMD\"}";
        return;
    }

    fs::path outDir = !rawWsDir.empty() ? fs::path(rawWsDir) : fs::path{};
    CompileBuildResult res = buildCppSourceToExe(cppCode, rawName, outDir, !skipLaunch);
    if (!res.ok) {
        respone = "{\"ok\":false,\"cppPath\":\"" + escapeJsonBuild(res.cppPath) +
                  "\",\"error\":\"" + escapeJsonBuild(res.error) + "\"}";
        return;
    }

    respone = "{\"ok\":true,\"compiler\":\"" + escapeJsonBuild(res.compiler) +
              "\",\"flags\":\"" + escapeJsonBuild(res.flags) +
              "\",\"cppPath\":\"" + escapeJsonBuild(res.cppPath) +
              "\",\"exePath\":\"" + escapeJsonBuild(res.exePath) +
              "\",\"launched\":" + std::string(res.launched ? "true" : "false") +
              ",\"elapsedMs\":" + std::to_string(res.elapsedMs) + "}";
}

} // namespace flow_build
