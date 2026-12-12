#pragma once
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <type_traits>

#include "FunctionProviderVariable.h"

static_assert(std::is_standard_layout_v<Var>, "Var must be standard layout across DLL boundary");
static_assert(std::is_trivially_copyable_v<Var>, "Var must be trivially copyable across DLL boundary");

// Pure C-ABI dispatch table so compiled SmartFunction DLLs never touch host STL containers or heap directly.
struct ManagerVariableOps {
    void (*setC)(void* ctx, const char* name);
    void (*assignInt)(void* ctx, int val);
    void (*assignFloat)(void* ctx, float val);
    void (*assignDouble)(void* ctx, double val);
    void (*assignChar)(void* ctx, char val);
    void (*assignString)(void* ctx, const char* val);
    void (*assignBool)(void* ctx, bool val);
    void (*createVarTyped)(void* ctx, const char* name, const char* type, bool constant);
    void (*createVarVal)(void* ctx, const char* name, const Var* val, bool constant);
    bool (*isVarExists)(void* ctx, const char* name);
    void (*setVar)(void* ctx, const char* name, const Var* val);
    bool (*getVar)(void* ctx, const char* name, Var* outVal);
    void (*delVar)(void* ctx, const char* name);
    void (*onWarning)(const char* msg);
    void (*createContainer)(void* ctx, const char* name, const char* kind, const char* elemType, size_t rows, size_t cols, const double* initVals, size_t count, bool constant);
    size_t (*getContainerRows)(void* ctx, const char* name);
    size_t (*getContainerCols)(void* ctx, const char* name);
    size_t (*getContainerSize)(void* ctx, const char* name);
    double (*getContainerAt)(void* ctx, const char* name, size_t idx);
    void (*setContainerAt)(void* ctx, const char* name, size_t idx, double val);
    double (*getMatrixAt)(void* ctx, const char* name, size_t r, size_t c);
    void (*setMatrixAt)(void* ctx, const char* name, size_t r, size_t c, double val);
    void (*pushContainer)(void* ctx, const char* name, double val);
    void (*resizeContainer)(void* ctx, const char* name, size_t rows, size_t cols);
    const char* (*getContainerStrAt)(void* ctx, const char* name, size_t idx);
    void (*setContainerStrAt)(void* ctx, const char* name, size_t idx, const char* val);
    const char* (*getMatrixStrAt)(void* ctx, const char* name, size_t r, size_t c);
    void (*setMatrixStrAt)(void* ctx, const char* name, size_t r, size_t c, const char* val);
    void (*pushContainerStr)(void* ctx, const char* name, const char* val);
    void* (*internVarRef)(void* ctx, void* mvSelf, const char* name);
};

struct FlowVarRefRaw {
    void* mv = nullptr;
    const char* name = "";
};

struct ManagerVariableBridge {
    void* ctx = nullptr;
    const ManagerVariableOps* ops = nullptr;
};

#ifdef FLOW_SMART_FUNC_DLL

#include <cstdlib>
#include <iostream>
#include <string>

template<typename MV>
struct FlowVarRef;

// DLL-side ABI-safe proxy matching ManagerVariableBridge layout exactly.
struct ManagerVariable {
    void* ctx = nullptr;
    const ManagerVariableOps* ops = nullptr;

    void setC(const char* name) {
        if (ops && ops->setC && ctx) {
            ops->setC(ctx, name ? name : "");
        }
    }

    void setC(const std::string& name) {
        setC(name.c_str());
    }

    template<typename T>
    void operator=(T val) {
        if (!ops || !ctx) return;
        using D = std::decay_t<T>;
        if constexpr (std::is_same_v<D, bool>) {
            if (ops->assignBool) ops->assignBool(ctx, val);
        }
        else if constexpr (std::is_same_v<D, char>) {
            if (ops->assignChar) ops->assignChar(ctx, val);
        }
        else if constexpr (std::is_same_v<D, float>) {
            if (ops->assignFloat) ops->assignFloat(ctx, val);
        }
        else if constexpr (std::is_same_v<D, double>) {
            if (ops->assignDouble) ops->assignDouble(ctx, val);
        }
        else if constexpr (std::is_arithmetic_v<D>) {
            if (ops->assignInt) ops->assignInt(ctx, static_cast<int>(val));
        }
        else if constexpr (std::is_convertible_v<T, const char*>) {
            if (ops->assignString) ops->assignString(ctx, static_cast<const char*>(val));
        }
        else if constexpr (std::is_same_v<D, std::string>) {
            if (ops->assignString) ops->assignString(ctx, val.c_str());
        }
    }

    template<typename Type>
    void createVar(const char* name = "", Type&& value = 0, bool constant = false) {
        if (!ops || !ctx || !ops->createVarVal) return;
        Var v = value;
        v.constant = constant;
        ops->createVarVal(ctx, name ? name : "", &v, constant);
    }

    void createVar(const std::string& name = "", const std::string& type = "", bool constant = false) {
        if (!ops || !ctx || !ops->createVarTyped) return;
        ops->createVarTyped(ctx, name.c_str(), type.c_str(), constant);
    }

    bool isVarExisits(const char* name) const {
        if (!ops || !ctx || !ops->isVarExists) return false;
        return ops->isVarExists(ctx, name ? name : "");
    }

    bool isVarExisits(const std::string& name) const {
        return isVarExisits(name.c_str());
    }

    template<typename Type>
    void setVar(const char* name = "", Type value = 0) {
        if (!ops || !ctx || !ops->setVar) return;
        Var v = value;
        ops->setVar(ctx, name ? name : "", &v);
    }

    template<typename Type>
    void setVar(const std::string& name, Type value = 0) {
        setVar(name.c_str(), value);
    }

    Var getVar(const char* name) const {
        Var out{};
        if (ops && ctx && ops->getVar) {
            ops->getVar(ctx, name ? name : "", &out);
        }
        return out;
    }

    Var getVar(const std::string& name) const {
        return getVar(name.c_str());
    }

    void delVar(const char* name) {
        if (ops && ctx && ops->delVar) {
            ops->delVar(ctx, name ? name : "");
        }
    }

    void delVar(const std::string& name) {
        delVar(name.c_str());
    }

    void warn(const char* msg) const {
        if (ops && ops->onWarning && msg) {
            ops->onWarning(msg);
        }
    }

