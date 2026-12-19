#pragma once

#include <algorithm>
#include <cctype>
#include <cmath>
#include <sstream>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <utility>
#include <vector>

#include "../Backend/FlowValidator.h"
#include "../Backend/WorkspaceSerializer.h"

namespace flow_rml {

struct PinDef {
    std::string name;
    std::string typeTag = "data"; // "sig" | "int" | "double" | "string" | "var" | "space" | ...
    bool isOut = false;
    bool isSignal = false;
    float relX = 0.0f;
    float relY = 0.0f;
};

struct GraphNodeItem {
    std::string id;
    std::string kind;
    std::string dim = "coding";
    float x = 120.0f;
    float y = 120.0f;
    float w = 230.0f;
    float h = 104.0f;
    std::unordered_map<std::string, std::string> attrs;
    std::string retType;
    std::vector<std::string> outPinSpecs;
    std::vector<PinDef> inPins;
    std::vector<PinDef> outPins;
    bool hasError = false;
    bool isCheckpoint = false;
    bool isCompiled = false;
    bool isMinimized = false;
    double lastExecMs = -1.0;
    std::string execStatus = "Ready";
    std::string execOutput;
    std::string lastValue;
    std::string prevValue;
};

struct GraphWireItem {
    std::string srcNode;
    std::string srcPin;
    std::string dstNode;
    std::string dstPin;
    bool isSignal = false;
};

struct SpaceVarDef {
    std::string name;
    std::string type = "double";
    std::string val;
    bool locked = false;
    std::string elemType;
    std::string rows;
    std::string cols;
};

struct SpaceBlockDef {
    std::string name;
    int scope = 0;
    std::vector<SpaceVarDef> vars;
};

struct CodeBlockDef {
    std::string name;
    int scope = 1;
    std::string priority;
    std::string dim = "coding";
    std::string code;
};

struct SFuncBlockDef {
    std::string name;
    std::string group;
    std::string ret = "void";
    int scope = 1;
    std::string priority;
    std::string targetStruct;
    std::string imports;
    std::string dim = "coding";
    std::string code;
};

struct InlineBlockDef {
    std::string id;
    std::string space = "Global";
    int scope = 1;
    std::string rType = "void";
    std::string imports;
    std::string priority;
    std::string dim = "coding";
    std::string code;
};

struct StructFieldDef {
    std::string name;
    std::string type = "int";
    std::string elemType;
    std::string val;
    std::string rows;
    std::string cols;
};

struct StructBlockDef {
    std::string name;
    std::string dim = "coding";
    std::vector<StructFieldDef> fields;
};

struct FlowWorkshopModel {
    std::string dir;
    std::string title = "main";
    std::string dimension = "coding";
    int globalScope = 1;
    bool pauseOnExit = true;
    float panX = 0.0f;
    float panY = 0.0f;
    float zoom = 1.0f;
    float targetPanX = 0.0f;
    float targetPanY = 0.0f;
    float targetZoom = 1.0f;
    bool dirty = false;
    bool dirtyCachedToDisk = false;

    std::vector<SpaceBlockDef> spaces;
    std::vector<std::pair<std::string, std::string>> includes;
    std::vector<StructBlockDef> structs;
    std::vector<CodeBlockDef> codeNodes;
    std::vector<SFuncBlockDef> sFuncs;
    std::unordered_map<std::string, InlineBlockDef> inlines;
    std::vector<std::string> preservedGraphFuncs; // raw @graphfunc blocks kept intact on roundtrip

    std::vector<GraphNodeItem> nodes;
    std::vector<GraphWireItem> wires;
    std::string selectedNodeId;
    std::string checkpointNodeId;
    int selectedWireIdx = -1;

    static std::string quoteAttr(const std::string& raw) {
        if (!raw.empty()) {
            const char f = raw.front();
            const char b = raw.back();
            if ((f == '[' && b == ']') || (f == '{' && b == '}')) {
                bool valid = true;
                for (char ch : raw) {
                    if (ch == '\r' || ch == '\n') { valid = false; break; }
                }
                if (valid) return raw;
            }
        }
        std::string out = "\"";
        for (char c : raw) {
            switch (c) {
            case '\\': out += "\\\\"; break;
            case '"':  out += "\\\""; break;
            case '\r': out += "\\r"; break;
            case '\n': out += "\\n"; break;
            case '\t': out += "\\t"; break;
            default: out.push_back(c); break;
            }
        }
        out.push_back('"');
        return out;
    }

    struct NodeFieldSpec {
        std::string attrKey;
        std::string label;
        std::string placeholder;
        std::string linkedPin;
        bool hasTypeSearch = false;
        std::string searchSection = "all";
    };

