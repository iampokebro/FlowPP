#pragma once

#include <atomic>
#include <cctype>
#include <cstdint>
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <iomanip>
#include <memory>
#include <mutex>
#include <sstream>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <vector>

#include <clang-c/Index.h>

#include "BuiltinMarshaller.h"
#include "Cores/SmartFunction/SmartFunction.h"
#include "Functionlity/FlyCompiler/flyCompiler.hpp"
#include "Functionlity/LoaderAbstract/LoaderAbstract.h"
#include "Global Handlers/HandlerMasterFunction.h"
#include "PlatformPaths.h"

extern FlyCompiler FC;
extern std::string DllFolder;

struct CustomFuncEntry {
	std::string name;
	std::string codeNode;
	uint16_t scopeId = 1;
	std::string returnType;      // simplified spelling for UI & marshaller
	std::string returnFullType;  // exact C++ result spelling for fn pointer cast
	std::vector<std::array<std::string, 3>> params; // [baseType, argName, isConst]
	std::vector<std::string> paramFullTypes;        // exact C++ parameter spellings
	std::string headerPath;
	uintptr_t fnAddr = 0;
	uintptr_t slotAddr = 0;      // address of stable std::atomic<void*>* slot for safe hot-reload
	bool isSearchCallable = false;
	std::string description;
};

struct CustomCodeNodeModule {
	std::string codeNodeName;
	uint16_t scopeId = 1;
	std::string safeFileName;
	std::string headerPath;
	std::string code;
	std::vector<CustomFuncEntry> functions;
};

struct CodeNodeCompileResult {
	bool ok = false;
	std::string error;
	std::string codeNode;
	uint16_t scopeId = 1;
	std::string headerPath;
	std::vector<CustomFuncEntry> functions;
};

inline std::string sanitizeCodeNodeFileName(const std::string& raw) {
	std::string out;
	out.reserve(raw.size());
	for (unsigned char c : raw) {
		if (std::isalnum(c) || c == '_' || c == '-') {
			out.push_back(static_cast<char>(c));
		} else if (std::isspace(c)) {
			out.push_back('_');
		}
	}
	if (out.empty()) out = "CodeNode";
	return out;
}

inline std::filesystem::path resolveCodeNodesDir() {
	namespace fs = std::filesystem;
	std::error_code ec;
	fs::path base = DllFolder.empty()
		? (flow_paths::getAppDataDir() / "CodeNodes")
		: (fs::path(DllFolder) / "CodeNodes");
	fs::create_directories(base, ec);
	return base;
}

inline std::vector<std::string> splitPriorityTokens(const std::string& raw) {
	std::vector<std::string> out;
	std::string cur;
	auto flush = [&]() {
		std::string t = trim(cur);
		if (!t.empty()) out.push_back(t);
		cur.clear();
	};
	for (char ch : raw) {
		if (ch == ',' || ch == '|' || ch == ';') flush();
		else cur.push_back(ch);
	}
	flush();
	return out;
}

class CustomCodeNodeManager {
public:
	std::mutex mtx;
	std::atomic<uint64_t> registryVersion{ 1 };
	std::unordered_map<std::string, CustomCodeNodeModule> modulesByNode;
	// Stable heap slots keyed by "ModuleName::FuncName" so recompiling never leaves stale pointers
	std::unordered_map<std::string, std::unique_ptr<std::atomic<void*>>> callSlots;

	uintptr_t getOrUpdateSlotLocked(const std::string& codeNode, const std::string& fnName, uintptr_t liveAddr) {
		const std::string key = codeNode + "::" + fnName;
		auto& slot = callSlots[key];
		if (!slot) {
			slot = std::make_unique<std::atomic<void*>>(reinterpret_cast<void*>(liveAddr));
		} else {
			slot->store(reinterpret_cast<void*>(liveAddr), std::memory_order_release);
		}
		return reinterpret_cast<uintptr_t>(slot.get());
	}

