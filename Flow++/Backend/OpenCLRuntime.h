#pragma once

#ifndef CL_TARGET_OPENCL_VERSION
#define CL_TARGET_OPENCL_VERSION 120
#endif

#include <algorithm>
#include <cctype>
#include <cstdint>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <mutex>
#include <sstream>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <vector>

#include <clang-c/Index.h>

#include <CL/cl.h>
#include "Global Handlers/HandlerMasterFunction.h"
#include "Global Handlers/MasterHandlerVar.h"
#include "PlatformPaths.h"

#if defined(_WIN32)
  #ifndef NOMINMAX
    #define NOMINMAX
  #endif
  #include <windows.h>
#else
  #include <dlfcn.h>
#endif

namespace flow_gpu {

struct OpenCLDeviceInfo {
    int index = 0;
    cl_platform_id platform = nullptr;
    cl_device_id device = nullptr;
    std::string name;
    std::string vendor;
    std::string type;
    std::string version;
    cl_uint computeUnits = 0;
    size_t maxWorkGroup = 64;
    uint64_t globalMemMB = 0;
};

struct GpuBufferSlot {
    std::string name;
    std::string elemType = "float"; // "float" | "int" | "double"
    std::string shapeKind = "array"; // "array" | "vector" | "matrix"
    size_t rows = 1;
    size_t cols = 0;
    size_t count = 0;
    std::vector<uint8_t> hostBytes;
    cl_mem mem = nullptr;
};

struct GpuScalarSlot {
    std::string name;
    std::string c99Type = "int";
    uint8_t varType = 0;
    std::vector<uint8_t> bytes;
    cl_mem mem = nullptr;
};

struct GpuFuncParam {
    std::string type;
    std::string name;
    bool isConst = false;
};

struct GpuCompiledFunc {
    std::string name;
    std::string codeNode;
    std::string returnType;
    bool isKernel = false;
    std::vector<GpuFuncParam> params;
};

struct GpuModuleEntry {
    std::string name;
    std::string code;
    std::vector<GpuCompiledFunc> functions;
};

struct GpuSmartFuncEntry {
    std::string name;
    std::string group;
    std::string returnType = "void";
    std::string code;
};

struct GpuGraphFuncEntry {
    std::string name;
    std::string returnType = "void";
    std::vector<GpuFuncParam> params;
    std::string openclDef;
};

struct OpenCLApi {
    bool loaded = false;
#if defined(_WIN32)
    HMODULE lib = nullptr;
#else
    void* lib = nullptr;
#endif

    decltype(&::clGetPlatformIDs) clGetPlatformIDs = nullptr;
    decltype(&::clGetPlatformInfo) clGetPlatformInfo = nullptr;
    decltype(&::clGetDeviceIDs) clGetDeviceIDs = nullptr;
    decltype(&::clGetDeviceInfo) clGetDeviceInfo = nullptr;
    decltype(&::clCreateContext) clCreateContext = nullptr;
    decltype(&::clReleaseContext) clReleaseContext = nullptr;
    decltype(&::clCreateCommandQueue) clCreateCommandQueue = nullptr;
    decltype(&::clReleaseCommandQueue) clReleaseCommandQueue = nullptr;
    decltype(&::clFinish) clFinish = nullptr;
    decltype(&::clCreateBuffer) clCreateBuffer = nullptr;
    decltype(&::clReleaseMemObject) clReleaseMemObject = nullptr;
    decltype(&::clEnqueueReadBuffer) clEnqueueReadBuffer = nullptr;
    decltype(&::clEnqueueWriteBuffer) clEnqueueWriteBuffer = nullptr;
    decltype(&::clCreateProgramWithSource) clCreateProgramWithSource = nullptr;
    decltype(&::clBuildProgram) clBuildProgram = nullptr;
    decltype(&::clGetProgramBuildInfo) clGetProgramBuildInfo = nullptr;
    decltype(&::clReleaseProgram) clReleaseProgram = nullptr;
    decltype(&::clCreateKernel) clCreateKernel = nullptr;
    decltype(&::clReleaseKernel) clReleaseKernel = nullptr;
    decltype(&::clSetKernelArg) clSetKernelArg = nullptr;
    decltype(&::clEnqueueNDRangeKernel) clEnqueueNDRangeKernel = nullptr;

    template <typename FnPtr>
    bool bind(FnPtr& dst, const char* sym) {
#if defined(_WIN32)
        dst = reinterpret_cast<FnPtr>(GetProcAddress(lib, sym));
#else
        dst = reinterpret_cast<FnPtr>(dlsym(lib, sym));
#endif
        return dst != nullptr;
    }

    bool init() {
        if (loaded) return true;
#if defined(_WIN32)
        lib = LoadLibraryA("OpenCL.dll");
#else
        lib = dlopen("libOpenCL.so.1", RTLD_LAZY);
        if (!lib) lib = dlopen("libOpenCL.so", RTLD_LAZY);
#endif
        if (!lib) return false;

        bool ok = true;
        ok &= bind(clGetPlatformIDs, "clGetPlatformIDs");
        ok &= bind(clGetPlatformInfo, "clGetPlatformInfo");
        ok &= bind(clGetDeviceIDs, "clGetDeviceIDs");
        ok &= bind(clGetDeviceInfo, "clGetDeviceInfo");
        ok &= bind(clCreateContext, "clCreateContext");
        ok &= bind(clReleaseContext, "clReleaseContext");
        ok &= bind(clCreateCommandQueue, "clCreateCommandQueue");
        ok &= bind(clReleaseCommandQueue, "clReleaseCommandQueue");
        ok &= bind(clFinish, "clFinish");
        ok &= bind(clCreateBuffer, "clCreateBuffer");
        ok &= bind(clReleaseMemObject, "clReleaseMemObject");
        ok &= bind(clEnqueueReadBuffer, "clEnqueueReadBuffer");
        ok &= bind(clEnqueueWriteBuffer, "clEnqueueWriteBuffer");
        ok &= bind(clCreateProgramWithSource, "clCreateProgramWithSource");
        ok &= bind(clBuildProgram, "clBuildProgram");
        ok &= bind(clGetProgramBuildInfo, "clGetProgramBuildInfo");
        ok &= bind(clReleaseProgram, "clReleaseProgram");
        ok &= bind(clCreateKernel, "clCreateKernel");
        ok &= bind(clReleaseKernel, "clReleaseKernel");
        ok &= bind(clSetKernelArg, "clSetKernelArg");
        ok &= bind(clEnqueueNDRangeKernel, "clEnqueueNDRangeKernel");
        loaded = ok;
        return loaded;
    }
};

inline std::string jsonEscapeCl(const std::string& s) {
    std::string out;
    out.reserve(s.size() + 8);
    for (unsigned char c : s) {
        switch (c) {
        case '"': out += "\\\""; break;
        case '\\': out += "\\\\"; break;
        case '\n': out += "\\n"; break;
        case '\r': out += "\\r"; break;
        case '\t': out += "\\t"; break;
        default:
            if (c < 0x20) out += ' ';
            else out += static_cast<char>(c);
            break;
        }
    }
    return out;
}

inline std::string trimCl(const std::string& s) {
    size_t a = s.find_first_not_of(" \t\r\n");
    if (a == std::string::npos) return "";
    size_t b = s.find_last_not_of(" \t\r\n");
    return s.substr(a, b - a + 1);
}

inline std::string stripCommentsAndStringsForScan(const std::string& src) {
    std::string out;
    out.reserve(src.size());
    bool inLine = false, inBlock = false, inStr = false, inChar = false;
    for (size_t i = 0; i < src.size(); ++i) {
        char c = src[i];
        char n = (i + 1 < src.size()) ? src[i + 1] : '\0';
        if (inLine) {
            if (c == '\n') { inLine = false; out.push_back('\n'); }
            else out.push_back(' ');
            continue;
        }
        if (inBlock) {
            if (c == '*' && n == '/') { inBlock = false; out += "  "; ++i; }
            else out.push_back(c == '\n' ? '\n' : ' ');
            continue;
        }
        if (inStr) {
            if (c == '\\' && i + 1 < src.size()) { out += "  "; ++i; }
            else { out.push_back(' '); if (c == '"') inStr = false; }
            continue;
        }
        if (inChar) {
            if (c == '\\' && i + 1 < src.size()) { out += "  "; ++i; }
            else { out.push_back(' '); if (c == '\'') inChar = false; }
            continue;
        }
        if (c == '/' && n == '/') { inLine = true; out += "  "; ++i; continue; }
        if (c == '/' && n == '*') { inBlock = true; out += "  "; ++i; continue; }
        if (c == '"') { inStr = true; out.push_back(' '); continue; }
        if (c == '\'') { inChar = true; out.push_back(' '); continue; }
        out.push_back(c);
    }
    return out;
}

inline const std::unordered_set<std::string>& getOpenClC99Builtins() {
    static const std::unordered_set<std::string> kBuiltins = {
        // C / OpenCL keywords & casts
        "if", "else", "for", "while", "do", "switch", "case", "return", "sizeof",
        "__kernel", "kernel", "__global", "global", "__local", "local", "__constant", "constant", "__private", "private",
        // Work-item functions
        "get_work_dim", "get_global_size", "get_global_id", "get_local_size", "get_local_id",
        "get_num_groups", "get_group_id", "get_global_offset",
        // Synchronization & mem fences
        "barrier", "mem_fence", "read_mem_fence", "write_mem_fence",
        // Math functions
        "acos", "acosh", "acospi", "asin", "asinh", "asinpi", "atan", "atan2", "atanh", "atanpi", "atan2pi",
        "cbrt", "ceil", "copysign", "cos", "cosh", "cospi", "erfc", "erf", "exp", "exp2", "exp10", "expm1",
        "fabs", "fdim", "floor", "fma", "fmax", "fmin", "fmod", "fract", "frexp", "hypot", "ilogb",
        "ldexp", "lgamma", "log", "log2", "log10", "log1p", "logb", "mad", "maxmag", "minmag", "modf",
        "nan", "nextafter", "pow", "pown", "powr", "remainder", "remquo", "rint", "rootn", "round", "rsqrt",
        "sin", "sincos", "sinh", "sinpi", "sqrt", "tan", "tanh", "tanpi", "tgamma", "trunc",
        "half_cos", "half_divide", "half_exp", "half_exp2", "half_exp10", "half_log", "half_log2", "half_log10",
        "half_powr", "half_recip", "half_rsqrt", "half_sin", "half_sqrt", "half_tan",
        "native_cos", "native_divide", "native_exp", "native_exp2", "native_exp10", "native_log",
        "native_log2", "native_log10", "native_powr", "native_recip", "native_rsqrt", "native_sin",
        "native_sqrt", "native_tan",
        // Common / Integer / Geometric / Relational / Atomic
        "abs", "abs_diff", "add_sat", "hadd", "rhadd", "clamp", "clz", "mad_hi", "mad_sat",
        "max", "min", "mix", "mul_hi", "rotate", "sub_sat", "upsample", "popcount", "mad24", "mul24",
        "step", "smoothstep", "sign", "degrees", "radians",
        "cross", "dot", "distance", "length", "normalize", "fast_distance", "fast_length", "fast_normalize",
        "isequal", "isnotequal", "isgreater", "isgreaterequal", "isless", "islessequal", "islessgreater",
        "isfinite", "isinf", "isnan", "isnormal", "isordered", "isunordered", "signbit",
        "any", "all", "bitselect", "select",
        "atomic_add", "atomic_sub", "atomic_xchg", "atomic_inc", "atomic_dec", "atomic_cmpxchg",
        "atomic_min", "atomic_max", "atomic_and", "atomic_or", "atomic_xor",
        "atom_add", "atom_sub", "atom_xchg", "atom_inc", "atom_dec", "atom_cmpxchg"
    };
    return kBuiltins;
}

class FlowOpenCLRuntime {
public:
    static FlowOpenCLRuntime& instance() {
        static FlowOpenCLRuntime inst;
        return inst;
    }

    std::string listDevicesJson() {
        std::lock_guard<std::recursive_mutex> lk(mtx_);
        ensureDevicesEnumerated();
        std::string json = "{\"ok\":true,\"runtimeLoaded\":";
        json += (api_.loaded ? "true" : "false");
        json += ",\"selectedIndex\":" + std::to_string(selectedIdx_);
        json += ",\"error\":\"" + jsonEscapeCl(lastInitError_) + "\",\"devices\":[";
        for (size_t i = 0; i < devices_.size(); ++i) {
            const auto& d = devices_[i];
            if (i > 0) json += ",";
            json += "{\"index\":" + std::to_string(d.index) +
                ",\"name\":\"" + jsonEscapeCl(d.name) +
                "\",\"vendor\":\"" + jsonEscapeCl(d.vendor) +
                "\",\"type\":\"" + jsonEscapeCl(d.type) +
                "\",\"version\":\"" + jsonEscapeCl(d.version) +
                "\",\"computeUnits\":" + std::to_string(d.computeUnits) +
                ",\"maxWorkGroup\":" + std::to_string(d.maxWorkGroup) +
                ",\"globalMemMB\":" + std::to_string(d.globalMemMB) + "}";
        }
        json += "]}";
        return json;
    }

    std::string selectDeviceJson(int idx) {
        std::lock_guard<std::recursive_mutex> lk(mtx_);
        ensureDevicesEnumerated();
        if (devices_.empty()) {
            return "{\"ok\":false,\"error\":\"No OpenCL devices detected.\"}";
        }
        if (idx < -1 || idx >= static_cast<int>(devices_.size())) {
            return "{\"ok\":false,\"error\":\"Invalid device index.\"}";
        }
        if (idx != selectedIdx_ || !ctx_ || !queue_) {
            releaseContextAndBuffers();
            selectedIdx_ = idx;
            std::string err;
            if (!createContextForSelected(err)) {
                return "{\"ok\":false,\"error\":\"" + jsonEscapeCl(err) + "\"}";
            }
        }
        if (selectedIdx_ == -1) {
            return "{\"ok\":true,\"selectedIndex\":-1,\"name\":\"All Devices (GPU+CPU)\",\"type\":\"All\"}";
        }
        return "{\"ok\":true,\"selectedIndex\":" + std::to_string(selectedIdx_) +
            ",\"name\":\"" + jsonEscapeCl(devices_[selectedIdx_].name) +
            "\",\"type\":\"" + jsonEscapeCl(devices_[selectedIdx_].type) + "\"}";
    }

    static std::vector<double> parseNumericListCl(const std::string& raw) {
        std::vector<double> parsedVals;
        std::string cur;
        auto flush = [&]() {
            std::string t = trimCl(cur);
            cur.clear();
            if (t.empty()) return;
            try { parsedVals.push_back(std::stod(t)); } catch (...) { parsedVals.push_back(0.0); }
        };
        for (char ch : raw) {
            if (ch == ',' || ch == ';' || ch == '[' || ch == ']' || ch == '\n' || ch == '\r') {
                flush();
            } else {
                cur.push_back(ch);
            }
        }
        flush();
        return parsedVals;
    }

