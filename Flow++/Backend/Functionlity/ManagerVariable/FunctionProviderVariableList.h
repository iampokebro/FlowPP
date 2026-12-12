#pragma once
#include <cstdint>

enum class VarIds : uint8_t {
    Char = 0,
    Int = 1,
    Float = 2,
    Double = 3,
    String = 4,
    Bool = 5,
    Array = 6,
    Vector = 7,
    Matrix = 8,
    Struct = 9
};

#ifndef FLOW_SMART_FUNC_DLL
#include <vector>
#include <string>

inline std::vector<std::string> VarTypes = {
    "char", "int", "float", "double", "string", "bool", "array", "vector", "matrix", "struct"
};
#endif