    void createContainer(const char* name, const char* kind, const char* elemType, size_t rows, size_t cols, const double* initVals = nullptr, size_t count = 0, bool constant = false) {
        if (ops && ops->createContainer && ctx) {
            ops->createContainer(ctx, name ? name : "", kind ? kind : "array", elemType ? elemType : "double", rows, cols, initVals, count, constant);
        }
    }
    size_t getContainerRows(const char* name) const {
        return (ops && ops->getContainerRows && ctx) ? ops->getContainerRows(ctx, name ? name : "") : 0;
    }
    size_t getContainerCols(const char* name) const {
        return (ops && ops->getContainerCols && ctx) ? ops->getContainerCols(ctx, name ? name : "") : 0;
    }
    size_t getContainerSize(const char* name) const {
        return (ops && ops->getContainerSize && ctx) ? ops->getContainerSize(ctx, name ? name : "") : 0;
    }
    double getContainerAt(const char* name, size_t idx) const {
        return (ops && ops->getContainerAt && ctx) ? ops->getContainerAt(ctx, name ? name : "", idx) : 0.0;
    }
    void setContainerAt(const char* name, size_t idx, double val) {
        if (ops && ops->setContainerAt && ctx) ops->setContainerAt(ctx, name ? name : "", idx, val);
    }
    double getMatrixAt(const char* name, size_t r, size_t c) const {
        return (ops && ops->getMatrixAt && ctx) ? ops->getMatrixAt(ctx, name ? name : "", r, c) : 0.0;
    }
    void setMatrixAt(const char* name, size_t r, size_t c, double val) {
        if (ops && ops->setMatrixAt && ctx) ops->setMatrixAt(ctx, name ? name : "", r, c, val);
    }
    void pushContainer(const char* name, double val) {
        if (ops && ops->pushContainer && ctx) ops->pushContainer(ctx, name ? name : "", val);
    }
    void resizeContainer(const char* name, size_t rows, size_t cols) {
        if (ops && ops->resizeContainer && ctx) ops->resizeContainer(ctx, name ? name : "", rows, cols);
    }
    const char* getContainerStrAt(const char* name, size_t idx) const {
        return (ops && ops->getContainerStrAt && ctx) ? ops->getContainerStrAt(ctx, name ? name : "", idx) : "";
    }
    void setContainerStrAt(const char* name, size_t idx, const char* val) {
        if (ops && ops->setContainerStrAt && ctx) ops->setContainerStrAt(ctx, name ? name : "", idx, val ? val : "");
    }
    const char* getMatrixStrAt(const char* name, size_t r, size_t c) const {
        return (ops && ops->getMatrixStrAt && ctx) ? ops->getMatrixStrAt(ctx, name ? name : "", r, c) : "";
    }
    void setMatrixStrAt(const char* name, size_t r, size_t c, const char* val) {
        if (ops && ops->setMatrixStrAt && ctx) ops->setMatrixStrAt(ctx, name ? name : "", r, c, val ? val : "");
    }
    void pushContainerStr(const char* name, const char* val) {
        if (ops && ops->pushContainerStr && ctx) ops->pushContainerStr(ctx, name ? name : "", val ? val : "");
    }

    FlowVarRef<ManagerVariable>& var(const char* name);
    FlowVarRef<ManagerVariable>& var(const std::string& name);
};

static_assert(sizeof(ManagerVariable) == sizeof(ManagerVariableBridge), "DLL ManagerVariable must match ManagerVariableBridge");
static_assert(std::is_standard_layout_v<ManagerVariable>, "DLL ManagerVariable must be standard layout");

#else

#include <cstdlib>
#include <iostream>
#include <mutex>
#include <unordered_map>
#include <string>
#include <any>
#include <utility>
#include <cstdio>
#include <memory>
#include <future>
#include <sstream>
#include <vector>

template<typename MV>
struct FlowVarRef;

inline bool isNumericContainerElemType(const std::string& elemType) {
    if (elemType.empty()) return true;
    return elemType == "double" || elemType == "float" || elemType == "int" || elemType == "long";
}

struct FlowContainer {
    std::string kind = "array";      // "array" | "vector" | "matrix"
    std::string elemType = "double"; // "double" | "float" | "int" | "string" | "char" | "bool" | nested/struct
    size_t rows = 1;
    size_t cols = 0;
    std::vector<double> data;
    std::vector<std::string> strData;
};

struct ManagerVariableR {
    std::string Root = "Root";
    std::unordered_map<std::string, Var> Handler;
};

struct ManagerVariable {
public:

    mutable std::recursive_mutex mtx;
    std::unordered_map<std::string, Var> Handler;
    std::unordered_map<std::string, std::string> stringStorage;
    std::unordered_map<std::string, FlowContainer> containerStorage;
    mutable std::unordered_map<std::string, FlowVarRefRaw> hostRefSlots;
    bool global = false;
    bool isStructTemplate = false;
    bool isStructInstance = false;
    std::string parentStruct = "";
    uint16_t scopeId = 1;

    std::string Root = "Return";

    ManagerVariable() = default;
    ManagerVariable(const ManagerVariable& other) {
        std::lock_guard<std::recursive_mutex> lk(other.mtx);
        Handler = other.Handler;
        stringStorage = other.stringStorage;
        containerStorage = other.containerStorage;
        global = other.global;
        isStructTemplate = other.isStructTemplate;
        isStructInstance = other.isStructInstance;
        parentStruct = other.parentStruct;
        scopeId = other.scopeId;
        Root = other.Root;
        for (auto& [k, v] : Handler) {
            if (v.type == static_cast<uint8_t>(VarIds::String) ||
                v.type == static_cast<uint8_t>(VarIds::Array) ||
                v.type == static_cast<uint8_t>(VarIds::Vector) ||
                v.type == static_cast<uint8_t>(VarIds::Matrix) ||
                v.type == static_cast<uint8_t>(VarIds::Struct)) {
                auto sIt = stringStorage.find(k);
                v.String = (sIt != stringStorage.end()) ? sIt->second.c_str() : "";
            }
        }
    }
    ManagerVariable& operator=(const ManagerVariable& other) {
        if (this == &other) return *this;
        std::unique_lock<std::recursive_mutex> lk1(mtx, std::defer_lock);
        std::unique_lock<std::recursive_mutex> lk2(other.mtx, std::defer_lock);
        std::lock(lk1, lk2);
        Handler = other.Handler;
        stringStorage = other.stringStorage;
        containerStorage = other.containerStorage;
        global = other.global;
        isStructTemplate = other.isStructTemplate;
        isStructInstance = other.isStructInstance;
        parentStruct = other.parentStruct;
        scopeId = other.scopeId;
        Root = other.Root;
        for (auto& [k, v] : Handler) {
            if (v.type == static_cast<uint8_t>(VarIds::String) ||
                v.type == static_cast<uint8_t>(VarIds::Array) ||
                v.type == static_cast<uint8_t>(VarIds::Vector) ||
                v.type == static_cast<uint8_t>(VarIds::Matrix) ||
                v.type == static_cast<uint8_t>(VarIds::Struct)) {
                auto sIt = stringStorage.find(k);
                v.String = (sIt != stringStorage.end()) ? sIt->second.c_str() : "";
            }
        }
        return *this;
    }

private:
    void storeString(const std::string& name, Var& v, const char* val) {
        std::string& owned = stringStorage[name];
        owned = (val != nullptr) ? val : "";
        v.String = owned.c_str();
    }

    static std::string formatContainerStr(const FlowContainer& c) {
        const bool isNum = isNumericContainerElemType(c.elemType);
        const size_t total = isNum ? c.data.size() : std::max(c.strData.size(), c.data.size());
        auto formatElem = [&](size_t idx) -> std::string {
            if (isNum) {
                double v = idx < c.data.size() ? c.data[idx] : 0.0;
                if (c.elemType == "int" || c.elemType == "long") return std::to_string(static_cast<long long>(v));
                std::ostringstream ns;
                ns << v;
                return ns.str();
            }
            if (idx < c.strData.size()) return c.strData[idx];
            return "";
        };
        std::ostringstream oss;
        if (c.kind == "matrix") {
            oss << "[";
            for (size_t r = 0; r < c.rows; ++r) {
                if (r > 0) oss << "; ";
                oss << "[";
                for (size_t col = 0; col < c.cols; ++col) {
                    if (col > 0) oss << ", ";
                    oss << formatElem(r * c.cols + col);
                }
                oss << "]";
            }
            oss << "]";
        } else {
            oss << "[";
            for (size_t i = 0; i < total; ++i) {
                if (i > 0) oss << ", ";
                oss << formatElem(i);
            }
            oss << "]";
        }
        return oss.str();
    }

