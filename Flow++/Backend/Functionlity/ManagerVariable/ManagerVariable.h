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
};

struct ManagerVariableBridge {
    void* ctx = nullptr;
    const ManagerVariableOps* ops = nullptr;
};

#ifdef FLOW_SMART_FUNC_DLL

#include <string>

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
};

static_assert(sizeof(ManagerVariable) == sizeof(ManagerVariableBridge), "DLL ManagerVariable must match ManagerVariableBridge");
static_assert(std::is_standard_layout_v<ManagerVariable>, "DLL ManagerVariable must be standard layout");

#else

#include <iostream>
#include <unordered_map>
#include <string>
#include <any>
#include <utility>
#include <cstdio>
#include <memory>
#include <future>

struct ManagerVariableR {
    std::string Root = "Root";
    std::unordered_map<std::string, Var> Handler;
};

struct ManagerVariable {
public:

    std::unordered_map<std::string, Var> Handler;
    std::unordered_map<std::string, std::string> stringStorage;
    bool global = false;
    uint16_t scopeId = 0;

    std::string Root = "Return";

private:
    void storeString(const std::string& name, Var& v, const char* val) {
        std::string& owned = stringStorage[name];
        owned = (val != nullptr) ? val : "";
        v.String = owned.c_str();
    }

public:
    void clear() {
        Handler.clear();
        stringStorage.clear();
        Root = "Return";
    }

    void setC(std::string Name) {
        Root = std::move(Name);
    }

    template<typename T>
    void operator=(T val){
        
        if (Handler.find(Root) == Handler.end()) {
            std::cerr << "No Variable Exisit " << Root << "\n";
            return;
        }

        Var &V = Handler[Root];
        if (V.constant) {
            std::cout << "Constant Variable " << Root << "\n";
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

        std::cout << isVarExisits(Name) << "\n";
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
        if (Name.empty()) {
            std::cout << "Name Empty, setVar, Normal\n";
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
        if (!isVarExisits(Name)) return;
        if (Handler[Name].constant) {
            std::cout << "Constant Variable " << Name << "\n";
            return;
        }

        if constexpr (std::is_convertible_v<Type, const char*>) {
            if (Handler[Name].type == static_cast<uint8_t>(VarIds::String)) {
                storeString(Name, Handler[Name], static_cast<const char*>(Value));
                return;
            }
        }
        Handler[Name].setVar(Value);
    }

    Var getVar(std::string Name) {
        if (!isVarExisits(Name)) return {};
        return Handler[Name];
    }

    void delVar(std::string Name) {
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
            &thunkDelVar
        };
        return ops;
    }

public:
    ManagerVariableBridge makeBridge() {
        return ManagerVariableBridge{ this, &hostOps() };
    }
};

#endif
