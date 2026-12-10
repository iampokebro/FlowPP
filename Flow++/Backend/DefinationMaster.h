#pragma once

#include <atomic>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <sstream>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <vector>

#include "BuiltinMarshaller.h"
#include "CustomCodeNodeRegistry.h"
#include "WorkspaceSerializer.h"
#include "Functionlity/LoaderAbstract/LoaderAbstract.h"
#include "Functionlity/FlyCompiler/flyCompiler.hpp"
#include "PlatformLogs.h"

extern FlyCompiler FC;
extern std::string DllFolder;

inline std::unordered_map<std::string, std::string(*)(const std::vector<std::string>&)>& getDynamicBuiltinCache() {
	static std::unordered_map<std::string, std::string(*)(const std::vector<std::string>&)> cache;
	return cache;
}

inline std::unordered_map<std::string, DynamicBuiltinRawFn>& getDynamicBuiltinRawCache() {
	static std::unordered_map<std::string, DynamicBuiltinRawFn> cache;
	return cache;
}

inline std::unordered_set<std::string>& getRegisteredHeaderBuiltinNames() {
	static std::unordered_set<std::string> names;
	return names;
}

inline std::unordered_map<std::string, std::vector<std::string>>& getRegisteredByHeaderMap() {
	static std::unordered_map<std::string, std::vector<std::string>> byHeader;
	return byHeader;
}

inline const std::unordered_set<std::string>& getCoreBuiltinNames() {
	static const std::unordered_set<std::string> kCoreBuiltins = {
		"Addition", "Substract", "Multiply", "Divide", "Print"
	};
	return kCoreBuiltins;
}

inline bool isKnownUnlinkedBuiltinName(const std::string& name) {
	static const std::unordered_set<std::string> kSkip = {
		"j0", "j1", "jn", "y0", "y1", "yn",
		"assoc_laguerre", "assoc_laguerref", "assoc_laguerrel",
		"assoc_legendre", "assoc_legendref", "assoc_legendrel",
		"beta", "betaf", "betal",
		"comp_ellint_1", "comp_ellint_1f", "comp_ellint_1l",
		"comp_ellint_2", "comp_ellint_2f", "comp_ellint_2l",
		"comp_ellint_3", "comp_ellint_3f", "comp_ellint_3l",
		"cyl_bessel_i", "cyl_bessel_if", "cyl_bessel_il",
		"cyl_bessel_j", "cyl_bessel_jf", "cyl_bessel_jl",
		"cyl_bessel_k", "cyl_bessel_kf", "cyl_bessel_kl",
		"cyl_neumann", "cyl_neumannf", "cyl_neumannl",
		"ellint_1", "ellint_1f", "ellint_1l",
		"ellint_2", "ellint_2f", "ellint_2l",
		"ellint_3", "ellint_3f", "ellint_3l",
		"expint", "expintf", "expintl",
		"hermite", "hermitef", "hermitel",
		"laguerre", "laguerref", "laguerrel",
		"legendre", "legendref", "legendrel",
		"riemann_zeta", "riemann_zetaf", "riemann_zetal",
		"sph_bessel", "sph_besself", "sph_bessell",
		"sph_legendre", "sph_legendref", "sph_legendrel",
		"sph_neumann", "sph_neumannf", "sph_neumannl"
	};
	return kSkip.find(name) != kSkip.end();
}

inline std::string buildBuiltinPreamble(const LoaderAbstract& LA) {
	std::string src;
	const std::vector<std::string>& hdrs = !LA.ActiveHeaderIncludes.empty() ? LA.ActiveHeaderIncludes : LA.ActiveHeaderFiles;
	for (const auto& hdr : hdrs) {
		if (!hdr.empty() && (hdr.front() == '<' || hdr.front() == '"')) {
			src += "#include " + hdr + "\n";
		} else {
			src += "#include \"" + hdr + "\"\n";
		}
	}
	src += "#include <cstdlib>\n#include <cstdio>\n#include <cstring>\n#include <string>\n#include <type_traits>\nusing namespace std;\n";
	src += "#if defined(_WIN32)\n#define FLOW_BI_EXPORT __declspec(dllexport)\n#else\n#define FLOW_BI_EXPORT __attribute__((visibility(\"default\")))\n#endif\n";
	return src;
}

inline std::vector<const FunctionData*> collectEligibleBuiltinCandidates(
	const LoaderAbstract& LA,
	const std::string& filterHeaderKey = ""
) {
	const auto& core = getCoreBuiltinNames();
	std::vector<const FunctionData*> candidates;
	std::unordered_set<std::string> seenNames;
	for (const auto& fd : LA.ParsedFunctions) {
		if (core.find(fd.Name) != core.end()) continue;
		if (isKnownUnlinkedBuiltinName(fd.Name)) continue;
		if (!LA.ActiveHeaderKeys.empty() && LA.ActiveHeaderKeys.find(fd.HeaderKey) == LA.ActiveHeaderKeys.end()) {
			continue;
		}
		if (!filterHeaderKey.empty() && fd.HeaderKey != filterHeaderKey) {
			continue;
		}
		if (!isValidBuiltinIdentifier(fd.Name)) continue;
		if (!isBuiltinTypeSupported(fd.Type, true)) continue;
		bool allParamsOk = true;
		for (const auto& p : fd.Parameter) {
			if (!isBuiltinTypeSupported(p[0], false)) {
				allParamsOk = false;
				break;
			}
		}
		if (!allParamsOk) continue;
		if (seenNames.insert(fd.Name).second) {
			candidates.push_back(&fd);
		}
	}
	return candidates;
}

inline void unregisterDynamicBuiltinsForHeader(HandlerMasterFunction& HMF, const std::string& headerKey = "") {
	const auto& core = getCoreBuiltinNames();
	if (HMF.Handler.find("Global") == HMF.Handler.end()) {
		HMF.addHandler("Global");
	}
	ManagerBase& globalMB = HMF.Handler["Global"];
	auto& prevNames = getRegisteredHeaderBuiltinNames();
	auto& byHeader = getRegisteredByHeaderMap();
	auto& rawCache = getDynamicBuiltinRawCache();

	if (headerKey.empty()) {
		for (const auto& oldName : prevNames) {
			if (core.find(oldName) == core.end()) {
				globalMB.Unregister(oldName);
				rawCache.erase(oldName);
			}
		}
		prevNames.clear();
		byHeader.clear();
		return;
	}

	auto it = byHeader.find(headerKey);
	if (it != byHeader.end()) {
		for (const auto& fnName : it->second) {
			if (core.find(fnName) == core.end()) {
				globalMB.Unregister(fnName);
				rawCache.erase(fnName);
				prevNames.erase(fnName);
			}
		}
		byHeader.erase(it);
	}
}