    void syncContainerPreviewLocked(const std::string& name) {
        auto hIt = Handler.find(name);
        auto cIt = containerStorage.find(name);
        if (hIt == Handler.end() || cIt == containerStorage.end()) return;
        std::string formatted = formatContainerStr(cIt->second);
        storeString(name, hIt->second, formatted.c_str());
    }

public:
    void clear() {
        std::lock_guard<std::recursive_mutex> lk(mtx);
        Handler.clear();
        stringStorage.clear();
        containerStorage.clear();
        Root = "Return";
    }

    void setC(std::string Name) {
        std::lock_guard<std::recursive_mutex> lk(mtx);
        Root = std::move(Name);
    }

    template<typename T>
    void operator=(T val){
        std::lock_guard<std::recursive_mutex> lk(mtx);
        if (Handler.find(Root) == Handler.end()) {
            std::cerr << "[Flow Safety] No Variable Exists: " << Root << "\n";
            return;
        }

        Var &V = Handler[Root];
        if (V.constant) {
            std::cerr << "[Flow Safety] Blocked write to locked variable: $" << Root << "\n";
            return;
        }
        uint8_t t = V.type;

        using D = std::decay_t<T>;
        if constexpr (std::is_arithmetic_v<D>) {
            if (t == static_cast<uint8_t>(VarIds::Int))         V.Int = static_cast<decltype(V.Int)>(val);
            else if (t == static_cast<uint8_t>(VarIds::Float))  V.Float = static_cast<decltype(V.Float)>(val);
            else if (t == static_cast<uint8_t>(VarIds::Double)) V.Double = static_cast<decltype(V.Double)>(val);
            else if (t == static_cast<uint8_t>(VarIds::Bool))   V.Bool = static_cast<bool>(val);
            else if (t == static_cast<uint8_t>(VarIds::Char))   V.Char = static_cast<char>(val);
        }
        else if constexpr (std::is_convertible_v<T, const char*>) {
            if (t == static_cast<uint8_t>(VarIds::String)) {
                storeString(Root, V, static_cast<const char*>(val));
            }
        }
        else if constexpr (std::is_same_v<D, std::string>) {
            if (t == static_cast<uint8_t>(VarIds::String)) {
                storeString(Root, V, val.c_str());
            }
        }
    }

public:
    template<typename Type>
    void createVar(std::string Name = "", Type&& Value = 0, bool constant = false) {
        std::lock_guard<std::recursive_mutex> lk(mtx);
        if (Name.empty()) {
            std::cout << "Name Empty, InitVar, Normal\n";
            return;
        }
        
        if (isVarExisits(Name)) {
            std::cout << "Variable Already Created " << Name << "\n";
            return;
        }

        Var v = Value;
        v.constant = constant;
        if (v.type == static_cast<uint8_t>(VarIds::String) ||
            v.type == static_cast<uint8_t>(VarIds::Struct)) {
            storeString(Name, v, v.String);
        }
        Handler[Name] = v;
    }
    void createVar(std::string Name = "", std::string Type = "", bool constant = false) {
        uint8_t t = getTypeCode(Type);
        if (t == static_cast<uint8_t>(VarIds::Int)) createVar(Name, 0, constant);
        else if (t == static_cast<uint8_t>(VarIds::String)) createVar(Name, "null", constant);
        else if (t == static_cast<uint8_t>(VarIds::Char)) createVar(Name, 'n', constant);
        else if (t == static_cast<uint8_t>(VarIds::Bool)) createVar(Name, true, constant);
        else if (t == static_cast<uint8_t>(VarIds::Float)) createVar(Name, 0.0f, constant);
        else if (t == static_cast<uint8_t>(VarIds::Double)) createVar(Name, static_cast<double>(0.0f), constant);
        else if (t == static_cast<uint8_t>(VarIds::Array)) createContainer(Name, "array", "double", 1, 4, nullptr, 0, constant);
        else if (t == static_cast<uint8_t>(VarIds::Vector)) createContainer(Name, "vector", "double", 1, 0, nullptr, 0, constant);
        else if (t == static_cast<uint8_t>(VarIds::Matrix)) createContainer(Name, "matrix", "double", 3, 3, nullptr, 0, constant);
        else if (t == static_cast<uint8_t>(VarIds::Struct)) {
            Var sv{};
            sv.type = static_cast<uint8_t>(VarIds::Struct);
            sv.constant = constant;
            sv.String = "";
            storeString(Name, sv, "{}");
            std::lock_guard<std::recursive_mutex> lk(mtx);
            Handler[Name] = sv;
        }
    }

    void createContainer(
        const std::string& Name,
        const std::string& Kind,
        const std::string& ElemType,
        size_t rows,
        size_t cols,
        const double* initVals = nullptr,
        size_t initCount = 0,
        bool constant = false,
        bool allowOverwrite = false
    ) {
        std::lock_guard<std::recursive_mutex> lk(mtx);
        if (Name.empty()) return;
        if (!allowOverwrite && isVarExisits(Name)) return;
        if (isVarExisits(Name) && Handler[Name].constant) {
            std::cerr << "[Flow Safety] Blocked overwrite to locked container: $" << Name << "\n";
            return;
        }
        FlowContainer c;
        c.kind = (Kind == "matrix" || Kind == "vector") ? Kind : "array";
        c.elemType = ElemType.empty() ? "double" : ElemType;
        size_t total = 0;
        if (c.kind == "matrix") {
            c.rows = rows < 1 ? 1 : rows;
            c.cols = cols < 1 ? 1 : cols;
            total = c.rows * c.cols;
        } else {
            c.rows = 1;
            total = (c.kind == "vector" && cols == 0) ? initCount : cols;
            c.cols = total;
        }
        c.data.assign(total, 0.0);
        c.strData.assign(total, "");
        if (initVals && initCount > 0 && !c.data.empty()) {
            if (initCount == 1) {
                std::fill(c.data.begin(), c.data.end(), initVals[0]);
                std::ostringstream oss; oss << initVals[0];
                std::fill(c.strData.begin(), c.strData.end(), oss.str());
            } else {
                size_t copyN = std::min(initCount, c.data.size());
                for (size_t i = 0; i < copyN; ++i) {
                    c.data[i] = initVals[i];
                    std::ostringstream oss; oss << initVals[i];
                    c.strData[i] = oss.str();
                }
            }
        }
        containerStorage[Name] = std::move(c);
        Var v{};
        if (c.kind == "matrix") v.type = static_cast<uint8_t>(VarIds::Matrix);
        else if (c.kind == "vector") v.type = static_cast<uint8_t>(VarIds::Vector);
        else v.type = static_cast<uint8_t>(VarIds::Array);
        v.constant = constant;
        Handler[Name] = v;
        syncContainerPreviewLocked(Name);
    }