    static std::string formatBufferJsonDataArray(const GpuBufferSlot& b) {
        std::ostringstream oss;
        oss << "[";
        size_t limit = std::min<size_t>(b.count, 1024);
        for (size_t i = 0; i < limit; ++i) {
            if (i > 0) oss << ",";
            if (b.elemType == "int") {
                int32_t v = 0;
                std::memcpy(&v, b.hostBytes.data() + i * sizeof(int32_t), sizeof(int32_t));
                oss << v;
            } else if (b.elemType == "double") {
                double v = 0;
                std::memcpy(&v, b.hostBytes.data() + i * sizeof(double), sizeof(double));
                oss << (std::isfinite(v) ? v : 0.0);
            } else {
                float v = 0;
                std::memcpy(&v, b.hostBytes.data() + i * sizeof(float), sizeof(float));
                oss << (std::isfinite(v) ? v : 0.0f);
            }
        }
        oss << "]";
        return oss.str();
    }

    std::string buildBufferPayloadJson(const GpuBufferSlot& b) const {
        return "{\"ok\":true,\"name\":\"" + jsonEscapeCl(b.name) +
            "\",\"kind\":\"" + jsonEscapeCl(b.shapeKind) +
            "\",\"rows\":" + std::to_string(b.rows) +
            ",\"cols\":" + std::to_string(b.cols) +
            ",\"type\":\"" + b.elemType +
            "\",\"count\":" + std::to_string(b.count) +
            ",\"preview\":\"" + jsonEscapeCl(formatBufferPreview(b)) +
            "\",\"data\":" + formatBufferJsonDataArray(b) + "}";
    }

    std::string setBufferJson(
        const std::string& name,
        const std::string& elemType,
        size_t count,
        const std::string& dataCsv,
        const std::string& shapeKind = "array",
        size_t rows = 1,
        size_t cols = 0
    ) {
        std::lock_guard<std::recursive_mutex> lk(mtx_);
        std::string clean = trimCl(name);
        if (clean.empty()) return "{\"ok\":false,\"error\":\"Buffer name required\"}";
        std::string et = trimCl(elemType);
        if (et != "int" && et != "double" && et != "float") et = "float";
        std::string sk = trimCl(shapeKind);
        if (sk != "vector" && sk != "matrix") sk = "array";

        std::vector<double> parsedVals = parseNumericListCl(dataCsv);
        size_t r = 1;
        size_t c = count;
        if (sk == "matrix") {
            r = std::clamp<size_t>(rows < 1 ? 3 : rows, 1, 4096);
            c = std::clamp<size_t>(cols < 1 ? 3 : cols, 1, 4096);
            count = r * c;
        } else {
            r = 1;
            if (sk == "vector" && cols > 0) c = cols;
            else if (sk == "vector" && count <= 1 && parsedVals.size() > 1) c = parsedVals.size();
            else c = count;
            count = std::clamp<size_t>(c, 1, 16777216);
            c = count;
        }
        size_t n = std::clamp<size_t>(count, 1, 16777216);

        GpuBufferSlot& slot = buffers_[clean];
        if (slot.mem && api_.loaded) {
            api_.clReleaseMemObject(slot.mem);
            slot.mem = nullptr;
        }
        slot.name = clean;
        slot.elemType = et;
        slot.shapeKind = sk;
        slot.rows = r;
        slot.cols = c;
        slot.count = n;
        size_t elemSize = (et == "double") ? sizeof(double) : sizeof(float);
        slot.hostBytes.assign(n * elemSize, 0);

        for (size_t i = 0; i < n; ++i) {
            double v = parsedVals.empty() ? 0.0 : (parsedVals.size() == 1 ? parsedVals[0] : (i < parsedVals.size() ? parsedVals[i] : 0.0));
            if (et == "int") {
                int32_t iv = static_cast<int32_t>(v);
                std::memcpy(slot.hostBytes.data() + i * sizeof(int32_t), &iv, sizeof(int32_t));
            } else if (et == "double") {
                double dv = v;
                std::memcpy(slot.hostBytes.data() + i * sizeof(double), &dv, sizeof(double));
            } else {
                float fv = static_cast<float>(v);
                std::memcpy(slot.hostBytes.data() + i * sizeof(float), &fv, sizeof(float));
            }
        }

        std::string syncErr;
        ensureContext(syncErr);
        if (ctx_ && queue_ && api_.loaded) {
            cl_int clErr = CL_SUCCESS;
            slot.mem = api_.clCreateBuffer(ctx_, CL_MEM_READ_WRITE | CL_MEM_COPY_HOST_PTR, slot.hostBytes.size(), slot.hostBytes.data(), &clErr);
            if (clErr != CL_SUCCESS || !slot.mem) {
                return "{\"ok\":false,\"error\":\"clCreateBuffer failed (" + std::to_string(clErr) + ")\"}";
            }
        }

        return buildBufferPayloadJson(slot);
    }

    std::string getBufferJson(const std::string& name) {
        std::lock_guard<std::recursive_mutex> lk(mtx_);
        auto it = buffers_.find(trimCl(name));
        if (it == buffers_.end()) return "{\"ok\":false,\"error\":\"Buffer not found\"}";
        if (it->second.mem && queue_ && api_.loaded && !it->second.hostBytes.empty()) {
            api_.clEnqueueReadBuffer(queue_, it->second.mem, CL_TRUE, 0, it->second.hostBytes.size(), it->second.hostBytes.data(), 0, nullptr, nullptr);
        }
        return buildBufferPayloadJson(it->second);
    }

    std::string setBufferCellJson(const std::string& name, size_t r, size_t c, size_t idx, bool useRc, double val) {
        std::lock_guard<std::recursive_mutex> lk(mtx_);
        auto it = buffers_.find(trimCl(name));
        if (it == buffers_.end()) return "{\"ok\":false,\"error\":\"Buffer not found\"}";
        GpuBufferSlot& slot = it->second;
        size_t flatIdx = useRc ? (r * std::max<size_t>(1, slot.cols) + c) : idx;
        if (flatIdx >= slot.count) return "{\"ok\":false,\"error\":\"Index out of bounds\"}";
        if (slot.elemType == "int") {
            int32_t iv = static_cast<int32_t>(val);
            std::memcpy(slot.hostBytes.data() + flatIdx * sizeof(int32_t), &iv, sizeof(int32_t));
        } else if (slot.elemType == "double") {
            std::memcpy(slot.hostBytes.data() + flatIdx * sizeof(double), &val, sizeof(double));
        } else {
            float fv = static_cast<float>(val);
            std::memcpy(slot.hostBytes.data() + flatIdx * sizeof(float), &fv, sizeof(float));
        }
        if (slot.mem && queue_ && api_.loaded) {
            api_.clEnqueueWriteBuffer(queue_, slot.mem, CL_TRUE, 0, slot.hostBytes.size(), slot.hostBytes.data(), 0, nullptr, nullptr);
        }
        return buildBufferPayloadJson(slot);
    }

    std::string pushBufferJson(const std::string& name, double val) {
        std::lock_guard<std::recursive_mutex> lk(mtx_);
        auto it = buffers_.find(trimCl(name));
        if (it == buffers_.end()) return "{\"ok\":false,\"error\":\"GPU vector not found\"}";
        GpuBufferSlot& slot = it->second;
        slot.count += 1;
        slot.cols = slot.count;
        if (slot.elemType == "int") {
            int32_t iv = static_cast<int32_t>(val);
            size_t oldSz = slot.hostBytes.size();
            slot.hostBytes.resize(oldSz + sizeof(int32_t));
            std::memcpy(slot.hostBytes.data() + oldSz, &iv, sizeof(int32_t));
        } else if (slot.elemType == "double") {
            size_t oldSz = slot.hostBytes.size();
            slot.hostBytes.resize(oldSz + sizeof(double));
            std::memcpy(slot.hostBytes.data() + oldSz, &val, sizeof(double));
        } else {
            float fv = static_cast<float>(val);
            size_t oldSz = slot.hostBytes.size();
            slot.hostBytes.resize(oldSz + sizeof(float));
            std::memcpy(slot.hostBytes.data() + oldSz, &fv, sizeof(float));
        }
        if (slot.mem && api_.loaded) {
            api_.clReleaseMemObject(slot.mem);
            slot.mem = nullptr;
        }
        std::string syncErr;
        ensureContext(syncErr);
        if (ctx_ && queue_ && api_.loaded && !slot.hostBytes.empty()) {
            cl_int err = 0;
            slot.mem = api_.clCreateBuffer(ctx_, CL_MEM_READ_WRITE | CL_MEM_COPY_HOST_PTR, slot.hostBytes.size(), slot.hostBytes.data(), &err);
        }
        return buildBufferPayloadJson(slot);
    }

    std::string listBuffersJson() {
        std::lock_guard<std::recursive_mutex> lk(mtx_);
        std::string json = "{\"ok\":true,\"buffers\":[";
        bool first = true;
        for (auto& [k, b] : buffers_) {
            if (!first) json += ",";
            first = false;
            json += buildBufferPayloadJson(b);
        }
        json += "]}";
        return json;
    }

    std::string removeBufferJson(const std::string& name) {
        std::lock_guard<std::recursive_mutex> lk(mtx_);
        std::string clean = trimCl(name);
        auto it = buffers_.find(clean);
        if (it == buffers_.end()) {
            return "{\"ok\":true,\"removed\":false}";
        }
        if (it->second.mem && api_.loaded) {
            api_.clReleaseMemObject(it->second.mem);
            it->second.mem = nullptr;
        }
        std::vector<uint8_t>().swap(it->second.hostBytes);
        buffers_.erase(it);
        return "{\"ok\":true,\"removed\":true,\"name\":\"" + jsonEscapeCl(clean) + "\"}";
    }

    void removeModule(const std::string& name) {
        std::lock_guard<std::recursive_mutex> lk(mtx_);
        modules_.erase(trimCl(name));
    }

    void resetAll() {
        std::lock_guard<std::recursive_mutex> lk(mtx_);
        modules_.clear();
        sfuncs_.clear();
        for (auto& [k, s] : buffers_) {
            if (s.mem && api_.loaded) api_.clReleaseMemObject(s.mem);
            s.mem = nullptr;
        }
        buffers_.clear();
        releaseScalarsOnly();
    }

    std::string compileModuleJson(
        const std::string& rawName,
        const std::string& code,
        const HandlerMasterFunction& cpuHmf
    ) {
        std::lock_guard<std::recursive_mutex> lk(mtx_);
        std::string modName = trimCl(rawName);
        if (modName.empty()) modName = "GPU_Module";

        ensureGpuLibLoaded();
        std::string c99Err;
        if (!validateOpenClC99(code, cpuHmf, {}, c99Err)) {
            return "{\"ok\":false,\"error\":\"" + jsonEscapeCl(c99Err) + "\"}";
        }

        std::string otherModulesSrc = collectModulesSourceExcluding(modName);
        std::string fullSource = (gpuLibSource_.empty() ? std::string() : (gpuLibSource_ + "\n")) + otherModulesSrc + "\n" + code + "\n";

        std::string buildErr;
        if (!validateBuildOpenCl(fullSource, buildErr)) {
            return "{\"ok\":false,\"error\":\"" + jsonEscapeCl(buildErr) + "\"}";
        }

        auto parsedFns = extractC99FunctionsWithClang(modName, code);
        GpuModuleEntry mod;
        mod.name = modName;
        mod.code = code;
        mod.functions = parsedFns;
        modules_[modName] = std::move(mod);

        std::string json = "{\"ok\":true,\"codeNode\":\"" + jsonEscapeCl(modName) + "\",\"functions\":[";
        for (size_t i = 0; i < parsedFns.size(); ++i) {
            const auto& fn = parsedFns[i];
            if (i > 0) json += ",";
            json += "{\"Name\":\"" + jsonEscapeCl(fn.name) +
                "\",\"CodeNode\":\"" + jsonEscapeCl(fn.codeNode) +
                "\",\"Dimension\":\"gpu\",\"Type\":\"" + jsonEscapeCl(fn.returnType) +
                "\",\"IsKernel\":" + (fn.isKernel ? "true" : "false") +
                ",\"Parameter\":[";
            for (size_t k = 0; k < fn.params.size(); ++k) {
                if (k > 0) json += ",";
                json += "[\"" + jsonEscapeCl(fn.params[k].type) + "\",\"" +
                    jsonEscapeCl(fn.params[k].name) + "\",\"" +
                    (fn.params[k].isConst ? "true" : "false") + "\"]";
            }
            json += "]}";
        }
        json += "]}";
        return json;
    }

    std::string compileFuncJson(
        const std::string& fname,
        const std::string& fgroup,
        const std::string& rtype,
        const std::string& code,
        HandlerMasterVar& hmv,
        const HandlerMasterFunction& cpuHmf
    ) {
        std::lock_guard<std::recursive_mutex> lk(mtx_);
        std::string cleanName = trimCl(fname);
        if (cleanName.empty()) return "Function name required";
        std::string cleanRet = trimCl(rtype);
        if (cleanRet.empty()) cleanRet = "void";

        std::string c99Err;
        if (!validateOpenClC99(code, cpuHmf, {}, c99Err)) {
            return "OpenCL C99 Error: " + c99Err;
        }

        std::vector<std::string> usedVars;
        std::string kernelSrc;
        std::string prepErr;
        if (!buildEntryKernelSource(cleanRet, code, hmv, kernelSrc, usedVars, prepErr)) {
            return "GPU Binding Error: " + prepErr;
        }

        std::string buildErr;
        if (!validateBuildOpenCl(kernelSrc, buildErr)) {
            return "OpenCL Build Error:\n" + buildErr;
        }

        bool existed = sfuncs_.find(cleanName) != sfuncs_.end();
        GpuSmartFuncEntry ent;
        ent.name = cleanName;
        ent.group = fgroup;
        ent.returnType = cleanRet;
        ent.code = code;
        sfuncs_[cleanName] = std::move(ent);
        return existed ? "Updated" : "Successful";
    }