	std::vector<CustomFuncEntry> listAllFunctions() {
		std::lock_guard<std::mutex> lock(mtx);
		std::vector<CustomFuncEntry> out;
		for (const auto& [_, mod] : modulesByNode) {
			for (const auto& fn : mod.functions) {
				out.push_back(fn);
			}
		}
		std::sort(out.begin(), out.end(), [](const CustomFuncEntry& a, const CustomFuncEntry& b) {
			if (a.codeNode != b.codeNode) return a.codeNode < b.codeNode;
			return a.name < b.name;
		});
		return out;
	}

	void removeCodeNodeLocked(const std::string& codeNodeName, HandlerMasterFunction& HMF) {
		auto modIt = modulesByNode.find(codeNodeName);
		if (modIt == modulesByNode.end()) return;
		std::unordered_set<std::string> removedNames;
		for (const auto& f : modIt->second.functions) {
			removedNames.insert(f.name);
			auto sIt = callSlots.find(codeNodeName + "::" + f.name);
			if (sIt != callSlots.end() && sIt->second) {
				sIt->second->store(nullptr, std::memory_order_release);
			}
		}
		modulesByNode.erase(modIt);

		// Rebind remaining module fallback in HMF["Custom"] if another module shares that name
		auto customIt = HMF.Handler.find("Custom");
		if (customIt != HMF.Handler.end()) {
			for (const auto& fnName : removedNames) {
				bool stillExists = false;
				for (const auto& [_, otherMod] : modulesByNode) {
					for (const auto& f : otherMod.functions) {
						if (f.name == fnName && f.isSearchCallable) {
							stillExists = true;
							break;
						}
					}
					if (stillExists) break;
				}
				if (!stillExists) {
					customIt->second.Unregister(fnName);
				}
			}
		}
		++registryVersion;
	}

	void removeCodeNode(const std::string& codeNodeName, HandlerMasterFunction& HMF) {
		std::lock_guard<std::mutex> lock(mtx);
		removeCodeNodeLocked(codeNodeName, HMF);
	}

	void clearAll(HandlerMasterFunction& HMF) {
		std::lock_guard<std::mutex> lock(mtx);
		std::vector<std::string> names;
		names.reserve(modulesByNode.size());
		for (const auto& [k, _] : modulesByNode) names.push_back(k);
		for (const auto& name : names) {
			removeCodeNodeLocked(name, HMF);
		}
		modulesByNode.clear();
		callSlots.clear();
		HMF.Handler.erase("Custom");
		++registryVersion;
	}
};

inline CustomCodeNodeManager& getCustomCodeNodeManager() {
	static CustomCodeNodeManager mgr;
	return mgr;
}