    void createContainerStr(
        const std::string& Name,
        const std::string& Kind,
        const std::string& ElemType,
        size_t rows,
        size_t cols,
        const std::vector<std::string>& initStrs,
        bool constant = false,
        bool allowOverwrite = false
    ) {
        std::lock_guard<std::recursive_mutex> lk(mtx);
        if (Name.empty()) return;
        if (!allowOverwrite && isVarExisits(Name)) return;
        if (isVarExisits(Name) && Handler[Name].constant) {
            std::cerr << "[Flow Safety] Blocked overwrite to locked container: $" << Name << "\n";
            return;
        }
        FlowContainer c;
        c.kind = (Kind == "matrix" || Kind == "vector") ? Kind : "array";
        c.elemType = ElemType.empty() ? "string" : ElemType;
        size_t total = 0;
        if (c.kind == "matrix") {
            c.rows = rows < 1 ? 1 : rows;
            c.cols = cols < 1 ? 1 : cols;
            total = c.rows * c.cols;
        } else {
            c.rows = 1;
            total = (c.kind == "vector" && cols == 0) ? initStrs.size() : cols;
            c.cols = total;
        }
        c.data.assign(total, 0.0);
        c.strData.assign(total, "");
        if (!initStrs.empty() && total > 0) {
            if (initStrs.size() == 1 && total > 1 && c.kind == "matrix") {
                std::fill(c.strData.begin(), c.strData.end(), initStrs[0]);
            } else {
                size_t copyN = std::min(initStrs.size(), total);
                for (size_t i = 0; i < copyN; ++i) {
                    c.strData[i] = initStrs[i];
                    try { c.data[i] = std::stod(initStrs[i]); } catch (...) { c.data[i] = 0.0; }
                }
            }
        }
        containerStorage[Name] = std::move(c);
        Var v{};
        if (c.kind == "matrix") v.type = static_cast<uint8_t>(VarIds::Matrix);
        else if (c.kind == "vector") v.type = static_cast<uint8_t>(VarIds::Vector);
        else v.type = static_cast<uint8_t>(VarIds::Array);
        v.constant = constant;
        Handler[Name] = v;
        syncContainerPreviewLocked(Name);
    }

    size_t getContainerRows(const std::string& Name) const {
        std::lock_guard<std::recursive_mutex> lk(mtx);
        auto it = containerStorage.find(Name);
        return (it != containerStorage.end()) ? it->second.rows : 0;
    }

    size_t getContainerCols(const std::string& Name) const {
        std::lock_guard<std::recursive_mutex> lk(mtx);
        auto it = containerStorage.find(Name);
        return (it != containerStorage.end()) ? it->second.cols : 0;
    }

    size_t getContainerSize(const std::string& Name) const {
        std::lock_guard<std::recursive_mutex> lk(mtx);
        auto it = containerStorage.find(Name);
        return (it != containerStorage.end()) ? it->second.data.size() : 0;
    }

    double getContainerAt(const std::string& Name, size_t idx) const {
        std::lock_guard<std::recursive_mutex> lk(mtx);
        auto it = containerStorage.find(Name);
        if (it == containerStorage.end() || idx >= it->second.data.size()) return 0.0;
        return it->second.data[idx];
    }

    void setContainerAt(const std::string& Name, size_t idx, double val) {
        std::lock_guard<std::recursive_mutex> lk(mtx);
        auto hIt = Handler.find(Name);
        if (hIt == Handler.end()) return;
        if (hIt->second.constant) {
            std::cerr << "[Flow Safety] Blocked write to locked container: $" << Name << "\n";
            return;
        }
        auto it = containerStorage.find(Name);
        if (it == containerStorage.end()) return;
        if (idx >= it->second.data.size()) {
            if (it->second.kind != "vector") return;
            it->second.data.resize(idx + 1, 0.0);
            it->second.strData.resize(idx + 1, "");
            it->second.cols = it->second.data.size();
        }
        it->second.data[idx] = val;
        if (idx < it->second.strData.size()) {
            std::ostringstream oss; oss << val;
            it->second.strData[idx] = oss.str();
        }
        syncContainerPreviewLocked(Name);
    }

    const char* getContainerStrAt(const std::string& Name, size_t idx) const {
        std::lock_guard<std::recursive_mutex> lk(mtx);
        auto it = containerStorage.find(Name);
        if (it == containerStorage.end() || idx >= it->second.strData.size()) return "";
        return it->second.strData[idx].c_str();
    }

    void setContainerStrAt(const std::string& Name, size_t idx, const std::string& val) {
        std::lock_guard<std::recursive_mutex> lk(mtx);
        auto hIt = Handler.find(Name);
        if (hIt == Handler.end() || hIt->second.constant) return;
        auto it = containerStorage.find(Name);
        if (it == containerStorage.end()) return;
        if (idx >= it->second.strData.size()) {
            if (it->second.kind != "vector") return;
            it->second.strData.resize(idx + 1, "");
            it->second.data.resize(idx + 1, 0.0);
            it->second.cols = it->second.strData.size();
        }
        it->second.strData[idx] = val;
        try { it->second.data[idx] = std::stod(val); } catch (...) { it->second.data[idx] = 0.0; }
        syncContainerPreviewLocked(Name);
    }

    double getMatrixAt(const std::string& Name, size_t r, size_t c) const {
        std::lock_guard<std::recursive_mutex> lk(mtx);
        auto it = containerStorage.find(Name);
        if (it == containerStorage.end() || r >= it->second.rows || c >= it->second.cols) return 0.0;
        size_t idx = r * it->second.cols + c;
        return idx < it->second.data.size() ? it->second.data[idx] : 0.0;
    }

    void setMatrixAt(const std::string& Name, size_t r, size_t c, double val) {
        std::lock_guard<std::recursive_mutex> lk(mtx);
        auto hIt = Handler.find(Name);
        if (hIt == Handler.end()) return;
        if (hIt->second.constant) {
            std::cerr << "[Flow Safety] Blocked write to locked matrix: $" << Name << "\n";
            return;
        }
        auto it = containerStorage.find(Name);
        if (it == containerStorage.end() || r >= it->second.rows || c >= it->second.cols) return;
        size_t idx = r * it->second.cols + c;
        if (idx < it->second.data.size()) {
            it->second.data[idx] = val;
            if (idx < it->second.strData.size()) {
                std::ostringstream oss; oss << val;
                it->second.strData[idx] = oss.str();
            }
            syncContainerPreviewLocked(Name);
        }
    }

    const char* getMatrixStrAt(const std::string& Name, size_t r, size_t c) const {
        std::lock_guard<std::recursive_mutex> lk(mtx);
        auto it = containerStorage.find(Name);
        if (it == containerStorage.end() || r >= it->second.rows || c >= it->second.cols) return "";
        size_t idx = r * it->second.cols + c;
        return idx < it->second.strData.size() ? it->second.strData[idx].c_str() : "";
    }