    std::string compileGraphFuncJson(
        const std::string& rawName,
        const std::string& rtype,
        const std::string& paramsRaw,
        const std::string& bodyCode,
        HandlerMasterVar& hmv,
        const HandlerMasterFunction& cpuHmf
    ) {
        std::lock_guard<std::recursive_mutex> lk(mtx_);
        std::string cleanName = trimCl(rawName);
        if (cleanName.empty()) {
            return "{\"ok\":false,\"error\":\"GPU Graph Function name is required.\"}";
        }
        std::string cleanRet = trimCl(rtype);
        if (cleanRet.empty() || cleanRet == "string" || cleanRet == "std::string") cleanRet = "void";
        if (cleanRet == "bool") cleanRet = "uchar";

        std::vector<GpuFuncParam> params;
        std::ostringstream paramDecl;
        auto parseSegs = [&]() {
            size_t start = 0;
            while (start <= paramsRaw.size()) {
                size_t pipe = paramsRaw.find('|', start);
                std::string tok = trimCl(pipe == std::string::npos ? paramsRaw.substr(start) : paramsRaw.substr(start, pipe - start));
                if (!tok.empty()) {
                    size_t col = tok.find(':');
                    if (col != std::string::npos) {
                        std::string pt = trimCl(tok.substr(0, col));
                        std::string pn = trimCl(tok.substr(col + 1));
                        if (!pn.empty()) {
                            std::string clt = "float";
                            if (pt == "int" || pt == "long") clt = "int";
                            else if (pt == "double") clt = "double";
                            else if (pt == "bool" || pt == "uchar") clt = "uchar";
                            else if (pt == "char") clt = "char";
                            else if (pt == "array" || pt == "vector" || pt == "matrix" || pt.find('*') != std::string::npos) clt = "__global float*";
                            if (!params.empty()) paramDecl << ", ";
                            paramDecl << clt << " " << pn;
                            params.push_back(GpuFuncParam{ pt, pn, false });
                        }
                    }
                }
                if (pipe == std::string::npos) break;
                start = pipe + 1;
            }
        };
        parseSegs();

        std::string c99Err;
        if (!validateOpenClC99(bodyCode, cpuHmf, { cleanName }, c99Err)) {
            return "{\"ok\":false,\"error\":\"" + jsonEscapeCl(c99Err) + "\"}";
        }

        // Reject host variables ($cpuVar) — if any $var remains inside bodyCode, allow only GPU buffers/vars or emit clean helper
        std::ostringstream defOss;
        defOss << "static inline " << cleanRet << " " << cleanName << "(" << paramDecl.str() << ") {\n"
            << bodyCode << "\n}\n";
        std::string defStr = defOss.str();

        ensureGpuLibLoaded();
        std::string fullSource = (gpuLibSource_.empty() ? std::string() : (gpuLibSource_ + "\n")) +
            collectModulesSourceExcluding("") + "\n" +
            collectGraphFuncsSourceExcluding(cleanName) + "\n" +
            defStr + "\n__kernel void __flow_gf_validate(__global double* __r) { if (get_global_id(0)==0) __r[0] = 0.0; }\n";

        std::string buildErr;
        if (!validateBuildOpenCl(fullSource, buildErr)) {
            return "{\"ok\":false,\"error\":\"" + jsonEscapeCl(buildErr) + "\"}";
        }
        (void)hmv;

        GpuGraphFuncEntry ent;
        ent.name = cleanName;
        ent.returnType = cleanRet;
        ent.params = std::move(params);
        ent.openclDef = std::move(defStr);
        graphFuncs_[cleanName] = std::move(ent);
        return "{\"ok\":true,\"name\":\"" + jsonEscapeCl(cleanName) + "\",\"registeredIn\":\"GPU OpenCL Manager\"}";
    }

    void removeGraphFunc(const std::string& name) {
        std::lock_guard<std::recursive_mutex> lk(mtx_);
        graphFuncs_.erase(trimCl(name));
    }

    std::string runGraphFunc(
        const std::string& rawName,
        const std::string& argsJoined,
        size_t globalSize,
        size_t localSize,
        HandlerMasterVar& hmv,
        const HandlerMasterFunction& cpuHmf
    ) {
        std::lock_guard<std::recursive_mutex> lk(mtx_);
        std::string cleanName = trimCl(rawName);
        auto it = graphFuncs_.find(cleanName);
        if (it == graphFuncs_.end()) {
            return "Error: GPU Graph Function '" + cleanName + "' not compiled.";
        }
        const GpuGraphFuncEntry gf = it->second;
        std::vector<std::string> args = splitCommaArgs(argsJoined);
        ManagerVariable* gpuSpace = hmv.getHandlerPtr("GPU");
        std::vector<CpuCastBinding> cpuCasts;
        size_t inferredBufThreads = 0;

        for (auto& rawArg : args) {
            std::string trimmed = trimCl(rawArg);
            if (trimmed.empty()) continue;
            std::string lookup = (trimmed[0] == '$') ? trimmed.substr(1) : trimmed;
            auto bIt = buffers_.find(lookup);
            if (bIt != buffers_.end()) {
                if (bIt->second.count > inferredBufThreads) inferredBufThreads = bIt->second.count;
                if (trimmed[0] != '$') rawArg = "$" + lookup;
            } else {
                ManagerVariable* cpuSp = nullptr;
                FlowContainer fc;
                if (findCpuContainer(hmv, lookup, cpuSp, fc)) {
                    std::cout << "[GPU Cast] Staging CPU container '$" << lookup << "' (" << fc.kind << " "
                              << fc.rows << "x" << fc.cols << ", elem=" << fc.elemType << ") -> OpenCL cl_mem buffer.\n";
                    stageCpuContainerToGpuSlot(lookup, fc);
                    cpuCasts.push_back(CpuCastBinding{ lookup, cpuSp, fc.elemType });
                    size_t cnt = buffers_[lookup].count;
                    if (cnt > inferredBufThreads) inferredBufThreads = cnt;
                    if (trimmed[0] != '$') rawArg = "$" + lookup;
                } else if (trimmed[0] != '$' && gpuSpace) {
                    std::lock_guard<std::recursive_mutex> lk2(gpuSpace->mtx);
                    if (gpuSpace->Handler.find(lookup) != gpuSpace->Handler.end()) {
                        rawArg = "$" + lookup;
                    }
                }
            }
        }

        std::ostringstream body;
        std::string ret = gf.returnType.empty() ? "void" : gf.returnType;
        if (ret == "void") body << cleanName << "(";
        else body << "return (" << ret << ")" << cleanName << "(";
        for (size_t i = 0; i < gf.params.size(); ++i) {
            if (i > 0) body << ", ";
            std::string a = (i < args.size()) ? trimCl(args[i]) : "";
            body << (a.empty() ? "0" : a);
        }
        body << ");";

        size_t effectiveGlobal = (globalSize <= 1 && inferredBufThreads > 1) ? inferredBufThreads : globalSize;
        std::string runRes = runInlineOrFunc(ret, body.str(), effectiveGlobal, localSize, hmv, cpuHmf);
        bool ok = (runRes.rfind("Error:", 0) != 0);
        writeBackAndCleanupCpuCasts(cpuCasts, ok);
        return runRes;
    }

    std::string compileInlineJson(
        const std::string& rtype,
        const std::string& code,
        HandlerMasterVar& hmv,
        const HandlerMasterFunction& cpuHmf
    ) {
        std::lock_guard<std::recursive_mutex> lk(mtx_);
        std::string cleanRet = trimCl(rtype);
        if (cleanRet.empty()) cleanRet = "void";

        std::string c99Err;
        if (!validateOpenClC99(code, cpuHmf, {}, c99Err)) {
            return "{\"ok\":false,\"error\":\"" + jsonEscapeCl(c99Err) + "\"}";
        }

        std::vector<std::string> usedVars;
        std::string kernelSrc;
        std::string prepErr;
        if (!buildEntryKernelSource(cleanRet, code, hmv, kernelSrc, usedVars, prepErr)) {
            return "{\"ok\":false,\"error\":\"" + jsonEscapeCl(prepErr) + "\"}";
        }

        std::string buildErr;
        if (!validateBuildOpenCl(kernelSrc, buildErr)) {
            return "{\"ok\":false,\"error\":\"" + jsonEscapeCl(buildErr) + "\"}";
        }

        return "{\"ok\":true,\"message\":\"OpenCL C99 Valid (" + std::to_string(usedVars.size()) + " GPU var binding(s))\"}";
    }

    std::string runInlineOrFunc(
        const std::string& rtype,
        const std::string& code,
        size_t globalSize,
        size_t localSize,
        HandlerMasterVar& hmv,
        const HandlerMasterFunction& cpuHmf
    ) {
        std::lock_guard<std::recursive_mutex> lk(mtx_);
        std::string cleanRet = trimCl(rtype);
        if (cleanRet.empty()) cleanRet = "void";

        std::string c99Err;
        if (!validateOpenClC99(code, cpuHmf, {}, c99Err)) {
            return "Error: OpenCL C99 Validation failed: " + c99Err;
        }

        std::vector<std::string> usedVars;
        std::string kernelSrc;
        std::string prepErr;
        if (!buildEntryKernelSource(cleanRet, code, hmv, kernelSrc, usedVars, prepErr)) {
            return "Error: " + prepErr;
        }

        std::string err;
        if (!ensureContext(err) || !api_.loaded || !ctx_ || !queue_) {
            return "Error: OpenCL runtime/device unavailable (" + (err.empty() ? lastInitError_ : err) + ")";
        }

        // Sync GPU space scalars & buffers into device VRAM
        if (!syncGpuSpaceToDevice(hmv, err)) {
            return "Error: VRAM upload failed: " + err;
        }

        double outRet = 0.0;
        if (!compileAndLaunchKernel(kernelSrc, "__flow_kernel", usedVars, globalSize, localSize, outRet, err)) {
            return "Error: " + err;
        }

        // Read updated VRAM scalars & buffers back into Host GPU space
        if (!syncDeviceToGpuSpace(hmv, err)) {
            return "Error: VRAM readback failed: " + err;
        }

        if (cleanRet == "void") return "Done (" + std::to_string(std::max<size_t>(1, globalSize)) + " threads)";
        if (cleanRet == "int" || cleanRet == "bool" || cleanRet == "long" || cleanRet == "uint") {
            return std::to_string(static_cast<long long>(outRet));
        }
        std::ostringstream oss;
        oss << outRet;
        return oss.str();
    }

    std::string runRegisteredFunc(
        const std::string& fname,
        const std::string& codeNodeName,
        const std::string& argsJoined,
        size_t globalSize,
        size_t localSize,
        HandlerMasterVar& hmv,
        const HandlerMasterFunction& cpuHmf
    ) {
        std::lock_guard<std::recursive_mutex> lk(mtx_);
        std::string cleanName = trimCl(fname);

        // 1. Check compiled GPU Function Init first
        auto sIt = sfuncs_.find(cleanName);
        if (sIt != sfuncs_.end()) {
            return runInlineOrFunc(sIt->second.returnType, sIt->second.code, globalSize, localSize, hmv, cpuHmf);
        }

        // 2. Check GPU Code Node exported function / kernel
        const GpuCompiledFunc* foundFn = nullptr;
        for (const auto& [mName, mod] : modules_) {
            if (!codeNodeName.empty() && mName != codeNodeName) continue;
            for (const auto& fn : mod.functions) {
                if (fn.name == cleanName) { foundFn = &fn; break; }
            }
            if (foundFn) break;
        }
        if (!foundFn) {
            return "Error: GPU function '" + cleanName + "' not compiled or registered.";
        }

        std::vector<std::string> args = splitCommaArgs(argsJoined);
        std::ostringstream callArgs;
        for (size_t i = 0; i < foundFn->params.size(); ++i) {
            if (i > 0) callArgs << ", ";
            if (i < args.size() && !trimCl(args[i]).empty()) callArgs << trimCl(args[i]);
            else callArgs << "0";
        }
        std::string retT = foundFn->isKernel ? "void" : foundFn->returnType;
        std::string wrapperBody = foundFn->isKernel
            ? ""
            : ((retT == "void")
                ? (cleanName + "(" + callArgs.str() + ");")
                : ("return (" + retT + ")" + cleanName + "(" + callArgs.str() + ");"));

        if (foundFn->isKernel) {
            return "Error: Direct __kernel invocation with arbitrary pointer args should use GPU Function Init wrapper or GPU Inline Code.";
        }
        return runInlineOrFunc(retT, wrapperBody, globalSize, localSize, hmv, cpuHmf);
    }

    struct CpuCastBinding {
        std::string name;
        ManagerVariable* space = nullptr;
        std::string origElemType = "double";
    };

    static bool findCpuContainer(
        HandlerMasterVar& hmv,
        const std::string& name,
        ManagerVariable*& outSpace,
        FlowContainer& outContainer
    ) {
        outSpace = nullptr;
        if (name.empty()) return false;
        auto checkSpace = [&](ManagerVariable* sp) -> bool {
            if (!sp) return false;
            std::lock_guard<std::recursive_mutex> lk(sp->mtx);
            auto it = sp->containerStorage.find(name);
            if (it == sp->containerStorage.end()) return false;
            outSpace = sp;
            outContainer = it->second;
            return true;
        };
        if (checkSpace(hmv.getHandlerPtr("Global"))) return true;
        for (const auto& [sname, spPtr] : hmv.Handler) {
            if (sname == "GPU" || sname == "Global") continue;
            if (checkSpace(spPtr.get())) return true;
        }
        return false;
    }

    static std::string extractRefName(const std::string& rawTok) {
        std::string t = trimCl(rawTok);
        if (!t.empty() && t[0] == '$') t = t.substr(1);
        return trimCl(t);
    }

    void stageCpuContainerToGpuSlot(const std::string& name, const FlowContainer& c) {
        GpuBufferSlot& slot = buffers_[name];
        if (slot.mem && api_.loaded) {
            api_.clReleaseMemObject(slot.mem);
            slot.mem = nullptr;
        }
        slot.name = name;
        slot.elemType = "float";
        slot.shapeKind = c.kind;
        slot.rows = std::max<size_t>(1, c.rows);
        slot.cols = (c.kind == "matrix") ? std::max<size_t>(1, c.cols) : c.data.size();
        slot.count = std::max<size_t>(1, c.kind == "matrix" ? (slot.rows * slot.cols) : c.data.size());
        slot.hostBytes.assign(slot.count * sizeof(float), 0);
        for (size_t i = 0; i < std::min(slot.count, c.data.size()); ++i) {
            float fv = static_cast<float>(c.data[i]);
            std::memcpy(slot.hostBytes.data() + i * sizeof(float), &fv, sizeof(float));
        }
        std::string syncErr;
        ensureContext(syncErr);
        if (ctx_ && queue_ && api_.loaded) {
            cl_int clErr = CL_SUCCESS;
            slot.mem = api_.clCreateBuffer(ctx_, CL_MEM_READ_WRITE | CL_MEM_COPY_HOST_PTR, slot.hostBytes.size(), slot.hostBytes.data(), &clErr);
            if (clErr != CL_SUCCESS) slot.mem = nullptr;
        }
    }