inline size_t registerBuiltinCandidatesSlice(
	HandlerMasterFunction& HMF,
	const LoaderAbstract& LA,
	const std::vector<const FunctionData*>& candidates,
	size_t startIdx,
	size_t count
) {
	if (candidates.empty() || startIdx >= candidates.size()) return 0;
	if (HMF.Handler.find("Global") == HMF.Handler.end()) {
		HMF.addHandler("Global");
	}
	ManagerBase& globalMB = HMF.Handler["Global"];
	auto& prevNames = getRegisteredHeaderBuiltinNames();
	auto& byHeader = getRegisteredByHeaderMap();
	auto& rawCache = getDynamicBuiltinRawCache();

	const std::string preamble = buildBuiltinPreamble(LA);
	size_t endIdx = std::min(candidates.size(), startIdx + count);
	size_t registeredCount = 0;
	static std::atomic<size_t> s_unitSeq{ 0 };

	auto bindFunction = [&](const FunctionData* fd, DynamicBuiltinRawFn rawFn) {
		const std::string& name = fd->Name;
		rawCache[name] = rawFn;
		bindDynamicRawFunction(globalMB, name, rawFn);
		prevNames.insert(name);
		if (!fd->HeaderKey.empty()) {
			byHeader[fd->HeaderKey].push_back(name);
		}
		++registeredCount;
	};

	auto compileRange = [&](auto& self, size_t lo, size_t hi) -> void {
		if (lo >= hi) return;
		std::string src = preamble;
		std::vector<std::string> syms;
		syms.reserve(hi - lo);
		for (size_t i = lo; i < hi; ++i) {
			std::string sym = "__flow_bi_" + std::to_string(i);
			syms.push_back(sym);
			src += buildBuiltinWrapperBody(*candidates[i], sym);
		}
		std::vector<void*> addrs;
		std::string unitId = "bi_master_" + std::to_string(++s_unitSeq);
		if (FC.compileUnitAndLookupMany(unitId, src, syms, addrs)) {
			for (size_t k = 0; k < syms.size() && k < addrs.size(); ++k) {
				if (addrs[k]) {
					bindFunction(candidates[lo + k], reinterpret_cast<DynamicBuiltinRawFn>(addrs[k]));
				}
			}
			return;
		}
		if (hi - lo > 1) {
			size_t mid = lo + (hi - lo) / 2;
			self(self, lo, mid);
			self(self, mid, hi);
		}
	};

	const size_t kChunkSize = 32;
	for (size_t start = startIdx; start < endIdx; start += kChunkSize) {
		size_t end = std::min(endIdx, start + kChunkSize);
		compileRange(compileRange, start, end);
	}
	return registeredCount;
}

inline size_t registerBuiltinHeadersToGlobal(HandlerMasterFunction& HMF, const LoaderAbstract& LA) {
	unregisterDynamicBuiltinsForHeader(HMF, "");
	std::vector<const FunctionData*> candidates = collectEligibleBuiltinCandidates(LA);
	if (candidates.empty()) return 0;

	const std::string preamble = buildBuiltinPreamble(LA);
	if (!DllFolder.empty()) {
		std::error_code ec;
		std::filesystem::create_directories(DllFolder, ec);
		std::ofstream outCpp((std::filesystem::path(DllFolder) / "BuiltinsMaster.cpp").string(), std::ios::trunc);
		if (outCpp.is_open()) {
			outCpp << preamble;
			for (size_t i = 0; i < candidates.size(); ++i) {
				outCpp << buildBuiltinWrapperBody(*candidates[i], "__flow_bi_" + std::to_string(i));
			}
		}
	}
	return registerBuiltinCandidatesSlice(HMF, LA, candidates, 0, candidates.size());
}

inline std::string executeDynamicBuiltin(
	const std::string& FName,
	const std::vector<std::string>& rawArgs,
	const std::vector<std::string>& reqTypes,
	LoaderAbstract& LA,
	HandlerMasterFunction* HMF = nullptr,
	const std::string& astSaveFile = ""
) {
	auto& rawCache = getDynamicBuiltinRawCache();
	auto it = rawCache.find(FName);
	if (it == rawCache.end()) {
		const FunctionData* foundFD = nullptr;
		for (const auto& fd : LA.ParsedFunctions) {
			if (fd.Name == FName) {
				foundFD = &fd;
				break;
			}
		}
		if (!foundFD) return "";

		const std::string wrapperName = "__flow_bi_" + FName;
		std::string src = buildBuiltinPreamble(LA) + buildBuiltinWrapperBody(*foundFD, wrapperName, &reqTypes);

		void* sym = FC.compileRawSymbol(wrapperName, src, wrapperName);
		if (!sym) {
			return "JIT Builtin Compile Error: " + FC.getLastError();
		}
		auto rawFn = reinterpret_cast<DynamicBuiltinRawFn>(sym);
		it = rawCache.emplace(FName, rawFn).first;

		if (HMF != nullptr) {
			if (HMF->Handler.find("Global") == HMF->Handler.end()) {
				HMF->addHandler("Global");
			}
			bindDynamicRawFunction(HMF->Handler["Global"], FName, rawFn);
			getRegisteredHeaderBuiltinNames().insert(FName);
			if (!foundFD->HeaderKey.empty()) {
				getRegisteredByHeaderMap()[foundFD->HeaderKey].push_back(FName);
			}
		}
		LA.markFunctionLoaded(FName, astSaveFile, true);
	}

	std::vector<const char*> cArgs;
	cArgs.reserve(rawArgs.size());
	for (const auto& s : rawArgs) cArgs.push_back(s.c_str());
	char outBuf[1024] = {};
	it->second(cArgs.data(), static_cast<int>(cArgs.size()), outBuf, sizeof(outBuf));
	return std::string(outBuf);
}

inline bool isValidSpacePointer(const HandlerMasterVar& HMV, uintptr_t addr) {
	if (addr == 0) return false;
	const auto* target = reinterpret_cast<const ManagerVariable*>(addr);
	return HMV.containsPtr(target);
}

/// querry = "Call=Func&para={1, 2, 3}&type={int, float, int}&FName=Addition"
inline std::string decodeQueryField(std::string value) {
	if (value.empty()) return value;
	value = CefURIDecode(value, true, static_cast<cef_uri_unescape_rule_t>(
		UU_NORMAL | UU_SPACES |
		UU_URL_SPECIAL_CHARS_EXCEPT_PATH_SEPARATORS |
		UU_PATH_SEPARATORS
	)).ToString();
	Replace(value, "%0A", "\n");
	return value;
}

inline uint16_t parseScopeInt(const std::string& raw, uint16_t defaultVal = 1) {
	std::string t = trim(raw);
	if (t.empty()) return defaultVal;
	try {
		int v = std::stoi(t);
		return static_cast<uint16_t>(v < 0 ? 0 : v);
	} catch (...) {
		return defaultVal;
	}
}

inline unsigned long invokeSehThunk(void(*fn)(void*), void* ctx) {
#if defined(_WIN32)
	__try {
		fn(ctx);
		return 0;
	} __except (EXCEPTION_EXECUTE_HANDLER) {
		return GetExceptionCode();
	}
#else
	fn(ctx);
	return 0;
#endif
}

inline std::string formatSehTrapMessage(unsigned long code) {
	std::ostringstream oss;
	oss << "Runtime Trap (0x" << std::hex << std::uppercase << code << "): execution halted safely";
	return oss.str();
}