    void setMatrixStrAt(const std::string& Name, size_t r, size_t c, const std::string& val) {
        std::lock_guard<std::recursive_mutex> lk(mtx);
        auto hIt = Handler.find(Name);
        if (hIt == Handler.end() || hIt->second.constant) return;
        auto it = containerStorage.find(Name);
        if (it == containerStorage.end() || r >= it->second.rows || c >= it->second.cols) return;
        size_t idx = r * it->second.cols + c;
        if (idx < it->second.strData.size()) {
            it->second.strData[idx] = val;
            if (idx < it->second.data.size()) {
                try { it->second.data[idx] = std::stod(val); } catch (...) { it->second.data[idx] = 0.0; }
            }
            syncContainerPreviewLocked(Name);
        }
    }

    void pushContainer(const std::string& Name, double val) {
        std::lock_guard<std::recursive_mutex> lk(mtx);
        auto hIt = Handler.find(Name);
        if (hIt == Handler.end() || hIt->second.constant) return;
        auto it = containerStorage.find(Name);
        if (it == containerStorage.end()) return;
        it->second.data.push_back(val);
        std::ostringstream oss; oss << val;
        it->second.strData.push_back(oss.str());
        if (it->second.kind != "matrix") it->second.cols = it->second.data.size();
        syncContainerPreviewLocked(Name);
    }

    void pushContainerStr(const std::string& Name, const std::string& val) {
        std::lock_guard<std::recursive_mutex> lk(mtx);
        auto hIt = Handler.find(Name);
        if (hIt == Handler.end() || hIt->second.constant) return;
        auto it = containerStorage.find(Name);
        if (it == containerStorage.end()) return;
        it->second.strData.push_back(val);
        double num = 0.0;
        try { num = std::stod(val); } catch (...) {}
        it->second.data.push_back(num);
        if (it->second.kind != "matrix") it->second.cols = it->second.strData.size();
        syncContainerPreviewLocked(Name);
    }

    void resizeContainer(const std::string& Name, size_t rows, size_t cols) {
        std::lock_guard<std::recursive_mutex> lk(mtx);
        auto hIt = Handler.find(Name);
        if (hIt == Handler.end() || hIt->second.constant) return;
        auto it = containerStorage.find(Name);
        if (it == containerStorage.end()) return;
        if (it->second.kind == "matrix") {
            it->second.rows = rows < 1 ? 1 : rows;
            it->second.cols = cols < 1 ? 1 : cols;
            it->second.data.resize(it->second.rows * it->second.cols, 0.0);
            it->second.strData.resize(it->second.rows * it->second.cols, "");
        } else {
            it->second.rows = 1;
            it->second.cols = cols;
            it->second.data.resize(cols, 0.0);
            it->second.strData.resize(cols, "");
        }
        syncContainerPreviewLocked(Name);
    }

    bool isVarExisits(std::string Name) {
        std::lock_guard<std::recursive_mutex> lk(mtx);
        if (Name.empty()) {
            return false;
        }
        auto it = Handler.find(Name);
        if (it == Handler.end()) {
            return false;
        }

        return true;
    }

    template<typename Type>
    void setVar(std::string Name = "", Type Value = 0) {
        std::lock_guard<std::recursive_mutex> lk(mtx);
        if (!isVarExisits(Name)) return;
        if (Handler[Name].constant) {
            std::cerr << "[Flow Safety] Blocked write to locked variable: $" << Name << "\n";
            return;
        }
        Root = std::move(Name);
        *this = Value;
    }

    Var getVar(std::string Name) {
        std::lock_guard<std::recursive_mutex> lk(mtx);
        if (!isVarExisits(Name)) return {};
        return Handler[Name];
    }

    void delVar(std::string Name) {
        std::lock_guard<std::recursive_mutex> lk(mtx);
        if (!isVarExisits(Name)) return;

        Handler.erase(Name);
        stringStorage.erase(Name);
        containerStorage.erase(Name);
        return;
    }

private:
    static void thunkSetC(void* ctx, const char* name) {
        static_cast<ManagerVariable*>(ctx)->setC(name ? name : "");
    }
    static void thunkAssignInt(void* ctx, int val) {
        *static_cast<ManagerVariable*>(ctx) = val;
    }
    static void thunkAssignFloat(void* ctx, float val) {
        *static_cast<ManagerVariable*>(ctx) = val;
    }
    static void thunkAssignDouble(void* ctx, double val) {
        *static_cast<ManagerVariable*>(ctx) = val;
    }
    static void thunkAssignChar(void* ctx, char val) {
        *static_cast<ManagerVariable*>(ctx) = val;
    }
    static void thunkAssignString(void* ctx, const char* val) {
        *static_cast<ManagerVariable*>(ctx) = (val ? val : "");
    }
    static void thunkAssignBool(void* ctx, bool val) {
        *static_cast<ManagerVariable*>(ctx) = val;
    }
    static void thunkCreateVarTyped(void* ctx, const char* name, const char* type, bool constant) {
        static_cast<ManagerVariable*>(ctx)->createVar(
            std::string(name ? name : ""),
            std::string(type ? type : ""),
            constant
        );
    }
    static void thunkCreateVarVal(void* ctx, const char* name, const Var* val, bool constant) {
        if (!val) return;
        auto* self = static_cast<ManagerVariable*>(ctx);
        std::string key = name ? name : "";
        if (key.empty() || self->isVarExisits(key)) return;
        Var copy = *val;
        copy.constant = constant;
        if (copy.type == static_cast<uint8_t>(VarIds::String)) {
            self->storeString(key, copy, copy.String);
        }
        self->Handler[key] = copy;
    }
    static bool thunkIsVarExists(void* ctx, const char* name) {
        return static_cast<ManagerVariable*>(ctx)->isVarExisits(name ? name : "");
    }
    static void thunkSetVar(void* ctx, const char* name, const Var* val) {
        if (!val) return;
        auto* self = static_cast<ManagerVariable*>(ctx);
        std::string key = name ? name : "";
        if (!self->isVarExisits(key)) return;
        switch (val->type) {
        case static_cast<uint8_t>(VarIds::Char):   self->setVar(key, val->Char); break;
        case static_cast<uint8_t>(VarIds::Int):    self->setVar(key, val->Int); break;
        case static_cast<uint8_t>(VarIds::Float):  self->setVar(key, val->Float); break;
        case static_cast<uint8_t>(VarIds::Double): self->setVar(key, val->Double); break;
        case static_cast<uint8_t>(VarIds::String): self->setVar(key, val->String ? val->String : ""); break;
        case static_cast<uint8_t>(VarIds::Bool):   self->setVar(key, val->Bool); break;
        default: break;
        }
    }
    static bool thunkGetVar(void* ctx, const char* name, Var* outVal) {
        if (!outVal) return false;
        auto* self = static_cast<ManagerVariable*>(ctx);
        std::string key = name ? name : "";
        auto it = self->Handler.find(key);
        if (it == self->Handler.end()) {
            *outVal = Var{};
            return false;
        }
        *outVal = it->second;
        return true;
    }
    static void thunkDelVar(void* ctx, const char* name) {
        static_cast<ManagerVariable*>(ctx)->delVar(name ? name : "");
    }
    static void thunkOnWarning(const char* msg) {
        if (msg && msg[0]) std::cerr << msg << "\n";
    }
    static void thunkCreateContainer(void* ctx, const char* name, const char* kind, const char* elemType, size_t rows, size_t cols, const double* initVals, size_t count, bool constant) {
        static_cast<ManagerVariable*>(ctx)->createContainer(
            name ? name : "", kind ? kind : "array", elemType ? elemType : "double",
            rows, cols, initVals, count, constant, false
        );
    }
    static size_t thunkGetContainerRows(void* ctx, const char* name) {
        return static_cast<ManagerVariable*>(ctx)->getContainerRows(name ? name : "");
    }
    static size_t thunkGetContainerCols(void* ctx, const char* name) {
        return static_cast<ManagerVariable*>(ctx)->getContainerCols(name ? name : "");
    }
    static size_t thunkGetContainerSize(void* ctx, const char* name) {
        return static_cast<ManagerVariable*>(ctx)->getContainerSize(name ? name : "");
    }
    static double thunkGetContainerAt(void* ctx, const char* name, size_t idx) {
        return static_cast<ManagerVariable*>(ctx)->getContainerAt(name ? name : "", idx);
    }
    static void thunkSetContainerAt(void* ctx, const char* name, size_t idx, double val) {
        static_cast<ManagerVariable*>(ctx)->setContainerAt(name ? name : "", idx, val);
    }
    static double thunkGetMatrixAt(void* ctx, const char* name, size_t r, size_t c) {
        return static_cast<ManagerVariable*>(ctx)->getMatrixAt(name ? name : "", r, c);
    }
    static void thunkSetMatrixAt(void* ctx, const char* name, size_t r, size_t c, double val) {
        static_cast<ManagerVariable*>(ctx)->setMatrixAt(name ? name : "", r, c, val);
    }
    static void thunkPushContainer(void* ctx, const char* name, double val) {
        static_cast<ManagerVariable*>(ctx)->pushContainer(name ? name : "", val);
    }
    static void thunkResizeContainer(void* ctx, const char* name, size_t rows, size_t cols) {
        static_cast<ManagerVariable*>(ctx)->resizeContainer(name ? name : "", rows, cols);
    }
    static const char* thunkGetContainerStrAt(void* ctx, const char* name, size_t idx) {
        return static_cast<ManagerVariable*>(ctx)->getContainerStrAt(name ? name : "", idx);
    }
    static void thunkSetContainerStrAt(void* ctx, const char* name, size_t idx, const char* val) {
        static_cast<ManagerVariable*>(ctx)->setContainerStrAt(name ? name : "", idx, val ? val : "");
    }
    static const char* thunkGetMatrixStrAt(void* ctx, const char* name, size_t r, size_t c) {
        return static_cast<ManagerVariable*>(ctx)->getMatrixStrAt(name ? name : "", r, c);
    }
    static void thunkSetMatrixStrAt(void* ctx, const char* name, size_t r, size_t c, const char* val) {
        static_cast<ManagerVariable*>(ctx)->setMatrixStrAt(name ? name : "", r, c, val ? val : "");
    }
    static void thunkPushContainerStr(void* ctx, const char* name, const char* val) {
        static_cast<ManagerVariable*>(ctx)->pushContainerStr(name ? name : "", val ? val : "");
    }
    static void* thunkInternVarRef(void* ctx, void* mvSelf, const char* name) {
        auto* mv = static_cast<ManagerVariable*>(ctx);
        std::lock_guard<std::recursive_mutex> lk(mv->mtx);
        const std::string key(name ? name : "");
        auto [it, inserted] = mv->hostRefSlots.emplace(key, FlowVarRefRaw{ mvSelf, "" });
        it->second.mv = mvSelf;
        it->second.name = it->first.c_str();
        return &it->second;
    }