    void writeBackAndCleanupCpuCasts(const std::vector<CpuCastBinding>& casts, bool copyDataBack) {
        for (const auto& cb : casts) {
            auto bIt = buffers_.find(cb.name);
            if (bIt != buffers_.end()) {
                if (copyDataBack && cb.space) {
                    const GpuBufferSlot& b = bIt->second;
                    std::vector<double> vals(b.count, 0.0);
                    for (size_t i = 0; i < b.count; ++i) {
                        if (b.elemType == "double" && (i + 1) * sizeof(double) <= b.hostBytes.size()) {
                            std::memcpy(&vals[i], b.hostBytes.data() + i * sizeof(double), sizeof(double));
                        } else if (b.elemType == "int" && (i + 1) * sizeof(int32_t) <= b.hostBytes.size()) {
                            int32_t iv = 0;
                            std::memcpy(&iv, b.hostBytes.data() + i * sizeof(int32_t), sizeof(int32_t));
                            vals[i] = static_cast<double>(iv);
                        } else if ((i + 1) * sizeof(float) <= b.hostBytes.size()) {
                            float fv = 0.0f;
                            std::memcpy(&fv, b.hostBytes.data() + i * sizeof(float), sizeof(float));
                            vals[i] = static_cast<double>(fv);
                        }
                    }
                    cb.space->createContainer(
                        cb.name, b.shapeKind, cb.origElemType,
                        b.rows, b.cols, vals.data(), vals.size(), false, true
                    );
                }
                if (bIt->second.mem && api_.loaded) {
                    api_.clReleaseMemObject(bIt->second.mem);
                    bIt->second.mem = nullptr;
                }
                std::vector<uint8_t>().swap(bIt->second.hostBytes);
                buffers_.erase(bIt);
            }
        }
    }

    void ensureStoreBufferShape(const std::string& storeName, const std::string& kind, size_t rows, size_t cols) {
        auto it = buffers_.find(storeName);
        if (it == buffers_.end()) return;
        GpuBufferSlot& s = it->second;
        size_t need = std::max<size_t>(1, rows * std::max<size_t>(1, cols));
        if (s.shapeKind == kind && s.rows == rows && s.cols == cols && s.count == need) return;
        s.shapeKind = kind;
        s.rows = std::max<size_t>(1, rows);
        s.cols = std::max<size_t>(1, cols);
        if (s.count != need) {
            if (s.mem && api_.loaded) {
                api_.clReleaseMemObject(s.mem);
                s.mem = nullptr;
            }
            s.count = need;
            size_t esz = (s.elemType == "double") ? sizeof(double) : sizeof(float);
            s.hostBytes.assign(need * esz, 0);
            std::string syncErr;
            ensureContext(syncErr);
            if (ctx_ && queue_ && api_.loaded) {
                cl_int clErr = CL_SUCCESS;
                s.mem = api_.clCreateBuffer(ctx_, CL_MEM_READ_WRITE | CL_MEM_COPY_HOST_PTR, s.hostBytes.size(), s.hostBytes.data(), &clErr);
                if (clErr != CL_SUCCESS) s.mem = nullptr;
            }
        }
    }

    // Auto-resize a matrix slot preserving overlapping (r, c) cells when dimensions must match (e.g. GpuMatMul).
    void resizeMatrixSlotPreservingData(const std::string& matName, size_t newRows, size_t newCols) {
        auto it = buffers_.find(matName);
        if (it == buffers_.end()) return;
        GpuBufferSlot& s = it->second;
        const size_t rNew = std::max<size_t>(1, newRows);
        const size_t cNew = std::max<size_t>(1, newCols);
        const size_t rOld = std::max<size_t>(1, s.rows);
        const size_t cOld = s.cols > 0 ? s.cols : std::max<size_t>(1, s.count);
        const size_t newCount = rNew * cNew;
        if (s.shapeKind == "matrix" && s.rows == rNew && s.cols == cNew && s.count == newCount) return;

        const size_t esz = (s.elemType == "double") ? sizeof(double) : sizeof(float);
        std::vector<uint8_t> nextBytes(newCount * esz, 0);
        const size_t copyRows = std::min(rOld, rNew);
        const size_t copyCols = std::min(cOld, cNew);
        for (size_t r = 0; r < copyRows; ++r) {
            for (size_t c = 0; c < copyCols; ++c) {
                const size_t oldIdx = r * cOld + c;
                const size_t newIdx = r * cNew + c;
                if ((oldIdx + 1) * esz <= s.hostBytes.size() && (newIdx + 1) * esz <= nextBytes.size()) {
                    std::memcpy(nextBytes.data() + newIdx * esz, s.hostBytes.data() + oldIdx * esz, esz);
                }
            }
        }
        s.shapeKind = "matrix";
        s.rows = rNew;
        s.cols = cNew;
        s.count = newCount;
        s.hostBytes = std::move(nextBytes);
        if (s.mem && api_.loaded) {
            api_.clReleaseMemObject(s.mem);
            s.mem = nullptr;
        }
        std::string syncErr;
        ensureContext(syncErr);
        if (ctx_ && queue_ && api_.loaded) {
            cl_int clErr = CL_SUCCESS;
            s.mem = api_.clCreateBuffer(ctx_, CL_MEM_READ_WRITE | CL_MEM_COPY_HOST_PTR, s.hostBytes.size(), s.hostBytes.data(), &clErr);
            if (clErr != CL_SUCCESS) s.mem = nullptr;
        }
    }

    std::string buildReducedGpuLibCall(
        const std::string& cleanName,
        const std::vector<std::string>& args,
        size_t& outThreads,
        std::string& outStoreBufName,
        std::string& errOut
    ) {
        auto needBuf = [&](size_t idx, const char* role) -> const GpuBufferSlot* {
            if (idx >= args.size()) { errOut = std::string("Missing ") + role + " argument."; return nullptr; }
            std::string nm = extractRefName(args[idx]);
            auto it = buffers_.find(nm);
            if (it == buffers_.end()) {
                errOut = std::string(role) + " '" + nm + "' not found in GPU buffers or CPU Matrix/Array spaces.";
                return nullptr;
            }
            return &it->second;
        };

        if (cleanName == "GpuMatMul") {
            const GpuBufferSlot* sC = needBuf(0, "store matrix"); if (!sC) return "";
            const GpuBufferSlot* sA = needBuf(1, "matA"); if (!sA) return "";
            const GpuBufferSlot* sB = needBuf(2, "matB"); if (!sB) return "";
            const size_t M = std::max<size_t>(1, sA->rows);
            const size_t K = std::max<size_t>(1, sA->cols > 0 ? sA->cols : sA->count);
            const size_t K2 = std::max<size_t>(1, sB->rows);
            const size_t N = std::max<size_t>(1, sB->cols > 0 ? sB->cols : sB->count);
            const std::string storeNm = sC->name;
            const std::string matANm = sA->name;
            const std::string matBNm = sB->name;
            if (sA->shapeKind != "matrix" || sA->rows != M || sA->cols != K) {
                if (!autoResizeMatrices_) {
                    errOut = "GpuMatMul dimension/shape mismatch on matA '" + matANm + "' (shape=" + sA->shapeKind +
                        ", rows=" + std::to_string(sA->rows) + ", cols=" + std::to_string(sA->cols) +
                        "). Enable Auto-Resize in Project Properties or declare as matrix[" + std::to_string(M) + "x" + std::to_string(K) + "].";
                    return "";
                }
                std::cout << "[GPU Diagnostic] Auto-resizing matA '" << matANm << "' to " << M << "x" << K << " (opt-in mode).\n";
                resizeMatrixSlotPreservingData(matANm, M, K);
            }
            if (sB->shapeKind != "matrix" || K2 != K || sB->cols != N) {
                if (!autoResizeMatrices_) {
                    errOut = "GpuMatMul dimension mismatch: matA '" + matANm + "' is " +
                        std::to_string(M) + "x" + std::to_string(K) + " but matB '" + matBNm + "' is " +
                        std::to_string(K2) + "x" + std::to_string(N) + " (expected K=" + std::to_string(K) + ").";
                    return "";
                }
                std::cout << "[GPU Diagnostic] Auto-resizing matB '" << matBNm << "' from " << K2 << "x" << N << " to " << K << "x" << N << " (opt-in mode).\n";
                resizeMatrixSlotPreservingData(matBNm, K, N);
            }
            outStoreBufName = storeNm;
            ensureStoreBufferShape(outStoreBufName, "matrix", M, N);
            outThreads = std::max<size_t>(1, M * N);
            return "__flow_impl_GpuMatMul($" + outStoreBufName + ", $" + matANm + ", $" + matBNm +
                ", " + std::to_string(M) + ", " + std::to_string(N) + ", " + std::to_string(K) + ");";
        }
        if (cleanName == "GpuMatTranspose") {
            const GpuBufferSlot* sT = needBuf(0, "store matrix"); if (!sT) return "";
            const GpuBufferSlot* sA = needBuf(1, "matA"); if (!sA) return "";
            size_t R = sA->rows;
            size_t C = sA->cols > 0 ? sA->cols : sA->count;
            outStoreBufName = sT->name;
            ensureStoreBufferShape(outStoreBufName, "matrix", C, R);
            outThreads = std::max<size_t>(1, R * C);
            return "__flow_impl_GpuMatTranspose($" + outStoreBufName + ", $" + sA->name +
                ", " + std::to_string(R) + ", " + std::to_string(C) + ");";
        }
        if (cleanName == "GpuMatAdd" || cleanName == "GpuMatSub" || cleanName == "GpuVecMul") {
            const GpuBufferSlot* sC = needBuf(0, "store"); if (!sC) return "";
            const GpuBufferSlot* sA = needBuf(1, "inputA"); if (!sA) return "";
            const GpuBufferSlot* sB = needBuf(2, "inputB"); if (!sB) return "";
            size_t len = std::min(sA->count, sB->count);
            outStoreBufName = sC->name;
            ensureStoreBufferShape(outStoreBufName, sA->shapeKind, sA->rows, sA->shapeKind == "matrix" ? sA->cols : len);
            outThreads = std::max<size_t>(1, len);
            return "__flow_impl_" + cleanName + "($" + outStoreBufName + ", $" + sA->name + ", $" + sB->name +
                ", " + std::to_string(len) + ");";
        }
        if (cleanName == "GpuMatScale") {
            const GpuBufferSlot* sC = needBuf(0, "store"); if (!sC) return "";
            const GpuBufferSlot* sA = needBuf(1, "matA"); if (!sA) return "";
            std::string scExpr = (args.size() > 2 && !trimCl(args[2]).empty()) ? trimCl(args[2]) : "1.0f";
            outStoreBufName = sC->name;
            ensureStoreBufferShape(outStoreBufName, sA->shapeKind, sA->rows, sA->cols > 0 ? sA->cols : sA->count);
            outThreads = std::max<size_t>(1, sA->count);
            return "__flow_impl_GpuMatScale($" + outStoreBufName + ", $" + sA->name + ", (float)(" + scExpr + "), " + std::to_string(sA->count) + ");";
        }
        if (cleanName == "GpuSaxpy") {
            const GpuBufferSlot* sC = needBuf(0, "store"); if (!sC) return "";
            std::string aExpr = (args.size() > 1 && !trimCl(args[1]).empty()) ? trimCl(args[1]) : "1.0f";
            const GpuBufferSlot* sX = needBuf(2, "x"); if (!sX) return "";
            const GpuBufferSlot* sY = needBuf(3, "y"); if (!sY) return "";
            size_t len = std::min(sX->count, sY->count);
            outStoreBufName = sC->name;
            ensureStoreBufferShape(outStoreBufName, sX->shapeKind, sX->rows, sX->shapeKind == "matrix" ? sX->cols : len);
            outThreads = std::max<size_t>(1, len);
            return "__flow_impl_GpuSaxpy($" + outStoreBufName + ", (float)(" + aExpr + "), $" + sX->name + ", $" + sY->name +
                ", " + std::to_string(len) + ");";
        }
        if (cleanName == "GpuRelu" || cleanName == "GpuSigmoid") {
            const GpuBufferSlot* sC = needBuf(0, "store"); if (!sC) return "";
            const GpuBufferSlot* sA = needBuf(1, "input"); if (!sA) return "";
            outStoreBufName = sC->name;
            ensureStoreBufferShape(outStoreBufName, sA->shapeKind, sA->rows, sA->cols > 0 ? sA->cols : sA->count);
            outThreads = std::max<size_t>(1, sA->count);
            return "__flow_impl_" + cleanName + "($" + outStoreBufName + ", $" + sA->name + ", " + std::to_string(sA->count) + ");";
        }
        return "";
    }

    std::string runOpenClBuiltin(
        const std::string& fname,
        const std::string& rtype,
        const std::string& argsJoined,
        size_t globalSize,
        size_t localSize,
        HandlerMasterVar& hmv,
        const HandlerMasterFunction& cpuHmf
    ) {
        std::string cleanName = trimCl(fname);
        ensureGpuLibLoaded();
        bool isGpuLibFn = (gpuLibFuncs_.find(cleanName) != gpuLibFuncs_.end());
        if (getOpenClC99Builtins().find(cleanName) == getOpenClC99Builtins().end() && !isGpuLibFn) {
            return "Error: '" + cleanName + "' is not an OpenCL C99 built-in or gpu_lib function.";
        }
        std::vector<std::string> args = splitCommaArgs(argsJoined);
        ManagerVariable* gpuSpace = hmv.getHandlerPtr("GPU");
        std::vector<CpuCastBinding> cpuCasts;
        size_t inferredBufThreads = 0;

        for (auto& rawArg : args) {
            std::string trimmed = trimCl(rawArg);
            if (trimmed.empty()) continue;
            std::string lookup = (trimmed[0] == '$') ? trimmed.substr(1) : trimmed;
            auto bIt = buffers_.find(lookup);
            if (bIt != buffers_.end()) {
                if (bIt->second.count > inferredBufThreads) inferredBufThreads = bIt->second.count;
                if (trimmed[0] != '$') rawArg = "$" + lookup;
            } else {
                ManagerVariable* cpuSp = nullptr;
                FlowContainer fc;
                if (findCpuContainer(hmv, lookup, cpuSp, fc)) {
                    std::cout << "[GPU Cast] Staging CPU container '$" << lookup << "' (" << fc.kind << " "
                              << fc.rows << "x" << fc.cols << ", elem=" << fc.elemType << ") -> OpenCL cl_mem buffer.\n";
                    stageCpuContainerToGpuSlot(lookup, fc);
                    cpuCasts.push_back(CpuCastBinding{ lookup, cpuSp, fc.elemType });
                    size_t cnt = buffers_[lookup].count;
                    if (cnt > inferredBufThreads) inferredBufThreads = cnt;
                    if (trimmed[0] != '$') rawArg = "$" + lookup;
                } else if (trimmed[0] != '$' && gpuSpace) {
                    std::lock_guard<std::recursive_mutex> lk(gpuSpace->mtx);
                    if (gpuSpace->Handler.find(lookup) != gpuSpace->Handler.end()) {
                        rawArg = "$" + lookup;
                    }
                }
            }
        }

        static const std::unordered_set<std::string> kReducedContainerOps = {
            "GpuMatMul", "GpuMatTranspose", "GpuMatAdd", "GpuMatSub",
            "GpuMatScale", "GpuSaxpy", "GpuVecMul", "GpuRelu", "GpuSigmoid"
        };

        std::string ret = trimCl(rtype).empty() ? "double" : trimCl(rtype);
        size_t effectiveGlobal = globalSize;
        std::string bodyStr;
        std::string storeBufName;

        if (kReducedContainerOps.find(cleanName) != kReducedContainerOps.end()) {
            size_t autoThreads = 1;
            std::string opErr;
            bodyStr = buildReducedGpuLibCall(cleanName, args, autoThreads, storeBufName, opErr);
            if (!opErr.empty()) {
                writeBackAndCleanupCpuCasts(cpuCasts, false);
                return "Error: " + opErr;
            }
            ret = "void";
            if (effectiveGlobal <= 1) effectiveGlobal = autoThreads;
        } else {
            std::ostringstream body;
            if (ret == "void") body << cleanName << "(";
            else body << "return (" << ret << ")" << cleanName << "(";
            for (size_t i = 0; i < args.size(); ++i) {
                if (i > 0) body << ", ";
                std::string a = trimCl(args[i]);
                body << (a.empty() ? "0" : a);
            }
            body << ");";
            bodyStr = body.str();
            if (isGpuLibFn && ret == "void" && effectiveGlobal <= 1 && inferredBufThreads > 1) {
                effectiveGlobal = inferredBufThreads;
            }
        }

        std::string runRes = runInlineOrFunc(ret, bodyStr, effectiveGlobal, localSize, hmv, cpuHmf);
        bool ok = (runRes.rfind("Error:", 0) != 0);
        if (ok && !storeBufName.empty()) {
            auto sbIt = buffers_.find(storeBufName);
            if (sbIt != buffers_.end()) {
                runRes = formatBufferPreview(sbIt->second);
            }
        }
        writeBackAndCleanupCpuCasts(cpuCasts, ok);
        return runRes;
    }

private:
    FlowOpenCLRuntime() = default;
    ~FlowOpenCLRuntime() {
        releaseContextAndBuffers();
    }