inline std::vector<CustomFuncEntry> extractCodeNodeFunctionsViaClang(
	const std::string& codeNodeName,
	uint16_t scopeId,
	const std::string& headerPath,
	const std::vector<std::string>& extraIncludeDirs
) {
	std::vector<CustomFuncEntry> extracted;
	CXIndex index = clang_createIndex(0, 0);
	if (!index) return extracted;

	std::vector<std::string> sysDirs = LoaderAbstract::collectGlobalSystemIncludeDirs();
	std::vector<std::string> argStrings = LoaderAbstract::collectClangParseArgs(extraIncludeDirs, sysDirs);

	std::vector<const char*> cArgs;
	cArgs.reserve(argStrings.size());
	for (const auto& s : argStrings) cArgs.push_back(s.c_str());

	CXTranslationUnit tu = nullptr;
	CXErrorCode err = clang_parseTranslationUnit2(
		index,
		headerPath.c_str(),
		cArgs.data(),
		static_cast<int>(cArgs.size()),
		nullptr,
		0,
		CXTranslationUnit_SkipFunctionBodies | CXTranslationUnit_DetailedPreprocessingRecord,
		&tu
	);
	if (err != CXError_Success || !tu) {
		if (tu) clang_disposeTranslationUnit(tu);
		clang_disposeIndex(index);
		return extracted;
	}

	struct VisitCtx {
		std::string codeNodeName;
		uint16_t scopeId;
		std::string targetFileLower;
		std::string headerPath;
		std::vector<CustomFuncEntry>* out;
		std::unordered_set<std::string> seenNames;
	} ctx;
	ctx.codeNodeName = codeNodeName;
	ctx.scopeId = scopeId;
	ctx.targetFileLower = LoaderAbstract::toLowerCopy(std::filesystem::path(headerPath).filename().string());
	ctx.headerPath = headerPath;
	ctx.out = &extracted;

	CXCursor rootCursor = clang_getTranslationUnitCursor(tu);
	clang_visitChildren(
		rootCursor,
		[](CXCursor cursor, CXCursor parent, CXClientData clientData) -> CXChildVisitResult {
			auto* c = static_cast<VisitCtx*>(clientData);
			if (clang_getCursorKind(cursor) != CXCursor_FunctionDecl) {
				return CXChildVisit_Recurse;
			}
			if (clang_getCursorKind(parent) != CXCursor_TranslationUnit) {
				return CXChildVisit_Continue;
			}

			CXSourceLocation loc = clang_getCursorLocation(cursor);
			CXFile cfile = nullptr;
			clang_getSpellingLocation(loc, &cfile, nullptr, nullptr, nullptr);
			CXString fstr = clang_getFileName(cfile);
			const char* rawFname = clang_getCString(fstr);
			std::string fileLower = rawFname
				? LoaderAbstract::toLowerCopy(std::filesystem::path(rawFname).filename().string())
				: "";
			clang_disposeString(fstr);
			if (fileLower != c->targetFileLower) {
				return CXChildVisit_Continue;
			}

			CXString nameStr = clang_getCursorSpelling(cursor);
			const char* rawName = clang_getCString(nameStr);
			std::string fnName = rawName ? rawName : "";
			clang_disposeString(nameStr);

			if (fnName.empty() || fnName[0] == '_' || fnName.rfind("operator", 0) == 0 || fnName == "main") {
				return CXChildVisit_Continue;
			}
			if (clang_Cursor_getNumTemplateArguments(cursor) > 0) {
				return CXChildVisit_Continue;
			}

			CXType fnType = clang_getCursorType(cursor);
			if (clang_isFunctionTypeVariadic(fnType)) {
				return CXChildVisit_Continue;
			}
			if (!c->seenNames.insert(fnName).second) {
				return CXChildVisit_Continue;
			}

			CustomFuncEntry entry;
			entry.name = fnName;
			entry.codeNode = c->codeNodeName;
			entry.scopeId = c->scopeId;
			entry.headerPath = c->headerPath;

			CXType retType = clang_getResultType(fnType);
			CXString retSpell = clang_getTypeSpelling(retType);
			entry.returnFullType = clang_getCString(retSpell) ? clang_getCString(retSpell) : "void";
			clang_disposeString(retSpell);
			entry.returnType = entry.returnFullType;

			CXString rawDesc = clang_Cursor_getRawCommentText(cursor);
			const char* descC = clang_getCString(rawDesc);
			if (descC) entry.description = descC;
			clang_disposeString(rawDesc);

			int nargs = clang_Cursor_getNumArguments(cursor);
			if (nargs < 0) nargs = 0;
			entry.params.resize(nargs);
			entry.paramFullTypes.resize(nargs);

			for (int i = 0; i < nargs; ++i) {
				CXCursor argCursor = clang_Cursor_getArgument(cursor, i);
				CXString argName = clang_getCursorDisplayName(argCursor);
				const char* aName = clang_getCString(argName);
				entry.params[i][1] = (aName && aName[0]) ? aName : ("arg" + std::to_string(i));
				clang_disposeString(argName);

				CXType argType = clang_getCursorType(argCursor);
				CXString fullSpell = clang_getTypeSpelling(argType);
				entry.paramFullTypes[i] = clang_getCString(fullSpell) ? clang_getCString(fullSpell) : "auto";
				clang_disposeString(fullSpell);

				bool isRef = (argType.kind == CXType_LValueReference || argType.kind == CXType_RValueReference);
				CXType baseType = isRef ? clang_getPointeeType(argType) : argType;
				entry.params[i][2] = clang_isConstQualifiedType(argType) ? "true" : "false";

				CXString baseSpell = clang_getTypeSpelling(baseType);
				entry.params[i][0] = clang_getCString(baseSpell) ? clang_getCString(baseSpell) : entry.paramFullTypes[i];
				clang_disposeString(baseSpell);
			}

			c->out->push_back(std::move(entry));
			return CXChildVisit_Continue;
		},
		&ctx
	);

	clang_disposeTranslationUnit(tu);
	clang_disposeIndex(index);
	return extracted;
}