    static const ManagerVariableOps& hostOps() {
        static const ManagerVariableOps ops{
            &thunkSetC,
            &thunkAssignInt,
            &thunkAssignFloat,
            &thunkAssignDouble,
            &thunkAssignChar,
            &thunkAssignString,
            &thunkAssignBool,
            &thunkCreateVarTyped,
            &thunkCreateVarVal,
            &thunkIsVarExists,
            &thunkSetVar,
            &thunkGetVar,
            &thunkDelVar,
            &thunkOnWarning,
            &thunkCreateContainer,
            &thunkGetContainerRows,
            &thunkGetContainerCols,
            &thunkGetContainerSize,
            &thunkGetContainerAt,
            &thunkSetContainerAt,
            &thunkGetMatrixAt,
            &thunkSetMatrixAt,
            &thunkPushContainer,
            &thunkResizeContainer,
            &thunkGetContainerStrAt,
            &thunkSetContainerStrAt,
            &thunkGetMatrixStrAt,
            &thunkSetMatrixStrAt,
            &thunkPushContainerStr,
            &thunkInternVarRef
        };
        return ops;
    }

public:
    void warn(const char* msg) const {
        if (msg && msg[0]) std::cerr << msg << "\n";
    }

    ManagerVariableBridge makeBridge() {
        return ManagerVariableBridge{ this, &hostOps() };
    }

    FlowVarRef<ManagerVariable>& var(const char* name);
    FlowVarRef<ManagerVariable>& var(const std::string& name);
};

#endif

template<typename MV>
struct FlowVarRef {
    MV* mv = nullptr;
    const char* name = "";

    constexpr FlowVarRef() = default;
    constexpr FlowVarRef(MV* m, const char* n) : mv(m), name(n ? n : "") {}

    FlowVarRef& operator=(const FlowVarRef& other) {
        if (this == &other || !mv || !other.mv) return *this;
        Var ov = other.mv->getVar(other.name);
        switch (ov.type) {
        case static_cast<uint8_t>(VarIds::Char):   *this = ov.Char; break;
        case static_cast<uint8_t>(VarIds::Int):    *this = ov.Int; break;
        case static_cast<uint8_t>(VarIds::Float):  *this = ov.Float; break;
        case static_cast<uint8_t>(VarIds::Double): *this = ov.Double; break;
        case static_cast<uint8_t>(VarIds::Bool):   *this = ov.Bool; break;
        case static_cast<uint8_t>(VarIds::String): *this = (ov.String ? ov.String : ""); break;
        default: break;
        }
        return *this;
    }

    template<typename T>
    FlowVarRef& operator=(const T& val) {
        if (!mv) return *this;
        if constexpr (std::is_same_v<std::decay_t<T>, std::string>) {
            if (!mv->isVarExisits(name)) {
                mv->createVar(name, val.c_str(), false);
            } else {
                mv->setC(name);
                *mv = val.c_str();
            }
        } else if constexpr (std::is_convertible_v<T, const char*>) {
            const char* cstr = static_cast<const char*>(val);
            if (!mv->isVarExisits(name)) {
                mv->createVar(name, cstr ? cstr : "", false);
            } else {
                mv->setC(name);
                *mv = (cstr ? cstr : "");
            }
        } else if constexpr (std::is_arithmetic_v<std::decay_t<T>>) {
            if (!mv->isVarExisits(name)) {
                mv->createVar(name, val, false);
            } else {
                mv->setC(name);
                *mv = val;
            }
        }
        return *this;
    }