    std::recursive_mutex mtx_;
    OpenCLApi api_;
    std::vector<OpenCLDeviceInfo> devices_;
    int selectedIdx_ = -1;
    cl_context ctx_ = nullptr;
    cl_command_queue queue_ = nullptr;
    std::string lastInitError_;

    std::unordered_map<std::string, GpuModuleEntry> modules_;
    std::unordered_map<std::string, GpuSmartFuncEntry> sfuncs_;
    std::unordered_map<std::string, GpuGraphFuncEntry> graphFuncs_;
    std::unordered_map<std::string, GpuBufferSlot> buffers_;
    std::unordered_map<std::string, GpuScalarSlot> scalars_;
    std::string gpuLibSource_;
    std::unordered_set<std::string> gpuLibFuncs_;
    std::filesystem::file_time_type gpuLibMtime_{};
    bool gpuLibLoadedOnce_ = false;
    bool autoResizeMatrices_ = false;
    size_t lastH2DBytes_ = 0;
    size_t lastD2HBytes_ = 0;
    size_t lastGlobalSize_ = 0;
    size_t lastLocalSize_ = 0;
    double lastKernelMs_ = 0.0;
    std::string lastKernelName_;

public:
    void setAutoResizeMatrices(bool enabled) {
        std::lock_guard<std::recursive_mutex> lk(mtx_);
        autoResizeMatrices_ = enabled;
    }

    std::string getTelemetryJson() {
        std::lock_guard<std::recursive_mutex> lk(mtx_);
        return std::string("{\"ok\":true,\"autoResizeMatrices\":") + (autoResizeMatrices_ ? "true" : "false") +
            ",\"h2dBytes\":" + std::to_string(lastH2DBytes_) +
            ",\"d2hBytes\":" + std::to_string(lastD2HBytes_) +
            ",\"globalSize\":" + std::to_string(lastGlobalSize_) +
            ",\"localSize\":" + std::to_string(lastLocalSize_) +
            ",\"kernelMs\":" + std::to_string(lastKernelMs_) +
            ",\"kernelName\":\"" + jsonEscapeCl(lastKernelName_) +
            "\",\"bufferCount\":" + std::to_string(buffers_.size()) +
            ",\"scalarCount\":" + std::to_string(scalars_.size()) + "}";
    }
private:

    std::string collectGraphFuncsSourceExcluding(const std::string& excludeName) const {
        std::string out;
        for (const auto& [name, gf] : graphFuncs_) {
            if (name == excludeName) continue;
            out += "// GPU Graph Function: " + name + "\n" + gf.openclDef + "\n";
        }
        return out;
    }

    void ensureGpuLibLoaded() {
        std::vector<std::filesystem::path> candidates = {
            flow_paths::getAppDataDir() / "Externals" / "Global Base" / "gpu_lib.h",
            flow_paths::getExecutableDir() / "appData" / "Externals" / "Global Base" / "gpu_lib.h"
        };
        std::filesystem::path foundPath;
        std::error_code ec;
        for (const auto& p : candidates) {
            if (std::filesystem::exists(p, ec) && std::filesystem::is_regular_file(p, ec)) {
                foundPath = p;
                break;
            }
        }
        if (foundPath.empty()) return;
        auto mtime = std::filesystem::last_write_time(foundPath, ec);
        if (gpuLibLoadedOnce_ && !ec && mtime == gpuLibMtime_ && !gpuLibSource_.empty()) {
            return;
        }
        std::ifstream ifs(foundPath);
        if (!ifs) return;
        std::string src((std::istreambuf_iterator<char>(ifs)), std::istreambuf_iterator<char>());
        gpuLibSource_ = src;
        gpuLibMtime_ = mtime;
        gpuLibLoadedOnce_ = true;
        gpuLibFuncs_.clear();
        auto fns = extractC99FunctionsWithClang("gpu_lib_builtin", src);
        for (const auto& fn : fns) {
            gpuLibFuncs_.insert(fn.name);
        }
    }

    void releaseScalarsOnly() {
        for (auto& [k, sc] : scalars_) {
            if (sc.mem && api_.loaded) api_.clReleaseMemObject(sc.mem);
            sc.mem = nullptr;
        }
        scalars_.clear();
    }

    void releaseContextAndBuffers() {
        releaseScalarsOnly();
        for (auto& [k, b] : buffers_) {
            if (b.mem && api_.loaded) api_.clReleaseMemObject(b.mem);
            b.mem = nullptr;
        }
        if (queue_ && api_.loaded) { api_.clReleaseCommandQueue(queue_); queue_ = nullptr; }
        if (ctx_ && api_.loaded) { api_.clReleaseContext(ctx_); ctx_ = nullptr; }
    }

    void ensureDevicesEnumerated() {
        if (!devices_.empty() || !lastInitError_.empty()) return;
        if (!api_.init()) {
            lastInitError_ = "Could not load OpenCL runtime library (OpenCL.dll / libOpenCL.so).";
            return;
        }
        cl_uint numPlats = 0;
        if (api_.clGetPlatformIDs(0, nullptr, &numPlats) != CL_SUCCESS || numPlats == 0) {
            lastInitError_ = "No OpenCL platforms installed on this machine.";
            return;
        }
        std::vector<cl_platform_id> plats(numPlats);
        api_.clGetPlatformIDs(numPlats, plats.data(), nullptr);

        std::vector<cl_device_id> seenDevs;
        static const cl_device_type kProbeTypes[] = {
            CL_DEVICE_TYPE_ALL,
            CL_DEVICE_TYPE_GPU,
            CL_DEVICE_TYPE_CPU,
            CL_DEVICE_TYPE_ACCELERATOR
        };
        for (cl_platform_id plat : plats) {
            for (cl_device_type probeType : kProbeTypes) {
                cl_uint numDevs = 0;
                if (api_.clGetDeviceIDs(plat, probeType, 0, nullptr, &numDevs) != CL_SUCCESS || numDevs == 0) continue;
                std::vector<cl_device_id> devs(numDevs);
                api_.clGetDeviceIDs(plat, probeType, numDevs, devs.data(), nullptr);
                for (cl_device_id dev : devs) {
                    if (std::find(seenDevs.begin(), seenDevs.end(), dev) != seenDevs.end()) continue;
                    seenDevs.push_back(dev);
                    OpenCLDeviceInfo info;
                    info.index = static_cast<int>(devices_.size());
                    info.platform = plat;
                    info.device = dev;

                    char buf[512] = {};
                    if (api_.clGetDeviceInfo(dev, CL_DEVICE_NAME, sizeof(buf) - 1, buf, nullptr) == CL_SUCCESS) info.name = trimCl(buf);
                    std::memset(buf, 0, sizeof(buf));
                    if (api_.clGetDeviceInfo(dev, CL_DEVICE_VENDOR, sizeof(buf) - 1, buf, nullptr) == CL_SUCCESS) info.vendor = trimCl(buf);
                    std::memset(buf, 0, sizeof(buf));
                    if (api_.clGetDeviceInfo(dev, CL_DEVICE_VERSION, sizeof(buf) - 1, buf, nullptr) == CL_SUCCESS) info.version = trimCl(buf);

                    cl_device_type dtype = CL_DEVICE_TYPE_DEFAULT;
                    api_.clGetDeviceInfo(dev, CL_DEVICE_TYPE, sizeof(dtype), &dtype, nullptr);
                    if (dtype & CL_DEVICE_TYPE_GPU) {
                        info.type = "GPU";
                    } else if (dtype & CL_DEVICE_TYPE_ACCELERATOR) {
                        info.type = "Accelerator";
                    } else {
                        info.type = "CPU";
                    }

                    api_.clGetDeviceInfo(dev, CL_DEVICE_MAX_COMPUTE_UNITS, sizeof(info.computeUnits), &info.computeUnits, nullptr);
                    size_t wg = 64;
                    api_.clGetDeviceInfo(dev, CL_DEVICE_MAX_WORK_GROUP_SIZE, sizeof(wg), &wg, nullptr);
                    info.maxWorkGroup = wg;
                    cl_ulong memBytes = 0;
                    api_.clGetDeviceInfo(dev, CL_DEVICE_GLOBAL_MEM_SIZE, sizeof(memBytes), &memBytes, nullptr);
                    info.globalMemMB = static_cast<uint64_t>(memBytes / (1024ULL * 1024ULL));

                    devices_.push_back(std::move(info));
                }
            }
        }

        if (devices_.empty()) {
            lastInitError_ = "No OpenCL compute devices available.";
        } else {
            selectedIdx_ = -1;
        }
    }

    int activeExecIndex() const {
        if (devices_.empty()) return -1;
        if (selectedIdx_ >= 0 && selectedIdx_ < static_cast<int>(devices_.size())) {
            return selectedIdx_;
        }
        int gpuIdx = -1;
        int accelIdx = -1;
        for (size_t i = 0; i < devices_.size(); ++i) {
            if (devices_[i].type == "GPU" && gpuIdx < 0) gpuIdx = static_cast<int>(i);
            else if (devices_[i].type == "Accelerator" && accelIdx < 0) accelIdx = static_cast<int>(i);
        }
        if (gpuIdx >= 0) return gpuIdx;
        if (accelIdx >= 0) return accelIdx;
        return 0;
    }

    bool createContextForSelected(std::string& errOut) {
        int execIdx = activeExecIndex();
        if (execIdx < 0 || execIdx >= static_cast<int>(devices_.size())) {
            errOut = lastInitError_.empty() ? "No OpenCL device selected." : lastInitError_;
            return false;
        }
        const auto& dev = devices_[execIdx];
        cl_context_properties props[] = { CL_CONTEXT_PLATFORM, reinterpret_cast<cl_context_properties>(dev.platform), 0 };
        cl_int clErr = CL_SUCCESS;
        ctx_ = api_.clCreateContext(props, 1, &dev.device, nullptr, nullptr, &clErr);
        if (clErr != CL_SUCCESS || !ctx_) {
            errOut = "clCreateContext failed (" + std::to_string(clErr) + ")";
            return false;
        }
        queue_ = api_.clCreateCommandQueue(ctx_, dev.device, 0, &clErr);
        if (clErr != CL_SUCCESS || !queue_) {
            api_.clReleaseContext(ctx_);
            ctx_ = nullptr;
            errOut = "clCreateCommandQueue failed (" + std::to_string(clErr) + ")";
            return false;
        }
        return true;
    }

    bool ensureContext(std::string& errOut) {
        ensureDevicesEnumerated();
        if (ctx_ && queue_) return true;
        return createContextForSelected(errOut);
    }

    std::string collectModulesSourceExcluding(const std::string& excludeName) const {
        std::string out;
        for (const auto& [name, mod] : modules_) {
            if (name == excludeName) continue;
            out += "// Module: " + name + "\n" + mod.code + "\n";
        }
        return out;
    }

    static bool isIdentChar(unsigned char c) {
        return std::isalnum(c) || c == '_';
    }

