#pragma once

#include <cctype>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <vector>

#include "Cores/SmartFunction/StringParser.h"
#include "Functionlity/LoaderAbstract/LoaderAbstract.h"
#include "Functionlity/ManagerBase/ManagerBase.h"

using DynamicBuiltinRawFn = void(*)(const char* const* argv, int argc, char* outBuf, int outSize);

inline void bindDynamicRawFunction(ManagerBase& mb, const std::string& name, DynamicBuiltinRawFn rawFn) {
	mb.RegisterDynamic(name, [rawFn](const std::vector<std::any>& args) -> std::any {
		std::vector<std::string> strArgs;
		strArgs.reserve(args.size());
		for (const auto& a : args) strArgs.push_back(anyToString(a));
		std::vector<const char*> ptrs;
		ptrs.reserve(strArgs.size());
		for (const auto& s : strArgs) ptrs.push_back(s.c_str());
		char outBuf[1024] = {};
		rawFn(ptrs.data(), static_cast<int>(ptrs.size()), outBuf, sizeof(outBuf));
		return std::any(std::string(outBuf));
	});
}

inline std::string normalizeSimpleType(const std::string& raw) {
	std::string s = raw;
	while (!s.empty() && std::isspace(static_cast<unsigned char>(s.front()))) s.erase(s.begin());
	while (!s.empty() && std::isspace(static_cast<unsigned char>(s.back()))) s.pop_back();
	std::string lower;
	lower.reserve(s.size());
	for (unsigned char c : s) lower.push_back(static_cast<char>(std::tolower(c)));
	if (lower.rfind("const ", 0) == 0) lower = lower.substr(6);
	while (!lower.empty() && std::isspace(static_cast<unsigned char>(lower.front()))) lower.erase(lower.begin());
	while (!lower.empty() && (lower.back() == '&' || std::isspace(static_cast<unsigned char>(lower.back())))) lower.pop_back();
	return lower;
}

inline bool isBuiltinTypeSupported(const std::string& raw, bool allowVoid) {
	if (raw.empty()) return allowVoid;
	std::string lower = normalizeSimpleType(raw);
	if (lower == "void") return allowVoid;
	if (lower == "bool" || lower == "char" || lower == "signed char" || lower == "unsigned char" ||
		lower == "short" || lower == "unsigned short" || lower == "int" || lower == "unsigned int" ||
		lower == "long" || lower == "unsigned long" || lower == "long long" || lower == "unsigned long long" ||
		lower == "size_t" || lower == "float" || lower == "double" || lower == "long double" ||
		lower == "std::string" || lower == "string" || lower == "std::string_view" ||
		lower == "const char *" || lower == "const char*") {
		return true;
	}
	return false;
}

inline bool isValidBuiltinIdentifier(const std::string& name) {
	if (name.empty() || name[0] == '_') return false;
	for (unsigned char c : name) {
		if (!std::isalnum(c) && c != '_') return false;
	}
	return std::isalpha(static_cast<unsigned char>(name[0])) != 0;
}

inline std::string buildBuiltinWrapperBody(
	const FunctionData& fd,
	const std::string& wrapperName,
	const std::vector<std::string>* fallbackTypes = nullptr,
	const char* exportMacro = "FLOW_BI_EXPORT"
) {
	std::string src;
	src += "extern \"C\" " + std::string(exportMacro) + " void " + wrapperName + "(const char* const* argv, int argc, char* outBuf, int outSize) {\n";

	std::string callArgs;
	for (size_t i = 0; i < fd.Parameter.size(); ++i) {
		std::string ptype = fd.Parameter[i][0];
		if (ptype.empty() && fallbackTypes && i < fallbackTypes->size()) ptype = (*fallbackTypes)[i];
		std::string lower = normalizeSimpleType(ptype);
		std::string argExpr = "((" + std::to_string(i) + " < argc && argv[" + std::to_string(i) + "]) ? argv[" + std::to_string(i) + "] : \"\")";
		std::string varName = "a" + std::to_string(i);

		if (lower == "int" || lower == "long" || lower == "long long" || lower == "short" ||
			lower == "unsigned int" || lower == "unsigned long" || lower == "unsigned long long" ||
			lower == "unsigned short" || lower == "size_t") {
			src += "  " + ptype + " " + varName + " = static_cast<" + ptype + ">(std::strtoll(" + argExpr + ", nullptr, 10));\n";
		} else if (lower == "float") {
			src += "  float " + varName + " = std::strtof(" + argExpr + ", nullptr);\n";
		} else if (lower == "double" || lower == "long double") {
			src += "  " + ptype + " " + varName + " = static_cast<" + ptype + ">(std::strtod(" + argExpr + ", nullptr));\n";
		} else if (lower == "bool") {
			src += "  bool " + varName + " = (std::strcmp(" + argExpr + ", \"true\") == 0 || std::strcmp(" + argExpr + ", \"1\") == 0);\n";
		} else if (lower == "char" || lower == "signed char" || lower == "unsigned char") {
			src += "  char " + varName + " = " + argExpr + "[0];\n";
		} else if (lower.find("string") != std::string::npos) {
			src += "  std::string " + varName + "(" + argExpr + ");\n";
		} else {
			src += "  const char* " + varName + " = " + argExpr + ";\n";
		}
		if (i > 0) callArgs += ", ";
		callArgs += varName;
	}

	std::string retLower = normalizeSimpleType(fd.Type);
	if (retLower == "void" || retLower.empty()) {
		src += "  " + fd.Name + "(" + callArgs + ");\n";
		src += "  if (outBuf && outSize > 0) std::snprintf(outBuf, outSize, \"Done\");\n";
	} else {
		src += "  auto res = " + fd.Name + "(" + callArgs + ");\n";
		src += "  auto writeRes = [&](const auto& v) {\n";
		src += "    using R = std::decay_t<decltype(v)>;\n";
		src += "    if (!outBuf || outSize <= 0) return;\n";
		src += "    if constexpr (std::is_same_v<R, bool>) std::snprintf(outBuf, outSize, \"%s\", v ? \"true\" : \"false\");\n";
		src += "    else if constexpr (std::is_same_v<R, char>) std::snprintf(outBuf, outSize, \"%c\", v);\n";
		src += "    else if constexpr (std::is_integral_v<R>) std::snprintf(outBuf, outSize, \"%lld\", static_cast<long long>(v));\n";
		src += "    else if constexpr (std::is_floating_point_v<R>) std::snprintf(outBuf, outSize, \"%g\", static_cast<double>(v));\n";
		src += "    else if constexpr (std::is_same_v<R, std::string>) std::snprintf(outBuf, outSize, \"%s\", v.c_str());\n";
		src += "    else if constexpr (std::is_convertible_v<R, const char*>) std::snprintf(outBuf, outSize, \"%s\", v ? static_cast<const char*>(v) : \"\");\n";
		src += "    else std::snprintf(outBuf, outSize, \"Done\");\n";
		src += "  };\n";
		src += "  writeRes(res);\n";
	}
	src += "}\n";
	return src;
}
