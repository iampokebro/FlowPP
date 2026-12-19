#pragma once
#include <iostream>
#include <cstring>
#include <vector>
#include <cstdint>
#include <algorithm>
#include <filesystem>
#include <unordered_map>
#include <unordered_set>

#include "../../Functionlity/ManagerVariable/ManagerVariable.h"
#include "../../PlatformPaths.h"

#include "StringParser.h"

using namespace std::literals;

inline std::string resolveManagerVariableHeaderPath() {
    namespace fs = std::filesystem;
    std::error_code ec;
    const fs::path bundled = flow_paths::getAppDataDir() / "Backend" / "Include" / "ManagerVariable.h";
    if (fs::exists(bundled, ec)) {
        return fs::weakly_canonical(bundled, ec).generic_string();
    }

    const fs::path rel = fs::path("Backend") / "Functionlity" / "ManagerVariable" / "ManagerVariable.h";
    const fs::path candidates[] = {
        flow_paths::getExecutableDir() / "appData" / "Backend" / "Include" / "ManagerVariable.h",
        fs::current_path() / "appData" / "Backend" / "Include" / "ManagerVariable.h",
        fs::current_path() / ".." / ".." / "Flow++" / rel,
        fs::current_path() / rel,
        fs::current_path() / "Flow++" / rel,
        fs::path(__FILE__).parent_path().parent_path().parent_path() / rel
    };
    for (const auto& cand : candidates) {
        if (fs::exists(cand, ec)) {
            return fs::weakly_canonical(cand, ec).generic_string();
        }
    }
    return bundled.generic_string();
}

inline std::string cpath = std::filesystem::current_path().generic_string();

inline std::vector<std::string> APath = 
    { "\"" + resolveManagerVariableHeaderPath() + "\"",
        "<cstring>",
        "<cstdint>",
        "<iostream>",
        "<sstream>",
        "<string>",
        "<vector>",
        "<cmath>",
        "<algorithm>"
    };

using BangExpandHook = bool(*)(
    std::string& code,
    std::vector<std::string>& extraIncludes,
    uint16_t callerScopeId,
    const std::string& priorityRaw,
    std::string& errorOut
);
inline BangExpandHook& getBangExpandHook() {
    static BangExpandHook hook = nullptr;
    return hook;
}

///started at 11/11/2026 DD/MM/YYYY
///ended at 13/11/2026 DD/MM/YY

///user manual,
///create a function area display button and code area
///one input, talking address of local
///one output giving output return, you can use local itself

///i thinks its overall complete

struct ImportData {
    uint8_t type = 0;
    std::string name = "";
};

inline std::vector<std::string> splitIncludeTokens(const std::string& raw) {
    std::vector<std::string> tokens;
    std::string cur;
    bool inQuote = false;
    char quoteChar = '\0';

    auto flush = [&]() {
        std::string t = trim(cur);
        cur.clear();
        if (!t.empty()) tokens.push_back(t);
    };

    for (size_t i = 0; i < raw.size(); ++i) {
        char c = raw[i];
        if (!inQuote && (c == '"' || c == '<')) {
            inQuote = true;
            quoteChar = (c == '<') ? '>' : '"';
            cur.push_back(c);
        } else if (inQuote && c == quoteChar) {
            cur.push_back(c);
            inQuote = false;
        } else if (!inQuote && (c == ',' || c == ';' || c == '\n' || c == '\r')) {
            flush();
        } else {
            cur.push_back(c);
        }
    }
    flush();
    return tokens;
}