    bool validateOpenClC99(
        const std::string& rawSrc,
        const HandlerMasterFunction& cpuHmf,
        const std::unordered_set<std::string>& extraAllowedCalls,
        std::string& errOut
    ) {
        ensureGpuLibLoaded();
        std::string cleaned = stripCommentsAndStringsForScan(rawSrc);

        // 1. Disallow preprocessor #include and C++ headers / host libraries
        if (cleaned.find("#include") != std::string::npos) {
            errOut = "#include is forbidden in OpenCL C99 GPU kernels.";
            return false;
        }
        if (cleaned.find('!') != std::string::npos) {
            size_t pos = cleaned.find('!');
            // Allow != and logical !expr, reject CPU module call syntax `!identifier(`
            for (size_t i = 0; i + 1 < cleaned.size(); ++i) {
                if (cleaned[i] == '!' && (std::isalpha(static_cast<unsigned char>(cleaned[i + 1])) || cleaned[i + 1] == '_')) {
                    size_t j = i + 1;
                    while (j < cleaned.size() && isIdentChar(static_cast<unsigned char>(cleaned[j]))) ++j;
                    size_t k = j;
                    while (k < cleaned.size() && std::isspace(static_cast<unsigned char>(cleaned[k]))) ++k;
                    if (k < cleaned.size() && cleaned[k] == '(') {
                        std::string cpuCall = cleaned.substr(i + 1, j - (i + 1));
                        errOut = "CPU module call '!" + cpuCall + "()' cannot be accessed from GPU kernel.";
                        return false;
                    }
                }
            }
            (void)pos;
        }

        static const char* kForbiddenCpp[] = {
            "namespace", "using", "class", "template", "std::", "nullptr",
            "virtual", "public:", "private:", "protected:", "new ", "delete ",
            "try", "catch", "throw", "iostream", "cstdio", "cstdlib"
        };
        for (const char* kw : kForbiddenCpp) {
            size_t p = cleaned.find(kw);
            while (p != std::string::npos) {
                bool leftOk = (p == 0 || !isIdentChar(static_cast<unsigned char>(cleaned[p - 1])));
                size_t len = std::strlen(kw);
                bool rightOk = (kw[len - 1] == ':' || kw[len - 1] == ' ' || p + len >= cleaned.size() || !isIdentChar(static_cast<unsigned char>(cleaned[p + len])));
                if (leftOk && rightOk) {
                    errOut = std::string("C++/Host keyword '") + trimCl(kw) + "' is not allowed in OpenCL C99.";
                    return false;
                }
                p = cleaned.find(kw, p + len);
            }
        }

        // Collect all GPU module function names + gpu_lib.h + GPU graph functions
        std::unordered_set<std::string> allowedGpuFuncs = getOpenClC99Builtins();
        for (const auto& gf : gpuLibFuncs_) allowedGpuFuncs.insert(gf);
        for (const auto& [gname, _] : graphFuncs_) allowedGpuFuncs.insert(gname);
        for (const auto& [mName, mod] : modules_) {
            for (const auto& fn : mod.functions) allowedGpuFuncs.insert(fn.name);
        }
        for (const auto& s : extraAllowedCalls) allowedGpuFuncs.insert(s);

        // Scan locally declared function definitions `ident(` following a return type
        {
            std::vector<std::string> toks;
            for (size_t i = 0; i < cleaned.size();) {
                if (isIdentChar(static_cast<unsigned char>(cleaned[i]))) {
                    size_t j = i;
                    while (j < cleaned.size() && isIdentChar(static_cast<unsigned char>(cleaned[j]))) ++j;
                    toks.push_back(cleaned.substr(i, j - i));
                    i = j;
                } else {
                    if (!std::isspace(static_cast<unsigned char>(cleaned[i]))) {
                        toks.emplace_back(1, cleaned[i]);
                    }
                    ++i;
                }
            }
            for (size_t t = 1; t + 1 < toks.size(); ++t) {
                if (toks[t + 1] == "(" && isIdentChar(static_cast<unsigned char>(toks[t - 1][0]))) {
                    if (toks[t - 1] != "return" && toks[t - 1] != "else" && toks[t - 1] != "case") {
                        allowedGpuFuncs.insert(toks[t]);
                    }
                }
            }
        }

        // Reject any host/CPU call (printf/malloc/CPU HMF functions/etc.)
        static const std::unordered_set<std::string> kForbiddenHostCalls = {
            "printf", "scanf", "fprintf", "sprintf", "snprintf", "puts", "putchar",
            "malloc", "calloc", "realloc", "free", "exit", "abort", "system",
            "Addition", "Substract", "Multiply", "Divide", "Print"
        };

        for (size_t i = 0; i < cleaned.size(); ++i) {
            if (!isIdentChar(static_cast<unsigned char>(cleaned[i])) || std::isdigit(static_cast<unsigned char>(cleaned[i]))) continue;
            if (i > 0 && isIdentChar(static_cast<unsigned char>(cleaned[i - 1]))) continue;
            size_t j = i;
            while (j < cleaned.size() && isIdentChar(static_cast<unsigned char>(cleaned[j]))) ++j;
            std::string ident = cleaned.substr(i, j - i);
            size_t k = j;
            while (k < cleaned.size() && std::isspace(static_cast<unsigned char>(cleaned[k]))) ++k;
            if (k < cleaned.size() && cleaned[k] == '(') {
                if (kForbiddenHostCalls.find(ident) != kForbiddenHostCalls.end()) {
                    errOut = "CPU function '" + ident + "()' cannot be accessed in GPU OpenCL C99 kernel.";
                    return false;
                }
                if (cpuHmf.Handler.find(ident) != cpuHmf.Handler.end() && allowedGpuFuncs.find(ident) == allowedGpuFuncs.end()) {
                    errOut = "CPU function '" + ident + "()' cannot be called from GPU OpenCL C99 kernel.";
                    return false;
                }
            }
            i = j;
        }
        return true;
    }

    bool buildEntryKernelSource(
        const std::string& retType,
        const std::string& rawBody,
        HandlerMasterVar& hmv,
        std::string& outSource,
        std::vector<std::string>& outBoundNames,
        std::string& errOut
    ) {
        outBoundNames.clear();
        std::unordered_set<std::string> seen;

        ManagerVariable* gpuSpace = hmv.getHandlerPtr("GPU");
        if (!gpuSpace) {
            hmv.defineGpu();
            gpuSpace = hmv.getHandlerPtr("GPU");
        }

        // Expand any reduced gpu_lib matrix/vector calls inside inline/custom kernel bodies (e.g. GpuMatMul($C, $A, $B))
        std::string expandedBody;
        {
            static const std::unordered_set<std::string> kReducedOps = {
                "GpuMatMul", "GpuMatTranspose", "GpuMatAdd", "GpuMatSub",
                "GpuMatScale", "GpuSaxpy", "GpuVecMul", "GpuRelu", "GpuSigmoid"
            };
            expandedBody.reserve(rawBody.size() + 64);
            for (size_t i = 0; i < rawBody.size(); ++i) {
                char c = rawBody[i];
                if (c == '/' && i + 1 < rawBody.size() && rawBody[i + 1] == '/') {
                    size_t end = rawBody.find('\n', i);
                    if (end == std::string::npos) end = rawBody.size();
                    expandedBody.append(rawBody, i, end - i);
                    i = end ? end - 1 : 0;
                    if (end == rawBody.size()) break;
                    continue;
                }
                if (c == '/' && i + 1 < rawBody.size() && rawBody[i + 1] == '*') {
                    size_t end = rawBody.find("*/", i + 2);
                    end = (end == std::string::npos) ? rawBody.size() : (end + 2);
                    expandedBody.append(rawBody, i, end - i);
                    i = end - 1;
                    continue;
                }
                if (c == '"' || c == '\'') {
                    char q = c;
                    expandedBody.push_back(c);
                    ++i;
                    while (i < rawBody.size()) {
                        char qc = rawBody[i];
                        expandedBody.push_back(qc);
                        if (qc == '\\' && i + 1 < rawBody.size()) {
                            expandedBody.push_back(rawBody[++i]);
                        } else if (qc == q) {
                            break;
                        }
                        ++i;
                    }
                    continue;
                }
                if ((std::isalpha(static_cast<unsigned char>(c)) || c == '_') &&
                    (i == 0 || (!isIdentChar(static_cast<unsigned char>(rawBody[i - 1])) && rawBody[i - 1] != '$'))) {
                    size_t j = i;
                    while (j < rawBody.size() && isIdentChar(static_cast<unsigned char>(rawBody[j]))) ++j;
                    std::string id = rawBody.substr(i, j - i);
                    if (kReducedOps.find(id) != kReducedOps.end()) {
                        size_t k = j;
                        while (k < rawBody.size() && std::isspace(static_cast<unsigned char>(rawBody[k]))) ++k;
                        if (k < rawBody.size() && rawBody[k] == '(') {
                            int depth = 0;
                            size_t closePos = std::string::npos;
                            std::vector<std::string> callArgs;
                            std::string cur;
                            for (size_t p = k; p < rawBody.size(); ++p) {
                                char ch = rawBody[p];
                                if (ch == '(') {
                                    if (depth > 0) cur.push_back(ch);
                                    ++depth;
                                } else if (ch == ')') {
                                    --depth;
                                    if (depth == 0) {
                                        callArgs.push_back(trimCl(cur));
                                        closePos = p;
                                        break;
                                    }
                                    cur.push_back(ch);
                                } else if (ch == ',' && depth == 1) {
                                    callArgs.push_back(trimCl(cur));
                                    cur.clear();
                                } else {
                                    cur.push_back(ch);
                                }
                            }
                            if (closePos != std::string::npos) {
                                size_t dummyThreads = 1;
                                std::string dummyStore;
                                std::string opErr;
                                std::string rep = buildReducedGpuLibCall(id, callArgs, dummyThreads, dummyStore, opErr);
                                if (!opErr.empty()) {
                                    errOut = opErr;
                                    return false;
                                }
                                if (!rep.empty() && rep.back() == ';') rep.pop_back();
                                expandedBody += rep;
                                i = closePos;
                                continue;
                            }
                        }
                    }
                }
                expandedBody.push_back(c);
            }
        }

        // Scan $varName tokens and resolve strictly against GPU space & GPU buffers
        std::string rewritten;
        rewritten.reserve(expandedBody.size() + 64);
        std::unordered_map<std::string, std::string> declTypes; // name -> opencl param decl

        for (size_t i = 0; i < expandedBody.size(); ++i) {
            if (expandedBody[i] == '$' && i + 1 < expandedBody.size() && (std::isalpha(static_cast<unsigned char>(expandedBody[i + 1])) || expandedBody[i + 1] == '_')) {
                size_t j = i + 1;
                while (j < expandedBody.size() && isIdentChar(static_cast<unsigned char>(expandedBody[j]))) ++j;
                std::string vname = expandedBody.substr(i + 1, j - (i + 1));

                auto bIt = buffers_.find(vname);
                if (bIt != buffers_.end()) {
                    if (expandedBody.compare(j, 7, ".rows()") == 0) {
                        rewritten += std::to_string(bIt->second.rows);
                        i = j + 6;
                        continue;
                    }
                    if (expandedBody.compare(j, 7, ".cols()") == 0) {
                        rewritten += std::to_string(bIt->second.cols > 0 ? bIt->second.cols : bIt->second.count);
                        i = j + 6;
                        continue;
                    }
                    if (expandedBody.compare(j, 7, ".size()") == 0) {
                        rewritten += std::to_string(bIt->second.count);
                        i = j + 6;
                        continue;
                    }

                    std::string pName = "__gbuf_" + vname;
                    declTypes[vname] = "__global " + bIt->second.elemType + "* " + pName;
                    if (seen.insert(vname).second) outBoundNames.push_back(vname);

                    // Support $mat(r, c) 2D indexing syntax directly in OpenCL C99
                    if (j < expandedBody.size() && expandedBody[j] == '(') {
                        int depth = 0;
                        size_t commaPos = std::string::npos;
                        size_t closePos = std::string::npos;
                        for (size_t k = j; k < expandedBody.size(); ++k) {
                            char ch = expandedBody[k];
                            if (ch == '(') ++depth;
                            else if (ch == ')') {
                                --depth;
                                if (depth == 0) { closePos = k; break; }
                            } else if (ch == ',' && depth == 1 && commaPos == std::string::npos) {
                                commaPos = k;
                            }
                        }
                        if (closePos != std::string::npos && commaPos != std::string::npos) {
                            std::string rExpr = expandedBody.substr(j + 1, commaPos - (j + 1));
                            std::string cExpr = expandedBody.substr(commaPos + 1, closePos - (commaPos + 1));
                            size_t stride = std::max<size_t>(1, bIt->second.cols > 0 ? bIt->second.cols : bIt->second.count);
                            rewritten += pName + "[((size_t)(" + rExpr + ")) * " + std::to_string(stride) + " + ((size_t)(" + cExpr + "))]";
                            i = closePos;
                            continue;
                        }
                    }

                    rewritten += pName;
                    i = j - 1;
                    continue;
                }

                if (gpuSpace) {
                    std::lock_guard<std::recursive_mutex> lk(gpuSpace->mtx);
                    auto vIt = gpuSpace->Handler.find(vname);
                    if (vIt != gpuSpace->Handler.end()) {
                        std::string c99t = scalarVarTypeToC99(vIt->second.type);
                        std::string pName = "__gvar_" + vname;
                        declTypes[vname] = "__global " + c99t + "* " + pName;
                        if (seen.insert(vname).second) outBoundNames.push_back(vname);
                        rewritten += "(*" + pName + ")";
                        i = j - 1;
                        continue;
                    }
                }

                errOut = "Variable '$" + vname + "' not found in GPU Space or GPU Buffers (CPU spaces are inaccessible on GPU).";
                return false;
            }
            rewritten.push_back(expandedBody[i]);
        }

        std::ostringstream paramDecl;
        std::ostringstream callArgs;
        for (size_t idx = 0; idx < outBoundNames.size(); ++idx) {
            const std::string& vname = outBoundNames[idx];
            if (idx > 0) { paramDecl << ", "; callArgs << ", "; }
            paramDecl << declTypes[vname];
            callArgs << (buffers_.find(vname) != buffers_.end() ? ("__gbuf_" + vname) : ("__gvar_" + vname));
        }

        std::ostringstream kernelParams;
        kernelParams << paramDecl.str();
        if (!outBoundNames.empty()) kernelParams << ", ";
        kernelParams << "__global double* __flow_ret";

        ensureGpuLibLoaded();
        std::ostringstream oss;
        oss << "// Flow++ Auto-Generated OpenCL C99 Kernel Unit\n";
        if (!gpuLibSource_.empty()) {
            oss << "// Built-in GPU Library (gpu_lib.h)\n" << gpuLibSource_ << "\n";
        }
        oss << collectModulesSourceExcluding("") << "\n";
        oss << collectGraphFuncsSourceExcluding("") << "\n";
        oss << "static inline " << retType << " __flow_gpu_entry(" << paramDecl.str() << ") {\n";
        oss << rewritten << "\n}\n\n";
        oss << "__kernel void __flow_kernel(" << kernelParams.str() << ") {\n";
        if (retType == "void") {
            oss << "    __flow_gpu_entry(" << callArgs.str() << ");\n";
            oss << "    if (get_global_id(0) == 0) { __flow_ret[0] = 0.0; }\n";
        } else {
            oss << "    " << retType << " __res = __flow_gpu_entry(" << callArgs.str() << ");\n";
            oss << "    if (get_global_id(0) == 0) { __flow_ret[0] = (double)(__res); }\n";
        }
        oss << "}\n";

        outSource = oss.str();
        return true;
    }

    static std::string scalarVarTypeToC99(uint8_t type) {
        switch (type) {
        case static_cast<uint8_t>(VarIds::Float):  return "float";
        case static_cast<uint8_t>(VarIds::Double): return "double";
        case static_cast<uint8_t>(VarIds::Bool):   return "uchar";
        case static_cast<uint8_t>(VarIds::Char):   return "char";
        default:                                   return "int";
        }
    }

    static size_t scalarVarByteSize(uint8_t type) {
        switch (type) {
        case static_cast<uint8_t>(VarIds::Double): return sizeof(double);
        case static_cast<uint8_t>(VarIds::Float):  return sizeof(float);
        case static_cast<uint8_t>(VarIds::Bool):   return 1;
        case static_cast<uint8_t>(VarIds::Char):   return 1;
        default:                                   return sizeof(int32_t);
        }
    }

