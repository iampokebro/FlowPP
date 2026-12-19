#pragma once

#include <algorithm>
#include <cassert>
#include <cctype>
#include <clang-c/Index.h>
#include <cstring>
#include <filesystem>
#include <iostream>
#include <unordered_set>
#include <vector>

#include "StoreJson.h"
#include "../../PlatformPaths.h"

struct LibHeaderSpec {
    std::string raw;
    bool isGlobal = false;
};

struct LoaderAbstract {

private:
    std::string SaveFile = "./Sys/Base.json";

public:
    std::vector<FunctionData> ParsedFunctions;
    std::vector<std::string> ExtraIncludeDirs;
    std::vector<std::string> ActiveHeaderFiles;
    std::vector<std::string> ActiveHeaderIncludes; // angle/quoted directives for JIT thunks
    std::unordered_set<std::string> ActiveHeaderKeys;
    std::unordered_set<std::string> ParsedHeaderKeys;
    std::unordered_set<std::string> ExplicitFileNames;
    std::unordered_set<std::string> AllowedGlobalSubHeaders;
    std::unordered_set<std::string> SeenSignatures;
    std::string CurrentHeaderLabel;
    std::string CurrentHeaderKey;
    std::string CurrentWorkspace = "coding";
    bool CurrentParseIsGlobal = false;