inline std::string formatIncludeSpec(const std::string& rawToken, const std::string& projectDir = "") {
    namespace fs = std::filesystem;
    std::string t = trim(rawToken);
    if (t.empty()) return "";

    if (t.rfind("#include", 0) == 0) {
        t = trim(t.substr(8));
        if (t.empty()) return "";
    }

    auto ieq = [](const std::string& a, const char* b) {
        std::string al = a;
        std::transform(al.begin(), al.end(), al.begin(), [](unsigned char ch) { return static_cast<char>(std::tolower(ch)); });
        return al == b;
    };

    if (t.front() == '<' && t.back() == '>' && t.size() > 2) {
        std::string inner = t.substr(1, t.size() - 2);
        if (ieq(inner, "iostream.h")) return "<iostream>";
        return t;
    }
    if (t.front() == '"' && t.back() == '"' && t.size() > 2) {
        std::string inner = t.substr(1, t.size() - 2);
        std::error_code ec;
        if (fs::exists(inner, ec)) return "\"" + fs::weakly_canonical(inner, ec).generic_string() + "\"";
        if (!projectDir.empty() && fs::exists(fs::path(projectDir) / inner, ec)) {
            return "\"" + fs::weakly_canonical(fs::path(projectDir) / inner, ec).generic_string() + "\"";
        }
        return t;
    }

    std::error_code ec;
    if (fs::exists(t, ec)) {
        return "\"" + fs::weakly_canonical(t, ec).generic_string() + "\"";
    }
    if (!projectDir.empty()) {
        fs::path projCand = fs::path(projectDir) / t;
        if (fs::exists(projCand, ec)) {
            return "\"" + fs::weakly_canonical(projCand, ec).generic_string() + "\"";
        }
    }

    if (ieq(t, "iostream.h")) return "<iostream>";
    if (t.find('/') != std::string::npos || t.find('\\') != std::string::npos || t.find(':') != std::string::npos) {
        return "\"" + t + "\"";
    }
    return "<" + t + ">";
}

inline std::vector<std::string> expandIncludeEntries(
    const std::string& rawImports,
    const std::unordered_map<std::string, std::vector<std::string>>& includeGroups,
    const std::string& projectDir,
    std::unordered_set<std::string>& visitedGroups,
    int depth = 0
) {
    std::vector<std::string> resolved;
    if (depth > 8) return resolved;

    for (const std::string& tok : splitIncludeTokens(rawImports)) {
        if (!tok.empty() && tok.front() == '$' && tok.size() > 1) {
            std::string grp = tok.substr(1);
            if (!visitedGroups.insert(grp).second) continue;
            auto it = includeGroups.find(grp);
            if (it != includeGroups.end()) {
                for (const std::string& libSpec : it->second) {
                    auto nested = expandIncludeEntries(libSpec, includeGroups, projectDir, visitedGroups, depth + 1);
                    resolved.insert(resolved.end(), nested.begin(), nested.end());
                }
            }
            continue;
        }
        std::string formatted = formatIncludeSpec(tok, projectDir);
        if (!formatted.empty()) resolved.push_back(formatted);
    }
    return resolved;
}

inline bool containsCppReturnKeyword(const std::string& code) {
    const size_t n = code.size();
    size_t i = 0;
    auto isIdent = [](char c) {
        return std::isalnum(static_cast<unsigned char>(c)) || c == '_';
    };
    while (i < n) {
        char c = code[i];
        if (c == '/' && i + 1 < n && code[i + 1] == '/') {
            size_t end = code.find('\n', i);
            i = (end == std::string::npos) ? n : end;
            continue;
        }
        if (c == '/' && i + 1 < n && code[i + 1] == '*') {
            size_t end = code.find("*/", i + 2);
            i = (end == std::string::npos) ? n : end + 2;
            continue;
        }
        if (c == '"' || c == '\'') {
            char q = c;
            ++i;
            while (i < n) {
                char qc = code[i++];
                if (qc == '\\' && i < n) { ++i; continue; }
                if (qc == q) break;
            }
            continue;
        }
        if (i + 6 <= n && code.compare(i, 6, "return") == 0) {
            bool leftOk = (i == 0 || !isIdent(code[i - 1]));
            bool rightOk = (i + 6 == n || !isIdent(code[i + 6]));
            if (leftOk && rightOk) return true;
        }
        ++i;
    }
    return false;
}

inline std::string wrapFlowBodyWithReturn(const std::string& body, const std::string& retType) {
    std::string trimmed = trim(retType);
    std::string cRet = (trimmed == "string" || trimmed == "std::string")
        ? "std::string"
        : (trimmed.empty() ? "void" : trimmed);

    if (containsCppReturnKeyword(body)) {
        if (cRet != "void") {
            return "auto __flow_ret_val = ([&]() -> " + cRet + " {\n" + body +
                "\n})();\nLocal->setC(\"Return\");\n*Local = __flow_ret_val;\n";
        }
        return "([&]() -> void {\n" + body + "\n})();\n";
    }
    return body;
}