inline void defFunc(std::string& querry, std::string& respone, HandlerMasterFunction& HMF, LoaderAbstract* LA = nullptr, const std::string& astSaveFile = "") {

	querry = CefURIDecode(querry, true, static_cast<cef_uri_unescape_rule_t>(
		UU_NORMAL | UU_SPACES |
		UU_URL_SPECIAL_CHARS_EXCEPT_PATH_SEPARATORS |
		UU_PATH_SEPARATORS
		)).ToString();

	std::string FName = ExtractPhrase(querry, "FName=");
	std::string Space = ExtractPhrase(querry, "Space=");
	std::string CodeNode = trim(urlDecodeSimple(ExtractPhrase(querry, "CodeNode=")));

	auto execHandlerWithSeh = [&](ManagerBase& mb, const std::string& lookupName) {
		struct CallCtx {
			ManagerBase* mb;
			const std::string* fn;
			std::vector<std::any> params;
			std::string result;
		} ctx{ &mb, &lookupName, ExtractPara(querry), "" };
		unsigned long trap = invokeSehThunk([](void* p) {
			auto* c = static_cast<CallCtx*>(p);
			c->result = anyToString(c->mb->Execute(*c->fn, c->params));
		}, &ctx);
		if (trap != 0) {
			respone = formatSehTrapMessage(trap);
			std::cerr << respone << "\n";
		} else {
			respone = std::move(ctx.result);
		}
	};

	if (Space == "Custom") {
		auto customIt = HMF.Handler.find("Custom");
		if (customIt != HMF.Handler.end()) {
			if (!CodeNode.empty() && customIt->second.contains(CodeNode + "::" + FName)) {
				execHandlerWithSeh(customIt->second, CodeNode + "::" + FName);
				return;
			}
			if (customIt->second.contains(FName)) {
				execHandlerWithSeh(customIt->second, FName);
				return;
			}
		}
		respone = "Custom function not found: " + FName;
		return;
	}

	auto it = HMF.Handler.find("Global");
	if (it != HMF.Handler.end() && it->second.contains(FName)) {
		execHandlerWithSeh(it->second, FName);
		return;
	}

	if (Space.empty()) {
		auto customIt = HMF.Handler.find("Custom");
		if (customIt != HMF.Handler.end() && customIt->second.contains(FName)) {
			execHandlerWithSeh(customIt->second, FName);
			return;
		}
	}

	if (LA) {
		std::vector<std::string> rawArgs = splitComma(ExtractBlockValue(querry, "para"));
		std::vector<std::string> reqTypes = splitComma(ExtractBlockValue(querry, "type"));
		std::string dynRes = executeDynamicBuiltin(FName, rawArgs, reqTypes, *LA, &HMF, astSaveFile);
		if (!dynRes.empty()) {
			respone = dynRes;
			return;
		}
	}
	respone = "Function not found: " + FName;
}
/// "Call=iFunc&FName=Name&FGroup=NULL&RType=int&Scope=1&Priority=...&Import=...&Code=..."
inline void initSFunc(std::string& querry, std::string& respone, HandlerSmartFunction& HSF, HandlerMasterFunction& HMF) {
	std::string FuncName = ExtractPhrase(querry, "FName=");
	std::string FuncGroup = ExtractPhrase(querry, "FGroup=");
	std::string retType = ExtractPhrase(querry, "RType=");
	uint16_t scopeId = parseScopeInt(ExtractPhrase(querry, "Scope="), 1);
	std::string priority = decodeQueryField(ExtractPhrase(querry, "Priority="));
	std::string Imports = decodeQueryField(ExtractPhrase(querry, "Import="));
	std::string Code = decodeQueryField(ExtractPhrase(querry, "Code="));

	const bool alreadyExists = HSF.Handler.find(FuncName) != HSF.Handler.end();
	if (HSF.addFunction(FuncName, FuncGroup, retType, Imports, Code, HMF.getHandlerRef("FUNCTION"), scopeId, priority)) {
		respone = alreadyExists ? "Updated" : "Successful";
	}
	else {
		const std::string& err = !HSF.lastError.empty() ? HSF.lastError : FC.getLastError();
		respone = err.empty() ? "Unable To Register Function" : ("Compile Error:\n" + err);
	}
}

/// "Call=sFunc&FName=Name&LAdress=uintptr_t&Scope=1&Priority=..."
inline void exeSFunc(
	std::string& querry,
	std::string& respone,
	HandlerSmartFunction& HSF,
	HandlerMasterFunction& HMF,
	HandlerMasterVar& HMV
) {
	std::string FuncName = ExtractPhrase(querry, "FName=");
	std::string ld = ExtractPhrase(querry, "LAdress=");
	std::string scopeRaw = ExtractPhrase(querry, "Scope=");
	std::string varPrioRaw = decodeQueryField(ExtractPhrase(querry, "VarPriority="));
	std::string prioRaw = decodeQueryField(ExtractPhrase(querry, "Priority="));
	const std::string& effVarPrio = varPrioRaw.empty() ? prioRaw : varPrioRaw;
	int runtimeScope = scopeRaw.empty() ? -1 : static_cast<int>(parseScopeInt(scopeRaw, 1));

	if (FuncName.empty() || ld.empty()) {
		respone = "Missing FName or LAdress";
		return;
	}

	uintptr_t LAdress = 0;
	try {
		LAdress = static_cast<uintptr_t>(std::stoull(ld));
	}
	catch (...) {
		respone = "Invalid LAdress";
		return;
	}

	if (!isValidSpacePointer(HMV, LAdress)) {
		respone = "Stale or Invalid LAdress";
		return;
	}

	if (HSF.Handler.find(FuncName) == HSF.Handler.end()) {
		auto customIt = HMF.Handler.find("Custom");
		if (customIt != HMF.Handler.end() && customIt->second.contains(FuncName)) {
			// Respect caller scopeId visibility when calling Custom Code Node functions via sFunc
			uint16_t callerScope = (runtimeScope >= 0)
				? static_cast<uint16_t>(runtimeScope)
				: reinterpret_cast<ManagerVariable*>(LAdress)->scopeId;
			CustomFuncEntry picked;
			std::string detail;
			std::unordered_map<std::string, CustomCodeNodeModule> modSnap;
			{
				auto& mgr = getCustomCodeNodeManager();
				std::lock_guard<std::mutex> lock(mgr.mtx);
				modSnap = mgr.modulesByNode;
			}
			BangResolveStatus st = resolveCustomFuncByScopeAndPriority(
				modSnap, "", FuncName, callerScope, splitPriorityTokens(prioRaw), picked, detail
			);
			if (st == BangResolveStatus::HiddenScope || st == BangResolveStatus::Ambiguous) {
				respone = detail;
				return;
			}
			const std::string key = (!picked.codeNode.empty() && customIt->second.contains(picked.codeNode + "::" + FuncName))
				? (picked.codeNode + "::" + FuncName)
				: FuncName;
			struct CustomCtx {
				ManagerBase* mb;
				const std::string* fn;
				std::string res;
			} cctx{ &customIt->second, &key, "" };
			unsigned long trap = invokeSehThunk([](void* p) {
				auto* c = static_cast<CustomCtx*>(p);
				c->res = anyToString(c->mb->Execute(*c->fn, {}));
			}, &cctx);
			respone = (trap != 0) ? formatSehTrapMessage(trap) : cctx.res;
			return;
		}
	}

	struct SFuncCtx {
		HandlerSmartFunction* hsf;
		std::string* fname;
		uintptr_t addr;
		ManagerBase* mb;
		HandlerMasterVar* hmv;
		std::string* out;
		const std::string* prio;
		int scope;
	} ctx{ &HSF, &FuncName, LAdress, &HMF.getHandlerRef("FUNCTION"), &HMV, &respone, &effVarPrio, runtimeScope };

	unsigned long trap = invokeSehThunk([](void* p) {
		auto* c = static_cast<SFuncCtx*>(p);
		c->hsf->exeFunction(*c->fname, c->addr, *c->mb, *c->hmv, *c->out, *c->prio, c->scope);
	}, &ctx);
	if (trap != 0) {
		respone = formatSehTrapMessage(trap);
		std::cerr << respone << "\n";
	}
}

inline std::string escapeJsonStr(const std::string& s) {
	std::string out;
	out.reserve(s.size() + 8);
	for (char c : s) {
		switch (c) {
		case '"':  out += "\\\""; break;
		case '\\': out += "\\\\"; break;
		case '\n': out += "\\n"; break;
		case '\r': out += "\\r"; break;
		case '\t': out += "\\t"; break;
		default:   out += c; break;
		}
	}
	return out;
}

///"Call=lSFunc" -> JSON list of registered SmartFunctions
inline void listSFuncs(std::string& response, const HandlerSmartFunction& HSF) {
	std::string json = "[";
	bool first = true;
	for (const auto& [name, fn] : HSF.Handler) {
		if (!first) json += ",";
		first = false;
		json += "{\"Name\":\"" + escapeJsonStr(fn.FuncName) +
			"\",\"Group\":\"" + escapeJsonStr(fn.FuncGroup) +
			"\",\"Type\":\"" + escapeJsonStr(fn.retType) +
			"\",\"ScopeId\":" + std::to_string(fn.scopeId) +
			",\"Priority\":\"" + escapeJsonStr(fn.Priority) +
			"\",\"Import\":\"" + escapeJsonStr(fn.Imports) + "\"}";
	}
	json += "]";
	response = std::move(json);
}