    bool validateWithLibClangC99(const std::string& src, std::string& errOut) const {
        std::filesystem::path tmpDir = flow_paths::getWritableDataDir() / "GpuTemp";
        std::error_code ec;
        std::filesystem::create_directories(tmpDir, ec);
        std::filesystem::path clPath = tmpDir / "validate_c99.cl";
        {
            std::ofstream ofs(clPath, std::ios::trunc);
            ofs << "#define __kernel\n#define kernel\n#define __global\n#define global\n"
                << "#define __local\n#define local\n#define __constant\n#define constant\n"
                << "#define __private\n#define private\n"
                << "typedef unsigned char uchar;\ntypedef unsigned int uint;\ntypedef unsigned long ulong;\n"
                << "size_t get_global_id(uint); size_t get_local_id(uint); size_t get_group_id(uint);\n"
                << "size_t get_global_size(uint); size_t get_local_size(uint); void barrier(uint);\n"
                << "#define CLK_LOCAL_MEM_FENCE 1\n#define CLK_GLOBAL_MEM_FENCE 2\n"
                << src;
        }
        CXIndex idx = clang_createIndex(0, 0);
        const char* args[] = { "-x", "c", "-std=c99", "-Wno-implicit-function-declaration" };
        CXTranslationUnit tu = clang_parseTranslationUnit(
            idx, clPath.string().c_str(), args, 4, nullptr, 0, CXTranslationUnit_None
        );
        if (!tu) {
            clang_disposeIndex(idx);
            errOut = "C99 syntax analyzer failed to initialize.";
            return false;
        }
        std::string diags;
        unsigned num = clang_getNumDiagnostics(tu);
        for (unsigned i = 0; i < num; ++i) {
            CXDiagnostic d = clang_getDiagnostic(tu, i);
            if (clang_getDiagnosticSeverity(d) >= CXDiagnostic_Error) {
                CXString s = clang_formatDiagnostic(d, clang_defaultDiagnosticDisplayOptions());
                if (const char* cs = clang_getCString(s)) { diags += cs; diags += "\n"; }
                clang_disposeString(s);
            }
            clang_disposeDiagnostic(d);
        }
        clang_disposeTranslationUnit(tu);
        clang_disposeIndex(idx);
        if (!diags.empty()) {
            errOut = diags;
            return false;
        }
        return true;
    }

    bool validateBuildOpenCl(const std::string& src, std::string& errOut) {
        std::string ctxErr;
        if (ensureContext(ctxErr) && ctx_ && api_.loaded && !devices_.empty()) {
            const char* cStr = src.c_str();
            size_t len = src.size();
            cl_int clErr = CL_SUCCESS;
            cl_program prog = api_.clCreateProgramWithSource(ctx_, 1, &cStr, &len, &clErr);
            if (clErr != CL_SUCCESS || !prog) {
                errOut = "clCreateProgramWithSource failed (" + std::to_string(clErr) + ")";
                return false;
            }
            int execIdx = activeExecIndex();
            cl_device_id dev = devices_[execIdx].device;
            cl_int bErr = api_.clBuildProgram(prog, 1, &dev, "-cl-std=CL1.2", nullptr, nullptr);
            if (bErr != CL_SUCCESS) {
                size_t logSize = 0;
                api_.clGetProgramBuildInfo(prog, dev, CL_PROGRAM_BUILD_LOG, 0, nullptr, &logSize);
                std::string buildLog(logSize, '\0');
                if (logSize > 0) {
                    api_.clGetProgramBuildInfo(prog, dev, CL_PROGRAM_BUILD_LOG, logSize, buildLog.data(), nullptr);
                }
                api_.clReleaseProgram(prog);
                errOut = trimCl(buildLog).empty() ? ("OpenCL build error (" + std::to_string(bErr) + ")") : trimCl(buildLog);
                return false;
            }
            api_.clReleaseProgram(prog);
            return true;
        }
        return validateWithLibClangC99(src, errOut);
    }

    std::vector<GpuCompiledFunc> extractC99FunctionsWithClang(const std::string& modName, const std::string& src) const {
        std::vector<GpuCompiledFunc> out;
        std::filesystem::path tmpDir = flow_paths::getWritableDataDir() / "GpuTemp";
        std::error_code ec;
        std::filesystem::create_directories(tmpDir, ec);
        std::filesystem::path clPath = tmpDir / (modName + "_ast.c");

        std::unordered_set<std::string> kernelNames;
        std::string stripped = stripCommentsAndStringsForScan(src);
        size_t pos = 0;
        while ((pos = stripped.find("__kernel", pos)) != std::string::npos) {
            size_t parens = stripped.find('(', pos);
            if (parens != std::string::npos) {
                size_t endId = parens;
                while (endId > pos && std::isspace(static_cast<unsigned char>(stripped[endId - 1]))) --endId;
                size_t startId = endId;
                while (startId > pos && isIdentChar(static_cast<unsigned char>(stripped[startId - 1]))) --startId;
                if (endId > startId) kernelNames.insert(stripped.substr(startId, endId - startId));
            }
            pos += 8;
        }

        {
            std::ofstream ofs(clPath, std::ios::trunc);
            if (modName == "gpu_lib_builtin") {
                ofs << "#define FLOW_AST_SCAN 1\n";
            }
            ofs << "#define __kernel\n#define kernel\n#define __global\n#define global\n"
                << "#define __local\n#define local\n#define __constant\n#define constant\n"
                << "#define __private\n#define private\n"
                << "typedef unsigned char uchar;\ntypedef unsigned int uint;\ntypedef unsigned long ulong;\n"
                << src;
        }

        struct VisitCtx {
            std::vector<GpuCompiledFunc>* list;
            const std::unordered_set<std::string>* kernels;
            std::string modName;
            std::string targetFile;
        } vctx{ &out, &kernelNames, modName, clPath.filename().string() };

        CXIndex idx = clang_createIndex(0, 0);
        const char* args[] = { "-x", "c", "-std=c99" };
        CXTranslationUnit tu = clang_parseTranslationUnit(
            idx, clPath.string().c_str(), args, 3, nullptr, 0, CXTranslationUnit_SkipFunctionBodies
        );
        if (tu) {
            clang_visitChildren(clang_getTranslationUnitCursor(tu), [](CXCursor cursor, CXCursor, CXClientData cd) {
                auto* c = static_cast<VisitCtx*>(cd);
                if (clang_getCursorKind(cursor) != CXCursor_FunctionDecl) return CXChildVisit_Continue;
                CXFile f = nullptr;
                clang_getSpellingLocation(clang_getCursorLocation(cursor), &f, nullptr, nullptr, nullptr);
                if (!f) return CXChildVisit_Continue;
                CXString fName = clang_getFileName(f);
                const char* fnRaw = clang_getCString(fName);
                std::string fStr = fnRaw ? fnRaw : "";
                clang_disposeString(fName);
                if (fStr.find(c->targetFile) == std::string::npos) return CXChildVisit_Continue;

                CXString nm = clang_getCursorSpelling(cursor);
                const char* rawNm = clang_getCString(nm);
                std::string fnName = rawNm ? rawNm : "";
                clang_disposeString(nm);
                if (fnName.empty()) return CXChildVisit_Continue;

                GpuCompiledFunc gf;
                gf.name = fnName;
                gf.codeNode = c->modName;
                gf.isKernel = (c->kernels->find(fnName) != c->kernels->end());

                CXType rt = clang_getResultType(clang_getCursorType(cursor));
                CXString rts = clang_getTypeSpelling(rt);
                gf.returnType = clang_getCString(rts) ? clang_getCString(rts) : "void";
                clang_disposeString(rts);

                int argc = clang_Cursor_getNumArguments(cursor);
                for (int i = 0; i < argc; ++i) {
                    CXCursor ac = clang_Cursor_getArgument(cursor, i);
                    CXString an = clang_getCursorDisplayName(ac);
                    std::string pName = clang_getCString(an) ? clang_getCString(an) : ("arg" + std::to_string(i));
                    clang_disposeString(an);
                    CXType at = clang_getCursorType(ac);
                    CXString ats = clang_getTypeSpelling(at);
                    std::string pType = clang_getCString(ats) ? clang_getCString(ats) : "float";
                    clang_disposeString(ats);
                    gf.params.push_back(GpuFuncParam{ pType, pName, false });
                }
                c->list->push_back(std::move(gf));
                return CXChildVisit_Continue;
            }, &vctx);
            clang_disposeTranslationUnit(tu);
        }
        clang_disposeIndex(idx);
        return out;
    }

    bool syncGpuSpaceToDevice(HandlerMasterVar& hmv, std::string& errOut) {
        lastH2DBytes_ = 0;
        ManagerVariable* gpuSpace = hmv.getHandlerPtr("GPU");
        {
            std::unordered_set<std::string> liveScalars;
            if (gpuSpace) {
                std::lock_guard<std::recursive_mutex> lk(gpuSpace->mtx);
                for (const auto& [vname, v] : gpuSpace->Handler) {
                    if (buffers_.find(vname) == buffers_.end()) liveScalars.insert(vname);
                }
            }
            for (auto it = scalars_.begin(); it != scalars_.end();) {
                if (liveScalars.find(it->first) == liveScalars.end()) {
                    if (it->second.mem && api_.loaded) {
                        api_.clReleaseMemObject(it->second.mem);
                        it->second.mem = nullptr;
                    }
                    std::vector<uint8_t>().swap(it->second.bytes);
                    it = scalars_.erase(it);
                } else {
                    ++it;
                }
            }
        }
        if (gpuSpace) {
            std::lock_guard<std::recursive_mutex> lk(gpuSpace->mtx);
            for (const auto& [vname, v] : gpuSpace->Handler) {
                if (buffers_.find(vname) != buffers_.end()) continue; // Buffers sync separately
                size_t bsz = scalarVarByteSize(v.type);
                GpuScalarSlot& slot = scalars_[vname];
                slot.name = vname;
                slot.varType = v.type;
                slot.c99Type = scalarVarTypeToC99(v.type);
                slot.bytes.resize(bsz, 0);
                switch (v.type) {
                case static_cast<uint8_t>(VarIds::Double): std::memcpy(slot.bytes.data(), &v.Double, sizeof(double)); break;
                case static_cast<uint8_t>(VarIds::Float):  std::memcpy(slot.bytes.data(), &v.Float, sizeof(float)); break;
                case static_cast<uint8_t>(VarIds::Bool):   slot.bytes[0] = v.Bool ? 1 : 0; break;
                case static_cast<uint8_t>(VarIds::Char):   slot.bytes[0] = static_cast<uint8_t>(v.Char); break;
                default: {
                    int32_t iv = static_cast<int32_t>(v.Int);
                    std::memcpy(slot.bytes.data(), &iv, sizeof(int32_t));
                    break;
                }
                }
                cl_int clErr = CL_SUCCESS;
                if (!slot.mem) {
                    slot.mem = api_.clCreateBuffer(ctx_, CL_MEM_READ_WRITE | CL_MEM_COPY_HOST_PTR, bsz, slot.bytes.data(), &clErr);
                } else {
                    clErr = api_.clEnqueueWriteBuffer(queue_, slot.mem, CL_TRUE, 0, bsz, slot.bytes.data(), 0, nullptr, nullptr);
                }
                if (clErr != CL_SUCCESS || !slot.mem) {
                    errOut = "Failed uploading scalar '$" + vname + "' to GPU memory (" + std::to_string(clErr) + ")";
                    return false;
                }
                lastH2DBytes_ += bsz;
            }
        }

        for (auto& [bname, b] : buffers_) {
            if (b.hostBytes.empty()) continue;
            cl_int clErr = CL_SUCCESS;
            if (!b.mem) {
                b.mem = api_.clCreateBuffer(ctx_, CL_MEM_READ_WRITE | CL_MEM_COPY_HOST_PTR, b.hostBytes.size(), b.hostBytes.data(), &clErr);
            } else {
                clErr = api_.clEnqueueWriteBuffer(queue_, b.mem, CL_TRUE, 0, b.hostBytes.size(), b.hostBytes.data(), 0, nullptr, nullptr);
            }
            if (clErr != CL_SUCCESS || !b.mem) {
                errOut = "Failed uploading GPU Buffer '$" + bname + "' (" + std::to_string(clErr) + ")";
                return false;
            }
            lastH2DBytes_ += b.hostBytes.size();
        }
        return true;
    }

    bool syncDeviceToGpuSpace(HandlerMasterVar& hmv, std::string& errOut) {
        lastD2HBytes_ = 0;
        ManagerVariable* gpuSpace = hmv.getHandlerPtr("GPU");
        for (auto& [vname, slot] : scalars_) {
            if (!slot.mem || slot.bytes.empty()) continue;
            cl_int clErr = api_.clEnqueueReadBuffer(queue_, slot.mem, CL_TRUE, 0, slot.bytes.size(), slot.bytes.data(), 0, nullptr, nullptr);
            if (clErr != CL_SUCCESS) {
                errOut = "Failed reading scalar '$" + vname + "' from GPU (" + std::to_string(clErr) + ")";
                return false;
            }
            lastD2HBytes_ += slot.bytes.size();
            if (gpuSpace) {
                std::lock_guard<std::recursive_mutex> lk(gpuSpace->mtx);
                auto it = gpuSpace->Handler.find(vname);
                if (it != gpuSpace->Handler.end() && !it->second.constant) {
                    switch (it->second.type) {
                    case static_cast<uint8_t>(VarIds::Double): std::memcpy(&it->second.Double, slot.bytes.data(), sizeof(double)); break;
                    case static_cast<uint8_t>(VarIds::Float):  std::memcpy(&it->second.Float, slot.bytes.data(), sizeof(float)); break;
                    case static_cast<uint8_t>(VarIds::Bool):   it->second.Bool = (slot.bytes[0] != 0); break;
                    case static_cast<uint8_t>(VarIds::Char):   it->second.Char = static_cast<char>(slot.bytes[0]); break;
                    default: {
                        int32_t iv = 0;
                        std::memcpy(&iv, slot.bytes.data(), sizeof(int32_t));
                        it->second.Int = iv;
                        break;
                    }
                    }
                }
            }
        }

        for (auto& [bname, b] : buffers_) {
            if (!b.mem || b.hostBytes.empty()) continue;
            cl_int clErr = api_.clEnqueueReadBuffer(queue_, b.mem, CL_TRUE, 0, b.hostBytes.size(), b.hostBytes.data(), 0, nullptr, nullptr);
            if (clErr != CL_SUCCESS) {
                errOut = "Failed reading GPU Buffer '$" + bname + "' (" + std::to_string(clErr) + ")";
                return false;
            }
            lastD2HBytes_ += b.hostBytes.size();
        }
        return true;
    }

