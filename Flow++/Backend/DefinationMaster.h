#pragma once

#include <atomic>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <sstream>
#ifdef _WIN32
#include <io.h>
#include <fcntl.h>
#endif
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
#include "FlowValidator.h"
#include "HeadlessRunner.h"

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
		if (LoaderAbstract::toLowerCopy(fd.Workspace) == "gpu") continue;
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
	value = urlDecodeSimple(value);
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

struct FlowStdoutCapture {
	std::ostringstream coutBuf;
	std::streambuf* oldCout = nullptr;
#ifdef _WIN32
	int savedFd1 = -1;
	int pipeReadFd = -1;
	int pipeWriteFd = -1;
	bool activeFdPipe = false;
#endif

	FlowStdoutCapture() {
		std::cout.flush();
		oldCout = std::cout.rdbuf(coutBuf.rdbuf());
#ifdef _WIN32
		std::fflush(stdout);
		int p[2]{ -1, -1 };
		if (_pipe(p, 65536, _O_BINARY | _O_NOINHERIT) == 0) {
			savedFd1 = _dup(1);
			if (_dup2(p[1], 1) == 0) {
				pipeReadFd = p[0];
				pipeWriteFd = p[1];
				activeFdPipe = true;
			} else {
				_close(p[0]);
				_close(p[1]);
				if (savedFd1 >= 0) { _close(savedFd1); savedFd1 = -1; }
			}
		}
#endif
	}

	~FlowStdoutCapture() {
		restore();
	}

	std::string finish() {
		std::string out = coutBuf.str();
		std::cout.flush();
		out = coutBuf.str();
		std::string pipeOut;
#ifdef _WIN32
		if (activeFdPipe) {
			std::fflush(stdout);
			if (savedFd1 >= 0) {
				_dup2(savedFd1, 1);
				_close(savedFd1);
				savedFd1 = -1;
			} else {
				_close(1);
			}
			if (pipeWriteFd >= 0) {
				_close(pipeWriteFd);
				pipeWriteFd = -1;
			}
			char tmp[1024];
			int n = 0;
			while ((n = _read(pipeReadFd, tmp, sizeof(tmp))) > 0) {
				pipeOut.append(tmp, static_cast<size_t>(n));
			}
			if (pipeReadFd >= 0) {
				_close(pipeReadFd);
				pipeReadFd = -1;
			}
			activeFdPipe = false;
		}
#endif
		if (oldCout) {
			std::cout.rdbuf(oldCout);
			oldCout = nullptr;
		}
		if (!pipeOut.empty()) {
			if (!out.empty() && out.back() != '\n') out.push_back('\n');
			out += pipeOut;
		}
		while (!out.empty() && (out.back() == '\n' || out.back() == '\r')) {
			out.pop_back();
		}
		return out;
	}

	void restore() {
#ifdef _WIN32
		if (activeFdPipe) {
			std::fflush(stdout);
			if (savedFd1 >= 0) { _dup2(savedFd1, 1); _close(savedFd1); savedFd1 = -1; }
			else { _close(1); }
			if (pipeWriteFd >= 0) { _close(pipeWriteFd); pipeWriteFd = -1; }
			if (pipeReadFd >= 0) { _close(pipeReadFd); pipeReadFd = -1; }
			activeFdPipe = false;
		}
#endif
		if (oldCout) {
			std::cout.rdbuf(oldCout);
			oldCout = nullptr;
		}
	}
};

inline void defFunc(std::string& querry, std::string& respone, HandlerMasterFunction& HMF, LoaderAbstract* LA = nullptr, const std::string& astSaveFile = "") {

	querry = urlDecodeSimple(querry);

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
		FlowStdoutCapture cap;
		unsigned long trap = invokeSehThunk([](void* p) {
			auto* c = static_cast<CallCtx*>(p);
			c->result = anyToString(c->mb->Execute(*c->fn, c->params));
		}, &ctx);
		const std::string printed = cap.finish();
		if (trap != 0) {
			respone = formatSehTrapMessage(trap);
			std::cerr << respone << "\n";
		} else if (!printed.empty()) {
			respone = ctx.result.empty() ? printed : (printed + "\n" + ctx.result);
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
	std::string FuncName = trim(decodeQueryField(ExtractPhrase(querry, "FName=")));
	std::string FuncGroup = trim(decodeQueryField(ExtractPhrase(querry, "FGroup=")));
	std::string retType = trim(decodeQueryField(ExtractPhrase(querry, "RType=")));
	uint16_t scopeId = parseScopeInt(ExtractPhrase(querry, "Scope="), 1);
	std::string priority = decodeQueryField(ExtractPhrase(querry, "Priority="));
	std::string Imports = decodeQueryField(ExtractPhrase(querry, "Import="));
	std::string Code = decodeQueryField(ExtractPhrase(querry, "Code="));

	if (FuncName.empty()) {
		respone = "Compile Error:\nFunction name is required.";
		return;
	}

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
	std::string FuncName = trim(decodeQueryField(ExtractPhrase(querry, "FName=")));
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
	case static_cast<uint8_t>(VarIds::String):
	case static_cast<uint8_t>(VarIds::Array):
	case static_cast<uint8_t>(VarIds::Vector):
	case static_cast<uint8_t>(VarIds::Matrix):
	case static_cast<uint8_t>(VarIds::Struct):
		return v.String ? v.String : "";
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
	case static_cast<uint8_t>(VarIds::Array):  return "array";
	case static_cast<uint8_t>(VarIds::Vector): return "vector";
	case static_cast<uint8_t>(VarIds::Matrix): return "matrix";
	case static_cast<uint8_t>(VarIds::Struct): return "struct";
	default: return "int";
	}
}

inline bool isContainerVarType(uint8_t type) {
	return type == static_cast<uint8_t>(VarIds::Array) ||
		type == static_cast<uint8_t>(VarIds::Vector) ||
		type == static_cast<uint8_t>(VarIds::Matrix);
}

inline std::vector<double> parseContainerNumberList(const std::string& raw) {
	std::vector<double> vals;
	std::string cur;
	auto flush = [&]() {
		std::string t = trim(cur);
		cur.clear();
		if (t.empty()) return;
		try { vals.push_back(std::stod(t)); } catch (...) { vals.push_back(0.0); }
	};
	for (char ch : raw) {
		if (ch == ',' || ch == ';' || ch == '[' || ch == ']' || ch == '\n' || ch == '\r') {
			flush();
		} else {
			cur.push_back(ch);
		}
	}
	flush();
	return vals;
}