inline std::string formatVarValue(const Var& v) {
	switch (v.type) {
	case static_cast<uint8_t>(VarIds::Int):    return std::to_string(v.Int);
	case static_cast<uint8_t>(VarIds::Float):  return std::to_string(v.Float);
	case static_cast<uint8_t>(VarIds::Double): return std::to_string(v.Double);
	case static_cast<uint8_t>(VarIds::Char):   return std::string(1, v.Char);
	case static_cast<uint8_t>(VarIds::Bool):   return v.Bool ? "true" : "false";
	case static_cast<uint8_t>(VarIds::String): return v.String ? v.String : "";
	default: return "";
	}
}

inline std::string varTypeLower(uint8_t type) {
	switch (type) {
	case static_cast<uint8_t>(VarIds::Int):    return "int";
	case static_cast<uint8_t>(VarIds::Float):  return "float";
	case static_cast<uint8_t>(VarIds::Double): return "double";
	case static_cast<uint8_t>(VarIds::Char):   return "char";
	case static_cast<uint8_t>(VarIds::String): return "string";
	case static_cast<uint8_t>(VarIds::Bool):   return "bool";
	default: return "int";
	}
}

inline std::string spaceVarsToJson(const ManagerVariable& space) {
	std::lock_guard<std::recursive_mutex> lk(space.mtx);
	std::string json = "[";
	bool first = true;
	for (const auto& [vname, v] : space.Handler) {
		if (!first) json += ",";
		first = false;
		json += "{\"Name\":\"" + escapeJsonStr(vname) +
			"\",\"Type\":\"" + varTypeLower(v.type) +
			"\",\"Value\":\"" + escapeJsonStr(formatVarValue(v)) +
			"\",\"Locked\":" + (v.constant ? "true" : "false") + "}";
	}
	json += "]";
	return json;
}

inline void listVarSpaces(std::string& response, const HandlerMasterVar& HMV) {
	std::string json = "[";
	bool first = true;
	for (const auto& [sname, spacePtr] : HMV.Handler) {
		if (!spacePtr) continue;
		if (!first) json += ",";
		first = false;
		json += "{\"Name\":\"" + escapeJsonStr(sname) +
			"\",\"Address\":\"" + std::to_string(reinterpret_cast<uintptr_t>(spacePtr.get())) +
			"\",\"Global\":" + (sname == "Global" ? "true" : "false") +
			",\"ScopeId\":" + std::to_string(spacePtr->scopeId) +
			",\"Variables\":" + spaceVarsToJson(*spacePtr) + "}";
	}
	json += "]";
	response = std::move(json);
}

inline bool assignVarFromString(ManagerVariable& space, const std::string& vname, uint8_t type, const std::string& val, std::string& errOut) {
	try {
		if (type == static_cast<uint8_t>(VarIds::Int))         space.setVar(vname, val.empty() ? 0 : std::stoi(val));
		else if (type == static_cast<uint8_t>(VarIds::Float))  space.setVar(vname, val.empty() ? 0.0f : std::stof(val));
		else if (type == static_cast<uint8_t>(VarIds::Double)) space.setVar(vname, val.empty() ? 0.0 : std::stod(val));
		else if (type == static_cast<uint8_t>(VarIds::Char))   space.setVar(vname, val.empty() ? '\0' : val[0]);
		else if (type == static_cast<uint8_t>(VarIds::String)) space.setVar(vname, val.c_str());
		else if (type == static_cast<uint8_t>(VarIds::Bool))   space.setVar(vname, parseBool(val));
		return true;
	}
	catch (const std::exception& e) {
		errOut = std::string("Invalid value: ") + e.what();
		return false;
	}
}

///Call=lSpace&SName=Local1&CMD=C;
//CMD = C create
//CMD = D delte
//CMD = R reset
//CMD = P pointer in uint_t
//CMD = L list all spaces + vars as JSON
inline void LocalSpace(std::string& querry, std::string& response, HandlerMasterVar& HMV) {
	std::string cmd = ExtractPhrase(querry, "CMD=");
	std::string sname = urlDecodeSimple(ExtractPhrase(querry, "SName="));

	if (cmd == "C") {
		auto it = HMV.Handler.find(sname);
		if (it != HMV.Handler.end()) {
			response = "Local Space Already Exisit : " + sname;
			return;
		}
		uint16_t sid = parseScopeInt(ExtractPhrase(querry, "Scope="), 1);
		HMV.addHandler(sname, sid);
	}
	else if (cmd == "S") {
		auto it = HMV.Handler.find(sname);
		if (it == HMV.Handler.end() || !it->second) {
			response = "fail";
			return;
		}
		if (sname != "Global") {
			it->second->scopeId = parseScopeInt(ExtractPhrase(querry, "Scope="), it->second->scopeId);
		} else {
			it->second->scopeId = 0;
		}
	}
	else if (cmd == "D") {
		auto it = HMV.Handler.find(sname);
		if (it == HMV.Handler.end()) return;
		HMV.Handler.erase(sname);
	}
	else if (cmd == "R") {
		auto it = HMV.Handler.find(sname);
		if (it == HMV.Handler.end()) {
			return;
		}
		if (it->second) {
			it->second->clear();
		}
	}
	else if (cmd == "P") {
		auto it = HMV.Handler.find(sname);
		if (it == HMV.Handler.end() || !it->second) {
			response = "fail";
			return;
		}

		response = std::to_string(reinterpret_cast<uintptr_t>(it->second.get()));
	}
	else if (cmd == "L") {
		listVarSpaces(response, HMV);
		return;
	}

	if (response.empty()) response = "Successful";
}

///Call=lvSpace&SName=Local1&VName=Var1&CMD=C&Type=int&Val=4
inline void LVarSpace(std::string& querry, std::string& response, HandlerMasterVar& HMV) {
	std::string sname = urlDecodeSimple(ExtractPhrase(querry, "SName="));
	if (sname.empty()) sname = "Global";
	std::string vname = urlDecodeSimple(ExtractPhrase(querry, "VName="));
	std::string cmd = ExtractPhrase(querry, "CMD=");

	auto it = HMV.Handler.find(sname);
	if (it == HMV.Handler.end() || !it->second) {
		response = "No Space Exisit " + sname;
		return;
	}
	auto &space = *it->second;

	if (cmd == "L") {
		response = spaceVarsToJson(space);
		return;
	}
	else if (cmd == "C") {
		if (vname.empty()) {
			response = "Missing VName";
			return;
		}
		std::string type = urlDecodeSimple(ExtractPhrase(querry, "Type="));
		std::string val = urlDecodeSimple(ExtractPhrase(querry, "Val="));
		std::string upsert = ExtractPhrase(querry, "Upsert=");

		auto ct = space.Handler.find(vname);
		if (ct != space.Handler.end()) {
			if (upsert != "1" && upsert != "true") {
				response = "Variable Already Exists: " + vname;
				return;
			}
			if (ct->second.constant) {
				response = "Locked: $" + vname;
				return;
			}
			if (!type.empty()) {
				uint8_t nextType = getTypeCode(type);
				if (nextType != 0 && ct->second.type != nextType) {
					ct->second = Var{};
					ct->second.type = nextType;
				}
			}
			std::string err;
			if (!assignVarFromString(space, vname, ct->second.type, val, err)) {
				response = err;
				return;
			}
			response = "Updated";
			return;
		}

		space.createVar(vname, type, false);
		if (!val.empty()) {
			std::string err;
			if (!assignVarFromString(space, vname, getTypeCode(type), val, err)) {
				response = err;
				return;
			}
		}
	}
	else if (cmd == "D") {
		auto ct = space.Handler.find(vname);
		if (ct == space.Handler.end()) {
			response = "Variable Not Found: " + vname;
			return;
		}
		if (ct->second.constant) {
			response = "Locked: $" + vname;
			return;
		}
		space.delVar(vname);
	}
	else if (cmd == "G") {
		auto ct = space.Handler.find(vname);
		if (ct == space.Handler.end()) {
			response = "Variable Not Found: " + vname;
			return;
		}

		response = formatVarValue(ct->second);
		return;
	}
	else if (cmd == "K") {
		std::lock_guard<std::recursive_mutex> lk(space.mtx);
		auto ct = space.Handler.find(vname);
		if (ct == space.Handler.end()) {
			response = "Variable Not Found: " + vname;
			return;
		}
		std::string lockStr = ExtractPhrase(querry, "Locked=");
		bool locked = (lockStr == "1" || lockStr == "true");
		ct->second.constant = locked;
	}
	else if (cmd == "S") {
		auto ct = space.Handler.find(vname);
		if (ct == space.Handler.end()) {
			response = "Variable Not Found: " + vname;
			return;
		}
		if (ct->second.constant) {
			response = "Locked: $" + vname;
			return;
		}

		std::string val = urlDecodeSimple(ExtractPhrase(querry, "Val="));
		std::string err;
		if (!assignVarFromString(space, vname, ct->second.type, val, err)) {
			response = err;
			return;
		}
	}

	response = "Successful";
}