    static std::vector<NodeFieldSpec> getNodeFieldSpecs(const GraphNodeItem& n) {
        const std::string& k = n.kind;
        if (k == "Struct" || k == "StructInit") {
            return {
                {"name", "Struct", "StructName", "", false, "struct"},
                {"fieldsSpec", "Fields", "int x=0; float y=0", "", false, ""}
            };
        }
        if (k == "UseStruct") {
            return {
                {"varType", "Struct", "pick struct...", "", true, "struct"},
                {"varName", "Var", "varName", "var_in", false, ""},
                {"space", "Space", "Global", "", false, ""}
            };
        }
        if (k == "CreateVar" || k == "GpuCreateVar") {
            return {
                {"space", "Space", "Global", "", false, ""},
                {"varType", "Type", "int / struct...", "type_in", true, "all"},
                {"varName", "Name", "var name", "", false, ""},
                {"val", "Value", "init value", "", false, ""}
            };
        }
        if (k == "CreateArray" || k == "CreateVector" || k == "CreateMatrix" ||
            k == "GpuCreateArray" || k == "GpuCreateVector" || k == "GpuCreateMatrix" || k == "GpuBuffer") {
            return {
                {"space", "Space", "Global", "", false, ""},
                {"varType", "Elem", "float / struct...", "type_in", true, "all"},
                {"varName", "Name", "var name", "", false, ""},
                {"val", "Init/Sz", "0, 0, 0", "", false, ""}
            };
        }
        if (k == "UseVar" || k == "GpuUseVar") {
            return {
                {"space", "Space", "Global", "", false, ""},
                {"varName", "Var", "var name", "var_in", false, ""},
                {"val", "Set Val", "expr / val", "", false, ""}
            };
        }
        if (k == "DeleteVar" || k == "GpuDeleteVar") {
            return {
                {"space", "Space", "Global", "", false, ""},
                {"varName", "Var", "var name", "", false, ""}
            };
        }
        if (k == "InspectedValue") {
            return {
                {"varType", "Type", "struct / class...", "type_in", true, "struct"},
                {"varName", "Var/Ref", "(linked ref)", "instance_in", false, ""},
                {"val", "Set", "field = val", "val_in", false, ""}
            };
        }
        if (k == "InspectedFunc") {
            return {
                {"varType", "Type", "struct / class...", "", true, "func"},
                {"varName", "Var", "(blank=dummy)", "instance_in", false, ""},
                {"fName", "Func", "pick method...", "", true, "func"},
                {"args", "Args", "a0, a1", "arg_0", false, ""}
            };
        }
        if (k == "CallFunc" || k == "FunctionCall" || k == "GraphFuncCall") {
            return {
                {"space", "Space", "Global", "space_in", false, ""},
                {"fName", "Func", "function...", "", true, "func"},
                {"args", "Args", "[a0, a1]", "arg_0", false, ""}
            };
        }
        if (k == "LocalSpace" || k == "GpuSpace") {
            return {
                {"name", "Space", "LocalSpace1", "", false, ""},
                {"scope", "Scope", "1", "", false, ""}
            };
        }
        if (k == "IfElse" || k == "WhileLoop") {
            return {
                {"valA", "Left", "expr A", "in_a", false, ""},
                {"op", "Op", "== / < / >", "", false, ""},
                {"valB", "Right", "expr B", "in_b", false, ""}
            };
        }
        if (k == "ForLoop") {
            return {
                {"start", "Start", "0", "start_in", false, ""},
                {"end", "End", "10", "end_in", false, ""},
                {"step", "Step", "1", "step_in", false, ""}
            };
        }
        if (k == "GpuDispatch") {
            return {
                {"count", "Count", "64", "count_in", false, ""},
                {"fName", "Kernel", "kernelFn", "", true, "func"}
            };
        }
        return {};
    }

    static bool hasOutputStrip(const std::string& k) {
        return (k == "InlineCode" || k == "CodeNode" || k == "FuncInit" ||
                k == "CallFunc" || k == "FunctionCall" || k == "GraphFuncCall" ||
                k == "CreateVar" || k == "UseVar" || k == "GpuCreateVar" || k == "GpuUseVar" ||
                k == "GpuBuffer" || k == "GpuDispatch" ||
                k == "InspectedValue" || k == "InspectedFunc" ||
                k == "Struct" || k == "StructInit" || k == "UseStruct" ||
                k == "IfElse" || k == "ForLoop" || k == "WhileLoop" ||
                k == "Start" || k == "End");
    }

    static bool isSignalPinName(const std::string& kind, const std::string& pinName, const std::string& typeTag = "") {
        if (typeTag == "sig") return true;
        if (pinName == "exec_in" || pinName == "exec_out" || pinName == "if_out" || pinName == "else_out" ||
            pinName == "loop_body" || pinName == "done_out" || pinName.rfind("thread_", 0) == 0 ||
            pinName.rfind("sig_in_", 0) == 0 || pinName.rfind("sig_out_", 0) == 0) {
            return true;
        }
        if (pinName.rfind("in_", 0) == 0 && kind != "IfElse" && kind != "WhileLoop") return true;
        return false;
    }

