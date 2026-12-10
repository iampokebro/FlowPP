#pragma once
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

    FlowVarRef<ManagerVariable> var(const char* name);
    FlowVarRef<ManagerVariable> var(const std::string& name);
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

template<typename MV>
struct FlowVarRef;

struct ManagerVariableR {
    std::string Root = "Root";
    std::unordered_map<std::string, Var> Handler;
};

struct ManagerVariable {
public:

    mutable std::recursive_mutex mtx;
    std::unordered_map<std::string, Var> Handler;
    std::unordered_map<std::string, std::string> stringStorage;
    bool global = false;
    uint16_t scopeId = 1;

    std::string Root = "Return";

    ManagerVariable() = default;
    ManagerVariable(const ManagerVariable& other) {
        std::lock_guard<std::recursive_mutex> lk(other.mtx);
        Handler = other.Handler;
        stringStorage = other.stringStorage;
        global = other.global;
        scopeId = other.scopeId;
        Root = other.Root;
        for (auto& [k, v] : Handler) {
            if (v.type == static_cast<uint8_t>(VarIds::String)) {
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
        global = other.global;
        scopeId = other.scopeId;
        Root = other.Root;
        for (auto& [k, v] : Handler) {
            if (v.type == static_cast<uint8_t>(VarIds::String)) {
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

public:
    void clear() {
        std::lock_guard<std::recursive_mutex> lk(mtx);
        Handler.clear();
        stringStorage.clear();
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

        if constexpr (std::is_arithmetic_v<T>) {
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
        if (v.type == static_cast<uint8_t>(VarIds::String)) {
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
            &thunkOnWarning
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

    FlowVarRef<ManagerVariable> var(const char* name);
    FlowVarRef<ManagerVariable> var(const std::string& name);
};

#endif

template<typename MV>
struct FlowVarRef {
    MV* mv = nullptr;
    const char* name = "";

    FlowVarRef(MV* m, const char* n) : mv(m), name(n ? n : "") {}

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
        case static_cast<uint8_t>(VarIds::String): return v.String ? std::string(v.String) : std::string();
        case static_cast<uint8_t>(VarIds::Char):   return std::string(1, v.Char);
        case static_cast<uint8_t>(VarIds::Bool):   return v.Bool ? "true" : "false";
        case static_cast<uint8_t>(VarIds::Int):    return std::to_string(v.Int);
        case static_cast<uint8_t>(VarIds::Float):  return std::to_string(v.Float);
        case static_cast<uint8_t>(VarIds::Double): return std::to_string(v.Double);
        default: return {};
        }
    }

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

inline FlowVarRef<ManagerVariable> ManagerVariable::var(const char* name) {
    return FlowVarRef<ManagerVariable>(this, name);
}

inline FlowVarRef<ManagerVariable> ManagerVariable::var(const std::string& name) {
    return FlowVarRef<ManagerVariable>(this, name.c_str());
}