inline bool expandCustomBangCallsAndHeaders(
	std::string& code,
	std::vector<std::string>& extraIncludes,
	uint16_t callerScopeId,
	const std::string& priorityRaw,
	std::string& errorOut
);

inline CodeNodeCompileResult compileAndRegisterCodeNode(
	const std::string& rawCodeNodeName,
	const std::string& code,
	HandlerMasterFunction& HMF,
	const std::vector<std::string>& extraIncludeDirs = {},
	uint16_t scopeId = 1,
	const std::string& priorityRaw = ""
) {
	CodeNodeCompileResult res;
	std::string codeNodeName = trim(rawCodeNodeName);
	if (codeNodeName.empty()) codeNodeName = "CustomModule";
	res.codeNode = codeNodeName;
	res.scopeId = scopeId;

	const std::string safeName = sanitizeCodeNodeFileName(codeNodeName);
	const std::filesystem::path codeNodesDir = resolveCodeNodesDir();
	const std::filesystem::path hdrFile = codeNodesDir / (safeName + ".hpp");
	res.headerPath = hdrFile.generic_string();

	{
		std::ofstream out(hdrFile, std::ios::trunc);
		if (!out.is_open()) {
			res.error = "Unable to write Code Node file: " + res.headerPath;
			return res;
		}
		out << "#pragma once\n" << code << "\n";
	}

	std::vector<CustomFuncEntry> entries = extractCodeNodeFunctionsViaClang(codeNodeName, scopeId, res.headerPath, extraIncludeDirs);

	std::string expandedUserCode = code;
	std::vector<std::string> extraHeaders;
	std::string bangErr;
	if (!expandCustomBangCallsAndHeaders(expandedUserCode, extraHeaders, scopeId, priorityRaw, bangErr)) {
		res.error = bangErr;
		return res;
	}

	std::string tuSrc = "#include <cstdint>\n#include <iostream>\n#include <sstream>\n#include <string>\n#include <vector>\n#include <cmath>\n#include <algorithm>\n";
	for (const auto& inc : extraHeaders) {
		tuSrc += "#include " + inc + "\n";
	}
	tuSrc += expandedUserCode;
	tuSrc += "\n#include <cstdint>\n#include <cstdlib>\n#include <cstdio>\n#include <cstring>\n#include <string>\n#include <type_traits>\n";
	tuSrc += "#if defined(_WIN32)\n#define FLOW_CN_EXPORT __declspec(dllexport)\n#else\n#define FLOW_CN_EXPORT __attribute__((visibility(\"default\")))\n#endif\n";
	tuSrc += "extern \"C\" FLOW_CN_EXPORT int __flow_cn_ping() { return 1; }\n";

	std::vector<std::string> syms;
	syms.push_back("__flow_cn_ping");

	struct SymSlot {
		int ptrIdx = -1;
		int rawIdx = -1;
	};
	std::vector<SymSlot> slots(entries.size());

	for (size_t i = 0; i < entries.size(); ++i) {
		const CustomFuncEntry& e = entries[i];
		std::string ptrSym = "__flow_cn_ptr_" + std::to_string(i);
		slots[i].ptrIdx = static_cast<int>(syms.size());
		syms.push_back(ptrSym);

		std::string paramSig;
		for (size_t k = 0; k < e.paramFullTypes.size(); ++k) {
			if (k > 0) paramSig += ", ";
			paramSig += e.paramFullTypes[k];
		}

		tuSrc += "extern \"C\" FLOW_CN_EXPORT void* " + ptrSym + "() { return reinterpret_cast<void*>(static_cast<"
			+ e.returnFullType + "(*)(" + paramSig + ")>(&" + e.name + ")); }\n";

		bool callable = isValidBuiltinIdentifier(e.name) && isBuiltinTypeSupported(e.returnType, true);
		if (callable) {
			for (const auto& p : e.params) {
				if (!isBuiltinTypeSupported(p[0], false)) {
					callable = false;
					break;
				}
			}
		}
		if (callable) {
			FunctionData fd{};
			fd.Name = e.name;
			fd.Type = e.returnType;
			fd.Parameter = e.params;
			std::string rawSym = "__flow_cn_raw_" + std::to_string(i);
			slots[i].rawIdx = static_cast<int>(syms.size());
			syms.push_back(rawSym);
			tuSrc += buildBuiltinWrapperBody(fd, rawSym, &e.paramFullTypes, "FLOW_CN_EXPORT");
		}
	}

	if (!extraIncludeDirs.empty()) {
		FC.setIncludeDirs(extraIncludeDirs);
	}

	static std::atomic<size_t> s_cnSeq{ 0 };
	const std::string unitId = "cn_" + safeName + "_" + std::to_string(++s_cnSeq);
	std::vector<void*> addrs;
	if (!FC.compileUnitAndLookupMany(unitId, tuSrc, syms, addrs)) {
		res.error = FC.getLastError();
		if (res.error.empty()) res.error = "Code Node compilation failed";
		return res;
	}

	if (HMF.Handler.find("Custom") == HMF.Handler.end()) {
		HMF.addHandler("Custom");
	}

	auto& mgr = getCustomCodeNodeManager();
	{
		std::lock_guard<std::mutex> lock(mgr.mtx);
		mgr.removeCodeNodeLocked(codeNodeName, HMF);

		ManagerBase& customMB = HMF.Handler["Custom"];
		CustomCodeNodeModule mod;
		mod.codeNodeName = codeNodeName;
		mod.scopeId = scopeId;
		mod.safeFileName = safeName;
		mod.headerPath = res.headerPath;
		mod.code = code;

		for (size_t i = 0; i < entries.size(); ++i) {
			CustomFuncEntry& e = entries[i];
			e.scopeId = scopeId;
			if (slots[i].ptrIdx >= 0 && static_cast<size_t>(slots[i].ptrIdx) < addrs.size() && addrs[slots[i].ptrIdx]) {
				using PtrGetter = void* (*)();
				auto getter = reinterpret_cast<PtrGetter>(addrs[slots[i].ptrIdx]);
				e.fnAddr = reinterpret_cast<uintptr_t>(getter());
				e.slotAddr = mgr.getOrUpdateSlotLocked(codeNodeName, e.name, e.fnAddr);
			}
			if (slots[i].rawIdx >= 0 && static_cast<size_t>(slots[i].rawIdx) < addrs.size() && addrs[slots[i].rawIdx]) {
				auto rawFn = reinterpret_cast<DynamicBuiltinRawFn>(addrs[slots[i].rawIdx]);
				bindDynamicRawFunction(customMB, e.name, rawFn);
				bindDynamicRawFunction(customMB, codeNodeName + "::" + e.name, rawFn);
				e.isSearchCallable = true;
			}
			mod.functions.push_back(e);
		}
		mgr.modulesByNode[codeNodeName] = std::move(mod);
		++mgr.registryVersion;
	}

	res.ok = true;
	res.functions = std::move(entries);
	return res;
}