    static void rebuildPinsForNode(GraphNodeItem& n) {
        n.inPins.clear();
        n.outPins.clear();

        auto addIn = [&](const std::string& name, const std::string& tag, bool sig) {
            n.inPins.push_back({ name, tag, false, sig, 0.0f, 0.0f });
        };
        auto addOut = [&](const std::string& name, const std::string& tag, bool sig) {
            n.outPins.push_back({ name, tag, true, sig, 0.0f, 0.0f });
        };

        const std::string& k = n.kind;
        if (k == "Start") {
            addOut("thread_0", "sig", true);
        } else if (k == "End") {
            addIn("exec_in", "sig", true);
            addOut("exec_out", "sig", true);
        } else if (k == "CreateVar" || k == "GpuCreateVar" || k == "CreateArray" || k == "CreateVector" || k == "CreateMatrix" ||
                   k == "GpuCreateArray" || k == "GpuCreateVector" || k == "GpuCreateMatrix" || k == "GpuBuffer") {
            addIn("type_in", "type", false);
            addOut(k == "GpuBuffer" ? "buf_out" : "var_out", n.attrs.count("varType") ? n.attrs.at("varType") : "var", false);
            if (k == "CreateVar" || k == "GpuCreateVar") {
                addOut("instance", "ref", false);
            }
        } else if (k == "InspectedValue") {
            addIn("exec_in", "sig", true);
            addIn("type_in", "type", false);
            addIn("instance_in", "ref", false);
            addIn("val_in", "val", false);
            addOut("exec_out", "sig", true);
            addOut("ref_out", "ref", false);
        } else if (k == "InspectedFunc") {
            addIn("exec_in", "sig", true);
            addIn("instance_in", "ref", false);
            addIn("arg_0", "arg", false);
            addIn("arg_1", "arg", false);
            addOut("exec_out", "sig", true);
            addOut("return_out", n.retType.empty() ? "auto" : n.retType, false);
        } else if (k == "UseVar" || k == "GpuUseVar") {
            addIn("exec_in", "sig", true);
            addIn("var_in", "var", false);
            addOut("exec_out", "sig", true);
            addOut("var_out", "var", false);
        } else if (k == "DeleteVar" || k == "GpuDeleteVar") {
            addIn("exec_in", "sig", true);
            addOut("exec_out", "sig", true);
        } else if (k == "LocalSpace" || k == "GpuSpace") {
            addOut("space_out", "space", false);
        } else if (k == "Struct" || k == "StructInit") {
            addOut("struct_out", (n.attrs.count("name") && !n.attrs.at("name").empty()) ? n.attrs.at("name") : "struct", false);
        } else if (k == "UseStruct") {
            addIn("exec_in", "sig", true);
            addIn("var_in", "var", false);
            addOut("exec_out", "sig", true);
            addOut("var_out", "struct", false);
        } else if (k == "VectorPushBack" || k == "GpuVectorPushBack") {
            addIn("exec_in", "sig", true);
            addIn("vec_in", "vec", false);
            addIn("val_in", "val", false);
            addOut("exec_out", "sig", true);
            addOut("var_out", "vec", false);
        } else if (k == "IfElse") {
            addIn("exec_in", "sig", true);
            addIn("in_a", "data", false);
            addIn("in_b", "data", false);
            addOut("if_out", "sig", true);
            addOut("else_out", "sig", true);
        } else if (k == "ForLoop") {
            addIn("exec_in", "sig", true);
            addIn("start_in", "int", false);
            addIn("end_in", "int", false);
            addIn("step_in", "int", false);
            addOut("loop_body", "sig", true);
            addOut("done_out", "sig", true);
        } else if (k == "WhileLoop") {
            addIn("exec_in", "sig", true);
            addIn("in_a", "data", false);
            addIn("in_b", "data", false);
            addOut("loop_body", "sig", true);
            addOut("done_out", "sig", true);
        } else if (k == "ThreadFork") {
            addIn("exec_in", "sig", true);
            int cnt = 4;
            if (n.attrs.count("count")) {
                try { cnt = std::max(1, std::min(8, std::stoi(n.attrs.at("count")))); } catch (...) {}
            }
            for (int i = 0; i < cnt; ++i) addOut("thread_" + std::to_string(i), "sig", true);
        } else if (k == "Merge") {
            int cnt = 2;
            if (n.attrs.count("pinCount")) {
                try { cnt = std::max(2, std::min(8, std::stoi(n.attrs.at("pinCount")))); } catch (...) {}
            }
            for (int i = 0; i < cnt; ++i) addIn("in_" + std::to_string(i), "sig", true);
            addOut("exec_out", "sig", true);
        } else if (k == "WaitIdle") {
            addIn("exec_in", "sig", true);
            addOut("exec_out", "sig", true);
        } else if (k == "CallFunc" || k == "FunctionCall" || k == "GraphFuncCall") {
            addIn("exec_in", "sig", true);
            addIn("space_in", "space", false);
            addIn("arg_0", "arg", false);
            addIn("arg_1", "arg", false);
            addOut("exec_out", "sig", true);
            addOut("return_out", n.retType.empty() ? "auto" : n.retType, false);
        } else if (k == "InlineCode") {
            addIn("exec_in", "sig", true);
            addIn("space_in", "space", false);
            addOut("exec_out", "sig", true);
            addOut("return_out", n.retType.empty() ? "auto" : n.retType, false);
        } else if (k == "GpuDispatch") {
            addIn("exec_in", "sig", true);
            addIn("count_in", "int", false);
            addOut("exec_out", "sig", true);
        } else if (k == "SendDimension" || k == "GetDimension" || k == "EndDimension") {
            addIn("sig_in_1", "sig", true);
            addOut("sig_out_1", "sig", true);
        } else if (k == "SendSignal" || k == "GetSignal" || k == "EndSignal") {
            addIn("exec_in", "sig", true);
            addOut("exec_out", "sig", true);
        }

        const size_t maxRows = std::max<size_t>(1, std::max(n.inPins.size(), n.outPins.size()));
        const bool isCodeCard = (k == "CodeNode" || k == "FuncInit" || k == "InlineCode");
        const bool hasPreviewBox = (k == "InspectedValue" || k == "InspectedFunc" || k == "Struct" || k == "StructInit");
        const auto fieldSpecs = getNodeFieldSpecs(n);
        const float fieldsH = fieldSpecs.empty() ? 0.0f : (static_cast<float>(fieldSpecs.size()) * 24.0f + 8.0f);
        const float previewH = hasPreviewBox ? 52.0f : 0.0f;
        const float outStripH = hasOutputStrip(k) ? 24.0f : 0.0f;
        if (n.isMinimized) {
            n.w = isCodeCard ? 280.0f : 236.0f;
            n.h = 68.0f;
        } else if (isCodeCard) {
            n.w = 344.0f;
            n.h = std::max(226.0f, 46.0f + static_cast<float>(maxRows) * 22.0f + 126.0f + outStripH);
        } else if (!fieldSpecs.empty() || hasPreviewBox) {
            n.w = 294.0f;
            n.h = std::max(148.0f, 44.0f + static_cast<float>(maxRows) * 22.0f + fieldsH + previewH + 34.0f + outStripH);
        } else if (k == "GraphFuncArea") {
            n.w = 290.0f;
            n.h = std::max(124.0f, 46.0f + static_cast<float>(maxRows) * 22.0f + 42.0f + outStripH);
        } else {
            n.w = 248.0f;
            n.h = std::max(114.0f, 46.0f + static_cast<float>(maxRows) * 22.0f + 38.0f + outStripH);
        }

        for (size_t i = 0; i < n.inPins.size(); ++i) {
            n.inPins[i].relX = 12.0f;
            n.inPins[i].relY = n.isMinimized ? 46.0f : (44.0f + static_cast<float>(i) * 22.0f);
        }
        for (size_t i = 0; i < n.outPins.size(); ++i) {
            n.outPins[i].relX = n.w - 12.0f;
            n.outPins[i].relY = n.isMinimized ? 46.0f : (44.0f + static_cast<float>(i) * 22.0f);
        }
    }