    template<typename T, std::enable_if_t<std::is_arithmetic_v<T>, int> = 0>
    FlowVarRef& operator+=(T rhs) { *this = (asDouble() + static_cast<double>(rhs)); return *this; }
    template<typename T, std::enable_if_t<std::is_arithmetic_v<T>, int> = 0>
    FlowVarRef& operator-=(T rhs) { *this = (asDouble() - static_cast<double>(rhs)); return *this; }
    template<typename T, std::enable_if_t<std::is_arithmetic_v<T>, int> = 0>
    FlowVarRef& operator*=(T rhs) { *this = (asDouble() * static_cast<double>(rhs)); return *this; }
    template<typename T, std::enable_if_t<std::is_arithmetic_v<T>, int> = 0>
    FlowVarRef& operator/=(T rhs) { *this = (asDouble() / static_cast<double>(rhs)); return *this; }

    long long asInt64() const {
        if (!mv) return 0;
        Var v = mv->getVar(name);
        switch (v.type) {
        case static_cast<uint8_t>(VarIds::Int):    return static_cast<long long>(v.Int);
        case static_cast<uint8_t>(VarIds::Float):  return static_cast<long long>(v.Float);
        case static_cast<uint8_t>(VarIds::Double): return static_cast<long long>(v.Double);
        case static_cast<uint8_t>(VarIds::Bool):   return v.Bool ? 1LL : 0LL;
        case static_cast<uint8_t>(VarIds::Char):   return static_cast<long long>(v.Char);
        case static_cast<uint8_t>(VarIds::String): {
            if (!v.String || !v.String[0]) return 0LL;
            char* endPtr = nullptr;
            long long parsed = std::strtoll(v.String, &endPtr, 10);
            if (endPtr == v.String || *endPtr != '\0') {
                if (mv) mv->warn("[Flow Safety] Type mismatch: reading non-numeric string variable as integer");
            }
            return parsed;
        }
        default: return 0LL;
        }
    }

    double asDouble() const {
        if (!mv) return 0.0;
        Var v = mv->getVar(name);
        switch (v.type) {
        case static_cast<uint8_t>(VarIds::Int):    return static_cast<double>(v.Int);
        case static_cast<uint8_t>(VarIds::Float):  return static_cast<double>(v.Float);
        case static_cast<uint8_t>(VarIds::Double): return v.Double;
        case static_cast<uint8_t>(VarIds::Bool):   return v.Bool ? 1.0 : 0.0;
        case static_cast<uint8_t>(VarIds::Char):   return static_cast<double>(v.Char);
        case static_cast<uint8_t>(VarIds::String): {
            if (!v.String || !v.String[0]) return 0.0;
            char* endPtr = nullptr;
            double parsed = std::strtod(v.String, &endPtr);
            if (endPtr == v.String || *endPtr != '\0') {
                if (mv) mv->warn("[Flow Safety] Type mismatch: reading non-numeric string variable as double");
            }
            return parsed;
        }
        default: return 0.0;
        }
    }

    std::string asString() const {
        if (!mv) return {};
        Var v = mv->getVar(name);
        switch (v.type) {
        case static_cast<uint8_t>(VarIds::String):
        case static_cast<uint8_t>(VarIds::Array):
        case static_cast<uint8_t>(VarIds::Vector):
        case static_cast<uint8_t>(VarIds::Matrix):
        case static_cast<uint8_t>(VarIds::Struct):
            return v.String ? std::string(v.String) : std::string();
        case static_cast<uint8_t>(VarIds::Char):   return std::string(1, v.Char);
        case static_cast<uint8_t>(VarIds::Bool):   return v.Bool ? "true" : "false";
        case static_cast<uint8_t>(VarIds::Int):    return std::to_string(v.Int);
        case static_cast<uint8_t>(VarIds::Float):  return std::to_string(v.Float);
        case static_cast<uint8_t>(VarIds::Double): return std::to_string(v.Double);
        default: return {};
        }
    }

    struct ElemProxy {
        MV* mv = nullptr;
        const char* name = "";
        size_t idx = 0;
        bool isMatrix = false;
        size_t r = 0;
        size_t c = 0;

        double get() const {
            if (!mv) return 0.0;
            return isMatrix ? mv->getMatrixAt(name, r, c) : mv->getContainerAt(name, idx);
        }
        std::string asString() const {
            if (!mv) return {};
            const char* s = isMatrix ? mv->getMatrixStrAt(name, r, c) : mv->getContainerStrAt(name, idx);
            if (s && s[0]) return std::string(s);
            return std::to_string(get());
        }
        ElemProxy& operator=(double val) {
            if (!mv) return *this;
            if (isMatrix) mv->setMatrixAt(name, r, c, val);
            else mv->setContainerAt(name, idx, val);
            return *this;
        }
        ElemProxy& operator=(const char* val) {
            if (!mv) return *this;
            if (isMatrix) mv->setMatrixStrAt(name, r, c, val ? val : "");
            else mv->setContainerStrAt(name, idx, val ? val : "");
            return *this;
        }
        ElemProxy& operator=(const std::string& val) {
            return (*this = val.c_str());
        }
        ElemProxy& operator=(const ElemProxy& other) {
            return (*this = other.get());
        }
        ElemProxy& operator+=(double rhs) { return (*this = get() + rhs); }
        ElemProxy& operator-=(double rhs) { return (*this = get() - rhs); }
        ElemProxy& operator*=(double rhs) { return (*this = get() * rhs); }
        ElemProxy& operator/=(double rhs) { return (*this = get() / rhs); }
        operator double() const { return get(); }
        operator std::string() const { return asString(); }
        int asInt() const { return static_cast<int>(get()); }
        float asFloat() const { return static_cast<float>(get()); }
        double asDouble() const { return get(); }
        char asChar() const { std::string s = asString(); return s.empty() ? '\0' : s[0]; }
        friend std::ostream& operator<<(std::ostream& os, const ElemProxy& p) {
            if (p.mv) {
                const char* s = p.isMatrix ? p.mv->getMatrixStrAt(p.name, p.r, p.c) : p.mv->getContainerStrAt(p.name, p.idx);
                if (s && s[0]) return os << s;
            }
            return os << p.get();
        }
    };

    ElemProxy operator[](size_t idx) const {
        return ElemProxy{ mv, name, idx, false, 0, 0 };
    }
    ElemProxy operator()(size_t r, size_t c) const {
        return ElemProxy{ mv, name, 0, true, r, c };
    }
    ElemProxy at(size_t r, size_t c) const {
        return ElemProxy{ mv, name, 0, true, r, c };
    }
    size_t size() const { return mv ? mv->getContainerSize(name) : 0; }
    size_t rows() const { return mv ? mv->getContainerRows(name) : 0; }
    size_t cols() const { return mv ? mv->getContainerCols(name) : 0; }
    void push_back(double val) const { if (mv) mv->pushContainer(name, val); }
    void push_back(const char* val) const { if (mv) mv->pushContainerStr(name, val ? val : ""); }
    void push_back(const std::string& val) const { if (mv) mv->pushContainerStr(name, val.c_str()); }
    void resize(size_t n) const { if (mv) mv->resizeContainer(name, 1, n); }
    void resize(size_t r, size_t c) const { if (mv) mv->resizeContainer(name, r, c); }