enum class BangResolveStatus {
	NotFoundAnywhere,
	Found,
	HiddenScope,
	Ambiguous
};

inline BangResolveStatus resolveCustomFuncByScopeAndPriority(
	const std::unordered_map<std::string, CustomCodeNodeModule>& modulesByNode,
	const std::string& modQualifier,
	const std::string& fnName,
	uint16_t callerScopeId,
	const std::vector<std::string>& priorityTokens,
	CustomFuncEntry& outEntry,
	std::string& detailOut
) {
	if (!modQualifier.empty()) {
		auto mIt = modulesByNode.find(modQualifier);
		if (mIt == modulesByNode.end()) return BangResolveStatus::NotFoundAnywhere;
		const CustomCodeNodeModule& mod = mIt->second;
		for (const auto& f : mod.functions) {
			if (f.name == fnName && f.fnAddr != 0) {
				if (mod.scopeId > callerScopeId) {
					detailOut = "Scope violation: !" + modQualifier + "::" + fnName +
						" belongs to scope " + std::to_string(mod.scopeId) +
						" (> caller scope " + std::to_string(callerScopeId) + ")";
					return BangResolveStatus::HiddenScope;
				}
				outEntry = f;
				return BangResolveStatus::Found;
			}
		}
		return BangResolveStatus::NotFoundAnywhere;
	}

	// 1. Check Priority list FIRST (filtering out modules above callerScopeId)
	for (const std::string& prioMod : priorityTokens) {
		auto mIt = modulesByNode.find(prioMod);
		if (mIt == modulesByNode.end()) continue;
		const CustomCodeNodeModule& mod = mIt->second;
		if (mod.scopeId > callerScopeId) continue;
		for (const auto& f : mod.functions) {
			if (f.name == fnName && f.fnAddr != 0) {
				outEntry = f;
				return BangResolveStatus::Found;
			}
		}
	}

	// 2. Walk scopeId downward from callerScopeId down to 0, collecting highest visible scope hits
	int bestScope = -1;
	std::vector<const CustomFuncEntry*> bestHits;
	const CustomCodeNodeModule* hiddenSample = nullptr;

	for (const auto& [_, mod] : modulesByNode) {
		for (const auto& f : mod.functions) {
			if (f.name != fnName || f.fnAddr == 0) continue;
			if (mod.scopeId > callerScopeId) {
				if (!hiddenSample || mod.scopeId < hiddenSample->scopeId) hiddenSample = &mod;
				continue;
			}
			const int s = static_cast<int>(mod.scopeId);
			if (s > bestScope) {
				bestScope = s;
				bestHits.clear();
				bestHits.push_back(&f);
			} else if (s == bestScope) {
				bestHits.push_back(&f);
			}
		}
	}

	if (bestHits.size() == 1) {
		outEntry = *bestHits[0];
		return BangResolveStatus::Found;
	}
	if (bestHits.size() > 1) {
		std::string names;
		for (size_t i = 0; i < bestHits.size(); ++i) {
			if (i > 0) names += ", ";
			names += bestHits[i]->codeNode;
		}
		detailOut = "Ambiguous call !" + fnName + "(): found in multiple scope " +
			std::to_string(bestScope) + " modules [" + names +
			"]. Add module to Priority or use !" + bestHits[0]->codeNode + "::" + fnName + "()";
		return BangResolveStatus::Ambiguous;
	}
	if (hiddenSample) {
		detailOut = "Scope violation: !" + fnName + "() is inside hidden Code Node '" +
			hiddenSample->codeNodeName + "' (scope " + std::to_string(hiddenSample->scopeId) +
			" > caller scope " + std::to_string(callerScopeId) + ")";
		return BangResolveStatus::HiddenScope;
	}
	return BangResolveStatus::NotFoundAnywhere;
}