    GraphNodeItem* findNode(const std::string& id) {
        for (auto& n : nodes) if (n.id == id) return &n;
        return nullptr;
    }

    const GraphNodeItem* findNode(const std::string& id) const {
        for (const auto& n : nodes) if (n.id == id) return &n;
        return nullptr;
    }

    std::string generateUniqueNodeId(const std::string& prefix) const {
        int idx = 1;
        for (;;) {
            std::string cand = prefix + "_" + std::to_string(idx++);
            if (!findNode(cand)) return cand;
        }
    }

    void autoLayoutNodes() {
        if (nodes.empty()) return;
        std::unordered_map<std::string, int> indeg;
        std::unordered_map<std::string, std::vector<std::string>> adj;
        for (const auto& n : nodes) indeg[n.id] = 0;
        for (const auto& w : wires) {
            if (indeg.count(w.srcNode) && indeg.count(w.dstNode) && w.srcNode != w.dstNode) {
                adj[w.srcNode].push_back(w.dstNode);
                indeg[w.dstNode]++;
            }
        }
        std::unordered_map<std::string, int> layer;
        std::vector<std::string> q;
        for (const auto& n : nodes) {
            if (indeg[n.id] == 0) {
                q.push_back(n.id);
                layer[n.id] = (n.kind == "Start" || n.kind == "GetDimension") ? 1 : 0;
            }
        }
        size_t head = 0;
        while (head < q.size()) {
            std::string u = q[head++];
            for (const auto& v : adj[u]) {
                layer[v] = std::max(layer[v], layer[u] + 1);
                if (--indeg[v] == 0) q.push_back(v);
            }
        }
        for (const auto& n : nodes) {
            if (!layer.count(n.id)) layer[n.id] = 1;
        }

        std::unordered_map<int, std::vector<GraphNodeItem*>> cols;
        for (auto& n : nodes) cols[layer[n.id]].push_back(&n);

        for (auto& kv : cols) {
            float curY = 70.0f;
            const float xPos = 60.0f + static_cast<float>(kv.first) * 390.0f;
            for (GraphNodeItem* n : kv.second) {
                n->x = xPos;
                n->y = curY;
                curY += n->h + 36.0f;
            }
        }
        dirty = true;
    }