    static std::string toLowerCopy(std::string s) {
        std::transform(s.begin(), s.end(), s.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
        return s;
    }

    static std::vector<std::string> collectGlobalSystemIncludeDirs() {
        namespace fs = std::filesystem;
        std::vector<std::string> dirs;
        std::error_code ec;

        const fs::path exeDir = flow_paths::getExecutableDir();
        const fs::path bundled[] = {
            exeDir / "appData" / "Backend" / "Sysroot" / "include",
            exeDir / "sysroot" / "include"
        };
        for (const auto& inc : bundled) {
            if (fs::is_directory(inc, ec)) dirs.push_back(fs::weakly_canonical(inc, ec).generic_string());
        }

#if defined(_WIN32)
        const fs::path vsRoots[] = {
            "C:/Program Files/Microsoft Visual Studio",
            "C:/Program Files (x86)/Microsoft Visual Studio"
        };
        fs::path bestMsvcInclude;
        std::string bestMsvcVer;
        for (const auto& vsRoot : vsRoots) {
            if (!fs::is_directory(vsRoot, ec)) continue;
            for (const auto& y : fs::directory_iterator(vsRoot, ec)) {
                if (!y.is_directory(ec)) continue;
                for (const auto& ed : fs::directory_iterator(y.path(), ec)) {
                    fs::path msvcRoot = ed.path() / "VC" / "Tools" / "MSVC";
                    if (!fs::is_directory(msvcRoot, ec)) continue;
                    for (const auto& ver : fs::directory_iterator(msvcRoot, ec)) {
                        fs::path inc = ver.path() / "include";
                        if (fs::exists(inc / "cstdint", ec)) {
                            std::string v = ver.path().filename().string();
                            if (v > bestMsvcVer) { bestMsvcVer = v; bestMsvcInclude = inc; }
                        }
                    }
                }
            }
        }
        if (!bestMsvcInclude.empty()) {
            dirs.push_back(bestMsvcInclude.generic_string());
        }
        fs::path kitsRoot = "C:/Program Files (x86)/Windows Kits/10/Include";
        fs::path bestKit;
        std::string bestKitVer;
        if (fs::is_directory(kitsRoot, ec)) {
            for (const auto& ver : fs::directory_iterator(kitsRoot, ec)) {
                if (fs::exists(ver.path() / "ucrt" / "string.h", ec)) {
                    std::string v = ver.path().filename().string();
                    if (v > bestKitVer) { bestKitVer = v; bestKit = ver.path(); }
                }
            }
        }
        if (!bestKit.empty()) {
            for (const char* sub : { "ucrt", "um", "shared" }) {
                fs::path p = bestKit / sub;
                if (fs::is_directory(p, ec)) dirs.push_back(p.generic_string());
            }
        }

        // Also check common MinGW / MSYS2 installations on Windows
        const fs::path mingwDirs[] = {
            "C:/msys64/ucrt64/include",
            "C:/msys64/mingw64/include",
            "C:/mingw64/include",
            "C:/MinGW/include"
        };
        for (const auto& mg : mingwDirs) {
            if (fs::is_directory(mg, ec)) {
                dirs.push_back(mg.generic_string());
            }
        }
#else
        const fs::path linuxDirs[] = {
            "/usr/include/c++/13",
            "/usr/include/c++/12",
            "/usr/include/x86_64-linux-gnu",
            "/usr/local/include",
            "/usr/include"
        };
        for (const auto& ld : linuxDirs) {
            if (fs::is_directory(ld, ec)) dirs.push_back(ld.generic_string());
        }
#endif
        return dirs;
    }

    static std::vector<std::string> collectClangParseArgs(const std::vector<std::string>& extraDirs, const std::vector<std::string>& sysDirs) {
        namespace fs = std::filesystem;
        std::vector<std::string> args = { "-std=c++23", "-x", "c++" };
        std::error_code ec;

        const fs::path exeDir = flow_paths::getExecutableDir();
        const fs::path clangBases[] = {
            exeDir / "clang",
            fs::current_path(ec) / "clang",
            fs::current_path(ec) / "LLVM_DIR" / "lib" / "clang"
        };
        for (const auto& cb : clangBases) {
            if (!fs::is_directory(cb, ec)) continue;
            for (const auto& entry : fs::directory_iterator(cb, ec)) {
                if (entry.is_directory(ec)) {
                    args.push_back("-resource-dir");
                    args.push_back(fs::weakly_canonical(entry.path(), ec).generic_string());
                    break;
                }
            }
            if (args.size() > 3) break;
        }

        for (const auto& dir : extraDirs) {
            if (!dir.empty() && fs::exists(dir, ec)) {
                args.push_back("-I");
                args.push_back(dir);
            }
        }
        for (const auto& sdir : sysDirs) {
            args.push_back("-isystem");
            args.push_back(sdir);
        }
        return args;
    }

    static std::string stripBrackets(std::string s) {
        while (!s.empty() && std::isspace(static_cast<unsigned char>(s.front()))) s.erase(s.begin());
        while (!s.empty() && std::isspace(static_cast<unsigned char>(s.back()))) s.pop_back();
        if (s.size() >= 2 && ((s.front() == '<' && s.back() == '>') || (s.front() == '"' && s.back() == '"'))) {
            s = s.substr(1, s.size() - 2);
        }
        return s;
    }

    static void populateCompanionHeaders(const std::string& headerNameLower, std::unordered_set<std::string>& out) {
        out.insert(headerNameLower);
        if (headerNameLower == "cmath" || headerNameLower == "math.h") {
            out.insert("math.h");
            out.insert("corecrt_math.h");
            out.insert("cmath");
        } else if (headerNameLower == "cstdlib" || headerNameLower == "stdlib.h") {
            out.insert("stdlib.h");
            out.insert("corecrt_wstdlib.h");
            out.insert("cstdlib");
        } else if (headerNameLower == "cstdio" || headerNameLower == "stdio.h") {
            out.insert("stdio.h");
            out.insert("corecrt_wstdio.h");
            out.insert("cstdio");
        } else if (headerNameLower == "cstring" || headerNameLower == "string.h") {
            out.insert("string.h");
            out.insert("cstring");
        } else if (headerNameLower == "cctype" || headerNameLower == "ctype.h") {
            out.insert("ctype.h");
            out.insert("cctype");
        } else if (headerNameLower == "ctime" || headerNameLower == "time.h") {
            out.insert("time.h");
            out.insert("ctime");
        }
    }

    static std::string resolveHeaderPath(
        const LibHeaderSpec& spec,
        const std::vector<std::string>& extraDirs,
        const std::vector<std::string>& sysDirs
    ) {
        namespace fs = std::filesystem;
        std::error_code ec;
        std::string clean = stripBrackets(spec.raw);
        if (clean.empty()) return "";

        if (!spec.isGlobal) {
            if (fs::exists(clean, ec) && fs::is_regular_file(clean, ec)) {
                return fs::weakly_canonical(clean, ec).generic_string();
            }
            for (const auto& dir : extraDirs) {
                fs::path cand = fs::path(dir) / clean;
                if (fs::exists(cand, ec) && fs::is_regular_file(cand, ec)) {
                    return fs::weakly_canonical(cand, ec).generic_string();
                }
            }
            const fs::path appCand = flow_paths::getAppDataDir() / clean;
            if (fs::exists(appCand, ec) && fs::is_regular_file(appCand, ec)) {
                return fs::weakly_canonical(appCand, ec).generic_string();
            }
            return "";
        }

        // Global header lookup across system / MSVC / UCRT / MinGW / extra dirs
        for (const auto& sdir : sysDirs) {
            fs::path cand = fs::path(sdir) / clean;
            if (fs::exists(cand, ec) && fs::is_regular_file(cand, ec)) {
                return fs::weakly_canonical(cand, ec).generic_string();
            }
        }
        for (const auto& dir : extraDirs) {
            fs::path cand = fs::path(dir) / clean;
            if (fs::exists(cand, ec) && fs::is_regular_file(cand, ec)) {
                return fs::weakly_canonical(cand, ec).generic_string();
            }
        }
        if (fs::exists(clean, ec) && fs::is_regular_file(clean, ec)) {
            return fs::weakly_canonical(clean, ec).generic_string();
        }
        return "";
    }

    static CXChildVisitResult astVisitor(CXCursor cursor, CXCursor parent, CXClientData clientData) {
        LoaderAbstract* self = static_cast<LoaderAbstract*>(clientData);

        if (clang_getCursorKind(cursor) == CXCursor_FunctionDecl) {
            CXSourceLocation loc = clang_getCursorLocation(cursor);
            CXFile cfile = nullptr;
            clang_getSpellingLocation(loc, &cfile, nullptr, nullptr, nullptr);
            CXString fstr = clang_getFileName(cfile);
            const char* rawFname = clang_getCString(fstr);
            std::string baseName = rawFname
                ? toLowerCopy(std::filesystem::path(rawFname).filename().string())
                : "";
            clang_disposeString(fstr);

            if (self->CurrentParseIsGlobal) {
                if (self->AllowedGlobalSubHeaders.find(baseName) == self->AllowedGlobalSubHeaders.end()) {
                    return CXChildVisit_Continue;
                }
            } else if (clang_Location_isInSystemHeader(loc) != 0) {
                if (self->ExplicitFileNames.find(baseName) == self->ExplicitFileNames.end()) {
                    return CXChildVisit_Continue;
                }
            }
            self->FunctionVisitor(cursor);
        }

        return CXChildVisit_Recurse;
    }

    static std::string makeSpecKey(const LibHeaderSpec& spec) {
        std::string clean = stripBrackets(spec.raw);
        std::replace(clean.begin(), clean.end(), '\\', '/');
        return std::string(spec.isGlobal ? "global:" : "local:") + clean;
    }

    static std::string makeSpecLabel(const LibHeaderSpec& spec) {
        std::string clean = stripBrackets(spec.raw);
        std::filesystem::path p(clean);
        std::string fname = p.filename().string();
        return fname.empty() ? clean : fname;
    }

    void rewriteAstFile(const std::string& SFile) const {
        if (SFile.empty()) return;
        const std::string payload = buildAstJson();
        auto writeOne = [&](const std::filesystem::path& target) {
            std::error_code ec;
            if (target.empty()) return;
            if (target.has_parent_path()) {
                std::filesystem::create_directories(target.parent_path(), ec);
            }
            std::ofstream out(target, std::ios::trunc);
            if (out.is_open()) {
                out << payload;
            }
        };

        std::filesystem::path primary(SFile);
        writeOne(primary);

        // Also mirror AST JSON to appData/Backend/AST/Base.json so users inspecting dist/appData see it immediately
        std::error_code ec;
        std::filesystem::path appAst = flow_paths::getAppDataDir() / "Backend" / "AST" / "Base.json";
        if (std::filesystem::weakly_canonical(appAst, ec) != std::filesystem::weakly_canonical(primary, ec)) {
            writeOne(appAst);
        }
    }

    void parseHeaderSpecsIncremental(const std::vector<LibHeaderSpec>& specs, std::string SFile, bool forceReload) {
        if (SFile.empty()) return;
        SaveFile = SFile;

        if (forceReload) {
            ParsedFunctions.clear();
            ActiveHeaderFiles.clear();
            ActiveHeaderIncludes.clear();
            ParsedHeaderKeys.clear();
            SeenSignatures.clear();
        }
        appendOpenClGpuBuiltinsIfMissing();

        ActiveHeaderKeys.clear();
        std::vector<LibHeaderSpec> pendingSpecs;
        for (const LibHeaderSpec& spec : specs) {
            std::string key = makeSpecKey(spec);
            ActiveHeaderKeys.insert(key);
            if (forceReload || ParsedHeaderKeys.find(key) == ParsedHeaderKeys.end()) {
                pendingSpecs.push_back(spec);
            }
        }

        if (pendingSpecs.empty()) {
            if (forceReload) rewriteAstFile(SFile);
            return;
        }

        std::vector<std::string> sysDirs = collectGlobalSystemIncludeDirs();
        std::vector<std::string> argStrings = collectClangParseArgs(ExtraIncludeDirs, sysDirs);
        std::vector<const char*> cArgs;
        cArgs.reserve(argStrings.size());
        for (const auto& s : argStrings) cArgs.push_back(s.c_str());

        CXIndex index = clang_createIndex(0, 0);

        for (const LibHeaderSpec& spec : pendingSpecs) {
            std::string key = makeSpecKey(spec);
            std::string label = makeSpecLabel(spec);
            std::string resolved = resolveHeaderPath(spec, ExtraIncludeDirs, sysDirs);
            if (resolved.empty()) {
                std::cerr << "LoaderAbstract: Could not locate " << (spec.isGlobal ? "global" : "local")
                          << " header: " << spec.raw << "\n";
                continue;
            }

            if (std::find(ActiveHeaderFiles.begin(), ActiveHeaderFiles.end(), resolved) == ActiveHeaderFiles.end()) {
                ActiveHeaderFiles.push_back(resolved);
            }
            std::string cleanName = stripBrackets(spec.raw);
            std::string incDirective = (spec.isGlobal && cleanName.find('/') == std::string::npos && cleanName.find('\\') == std::string::npos)
                ? ("<" + cleanName + ">")
                : ("\"" + resolved + "\"");
            if (std::find(ActiveHeaderIncludes.begin(), ActiveHeaderIncludes.end(), incDirective) == ActiveHeaderIncludes.end()) {
                ActiveHeaderIncludes.push_back(incDirective);
            }

            CurrentParseIsGlobal = spec.isGlobal;
            CurrentHeaderLabel = label;
            CurrentHeaderKey = key;
            ExplicitFileNames.clear();
            AllowedGlobalSubHeaders.clear();

            std::string lowerFile = toLowerCopy(std::filesystem::path(resolved).filename().string());
            if (spec.isGlobal) {
                populateCompanionHeaders(lowerFile, AllowedGlobalSubHeaders);
                populateCompanionHeaders(toLowerCopy(cleanName), AllowedGlobalSubHeaders);
            } else {
                ExplicitFileNames.insert(lowerFile);
            }

            CXTranslationUnit translationUnit = clang_parseTranslationUnit(
                index,
                resolved.c_str(),
                cArgs.data(),
                static_cast<int>(cArgs.size()),
                nullptr, 0,
                CXTranslationUnit_SkipFunctionBodies
            );

            if (!translationUnit) {
                std::cerr << "LoaderAbstract: Failed to parse header: " << resolved << "\n";
                continue;
            }

            CXCursor rootCursor = clang_getTranslationUnitCursor(translationUnit);
            clang_visitChildren(rootCursor, astVisitor, this);
            ParsedHeaderKeys.insert(key);

            clang_disposeTranslationUnit(translationUnit);
        }

        clang_disposeIndex(index);
        rewriteAstFile(SaveFile);
    }

    void parseHeaderSpecs(const std::vector<LibHeaderSpec>& specs, std::string SFile, bool Erase) {
        parseHeaderSpecsIncremental(specs, std::move(SFile), Erase);
    }

    void loadCachedAstOrParse(const std::vector<std::string>& FileNames, const std::string& SFile) {
        if (!SFile.empty() && loadAstJsonFile(SFile, FileNames)) {
            return;
        }
        parseHeaderFiles(FileNames, SFile, true);
    }

    bool loadAstJsonFile(const std::string& jsonPath, const std::vector<std::string>& FileNames) {
        std::error_code ec;
        if (!std::filesystem::exists(jsonPath, ec)) return false;
        std::ifstream ifs(jsonPath, std::ios::binary);
        if (!ifs.is_open()) return false;
        std::string txt((std::istreambuf_iterator<char>(ifs)), std::istreambuf_iterator<char>());
        if (txt.size() < 4) return false;

        auto skipWs = [&](size_t& p) {
            while (p < txt.size() && std::isspace(static_cast<unsigned char>(txt[p]))) ++p;
        };
        auto readStr = [&](size_t& p, std::string& out) -> bool {
            skipWs(p);
            if (p >= txt.size() || txt[p] != '"') return false;
            ++p;
            out.clear();
            while (p < txt.size()) {
                char c = txt[p++];
                if (c == '\\' && p < txt.size()) {
                    char e = txt[p++];
                    switch (e) {
                    case '"': out.push_back('"'); break;
                    case '\\': out.push_back('\\'); break;
                    case 'n': out.push_back('\n'); break;
                    case 'r': out.push_back('\r'); break;
                    case 't': out.push_back('\t'); break;
                    default: out.push_back(e); break;
                    }
                } else if (c == '"') {
                    return true;
                } else {
                    out.push_back(c);
                }
            }
            return false;
        };
        auto readBool = [&](size_t& p) -> bool {
            skipWs(p);
            if (txt.compare(p, 4, "true") == 0) { p += 4; return true; }
            if (txt.compare(p, 5, "false") == 0) { p += 5; return false; }
            return false;
        };
        auto readKeyField = [&](const std::string& obj, const char* key) -> std::string {
            const std::string pat = std::string("\"") + key + "\":";
            size_t k = obj.find(pat);
            if (k == std::string::npos) return "";
            k += pat.size();
            while (k < obj.size() && std::isspace(static_cast<unsigned char>(obj[k]))) ++k;
            if (k >= obj.size() || obj[k] != '"') return "";
            ++k;
            std::string val;
            while (k < obj.size()) {
                char c = obj[k++];
                if (c == '\\' && k < obj.size()) {
                    char e = obj[k++];
                    if (e == 'n') val.push_back('\n');
                    else if (e == 'r') val.push_back('\r');
                    else if (e == 't') val.push_back('\t');
                    else val.push_back(e);
                } else if (c == '"') break;
                else val.push_back(c);
            }
            return val;
        };

        std::vector<FunctionData> loaded;
        size_t pos = 0;
        while (pos < txt.size()) {
            size_t objStart = txt.find("{\"Kind\":\"Function\"", pos);
            if (objStart == std::string::npos) break;
            // Find matching closing brace outside strings
            int depth = 0;
            bool inStr = false;
            size_t i = objStart;
            for (; i < txt.size(); ++i) {
                char c = txt[i];
                if (inStr) {
                    if (c == '\\' && i + 1 < txt.size()) { ++i; continue; }
                    if (c == '"') inStr = false;
                } else {
                    if (c == '"') inStr = true;
                    else if (c == '{') ++depth;
                    else if (c == '}' && --depth == 0) break;
                }
            }
            if (i >= txt.size()) break;
            std::string obj = txt.substr(objStart, i - objStart + 1);
            pos = i + 1;

            FunctionData fd{};
            fd.Name = readKeyField(obj, "Name");
            if (fd.Name.empty()) continue;
            fd.Type = readKeyField(obj, "Type");
            fd.Access = readKeyField(obj, "Access");
            fd.Header = readKeyField(obj, "Header");
            fd.HeaderKey = readKeyField(obj, "HeaderKey");
            fd.Workspace = readKeyField(obj, "Workspace");
            fd.Description = readKeyField(obj, "Description");
            size_t ldPos = obj.find("\"Loaded\":");
            fd.Loaded = (ldPos != std::string::npos && obj.compare(ldPos + 9, 4, "true") == 0);
            fd.Parameter.clear();
            size_t parPos = obj.find("\"Parameter\":[");
            if (parPos != std::string::npos) {
                size_t pb = parPos + 13;
                size_t pe = obj.find(']', pb);
                if (pe != std::string::npos) {
                    std::string parr = obj.substr(pb, pe - pb);
                    size_t pp = 0;
                    while ((pp = parr.find('{', pp)) != std::string::npos) {
                        size_t pq = parr.find('}', pp);
                        if (pq == std::string::npos) break;
                        std::string item = parr.substr(pp, pq - pp + 1);
                        pp = pq + 1;
                        fd.Parameter.push_back({
                            readKeyField(item, "Type"),
                            readKeyField(item, "Name"),
                            readKeyField(item, "Constant")
                        });
                    }
                }
            }
            loaded.push_back(std::move(fd));
        }

        if (loaded.empty()) return false;
        SaveFile = jsonPath;
        ParsedFunctions = std::move(loaded);
        ParsedHeaderKeys.clear();
        ActiveHeaderKeys.clear();
        ActiveHeaderFiles.clear();
        ActiveHeaderIncludes.clear();
        SeenSignatures.clear();
        for (const auto& fd : ParsedFunctions) {
            if (!fd.HeaderKey.empty()) {
                ParsedHeaderKeys.insert(fd.HeaderKey);
                ActiveHeaderKeys.insert(fd.HeaderKey);
            }
            SeenSignatures.insert(fd.Name + "#" + std::to_string(fd.Parameter.size()));
        }
        for (const auto& f : FileNames) {
            bool isG = (f.rfind("global:", 0) == 0);
            std::string clean = isG ? f.substr(7) : (f.rfind("local:", 0) == 0 ? f.substr(6) : f);
            clean = stripBrackets(clean);
            if (!clean.empty()) {
                std::string resolved = clean;
                if (std::filesystem::exists(clean, ec)) resolved = std::filesystem::weakly_canonical(clean, ec).generic_string();
                ActiveHeaderFiles.push_back(resolved);
                ActiveHeaderIncludes.push_back(isG ? ("<" + clean + ">") : ("\"" + resolved + "\""));
            }
        }
        return true;
    }

    void parseHeaderFiles(const std::vector<std::string>& FileNames, std::string SFile, bool Erase) {
        std::vector<LibHeaderSpec> specs;
        specs.reserve(FileNames.size());
        for (const auto& f : FileNames) {
            if (f.rfind("global:", 0) == 0) {
                specs.push_back(LibHeaderSpec{ f.substr(7), true });
            } else if (f.rfind("local:", 0) == 0) {
                specs.push_back(LibHeaderSpec{ f.substr(6), false });
            } else {
                specs.push_back(LibHeaderSpec{ f, false });
            }
        }
        parseHeaderSpecsIncremental(specs, std::move(SFile), Erase);
    }

    std::string buildAstJson() const {
        std::string json = "[";
        for (size_t i = 0; i < ParsedFunctions.size(); ++i) {
            const auto& FD = ParsedFunctions[i];
            if (i > 0) json += ",";
            json += "{\"Kind\":\"Function\",\"Name\":\"" + jsonEscapeAst(FD.Name) +
                "\",\"Type\":\"" + jsonEscapeAst(FD.Type) +
                "\",\"Access\":\"" + jsonEscapeAst(FD.Access) +
                "\",\"Header\":\"" + jsonEscapeAst(FD.Header) +
                "\",\"HeaderKey\":\"" + jsonEscapeAst(FD.HeaderKey) +
                "\",\"Workspace\":\"" + jsonEscapeAst(FD.Workspace.empty() ? "coding" : FD.Workspace) +
                "\",\"Loaded\":" + std::string(FD.Loaded ? "true" : "false") +
                ",\"Parameter\":[";
            for (size_t j = 0; j < FD.Parameter.size(); ++j) {
                if (j > 0) json += ",";
                json += "{\"Type\":\"" + jsonEscapeAst(FD.Parameter[j][0]) +
                    "\",\"Name\":\"" + jsonEscapeAst(FD.Parameter[j][1]) +
                    "\",\"Constant\":\"" + jsonEscapeAst(FD.Parameter[j][2]) + "\"}";
            }
            json += "],\"Description\":\"" + jsonEscapeAst(FD.Description) + "\"}";
        }
        json += "]";
        return json;
    }

    void loadOpenClLibraryFile() {
        for (const auto& fd : ParsedFunctions) {
            if (toLowerCopy(fd.Header) == "gpu_lib.h") return;
        }
        std::vector<std::filesystem::path> candidates = {
            flow_paths::getAppDataDir() / "Externals" / "Global Base" / "gpu_lib.h",
            flow_paths::getExecutableDir() / "appData" / "Externals" / "Global Base" / "gpu_lib.h"
        };
        std::filesystem::path gpuLibPath;
        std::error_code ec;
        for (const auto& c : candidates) {
            if (std::filesystem::exists(c, ec) && std::filesystem::is_regular_file(c, ec)) {
                gpuLibPath = std::filesystem::weakly_canonical(c, ec);
                if (ec) gpuLibPath = c;
                break;
            }
        }
        if (gpuLibPath.empty()) return;

        std::filesystem::path tmpDir = flow_paths::getWritableDataDir() / "GpuTemp";
        std::filesystem::create_directories(tmpDir, ec);
        std::filesystem::path wrapPath = tmpDir / "gpu_lib_ast_wrap.c";
        {
            std::string inc = gpuLibPath.generic_string();
            std::ofstream ofs(wrapPath, std::ios::trunc);
            if (!ofs) return;
            ofs << "#define FLOW_AST_SCAN 1\n"
                << "#define __kernel\n#define kernel\n#define __global\n#define global\n"
                << "#define __local\n#define local\n#define __constant\n#define constant\n"
                << "#define __private\n#define private\n"
                << "typedef unsigned char uchar;\ntypedef unsigned int uint;\ntypedef unsigned long ulong;\n"
                << "typedef unsigned long long flow_size_t;\n"
                << "flow_size_t get_global_id(uint);\n"
                << "float fmin(float, float); float fmax(float, float); float exp(float); float sqrt(float);\n"
                << "#include \"" << inc << "\"\n";
        }

        struct GpuLibVisit {
            std::vector<FunctionData>* out;
            std::unordered_set<std::string> seen;
        } vctx{ &ParsedFunctions, {} };

        CXIndex idx = clang_createIndex(0, 0);
        const char* args[] = { "-x", "c", "-std=c99" };
        CXTranslationUnit tu = clang_parseTranslationUnit(
            idx, wrapPath.string().c_str(), args, 3, nullptr, 0, CXTranslationUnit_SkipFunctionBodies
        );
        if (tu) {
            clang_visitChildren(clang_getTranslationUnitCursor(tu), [](CXCursor cursor, CXCursor, CXClientData cd) {
                if (clang_getCursorKind(cursor) != CXCursor_FunctionDecl) return CXChildVisit_Continue;
                CXFile f = nullptr;
                clang_getSpellingLocation(clang_getCursorLocation(cursor), &f, nullptr, nullptr, nullptr);
                if (!f) return CXChildVisit_Continue;
                CXString fs = clang_getFileName(f);
                const char* fraw = clang_getCString(fs);
                std::string fstr = fraw ? toLowerCopy(fraw) : "";
                clang_disposeString(fs);
                if (fstr.size() < 9 || fstr.compare(fstr.size() - 9, 9, "gpu_lib.h") != 0) {
                    return CXChildVisit_Continue;
                }

                auto* ctx = static_cast<GpuLibVisit*>(cd);
                CXString cname = clang_getCursorSpelling(cursor);
                const char* rawName = clang_getCString(cname);
                std::string fnName = rawName ? rawName : "";
                clang_disposeString(cname);
                if (fnName.empty() || fnName[0] == '_' || !ctx->seen.insert(fnName).second) return CXChildVisit_Continue;

                FunctionData fd{};
                fd.Name = fnName;
                CXType fnType = clang_getCursorType(cursor);
                CXType resType = clang_getResultType(fnType);
                CXString resStr = clang_getTypeSpelling(resType);
                fd.Type = clang_getCString(resStr) ? clang_getCString(resStr) : "void";
                clang_disposeString(resStr);

                CXString rawComment = clang_Cursor_getRawCommentText(cursor);
                const char* cmt = clang_getCString(rawComment);
                if (cmt && cmt[0]) {
                    fd.Description = cmt;
                } else {
                    fd.Description = "OpenCL C99 gpu_lib.h function (" + fd.Type + " " + fnName + ").";
                }
                clang_disposeString(rawComment);

                fd.Access = "public";
                fd.Header = "gpu_lib.h";
                fd.HeaderKey = "gpu:gpu_lib.h";
                fd.Workspace = "gpu";
                fd.Loaded = true;

                int argc = clang_Cursor_getNumArguments(cursor);
                if (argc < 0) argc = 0;
                fd.Parameter.resize(argc);
                for (int i = 0; i < argc; ++i) {
                    CXCursor ac = clang_Cursor_getArgument(cursor, i);
                    CXString an = clang_getCursorDisplayName(ac);
                    const char* araw = clang_getCString(an);
                    fd.Parameter[i][1] = (araw && araw[0]) ? araw : ("arg" + std::to_string(i));
                    clang_disposeString(an);
                    CXType at = clang_getCursorType(ac);
                    fd.Parameter[i][2] = clang_isConstQualifiedType(at) ? "true" : "false";
                    CXString ats = clang_getTypeSpelling(at);
                    fd.Parameter[i][0] = clang_getCString(ats) ? clang_getCString(ats) : "float";
                    clang_disposeString(ats);
                }

                ctx->out->push_back(std::move(fd));
                return CXChildVisit_Continue;
            }, &vctx);
            clang_disposeTranslationUnit(tu);
        }
        clang_disposeIndex(idx);
    }

    void appendOpenClGpuBuiltinsIfMissing() {
        loadOpenClLibraryFile();
        for (const auto& fd : ParsedFunctions) {
            if (fd.Header == "opencl_c99") return;
        }
        auto addGpu = [&](const char* name, const char* rtype, const char* desc, std::vector<std::array<std::string, 3>> params) {
            FunctionData fd{};
            fd.Name = name;
            fd.Type = rtype;
            fd.Access = "public";
            fd.Header = "opencl_c99";
            fd.HeaderKey = "gpu:opencl_c99";
            fd.Workspace = "gpu";
            fd.Loaded = true;
            fd.Description = desc;
            fd.Parameter = std::move(params);
            ParsedFunctions.push_back(std::move(fd));
        };
        addGpu("get_global_id",   "int",    "Returns unique global work-item ID along dimension (0..2).", {{"int","dim","false"}});
        addGpu("get_local_id",    "int",    "Returns local work-item ID inside the workgroup.", {{"int","dim","false"}});
        addGpu("get_group_id",    "int",    "Returns workgroup index along dimension.", {{"int","dim","false"}});
        addGpu("get_global_size", "int",    "Returns total number of global work-items.", {{"int","dim","false"}});
        addGpu("get_local_size",  "int",    "Returns workgroup size along dimension.", {{"int","dim","false"}});
        addGpu("sin",             "double", "OpenCL C99 sine function.", {{"double","x","false"}});
        addGpu("cos",             "double", "OpenCL C99 cosine function.", {{"double","x","false"}});
        addGpu("tan",             "double", "OpenCL C99 tangent function.", {{"double","x","false"}});
        addGpu("sqrt",            "double", "OpenCL C99 square root.", {{"double","x","false"}});
        addGpu("rsqrt",           "double", "OpenCL C99 fast inverse square root (1/sqrt(x)).", {{"double","x","false"}});
        addGpu("pow",             "double", "OpenCL C99 power (x^y).", {{"double","x","false"},{"double","y","false"}});
        addGpu("exp",             "double", "OpenCL C99 base-e exponential.", {{"double","x","false"}});
        addGpu("log",             "double", "OpenCL C99 natural logarithm.", {{"double","x","false"}});
        addGpu("fabs",            "double", "OpenCL C99 floating-point absolute value.", {{"double","x","false"}});
        addGpu("fmin",            "double", "OpenCL C99 minimum of x and y.", {{"double","x","false"},{"double","y","false"}});
        addGpu("fmax",            "double", "OpenCL C99 maximum of x and y.", {{"double","x","false"},{"double","y","false"}});
        addGpu("fma",             "double", "OpenCL C99 fused multiply-add (a*b + c).", {{"double","a","false"},{"double","b","false"},{"double","c","false"}});
        addGpu("clamp",           "double", "OpenCL C99 clamp x to [minval, maxval].", {{"double","x","false"},{"double","minval","false"},{"double","maxval","false"}});
        addGpu("mix",             "double", "OpenCL C99 linear blend x + (y - x) * a.", {{"double","x","false"},{"double","y","false"},{"double","a","false"}});
        addGpu("floor",           "double", "OpenCL C99 floor.", {{"double","x","false"}});
        addGpu("ceil",            "double", "OpenCL C99 ceiling.", {{"double","x","false"}});
    }

    bool markFunctionLoaded(const std::string& fnName, const std::string& astSaveFile, bool isLoaded = true) {
        bool changed = false;
        for (auto& fd : ParsedFunctions) {
            if (fd.Name == fnName && fd.Loaded != isLoaded) {
                fd.Loaded = isLoaded;
                changed = true;
            }
        }
        if (changed) {
            rewriteAstFile(astSaveFile.empty() ? SaveFile : astSaveFile);
        }
        return changed;
    }

    void markHeaderLoadedState(const std::string& headerKey, const std::string& astSaveFile, bool isLoaded) {
        bool changed = false;
        for (auto& fd : ParsedFunctions) {
            std::string lh = toLowerCopy(fd.Header);
            if (lh == "g1.hpp" || lh == "gpu_lib.h" || lh == "opencl_c99") continue;
            if ((headerKey.empty() || fd.HeaderKey == headerKey) && fd.Loaded != isLoaded) {
                fd.Loaded = isLoaded;
                changed = true;
            }
        }
        if (changed) {
            rewriteAstFile(astSaveFile.empty() ? SaveFile : astSaveFile);
        }
    }

private:
    void FunctionVisitor(CXCursor cursor) {
        FunctionData FD{};

        CXString name = clang_getCursorSpelling(cursor);
        const char* rawName = clang_getCString(name);
        FD.Name = rawName ? rawName : "";
        clang_disposeString(name);

        // Skip internal/private compiler symbols, operators, and leading-underscore CRT helpers
        if (FD.Name.empty() || FD.Name[0] == '_' || FD.Name.rfind("operator", 0) == 0) {
            return;
        }

        CXType cursorType = clang_getCursorType(cursor);
        if (clang_isFunctionTypeVariadic(cursorType)) {
            return;
        }
        CXType type = clang_getResultType(cursorType);
        CXString typeStr = clang_getTypeSpelling(type);
        FD.Type = clang_getCString(typeStr) ? clang_getCString(typeStr) : "";
        clang_disposeString(typeStr);

        CXString RawDescription = clang_Cursor_getRawCommentText(cursor);
        const char* DesStr = clang_getCString(RawDescription);
        if (DesStr) FD.Description = DesStr;
        clang_disposeString(RawDescription);

        CX_CXXAccessSpecifier access = clang_getCXXAccessSpecifier(cursor);
        switch (access) {
        case CX_CXXPublic: FD.Access = "public"; break;
        case CX_CXXPrivate: FD.Access = "private"; break;
        default: FD.Access = "public"; break;
        }

        int args_len = clang_Cursor_getNumArguments(cursor);
        if (args_len < 0) args_len = 0;

        // Deduplicate C/C++ overloads with same name and arity cleanly
        const std::string sigKey = FD.Name + "#" + std::to_string(args_len);
        if (!SeenSignatures.insert(sigKey).second) {
            return;
        }

        FD.Parameter.resize(args_len);
        for (int i = 0; i < args_len; i++) {
            CXCursor argCursor = clang_Cursor_getArgument(cursor, i);
            CXString argName = clang_getCursorDisplayName(argCursor);
            const char* aName = clang_getCString(argName);
            FD.Parameter[i][1] = (aName && aName[0]) ? aName : ("arg" + std::to_string(i));
            clang_disposeString(argName);

            CXType argType = clang_getCursorType(argCursor);
            bool isRef = (argType.kind == CXType_LValueReference || argType.kind == CXType_RValueReference);
            CXType baseType = isRef ? clang_getPointeeType(argType) : argType;

            FD.Parameter[i][2] = clang_isConstQualifiedType(argType) ? "true" : "false";

            CXString argTypeStr = clang_getTypeSpelling(baseType);
            FD.Parameter[i][0] = clang_getCString(argTypeStr) ? clang_getCString(argTypeStr) : "auto";
            clang_disposeString(argTypeStr);
        }

        FD.Header = CurrentHeaderLabel;
        FD.HeaderKey = CurrentHeaderKey;
        FD.Workspace = CurrentWorkspace.empty() ? "coding" : CurrentWorkspace;
        FD.Loaded = (toLowerCopy(CurrentHeaderLabel) == "g1.hpp");
        ParsedFunctions.push_back(std::move(FD));
    }
};
