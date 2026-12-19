#pragma once

#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <sstream>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <vector>

#ifndef CL_TARGET_OPENCL_VERSION
#define CL_TARGET_OPENCL_VERSION 120
#endif
#include <CL/cl.h>

#include "FlowValidator.h"
#include "PlatformPaths.h"
#include "StandaloneBuilder.h"
#include "WorkspaceSerializer.h"

#if defined(_WIN32)
  #ifndef NOMINMAX
    #define NOMINMAX
  #endif
  #include <windows.h>
  #include <shellapi.h>
#else
  #include <dlfcn.h>
#endif

namespace flow_headless {

struct HealthReport {
    bool ok = false;
    std::string exeDir;
    std::string appDataDir;
    bool appDataOk = false;
    bool rmluiAssetsOk = false;
    bool jitDllOk = false;
    bool libclangOk = false;
    int openclDeviceCount = 0;
    std::string openclSummary;
    std::vector<flow_build::CompilerCandidate> compilers;
};

inline HealthReport collectHealthReport() {
    namespace fs = std::filesystem;
    std::error_code ec;
    HealthReport r;
    const fs::path exeDir = flow_paths::getExecutableDir();
    const fs::path appData = flow_paths::getAppDataDir();
    r.exeDir = exeDir.generic_string();
    r.appDataDir = appData.generic_string();
    r.rmluiAssetsOk = fs::exists(appData / "RmlUI" / "flow_ide.rml", ec) && fs::exists(appData / "RmlUI" / "flow_ide.rcss", ec);
    r.appDataOk = r.rmluiAssetsOk || fs::exists(appData / "Frontend" / "index.html", ec);

#if defined(_WIN32)
    r.jitDllOk = fs::exists(exeDir / "FlyClangJIT.dll", ec) || fs::exists(appData / "FlyClangJIT.dll", ec);
    r.libclangOk = fs::exists(exeDir / "libclang.dll", ec);
#else
    r.jitDllOk = fs::exists(exeDir / "libFlyClangJIT.so", ec) || fs::exists(appData / "libFlyClangJIT.so", ec);
    r.libclangOk = fs::exists(exeDir / "libclang.so", ec);
#endif

    r.compilers = flow_build::discoverCompilers();

    // Dynamic OpenCL device discovery (never hard-fails if driver is missing)
    std::vector<std::string> devNames;
#if defined(_WIN32)
    HMODULE clLib = LoadLibraryA("OpenCL.dll");
    auto pGetPlatforms = clLib ? reinterpret_cast<decltype(&::clGetPlatformIDs)>(GetProcAddress(clLib, "clGetPlatformIDs")) : nullptr;
    auto pGetDevices = clLib ? reinterpret_cast<decltype(&::clGetDeviceIDs)>(GetProcAddress(clLib, "clGetDeviceIDs")) : nullptr;
    auto pGetDevInfo = clLib ? reinterpret_cast<decltype(&::clGetDeviceInfo)>(GetProcAddress(clLib, "clGetDeviceInfo")) : nullptr;
#else
    void* clLib = dlopen("libOpenCL.so.1", RTLD_LAZY);
    if (!clLib) clLib = dlopen("libOpenCL.so", RTLD_LAZY);
    auto pGetPlatforms = clLib ? reinterpret_cast<decltype(&::clGetPlatformIDs)>(dlsym(clLib, "clGetPlatformIDs")) : nullptr;
    auto pGetDevices = clLib ? reinterpret_cast<decltype(&::clGetDeviceIDs)>(dlsym(clLib, "clGetDeviceIDs")) : nullptr;
    auto pGetDevInfo = clLib ? reinterpret_cast<decltype(&::clGetDeviceInfo)>(dlsym(clLib, "clGetDeviceInfo")) : nullptr;
#endif
    if (pGetPlatforms && pGetDevices && pGetDevInfo) {
        cl_uint numPlatforms = 0;
        if (pGetPlatforms(0, nullptr, &numPlatforms) == CL_SUCCESS && numPlatforms > 0) {
            std::vector<cl_platform_id> plats(numPlatforms);
            if (pGetPlatforms(numPlatforms, plats.data(), nullptr) == CL_SUCCESS) {
                for (cl_platform_id p : plats) {
                    cl_uint numDevs = 0;
                    if (pGetDevices(p, CL_DEVICE_TYPE_ALL, 0, nullptr, &numDevs) == CL_SUCCESS && numDevs > 0) {
                        std::vector<cl_device_id> devs(numDevs);
                        if (pGetDevices(p, CL_DEVICE_TYPE_ALL, numDevs, devs.data(), nullptr) == CL_SUCCESS) {
                            for (cl_device_id d : devs) {
                                char nameBuf[256] = {};
                                pGetDevInfo(d, CL_DEVICE_NAME, sizeof(nameBuf), nameBuf, nullptr);
                                if (nameBuf[0]) devNames.emplace_back(flow_validator::trimStr(nameBuf));
                                ++r.openclDeviceCount;
                            }
                        }
                    }
                }
            }
        }
    }
#if defined(_WIN32)
    if (clLib) FreeLibrary(clLib);
#else
    if (clLib) dlclose(clLib);
#endif

    if (devNames.empty()) {
        r.openclSummary = clLib ? "OpenCL.dll loaded (0 devices)" : "No OpenCL ICD found";
    } else {
        for (size_t i = 0; i < devNames.size(); ++i) {
            if (i > 0) r.openclSummary += "; ";
            r.openclSummary += devNames[i];
        }
    }

    r.ok = r.appDataOk && r.rmluiAssetsOk && r.jitDllOk && r.libclangOk && !r.compilers.empty();
    return r;
}

inline std::string buildHealthCheckJson() {
    const HealthReport r = collectHealthReport();
    std::string out = "{";
    out += "\"ok\":" + std::string(r.ok ? "true" : "false");
    out += ",\"uiBackend\":\"RmlUi-DX11\"";
    out += ",\"exeDir\":\"" + flow_validator::escapeJson(r.exeDir) + "\"";
    out += ",\"appDataDir\":\"" + flow_validator::escapeJson(r.appDataDir) + "\"";
    out += ",\"appDataOk\":" + std::string(r.appDataOk ? "true" : "false");
    out += ",\"rmluiAssetsOk\":" + std::string(r.rmluiAssetsOk ? "true" : "false");
    out += ",\"jitDllOk\":" + std::string(r.jitDllOk ? "true" : "false");
    out += ",\"libclangOk\":" + std::string(r.libclangOk ? "true" : "false");
    out += ",\"openclDeviceCount\":" + std::to_string(r.openclDeviceCount);
    out += ",\"openclSummary\":\"" + flow_validator::escapeJson(r.openclSummary) + "\"";
    out += ",\"compilers\":[";
    for (size_t i = 0; i < r.compilers.size(); ++i) {
        if (i > 0) out += ",";
        out += "{\"id\":\"" + std::string(r.compilers[i].isMsvc ? "msvc" : "cxx") +
               "\",\"label\":\"" + flow_validator::escapeJson(r.compilers[i].label) +
               "\",\"path\":\"" + flow_validator::escapeJson(r.compilers[i].path) + "\"}";
    }
    out += "]}";
    return out;
}

inline std::string sanitizeCppIdent(const std::string& raw, const std::string& fallback = "sym") {
    std::string out;
    out.reserve(raw.size());
    for (unsigned char c : raw) {
        if (std::isalnum(c) || c == '_') out.push_back(static_cast<char>(c));
        else out.push_back('_');
    }
    if (out.empty()) return fallback;
    if (std::isdigit(static_cast<unsigned char>(out[0]))) out.insert(out.begin(), '_');
    return out;
}

inline std::string mapSimpleCppType(const std::string& raw) {
    std::string t = flow_validator::trimStr(raw);
    if (t == "string" || t == "String" || t == "std::string") return "std::string";
    if (t == "bool" || t == "boolean") return "bool";
    if (t == "int" || t == "float" || t == "double" || t == "void") return t;
    if (t.empty()) return "double";
    return t;
}

inline std::string transpileFlowDirToCpp(
    const std::filesystem::path& wsDir,
    bool pauseOnExit = true,
    std::string* outError = nullptr,
    // Optional range execution: when fromNodeId is non-empty, starts emitting from that node; when toNodeId is non-empty, stops upon reaching toNodeId
    const std::string& fromNodeId = "",
    const std::string& toNodeId = ""
) {
    struct VarDef { std::string space; std::string name; std::string type; std::string val; };
    struct CodeDef { std::string name; std::string code; };
    struct SFuncDef { std::string name; std::string ret; std::string code; };
    struct InlineDef { std::string id; std::string space; std::string rType; std::string code; };

    bool hasDef = false, hasGraph = false;
    (void)0;
    std::string defsText = flow_ws::readTextFile(wsDir / "definitions.flow", &hasDef);
    std::string graphText = flow_ws::readTextFile(wsDir / "graph.flow", &hasGraph);
    if (!hasGraph) {
        if (outError) *outError = "graph.flow not found in " + wsDir.generic_string();
        return "";
    }

    struct StructFieldItem { std::string name; std::string type; };
    struct StructDeclItem { std::string name; std::vector<StructFieldItem> fields; };
    std::vector<VarDef> vars;
    std::vector<StructDeclItem> structs;
    std::vector<CodeDef> codes;
    std::vector<SFuncDef> sFuncs;
    std::unordered_map<std::string, InlineDef> inlines;
    std::vector<std::string> includes;
    bool defsPause = pauseOnExit;

    // Parse definitions.flow
    {
        std::istringstream iss(defsText);
        std::string line, blockKind, blockSpace;
        CodeDef curCode;
        SFuncDef curSf;
        InlineDef curInl;
        StructDeclItem curSt;
        while (std::getline(iss, line)) {
            std::string tr = flow_validator::trimStr(line);
            if (blockKind.empty()) {
                if (tr.empty() || tr[0] == '#' || flow_ws::isFlowSyncFlagLine(tr)) continue;
                if (tr.rfind("@flow-meta", 0) == 0) {
                    auto kv = flow_validator::parseKeyValueAttrs(tr);
                    if (kv.count("pauseOnExit") && (kv["pauseOnExit"] == "false" || kv["pauseOnExit"] == "0")) {
                        defsPause = false;
                    }
                } else if (tr.rfind("@pauseOnExit", 0) == 0) {
                    std::string rest = flow_validator::trimStr(tr.substr(12));
                    if (rest == "false" || rest == "0") defsPause = false;
                } else if (tr.rfind("@space ", 0) == 0) {
                    blockKind = "space";
                    blockSpace = flow_validator::readBlockHeaderName(tr.substr(7));
                } else if (tr.rfind("@code ", 0) == 0) {
                    auto kv = flow_validator::parseKeyValueAttrs(tr.substr(6));
                    if (kv["dim"] == "gpu") { blockKind = "skip"; continue; }
                    blockKind = "code";
                    curCode = { flow_validator::readBlockHeaderName(tr.substr(6)), "" };
                } else if (tr.rfind("@sfunc ", 0) == 0) {
                    auto kv = flow_validator::parseKeyValueAttrs(tr.substr(7));
                    if (kv["dim"] == "gpu") { blockKind = "skip"; continue; }
                    blockKind = "sfunc";
                    curSf = { flow_validator::readBlockHeaderName(tr.substr(7)), kv.count("ret") ? kv["ret"] : "void", "" };
                } else if (tr.rfind("@inline ", 0) == 0) {
                    auto kv = flow_validator::parseKeyValueAttrs(tr.substr(8));
                    blockKind = "inline";
                    curInl = {
                        flow_validator::readBlockHeaderName(tr.substr(8)),
                        kv.count("space") ? kv["space"] : "Global",
                        kv.count("rType") ? kv["rType"] : "void",
                        ""
                    };
                } else if (tr.rfind("@include ", 0) == 0) {
                    auto kv = flow_validator::parseKeyValueAttrs(tr);
                    for (const auto& p : kv) includes.push_back(p.second);
                } else if (tr.rfind("@struct ", 0) == 0) {
                    blockKind = "struct";
                    curSt = { flow_validator::readBlockHeaderName(tr.substr(8)), {} };
                } else if (tr.rfind("@graphfunc ", 0) == 0) {
                    blockKind = "skip";
                }
            } else if (tr == "@end") {
                if (blockKind == "code") codes.push_back(curCode);
                else if (blockKind == "sfunc") sFuncs.push_back(curSf);
                else if (blockKind == "inline") inlines[curInl.id] = curInl;
                else if (blockKind == "struct") structs.push_back(curSt);
                blockKind.clear();
            } else {
                if (blockKind == "struct" && tr.rfind("@field ", 0) == 0) {
                    std::string rest = flow_validator::trimStr(tr.substr(7));
                    size_t sp = rest.find_first_of(" \t");
                    std::string fn = sp == std::string::npos ? rest : rest.substr(0, sp);
                    auto kv = flow_validator::parseKeyValueAttrs(sp == std::string::npos ? "" : rest.substr(sp + 1));
                    if (!fn.empty()) curSt.fields.push_back({ fn, kv.count("type") ? kv["type"] : "int" });
                } else if (blockKind == "space" && tr.rfind("@var ", 0) == 0) {
                    std::string rest = flow_validator::trimStr(tr.substr(5));
                    size_t sp = rest.find_first_of(" \t");
                    std::string vn = sp == std::string::npos ? rest : rest.substr(0, sp);
                    auto kv = flow_validator::parseKeyValueAttrs(sp == std::string::npos ? "" : rest.substr(sp + 1));
                    if (vn != "Return") {
                        vars.push_back({ blockSpace, vn, kv.count("type") ? kv["type"] : "double", kv.count("val") ? kv["val"] : "" });
                    }
                } else if (blockKind == "code") {
                    curCode.code += line + "\n";
                } else if (blockKind == "sfunc") {
                    curSf.code += line + "\n";
                } else if (blockKind == "inline") {
                    curInl.code += line + "\n";
                }
            }
        }
    }

    // Parse graph.flow
    std::vector<flow_validator::FlowNodeDecl> nodes;
    std::vector<flow_validator::FlowWireDecl> wires;
    std::unordered_map<std::string, flow_validator::FlowNodeDecl> nodeById;
    {
        std::istringstream iss(graphText);
        std::string line;
        bool inWires = false;
        while (std::getline(iss, line)) {
            std::string tr = flow_validator::trimStr(line);
            if (tr.empty() || tr[0] == '#' || tr.rfind("@flow-meta", 0) == 0 || flow_ws::isFlowSyncFlagLine(tr)) continue;
            if (tr == "@wires") { inWires = true; continue; }
            if (tr == "@end") { inWires = false; continue; }
            if (inWires) {
                size_t arrow = tr.find("->");
                if (arrow == std::string::npos) continue;
                std::string left = flow_validator::trimStr(tr.substr(0, arrow));
                std::string right = flow_validator::trimStr(tr.substr(arrow + 2));
                size_t dl = left.find('.'), dr = right.find('.');
                if (dl != std::string::npos && dr != std::string::npos) {
                    wires.push_back({ left.substr(0, dl), left.substr(dl + 1), right.substr(0, dr), right.substr(dr + 1) });
                }
            } else if (tr.rfind("@node ", 0) == 0) {
                size_t arrowPos = tr.rfind("->");
                std::string head = flow_validator::trimStr(arrowPos != std::string::npos ? tr.substr(6, arrowPos - 6) : tr.substr(6));
                size_t colonPos = head.find(':');
                if (colonPos == std::string::npos) continue;
                std::string id = flow_validator::trimStr(head.substr(0, colonPos));
                std::string after = flow_validator::trimStr(head.substr(colonPos + 1));
                size_t spPos = after.find_first_of(" \t");
                flow_validator::FlowNodeDecl decl;
                decl.id = id;
                decl.kind = spPos == std::string::npos ? after : after.substr(0, spPos);
                decl.attrs = flow_validator::parseKeyValueAttrs(spPos == std::string::npos ? "" : after.substr(spPos + 1));
                nodeById[id] = decl;
                nodes.push_back(std::move(decl));
            }
        }
    }

    auto resolveVarSymbol = [&](const std::string& space, const std::string& vName) {
        std::string cleanV = sanitizeCppIdent(vName, "v");
        return (space.empty() || space == "Global") ? cleanV : ("Lc" + sanitizeCppIdent(space, "Local") + "_" + cleanV);
    };

    auto expandDollars = [&](const std::string& src) {
        std::string out;
        out.reserve(src.size());
        bool inStr = false;
        for (size_t i = 0; i < src.size(); ++i) {
            char c = src[i];
            if (inStr) {
                out.push_back(c);
                if (c == '\\' && i + 1 < src.size()) { out.push_back(src[++i]); continue; }
                if (c == '"') inStr = false;
                continue;
            }
            if (c == '"') { inStr = true; out.push_back(c); continue; }
            if ((c == '$' || c == '!') && i + 1 < src.size() && (std::isalpha(static_cast<unsigned char>(src[i + 1])) || src[i + 1] == '_')) {
                ++i;
                while (i < src.size() && (std::isalnum(static_cast<unsigned char>(src[i])) || src[i] == '_')) {
                    out.push_back(src[i++]);
                }
                --i;
                continue;
            }
            out.push_back(c);
        }
        return out;
    };

    // Map wires
    std::unordered_map<std::string, std::vector<flow_validator::FlowWireDecl>> outWires;
    std::unordered_map<std::string, flow_validator::FlowWireDecl> inWire;
    for (const auto& w : wires) {
        outWires[w.srcNode + "." + w.srcPin].push_back(w);
        inWire[w.dstNode + "." + w.dstPin] = w;
    }

    // Ensure CreateVar / UseStruct nodes declare vars even if authored solely via canvas nodes + type_in wires
    for (const auto& nd : nodes) {
        if (nd.kind == "CreateVar" || nd.kind == "UseStruct") {
            std::string vn = nd.attrs.count("varName") ? flow_validator::trimStr(nd.attrs.at("varName")) : "";
            if (vn.empty()) continue;
            std::string sp = nd.attrs.count("space") ? flow_validator::trimStr(nd.attrs.at("space")) : "Global";
            std::string vt = nd.attrs.count("varType") ? flow_validator::trimStr(nd.attrs.at("varType")) : "";
            auto itT = inWire.find(nd.id + ".type_in");
            if (itT != inWire.end() && nodeById.count(itT->second.srcNode)) {
                const auto& stNode = nodeById[itT->second.srcNode];
                if ((stNode.kind == "Struct" || stNode.kind == "StructInit") && stNode.attrs.count("name")) {
                    vt = stNode.attrs.at("name");
                }
            }
            if (vt.empty() && nd.attrs.count("parentStruct")) vt = nd.attrs.at("parentStruct");
            if (vt.empty()) vt = "int";
            bool exists = false;
            for (const auto& v : vars) {
                if (v.space == sp && v.name == vn) { exists = true; break; }
            }
            if (!exists) {
                vars.push_back({ sp, vn, vt, nd.attrs.count("val") ? nd.attrs.at("val") : "" });
            }
        }
    }

    std::unordered_map<std::string, std::string> resultVars;
    int seq = 0;
    auto resolveArgExpr = [&](const std::string& nid, const std::string& pin, const std::string& fallback, bool quotePlainText) {
        auto it = inWire.find(nid + "." + pin);
        if (it != inWire.end() && nodeById.count(it->second.srcNode)) {
            const auto& sn = nodeById[it->second.srcNode];
            if (sn.kind == "CreateVar" || sn.kind == "UseVar") {
                std::string sp = sn.attrs.count("space") ? sn.attrs.at("space") : "Global";
                std::string vn = sn.attrs.count("varName") ? sn.attrs.at("varName") : "var";
                return resolveVarSymbol(sp, vn);
            }
            if (resultVars.count(sn.id)) return resultVars[sn.id];
        }
        std::string tr = flow_validator::trimStr(fallback);
        if (tr.empty()) return std::string("0");
        if (quotePlainText && tr[0] != '"' && tr[0] != '$' && !std::isdigit(static_cast<unsigned char>(tr[0])) && tr[0] != '-' && tr != "true" && tr != "false") {
            return "\"" + flow_validator::escapeJson(tr) + "\"";
        }
        return expandDollars(tr);
    };

    std::ostringstream cpp;
    cpp << "// Generated by Flow++ Headless C++20 Compiler\n";
    cpp << "#include <iostream>\n#include <sstream>\n#include <string>\n#include <vector>\n#include <cmath>\n#include <stdexcept>\n#include <type_traits>\n";
    if (defsPause) {
        cpp << "#if defined(_WIN32)\n#include <conio.h>\n#define getch _getch\n#endif\n";
    }
    cpp << "\ntemplate <typename A, typename B> inline auto __flow_div(A x, B y) { if (y == 0) throw std::runtime_error(\"Division by zero\"); return x / y; }\n";
    cpp << "int Addition(int x, int y) { return x + y; }\n";
    cpp << "int Substract(int x, int y) { return x - y; }\n";
    cpp << "int Multiply(int x, int y) { return x * y; }\n";
    cpp << "int Divide(int x, int y) { if (y == 0) throw std::runtime_error(\"Division by zero\"); return x / y; }\n";
    cpp << "int Modulo(int x, int y) { if (y == 0) throw std::runtime_error(\"Modulo by zero\"); return x % y; }\n";
    cpp << "std::string Print(const std::string& t) { std::cout << t << std::endl; return t; }\n";
    cpp << "std::string Print(const char* t) { std::string s = t ? t : \"\"; std::cout << s << std::endl; return s; }\n";
    cpp << "std::string Print(double v) { std::ostringstream o; o << v; std::cout << o.str() << std::endl; return o.str(); }\n";
    cpp << "std::string Print(int v) { std::string s = std::to_string(v); std::cout << s << std::endl; return s; }\n";
    cpp << "std::string Print(bool v) { std::string s = v ? \"true\" : \"false\"; std::cout << s << std::endl; return s; }\n\n";

    for (const auto& st : structs) {
        cpp << "struct " << sanitizeCppIdent(st.name) << " {\n";
        for (const auto& fld : st.fields) {
            cpp << "    " << mapSimpleCppType(fld.type) << " " << sanitizeCppIdent(fld.name) << "{};\n";
        }
        cpp << "};\n\n";
    }
    for (const auto& c : codes) cpp << c.code << "\n";
    for (const auto& sf : sFuncs) {
        cpp << mapSimpleCppType(sf.ret) << " " << sanitizeCppIdent(sf.name) << "() {\n" << expandDollars(sf.code) << "\n}\n\n";
    }

    for (const auto& v : vars) {
        cpp << mapSimpleCppType(v.type) << " " << resolveVarSymbol(v.space, v.name) << ";\n";
    }

    std::unordered_set<std::string> visited;
    std::ostringstream body;
    bool hitStopTarget = false;
    auto emitChain = [&](auto& self, const std::string& srcId, const std::string& outPin, const std::string& indent) -> void {
        if (hitStopTarget) return;
        for (const auto& w : outWires[srcId + "." + outPin]) {
            if (!nodeById.count(w.dstNode)) continue;
            if (!visited.insert(w.dstNode).second) continue;
            const auto& n = nodeById[w.dstNode];
            auto emitNodeBody = [&](const flow_validator::FlowNodeDecl& nd, const std::string& ind) -> bool {
                if (nd.kind == "End") {
                    body << ind << "goto __flow_end;\n";
                    return false;
                }
                if (nd.kind == "UseVar") {
                    std::string sp = nd.attrs.count("space") ? nd.attrs.at("space") : "Global";
                    std::string vn = nd.attrs.count("varName") ? nd.attrs.at("varName") : "var";
                    std::string sym = resolveVarSymbol(sp, vn);
                    std::string ex = resolveArgExpr(nd.id, "var_in", nd.attrs.count("val") ? nd.attrs.at("val") : "0", false);
                    body << ind << sym << " = (" << ex << ");\n";
                    resultVars[nd.id] = sym;
                } else if (nd.kind == "CallFunc") {
                    std::string fn = sanitizeCppIdent(nd.attrs.count("fName") ? nd.attrs.at("fName") : "Print");
                    std::string a0 = nd.attrs.count("args") ? flow_validator::trimStr(nd.attrs.at("args")) : "";
                    if (a0.size() >= 2 && ((a0.front() == '[' && a0.back() == ']') || (a0.front() == '(' && a0.back() == ')'))) {
                        a0 = flow_validator::trimStr(a0.substr(1, a0.size() - 2));
                    }
                    if (a0.size() >= 2 && a0.front() == '"' && a0.back() == '"') {
                        std::string inner = flow_validator::unescapeQuotedAttr(a0.substr(1, a0.size() - 2));
                        if (!inner.empty() && (inner[0] == '$' || inner[0] == '!' || inner == "true" || inner == "false" || std::isdigit(static_cast<unsigned char>(inner[0])))) {
                            a0 = inner;
                        }
                    }
                    std::string ex0 = resolveArgExpr(nd.id, "arg_0", a0, fn == "Print");
                    std::string tmp = "__v" + std::to_string(++seq);
                    resultVars[nd.id] = tmp;
                    body << ind << "auto " << tmp << " = " << fn << "(" << ex0 << ");\n";
                } else if (nd.kind == "FunctionCall") {
                    std::string fn = sanitizeCppIdent(nd.attrs.count("fName") ? nd.attrs.at("fName") : "fn");
                    body << ind << fn << "();\n";
                } else if (nd.kind == "InlineCode" && inlines.count(nd.id)) {
                    const auto& inl = inlines[nd.id];
                    body << ind << "([&]() {\n" << expandDollars(inl.code) << "\n" << ind << "})();\n";
                } else if (nd.kind == "IfElse") {
                    std::string op = nd.attrs.count("op") ? nd.attrs.at("op") : "==";
                    std::string exA = resolveArgExpr(nd.id, "in_a", nd.attrs.count("valA") ? nd.attrs.at("valA") : "0", false);
                    std::string exB = resolveArgExpr(nd.id, "in_b", nd.attrs.count("valB") ? nd.attrs.at("valB") : "0", false);
                    body << ind << "if ((" << exA << ") " << op << " (" << exB << ")) {\n";
                    self(self, nd.id, "if_out", ind + "    ");
                    body << ind << "} else {\n";
                    self(self, nd.id, "else_out", ind + "    ");
                    body << ind << "}\n";
                    return false;
                } else if (nd.kind == "InspectedValue") {
                    auto findTargetSym = [&](auto& rself, const flow_validator::FlowNodeDecl& cur, int depth) -> std::string {
                        if (depth > 8) return "";
                        std::string vn = cur.attrs.count("varName") ? flow_validator::trimStr(cur.attrs.at("varName")) : "";
                        if (!vn.empty()) {
                            std::string sp = cur.attrs.count("space") ? cur.attrs.at("space") : "Global";
                            return resolveVarSymbol(sp, vn);
                        }
                        for (const char* pName : { "instance_in", "var_in" }) {
                            auto itW = inWire.find(cur.id + "." + pName);
                            if (itW != inWire.end() && nodeById.count(itW->second.srcNode)) {
                                std::string up = rself(rself, nodeById[itW->second.srcNode], depth + 1);
                                if (!up.empty()) return up;
                            }
                        }
                        return "";
                    };
                    std::string sym = findTargetSym(findTargetSym, nd, 0);
                    std::string vAssign = nd.attrs.count("val") ? flow_validator::trimStr(nd.attrs.at("val")) : "";
                    if (!sym.empty()) {
                        resultVars[nd.id] = sym;
                        if (!vAssign.empty()) {
                            size_t eq = vAssign.find('=');
                            if (eq != std::string::npos) {
                                std::string fld = sanitizeCppIdent(flow_validator::trimStr(vAssign.substr(0, eq)));
                                std::string rhs = expandDollars(flow_validator::trimStr(vAssign.substr(eq + 1)));
                                body << ind << sym << "." << fld << " = (" << rhs << ");\n";
                            } else {
                                body << ind << sym << " = (" << expandDollars(vAssign) << ");\n";
                            }
                        }
                    }
                } else if (nd.kind == "InspectedFunc") {
                    std::string fn = sanitizeCppIdent(nd.attrs.count("fName") ? nd.attrs.at("fName") : "run", "run");
                    std::string a0 = nd.attrs.count("args") ? flow_validator::trimStr(nd.attrs.at("args")) : "";
                    if (a0.size() >= 2 && ((a0.front() == '[' && a0.back() == ']') || (a0.front() == '(' && a0.back() == ')'))) {
                        a0 = flow_validator::trimStr(a0.substr(1, a0.size() - 2));
                    }
                    a0 = expandDollars(a0);
                    std::string vn = nd.attrs.count("varName") ? flow_validator::trimStr(nd.attrs.at("varName")) : "";
                    std::string sym;
                    if (!vn.empty()) {
                        std::string sp = nd.attrs.count("space") ? nd.attrs.at("space") : "Global";
                        sym = resolveVarSymbol(sp, vn);
                    } else {
                        for (const char* pName : { "instance_in", "var_in" }) {
                            auto itW = inWire.find(nd.id + "." + pName);
                            if (itW != inWire.end() && nodeById.count(itW->second.srcNode)) {
                                const auto& sn = nodeById[itW->second.srcNode];
                                if (sn.attrs.count("varName") && !sn.attrs.at("varName").empty()) {
                                    std::string sp = sn.attrs.count("space") ? sn.attrs.at("space") : "Global";
                                    sym = resolveVarSymbol(sp, sn.attrs.at("varName"));
                                    break;
                                }
                            }
                        }
                    }
                    std::string vt = nd.attrs.count("varType") ? flow_validator::trimStr(nd.attrs.at("varType")) : "";
                    if (!sym.empty()) {
                        body << ind << sym << "." << fn << "(" << a0 << ");\n";
                    } else if (!vt.empty() && vt != "void" && vt != "auto") {
                        body << ind << "{ " << mapSimpleCppType(vt) << " __flow_dummy{}; __flow_dummy." << fn << "(" << a0 << "); }\n";
                    } else {
                        body << ind << fn << "(" << a0 << ");\n";
                    }
                }
                if (!toNodeId.empty() && nd.id == toNodeId) {
                    body << ind << "goto __flow_end;\n";
                    hitStopTarget = true;
                    return false;
                }
                return true;
            };
            if (emitNodeBody(n, indent)) {
                self(self, n.id, "exec_out", indent);
            }
            if (hitStopTarget) return;
        }
    };

    cpp << "\nint main() {\n";
    for (const auto& v : vars) {
        std::string sym = resolveVarSymbol(v.space, v.name);
        std::string t = mapSimpleCppType(v.type);
        std::string initVal = v.val;
        const bool isBuiltinPrim = (t == "int" || t == "float" || t == "double" || t == "bool" || t == "char" || t == "std::string");
        if (t == "std::string") {
            initVal = "\"" + flow_validator::escapeJson(initVal) + "\"";
            cpp << "    " << sym << " = " << initVal << ";\n";
        } else if (isBuiltinPrim) {
            if (initVal.empty()) initVal = (t == "bool") ? "false" : "0";
            cpp << "    " << sym << " = " << initVal << ";\n";
        } else if (!initVal.empty()) {
            cpp << "    " << sym << " = " << t << "{" << initVal << "};\n";
        }
    }
    if (!fromNodeId.empty() && nodeById.count(fromNodeId)) {
        const auto& startN = nodeById[fromNodeId];
        visited.insert(startN.id);
        if (startN.kind == "Start") {
            emitChain(emitChain, startN.id, "thread_0", "    ");
        } else {
            // Execute the starting node itself first, then traverse downstream to toNodeId
            if (startN.kind == "InlineCode" && inlines.count(startN.id)) {
                body << "    ([&]() {\n" << expandDollars(inlines[startN.id].code) << "\n    })();\n";
            } else if (startN.kind == "FunctionCall") {
                body << "    " << sanitizeCppIdent(startN.attrs.count("fName") ? startN.attrs.at("fName") : "fn") << "();\n";
            }
            if (!toNodeId.empty() && startN.id == toNodeId) {
                body << "    goto __flow_end;\n";
            } else {
                emitChain(emitChain, startN.id, "exec_out", "    ");
            }
        }
    } else {
        for (const auto& n : nodes) {
            if (n.kind == "Start") {
                visited.insert(n.id);
                emitChain(emitChain, n.id, "thread_0", "    ");
            }
        }
    }
    cpp << body.str();
    cpp << "__flow_end:\n";
    if (defsPause) {
        cpp << "    std::cout << \"\\nPress any key to exit...\";\n";
        cpp << "#if defined(_WIN32)\n    getch();\n#endif\n";
    }
    cpp << "    return 0;\n}\n";
    return cpp.str();
}

inline void ensureCliConsoleAttached() {
#if defined(_WIN32)
    HANDLE hOut = GetStdHandle(STD_OUTPUT_HANDLE);
    if (!hOut || GetFileType(hOut) == FILE_TYPE_UNKNOWN) {
        if (AttachConsole(ATTACH_PARENT_PROCESS)) {
            FILE* dummy = nullptr;
            freopen_s(&dummy, "CONOUT$", "w", stdout);
            freopen_s(&dummy, "CONOUT$", "w", stderr);
        }
    }
#endif
}

inline int runProcessAndCaptureStdout(const std::string& exePath, const std::filesystem::path& workDir, std::string& outText, int& exitCode) {
    namespace fs = std::filesystem;
    std::error_code ec;
    const fs::path capPath = workDir / "__headless_run_out.txt";
    fs::remove(capPath, ec);
#if defined(_WIN32)
    SECURITY_ATTRIBUTES sa{};
    sa.nLength = sizeof(sa);
    sa.bInheritHandle = TRUE;
    HANDLE hFile = CreateFileA(capPath.string().c_str(), GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, &sa, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
    STARTUPINFOA si{};
    si.cb = sizeof(si);
    si.dwFlags = STARTF_USESTDHANDLES;
    si.hStdOutput = hFile;
    si.hStdError = hFile;
    si.hStdInput = GetStdHandle(STD_INPUT_HANDLE);
    PROCESS_INFORMATION pi{};
    std::string cmd = "\"" + exePath + "\"";
    BOOL ok = CreateProcessA(nullptr, cmd.data(), nullptr, nullptr, TRUE, CREATE_NO_WINDOW, nullptr, workDir.string().c_str(), &si, &pi);
    if (hFile != INVALID_HANDLE_VALUE) CloseHandle(hFile);
    if (!ok) {
        exitCode = -1;
        return -1;
    }
    WaitForSingleObject(pi.hProcess, 60000);
    DWORD code = 1;
    GetExitCodeProcess(pi.hProcess, &code);
    exitCode = static_cast<int>(code);
    CloseHandle(pi.hProcess);
    CloseHandle(pi.hThread);
#else
    std::string cmd = "\"" + exePath + "\" > \"" + capPath.string() + "\" 2>&1";
    int rc = std::system(cmd.c_str());
    exitCode = WIFEXITED(rc) ? WEXITSTATUS(rc) : rc;
#endif
    outText = flow_ws::readTextFile(capPath, nullptr);
    fs::remove(capPath, ec);
    return exitCode;
}

inline std::filesystem::path resolveWorkshopTargetDir(const std::string& explicitDir) {
    namespace fs = std::filesystem;
    std::error_code ec;
    auto probeDir = [&](const fs::path& base) -> fs::path {
        if (base.empty()) return {};
        if (fs::exists(base / "graph.flow", ec)) return base;
        if (fs::exists(base / "coding" / "main" / "graph.flow", ec)) return base / "coding" / "main";
        if (fs::exists(base / "Space" / "coding" / "main" / "graph.flow", ec)) return base / "Space" / "coding" / "main";
        return {};
    };
    if (!explicitDir.empty()) {
        fs::path p(explicitDir);
        fs::path hit = probeDir(p);
        return hit.empty() ? p : hit;
    }
    if (fs::path hit = probeDir(fs::current_path(ec)); !hit.empty()) return hit;
    auto meta = flow_ws::loadWorkspaceAppMeta();
    if (fs::path hit = probeDir(fs::path(meta.masterDir)); !hit.empty()) return hit;
    if (fs::path hit = probeDir(fs::path(meta.lastProjectDir)); !hit.empty()) return hit;
    return flow_ws::getDefaultSpaceDir() / "coding" / "main";
}

inline std::string toLowerAsciiStr(std::string s) {
    for (char& ch : s) {
        if (ch >= 'A' && ch <= 'Z') ch = static_cast<char>(ch - 'A' + 'a');
    }
    return s;
}

inline std::string resolveRangeEndpoint(const std::filesystem::path& wsPath, const std::string& rawTok, bool wantEnd) {
    std::string tok = toLowerAsciiStr(flow_validator::trimStr(rawTok));
    if (tok.empty()) return "";
    std::string layoutText = flow_ws::readTextFile(wsPath / "layout.flow", nullptr);
    std::string graphText = flow_ws::readTextFile(wsPath / "graph.flow", nullptr);

    std::string selId, chkId;
    {
        std::istringstream iss(layoutText);
        std::string ln;
        while (std::getline(iss, ln)) {
            std::string tr = flow_validator::trimStr(ln);
            if (tr.rfind("@viewport ", 0) == 0) {
                auto kv = flow_validator::parseKeyValueAttrs(tr);
                if (kv.count("selected")) selId = kv["selected"];
                if (kv.count("checkpoint")) chkId = kv["checkpoint"];
            }
        }
    }

    auto findFirstKind = [&](const char* kind) -> std::string {
        std::istringstream iss(graphText);
        std::string ln;
        while (std::getline(iss, ln)) {
            std::string tr = flow_validator::trimStr(ln);
            if (tr.rfind("@node ", 0) != 0) continue;
            size_t col = tr.find(':', 6);
            if (col == std::string::npos) continue;
            std::string id = flow_validator::trimStr(tr.substr(6, col - 6));
            std::string rest = flow_validator::trimStr(tr.substr(col + 1));
            size_t sp = rest.find_first_of(" \t");
            std::string k = (sp == std::string::npos) ? rest : rest.substr(0, sp);
            if (k == kind) return id;
        }
        return "";
    };

    if (tok == "here") return !selId.empty() ? selId : (!chkId.empty() ? chkId : findFirstKind("Start"));
    if (tok == "laststop" || tok == "checkpoint") return !chkId.empty() ? chkId : (!selId.empty() ? selId : findFirstKind("Start"));
    if (tok == "start") return findFirstKind("Start");
    if (tok == "end") return findFirstKind("End");
    return wantEnd ? rawTok : rawTok;
}

inline void saveLayoutCheckpoint(const std::filesystem::path& wsPath, const std::string& checkpointId) {
    if (checkpointId.empty()) return;
    bool ok = false;
    std::string layout = flow_ws::readTextFile(wsPath / "layout.flow", &ok);
    if (!ok || layout.empty()) return;
    std::istringstream iss(layout);
    std::ostringstream out;
    std::string ln;
    bool updatedLine = false;
    while (std::getline(iss, ln)) {
        std::string tr = flow_validator::trimStr(ln);
        if (!updatedLine && tr.rfind("@viewport ", 0) == 0) {
            auto kv = flow_validator::parseKeyValueAttrs(tr);
            out << "@viewport panX=" << (kv.count("panX") ? kv["panX"] : "0")
                << " panY=" << (kv.count("panY") ? kv["panY"] : "0")
                << " zoom=" << (kv.count("zoom") ? kv["zoom"] : "1")
                << " globalScope=" << (kv.count("globalScope") ? kv["globalScope"] : "1");
            if (kv.count("selected") && !kv["selected"].empty()) out << " selected=\"" << kv["selected"] << "\"";
            out << " checkpoint=\"" << checkpointId << "\"\n";
            updatedLine = true;
        } else {
            out << ln << "\n";
        }
    }
    if (updatedLine) flow_ws::writeTextFile(wsPath / "layout.flow", out.str());
}

inline bool applyHeadlessCodePatch(const std::filesystem::path& wsPath, const std::string& rawInput, std::string& outNodeId, std::string& outKind, std::string& outErr) {
    namespace fs = std::filesystem;
    std::string payload = flow_validator::trimStr(rawInput);
    if (payload.size() > 1 && payload[0] == '@') {
        payload = flow_ws::readTextFile(fs::path(payload.substr(1)), nullptr);
    } else {
        std::error_code ec;
        if (!payload.empty() && payload.find('\n') == std::string::npos && fs::exists(fs::path(payload), ec) && fs::is_regular_file(fs::path(payload), ec)) {
            payload = flow_ws::readTextFile(fs::path(payload), nullptr);
        }
    }
    payload = flow_validator::trimStr(payload);
    if (payload.empty()) { outErr = "Empty patch input."; return false; }

    bool hasD = false, hasG = false;
    std::string defs = flow_ws::readTextFile(wsPath / "definitions.flow", &hasD);
    std::string graph = flow_ws::readTextFile(wsPath / "graph.flow", &hasG);
    if (!hasG) { outErr = "graph.flow not found in " + wsPath.generic_string(); return false; }

    if (payload.find("@node ") != std::string::npos || payload.find("@struct ") != std::string::npos ||
        payload.find("@code ") != std::string::npos || payload.find("@inline ") != std::string::npos ||
        payload.find("@space ") != std::string::npos) {
        defs = flow_ws::setFlowSyncFlag(defs + "\n" + payload + "\n", "update");
        if (payload.find("@node ") != std::string::npos || payload.find("@wires") != std::string::npos) {
            graph = flow_ws::setFlowSyncFlag(graph + "\n" + payload + "\n", "update");
        }
        flow_ws::writeTextFile(wsPath / "definitions.flow", defs);
        flow_ws::writeTextFile(wsPath / "graph.flow", graph);
        outNodeId = "bundle";
        outKind = ".flow";
        return true;
    }

    int seq = 1;
    auto pickUnique = [&](const std::string& pfx) {
        while (graph.find(pfx + "_" + std::to_string(seq)) != std::string::npos) ++seq;
        return pfx + "_" + std::to_string(seq);
    };

    const bool looksDecl = (payload.find("struct ") != std::string::npos || payload.find("class ") != std::string::npos ||
        (payload.find('{') != std::string::npos && payload.find(')') != std::string::npos && payload.rfind("for", 0) != 0 && payload.rfind("if", 0) != 0));
    if (looksDecl) {
        outKind = "CodeNode";
        outNodeId = pickUnique("codenode");
        std::string modName = "AI_" + outNodeId;
        defs += "\n@code \"" + modName + "\" scope=1 priority=\"\" dim=coding\n" + payload + "\n@end\n";
        size_t wpos = graph.find("@wires");
        std::string nodeLine = "@node " + outNodeId + " : CodeNode name=\"" + modName + "\" -> ()\n";
        if (wpos != std::string::npos) graph.insert(wpos, nodeLine);
        else graph += "\n" + nodeLine;
    } else {
        outKind = "InlineCode";
        outNodeId = pickUnique("inlinecode");
        defs += "\n@inline \"" + outNodeId + "\" space=\"Global\" scope=1 rType=\"void\" imports=\"\" priority=\"\" dim=coding\n" + payload + "\n@end\n";
        std::string endId = resolveRangeEndpoint(wsPath, "end", true);
        std::string nodeLine = "@node " + outNodeId + " : InlineCode space=\"Global\" -> (exec_out:sig, return_out:void)\n";
        size_t wpos = graph.find("@wires");
        if (wpos != std::string::npos) graph.insert(wpos, nodeLine);
        else graph += "\n" + nodeLine;
        if (!endId.empty()) {
            std::string dstTag = "-> " + endId + ".";
            size_t epos = graph.find(dstTag);
            if (epos != std::string::npos) {
                size_t lend = graph.find('\n', epos);
                std::string oldTail = (lend == std::string::npos) ? graph.substr(epos + 3) : graph.substr(epos + 3, lend - (epos + 3));
                graph.replace(epos + 3, oldTail.size(), outNodeId + ".exec_in\n" + outNodeId + ".exec_out -> " + flow_validator::trimStr(oldTail));
            }
        }
    }

    flow_ws::writeTextFile(wsPath / "definitions.flow", flow_ws::setFlowSyncFlag(defs, "update"));
    flow_ws::writeTextFile(wsPath / "graph.flow", flow_ws::setFlowSyncFlag(graph, "update"));
    saveLayoutCheckpoint(wsPath, outNodeId);
    return true;
}

inline int tryHandleHeadlessCli(int argc, char** argv) {
    std::string cmd;
    std::string targetDir;
    std::string outDir;
    std::string assertSubstr;
    std::string fromTok;
    std::string toTok;
    std::string patchArg;
    bool jsonOut = false;
    bool noPause = false;
    bool autoValidateAndRun = false;

    std::vector<std::string> toks;
    for (int i = 1; i < argc; ++i) {
        if (argv[i] && argv[i][0]) toks.emplace_back(argv[i]);
    }
    if (toks.empty()) return -1;

    // Normalize both traditional flags (`--run`) and git/cmake-style shortcuts (`flow build from here to end`)
    for (size_t i = 0; i < toks.size(); ++i) {
        const std::string& a = toks[i];
        std::string al = toLowerAsciiStr(a);
        if (a == "--health" || al == "h" || al == "health") {
            cmd = "--health";
            if (al == "h" || al == "health") jsonOut = true;
        } else if (a == "--help" || a == "-h" || al == "help") {
            cmd = "--help";
        } else if (a == "--ai-context" || al == "ctx" || al == "c") {
            cmd = "--ai-context";
            if (al == "ctx" || al == "c") jsonOut = true;
        } else if (a == "--validate" || al == "v" || al == "val" || al == "check") {
            cmd = "--validate";
            if (al == "v" || al == "val" || al == "check") jsonOut = true;
        } else if (a == "--compile" || al == "b" || al == "build") {
            cmd = "--compile";
            if (al == "b" || al == "build") { noPause = true; jsonOut = true; }
        } else if (a == "--run" || al == "r" || al == "run") {
            cmd = "--run";
            if (al == "r" || al == "run") { noPause = true; jsonOut = true; }
        } else if (al == "vr") {
            cmd = "--run";
            autoValidateAndRun = true;
            noPause = true;
            jsonOut = true;
        } else if (a == "--apply" || al == "apply") {
            cmd = "--apply";
            jsonOut = true;
            if (i + 1 < toks.size()) patchArg = toks[++i];
        } else if (a == "--json") {
            jsonOut = true;
        } else if (a == "--no-pause") {
            noPause = true;
        } else if (a == "--out" && i + 1 < toks.size()) {
            outDir = toks[++i];
        } else if (a == "--assert" && i + 1 < toks.size()) {
            assertSubstr = toks[++i];
        } else if (al == "in" && i + 1 < toks.size()) {
            targetDir = toks[++i];
        } else if (al == "from" && i + 1 < toks.size()) {
            fromTok = toks[++i];
        } else if (al == "to" && i + 1 < toks.size()) {
            toTok = toks[++i];
        } else if (a[0] != '-') {
            // Bare `<from> to <to>` syntax without leading `from`, e.g. `flow build laststop to end`
            if (i + 2 < toks.size() && toLowerAsciiStr(toks[i + 1]) == "to") {
                fromTok = a;
                toTok = toks[i + 2];
                i += 2;
            } else if (targetDir.empty()) {
                targetDir = a;
            } else if (cmd == "--run" && assertSubstr.empty()) {
                assertSubstr = a;
            }
        }
    }
    (void)autoValidateAndRun;

    if (cmd.empty()) return -1;

    ensureCliConsoleAttached();

    if (cmd == "--help" || cmd == "-h") {
        std::cout <<
            "Flow++ Fast AI & CMD Shortcuts (`flow <cmd>` or `Flow++.exe <cmd>`):\n"
            "  flow h | health                              Toolchain health JSON\n"
            "  flow ctx [dir]                               Dump workshop .flow context JSON\n"
            "  flow v | check [dir]                         Validate workshop JSON\n"
            "  flow b | build [dir]                         Compile -O3 EXE (auto-detects active workshop if omitted)\n"
            "  flow r | run [dir] [assert]                  Validate + compile + run (--no-pause)\n"
            "  flow vr [dir] [assert]                       Validate + run shortcut JSON\n"
            "  flow build [from] <here|laststop|id> to <end|id> [in <dir>]  Compile partial flow range\n"
            "  flow run [from] <here|laststop|id> to <end|id> [in <dir>]    Run partial flow range\n"
            "  flow apply <file_or_code> [dir]              Apply C++ or .flow snippet + set `update` + validate\n\n"
            "Explicit Flags:\n"
            "  Flow++.exe --health [--json]\n"
            "  Flow++.exe --ai-context <dir> [--json]\n"
            "  Flow++.exe --validate <dir> [--json]\n"
            "  Flow++.exe --compile <dir> [--out <dir>] [--no-pause] [--json]\n"
            "  Flow++.exe --run <dir> [--no-pause] [--assert <substr>] [--json]\n";
        return 0;
    }

    if (cmd == "--health") {
        const HealthReport r = collectHealthReport();
        if (jsonOut) {
            std::cout << buildHealthCheckJson() << "\n";
        } else {
            std::cout << "Flow++ Toolchain Health: " << (r.ok ? "OK" : "ISSUES DETECTED") << "\n"
                      << "  exeDir: " << r.exeDir << "\n"
                      << "  appData: " << r.appDataDir << " (" << (r.appDataOk ? "OK" : "MISSING") << ")\n"
                      << "  UI Engine: RmlUi-DX11 (assets=" << (r.rmluiAssetsOk ? "OK" : "MISSING") << ")\n"
                      << "  FlyClangJIT: " << (r.jitDllOk ? "OK" : "MISSING") << "\n"
                      << "  libclang: " << (r.libclangOk ? "OK" : "MISSING") << "\n"
                      << "  OpenCL (" << r.openclDeviceCount << "): " << r.openclSummary << "\n"
                      << "  C++20 Compilers: " << r.compilers.size() << "\n";
            for (const auto& c : r.compilers) {
                std::cout << "    - [" << (c.isMsvc ? "msvc" : "cxx") << "] " << c.label << " -> " << c.path << "\n";
            }
        }
        return r.ok ? 0 : 1;
    }

    std::filesystem::path wsPath = resolveWorkshopTargetDir(targetDir);

    if (cmd == "--apply") {
        std::string nid, nkind, perr;
        bool ok = applyHeadlessCodePatch(wsPath, patchArg, nid, nkind, perr);
        if (!ok) {
            std::cout << "{\"ok\":false,\"error\":\"" << flow_validator::escapeJson(perr) << "\"}\n";
            return 1;
        }
        const auto rep = flow_validator::validateWorkspaceDir(wsPath);
        std::cout << "{\"ok\":" << (rep.ok ? "true" : "false")
                  << ",\"workshopDir\":\"" << flow_validator::escapeJson(wsPath.generic_string())
                  << "\",\"nodeId\":\"" << flow_validator::escapeJson(nid)
                  << "\",\"kind\":\"" << flow_validator::escapeJson(nkind)
                  << "\",\"validation\":" << flow_validator::reportToJson(rep) << "}\n";
        return rep.ok ? 0 : 1;
    }

    if (cmd == "--ai-context") {
        bool hasD = false, hasG = false;
        std::string defs = flow_ws::readTextFile(wsPath / "definitions.flow", &hasD);
        std::string grph = flow_ws::readTextFile(wsPath / "graph.flow", &hasG);
        if (jsonOut) {
            std::cout << "{\"ok\":" << (hasG ? "true" : "false")
                      << ",\"workshopDir\":\"" << flow_validator::escapeJson(wsPath.generic_string())
                      << "\",\"hasDefinitions\":" << (hasD ? "true" : "false")
                      << ",\"hasGraph\":" << (hasG ? "true" : "false")
                      << ",\"definitions\":" << "\"" << flow_validator::escapeJson(defs) << "\""
                      << ",\"graph\":" << "\"" << flow_validator::escapeJson(grph) << "\"}\n";
        } else {
            std::cout << "=== FLOW++ AI CONTEXT (" << wsPath.generic_string() << ") ===\n"
                      << "# Shortcuts: flow ctx | flow vr | flow apply \"<code>\" | flow build from here to end\n\n"
                      << "--- definitions.flow ---\n" << defs << "\n"
                      << "--- graph.flow ---\n" << grph << "\n";
        }
        return hasG ? 0 : 1;
    }

    if (cmd == "--validate") {
        const auto rep = flow_validator::validateWorkspaceDir(wsPath);
        if (jsonOut) {
            std::cout << flow_validator::reportToJson(rep) << "\n";
        } else {
            std::cout << "Validate (" << wsPath.generic_string() << "): " << (rep.ok ? "OK" : "FAILED")
                      << " | nodes=" << rep.nodeCount << " wires=" << rep.wireCount << "\n";
            for (const auto& w : rep.warnings) {
                std::cout << "  [WARN " << w.code << "] " << (w.nodeId.empty() ? "" : ("[" + w.nodeId + "] ")) << w.message << "\n";
            }
            for (const auto& e : rep.errors) {
                std::cerr << "  [ERROR " << e.code << "] " << (e.nodeId.empty() ? "" : ("[" + e.nodeId + "] ")) << e.message;
                if (!e.hint.empty()) std::cerr << " (Hint: " << e.hint << ")";
                std::cerr << "\n";
            }
        }
        return rep.ok ? 0 : 1;
    }

    if (cmd == "--compile" || cmd == "--run") {
        const std::string resolvedFrom = resolveRangeEndpoint(wsPath, fromTok, false);
        const std::string resolvedTo = resolveRangeEndpoint(wsPath, toTok, true);
        if (!resolvedFrom.empty()) saveLayoutCheckpoint(wsPath, resolvedFrom);

        if (resolvedFrom.empty() && resolvedTo.empty()) {
            const auto rep = flow_validator::validateWorkspaceDir(wsPath);
            if (!rep.ok) {
                if (jsonOut) {
                    std::cout << flow_validator::reportToJson(rep) << "\n";
                } else {
                    for (const auto& e : rep.errors) {
                        std::cerr << "[ERROR " << e.code << "] " << e.message << "\n";
                    }
                }
                return 1;
            }
        }
        std::string trErr;
        std::string cpp = transpileFlowDirToCpp(wsPath, !noPause && cmd != "--run", &trErr, resolvedFrom, resolvedTo);
        if (cpp.empty()) {
            if (jsonOut) std::cout << "{\"ok\":false,\"error\":\"" << flow_validator::escapeJson(trErr) << "\"}\n";
            else std::cerr << "[Compile ERROR] " << trErr << "\n";
            return 1;
        }
        std::filesystem::path buildDir = outDir.empty() ? (wsPath / "build") : std::filesystem::path(outDir);
        const std::string stem = wsPath.filename().string().empty() ? "FlowProgram" : wsPath.filename().string();
        const auto bres = flow_build::buildCppSourceToExe(cpp, stem, buildDir, false);
        if (!bres.ok) {
            if (jsonOut) std::cout << "{\"ok\":false,\"error\":\"" << flow_validator::escapeJson(bres.error) << "\"}\n";
            else std::cerr << "[Build ERROR] " << bres.error << "\n";
            return 1;
        }

        if (cmd == "--compile") {
            if (jsonOut) {
                std::cout << "{\"ok\":true,\"compiler\":\"" << flow_validator::escapeJson(bres.compiler)
                          << "\",\"from\":\"" << flow_validator::escapeJson(resolvedFrom)
                          << "\",\"to\":\"" << flow_validator::escapeJson(resolvedTo)
                          << "\",\"cppPath\":\"" << flow_validator::escapeJson(bres.cppPath)
                          << "\",\"exePath\":\"" << flow_validator::escapeJson(bres.exePath)
                          << "\",\"elapsedMs\":" << bres.elapsedMs << "}\n";
            } else {
                std::cout << "[Compile OK] " << bres.exePath << " (" << bres.compiler << ", " << bres.elapsedMs << " ms)\n";
            }
            return 0;
        }

        std::string runOut;
        int exitCode = 1;
        runProcessAndCaptureStdout(bres.exePath, buildDir, runOut, exitCode);
        bool assertOk = assertSubstr.empty() || (runOut.find(assertSubstr) != std::string::npos);
        bool overallOk = (exitCode == 0) && assertOk;
        if (jsonOut) {
            std::cout << "{\"ok\":" << (overallOk ? "true" : "false")
                      << ",\"exitCode\":" << exitCode
                      << ",\"assertOk\":" << (assertOk ? "true" : "false")
                      << ",\"from\":\"" << flow_validator::escapeJson(resolvedFrom)
                      << "\",\"to\":\"" << flow_validator::escapeJson(resolvedTo)
                      << "\",\"exePath\":\"" << flow_validator::escapeJson(bres.exePath)
                      << "\",\"stdout\":\"" << flow_validator::escapeJson(runOut) << "\"}\n";
        } else {
            std::cout << runOut;
            if (!assertOk) std::cerr << "\n[Assert FAILED] Expected output to contain: \"" << assertSubstr << "\"\n";
        }
        return overallOk ? 0 : 1;
    }

    return 1;
}

#if defined(_WIN32)
inline int tryHandleHeadlessCliWinMain() {
    int argcW = 0;
    LPWSTR* argvW = CommandLineToArgvW(GetCommandLineW(), &argcW);
    if (!argvW || argcW <= 1) {
        if (argvW) LocalFree(argvW);
        return -1;
    }
    std::vector<std::string> storage;
    std::vector<char*> argvUtf8;
    storage.reserve(argcW);
    argvUtf8.reserve(argcW);
    for (int i = 0; i < argcW; ++i) {
        int needed = WideCharToMultiByte(CP_UTF8, 0, argvW[i], -1, nullptr, 0, nullptr, nullptr);
        std::string s(needed > 1 ? needed - 1 : 0, '\0');
        if (needed > 1) WideCharToMultiByte(CP_UTF8, 0, argvW[i], -1, s.data(), needed, nullptr, nullptr);
        storage.push_back(std::move(s));
    }
    for (auto& s : storage) argvUtf8.push_back(s.data());
    LocalFree(argvW);
    return tryHandleHeadlessCli(argcW, argvUtf8.data());
}
#endif

} // namespace flow_headless