class Function {
public:
    uint8_t id = 0;
    uint16_t scopeId = 1;
    std::string Priority = "";
    std::string ExportSymbol = "";
    std::string CompileError = "";
    std::string FuncName = "";
    std::string FuncGroup = "";
    std::string retname = "";
    std::string retType = "int";
    std::string Imports = "";
    std::string Code = "";
    ManagerVariable *Local = nullptr;
    ManagerVariable *Global = nullptr;
    std::vector<std::string> ResolvedIncludes;

    //int, double, float, char, const char*, bool
    std::vector<ImportData> ImportDataS; // kept for Return compatibility

    void parseImport(
        const std::vector<std::string>& globalIncludes = {},
        const std::unordered_map<std::string, std::vector<std::string>>& includeGroups = {},
        const std::string& projectDir = "",
        bool includeEntireProject = false
    ) {
        ImportDataS.clear();
        ResolvedIncludes.clear();
        std::unordered_set<std::string> seen;

        auto pushUnique = [&](const std::string& incSpec) {
            if (incSpec.empty()) return;
            if (seen.insert(incSpec).second) ResolvedIncludes.push_back(incSpec);
        };

        for (const std::string& baseInc : APath) {
            pushUnique(baseInc);
        }
        for (const std::string& gInc : globalIncludes) {
            std::unordered_set<std::string> vis;
            for (const auto& s : expandIncludeEntries(gInc, includeGroups, projectDir, vis)) {
                pushUnique(s);
            }
        }
        if (includeEntireProject && !projectDir.empty()) {
            namespace fs = std::filesystem;
            std::error_code ec;
            for (const auto& entry : fs::recursive_directory_iterator(projectDir, fs::directory_options::skip_permission_denied, ec)) {
                if (!entry.is_regular_file(ec)) continue;
                std::string ext = entry.path().extension().string();
                std::transform(ext.begin(), ext.end(), ext.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
                if (ext == ".h" || ext == ".hpp" || ext == ".hxx") {
                    pushUnique("\"" + fs::weakly_canonical(entry.path(), ec).generic_string() + "\"");
                }
            }
        }

        std::unordered_set<std::string> vis;
        for (const auto& s : expandIncludeEntries(Imports, includeGroups, projectDir, vis)) {
            pushUnique(s);
        }
    }

    //Now Parameter are known so storing it in Local ManagerVariable
    void initManagerVar(ManagerVariable* targetLocal = nullptr) {
        ManagerVariable* target = targetLocal ? targetLocal : Local;
        if (!target) return;

        for (const ImportData& ID : ImportDataS) {
            auto it = target->Handler.find(ID.name);
            if (it != target->Handler.end()) continue;
            
            Var V{};
            V.type = ID.type;
            target->Handler[ID.name] = V;
        }

        if (!retType.empty() && retType != "void") {
            std::string rt = retType;
            uint8_t targetType = getTypeCode(rt);
            auto existingIt = target->Handler.find("Return");
            if (existingIt == target->Handler.end() || existingIt->second.type != targetType) {
                target->delVar("Return");
                Var V{};
                V.type = targetType;
                if (targetType == static_cast<uint8_t>(VarIds::String)) {
                    target->createVar("Return", "", false);
                } else {
                    target->Handler["Return"] = V;
                }
            }
        }
    }

    //dont use before initManagerVar
    void setReturn(std::string Type) {
        retType = Type;
        Var V{};
        V.type = getTypeCode(Type);

        retname = "Return" + std::to_string(static_cast<int>(id));

        if (Local)  Local->Handler[retname] = V;
    }



public:
    void parseFn() {
        auto isIdentStart = [](char c) {
            return std::isalpha(static_cast<unsigned char>(c)) || c == '_';
        };
        auto isIdentChar = [](char c) {
            return std::isalnum(static_cast<unsigned char>(c)) || c == '_';
        };

        std::string out;
        out.reserve(Code.size() + 32);
        const size_t n = Code.size();
        size_t i = 0;

        while (i < n) {
            char c = Code[i];
            if (c == '/' && i + 1 < n && Code[i + 1] == '/') {
                size_t end = Code.find('\n', i);
                if (end == std::string::npos) end = n;
                out.append(Code, i, end - i);
                i = end;
                continue;
            }
            if (c == '/' && i + 1 < n && Code[i + 1] == '*') {
                size_t end = Code.find("*/", i + 2);
                end = (end == std::string::npos) ? n : (end + 2);
                out.append(Code, i, end - i);
                i = end;
                continue;
            }
            if (c == '"' || c == '\'') {
                char q = c;
                out.push_back(c);
                ++i;
                while (i < n) {
                    char qc = Code[i];
                    out.push_back(qc);
                    ++i;
                    if (qc == '\\' && i < n) {
                        out.push_back(Code[i]);
                        ++i;
                        continue;
                    }
                    if (qc == q) break;
                }
                continue;
            }
            if (c == '$' && i + 1 < n && isIdentStart(Code[i + 1])) {
                bool prevIsIdent = (i > 0 && isIdentChar(Code[i - 1]));
                if (!prevIsIdent) {
                    size_t j = i + 1;
                    while (j < n && isIdentChar(Code[j])) ++j;
                    // Chain struct member segments `.member` as long as `.member` is not a method call `(`
                    while (j + 1 < n && Code[j] == '.' && isIdentStart(Code[j + 1])) {
                        size_t k = j + 1;
                        while (k < n && isIdentChar(Code[k])) ++k;
                        size_t la = k;
                        while (la < n && (Code[la] == ' ' || Code[la] == '\t')) ++la;
                        if (la < n && Code[la] == '(') break;
                        j = k;
                    }
                    std::string varName = Code.substr(i + 1, j - (i + 1));
                    out += "Local->var(\"" + varName + "\")";
                    i = j;
                    continue;
                }
            }
            out.push_back(c);
            ++i;
        }
        Code = std::move(out);
    }

    void convertFn() {
        std::string header = "#ifndef FLOW_SMART_FUNC_DLL\n#define FLOW_SMART_FUNC_DLL\n#endif\n";
        const std::vector<std::string>& incList = ResolvedIncludes.empty() ? APath : ResolvedIncludes;
        for (const std::string& P : incList) {
            if (!P.empty() && (P.front() == '"' || P.front() == '<')) {
                header += "#include " + P + "\n";
            }
            else {
                header += "#include \"" + P + "\"\n";
            }
        }

        if (ExportSymbol.empty()) {
            std::string safe = "__flow_sf_";
            for (unsigned char ch : FuncName) {
                if (std::isalnum(ch) || ch == '_') safe.push_back(static_cast<char>(ch));
                else safe.push_back('_');
            }
            if (safe == "__flow_sf_") safe += "fn";
            ExportSymbol = safe;
        }

        const std::string wrappedBody = wrapFlowBodyWithReturn(Code, retType);

        Code = header +
            "#if defined(_WIN32)\n"
            "#define FLOW_FN_EXPORT __declspec(dllexport)\n"
            "#else\n"
            "#define FLOW_FN_EXPORT __attribute__((visibility(\"default\")))\n"
            "#endif\n"
            "extern \"C\" FLOW_FN_EXPORT void " + ExportSymbol +
            "(ManagerVariable* Local = nullptr, ManagerVariable* Global = nullptr) {\n" +
            "if (Local != nullptr) {\n" +
            wrappedBody +
            "\n     }" +
            "\n}";
    }
     
public:
    ///Future Developer,
    ///mode = 0 fast mode, where function is skipped completely
    ///mode = 1 memory mode, Normal Mode
    ///mode = 2 skip ParseImport, cause no need of that
    void ParaCompile(uint8_t mode = 1) {
        if (mode == 0) return;
        if (mode != 2) parseImport();//pure compilation
        initManagerVar();//while running
        ImportDataS.clear();
    }

    void FnCompile(
        uint8_t mode = 1,
        const std::vector<std::string>& globalIncludes = {},
        const std::unordered_map<std::string, std::vector<std::string>>& includeGroups = {},
        const std::string& projectDir = "",
        bool includeEntireProject = false
    ) {
        (void)mode;
        CompileError.clear();
        parseImport(globalIncludes, includeGroups, projectDir, includeEntireProject);
        if (auto hook = getBangExpandHook()) {
            hook(Code, ResolvedIncludes, scopeId, Priority, CompileError);
        }
        parseFn();
        convertFn();
    }

    void Compile(
        uint8_t Pmode = 1,
        uint8_t FNmode = 0,
        const std::vector<std::string>& globalIncludes = {},
        const std::unordered_map<std::string, std::vector<std::string>>& includeGroups = {},
        const std::string& projectDir = "",
        bool includeEntireProject = false
    ) {
        (void)Pmode;
        FnCompile(FNmode, globalIncludes, includeGroups, projectDir, includeEntireProject);
    }

private:

};