inline std::vector<std::string> splitDelimited(const std::string& raw, char delim = '|') {
	std::vector<std::string> items;
	size_t pos = 0;
	while (pos <= raw.size()) {
		size_t next = raw.find(delim, pos);
		std::string part = trim((next == std::string::npos) ? raw.substr(pos) : raw.substr(pos, next - pos));
		if (!part.empty()) items.push_back(part);
		if (next == std::string::npos) break;
		pos = next + 1;
	}
	return items;
}

/// Call=proj&CMD=setConfig|setIncGroup|delIncGroup|setBuiltinLibs|scanDir
inline void handleProjectCommand(
	std::string& querry,
	std::string& response,
	HandlerSmartFunction& HSF,
	LoaderAbstract& LA,
	const std::vector<std::string>& baseFiles,
	const std::string& astSaveFile,
	HandlerMasterFunction* HMF = nullptr
) {
	std::string cmd = urlDecodeSimple(ExtractPhrase(querry, "CMD="));
	if (cmd == "getAST") {
		response = LA.buildAstJson();
		return;
	}
	if (cmd == "setConfig") {
		std::string incRaw = urlDecodeSimple(ExtractPhrase(querry, "Includes="));
		std::string libsRaw = urlDecodeSimple(ExtractPhrase(querry, "Libs="));
		std::string projDir = urlDecodeSimple(ExtractPhrase(querry, "ProjDir="));
		std::string entire = ExtractPhrase(querry, "EntireProj=");
		HSF.GlobalIncludes = splitDelimited(incRaw, '|');
		HSF.LibraryFiles = splitDelimited(libsRaw, '|');
		HSF.ProjectDir = trim(projDir);
		HSF.IncludeEntireProject = (entire == "1" || entire == "true");
		HSF.syncCompilerIncludeDirs();
		response = "Successful";
		return;
	}
	if (cmd == "scanDir") {
		namespace fs = std::filesystem;
		std::string dirPath = trim(urlDecodeSimple(ExtractPhrase(querry, "Dir=")));
		std::vector<std::string> headers;
		std::vector<std::string> libs;
		std::error_code ec;

		if (!dirPath.empty() && fs::is_directory(dirPath, ec)) {
			auto shouldSkipDir = [](const std::string& name) {
				return name == ".git" || name == ".vs" || name == "node_modules" ||
					name == "LLVM_DIR" || name == "CEF_ROOT" || name == "x64" || name == "Debug" || name == "Release";
			};
			for (auto it = fs::recursive_directory_iterator(dirPath, fs::directory_options::skip_permission_denied, ec);
				 it != fs::recursive_directory_iterator(); it.increment(ec)) {
				if (ec) { ec.clear(); continue; }
				if (it->is_directory(ec)) {
					if (shouldSkipDir(it->path().filename().string())) {
						it.disable_recursion_pending();
					}
					continue;
				}
				if (!it->is_regular_file(ec)) continue;
				std::string ext = LoaderAbstract::toLowerCopy(it->path().extension().string());
				std::string pStr = it->path().generic_string();
				if (ext == ".h" || ext == ".hpp" || ext == ".hxx" || ext == ".hh") {
					headers.push_back(pStr);
				} else if (ext == ".a" || ext == ".lib" || ext == ".dll" || ext == ".so") {
					libs.push_back(pStr);
				}
			}
		}

		std::string json = "{\"dir\":\"" + escapeJsonStr(dirPath) + "\",\"headers\":[";
		for (size_t i = 0; i < headers.size(); ++i) {
			if (i > 0) json += ",";
			json += "\"" + escapeJsonStr(headers[i]) + "\"";
		}
		json += "],\"libs\":[";
		for (size_t i = 0; i < libs.size(); ++i) {
			if (i > 0) json += ",";
			json += "\"" + escapeJsonStr(libs[i]) + "\"";
		}
		json += "]}";
		response = std::move(json);
		return;
	}
	if (cmd == "setIncGroup") {
		std::string name = trim(urlDecodeSimple(ExtractPhrase(querry, "Name=")));
		if (!name.empty() && name.front() == '$') name = name.substr(1);
		std::string libsRaw = urlDecodeSimple(ExtractPhrase(querry, "Libs="));
		if (name.empty()) {
			response = "Missing group name";
			return;
		}
		HSF.IncludeGroups[name] = splitIncludeTokens(libsRaw);
		response = "Successful";
		return;
	}
	if (cmd == "delIncGroup") {
		std::string name = trim(urlDecodeSimple(ExtractPhrase(querry, "Name=")));
		if (!name.empty() && name.front() == '$') name = name.substr(1);
		HSF.IncludeGroups.erase(name);
		response = "Successful";
		return;
	}
	if (cmd == "parseBuiltinLibsAST") {
		std::string filesRaw = urlDecodeSimple(ExtractPhrase(querry, "Files="));
		std::string libsRaw = urlDecodeSimple(ExtractPhrase(querry, "Libs="));
		std::string projDir = trim(urlDecodeSimple(ExtractPhrase(querry, "ProjDir=")));
		bool forceReload = (ExtractPhrase(querry, "Reload=") == "1");

		std::vector<std::string> allFiles;
		for (const auto& bf : baseFiles) {
			allFiles.push_back("local:" + bf);
		}
		for (const auto& f : splitDelimited(filesRaw, '|')) {
			allFiles.push_back(f);
		}

		std::vector<std::string> linkLibs = splitDelimited(libsRaw, '|');
		if (!linkLibs.empty()) {
			HSF.LibraryFiles = linkLibs;
			FC.setLibraryFiles(linkLibs);
		}

		LA.ExtraIncludeDirs.clear();
		if (!projDir.empty()) LA.ExtraIncludeDirs.push_back(projDir);
		if (forceReload && HMF != nullptr) {
			unregisterDynamicBuiltinsForHeader(*HMF, "");
			getDynamicBuiltinRawCache().clear();
		}
		LA.parseHeaderFiles(allFiles, astSaveFile, forceReload);
		auto eligible = collectEligibleBuiltinCandidates(LA);
		std::string parsedKeysJson = "[";
		bool firstKey = true;
		for (const auto& pk : LA.ParsedHeaderKeys) {
			if (!firstKey) parsedKeysJson += ",";
			firstKey = false;
			parsedKeysJson += "\"" + escapeJsonStr(pk) + "\"";
		}
		parsedKeysJson += "]";
		response = "{\"ok\":true,\"parsed\":" + std::to_string(LA.ParsedFunctions.size()) +
			",\"eligible\":" + std::to_string(eligible.size()) +
			",\"parsedKeys\":" + parsedKeysJson +
			",\"ast\":" + LA.buildAstJson() + "}";
		return;
	}
	if (cmd == "registerBuiltinStep") {
		size_t startIdx = 0;
		size_t count = 8;
		std::string sStr = ExtractPhrase(querry, "Start=");
		std::string cStr = ExtractPhrase(querry, "Count=");
		std::string hKey = urlDecodeSimple(ExtractPhrase(querry, "HeaderKey="));
		if (!sStr.empty()) { try { startIdx = std::stoull(sStr); } catch (...) {} }
		if (!cStr.empty()) { try { count = std::max<size_t>(1, std::min<size_t>(32, std::stoull(cStr))); } catch (...) {} }

		if (HMF == nullptr) {
			response = "{\"ok\":false,\"done\":true}";
			return;
		}
		auto candidates = collectEligibleBuiltinCandidates(LA, hKey);
		size_t regNow = registerBuiltinCandidatesSlice(*HMF, LA, candidates, startIdx, count);
		size_t nextIdx = std::min(candidates.size(), startIdx + count);
		bool done = (nextIdx >= candidates.size());
		response = "{\"ok\":true,\"nextStart\":" + std::to_string(nextIdx) +
			",\"registeredNow\":" + std::to_string(regNow) +
			",\"totalEligible\":" + std::to_string(candidates.size()) +
			",\"totalRegistered\":" + std::to_string(getRegisteredHeaderBuiltinNames().size()) +
			",\"done\":" + std::string(done ? "true" : "false") + "}";
		return;
	}
	if (cmd == "unloadBuiltinHeader") {
		std::string hKey = trim(urlDecodeSimple(ExtractPhrase(querry, "HeaderKey=")));
		if (!hKey.empty()) {
			LA.ActiveHeaderKeys.erase(hKey);
			if (HMF != nullptr) {
				unregisterDynamicBuiltinsForHeader(*HMF, hKey);
			}
			LA.markHeaderLoadedState(hKey, astSaveFile, false);
		}
		response = "Successful";
		return;
	}
	if (cmd == "resetAndClearAllJson") {
		if (HMF != nullptr) {
			unregisterDynamicBuiltinsForHeader(*HMF, "");
		}
		getDynamicBuiltinRawCache().clear();
		LA.ParsedFunctions.clear();
		LA.ActiveHeaderFiles.clear();
		LA.ActiveHeaderIncludes.clear();
		LA.ActiveHeaderKeys.clear();
		LA.ParsedHeaderKeys.clear();
		LA.SeenSignatures.clear();
		LA.rewriteAstFile(astSaveFile);
		response = "Successful";
		return;
	}
	if (cmd == "resetBuiltinLibs") {
		if (HMF != nullptr) {
			unregisterDynamicBuiltinsForHeader(*HMF, "");
		}
		LA.ActiveHeaderKeys.clear();
		for (const auto& bf : baseFiles) {
			std::string clean = bf;
			std::replace(clean.begin(), clean.end(), '\\', '/');
			LA.ActiveHeaderKeys.insert("local:" + clean);
		}
		LA.markHeaderLoadedState("", astSaveFile, false);
		response = "Successful";
		return;
	}
	if (cmd == "setBuiltinLibs" || cmd == "registerBuiltinLibs") {
		std::string filesRaw = urlDecodeSimple(ExtractPhrase(querry, "Files="));
		std::string libsRaw = urlDecodeSimple(ExtractPhrase(querry, "Libs="));
		std::string projDir = trim(urlDecodeSimple(ExtractPhrase(querry, "ProjDir=")));

		std::vector<std::string> allFiles;
		for (const auto& bf : baseFiles) {
			allFiles.push_back("local:" + bf);
		}
		for (const auto& f : splitDelimited(filesRaw, '|')) {
			allFiles.push_back(f);
		}

		std::vector<std::string> linkLibs = splitDelimited(libsRaw, '|');
		if (!linkLibs.empty()) {
			HSF.LibraryFiles = linkLibs;
			FC.setLibraryFiles(linkLibs);
		}

		LA.ExtraIncludeDirs.clear();
		if (!projDir.empty()) LA.ExtraIncludeDirs.push_back(projDir);
		getDynamicBuiltinRawCache().clear();
		LA.parseHeaderFiles(allFiles, astSaveFile, true);

		size_t regCount = 0;
		if (cmd == "registerBuiltinLibs" && HMF != nullptr) {
			regCount = registerBuiltinHeadersToGlobal(*HMF, LA);
			std::cout << "Built-in Libs: parsed " << LA.ParsedFunctions.size()
				<< " functions, registered " << regCount << " into Global ManagerBase.\n";
			response = "{\"ok\":true,\"parsed\":" + std::to_string(LA.ParsedFunctions.size()) +
				",\"registered\":" + std::to_string(regCount) +
				",\"ast\":" + LA.buildAstJson() + "}";
			return;
		}

		response = std::to_string(LA.ParsedFunctions.size());
		return;
	}
	response = "Unknown project command";
}