inline std::string containerDataJsonArray(const FlowContainer& c) {
	std::ostringstream oss;
	oss << "[";
	const bool isNum = isNumericContainerElemType(c.elemType);
	size_t n = std::min<size_t>(isNum ? c.data.size() : std::max(c.strData.size(), c.data.size()), 1024);
	for (size_t i = 0; i < n; ++i) {
		if (i > 0) oss << ",";
		if (isNum) {
			double v = c.data[i];
			if (!std::isfinite(v)) v = 0.0;
			if (c.elemType == "int" || c.elemType == "long") oss << static_cast<long long>(v);
			else oss << v;
		} else {
			std::string sv = (i < c.strData.size()) ? c.strData[i] : "";
			oss << "\"" << escapeJsonStr(sv) << "\"";
		}
	}
	oss << "]";
	return oss.str();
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
			"\",\"Locked\":" + (v.constant ? "true" : "false");
		if (isContainerVarType(v.type)) {
			auto cit = space.containerStorage.find(vname);
			if (cit != space.containerStorage.end()) {
				json += ",\"Kind\":\"" + escapeJsonStr(cit->second.kind) +
					"\",\"ElemType\":\"" + escapeJsonStr(cit->second.elemType) +
					"\",\"Rows\":" + std::to_string(cit->second.rows) +
					",\"Cols\":" + std::to_string(cit->second.cols) +
					",\"Size\":" + std::to_string(cit->second.data.size()) +
					",\"Data\":" + containerDataJsonArray(cit->second);
			}
		}
		json += "}";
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
			",\"Gpu\":" + (sname == "GPU" ? "true" : "false") +
			",\"IsStruct\":" + (spacePtr->isStructInstance ? "true" : "false") +
			",\"ParentStruct\":\"" + escapeJsonStr(spacePtr->parentStruct) +
			"\",\"ScopeId\":" + std::to_string(spacePtr->scopeId) +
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
	// Resolve dotted path like "p1.hp" when vname references a struct instance inside sname
	ManagerVariable* resolvedSpace = it->second.get();
	if (size_t dotPos = vname.find('.'); dotPos != std::string::npos && dotPos > 0 && dotPos + 1 < vname.size()) {
		std::string instHead = vname.substr(0, dotPos);
		auto instIt = HMV.Handler.find(instHead);
		if (instIt != HMV.Handler.end() && instIt->second && instIt->second->isStructInstance) {
			resolvedSpace = instIt->second.get();
			vname = vname.substr(dotPos + 1);
		}
	}
	auto &space = *resolvedSpace;

	if (cmd == "L") {
		response = spaceVarsToJson(space);
		return;
	}
	else if (cmd == "G_JSON") {
		std::lock_guard<std::recursive_mutex> lk(space.mtx);
		auto ct = space.Handler.find(vname);
		if (ct == space.Handler.end()) {
			response = "{\"ok\":false,\"error\":\"Variable Not Found\"}";
			return;
		}
		std::string json = "{\"ok\":true,\"Name\":\"" + escapeJsonStr(vname) +
			"\",\"Type\":\"" + varTypeLower(ct->second.type) +
			"\",\"Value\":\"" + escapeJsonStr(formatVarValue(ct->second)) + "\"";
		if (isContainerVarType(ct->second.type)) {
			auto cit = space.containerStorage.find(vname);
			if (cit != space.containerStorage.end()) {
				json += ",\"Kind\":\"" + escapeJsonStr(cit->second.kind) +
					"\",\"ElemType\":\"" + escapeJsonStr(cit->second.elemType) +
					"\",\"Rows\":" + std::to_string(cit->second.rows) +
					",\"Cols\":" + std::to_string(cit->second.cols) +
					",\"Size\":" + std::to_string(cit->second.data.size()) +
					",\"Data\":" + containerDataJsonArray(cit->second);
			}
		}
		json += "}";
		response = std::move(json);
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
		std::string elemType = urlDecodeSimple(ExtractPhrase(querry, "ElemType="));
		size_t rows = parseScopeInt(ExtractPhrase(querry, "Rows="), 1);
		size_t cols = parseScopeInt(ExtractPhrase(querry, "Cols="), 0);
		size_t szHint = parseScopeInt(ExtractPhrase(querry, "Size="), 0);

		uint8_t reqType = getTypeCode(type);
		auto applyContainerForKind = [&](const std::string& kind, const std::string& etRaw, const std::string& rawVal) {
			std::string et = etRaw.empty() ? "double" : etRaw;
			if (isNumericContainerElemType(et)) {
				std::vector<double> vals = parseContainerNumberList(rawVal);
				size_t r = 1, c = 4;
				if (kind == "matrix") { r = rows < 1 ? 3 : rows; c = cols < 1 ? 3 : cols; }
				else if (kind == "vector") { c = szHint > 0 ? szHint : (cols > 0 ? cols : vals.size()); }
				else { c = szHint > 0 ? szHint : (cols > 0 ? cols : std::max<size_t>(vals.size(), 4)); }
				space.createContainer(vname, kind, et, r, c, vals.data(), vals.size(), false, true);
			} else {
				std::vector<std::string> items = HandlerMasterVar::parseBalancedContainerItems(rawVal);
				size_t r = 1, c = 4;
				if (kind == "matrix") { r = rows < 1 ? 3 : rows; c = cols < 1 ? 3 : cols; }
				else if (kind == "vector") { c = szHint > 0 ? szHint : (cols > 0 ? cols : items.size()); }
				else { c = szHint > 0 ? szHint : (cols > 0 ? cols : std::max<size_t>(items.size(), 4)); }
				space.createContainerStr(vname, kind, et, r, c, items, false, true);
			}
		};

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
			uint8_t targetType = type.empty() ? ct->second.type : reqType;
			if (isContainerVarType(targetType)) {
				applyContainerForKind(varTypeLower(targetType), elemType, val);
				response = "Updated";
				return;
			}
			if (!type.empty()) {
				uint8_t nextType = reqType;
				if (nextType != 0 && ct->second.type != nextType) {
					ct->second = Var{};
					ct->second.type = nextType;
				}
			}
			if (ct->second.type == static_cast<uint8_t>(VarIds::Struct)) {
				if (!type.empty() && HMV.getStructDef(type)) {
					HMV.instantiateStruct(type, vname, sname, space.scopeId);
				}
				response = "Updated";
				return;
			}
			std::string err;
			if (!assignVarFromString(space, vname, ct->second.type, val, err)) {
				response = err;
				return;
			}
			response = "Updated";
			return;
		}

		if (isContainerVarType(reqType)) {
			applyContainerForKind(varTypeLower(reqType), elemType, val);
			response = "Successful";
			return;
		}

		// If type matches a registered Struct name, instantiate struct copy directly!
		if (HMV.getStructDef(type)) {
			std::string err;
			if (!HMV.instantiateStruct(type, vname, sname, space.scopeId, {}, &err)) {
				// Allow arbitrary custom C++ struct/class/header datatypes (e.g. sf::RenderWindow, CodeNode structs)
				space.createVar(vname, "struct", false);
				{
					std::lock_guard<std::recursive_mutex> lk(space.mtx);
					space.stringStorage[vname] = val.empty() ? ("<" + type + ">") : val;
					space.Handler[vname].String = space.stringStorage[vname].c_str();
				}
			}
			response = "Successful";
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
	else if (cmd == "SET_CELL") {
		auto ct = space.Handler.find(vname);
		if (ct == space.Handler.end()) {
			response = "Variable Not Found: " + vname;
			return;
		}
		if (ct->second.constant) {
			response = "Locked: $" + vname;
			return;
		}
		std::string cellRaw = urlDecodeSimple(ExtractPhrase(querry, "Val="));
		std::string curElemType = space.containerStorage.count(vname) ? space.containerStorage[vname].elemType : "double";
		bool isNumCell = isNumericContainerElemType(curElemType);
		double num = 0.0;
		if (isNumCell) {
			try { num = std::stod(cellRaw); } catch (...) { num = 0.0; }
		}
		std::string rowStr = ExtractPhrase(querry, "Row=");
		std::string colStr = ExtractPhrase(querry, "Col=");
		if (!rowStr.empty() && !colStr.empty()) {
			size_t r = parseScopeInt(rowStr, 0);
			size_t c = parseScopeInt(colStr, 0);
			if (isNumCell) space.setMatrixAt(vname, r, c, num);
			else space.setMatrixStrAt(vname, r, c, cellRaw);
		} else {
			size_t idx = parseScopeInt(ExtractPhrase(querry, "Idx="), 0);
			if (isNumCell) space.setContainerAt(vname, idx, num);
			else space.setContainerStrAt(vname, idx, cellRaw);
		}
		response = formatVarValue(space.Handler[vname]);
		return;
	}
	else if (cmd == "PUSH") {
		auto ct = space.Handler.find(vname);
		if (ct == space.Handler.end()) {
			response = "{\"ok\":false,\"error\":\"Vector not found: " + escapeJsonStr(vname) + "\"}";
			return;
		}
		if (ct->second.constant) {
			response = "{\"ok\":false,\"error\":\"Locked: $" + escapeJsonStr(vname) + "\"}";
			return;
		}
		if (!isContainerVarType(ct->second.type)) {
			response = "{\"ok\":false,\"error\":\"Variable '$" + escapeJsonStr(vname) + "' is not a vector/container\"}";
			return;
		}
		std::string val = urlDecodeSimple(ExtractPhrase(querry, "Val="));
		std::string curEt = space.containerStorage.count(vname) ? space.containerStorage[vname].elemType : "double";
		if (isNumericContainerElemType(curEt)) {
			double num = 0.0;
			try { num = std::stod(val); } catch (...) { num = 0.0; }
			space.pushContainer(vname, num);
		} else {
			space.pushContainerStr(vname, val);
		}
		size_t nextSize = space.getContainerSize(vname);
		response = "{\"ok\":true,\"size\":" + std::to_string(nextSize) +
			",\"value\":\"" + escapeJsonStr(formatVarValue(space.Handler[vname])) + "\"}";
		return;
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
		if (isContainerVarType(ct->second.type)) {
			std::string elemType = urlDecodeSimple(ExtractPhrase(querry, "ElemType="));
			std::string rowsRaw = ExtractPhrase(querry, "Rows=");
			std::string colsRaw = ExtractPhrase(querry, "Cols=");
			size_t curR = space.getContainerRows(vname);
			size_t curC = space.getContainerCols(vname);
			std::string kind = varTypeLower(ct->second.type);
			std::string et = elemType.empty() ? (space.containerStorage.count(vname) ? space.containerStorage[vname].elemType : "double") : elemType;
			size_t r = rowsRaw.empty() ? (curR < 1 ? 1 : curR) : std::max<size_t>(1, parseScopeInt(rowsRaw, 1));
			if (isNumericContainerElemType(et)) {
				std::vector<double> vals = parseContainerNumberList(val);
				size_t c = colsRaw.empty() ? (ct->second.type == static_cast<uint8_t>(VarIds::Matrix) ? (curC < 1 ? 1 : curC) : vals.size()) : std::max<size_t>(1, parseScopeInt(colsRaw, 1));
				space.createContainer(vname, kind, et, r, c, vals.data(), vals.size(), false, true);
			} else {
				std::vector<std::string> items = HandlerMasterVar::parseBalancedContainerItems(val);
				size_t c = colsRaw.empty() ? (ct->second.type == static_cast<uint8_t>(VarIds::Matrix) ? (curC < 1 ? 1 : curC) : items.size()) : std::max<size_t>(1, parseScopeInt(colsRaw, 1));
				space.createContainerStr(vname, kind, et, r, c, items, false, true);
			}
			response = "Successful";
			return;
		}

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
			"(ManagerVariable* Local = nullptr, ManagerVariable* Global = nullptr) {\nif (Local != nullptr) {\n"
			"struct __FlowOutFlush { ~__FlowOutFlush() { std::cout.flush(); std::fflush(stdout); } } __flowFlushGuard;\n" +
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

	FlowStdoutCapture cap;
	unsigned long trap = invokeSehThunk([](void* p) {
		auto* c = static_cast<LineExecCtx*>(p);
		c->fn(c->l, c->g);
	}, &execCtx);
	const std::string printed = cap.finish();
	if (trap != 0) {
		response = formatSehTrapMessage(trap);
		std::cerr << response << "\n";
		return;
	}

	if (auto retIt = localPtr->Handler.find("Return"); retIt != localPtr->Handler.end() && retType != "void") {
		const std::string retStr = formatVarValue(retIt->second);
		response = printed.empty() ? retStr : (retStr.empty() ? printed : (printed + "\n" + retStr));
	} else {
		response = printed.empty() ? "Done" : printed;
	}
}

inline std::string serializeWorkspaceStateJson(const flow_ws::WorkspaceAppMeta& meta) {
	namespace fs = std::filesystem;
	std::error_code ec;
	const fs::path cacheDir = flow_ws::getDebugCacheDir();
	const fs::path defaultSpace = flow_ws::getDefaultSpaceDir();
	const bool hasCache = fs::exists(cacheDir / "definitions.flow", ec) && fs::exists(cacheDir / "graph.flow", ec);
	std::string effMaster = meta.masterDir.empty() ? defaultSpace.generic_string() : meta.masterDir;
#if defined(NDEBUG)
	const bool isReleaseBuild = true;
#else
	const bool isReleaseBuild = false;
#endif
	std::string recentsJson = "[";
	for (size_t i = 0; i < meta.recentProjects.size(); ++i) {
		const fs::path p(meta.recentProjects[i]);
		const bool exists = fs::exists(p, ec) && fs::is_directory(p, ec);
		std::string pName = p.filename().empty() ? p.generic_string() : p.filename().string();
		std::string updatedAt;
		std::string spaceSub = fs::exists(p / "Space", ec) ? (p / "Space").generic_string() : p.generic_string();
		if (exists && fs::exists(p / "flowpp_project.json", ec)) {
			std::string pRaw = flow_ws::readTextFile(p / "flowpp_project.json");
			std::string jName = flow_ws::extractJsonStringField(pRaw, "name", "");
			if (!jName.empty()) pName = jName;
			updatedAt = flow_ws::extractJsonStringField(pRaw, "updatedAt", "");
		}
		if (i > 0) recentsJson += ",";
		recentsJson += "{\"name\":\"" + escapeJsonStr(pName) +
			"\",\"path\":\"" + escapeJsonStr(p.generic_string()) +
			"\",\"masterDir\":\"" + escapeJsonStr(spaceSub) +
			"\",\"updatedAt\":\"" + escapeJsonStr(updatedAt) +
			"\",\"exists\":" + std::string(exists ? "true" : "false") + "}";
	}
	recentsJson += "]";

	std::string json = "{\"ok\":true,\"mode\":\"" + escapeJsonStr(meta.mode) +
		"\",\"isReleaseBuild\":" + std::string(isReleaseBuild ? "true" : "false") +
		",\"autoLoadCache\":" + std::string(meta.autoLoadCache ? "true" : "false") +
		",\"cacheDir\":\"" + escapeJsonStr(cacheDir.generic_string()) +
		"\",\"hasCache\":" + std::string(hasCache ? "true" : "false") +
		",\"spaceDir\":\"" + escapeJsonStr(defaultSpace.generic_string()) +
		"\",\"projectsRoot\":\"" + escapeJsonStr(meta.projectsRoot) +
		"\",\"masterDir\":\"" + escapeJsonStr(effMaster) +
		"\",\"lastProjectDir\":\"" + escapeJsonStr(meta.lastProjectDir) +
		"\",\"recentProjects\":" + recentsJson + "}";
	return json;
}

inline void resetWorkspaceRuntimeState(
	HandlerSmartFunction& HSF,
	HandlerMasterFunction& HMF,
	HandlerMasterVar& HMV,
	bool clearGlobal = false
) {
	// Keep Global & GPU variables intact when switching/jumping workspaces; erase all non-Global/non-GPU local spaces
	std::vector<std::string> spaceNames;
	spaceNames.reserve(HMV.Handler.size());
	for (const auto& [k, _] : HMV.Handler) spaceNames.push_back(k);
	for (const auto& sp : spaceNames) {
		if (sp == "Global" || sp == "GPU") {
			if (clearGlobal && HMV.Handler[sp]) HMV.Handler[sp]->clear();
		} else {
			HMV.Handler.erase(sp);
		}
	}
	if (HMV.Handler.find("Global") == HMV.Handler.end()) {
		HMV.defineGlobal();
	}
	if (HMV.Handler.find("GPU") == HMV.Handler.end()) {
		HMV.defineGpu();
	}

	// Reset SmartFunctions and Custom Code Nodes (keep Global builtin functions intact)
	if (clearGlobal) {
		HMV.StructTemplates.clear();
	}
	HSF.Handler.clear();
	getCustomCodeNodeManager().clearAll(HMF);
}

inline std::vector<std::unordered_map<std::string, std::string>> parseFlatJsonObjectArray(const std::string& json) {
	std::vector<std::unordered_map<std::string, std::string>> items;
	size_t i = 0;
	const size_t n = json.size();
	auto skipWs = [&]() { while (i < n && std::isspace(static_cast<unsigned char>(json[i]))) ++i; };
	auto readString = [&]() -> std::string {
		std::string out;
		if (i >= n || json[i] != '"') return out;
		++i;
		while (i < n) {
			char c = json[i++];
			if (c == '\\' && i < n) {
				char e = json[i++];
				if (e == 'n') out += '\n';
				else if (e == 'r') out += '\r';
				else if (e == 't') out += '\t';
				else out += e;
			} else if (c == '"') {
				break;
			} else {
				out += c;
			}
		}
		return out;
	};
	while (i < n) {
		if (json[i] == '{') {
			++i;
			std::unordered_map<std::string, std::string> obj;
			while (i < n) {
				skipWs();
				if (i < n && json[i] == '}') { ++i; break; }
				if (i < n && json[i] == ',') { ++i; continue; }
				if (i >= n || json[i] != '"') { ++i; continue; }
				std::string k = readString();
				skipWs();
				if (i < n && json[i] == ':') ++i;
				skipWs();
				std::string v;
				if (i < n && json[i] == '"') {
					v = readString();
				} else {
					size_t s = i;
					while (i < n && json[i] != ',' && json[i] != '}') ++i;
					v = trim(json.substr(s, i - s));
				}
				obj[k] = v;
			}
			items.push_back(std::move(obj));
		} else {
			++i;
		}
	}
	return items;
}

/// Call=struct&CMD=define|remove|use|list
inline void handleStructCommand(
	std::string& querry,
	std::string& response,
	HandlerMasterVar& HMV
) {
	std::string cmd = ExtractPhrase(querry, "CMD=");
	if (cmd == "define") {
		std::string name = trim(decodeQueryField(ExtractPhrase(querry, "Name=")));
		std::string dim = trim(decodeQueryField(ExtractPhrase(querry, "Dim=")));
		std::string fieldsJson = decodeQueryField(ExtractPhrase(querry, "FieldsJson="));
		if (name.empty()) {
			response = "{\"ok\":false,\"error\":\"Struct name is required.\"}";
			return;
		}
		FlowStructDef def;
		def.name = name;
		def.dimension = (dim == "gpu") ? "gpu" : "coding";
		for (const auto& obj : parseFlatJsonObjectArray(fieldsJson)) {
			FlowStructField f;
			auto getOpt = [&](const char* k, const char* fb = "") {
				auto it = obj.find(k);
				return (it != obj.end()) ? it->second : std::string(fb);
			};
			f.name = trim(getOpt("name"));
			if (f.name.empty()) continue;
			f.type = trim(getOpt("type", "double"));
			if (f.type.empty()) f.type = "double";
			f.elemType = trim(getOpt("elemType", ""));
			f.defaultVal = getOpt("value", "");
			f.rows = parseScopeInt(getOpt("rows", "3"), 3);
			f.cols = parseScopeInt(getOpt("cols", "4"), 4);
			def.fields.push_back(std::move(f));
		}
		HMV.defineStruct(def);
		response = "{\"ok\":true,\"name\":\"" + escapeJsonStr(name) + "\",\"fields\":" + std::to_string(def.fields.size()) + "}";
		return;
	}
	if (cmd == "remove") {
		std::string name = trim(decodeQueryField(ExtractPhrase(querry, "Name=")));
		if (!name.empty()) HMV.removeStruct(name);
		response = "{\"ok\":true}";
		return;
	}
	if (cmd == "use") {
		std::string parentStruct = trim(decodeQueryField(ExtractPhrase(querry, "Parent=")));
		std::string instName = trim(decodeQueryField(ExtractPhrase(querry, "Name=")));
		std::string hostSpace = trim(decodeQueryField(ExtractPhrase(querry, "Space=")));
		if (hostSpace.empty()) hostSpace = "Global";
		uint16_t scopeId = parseScopeInt(ExtractPhrase(querry, "Scope="), 1);
		std::string overridesRaw = decodeQueryField(ExtractPhrase(querry, "OverridesJson="));
		std::unordered_map<std::string, std::string> overrides;
		if (!overridesRaw.empty()) {
			auto list = parseFlatJsonObjectArray("[" + overridesRaw + "]");
			if (!list.empty()) overrides = std::move(list[0]);
		}
		std::string err;
		if (!HMV.instantiateStruct(parentStruct, instName, hostSpace, scopeId, overrides, &err)) {
			response = "{\"ok\":false,\"error\":\"" + escapeJsonStr(err) + "\"}";
			return;
		}
		ManagerVariable* instPtr = HMV.getHandlerPtr(instName);
		std::string addr = instPtr ? std::to_string(reinterpret_cast<uintptr_t>(instPtr)) : "";
		response = "{\"ok\":true,\"name\":\"" + escapeJsonStr(instName) +
			"\",\"parentStruct\":\"" + escapeJsonStr(parentStruct) +
			"\",\"address\":\"" + addr +
			"\",\"scopeId\":" + std::to_string(scopeId) +
			",\"variables\":" + (instPtr ? spaceVarsToJson(*instPtr) : "[]") + "}";
		return;
	}
	if (cmd == "list") {
		std::string json = "{\"structs\":[";
		bool first = true;
		for (const auto& [sname, def] : HMV.StructTemplates) {
			if (!first) json += ",";
			first = false;
			json += "{\"name\":\"" + escapeJsonStr(def.name) +
				"\",\"dimension\":\"" + escapeJsonStr(def.dimension) +
				"\",\"fields\":[";
			for (size_t i = 0; i < def.fields.size(); ++i) {
				const auto& f = def.fields[i];
				if (i > 0) json += ",";
				json += "{\"name\":\"" + escapeJsonStr(f.name) +
					"\",\"type\":\"" + escapeJsonStr(f.type) +
					"\",\"elemType\":\"" + escapeJsonStr(f.elemType) +
					"\",\"value\":\"" + escapeJsonStr(f.defaultVal) + "\"}";
			}
			json += "]}";
		}
		json += "],\"instances\":[";
		bool firstInst = true;
		for (const auto& [iname, spPtr] : HMV.Handler) {
			if (!spPtr || !spPtr->isStructInstance) continue;
			if (!firstInst) json += ",";
			firstInst = false;
			json += "{\"name\":\"" + escapeJsonStr(iname) +
				"\",\"parentStruct\":\"" + escapeJsonStr(spPtr->parentStruct) +
				"\",\"address\":\"" + std::to_string(reinterpret_cast<uintptr_t>(spPtr.get())) +
				"\",\"scopeId\":" + std::to_string(spPtr->scopeId) +
				",\"variables\":" + spaceVarsToJson(*spPtr) + "}";
		}
		json += "]}";
		response = std::move(json);
		return;
	}
	response = "{\"ok\":false,\"error\":\"Unknown struct command.\"}";
}

struct SavedWorkspaceRuntimeContext {
	std::unordered_map<std::string, std::unique_ptr<ManagerVariable>> localSpaces;
	std::unordered_map<std::string, Function> sFuncs;
};

inline std::vector<std::unique_ptr<SavedWorkspaceRuntimeContext>>& getWorkspaceRuntimeContextStack() {
	static std::vector<std::unique_ptr<SavedWorkspaceRuntimeContext>> stack;
	return stack;
}

inline void pushWorkspaceRuntimeContext(HandlerSmartFunction& HSF, HandlerMasterVar& HMV) {
	auto ctx = std::make_unique<SavedWorkspaceRuntimeContext>();
	std::vector<std::string> toMove;
	for (const auto& [k, _] : HMV.Handler) {
		if (k != "Global" && k != "GPU") toMove.push_back(k);
	}
	for (const auto& k : toMove) {
		auto it = HMV.Handler.find(k);
		if (it != HMV.Handler.end()) {
			ctx->localSpaces.emplace(k, std::move(it->second));
			HMV.Handler.erase(it);
		}
	}
	ctx->sFuncs = std::move(HSF.Handler);
	HSF.Handler.clear();
	getWorkspaceRuntimeContextStack().push_back(std::move(ctx));
}

inline bool popWorkspaceRuntimeContext(HandlerSmartFunction& HSF, HandlerMasterVar& HMV) {
	auto& stk = getWorkspaceRuntimeContextStack();
	if (stk.empty()) return false;
	auto ctx = std::move(stk.back());
	stk.pop_back();

	// Discard target workspace's isolated local spaces while keeping Global & GPU shared
	std::vector<std::string> toRemove;
	for (const auto& [k, _] : HMV.Handler) {
		if (k != "Global" && k != "GPU") toRemove.push_back(k);
	}
	for (const auto& k : toRemove) HMV.Handler.erase(k);

	for (auto& [k, ptr] : ctx->localSpaces) {
		HMV.Handler.emplace(k, std::move(ptr));
	}
	HSF.Handler = std::move(ctx->sFuncs);
	return true;
}

inline void handleWorkspaceCommand(
	std::string& querry,
	std::string& response,
	HandlerSmartFunction& HSF,
	HandlerMasterFunction& HMF,
	HandlerMasterVar& HMV
) {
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
		std::string masterRaw = trim(decodeQueryField(ExtractPhrase(querry, "MasterDir=")));
		if (!masterRaw.empty()) meta.masterDir = flow_ws::normalizeProjectDirPath(masterRaw).generic_string();
		flow_ws::saveWorkspaceAppMeta(meta, &escapeJsonStr);
		response = serializeWorkspaceStateJson(meta);
		return;
	}
	if (cmd == "resetRuntime") {
		bool clearGlobal = ExtractPhrase(querry, "ClearGlobal=") == "1";
		resetWorkspaceRuntimeState(HSF, HMF, HMV, clearGlobal);
		response = "{\"ok\":true}";
		return;
	}
	if (cmd == "pushContext") {
		pushWorkspaceRuntimeContext(HSF, HMV);
		response = "{\"ok\":true,\"depth\":" + std::to_string(getWorkspaceRuntimeContextStack().size()) + "}";
		return;
	}
	if (cmd == "popContext") {
		const bool popped = popWorkspaceRuntimeContext(HSF, HMV);
		response = popped ? "{\"ok\":true}" : "{\"ok\":false,\"error\":\"Context stack empty\"}";
		return;
	}
	if (cmd == "createProject") {
		std::string locRaw = decodeQueryField(ExtractPhrase(querry, "Location="));
		std::string nameRaw = decodeQueryField(ExtractPhrase(querry, "Name="));
		std::string safeName = flow_ws::sanitizeFolderName(nameRaw);
		fs::path parentDir = flow_ws::normalizeProjectDirPath(locRaw);
		if (parentDir.empty() || safeName.empty()) {
			response = "{\"ok\":false,\"error\":\"Project folder location and name are required\"}";
			return;
		}
		fs::path projDir = parentDir / safeName;
		fs::path spaceDir = projDir / "Space";
		std::error_code ec;
		fs::create_directories(spaceDir / "coding", ec);
		fs::create_directories(spaceDir / "gpu", ec);
		if (ec) {
			response = "{\"ok\":false,\"error\":\"Unable to create project folder at " + escapeJsonStr(projDir.generic_string()) + "\"}";
			return;
		}
		const std::string nowStr = flow_ws::isoUtcNow();
		std::string projMetaJson = "{\n";
		projMetaJson += "  \"version\": 1,\n";
		projMetaJson += "  \"name\": \"" + escapeJsonStr(safeName) + "\",\n";
		projMetaJson += "  \"workspacesSubfolder\": \"Space\",\n";
		projMetaJson += "  \"masterDir\": \"" + escapeJsonStr(spaceDir.generic_string()) + "\",\n";
		projMetaJson += "  \"createdAt\": \"" + nowStr + "\",\n";
		projMetaJson += "  \"updatedAt\": \"" + nowStr + "\"\n";
		projMetaJson += "}\n";
		flow_ws::writeTextFile(projDir / "flowpp_project.json", projMetaJson);

		meta.projectsRoot = parentDir.generic_string();
		meta.masterDir = spaceDir.generic_string();
		meta.lastProjectDir = projDir.generic_string();
		flow_ws::recordRecentProject(meta, projDir.generic_string());
		flow_ws::saveWorkspaceAppMeta(meta, &escapeJsonStr);

		response = "{\"ok\":true,\"name\":\"" + escapeJsonStr(safeName) +
			"\",\"projectDir\":\"" + escapeJsonStr(projDir.generic_string()) +
			"\",\"masterDir\":\"" + escapeJsonStr(spaceDir.generic_string()) +
			"\",\"state\":" + serializeWorkspaceStateJson(meta) + "}";
		return;
	}
	if (cmd == "openProject") {
		std::string dirRaw = decodeQueryField(ExtractPhrase(querry, "Dir="));
		fs::path pickedDir = flow_ws::normalizeProjectDirPath(dirRaw);
		std::error_code ec;
		if (pickedDir.empty() || !fs::exists(pickedDir, ec) || !fs::is_directory(pickedDir, ec)) {
			response = "{\"ok\":false,\"error\":\"Selected project folder does not exist\"}";
			return;
		}
		fs::path projDir = pickedDir;
		fs::path spaceDir = pickedDir / "Space";
		const bool hasTopMeta = fs::exists(pickedDir / "flowpp_project.json", ec);
		const bool hasSpaceDir = fs::exists(spaceDir, ec) && fs::is_directory(spaceDir, ec);
		if (hasTopMeta || hasSpaceDir) {
			fs::create_directories(spaceDir / "coding", ec);
			fs::create_directories(spaceDir / "gpu", ec);
		} else if (fs::exists(pickedDir / "coding", ec) || fs::exists(pickedDir / "gpu", ec)) {
			// Opened a legacy Space folder directly
			spaceDir = pickedDir;
			projDir = pickedDir;
		} else {
			// Initialize project metadata & Space folder cleanly inside chosen directory
			fs::create_directories(spaceDir / "coding", ec);
			fs::create_directories(spaceDir / "gpu", ec);
		}
		const std::string nowStr = flow_ws::isoUtcNow();
		const std::string pName = projDir.filename().empty() ? projDir.generic_string() : projDir.filename().string();
		std::string projMetaJson = "{\n";
		projMetaJson += "  \"version\": 1,\n";
		projMetaJson += "  \"name\": \"" + escapeJsonStr(pName) + "\",\n";
		projMetaJson += "  \"workspacesSubfolder\": \"Space\",\n";
		projMetaJson += "  \"masterDir\": \"" + escapeJsonStr(spaceDir.generic_string()) + "\",\n";
		projMetaJson += "  \"updatedAt\": \"" + nowStr + "\"\n";
		projMetaJson += "}\n";
		if (projDir != spaceDir || !fs::exists(projDir / "definitions.flow", ec)) {
			flow_ws::writeTextFile(projDir / "flowpp_project.json", projMetaJson);
		}

		meta.masterDir = spaceDir.generic_string();
		meta.lastProjectDir = projDir.generic_string();
		flow_ws::recordRecentProject(meta, projDir.generic_string());
		flow_ws::saveWorkspaceAppMeta(meta, &escapeJsonStr);

		response = "{\"ok\":true,\"name\":\"" + escapeJsonStr(pName) +
			"\",\"projectDir\":\"" + escapeJsonStr(projDir.generic_string()) +
			"\",\"masterDir\":\"" + escapeJsonStr(spaceDir.generic_string()) +
			"\",\"state\":" + serializeWorkspaceStateJson(meta) + "}";
		return;
	}
	if (cmd == "deleteProject") {
		std::string dirRaw = decodeQueryField(ExtractPhrase(querry, "Dir="));
		fs::path targetDir = flow_ws::normalizeProjectDirPath(dirRaw);
		std::string targetNorm = flow_ws::normalizeComparablePath(targetDir.generic_string());
		if (targetNorm.empty() || targetDir == targetDir.root_path() || targetDir.parent_path() == targetDir) {
			response = "{\"ok\":false,\"error\":\"Refusing to delete an empty or filesystem-root path.\"}";
			return;
		}
		std::error_code ec;
		const bool existsOnDisk = fs::exists(targetDir, ec) && fs::is_directory(targetDir, ec);
		if (existsOnDisk) {
			bool inRecents = false;
			for (const auto& rp : meta.recentProjects) {
				std::string rn = flow_ws::normalizeComparablePath(rp);
				if (rn.size() == targetNorm.size() &&
					std::equal(rn.begin(), rn.end(), targetNorm.begin(), [](char a, char b) {
						return std::tolower(static_cast<unsigned char>(a)) == std::tolower(static_cast<unsigned char>(b));
					})) {
					inRecents = true;
					break;
				}
			}
			const bool hasProjMarkers =
				fs::exists(targetDir / "flowpp_project.json", ec) ||
				fs::exists(targetDir / "Space", ec) ||
				fs::exists(targetDir / "definitions.flow", ec);
			if (!inRecents && !hasProjMarkers) {
				response = "{\"ok\":false,\"error\":\"Selected directory is not recognized as a Flow++ project.\"}";
				return;
			}
			fs::remove_all(targetDir, ec);
			if (ec) {
				response = "{\"ok\":false,\"error\":\"Failed deleting project folder: " + escapeJsonStr(ec.message()) + "\"}";
				return;
			}
		}
		flow_ws::removeRecentProject(meta, targetNorm);
		flow_ws::saveWorkspaceAppMeta(meta, &escapeJsonStr);
		response = "{\"ok\":true,\"deletedDir\":\"" + escapeJsonStr(targetNorm) +
			"\",\"state\":" + serializeWorkspaceStateJson(meta) + "}";
		return;
	}
	if (cmd == "scanMaster") {
		std::string masterRaw = trim(decodeQueryField(ExtractPhrase(querry, "MasterDir=")));
		fs::path defaultSpace = flow_ws::getDefaultSpaceDir();
		fs::path masterPath = !masterRaw.empty()
			? flow_ws::normalizeProjectDirPath(masterRaw)
			: (!meta.masterDir.empty() ? flow_ws::normalizeProjectDirPath(meta.masterDir) : defaultSpace);
		if (masterPath == defaultSpace) {
			std::error_code ec;
			fs::create_directories(masterPath, ec);
		}
		if (!masterRaw.empty() && !masterPath.empty()) {
			meta.masterDir = masterPath.generic_string();
			flow_ws::saveWorkspaceAppMeta(meta, &escapeJsonStr);
		}
		response = flow_ws::scanMasterTreeJson(masterPath, flow_ws::getDebugCacheDir(), &escapeJsonStr);
		return;
	}
	if (cmd == "readFlowFile") {
		std::string dirRaw = decodeQueryField(ExtractPhrase(querry, "Dir="));
		std::string fileName = decodeQueryField(ExtractPhrase(querry, "File="));
		if (!flow_ws::isAllowedFlowFileName(fileName)) {
			response = "{\"ok\":false,\"error\":\"Invalid file name\"}";
			return;
		}
		fs::path targetDir = trim(dirRaw).empty()
			? flow_ws::getDebugCacheDir()
			: flow_ws::normalizeProjectDirPath(dirRaw);
		bool ok = false;
		std::string content = flow_ws::readTextFile(targetDir / fileName, &ok);
		response = "{\"ok\":true,\"exists\":" + std::string(ok ? "true" : "false") +
			",\"dir\":\"" + escapeJsonStr(targetDir.generic_string()) +
			"\",\"file\":\"" + escapeJsonStr(fileName) +
			"\",\"content\":\"" + escapeJsonStr(content) + "\"}";
		return;
	}
	if (cmd == "writeFlowFile") {
		std::string dirRaw = decodeQueryField(ExtractPhrase(querry, "Dir="));
		std::string fileName = decodeQueryField(ExtractPhrase(querry, "File="));
		std::string content = decodeQueryField(ExtractPhrase(querry, "Content="));
		if (!flow_ws::isAllowedFlowFileName(fileName)) {
			response = "{\"ok\":false,\"error\":\"Invalid file name\"}";
			return;
		}
		fs::path targetDir = trim(dirRaw).empty()
			? flow_ws::getDebugCacheDir()
			: flow_ws::normalizeProjectDirPath(dirRaw);
		if (targetDir.empty()) {
			response = "{\"ok\":false,\"error\":\"Missing target directory\"}";
			return;
		}
		if (flow_ws::isAllowedFlowFileName(fileName) && fileName.size() > 5 && fileName.compare(fileName.size() - 5, 5, ".flow") == 0) {
			content = flow_ws::setFlowSyncFlag(content, "updated");
		}
		if (!flow_ws::writeTextFile(targetDir / fileName, content)) {
			response = "{\"ok\":false,\"error\":\"Failed writing file\"}";
			return;
		}
		response = "{\"ok\":true,\"dir\":\"" + escapeJsonStr(targetDir.generic_string()) +
			"\",\"file\":\"" + escapeJsonStr(fileName) + "\"}";
		return;
	}
	if (cmd == "createFolder") {
		std::string parentRaw = decodeQueryField(ExtractPhrase(querry, "ParentDir="));
		std::string nameRaw = decodeQueryField(ExtractPhrase(querry, "Name="));
		std::string kind = ExtractPhrase(querry, "Kind=");
		std::string safeName = flow_ws::sanitizeFolderName(nameRaw);
		fs::path parentPath = flow_ws::normalizeProjectDirPath(parentRaw);
		if (parentPath.empty() || safeName.empty()) {
			response = "{\"ok\":false,\"error\":\"Parent path and folder name are required\"}";
			return;
		}
		fs::path newDir = parentPath / safeName;
		std::error_code ec;
		fs::create_directories(newDir, ec);
		if (ec) {
			response = "{\"ok\":false,\"error\":\"Unable to create directory\"}";
			return;
		}
		if (kind == "workshop") {
			flow_ws::seedEmptyWorkshopFolder(newDir);
			flow_ws::updateFolderRootCatalogJson(parentPath, newDir, "1", "[]", "[]", "0", "0", &escapeJsonStr);
		}
		response = "{\"ok\":true,\"kind\":\"" + escapeJsonStr(kind) +
			"\",\"name\":\"" + escapeJsonStr(safeName) +
			"\",\"dir\":\"" + escapeJsonStr(newDir.generic_string()) + "\"}";
		return;
	}
	if (cmd == "renameFolder") {
		std::string dirRaw = decodeQueryField(ExtractPhrase(querry, "Dir="));
		std::string newNameRaw = decodeQueryField(ExtractPhrase(querry, "NewName="));
		std::string safeNew = flow_ws::sanitizeFolderName(newNameRaw);
		fs::path oldDir = flow_ws::normalizeProjectDirPath(dirRaw);
		if (oldDir.empty() || safeNew.empty() || !oldDir.has_parent_path()) {
			response = "{\"ok\":false,\"error\":\"Valid folder and new name required\"}";
			return;
		}
		fs::path newDir = oldDir.parent_path() / safeNew;
		std::error_code ec;
		if (oldDir != newDir) {
			if (fs::exists(newDir, ec)) {
				response = "{\"ok\":false,\"error\":\"A folder with that name already exists\"}";
				return;
			}
			fs::rename(oldDir, newDir, ec);
			if (ec) {
				response = "{\"ok\":false,\"error\":\"Rename failed (folder may be in use)\"}";
				return;
			}
		}
		if (meta.lastProjectDir == oldDir.generic_string()) {
			meta.lastProjectDir = newDir.generic_string();
			flow_ws::saveWorkspaceAppMeta(meta, &escapeJsonStr);
		}
		response = "{\"ok\":true,\"oldDir\":\"" + escapeJsonStr(oldDir.generic_string()) +
			"\",\"newDir\":\"" + escapeJsonStr(newDir.generic_string()) +
			"\",\"newName\":\"" + escapeJsonStr(safeNew) + "\"}";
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

		const fs::path cacheDir = flow_ws::getDebugCacheDir();
		fs::path targetDir = !trim(dirRaw).empty()
			? flow_ws::normalizeProjectDirPath(dirRaw)
			: (mode == "debug" ? cacheDir : fs::path{});
		if (targetDir.empty()) {
			response = "{\"ok\":false,\"error\":\"Empty project directory\"}";
			return;
		}

		std::error_code ec;
		fs::create_directories(targetDir, ec);
		defs = flow_ws::setFlowSyncFlag(defs, "updated");
		graph = flow_ws::setFlowSyncFlag(graph, "updated");
		layout = flow_ws::setFlowSyncFlag(layout, "updated");
		if (!flow_ws::writeTextFile(targetDir / "definitions.flow", defs) ||
			!flow_ws::writeTextFile(targetDir / "graph.flow", graph) ||
			!flow_ws::writeTextFile(targetDir / "layout.flow", layout)) {
			response = "{\"ok\":false,\"error\":\"Failed writing .flow files to " + escapeJsonStr(targetDir.generic_string()) + "\"}";
			return;
		}

		std::string rootCatalogPath;
		if (targetDir.lexically_normal() != cacheDir.lexically_normal()) {
			fs::path parentRoot = (targetDir.has_parent_path() && !targetDir.parent_path().empty())
				? targetDir.parent_path()
				: targetDir;
			rootCatalogPath = flow_ws::updateFolderRootCatalogJson(
				parentRoot, targetDir, globalScope, includesJson, libsJson, nodesCount, wiresCount, &escapeJsonStr
			);
			meta.projectsRoot = parentRoot.generic_string();
			if (meta.masterDir.empty()) {
				const std::string pName = parentRoot.filename().string();
				if (pName == "Space") {
					meta.masterDir = parentRoot.generic_string();
				} else if ((pName == "coding" || pName == "gpu") && parentRoot.has_parent_path()) {
					meta.masterDir = parentRoot.parent_path().generic_string();
				} else {
					meta.masterDir = flow_ws::getDefaultSpaceDir().generic_string();
				}
			}
			meta.lastProjectDir = targetDir.generic_string();
			if (parentRoot.has_parent_path()) {
				const std::string pName = parentRoot.filename().string();
				fs::path maybeSpace = (pName == "coding" || pName == "gpu") ? parentRoot.parent_path() : parentRoot;
				if (maybeSpace.filename() == "Space" && maybeSpace.has_parent_path()) {
					std::error_code ec;
					fs::path topProj = maybeSpace.parent_path();
					if (fs::exists(topProj / "flowpp_project.json", ec)) {
						flow_ws::recordRecentProject(meta, topProj.generic_string());
					}
				}
			}
		}
		meta.mode = mode;
		flow_ws::saveWorkspaceAppMeta(meta, &escapeJsonStr);

		response = "{\"ok\":true,\"mode\":\"" + escapeJsonStr(mode) +
			"\",\"dir\":\"" + escapeJsonStr(targetDir.generic_string()) +
			"\",\"projectsRoot\":\"" + escapeJsonStr(meta.projectsRoot) +
			"\",\"masterDir\":\"" + escapeJsonStr(meta.masterDir) +
			"\",\"rootCatalog\":\"" + escapeJsonStr(rootCatalogPath) + "\"}";
		return;
	}
	if (cmd == "load") {
		std::string mode = ExtractPhrase(querry, "Mode=");
		if (mode.empty()) mode = meta.mode;
		std::string dirRaw = decodeQueryField(ExtractPhrase(querry, "Dir="));
		const fs::path cacheDir = flow_ws::getDebugCacheDir();
		fs::path targetDir = !trim(dirRaw).empty()
			? flow_ws::normalizeProjectDirPath(dirRaw)
			: cacheDir;

		bool okDefs = false, okGraph = false, okLayout = false;
		std::string defs = flow_ws::readTextFile(targetDir / "definitions.flow", &okDefs);
		std::string graph = flow_ws::readTextFile(targetDir / "graph.flow", &okGraph);
		std::string layout = flow_ws::readTextFile(targetDir / "layout.flow", &okLayout);

		if (!okDefs && !okGraph) {
			response = "{\"ok\":false,\"error\":\"No saved .flow workspace found in " + escapeJsonStr(targetDir.generic_string()) + "\"}";
			return;
		}

		std::string rootCatalogJson;
		if (targetDir.lexically_normal() != cacheDir.lexically_normal() && !dirRaw.empty()) {
			fs::path parentRoot = (targetDir.has_parent_path() && !targetDir.parent_path().empty())
				? targetDir.parent_path()
				: targetDir;
			rootCatalogJson = flow_ws::readTextFile(parentRoot / "flowpp_projects.json");
			meta.projectsRoot = parentRoot.generic_string();
			if (meta.masterDir.empty()) {
				const std::string pName = parentRoot.filename().string();
				if (pName == "Space") {
					meta.masterDir = parentRoot.generic_string();
				} else if ((pName == "coding" || pName == "gpu") && parentRoot.has_parent_path()) {
					meta.masterDir = parentRoot.parent_path().generic_string();
				} else {
					meta.masterDir = flow_ws::getDefaultSpaceDir().generic_string();
				}
			}
			meta.lastProjectDir = targetDir.generic_string();
			if (parentRoot.has_parent_path()) {
				const std::string pName = parentRoot.filename().string();
				fs::path maybeSpace = (pName == "coding" || pName == "gpu") ? parentRoot.parent_path() : parentRoot;
				if (maybeSpace.filename() == "Space" && maybeSpace.has_parent_path()) {
					std::error_code ec;
					fs::path topProj = maybeSpace.parent_path();
					if (fs::exists(topProj / "flowpp_project.json", ec)) {
						flow_ws::recordRecentProject(meta, topProj.generic_string());
					}
				}
			}
			flow_ws::saveWorkspaceAppMeta(meta, &escapeJsonStr);
		}

		response = "{\"ok\":true,\"mode\":\"" + escapeJsonStr(mode) +
			"\",\"dir\":\"" + escapeJsonStr(targetDir.generic_string()) +
			"\",\"projectsRoot\":\"" + escapeJsonStr(meta.projectsRoot) +
			"\",\"masterDir\":\"" + escapeJsonStr(meta.masterDir) +
			"\",\"definitions\":\"" + escapeJsonStr(defs) +
			"\",\"graph\":\"" + escapeJsonStr(graph) +
			"\",\"layout\":\"" + escapeJsonStr(layout) +
			"\",\"rootCatalog\":\"" + escapeJsonStr(rootCatalogJson) + "\"}";
		return;
	}
	if (cmd == "pollLiveUpdate") {
		std::string dirsRaw = decodeQueryField(ExtractPhrase(querry, "Dirs="));
		std::vector<std::string> dirs;
		{
			std::istringstream dss(dirsRaw);
			std::string item;
			while (std::getline(dss, item, '|')) {
				std::string c = trim(item);
				if (!c.empty()) dirs.push_back(c);
			}
		}
		if (dirs.empty()) {
			dirs.push_back(flow_ws::getDebugCacheDir().generic_string());
		}

		const char* flowFiles[3] = { "definitions.flow", "graph.flow", "layout.flow" };
		std::string updatesJson = "[";
		bool firstUpd = true;
		for (const std::string& rawD : dirs) {
			fs::path dirPath = flow_ws::normalizeProjectDirPath(rawD);
			if (dirPath.empty()) continue;
			std::error_code ec;
			if (!fs::exists(dirPath, ec) || !fs::is_directory(dirPath, ec)) continue;

			std::vector<std::string> triggeredFiles;
			std::string fileContents[3];
			bool fileExists[3] = { false, false, false };
			for (int i = 0; i < 3; ++i) {
				fileContents[i] = flow_ws::readTextFile(dirPath / flowFiles[i], &fileExists[i]);
				if (fileExists[i] && flow_ws::extractFlowSyncFlag(fileContents[i]) == "update") {
					triggeredFiles.push_back(flowFiles[i]);
				}
			}
			if (triggeredFiles.empty()) continue;

			for (int i = 0; i < 3; ++i) {
				if (fileExists[i]) {
					fileContents[i] = flow_ws::setFlowSyncFlag(fileContents[i], "updated");
					flow_ws::writeTextFile(dirPath / flowFiles[i], fileContents[i]);
				}
			}

			if (!firstUpd) updatesJson += ",";
			firstUpd = false;
			updatesJson += "{\"dir\":\"" + escapeJsonStr(dirPath.generic_string()) + "\",\"triggeredFiles\":[";
			for (size_t k = 0; k < triggeredFiles.size(); ++k) {
				if (k > 0) updatesJson += ",";
				updatesJson += "\"" + escapeJsonStr(triggeredFiles[k]) + "\"";
			}
			updatesJson += "],\"definitions\":\"" + escapeJsonStr(fileContents[0]) +
				"\",\"graph\":\"" + escapeJsonStr(fileContents[1]) +
				"\",\"layout\":\"" + escapeJsonStr(fileContents[2]) + "\"}";
		}
		updatesJson += "]";
		response = "{\"ok\":true,\"updates\":" + updatesJson + "}";
		return;
	}
	if (cmd == "health") {
		response = flow_headless::buildHealthCheckJson();
		return;
	}
	if (cmd == "validate") {
		std::string dirParam = trim(decodeQueryField(ExtractPhrase(querry, "Dir=")));
		if (!dirParam.empty()) {
			const auto rep = flow_validator::validateWorkspaceDir(flow_ws::normalizeProjectDirPath(dirParam));
			response = flow_validator::reportToJson(rep);
			return;
		}
		std::string defs = decodeQueryField(ExtractPhrase(querry, "Defs="));
		std::string graph = decodeQueryField(ExtractPhrase(querry, "Graph="));
		std::string layout = decodeQueryField(ExtractPhrase(querry, "Layout="));
		const auto rep = flow_validator::validateFlowStrings(defs, graph, layout);
		response = flow_validator::reportToJson(rep);
		return;
	}
	response = "{\"ok\":false,\"error\":\"Unknown workspace command\"}";
}

// Compiled Visual Graph Function -> C++ DLL -> Registered into Base Master (HMF["Global"])
inline void handleGraphFunctionCommand(
	std::string& querry,
	std::string& response,
	HandlerMasterFunction& HMF,
	const HandlerSmartFunction& HSF,
	HandlerMasterVar& HMV
) {
	std::string cmd = ExtractPhrase(querry, "CMD=");
	if (cmd == "remove") {
		std::string name = trim(decodeQueryField(ExtractPhrase(querry, "Name=")));
		auto gIt = HMF.Handler.find("Global");
		if (!name.empty() && gIt != HMF.Handler.end()) {
			gIt->second.Unregister(name);
		}
		response = "{\"ok\":true}";
		return;
	}

	if (cmd == "compile") {
		std::string fnName = trim(decodeQueryField(ExtractPhrase(querry, "Name=")));
		std::string rtype = trim(decodeQueryField(ExtractPhrase(querry, "RType=")));
		std::string paramsRaw = decodeQueryField(ExtractPhrase(querry, "Params="));
		std::string bodyCode = decodeQueryField(ExtractPhrase(querry, "Code="));
		uint16_t scopeId = parseScopeInt(ExtractPhrase(querry, "Scope="), 1);
		if (fnName.empty()) {
			response = "{\"ok\":false,\"error\":\"Graph Function name is required.\"}";
			return;
		}
		if (rtype.empty()) rtype = "void";

		// Parse "type:name|type:name" parameter specification
		struct GFParam { std::string type; std::string name; };
		std::vector<GFParam> params;
		for (const auto& tok : splitDelimited(paramsRaw, '|')) {
			size_t colon = tok.find(':');
			if (colon == std::string::npos) continue;
			std::string pt = trim(tok.substr(0, colon));
			std::string pn = trim(tok.substr(colon + 1));
			if (!pn.empty()) params.push_back({ pt.empty() ? "double" : pt, pn });
		}

		// Expand !customFn() calls & $var -> Local->var("...") inside the compiled Graph Function body
		std::vector<std::string> resolvedIncludes = {
			"\"" + resolveManagerVariableHeaderPath() + "\"",
			"<cmath>", "<cstdint>", "<cstdio>", "<cstdlib>", "<cstring>",
			"<string>", "<vector>", "<algorithm>", "<sstream>", "<iostream>"
		};
		for (const auto& gi : HSF.GlobalIncludes) {
			if (!trim(gi).empty()) {
				std::unordered_set<std::string> vis;
				for (const auto& inc : expandIncludeEntries(gi, HSF.IncludeGroups, HSF.ProjectDir, vis)) {
					resolvedIncludes.push_back(inc);
				}
			}
		}
		std::error_code ec;
		const auto g1Path = flow_paths::getAppDataDir() / "Externals" / "Global Base" / "G1.hpp";
		if (std::filesystem::exists(g1Path, ec)) {
			resolvedIncludes.push_back("\"" + std::filesystem::weakly_canonical(g1Path, ec).generic_string() + "\"");
		}

		std::string expandedCode = bodyCode;
		std::string bangErr;
		if (!expandCustomBangCallsAndHeaders(expandedCode, resolvedIncludes, scopeId, "", bangErr)) {
			response = "{\"ok\":false,\"error\":\"" + escapeJsonStr(bangErr) + "\"}";
			return;
		}
		{
			Function parserTmp;
			parserTmp.Code = expandedCode;
			parserTmp.parseFn();
			expandedCode = parserTmp.Code;
		}

		std::string cRet = (rtype == "string" || rtype == "std::string") ? "std::string" : rtype;
		std::string safeSym = sanitizeCodeNodeFileName(fnName);
		static std::atomic<size_t> s_gfSeq{ 0 };
		std::string exportSym = "__flow_gf_" + safeSym + "_" + std::to_string(++s_gfSeq);

		std::ostringstream fnSigArgs;
		std::ostringstream callInnerArgs;
		std::ostringstream marshalSrc;
		for (size_t i = 0; i < params.size(); ++i) {
			if (i > 0) {
				fnSigArgs << ", ";
				callInnerArgs << ", ";
			}
			std::string pt = params[i].type;
			std::string pn = params[i].name;
			std::string argExpr = "((" + std::to_string(i) + " < argc && argv[" + std::to_string(i) + "]) ? argv[" + std::to_string(i) + "] : \"\")";

			if (pt == "int" || pt == "long" || pt == "long long") {
				fnSigArgs << pt << " " << pn;
				marshalSrc << "  " << pt << " __a" << i << " = static_cast<" << pt << ">(std::strtoll(" << argExpr << ", nullptr, 10));\n";
			} else if (pt == "float") {
				fnSigArgs << "float " << pn;
				marshalSrc << "  float __a" << i << " = std::strtof(" << argExpr << ", nullptr);\n";
			} else if (pt == "double") {
				fnSigArgs << "double " << pn;
				marshalSrc << "  double __a" << i << " = std::strtod(" << argExpr << ", nullptr);\n";
			} else if (pt == "bool") {
				fnSigArgs << "bool " << pn;
				marshalSrc << "  bool __a" << i << " = (std::strcmp(" << argExpr << ", \"true\") == 0 || std::strcmp(" << argExpr << ", \"1\") == 0);\n";
			} else if (pt == "char") {
				fnSigArgs << "char " << pn;
				marshalSrc << "  char __a" << i << " = " << argExpr << "[0];\n";
			} else if (pt == "string" || pt == "std::string") {
				fnSigArgs << "std::string " << pn;
				marshalSrc << "  std::string __a" << i << "(" << argExpr << ");\n";
			} else if (pt == "array" || pt == "vector" || pt == "matrix" ||
					   pt.rfind("array<", 0) == 0 || pt.rfind("vector<", 0) == 0 || pt.rfind("matrix<", 0) == 0 ||
					   pt == "struct" || HMV.getStructDef(pt) != nullptr) {
				// Bind FlowVarRef cleanly so container or struct params support $p[i], $p(r,c), $p.rows(), $p.field
				fnSigArgs << "FlowVarRef<ManagerVariable> " << pn;
				marshalSrc << "  std::string __cname" << i << "(" << argExpr << ");\n"
					<< "  if (!__cname" << i << ".empty() && __cname" << i << "[0] == '$') __cname" << i << " = __cname" << i << ".substr(1);\n"
					<< "  auto __a" << i << " = Local->var(__cname" << i << ");\n";
			} else {
				fnSigArgs << "double " << pn;
				marshalSrc << "  double __a" << i << " = std::strtod(" << argExpr << ", nullptr);\n";
			}
			callInnerArgs << "__a" << i;
		}
		if (!params.empty()) {
			fnSigArgs << ", ";
			callInnerArgs << ", ";
		}
		fnSigArgs << "ManagerVariable* Local, ManagerVariable* Global";
		callInnerArgs << "Local, Global";

		std::ostringstream src;
		src << "#ifndef FLOW_SMART_FUNC_DLL\n#define FLOW_SMART_FUNC_DLL\n#endif\n";
		std::unordered_set<std::string> seenInc;
		for (const auto& P : resolvedIncludes) {
			if (P.empty() || !seenInc.insert(P).second) continue;
			if (P.front() == '"' || P.front() == '<') src << "#include " << P << "\n";
			else src << "#include \"" << P << "\"\n";
		}
		src << "\nstatic inline " << cRet << " __flow_gf_impl_(" << fnSigArgs.str() << ") {\n"
			<< expandedCode << "\n}\n\n"
			<< "#if defined(_WIN32)\n#define FLOW_GF_EXPORT __declspec(dllexport)\n#else\n#define FLOW_GF_EXPORT __attribute__((visibility(\"default\")))\n#endif\n"
			<< "extern \"C\" FLOW_GF_EXPORT void " << exportSym << "(const char* const* argv, int argc, ManagerVariable* Local, ManagerVariable* Global, char* outBuf, int outSize) {\n"
			<< marshalSrc.str();
		if (cRet == "void") {
			src << "  __flow_gf_impl_(" << callInnerArgs.str() << ");\n"
				<< "  if (outBuf && outSize > 0) std::snprintf(outBuf, outSize, \"Done\");\n";
		} else {
			src << "  auto __ret = __flow_gf_impl_(" << callInnerArgs.str() << ");\n"
				<< "  using R = std::decay_t<decltype(__ret)>;\n"
				<< "  if (outBuf && outSize > 0) {\n"
				<< "    if constexpr (std::is_same_v<R, bool>) std::snprintf(outBuf, outSize, \"%s\", __ret ? \"true\" : \"false\");\n"
				<< "    else if constexpr (std::is_same_v<R, char>) std::snprintf(outBuf, outSize, \"%c\", __ret);\n"
				<< "    else if constexpr (std::is_integral_v<R>) std::snprintf(outBuf, outSize, \"%lld\", static_cast<long long>(__ret));\n"
				<< "    else if constexpr (std::is_floating_point_v<R>) std::snprintf(outBuf, outSize, \"%g\", static_cast<double>(__ret));\n"
				<< "    else if constexpr (std::is_same_v<R, std::string>) std::snprintf(outBuf, outSize, \"%s\", __ret.c_str());\n"
				<< "    else if constexpr (std::is_convertible_v<R, const char*>) std::snprintf(outBuf, outSize, \"%s\", __ret ? static_cast<const char*>(__ret) : \"\");\n"
				<< "    else std::snprintf(outBuf, outSize, \"Done\");\n"
				<< "  }\n";
		}
		src << "}\n";

		std::vector<std::string> dirs;
		if (!HSF.ProjectDir.empty()) dirs.push_back(HSF.ProjectDir);
		if (!dirs.empty()) FC.setIncludeDirs(dirs);
		if (!HSF.LibraryFiles.empty()) FC.setLibraryFiles(HSF.LibraryFiles);

		void* sym = FC.compileRawSymbol(exportSym, src.str(), exportSym);
		if (!sym) {
			response = "{\"ok\":false,\"error\":\"" + escapeJsonStr(FC.getLastError().empty() ? "C++ Graph Function compilation failed" : FC.getLastError()) + "\"}";
			return;
		}

		using GraphFnRaw = void(*)(const char* const* argv, int argc, ManagerVariableBridge* Local, ManagerVariableBridge* Global, char* outBuf, int outSize);
		auto rawFn = reinterpret_cast<GraphFnRaw>(sym);

		if (HMF.Handler.find("Global") == HMF.Handler.end()) {
			HMF.addHandler("Global");
		}
		HMF.Handler["Global"].RegisterDynamic(fnName, [rawFn, &HMV, scopeId](const std::vector<std::any>& args) -> std::any {
			ManagerVariable* gPtr = HMV.getHandlerPtr("Global");
			if (!gPtr) {
				HMV.defineGlobal();
				gPtr = HMV.getHandlerPtr("Global");
			}
			FlowScopeSession sess = HMV.buildScopeSession(gPtr, "", static_cast<int>(scopeId));
			ManagerVariableBridge lBridge = makeSessionBridge(sess);
			ManagerVariableBridge gBridge = gPtr->makeBridge();

			std::vector<std::string> strArgs;
			strArgs.reserve(args.size());
			for (const auto& a : args) strArgs.push_back(anyToString(a));
			std::vector<const char*> ptrs;
			ptrs.reserve(strArgs.size());
			for (const auto& s : strArgs) ptrs.push_back(s.c_str());

			char outBuf[2048] = {};
			rawFn(ptrs.data(), static_cast<int>(ptrs.size()), &lBridge, &gBridge, outBuf, sizeof(outBuf));
			return std::any(std::string(outBuf));
		});

		std::ostringstream addrHex;
		addrHex << "0x" << std::hex << std::uppercase << reinterpret_cast<uintptr_t>(sym);
		response = "{\"ok\":true,\"name\":\"" + escapeJsonStr(fnName) +
			"\",\"registeredIn\":\"Base Master (Global)\",\"address\":\"" + addrHex.str() + "\"}";
		return;
	}

	if (cmd == "run") {
		std::string FName = trim(decodeQueryField(ExtractPhrase(querry, "FName=")));
		auto gIt = HMF.Handler.find("Global");
		if (gIt == HMF.Handler.end() || !gIt->second.contains(FName)) {
			response = "Graph Function not compiled/registered in Base Master: " + FName;
			return;
		}
		std::vector<std::any> params = ExtractPara(querry);
		struct GfRunCtx {
			ManagerBase* mb;
			const std::string* fn;
			std::vector<std::any> params;
			std::string result;
		} ctx{ &gIt->second, &FName, std::move(params), "" };
		unsigned long trap = invokeSehThunk([](void* p) {
			auto* c = static_cast<GfRunCtx*>(p);
			c->result = anyToString(c->mb->Execute(*c->fn, c->params));
		}, &ctx);
		if (trap != 0) {
			response = formatSehTrapMessage(trap);
			return;
		}
		response = std::move(ctx.result);
		return;
	}

	response = "{\"ok\":false,\"error\":\"Unknown Graph Function command\"}";
}