inline bool expandCustomBangCallsAndHeaders(
	std::string& code,
	std::vector<std::string>& extraIncludes,
	uint16_t callerScopeId,
	const std::string& priorityRaw,
	std::string& errorOut
) {
	errorOut.clear();
	auto& mgr = getCustomCodeNodeManager();
	std::unordered_map<std::string, CustomCodeNodeModule> snapshot;
	{
		std::lock_guard<std::mutex> lock(mgr.mtx);
		if (mgr.modulesByNode.empty()) return true;
		snapshot = mgr.modulesByNode;
	}

	const std::vector<std::string> prioTokens = splitPriorityTokens(priorityRaw);

	auto isIdentStart = [](char c) {
		return std::isalpha(static_cast<unsigned char>(c)) || c == '_';
	};
	auto isIdentChar = [](char c) {
		return std::isalnum(static_cast<unsigned char>(c)) || c == '_';
	};

	std::string out;
	out.reserve(code.size() + 64);
	std::unordered_set<std::string> addedHeaders;
	for (const auto& inc : extraIncludes) addedHeaders.insert(inc);

	const size_t n = code.size();
	size_t i = 0;
	while (i < n) {
		char c = code[i];
		if (c == '/' && i + 1 < n && code[i + 1] == '/') {
			size_t end = code.find('\n', i);
			if (end == std::string::npos) end = n;
			out.append(code, i, end - i);
			i = end;
			continue;
		}
		if (c == '/' && i + 1 < n && code[i + 1] == '*') {
			size_t end = code.find("*/", i + 2);
			end = (end == std::string::npos) ? n : (end + 2);
			out.append(code, i, end - i);
			i = end;
			continue;
		}
		if (c == '"' || c == '\'') {
			char quote = c;
			out.push_back(c);
			++i;
			while (i < n) {
				char qc = code[i];
				out.push_back(qc);
				++i;
				if (qc == '\\' && i < n) {
					out.push_back(code[i]);
					++i;
					continue;
				}
				if (qc == quote) break;
			}
			continue;
		}
		// Match !funcName( OR !ModuleName::funcName(
		if (c == '!' && i + 1 < n && isIdentStart(code[i + 1])) {
			size_t j = i + 1;
			while (j < n && isIdentChar(code[j])) ++j;
			std::string firstIdent = code.substr(i + 1, j - (i + 1));
			std::string modQual;
			std::string fnName = firstIdent;

			if (j + 2 < n && code[j] == ':' && code[j + 1] == ':' && isIdentStart(code[j + 2])) {
				size_t k = j + 2;
				while (k < n && isIdentChar(code[k])) ++k;
				modQual = firstIdent;
				fnName = code.substr(j + 2, k - (j + 2));
				j = k;
			}

			size_t ws = j;
			while (ws < n && (code[ws] == ' ' || code[ws] == '\t')) ++ws;

			if (ws < n && code[ws] == '(') {
				CustomFuncEntry e;
				std::string detail;
				BangResolveStatus status = resolveCustomFuncByScopeAndPriority(
					snapshot, modQual, fnName, callerScopeId, prioTokens, e, detail
				);
				if (status == BangResolveStatus::HiddenScope || status == BangResolveStatus::Ambiguous) {
					errorOut = detail;
					return false;
				}
				if (status == BangResolveStatus::Found && e.slotAddr != 0) {
					std::string paramSig;
					bool needsHeader = !isBuiltinTypeSupported(e.returnType, true);
					for (size_t k = 0; k < e.paramFullTypes.size(); ++k) {
						if (k > 0) paramSig += ", ";
						paramSig += e.paramFullTypes[k];
						if (k < e.params.size() && !isBuiltinTypeSupported(e.params[k][0], false)) {
							needsHeader = true;
						}
					}
					if (needsHeader && !e.headerPath.empty() && addedHeaders.insert(e.headerPath).second) {
						extraIncludes.push_back("\"" + e.headerPath + "\"");
					}
					std::ostringstream slotHex;
					slotHex << "0x" << std::hex << std::uppercase << static_cast<unsigned long long>(e.slotAddr) << "ULL";
					out += "(*reinterpret_cast<" + e.returnFullType + "(*)(" + paramSig +
						")>(*reinterpret_cast<void* const volatile*>(static_cast<std::uintptr_t>(" + slotHex.str() + "))))";
					i = j;
					continue;
				}
			}
		}

		out.push_back(c);
		++i;
	}
	code = std::move(out);
	return true;
}

namespace detail {
struct BangExpandHookRegistrar {
	BangExpandHookRegistrar() {
		getBangExpandHook() = &expandCustomBangCallsAndHeaders;
	}
};
inline BangExpandHookRegistrar g_bangExpandHookRegistrar{};
}