inline void handleCodeNodeCommand(
	std::string& querry,
	std::string& response,
	HandlerMasterFunction& HMF,
	const HandlerSmartFunction& HSF,
	const LoaderAbstract& LA
) {
	std::string cmd = ExtractPhrase(querry, "Cmd=");
	std::string name = decodeQueryField(ExtractPhrase(querry, "Name="));
	std::string code = decodeQueryField(ExtractPhrase(querry, "Code="));
	uint16_t scopeId = parseScopeInt(ExtractPhrase(querry, "Scope="), 1);
	std::string priority = decodeQueryField(ExtractPhrase(querry, "Priority="));

	if (cmd == "remove") {
		getCustomCodeNodeManager().removeCodeNode(name, HMF);
		response = "{\"ok\":true}";
		return;
	}

	std::vector<std::string> extraDirs = LA.ExtraIncludeDirs;
	if (!HSF.ProjectDir.empty()) extraDirs.push_back(HSF.ProjectDir);
	extraDirs.push_back(resolveCodeNodesDir().generic_string());

	CodeNodeCompileResult res = compileAndRegisterCodeNode(name, code, HMF, extraDirs, scopeId, priority);
	if (!res.ok) {
		response = "{\"ok\":false,\"error\":\"" + escapeJsonStr(res.error) + "\"}";
		return;
	}

	std::string json = "{\"ok\":true,\"codeNode\":\"" + escapeJsonStr(res.codeNode) +
		"\",\"scopeId\":" + std::to_string(res.scopeId) +
		",\"headerPath\":\"" + escapeJsonStr(res.headerPath) + "\",\"functions\":[";
	for (size_t i = 0; i < res.functions.size(); ++i) {
		const auto& fn = res.functions[i];
		if (i > 0) json += ",";
		std::ostringstream addrHex;
		addrHex << "0x" << std::hex << std::uppercase << static_cast<unsigned long long>(fn.fnAddr);
		json += "{\"Name\":\"" + escapeJsonStr(fn.name) +
			"\",\"CodeNode\":\"" + escapeJsonStr(fn.codeNode) +
			"\",\"ScopeId\":" + std::to_string(fn.scopeId) +
			",\"Type\":\"" + escapeJsonStr(fn.returnType) +
			"\",\"Address\":\"" + addrHex.str() +
			"\",\"SearchCallable\":" + (fn.isSearchCallable ? "true" : "false") +
			",\"Parameter\":[";
		for (size_t k = 0; k < fn.params.size(); ++k) {
			if (k > 0) json += ",";
			json += "[\"" + escapeJsonStr(fn.params[k][0]) + "\",\"" +
				escapeJsonStr(fn.params[k][1]) + "\",\"" +
				escapeJsonStr(fn.params[k][2]) + "\"]";
		}
		json += "]}";
	}
	json += "]}";
	response = std::move(json);
}

