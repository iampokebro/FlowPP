#pragma once

#include <algorithm>
#include <cctype>
#include <filesystem>
#include <fstream>
#include <sstream>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <vector>

#include "WorkspaceSerializer.h"

namespace flow_validator {

struct FlowIssue {
    std::string severity = "error"; // "error" | "warning"
    std::string code;
    std::string nodeId;
    std::string pin;
    std::string wire;
    std::string message;
    std::string hint;
};

struct FlowNodeDecl {
    std::string id;
    std::string kind;
    std::unordered_map<std::string, std::string> attrs;
};

struct FlowWireDecl {
    std::string srcNode;
    std::string srcPin;
    std::string dstNode;
    std::string dstPin;
};

struct ValidationReport {
    bool ok = true;
    std::string dimension = "coding";
    int nodeCount = 0;
    int wireCount = 0;
    std::vector<FlowIssue> errors;
    std::vector<FlowIssue> warnings;
};

inline std::string trimStr(const std::string& s) {
    size_t a = s.find_first_not_of(" \t\r\n");
    if (a == std::string::npos) return "";
    size_t b = s.find_last_not_of(" \t\r\n");
    return s.substr(a, b - a + 1);
}

inline std::string escapeJson(const std::string& s) {
    std::string out;
    out.reserve(s.size() + 16);
    for (unsigned char c : s) {
        switch (c) {
        case '\\': out += "\\\\"; break;
        case '"': out += "\\\""; break;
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

inline std::string unescapeQuotedAttr(const std::string& raw) {
    std::string out;
    out.reserve(raw.size());
    for (size_t i = 0; i < raw.size(); ++i) {
        if (raw[i] == '\\' && i + 1 < raw.size()) {
            char nxt = raw[i + 1];
            if (nxt == 'n') { out.push_back('\n'); ++i; continue; }
            if (nxt == 'r') { out.push_back('\r'); ++i; continue; }
            if (nxt == 't') { out.push_back('\t'); ++i; continue; }
            if (nxt == '\\' || nxt == '"') { out.push_back(nxt); ++i; continue; }
        }
        out.push_back(raw[i]);
    }
    return out;
}

inline std::string readBlockHeaderName(const std::string& rest) {
    std::string t = trimStr(rest);
    if (t.empty()) return "";
    if (t[0] == '"') {
        size_t i = 1;
        while (i < t.size()) {
            if (t[i] == '\\' && i + 1 < t.size()) { i += 2; continue; }
            if (t[i] == '"') break;
            ++i;
        }
        return unescapeQuotedAttr(t.substr(1, i - 1));
    }
    size_t sp = t.find_first_of(" \t\r\n");
    return sp == std::string::npos ? t : t.substr(0, sp);
}

inline std::unordered_map<std::string, std::string> parseKeyValueAttrs(const std::string& text) {
    std::unordered_map<std::string, std::string> out;
    size_t i = 0;
    const size_t n = text.size();
    while (i < n) {
        while (i < n && std::isspace(static_cast<unsigned char>(text[i]))) ++i;
        if (i >= n) break;
        if (!(std::isalpha(static_cast<unsigned char>(text[i])) || text[i] == '_')) {
            ++i;
            continue;
        }
        size_t keyStart = i;
        while (i < n && (std::isalnum(static_cast<unsigned char>(text[i])) || text[i] == '_')) ++i;
        std::string key = text.substr(keyStart, i - keyStart);
        if (i >= n || text[i] != '=') {
            while (i < n && !std::isspace(static_cast<unsigned char>(text[i]))) ++i;
            continue;
        }
        ++i; // skip '='
        if (i >= n || std::isspace(static_cast<unsigned char>(text[i]))) {
            out[key] = "";
            continue;
        }
        if (text[i] == '"') {
            ++i;
            std::string raw;
            while (i < n) {
                if (text[i] == '\\' && i + 1 < n) {
                    raw.push_back(text[i]);
                    raw.push_back(text[i + 1]);
                    i += 2;
                    continue;
                }
                if (text[i] == '"') { ++i; break; }
                raw.push_back(text[i++]);
            }
            out[key] = unescapeQuotedAttr(raw);
        } else if (text[i] == '[' || text[i] == '{') {
            char openCh = text[i];
            char closeCh = (openCh == '[') ? ']' : '}';
            int depth = 0;
            bool inStr = false;
            size_t start = i;
            while (i < n) {
                char c = text[i];
                if (inStr) {
                    if (c == '\\' && i + 1 < n) { i += 2; continue; }
                    if (c == '"') inStr = false;
                } else {
                    if (c == '"') inStr = true;
                    else if (c == openCh) ++depth;
                    else if (c == closeCh) {
                        --depth;
                        if (depth == 0) { ++i; break; }
                    }
                }
                ++i;
            }
            out[key] = text.substr(start, i - start);
        } else {
            size_t valStart = i;
            while (i < n && !std::isspace(static_cast<unsigned char>(text[i]))) ++i;
            out[key] = text.substr(valStart, i - valStart);
        }
    }
    return out;
}

inline std::string classifyOutPinKind(const FlowNodeDecl& node, const std::string& pinName) {
    if (pinName == "exec_out" || pinName == "if_out" || pinName == "else_out" ||
        pinName == "loop_body" || pinName == "done_out" || pinName.rfind("thread_", 0) == 0 ||
        pinName.rfind("sig_out_", 0) == 0) {
        return "signal";
    }
    const auto it = node.attrs.find("kind");
    if (it != node.attrs.end() && it->second == "sig") return "signal";
    if (node.kind == "Start" || node.kind == "ThreadFork" || node.kind == "Merge" ||
        node.kind == "WaitIdle" || node.kind == "IfElse" || node.kind == "ForLoop" ||
        node.kind == "WhileLoop" || node.kind == "SendSignal" || node.kind == "GetSignal" ||
        node.kind == "SendDimension" || node.kind == "GetDimension" || node.kind == "GpuDispatch") {
        if (pinName == "exec_out" || pinName == "thread_0") return "signal";
    }
    return "data";
}

inline std::string classifyInPinKind(const FlowNodeDecl& node, const std::string& pinName) {
    if (pinName == "exec_in" || pinName.rfind("sig_in_", 0) == 0) return "signal";
    if (pinName.rfind("in_", 0) == 0) {
        if (node.kind == "IfElse" || node.kind == "WhileLoop") return "data";
        return "signal";
    }
    return "data";
}

inline ValidationReport validateFlowStrings(
    const std::string& defsText,
    const std::string& graphText,
    const std::string& layoutText = ""
) {
    ValidationReport rep;

    std::unordered_set<std::string> definedCodes;
    std::unordered_set<std::string> definedSFuncs;
    std::unordered_set<std::string> definedStructs;
    std::unordered_set<std::string> definedGraphFuncs;

    // Parse definitions.flow
    {
        std::istringstream iss(defsText);
        std::string rawLine;
        std::string blockKind;
        std::string blockId;
        std::string gfuncChildDim;
        while (std::getline(iss, rawLine)) {
            std::string trimmed = trimStr(rawLine);
            if (blockKind.empty()) {
                if (trimmed.empty() || trimmed[0] == '#' || flow_ws::isFlowSyncFlagLine(trimmed)) continue;
                if (trimmed.rfind("@flow-meta", 0) == 0) {
                    auto kv = parseKeyValueAttrs(trimmed);
                    if (kv.count("dimension") && kv["dimension"] == "gpu") rep.dimension = "gpu";
                } else if (trimmed.rfind("@code ", 0) == 0) {
                    std::string rest = trimmed.substr(6);
                    blockKind = "code";
                    blockId = readBlockHeaderName(rest);
                    if (!blockId.empty()) definedCodes.insert(blockId);
                } else if (trimmed.rfind("@sfunc ", 0) == 0) {
                    std::string rest = trimmed.substr(7);
                    blockKind = "sfunc";
                    blockId = readBlockHeaderName(rest);
                    if (!blockId.empty()) definedSFuncs.insert(blockId);
                } else if (trimmed.rfind("@struct ", 0) == 0) {
                    std::string rest = trimmed.substr(8);
                    blockKind = "struct";
                    blockId = readBlockHeaderName(rest);
                    if (!blockId.empty()) definedStructs.insert(blockId);
                } else if (trimmed.rfind("@inline ", 0) == 0) {
                    blockKind = "inline";
                } else if (trimmed.rfind("@space ", 0) == 0) {
                    blockKind = "space";
                } else if (trimmed.rfind("@graphfunc ", 0) == 0) {
                    std::string rest = trimmed.substr(11);
                    blockKind = "graphfunc";
                    blockId = readBlockHeaderName(rest);
                    if (!blockId.empty()) definedGraphFuncs.insert(blockId);
                }
            } else {
                if (trimmed == "@end") {
                    blockKind.clear();
                    blockId.clear();
                } else if (blockKind == "graphfunc") {
                    if (trimmed.rfind("@attrs ", 0) == 0) {
                        auto kv = parseKeyValueAttrs(trimmed.substr(7));
                        if (kv.count("fnName") && !kv["fnName"].empty()) {
                            definedGraphFuncs.insert(kv["fnName"]);
                        }
                    }
                }
            }
        }
    }

    // Parse graph.flow
    std::vector<FlowNodeDecl> nodes;
    std::vector<FlowWireDecl> wires;
    std::unordered_map<std::string, FlowNodeDecl> nodeById;
    {
        std::istringstream iss(graphText);
        std::string rawLine;
        bool inWires = false;
        while (std::getline(iss, rawLine)) {
            std::string line = trimStr(rawLine);
            if (line.empty() || line[0] == '#' || line.rfind("@flow-meta", 0) == 0 || flow_ws::isFlowSyncFlagLine(line)) {
                continue;
            }
            if (line == "@wires") { inWires = true; continue; }
            if (line == "@end") { inWires = false; continue; }
            if (inWires) {
                size_t arrow = line.find("->");
                if (arrow == std::string::npos) {
                    rep.errors.push_back({
                        "error", "E_BAD_WIRE_SYNTAX", "", "", line,
                        "Malformed wire syntax: \"" + line + "\".",
                        "Use format: srcNode.srcPin -> dstNode.dstPin"
                    });
                    continue;
                }
                std::string left = trimStr(line.substr(0, arrow));
                std::string right = trimStr(line.substr(arrow + 2));
                size_t dotL = left.find('.');
                size_t dotR = right.find('.');
                if (dotL == std::string::npos || dotR == std::string::npos) {
                    rep.errors.push_back({
                        "error", "E_BAD_WIRE_SYNTAX", "", "", line,
                        "Malformed wire endpoint in \"" + line + "\".",
                        "Each endpoint must be <nodeId>.<pinName>."
                    });
                    continue;
                }
                wires.push_back({
                    left.substr(0, dotL), left.substr(dotL + 1),
                    right.substr(0, dotR), right.substr(dotR + 1)
                });
            } else if (line.rfind("@node ", 0) == 0) {
                size_t arrowPos = line.rfind("->");
                std::string head = trimStr(arrowPos != std::string::npos ? line.substr(6, arrowPos - 6) : line.substr(6));
                size_t colonPos = head.find(':');
                if (colonPos == std::string::npos) {
                    rep.errors.push_back({
                        "error", "E_BAD_NODE_SYNTAX", "", "", "",
                        "Malformed @node line: \"" + line + "\".",
                        "Expected: @node <id> : <Kind> [attr=val ...]"
                    });
                    continue;
                }
                std::string id = trimStr(head.substr(0, colonPos));
                std::string afterColon = trimStr(head.substr(colonPos + 1));
                size_t spPos = afterColon.find_first_of(" \t");
                std::string kind = spPos == std::string::npos ? afterColon : afterColon.substr(0, spPos);
                std::string attrText = spPos == std::string::npos ? "" : afterColon.substr(spPos + 1);

                FlowNodeDecl decl;
                decl.id = id;
                decl.kind = kind;
                decl.attrs = parseKeyValueAttrs(attrText);
                if (nodeById.count(id)) {
                    rep.errors.push_back({
                        "error", "E_DUP_NODE", id, "", "",
                        "Duplicate node ID \"" + id + "\".",
                        "Rename one of the conflicting @node definitions so every ID is unique."
                    });
                } else {
                    nodeById[id] = decl;
                }
                nodes.push_back(std::move(decl));
            }
        }
    }

    rep.nodeCount = static_cast<int>(nodes.size());
    rep.wireCount = static_cast<int>(wires.size());

    // Reference checks
    for (const auto& n : nodes) {
        if (n.kind == "CodeNode") {
            auto it = n.attrs.find("name");
            std::string refName = (it != n.attrs.end() && !it->second.empty()) ? it->second : n.id;
            if (!definedCodes.count(refName) && !definedCodes.count(n.id)) {
                rep.warnings.push_back({
                    "warning", "W_MISSING_CODE_REF", n.id, "", "",
                    "CodeNode \"" + n.id + "\" references \"" + refName + "\" which has no matching @code block.",
                    "Add `@code \"" + refName + "\" dim=coding ... @end` to definitions.flow."
                });
            }
        } else if (n.kind == "FuncInit" || n.kind == "FunctionCall") {
            auto it = n.attrs.find("fName");
            if (it != n.attrs.end() && !it->second.empty() && !definedSFuncs.count(it->second)) {
                rep.warnings.push_back({
                    "warning", "W_MISSING_SFUNC_REF", n.id, "", "",
                    n.kind + " \"" + n.id + "\" references SmartFunction \"" + it->second + "\" not found in definitions.flow.",
                    "Verify `@sfunc \"" + it->second + "\"` exists in definitions.flow."
                });
            }
        } else if (n.kind == "UseStruct") {
            auto it = n.attrs.find("parentStruct");
            if (it != n.attrs.end() && !it->second.empty() && !definedStructs.count(it->second)) {
                rep.errors.push_back({
                    "error", "E_MISSING_STRUCT_REF", n.id, "", "",
                    "UseStruct \"" + n.id + "\" references missing struct \"" + it->second + "\".",
                    "Define `@struct \"" + it->second + "\" ... @end` in definitions.flow."
                });
            }
        } else if (n.kind == "GraphFuncCall") {
            auto it = n.attrs.find("fName");
            if (it != n.attrs.end() && !it->second.empty() && !definedGraphFuncs.count(it->second)) {
                rep.warnings.push_back({
                    "warning", "W_MISSING_GRAPHFUNC_REF", n.id, "", "",
                    "GraphFuncCall \"" + n.id + "\" calls \"" + it->second + "\" not found in local definitions.flow.",
                    "Ensure `@graphfunc` with `fnName=\"" + it->second + "\"` is declared."
                });
            }
        }
    }

    // Wire checks & signal adjacency
    std::unordered_map<std::string, std::vector<std::string>> sigAdj;
    std::unordered_map<std::string, int> mergeSignalInputs;
    for (const auto& w : wires) {
        std::string wireLabel = w.srcNode + "." + w.srcPin + " -> " + w.dstNode + "." + w.dstPin;
        auto itSrc = nodeById.find(w.srcNode);
        auto itDst = nodeById.find(w.dstNode);
        if (itSrc == nodeById.end()) {
            rep.errors.push_back({
                "error", "E_BROKEN_WIRE_SRC", w.srcNode, w.srcPin, wireLabel,
                "Wire source node \"" + w.srcNode + "\" does not exist in graph.flow.",
                "Remove wire `" + wireLabel + "` or define `@node " + w.srcNode + "`."
            });
            continue;
        }
        if (itDst == nodeById.end()) {
            rep.errors.push_back({
                "error", "E_BROKEN_WIRE_DST", w.dstNode, w.dstPin, wireLabel,
                "Wire target node \"" + w.dstNode + "\" does not exist in graph.flow.",
                "Remove wire `" + wireLabel + "` or define `@node " + w.dstNode + "`."
            });
            continue;
        }
        std::string outKind = classifyOutPinKind(itSrc->second, w.srcPin);
        std::string inKind = classifyInPinKind(itDst->second, w.dstPin);
        if (outKind != inKind) {
            rep.errors.push_back({
                "error", "E_PIN_KIND_MISMATCH", w.dstNode, w.dstPin, wireLabel,
                "Pin kind mismatch on `" + wireLabel + "`: output `" + w.srcPin + "` is " + outKind +
                " while input `" + w.dstPin + "` expects " + inKind + ".",
                inKind == "signal"
                    ? "Connect a white execution signal pin (exec_out / thread_0) to `" + w.dstNode + "." + w.dstPin + "`."
                    : "Connect a typed data output pin to `" + w.dstNode + "." + w.dstPin + "`."
            });
        }
        if (outKind == "signal" || inKind == "signal") {
            sigAdj[w.srcNode].push_back(w.dstNode);
            if (itDst->second.kind == "Merge" && inKind == "signal") {
                mergeSignalInputs[w.dstNode]++;
            }
        }
    }

    // Start / End / Merge rules
    std::vector<std::string> startIds;
    std::vector<std::string> endIds;
    for (const auto& n : nodes) {
        if (n.kind == "Start") startIds.push_back(n.id);
        else if (n.kind == "End" || n.kind == "EndSignal" || n.kind == "EndDimension") endIds.push_back(n.id);
        else if (n.kind == "Merge" && mergeSignalInputs[n.id] < 2) {
            rep.warnings.push_back({
                "warning", "W_MERGE_UNDERFLOW", n.id, "", "",
                "Merge node \"" + n.id + "\" only has " + std::to_string(mergeSignalInputs[n.id]) + " incoming signal wire(s).",
                "Wire at least 2 signal branches into Merge (in_0, in_1, ...)."
            });
        }
    }

    if (rep.dimension == "coding" && !nodes.empty()) {
        if (startIds.empty()) {
            rep.errors.push_back({
                "error", "E_MISSING_START", "", "", "",
                "Coding graph has no Start node.",
                "Add `@node start_1 : Start -> (thread_0:sig)` to graph.flow."
            });
        }
        if (endIds.empty()) {
            rep.warnings.push_back({
                "warning", "W_MISSING_END", "", "", "",
                "Coding graph has no End / EndSignal / EndDimension node.",
                "Add `@node end_1 : End -> ()` and wire the execution path to End."
            });
        } else if (!startIds.empty()) {
            std::unordered_set<std::string> visited;
            std::vector<std::string> queue = startIds;
            while (!queue.empty()) {
                std::string cur = queue.back();
                queue.pop_back();
                if (!visited.insert(cur).second) continue;
                for (const auto& nxt : sigAdj[cur]) queue.push_back(nxt);
            }
            bool reached = false;
            for (const auto& eid : endIds) {
                if (visited.count(eid)) { reached = true; break; }
            }
            if (!reached) {
                rep.warnings.push_back({
                    "warning", "W_START_TO_END_DISCONNECTED", startIds[0], "", "",
                    "No signal path connects Start to any End node.",
                    "Connect `" + startIds[0] + ".thread_0` through your execution nodes to an End node."
                });
            }
        }
    }

    if (nodes.size() > 1 && !trimStr(layoutText).empty()) {
        if (layoutText.find("@pos ") == std::string::npos) {
            rep.warnings.push_back({
                "warning", "W_NO_LAYOUT_POS", "", "", "",
                "layout.flow has no @pos coordinates; Auto-Layout will arrange nodes.",
                "Click Auto-Layout or omit layout.flow when generating graphs."
            });
        }
    }

    rep.ok = rep.errors.empty();
    return rep;
}

inline ValidationReport validateWorkspaceDir(const std::filesystem::path& dir) {
    bool hasDef = false, hasGraph = false;
    std::string defs = flow_ws::readTextFile(dir / "definitions.flow", &hasDef);
    std::string graph = flow_ws::readTextFile(dir / "graph.flow", &hasGraph);
    std::string layout = flow_ws::readTextFile(dir / "layout.flow", nullptr);
    if (!hasGraph && !hasDef) {
        ValidationReport rep;
        rep.ok = false;
        rep.errors.push_back({
            "error", "E_MISSING_WORKSPACE_FILES", "", "", "",
            "Neither definitions.flow nor graph.flow found in \"" + dir.generic_string() + "\".",
            "Pass a valid workshop folder containing graph.flow and definitions.flow."
        });
        return rep;
    }
    return validateFlowStrings(defs, graph, layout);
}

inline std::string issueToJson(const FlowIssue& iss) {
    std::string out = "{";
    out += "\"severity\":\"" + escapeJson(iss.severity) + "\"";
    out += ",\"code\":\"" + escapeJson(iss.code) + "\"";
    out += ",\"nodeId\":\"" + escapeJson(iss.nodeId) + "\"";
    out += ",\"pin\":\"" + escapeJson(iss.pin) + "\"";
    out += ",\"wire\":\"" + escapeJson(iss.wire) + "\"";
    out += ",\"message\":\"" + escapeJson(iss.message) + "\"";
    out += ",\"hint\":\"" + escapeJson(iss.hint) + "\"";
    out += "}";
    return out;
}

inline std::string reportToJson(const ValidationReport& rep) {
    std::string out = "{";
    out += "\"ok\":" + std::string(rep.ok ? "true" : "false");
    out += ",\"dimension\":\"" + escapeJson(rep.dimension) + "\"";
    out += ",\"nodeCount\":" + std::to_string(rep.nodeCount);
    out += ",\"wireCount\":" + std::to_string(rep.wireCount);
    out += ",\"errors\":[";
    for (size_t i = 0; i < rep.errors.size(); ++i) {
        if (i > 0) out += ",";
        out += issueToJson(rep.errors[i]);
    }
    out += "],\"warnings\":[";
    for (size_t i = 0; i < rep.warnings.size(); ++i) {
        if (i > 0) out += ",";
        out += issueToJson(rep.warnings[i]);
    }
    out += "]}";
    return out;
}

} // namespace flow_validator