    bool asBool() const {
        if (!mv) return false;
        Var v = mv->getVar(name);
        if (v.type == static_cast<uint8_t>(VarIds::Bool)) return v.Bool;
        if (v.type == static_cast<uint8_t>(VarIds::String)) {
            return v.String && v.String[0] && std::strcmp(v.String, "false") != 0 && std::strcmp(v.String, "0") != 0;
        }
        return asDouble() != 0.0;
    }

    operator int() const { return static_cast<int>(asInt64()); }
    operator long() const { return static_cast<long>(asInt64()); }
    operator long long() const { return asInt64(); }
    operator float() const { return static_cast<float>(asDouble()); }
    operator double() const { return asDouble(); }
    operator bool() const { return asBool(); }
    operator std::string() const { return asString(); }

    friend double operator+(const FlowVarRef& a, const FlowVarRef& b) { return a.asDouble() + b.asDouble(); }
    friend double operator-(const FlowVarRef& a, const FlowVarRef& b) { return a.asDouble() - b.asDouble(); }
    friend double operator*(const FlowVarRef& a, const FlowVarRef& b) { return a.asDouble() * b.asDouble(); }
    friend double operator/(const FlowVarRef& a, const FlowVarRef& b) { return a.asDouble() / b.asDouble(); }
    friend long long operator%(const FlowVarRef& a, const FlowVarRef& b) { return a.asInt64() % b.asInt64(); }

    template<typename T, std::enable_if_t<std::is_arithmetic_v<T>, int> = 0>
    friend double operator+(const FlowVarRef& a, T b) { return a.asDouble() + static_cast<double>(b); }
    template<typename T, std::enable_if_t<std::is_arithmetic_v<T>, int> = 0>
    friend double operator+(T a, const FlowVarRef& b) { return static_cast<double>(a) + b.asDouble(); }
    template<typename T, std::enable_if_t<std::is_arithmetic_v<T>, int> = 0>
    friend double operator-(const FlowVarRef& a, T b) { return a.asDouble() - static_cast<double>(b); }
    template<typename T, std::enable_if_t<std::is_arithmetic_v<T>, int> = 0>
    friend double operator-(T a, const FlowVarRef& b) { return static_cast<double>(a) - b.asDouble(); }
    template<typename T, std::enable_if_t<std::is_arithmetic_v<T>, int> = 0>
    friend double operator*(const FlowVarRef& a, T b) { return a.asDouble() * static_cast<double>(b); }
    template<typename T, std::enable_if_t<std::is_arithmetic_v<T>, int> = 0>
    friend double operator*(T a, const FlowVarRef& b) { return static_cast<double>(a) * b.asDouble(); }
    template<typename T, std::enable_if_t<std::is_arithmetic_v<T>, int> = 0>
    friend double operator/(const FlowVarRef& a, T b) { return a.asDouble() / static_cast<double>(b); }
    template<typename T, std::enable_if_t<std::is_arithmetic_v<T>, int> = 0>
    friend double operator/(T a, const FlowVarRef& b) { return static_cast<double>(a) / b.asDouble(); }
    template<typename T, std::enable_if_t<std::is_integral_v<T>, int> = 0>
    friend long long operator%(const FlowVarRef& a, T b) { return a.asInt64() % static_cast<long long>(b); }

    friend bool operator==(const FlowVarRef& a, const FlowVarRef& b) { return a.asDouble() == b.asDouble(); }
    friend bool operator!=(const FlowVarRef& a, const FlowVarRef& b) { return !(a == b); }
    friend bool operator<(const FlowVarRef& a, const FlowVarRef& b) { return a.asDouble() < b.asDouble(); }
    friend bool operator<=(const FlowVarRef& a, const FlowVarRef& b) { return a.asDouble() <= b.asDouble(); }
    friend bool operator>(const FlowVarRef& a, const FlowVarRef& b) { return a.asDouble() > b.asDouble(); }
    friend bool operator>=(const FlowVarRef& a, const FlowVarRef& b) { return a.asDouble() >= b.asDouble(); }

    template<typename T, std::enable_if_t<std::is_arithmetic_v<T>, int> = 0>
    friend bool operator==(const FlowVarRef& a, T b) { return a.asDouble() == static_cast<double>(b); }
    template<typename T, std::enable_if_t<std::is_arithmetic_v<T>, int> = 0>
    friend bool operator!=(const FlowVarRef& a, T b) { return a.asDouble() != static_cast<double>(b); }
    template<typename T, std::enable_if_t<std::is_arithmetic_v<T>, int> = 0>
    friend bool operator<(const FlowVarRef& a, T b) { return a.asDouble() < static_cast<double>(b); }
    template<typename T, std::enable_if_t<std::is_arithmetic_v<T>, int> = 0>
    friend bool operator<=(const FlowVarRef& a, T b) { return a.asDouble() <= static_cast<double>(b); }
    template<typename T, std::enable_if_t<std::is_arithmetic_v<T>, int> = 0>
    friend bool operator>(const FlowVarRef& a, T b) { return a.asDouble() > static_cast<double>(b); }
    template<typename T, std::enable_if_t<std::is_arithmetic_v<T>, int> = 0>
    friend bool operator>=(const FlowVarRef& a, T b) { return a.asDouble() >= static_cast<double>(b); }

    friend bool operator==(const FlowVarRef& a, const std::string& b) { return a.asString() == b; }
    friend bool operator!=(const FlowVarRef& a, const std::string& b) { return a.asString() != b; }
    friend bool operator==(const FlowVarRef& a, const char* b) { return a.asString() == (b ? b : ""); }
    friend bool operator!=(const FlowVarRef& a, const char* b) { return a.asString() != (b ? b : ""); }

    friend std::ostream& operator<<(std::ostream& os, const FlowVarRef& v) {
        return os << v.asString();
    }
};

static_assert(sizeof(FlowVarRef<ManagerVariable>) == sizeof(FlowVarRefRaw), "FlowVarRef layout must match FlowVarRefRaw");
static_assert(alignof(FlowVarRef<ManagerVariable>) == alignof(FlowVarRefRaw), "FlowVarRef alignment must match FlowVarRefRaw");

#ifdef FLOW_SMART_FUNC_DLL

inline FlowVarRef<ManagerVariable>& ManagerVariable::var(const char* name) {
    if (ops && ops->internVarRef && ctx) {
        if (void* slot = ops->internVarRef(ctx, this, name ? name : "")) {
            return *static_cast<FlowVarRef<ManagerVariable>*>(slot);
        }
    }
    static FlowVarRef<ManagerVariable> nullRef{};
    return nullRef;
}

inline FlowVarRef<ManagerVariable>& ManagerVariable::var(const std::string& name) {
    return var(name.c_str());
}

#else

inline FlowVarRef<ManagerVariable>& ManagerVariable::var(const char* name) {
    std::lock_guard<std::recursive_mutex> lk(mtx);
    const std::string key(name ? name : "");
    auto [it, inserted] = hostRefSlots.emplace(key, FlowVarRefRaw{ this, "" });
    it->second.mv = this;
    it->second.name = it->first.c_str();
    return *reinterpret_cast<FlowVarRef<ManagerVariable>*>(&it->second);
}

inline FlowVarRef<ManagerVariable>& ManagerVariable::var(const std::string& name) {
    return var(name.c_str());
}

#endif