inline void listCustomFunctions(std::string& response) {
	auto entries = getCustomCodeNodeManager().listAllFunctions();
	std::string json = "[";
	for (size_t i = 0; i < entries.size(); ++i) {
		const auto& fn = entries[i];
		if (i > 0) json += ",";
		std::ostringstream addrHex;
		addrHex << "0x" << std::hex << std::uppercase << static_cast<unsigned long long>(fn.fnAddr);
		json += "{\"Name\":\"" + escapeJsonStr(fn.name) +
			"\",\"CodeNode\":\"" + escapeJsonStr(fn.codeNode) +
			"\",\"ScopeId\":" + std::to_string(fn.scopeId) +
			",\"Type\":\"" + escapeJsonStr(fn.returnType) +
			"\",\"Address\":\"" + addrHex.str() +
			"\",\"SearchCallable\":" + (fn.isSearchCallable ? "true" : "false") +
			",\"Description\":\"" + escapeJsonStr(fn.description) +
			"\",\"Parameter\":[";
		for (size_t k = 0; k < fn.params.size(); ++k) {
			if (k > 0) json += ",";
			json += "[\"" + escapeJsonStr(fn.params[k][0]) + "\",\"" +
				escapeJsonStr(fn.params[k][1]) + "\",\"" +
				escapeJsonStr(fn.params[k][2]) + "\"]";
		}
		json += "]}";
	}
	json += "]";
	response = std::move(json);
}

inline void executeLineInstruction(
	std::string& querry,
	std::string& response,
	HandlerMasterVar& HMV,
	const HandlerSmartFunction& HSF
) {
	std::string spaceMode = ExtractPhrase(querry, "Space=");
	std::string ld = ExtractPhrase(querry, "LAdress=");
	std::string retType = trim(decodeQueryField(ExtractPhrase(querry, "RType=")));
	std::string scopeRaw = ExtractPhrase(querry, "ScopeId=");
	std::string varPriority = decodeQueryField(ExtractPhrase(querry, "VarPriority="));
	std::string priority = decodeQueryField(ExtractPhrase(querry, "Priority="));
	const std::string& effVarPriority = varPriority.empty() ? priority : varPriority;
	std::string imports = decodeQueryField(ExtractPhrase(querry, "Import="));
	std::string code = decodeQueryField(ExtractPhrase(querry, "Code="));
	if (retType.empty()) retType = "void";

	ManagerVariable* globalPtr = HMV.getHandlerPtr("Global");
	if (!globalPtr) {
		HMV.defineGlobal();
		globalPtr = HMV.getHandlerPtr("Global");
	}

	ManagerVariable* localPtr = globalPtr;
	if (spaceMode != "Global" && !ld.empty() && ld != "0") {
		uintptr_t addr = 0;
		try {
			addr = static_cast<uintptr_t>(std::stoull(ld));
		} catch (...) {
			response = "Invalid LAdress";
			return;
		}
		if (!isValidSpacePointer(HMV, addr)) {
			response = "Stale or Invalid LAdress";
			return;
		}
		localPtr = reinterpret_cast<ManagerVariable*>(addr);
	}

	const uint16_t callerScopeId = scopeRaw.empty()
		? (localPtr == globalPtr ? 1 : localPtr->scopeId)
		: parseScopeInt(scopeRaw, 1);

	using LineFn = void(*)(ManagerVariableBridge* Local, ManagerVariableBridge* Global);
	static std::unordered_map<std::string, LineFn> s_lineCache;
	static std::atomic<size_t> s_lineSeq{ 0 };

	const uint64_t regVer = getCustomCodeNodeManager().registryVersion.load();
	std::string cacheKey = retType + "\x1f" + std::to_string(callerScopeId) + "\x1f" +
		priority + "\x1f" + imports + "\x1f" + code + "\x1f" +
		std::to_string(regVer) + "\x1f" + HSF.ProjectDir;
	for (const auto& gi : HSF.GlobalIncludes) {
		cacheKey += "\x1f" + gi;
	}

	LineFn lineFn = nullptr;
	auto cIt = s_lineCache.find(cacheKey);
	if (cIt != s_lineCache.end()) {
		lineFn = cIt->second;
	} else {
		Function Fn{};
		Fn.retType = retType;
		Fn.Imports = imports;
		Fn.Code = code;
		Fn.scopeId = callerScopeId;
		Fn.Priority = priority;
		Fn.parseImport(HSF.GlobalIncludes, HSF.IncludeGroups, HSF.ProjectDir, HSF.IncludeEntireProject);
		std::string bangErr;
		if (!expandCustomBangCallsAndHeaders(Fn.Code, Fn.ResolvedIncludes, callerScopeId, priority, bangErr)) {
			response = "Compile Error:\n" + bangErr;
			return;
		}
		Fn.parseFn();

		const std::string wrappedBody = wrapFlowBodyWithReturn(Fn.Code, retType);

		const std::string sym = "__flow_line_" + std::to_string(++s_lineSeq);
		std::string src = "#ifndef FLOW_SMART_FUNC_DLL\n#define FLOW_SMART_FUNC_DLL\n#endif\n";
		for (const auto& P : Fn.ResolvedIncludes) {
			if (!P.empty() && (P.front() == '"' || P.front() == '<')) src += "#include " + P + "\n";
			else src += "#include \"" + P + "\"\n";
		}
		src += "#if defined(_WIN32)\n#define FLOW_LINE_EXPORT __declspec(dllexport)\n#else\n#define FLOW_LINE_EXPORT __attribute__((visibility(\"default\")))\n#endif\n";
		src += "extern \"C\" FLOW_LINE_EXPORT void " + sym +
			"(ManagerVariable* Local = nullptr, ManagerVariable* Global = nullptr) {\nif (Local != nullptr) {\n" +
			wrappedBody + "\n}\n}\n";

		std::vector<std::string> dirs;
		if (!HSF.ProjectDir.empty()) dirs.push_back(HSF.ProjectDir);
		if (!dirs.empty()) FC.setIncludeDirs(dirs);
		if (!HSF.LibraryFiles.empty()) FC.setLibraryFiles(HSF.LibraryFiles);

		void* symAddr = FC.compileRawSymbol(sym, src, sym);
		if (!symAddr) {
			const std::string& err = FC.getLastError();
			response = "Compile Error:\n" + (err.empty() ? "Line Instruction failed" : err);
			return;
		}
		lineFn = reinterpret_cast<LineFn>(symAddr);
		s_lineCache[cacheKey] = lineFn;
	}

	if (retType != "void") {
		std::lock_guard<std::recursive_mutex> lk(localPtr->mtx);
		if (localPtr->Handler.find("Return") == localPtr->Handler.end()) {
			Var V{};
			V.type = getTypeCode(retType);
			localPtr->Handler["Return"] = V;
		} else {
			localPtr->Handler["Return"].type = getTypeCode(retType);
		}
	}

	FlowScopeSession session = HMV.buildScopeSession(localPtr, effVarPriority, static_cast<int>(callerScopeId));
	ManagerVariableBridge localBridge = makeSessionBridge(session);
	ManagerVariableBridge globalBridge = globalPtr->makeBridge();

	struct LineExecCtx {
		LineFn fn;
		ManagerVariableBridge* l;
		ManagerVariableBridge* g;
	} execCtx{ lineFn, &localBridge, &globalBridge };

	unsigned long trap = invokeSehThunk([](void* p) {
		auto* c = static_cast<LineExecCtx*>(p);
		c->fn(c->l, c->g);
	}, &execCtx);
	if (trap != 0) {
		response = formatSehTrapMessage(trap);
		std::cerr << response << "\n";
		return;
	}

	if (auto retIt = localPtr->Handler.find("Return"); retIt != localPtr->Handler.end() && retType != "void") {
		response = formatVarValue(retIt->second);
	} else {
		response = "Done";
	}
}