    void loadFromFlowStrings(const std::string& defsText, const std::string& graphText, const std::string& layoutText, const std::string& dimHint = "") {
        spaces.clear();
        includes.clear();
        structs.clear();
        codeNodes.clear();
        sFuncs.clear();
        inlines.clear();
        preservedGraphFuncs.clear();
        nodes.clear();
        wires.clear();
        selectedNodeId.clear();
        selectedWireIdx = -1;
        dimension = (dimHint == "gpu") ? "gpu" : flow_ws::inferDimensionFromPath(std::filesystem::path(dir), "coding");
        globalScope = 1;
        pauseOnExit = true;
        panX = 0.0f;
        panY = 0.0f;
        zoom = 1.0f;
        targetPanX = 0.0f;
        targetPanY = 0.0f;
        targetZoom = 1.0f;

        // Parse definitions.flow
        {
            std::istringstream iss(defsText);
            std::string line, blockKind;
            SpaceBlockDef curSpace;
            CodeBlockDef curCode;
            SFuncBlockDef curSf;
            InlineBlockDef curInl;
            StructBlockDef curSt;
            std::ostringstream curGf;
            while (std::getline(iss, line)) {
                std::string tr = flow_validator::trimStr(line);
                if (blockKind.empty()) {
                    if (tr.empty() || tr[0] == '#' || flow_ws::isFlowSyncFlagLine(tr)) continue;
                    if (tr.rfind("@flow-meta", 0) == 0) {
                        auto kv = flow_validator::parseKeyValueAttrs(tr);
                        if (kv.count("dimension")) dimension = (kv["dimension"] == "gpu" ? "gpu" : "coding");
                        else if (kv.count("dim")) dimension = (kv["dim"] == "gpu" ? "gpu" : "coding");
                        if (kv.count("globalScope")) {
                            try { globalScope = std::max(0, std::stoi(kv["globalScope"])); } catch (...) {}
                        }
                        if (kv.count("pauseOnExit") && (kv["pauseOnExit"] == "false" || kv["pauseOnExit"] == "0")) pauseOnExit = false;
                    } else if (tr.rfind("@pauseOnExit", 0) == 0) {
                        std::string rest = flow_validator::trimStr(tr.substr(12));
                        if (rest == "false" || rest == "0") pauseOnExit = false;
                    } else if (tr.rfind("@include ", 0) == 0) {
                        std::string rest = flow_validator::trimStr(tr.substr(9));
                        std::string grp = flow_validator::readBlockHeaderName(rest);
                        size_t qPos = rest.find('"');
                        std::string val = (qPos != std::string::npos) ? rest.substr(qPos) : "";
                        if (val.size() >= 2 && val.front() == '"' && val.back() == '"') {
                            val = flow_validator::unescapeQuotedAttr(val.substr(1, val.size() - 2));
                        }
                        if (!grp.empty()) includes.emplace_back(grp, val);
                    } else if (tr.rfind("@space ", 0) == 0) {
                        std::string rest = tr.substr(7);
                        auto kv = flow_validator::parseKeyValueAttrs(rest);
                        curSpace = SpaceBlockDef{ flow_validator::readBlockHeaderName(rest), kv.count("scope") ? std::stoi(kv["scope"]) : 0, {} };
                        blockKind = "space";
                    } else if (tr.rfind("@code ", 0) == 0) {
                        std::string rest = tr.substr(6);
                        auto kv = flow_validator::parseKeyValueAttrs(rest);
                        curCode = CodeBlockDef{
                            kv.count("name") ? kv["name"] : flow_validator::readBlockHeaderName(rest),
                            kv.count("scope") ? std::stoi(kv["scope"]) : 1,
                            kv.count("priority") ? kv["priority"] : "",
                            kv.count("dim") ? kv["dim"] : "coding",
                            ""
                        };
                        blockKind = "code";
                    } else if (tr.rfind("@sfunc ", 0) == 0) {
                        std::string rest = tr.substr(7);
                        auto kv = flow_validator::parseKeyValueAttrs(rest);
                        curSf = SFuncBlockDef{
                            flow_validator::readBlockHeaderName(rest),
                            kv.count("group") ? kv["group"] : "",
                            kv.count("ret") ? kv["ret"] : "void",
                            kv.count("scope") ? std::stoi(kv["scope"]) : 1,
                            kv.count("priority") ? kv["priority"] : "",
                            kv.count("struct") ? kv["struct"] : "",
                            kv.count("imports") ? kv["imports"] : "",
                            kv.count("dim") ? kv["dim"] : "coding",
                            ""
                        };
                        blockKind = "sfunc";
                    } else if (tr.rfind("@inline ", 0) == 0) {
                        std::string rest = tr.substr(8);
                        auto kv = flow_validator::parseKeyValueAttrs(rest);
                        curInl = InlineBlockDef{
                            flow_validator::readBlockHeaderName(rest),
                            kv.count("space") ? kv["space"] : "Global",
                            kv.count("scope") ? std::stoi(kv["scope"]) : 1,
                            kv.count("rType") ? kv["rType"] : "void",
                            kv.count("imports") ? kv["imports"] : "",
                            kv.count("priority") ? kv["priority"] : "",
                            kv.count("dim") ? kv["dim"] : "coding",
                            ""
                        };
                        blockKind = "inline";
                    } else if (tr.rfind("@struct ", 0) == 0) {
                        std::string rest = tr.substr(8);
                        auto kv = flow_validator::parseKeyValueAttrs(rest);
                        curSt = StructBlockDef{ flow_validator::readBlockHeaderName(rest), kv.count("dim") ? kv["dim"] : "coding", {} };
                        blockKind = "struct";
                    } else if (tr.rfind("@graphfunc ", 0) == 0) {
                        curGf.str("");
                        curGf.clear();
                        curGf << line << "\n";
                        blockKind = "graphfunc";
                    }
                } else if (tr == "@end") {
                    if (blockKind == "space") spaces.push_back(std::move(curSpace));
                    else if (blockKind == "code") {
                        while (!curCode.code.empty() && curCode.code.back() == '\n') curCode.code.pop_back();
                        codeNodes.push_back(std::move(curCode));
                    } else if (blockKind == "sfunc") {
                        while (!curSf.code.empty() && curSf.code.back() == '\n') curSf.code.pop_back();
                        sFuncs.push_back(std::move(curSf));
                    } else if (blockKind == "inline") {
                        while (!curInl.code.empty() && curInl.code.back() == '\n') curInl.code.pop_back();
                        inlines[curInl.id] = std::move(curInl);
                    } else if (blockKind == "struct") {
                        structs.push_back(std::move(curSt));
                    } else if (blockKind == "graphfunc") {
                        curGf << "@end";
                        preservedGraphFuncs.push_back(curGf.str());
                    }
                    blockKind.clear();
                } else {
                    if (blockKind == "space" && tr.rfind("@var ", 0) == 0) {
                        std::string rest = flow_validator::trimStr(tr.substr(5));
                        size_t sp = rest.find_first_of(" \t");
                        std::string vn = sp == std::string::npos ? rest : rest.substr(0, sp);
                        auto kv = flow_validator::parseKeyValueAttrs(sp == std::string::npos ? "" : rest.substr(sp + 1));
                        curSpace.vars.push_back({
                            vn,
                            kv.count("type") ? kv["type"] : "double",
                            kv.count("val") ? kv["val"] : "",
                            kv.count("locked") && kv["locked"] == "true",
                            kv.count("elemType") ? kv["elemType"] : "",
                            kv.count("rows") ? kv["rows"] : "",
                            kv.count("cols") ? kv["cols"] : ""
                        });
                    } else if (blockKind == "struct" && tr.rfind("@field ", 0) == 0) {
                        std::string rest = flow_validator::trimStr(tr.substr(7));
                        size_t sp = rest.find_first_of(" \t");
                        std::string fn = sp == std::string::npos ? rest : rest.substr(0, sp);
                        auto kv = flow_validator::parseKeyValueAttrs(sp == std::string::npos ? "" : rest.substr(sp + 1));
                        curSt.fields.push_back({
                            fn,
                            kv.count("type") ? kv["type"] : "int",
                            kv.count("elemType") ? kv["elemType"] : "",
                            kv.count("val") ? kv["val"] : "",
                            kv.count("rows") ? kv["rows"] : "",
                            kv.count("cols") ? kv["cols"] : ""
                        });
                    } else if (blockKind == "code") curCode.code += line + "\n";
                    else if (blockKind == "sfunc") curSf.code += line + "\n";
                    else if (blockKind == "inline") curInl.code += line + "\n";
                    else if (blockKind == "graphfunc") curGf << line << "\n";
                }
            }
        }

        // Parse graph.flow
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
                        GraphWireItem w{ left.substr(0, dl), left.substr(dl + 1), right.substr(0, dr), right.substr(dr + 1), false };
                        w.isSignal = isSignalPinName("", w.srcPin) || isSignalPinName("", w.dstPin);
                        wires.push_back(std::move(w));
                    }
                } else if (tr.rfind("@node ", 0) == 0) {
                    size_t arrowPos = tr.rfind("->");
                    std::string head = flow_validator::trimStr(arrowPos != std::string::npos ? tr.substr(6, arrowPos - 6) : tr.substr(6));
                    size_t colonPos = head.find(':');
                    if (colonPos == std::string::npos) continue;
                    std::string id = flow_validator::trimStr(head.substr(0, colonPos));
                    std::string after = flow_validator::trimStr(head.substr(colonPos + 1));
                    size_t spPos = after.find_first_of(" \t");
                    GraphNodeItem n;
                    n.id = id;
                    n.kind = spPos == std::string::npos ? after : after.substr(0, spPos);
                    n.attrs = flow_validator::parseKeyValueAttrs(spPos == std::string::npos ? "" : after.substr(spPos + 1));
                    n.dim = n.attrs.count("dim") ? n.attrs.at("dim") : dimension;
                    rebuildPinsForNode(n);
                    nodes.push_back(std::move(n));
                }
            }
        }

        // Parse layout.flow
        std::unordered_set<std::string> placedIds;
        {
            std::istringstream iss(layoutText);
            std::string line;
            while (std::getline(iss, line)) {
                std::string tr = flow_validator::trimStr(line);
                if (tr.empty() || tr[0] == '#' || tr.rfind("@flow-meta", 0) == 0 || flow_ws::isFlowSyncFlagLine(tr)) continue;
                if (tr.rfind("@viewport ", 0) == 0) {
                    auto kv = flow_validator::parseKeyValueAttrs(tr);
                    if (kv.count("panX")) try { panX = std::stof(kv["panX"]); } catch (...) {}
                    if (kv.count("panY")) try { panY = std::stof(kv["panY"]); } catch (...) {}
                    if (kv.count("zoom")) try { zoom = std::max(0.25f, std::min(2.5f, std::stof(kv["zoom"]))); } catch (...) {}
                    if (kv.count("globalScope")) try { globalScope = std::max(0, std::stoi(kv["globalScope"])); } catch (...) {}
                    if (kv.count("selected")) selectedNodeId = kv["selected"];
                    if (kv.count("checkpoint")) checkpointNodeId = kv["checkpoint"];
                } else if (tr.rfind("@pos ", 0) == 0) {
                    std::string rest = flow_validator::trimStr(tr.substr(5));
                    size_t sp = rest.find_first_of(" \t");
                    std::string nid = sp == std::string::npos ? rest : rest.substr(0, sp);
                    auto kv = flow_validator::parseKeyValueAttrs(sp == std::string::npos ? "" : rest.substr(sp + 1));
                    if (GraphNodeItem* n = findNode(nid)) {
                        if (kv.count("x")) try { n->x = std::stof(kv["x"]); } catch (...) {}
                        if (kv.count("y")) try { n->y = std::stof(kv["y"]); } catch (...) {}
                        placedIds.insert(nid);
                    }
                }
            }
        }

        if (placedIds.size() < nodes.size()) {
            autoLayoutNodes();
        }
        targetPanX = panX;
        targetPanY = panY;
        targetZoom = zoom;
        dirty = false;
        dirtyCachedToDisk = false;
    }

    void serializeToFlowStrings(std::string& outDefs, std::string& outGraph, std::string& outLayout) const {
        // definitions.flow
        {
            std::ostringstream ds;
            ds << "updated\n";
            ds << "@flow-meta type=definitions version=1 globalScope=" << globalScope
               << " dimension=" << (dimension == "gpu" ? "gpu" : "coding");
            if (!pauseOnExit) ds << " pauseOnExit=false";
            ds << "\n\n";

            auto sortedSpaces = spaces;
            std::sort(sortedSpaces.begin(), sortedSpaces.end(), [](const auto& a, const auto& b) { return a.name < b.name; });
            for (const auto& sp : sortedSpaces) {
                ds << "@space " << sp.name << " scope=" << sp.scope << "\n";
                auto vars = sp.vars;
                std::sort(vars.begin(), vars.end(), [](const auto& a, const auto& b) { return a.name < b.name; });
                for (const auto& v : vars) {
                    ds << "  @var " << v.name << " type=" << v.type << " val=" << quoteAttr(v.val)
                       << " locked=" << (v.locked ? "true" : "false");
                    if (!v.elemType.empty()) ds << " elemType=" << quoteAttr(v.elemType);
                    if (!v.rows.empty()) ds << " rows=" << v.rows;
                    if (!v.cols.empty()) ds << " cols=" << v.cols;
                    ds << "\n";
                }
                ds << "@end\n\n";
            }

            auto sortedInc = includes;
            std::sort(sortedInc.begin(), sortedInc.end());
            for (const auto& inc : sortedInc) {
                ds << "@include " << inc.first << " " << quoteAttr(inc.second) << "\n";
            }
            if (!sortedInc.empty()) ds << "\n";

            auto sortedSt = structs;
            std::sort(sortedSt.begin(), sortedSt.end(), [](const auto& a, const auto& b) { return a.name < b.name; });
            for (const auto& st : sortedSt) {
                ds << "@struct " << quoteAttr(st.name) << " dim=" << st.dim << "\n";
                for (const auto& f : st.fields) {
                    ds << "  @field " << f.name << " type=" << quoteAttr(f.type) << " val=" << quoteAttr(f.val) << "\n";
                }
                ds << "@end\n\n";
            }

            auto sortedCode = codeNodes;
            std::sort(sortedCode.begin(), sortedCode.end(), [](const auto& a, const auto& b) { return a.name < b.name; });
            for (const auto& cn : sortedCode) {
                ds << "@code " << quoteAttr(cn.name) << " scope=" << cn.scope
                   << " priority=" << quoteAttr(cn.priority) << " dim=" << cn.dim << "\n";
                ds << cn.code << "\n@end\n\n";
            }

            auto sortedSf = sFuncs;
            std::sort(sortedSf.begin(), sortedSf.end(), [](const auto& a, const auto& b) { return a.name < b.name; });
            for (const auto& sf : sortedSf) {
                ds << "@sfunc " << quoteAttr(sf.name) << " group=" << quoteAttr(sf.group)
                   << " ret=" << quoteAttr(sf.ret) << " scope=" << sf.scope
                   << " priority=" << quoteAttr(sf.priority) << " struct=" << quoteAttr(sf.targetStruct)
                   << " imports=" << quoteAttr(sf.imports) << " dim=" << sf.dim << "\n";
                ds << sf.code << "\n@end\n\n";
            }

            std::vector<InlineBlockDef> sortedInl;
            for (const auto& kv : inlines) sortedInl.push_back(kv.second);
            std::sort(sortedInl.begin(), sortedInl.end(), [](const auto& a, const auto& b) { return a.id < b.id; });
            for (const auto& inl : sortedInl) {
                ds << "@inline " << quoteAttr(inl.id) << " space=" << quoteAttr(inl.space)
                   << " scope=" << inl.scope << " rType=" << quoteAttr(inl.rType)
                   << " imports=" << quoteAttr(inl.imports) << " priority=" << quoteAttr(inl.priority)
                   << " dim=" << inl.dim << "\n";
                ds << inl.code << "\n@end\n\n";
            }

            for (const auto& gf : preservedGraphFuncs) {
                ds << gf << "\n\n";
            }
            outDefs = ds.str();
        }

        // graph.flow
        {
            std::ostringstream gs;
            gs << "updated\n@flow-meta type=graph version=1\n\n";
            auto sortedNodes = nodes;
            std::sort(sortedNodes.begin(), sortedNodes.end(), [](const auto& a, const auto& b) { return a.id < b.id; });
            for (const auto& n : sortedNodes) {
                gs << "@node " << n.id << " : " << n.kind;
                std::vector<std::string> keys;
                for (const auto& kv : n.attrs) keys.push_back(kv.first);
                std::sort(keys.begin(), keys.end());
                for (const auto& k : keys) {
                    gs << " " << k << "=" << quoteAttr(n.attrs.at(k));
                }
                gs << " -> (";
                for (size_t i = 0; i < n.outPins.size(); ++i) {
                    if (i > 0) gs << ", ";
                    gs << n.outPins[i].name << ":" << (n.outPins[i].isSignal ? "sig" : n.outPins[i].typeTag);
                }
                gs << ")\n";
            }
            gs << "\n@wires\n";
            std::vector<std::string> wLines;
            for (const auto& w : wires) {
                wLines.push_back(w.srcNode + "." + w.srcPin + " -> " + w.dstNode + "." + w.dstPin);
            }
            std::sort(wLines.begin(), wLines.end());
            for (const auto& wl : wLines) gs << wl << "\n";
            gs << "@end\n";
            outGraph = gs.str();
        }

        // layout.flow
        {
            std::ostringstream ls;
            ls << "updated\n@flow-meta type=layout version=1\n";
            ls << "@viewport panX=" << static_cast<int>(std::round(panX))
               << " panY=" << static_cast<int>(std::round(panY))
               << " zoom=" << zoom
               << " globalScope=" << globalScope;
            if (!selectedNodeId.empty()) ls << " selected=" << quoteAttr(selectedNodeId);
            if (!checkpointNodeId.empty()) ls << " checkpoint=" << quoteAttr(checkpointNodeId);
            ls << "\n\n";
            auto sortedNodes = nodes;
            std::sort(sortedNodes.begin(), sortedNodes.end(), [](const auto& a, const auto& b) { return a.id < b.id; });
            for (const auto& n : sortedNodes) {
                ls << "@pos " << n.id << " x=" << static_cast<int>(std::round(n.x)) << " y=" << static_cast<int>(std::round(n.y)) << "\n";
            }
            outLayout = ls.str();
        }
    }
};

} // namespace flow_rml