    bool compileAndLaunchKernel(
        const std::string& src,
        const std::string& kernelName,
        const std::vector<std::string>& boundNames,
        size_t globalSize,
        size_t localSize,
        double& outReturn,
        std::string& errOut
    ) {
        const char* cStr = src.c_str();
        size_t len = src.size();
        cl_int clErr = CL_SUCCESS;
        cl_program prog = api_.clCreateProgramWithSource(ctx_, 1, &cStr, &len, &clErr);
        if (clErr != CL_SUCCESS || !prog) {
            errOut = "clCreateProgramWithSource failed (" + std::to_string(clErr) + ")";
            return false;
        }
        int execIdx = activeExecIndex();
        cl_device_id dev = devices_[execIdx].device;
        cl_int bErr = api_.clBuildProgram(prog, 1, &dev, "-cl-std=CL1.2", nullptr, nullptr);
        if (bErr != CL_SUCCESS) {
            size_t logSize = 0;
            api_.clGetProgramBuildInfo(prog, dev, CL_PROGRAM_BUILD_LOG, 0, nullptr, &logSize);
            std::string buildLog(logSize, '\0');
            if (logSize > 0) api_.clGetProgramBuildInfo(prog, dev, CL_PROGRAM_BUILD_LOG, logSize, buildLog.data(), nullptr);
            api_.clReleaseProgram(prog);
            errOut = trimCl(buildLog).empty() ? ("OpenCL compile failed (" + std::to_string(bErr) + ")") : trimCl(buildLog);
            return false;
        }

        cl_kernel kern = api_.clCreateKernel(prog, kernelName.c_str(), &clErr);
        if (clErr != CL_SUCCESS || !kern) {
            api_.clReleaseProgram(prog);
            errOut = "clCreateKernel failed (" + std::to_string(clErr) + ")";
            return false;
        }

        double retHost = 0.0;
        cl_mem retMem = api_.clCreateBuffer(ctx_, CL_MEM_READ_WRITE | CL_MEM_COPY_HOST_PTR, sizeof(double), &retHost, &clErr);
        if (clErr != CL_SUCCESS || !retMem) {
            api_.clReleaseKernel(kern);
            api_.clReleaseProgram(prog);
            errOut = "clCreateBuffer(return) failed (" + std::to_string(clErr) + ")";
            return false;
        }

        cl_uint argIdx = 0;
        for (const std::string& bname : boundNames) {
            cl_mem m = nullptr;
            auto bIt = buffers_.find(bname);
            if (bIt != buffers_.end()) m = bIt->second.mem;
            else if (auto sIt = scalars_.find(bname); sIt != scalars_.end()) m = sIt->second.mem;
            if (!m) {
                api_.clReleaseMemObject(retMem);
                api_.clReleaseKernel(kern);
                api_.clReleaseProgram(prog);
                errOut = "Device buffer missing for '$" + bname + "'";
                return false;
            }
            api_.clSetKernelArg(kern, argIdx++, sizeof(cl_mem), &m);
        }
        api_.clSetKernelArg(kern, argIdx++, sizeof(cl_mem), &retMem);

        size_t gsz = std::max<size_t>(1, globalSize);
        const size_t* lPtr = nullptr;
        size_t lsz = localSize;
        if (lsz > 0 && gsz >= lsz && (gsz % lsz) == 0) {
            lPtr = &lsz;
        }

        const auto kt0 = std::chrono::steady_clock::now();
        clErr = api_.clEnqueueNDRangeKernel(queue_, kern, 1, nullptr, &gsz, lPtr, 0, nullptr, nullptr);
        if (clErr == CL_SUCCESS) clErr = api_.clFinish(queue_);
        const double kernelMs = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - kt0).count();

        if (clErr == CL_SUCCESS) {
            api_.clEnqueueReadBuffer(queue_, retMem, CL_TRUE, 0, sizeof(double), &retHost, 0, nullptr, nullptr);
            lastGlobalSize_ = gsz;
            lastLocalSize_ = lPtr ? lsz : 0;
            lastKernelMs_ = kernelMs;
            lastKernelName_ = kernelName;
            std::cout << "[GPU Telemetry] Kernel=" << kernelName
                      << " grid=(" << gsz << ", local=" << (lPtr ? std::to_string(lsz) : "auto") << ")"
                      << " | time=" << kernelMs << " ms"
                      << " | H2D=" << lastH2DBytes_ << " B\n";
        }

        api_.clReleaseMemObject(retMem);
        api_.clReleaseKernel(kern);
        api_.clReleaseProgram(prog);

        if (clErr != CL_SUCCESS) {
            errOut = "OpenCL kernel execution failed (" + std::to_string(clErr) + ")";
            return false;
        }
        outReturn = retHost;
        return true;
    }

    static std::vector<std::string> splitCommaArgs(const std::string& raw) {
        std::string s = trimCl(raw);
        if (s.size() >= 2 && s.front() == '{' && s.back() == '}') s = s.substr(1, s.size() - 2);
        std::vector<std::string> out;
        std::stringstream ss(s);
        std::string tok;
        while (std::getline(ss, tok, ',')) out.push_back(trimCl(tok));
        return out;
    }

    static std::string formatBufferPreview(const GpuBufferSlot& b) {
        std::ostringstream oss;
        size_t show = std::min<size_t>(b.count, 6);
        oss << "[";
        for (size_t i = 0; i < show; ++i) {
            if (i > 0) oss << ", ";
            if (b.elemType == "int") {
                int32_t v = 0;
                std::memcpy(&v, b.hostBytes.data() + i * sizeof(int32_t), sizeof(int32_t));
                oss << v;
            } else if (b.elemType == "double") {
                double v = 0;
                std::memcpy(&v, b.hostBytes.data() + i * sizeof(double), sizeof(double));
                oss << v;
            } else {
                float v = 0;
                std::memcpy(&v, b.hostBytes.data() + i * sizeof(float), sizeof(float));
                oss << v;
            }
        }
        if (b.count > show) oss << ", ... (" << b.count << ")";
        oss << "]";
        return oss.str();
    }
};

inline void handleGpuCommand(
    std::string& querry,
    std::string& response,
    const HandlerMasterFunction& cpuHmf,
    HandlerMasterVar& hmv
) {
    auto& gpu = FlowOpenCLRuntime::instance();
    std::string cmd = ExtractPhrase(querry, "CMD=");
    auto dec = [](const std::string& s) -> std::string {
        std::string out;
        out.reserve(s.size());
        for (size_t i = 0; i < s.size(); ++i) {
            if (s[i] == '%' && i + 2 < s.size()) {
                auto hex = [](char ch) -> int {
                    if (ch >= '0' && ch <= '9') return ch - '0';
                    if (ch >= 'a' && ch <= 'f') return ch - 'a' + 10;
                    if (ch >= 'A' && ch <= 'F') return ch - 'A' + 10;
                    return -1;
                };
                int h1 = hex(s[i + 1]), h2 = hex(s[i + 2]);
                if (h1 >= 0 && h2 >= 0) {
                    out.push_back(static_cast<char>((h1 << 4) | h2));
                    i += 2;
                    continue;
                }
            }
            if (s[i] == '+') out.push_back(' ');
            else out.push_back(s[i]);
        }
        return out;
    };

    if (cmd == "listDevices") {
        response = gpu.listDevicesJson();
        return;
    }
    if (cmd == "selectDevice") {
        int idx = 0;
        try { idx = std::stoi(ExtractPhrase(querry, "Index=")); } catch (...) { idx = 0; }
        response = gpu.selectDeviceJson(idx);
        return;
    }
    if (cmd == "setBuffer") {
        std::string name = dec(ExtractPhrase(querry, "Name="));
        std::string type = dec(ExtractPhrase(querry, "Type="));
        std::string kind = dec(ExtractPhrase(querry, "Kind="));
        size_t size = 1;
        size_t rows = 1;
        size_t cols = 0;
        try { size = static_cast<size_t>(std::stoull(ExtractPhrase(querry, "Size="))); } catch (...) { size = 1; }
        try {
            std::string rs = ExtractPhrase(querry, "Rows=");
            if (!rs.empty()) rows = static_cast<size_t>(std::stoull(rs));
        } catch (...) { rows = 1; }
        try {
            std::string cs = ExtractPhrase(querry, "Cols=");
            if (!cs.empty()) cols = static_cast<size_t>(std::stoull(cs));
        } catch (...) { cols = 0; }
        std::string data = dec(ExtractPhrase(querry, "Data="));
        response = gpu.setBufferJson(name, type, size, data, kind, rows, cols);
        return;
    }
    if (cmd == "getBuffer") {
        std::string name = dec(ExtractPhrase(querry, "Name="));
        response = gpu.getBufferJson(name);
        return;
    }
    if (cmd == "setBufferCell") {
        std::string name = dec(ExtractPhrase(querry, "Name="));
        double val = 0.0;
        try { val = std::stod(dec(ExtractPhrase(querry, "Val="))); } catch (...) { val = 0.0; }
        std::string rStr = ExtractPhrase(querry, "Row=");
        std::string cStr = ExtractPhrase(querry, "Col=");
        if (!rStr.empty() && !cStr.empty()) {
            size_t r = 0, c = 0;
            try { r = static_cast<size_t>(std::stoull(rStr)); c = static_cast<size_t>(std::stoull(cStr)); } catch (...) {}
            response = gpu.setBufferCellJson(name, r, c, 0, true, val);
        } else {
            size_t idx = 0;
            try { idx = static_cast<size_t>(std::stoull(ExtractPhrase(querry, "Idx="))); } catch (...) {}
            response = gpu.setBufferCellJson(name, 0, 0, idx, false, val);
        }
        return;
    }
    if (cmd == "listBuffers") {
        response = gpu.listBuffersJson();
        return;
    }
    if (cmd == "pushBuffer") {
        std::string name = dec(ExtractPhrase(querry, "Name="));
        double val = 0.0;
        try { val = std::stod(dec(ExtractPhrase(querry, "Val="))); } catch (...) { val = 0.0; }
        response = gpu.pushBufferJson(name, val);
        return;
    }
    if (cmd == "removeBuffer") {
        std::string name = dec(ExtractPhrase(querry, "Name="));
        response = gpu.removeBufferJson(name);
        return;
    }
    if (cmd == "removeModule") {
        std::string name = dec(ExtractPhrase(querry, "Name="));
        gpu.removeModule(name);
        response = "{\"ok\":true}";
        return;
    }
    if (cmd == "compileModule") {
        std::string name = dec(ExtractPhrase(querry, "Name="));
        std::string code = dec(ExtractPhrase(querry, "Code="));
        response = gpu.compileModuleJson(name, code, cpuHmf);
        return;
    }
    if (cmd == "compileFunc") {
        std::string fname = dec(ExtractPhrase(querry, "FName="));
        std::string fgroup = dec(ExtractPhrase(querry, "FGroup="));
        std::string rtype = dec(ExtractPhrase(querry, "RType="));
        std::string code = dec(ExtractPhrase(querry, "Code="));
        response = gpu.compileFuncJson(fname, fgroup, rtype, code, hmv, cpuHmf);
        return;
    }
    if (cmd == "compileInline") {
        std::string rtype = dec(ExtractPhrase(querry, "RType="));
        std::string code = dec(ExtractPhrase(querry, "Code="));
        response = gpu.compileInlineJson(rtype, code, hmv, cpuHmf);
        return;
    }
    if (cmd == "runInline") {
        std::string rtype = dec(ExtractPhrase(querry, "RType="));
        std::string code = dec(ExtractPhrase(querry, "Code="));
        size_t gsz = 1, lsz = 0;
        try { gsz = static_cast<size_t>(std::stoull(ExtractPhrase(querry, "Global="))); } catch (...) { gsz = 1; }
        try { lsz = static_cast<size_t>(std::stoull(ExtractPhrase(querry, "Local="))); } catch (...) { lsz = 0; }
        response = gpu.runInlineOrFunc(rtype, code, gsz, lsz, hmv, cpuHmf);
        return;
    }
    if (cmd == "runFunc") {
        std::string fname = dec(ExtractPhrase(querry, "FName="));
        std::string codeNode = dec(ExtractPhrase(querry, "CodeNode="));
        std::string para = dec(ExtractPhrase(querry, "para="));
        size_t gsz = 1, lsz = 0;
        try { gsz = static_cast<size_t>(std::stoull(ExtractPhrase(querry, "Global="))); } catch (...) { gsz = 1; }
        try { lsz = static_cast<size_t>(std::stoull(ExtractPhrase(querry, "Local="))); } catch (...) { lsz = 0; }
        response = gpu.runRegisteredFunc(fname, codeNode, para, gsz, lsz, hmv, cpuHmf);
        return;
    }
    if (cmd == "runBuiltin") {
        std::string fname = dec(ExtractPhrase(querry, "FName="));
        std::string rtype = dec(ExtractPhrase(querry, "RType="));
        std::string para = dec(ExtractPhrase(querry, "para="));
        size_t gsz = 1, lsz = 0;
        try { gsz = static_cast<size_t>(std::stoull(ExtractPhrase(querry, "Global="))); } catch (...) { gsz = 1; }
        try { lsz = static_cast<size_t>(std::stoull(ExtractPhrase(querry, "Local="))); } catch (...) { lsz = 0; }
        response = gpu.runOpenClBuiltin(fname, rtype, para, gsz, lsz, hmv, cpuHmf);
        return;
    }
    if (cmd == "compileGraphFunc") {
        std::string fname = dec(ExtractPhrase(querry, "Name="));
        std::string rtype = dec(ExtractPhrase(querry, "RType="));
        std::string params = dec(ExtractPhrase(querry, "Params="));
        std::string code = dec(ExtractPhrase(querry, "Code="));
        response = gpu.compileGraphFuncJson(fname, rtype, params, code, hmv, cpuHmf);
        return;
    }
    if (cmd == "runGraphFunc") {
        std::string fname = dec(ExtractPhrase(querry, "FName="));
        std::string para = dec(ExtractPhrase(querry, "para="));
        size_t gsz = 1, lsz = 0;
        try { gsz = static_cast<size_t>(std::stoull(ExtractPhrase(querry, "Global="))); } catch (...) { gsz = 1; }
        try { lsz = static_cast<size_t>(std::stoull(ExtractPhrase(querry, "Local="))); } catch (...) { lsz = 0; }
        response = gpu.runGraphFunc(fname, para, gsz, lsz, hmv, cpuHmf);
        return;
    }
    if (cmd == "telemetry") {
        response = gpu.getTelemetryJson();
        return;
    }
    if (cmd == "setDiagnostics") {
        std::string ar = ExtractPhrase(querry, "AutoResize=");
        if (!ar.empty()) gpu.setAutoResizeMatrices(ar == "1" || ar == "true");
        response = gpu.getTelemetryJson();
        return;
    }
    if (cmd == "removeGraphFunc") {
        std::string fname = dec(ExtractPhrase(querry, "Name="));
        gpu.removeGraphFunc(fname);
        response = "{\"ok\":true}";
        return;
    }

    response = "{\"ok\":false,\"error\":\"Unknown GPU command\"}";
}

} // namespace flow_gpu