inline std::string serializeWorkspaceStateJson(const flow_ws::WorkspaceAppMeta& meta) {
	namespace fs = std::filesystem;
	std::error_code ec;
	const fs::path cacheDir = flow_ws::getDebugCacheDir();
	const bool hasCache = fs::exists(cacheDir / "definitions.flow", ec) && fs::exists(cacheDir / "graph.flow", ec);
	std::string json = "{\"ok\":true,\"mode\":\"" + escapeJsonStr(meta.mode) +
		"\",\"autoLoadCache\":" + std::string(meta.autoLoadCache ? "true" : "false") +
		",\"cacheDir\":\"" + escapeJsonStr(cacheDir.generic_string()) +
		"\",\"hasCache\":" + std::string(hasCache ? "true" : "false") +
		",\"projectsRoot\":\"" + escapeJsonStr(meta.projectsRoot) +
		"\",\"lastProjectDir\":\"" + escapeJsonStr(meta.lastProjectDir) + "\"}";
	return json;
}

inline void handleWorkspaceCommand(std::string& querry, std::string& response) {
	namespace fs = std::filesystem;
	std::string cmd = ExtractPhrase(querry, "CMD=");
	flow_ws::WorkspaceAppMeta meta = flow_ws::loadWorkspaceAppMeta();

	if (cmd == "getState") {
		response = serializeWorkspaceStateJson(meta);
		return;
	}
	if (cmd == "setMode") {
		std::string mode = ExtractPhrase(querry, "Mode=");
		if (mode == "debug" || mode == "release") meta.mode = mode;
		std::string autoLoad = ExtractPhrase(querry, "AutoLoad=");
		if (autoLoad == "1" || autoLoad == "true") meta.autoLoadCache = true;
		else if (autoLoad == "0" || autoLoad == "false") meta.autoLoadCache = false;
		std::string rootRaw = trim(decodeQueryField(ExtractPhrase(querry, "Root=")));
		if (!rootRaw.empty()) meta.projectsRoot = rootRaw;
		flow_ws::saveWorkspaceAppMeta(meta, &escapeJsonStr);
		response = serializeWorkspaceStateJson(meta);
		return;
	}
	if (cmd == "save") {
		std::string mode = ExtractPhrase(querry, "Mode=");
		if (mode.empty()) mode = meta.mode;
		std::string dirRaw = decodeQueryField(ExtractPhrase(querry, "Dir="));
		std::string defs = decodeQueryField(ExtractPhrase(querry, "Defs="));
		std::string graph = decodeQueryField(ExtractPhrase(querry, "Graph="));
		std::string layout = decodeQueryField(ExtractPhrase(querry, "Layout="));
		std::string globalScope = ExtractPhrase(querry, "GlobalScope=");
		std::string includesJson = decodeQueryField(ExtractPhrase(querry, "IncludesJson="));
		std::string libsJson = decodeQueryField(ExtractPhrase(querry, "LibsJson="));
		std::string nodesCount = ExtractPhrase(querry, "NodesCount=");
		std::string wiresCount = ExtractPhrase(querry, "WiresCount=");

		fs::path targetDir = (mode == "debug" || trim(dirRaw).empty())
			? flow_ws::getDebugCacheDir()
			: flow_ws::normalizeProjectDirPath(dirRaw);
		if (targetDir.empty()) {
			response = "{\"ok\":false,\"error\":\"Empty project directory\"}";
			return;
		}

		std::error_code ec;
		fs::create_directories(targetDir, ec);
		if (!flow_ws::writeTextFile(targetDir / "definitions.flow", defs) ||
			!flow_ws::writeTextFile(targetDir / "graph.flow", graph) ||
			!flow_ws::writeTextFile(targetDir / "layout.flow", layout)) {
			response = "{\"ok\":false,\"error\":\"Failed writing .flow files to " + escapeJsonStr(targetDir.generic_string()) + "\"}";
			return;
		}

		std::string rootCatalogPath;
		if (mode == "release") {
			fs::path parentRoot = (targetDir.has_parent_path() && !targetDir.parent_path().empty())
				? targetDir.parent_path()
				: targetDir;
			rootCatalogPath = flow_ws::updateFolderRootCatalogJson(
				parentRoot, targetDir, globalScope, includesJson, libsJson, nodesCount, wiresCount, &escapeJsonStr
			);
			meta.projectsRoot = parentRoot.generic_string();
		}
		meta.mode = mode;
		meta.lastProjectDir = targetDir.generic_string();
		flow_ws::saveWorkspaceAppMeta(meta, &escapeJsonStr);

		response = "{\"ok\":true,\"mode\":\"" + escapeJsonStr(mode) +
			"\",\"dir\":\"" + escapeJsonStr(targetDir.generic_string()) +
			"\",\"projectsRoot\":\"" + escapeJsonStr(meta.projectsRoot) +
			"\",\"rootCatalog\":\"" + escapeJsonStr(rootCatalogPath) + "\"}";
		return;
	}
	if (cmd == "load") {
		std::string mode = ExtractPhrase(querry, "Mode=");
		if (mode.empty()) mode = meta.mode;
		std::string dirRaw = decodeQueryField(ExtractPhrase(querry, "Dir="));
		fs::path targetDir = (mode == "debug" || trim(dirRaw).empty())
			? flow_ws::getDebugCacheDir()
			: flow_ws::normalizeProjectDirPath(dirRaw);

		bool okDefs = false, okGraph = false, okLayout = false;
		std::string defs = flow_ws::readTextFile(targetDir / "definitions.flow", &okDefs);
		std::string graph = flow_ws::readTextFile(targetDir / "graph.flow", &okGraph);
		std::string layout = flow_ws::readTextFile(targetDir / "layout.flow", &okLayout);

		if (!okDefs && !okGraph) {
			response = "{\"ok\":false,\"error\":\"No saved .flow workspace found in " + escapeJsonStr(targetDir.generic_string()) + "\"}";
			return;
		}

		std::string rootCatalogJson;
		if (mode == "release" && !dirRaw.empty()) {
			fs::path parentRoot = (targetDir.has_parent_path() && !targetDir.parent_path().empty())
				? targetDir.parent_path()
				: targetDir;
			rootCatalogJson = flow_ws::readTextFile(parentRoot / "flowpp_projects.json");
			meta.projectsRoot = parentRoot.generic_string();
			meta.lastProjectDir = targetDir.generic_string();
			flow_ws::saveWorkspaceAppMeta(meta, &escapeJsonStr);
		}

		response = "{\"ok\":true,\"mode\":\"" + escapeJsonStr(mode) +
			"\",\"dir\":\"" + escapeJsonStr(targetDir.generic_string()) +
			"\",\"projectsRoot\":\"" + escapeJsonStr(meta.projectsRoot) +
			"\",\"definitions\":\"" + escapeJsonStr(defs) +
			"\",\"graph\":\"" + escapeJsonStr(graph) +
			"\",\"layout\":\"" + escapeJsonStr(layout) +
			"\",\"rootCatalog\":\"" + escapeJsonStr(rootCatalogJson) + "\"}";
		return;
	}
	response = "{\"ok\":false,\"error\":\"Unknown workspace command\"}";
}


