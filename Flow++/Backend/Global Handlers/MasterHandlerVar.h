#pragma once

#include <algorithm>
#include <cctype>
#include <cstring>
#include <functional>
#include <iostream>
#include <memory>
#include <sstream>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <vector>

#include "../Functionlity/ManagerVariable/ManagerVariable.h"

struct HandlerMasterVar;

struct FlowStructField {
	std::string name;
	std::string type = "double";     // int | float | double | char | string | bool | array | vector | matrix | <StructName>
	std::string elemType = "double"; // element type for array/vector/matrix
	std::string defaultVal = "";
	size_t rows = 3;
	size_t cols = 4;
};

struct FlowStructDef {
	std::string name;
	std::string dimension = "coding";
	std::vector<FlowStructField> fields;
};

struct FlowScopeSession {
	HandlerMasterVar* owner = nullptr;
	ManagerVariable* primary = nullptr;
	ManagerVariable* globalSpace = nullptr;
	std::vector<ManagerVariable*> searchOrder;
	std::unordered_set<ManagerVariable*> prioritizedSet;
	std::unordered_map<uint16_t, std::vector<ManagerVariable*>> peersByScope;
	uint16_t callerScopeId = 1;
	std::string activeVar = "Return";
	mutable std::unordered_map<std::string, FlowVarRefRaw> refSlots;

	ManagerVariable* lookupStructSpace(const std::string& spaceName) const;

	std::pair<ManagerVariable*, std::string> resolveTargetPath(const char* name) const {
		if (!name || !name[0]) return { primary, "" };
		std::string s(name);
		if (s == "Return") return { primary, s };

		// Direct lookup first (handles direct $field when primary IS a struct, or normal vars)
		for (ManagerVariable* sp : searchOrder) {
			if (sp && sp->isVarExisits(s)) return { sp, s };
		}

		// Dotted struct instance access from anywhere: e.g. $p1.hp or $p1.pos.x
		size_t dot = s.find('.');
		if (dot != std::string::npos && dot > 0 && dot + 1 < s.size()) {
			std::string instName = s.substr(0, dot);
			std::string leafKey = s.substr(dot + 1);
			if (ManagerVariable* inst = lookupStructSpace(instName)) {
				if (inst->scopeId <= callerScopeId) {
					return { inst, leafKey };
				}
			}
		}
		return { nullptr, s };
	}

	ManagerVariable* findTargetForExisting(const char* name) const {
		return resolveTargetPath(name).first;
	}

	bool getVar(const char* name, Var* outVal) const {
		if (!outVal || !name || !name[0]) return false;
		if (std::strcmp(name, "Return") == 0) {
			if (!primary || !primary->isVarExisits(name)) { *outVal = Var{}; return false; }
			*outVal = primary->getVar(name);
			return true;
		}
		auto [sp, key] = resolveTargetPath(name);
		if (sp && sp->isVarExisits(key)) {
			// If matched outside explicit Priority & primary at a shared peer scopeId, warn on ambiguity
			if (prioritizedSet.find(sp) == prioritizedSet.end() && sp != primary && sp != globalSpace && !sp->isStructInstance) {
				auto peerIt = peersByScope.find(sp->scopeId);
				if (peerIt != peersByScope.end() && peerIt->second.size() > 1) {
					int hits = 0;
					for (ManagerVariable* peer : peerIt->second) {
						if (peer && peer->isVarExisits(key)) ++hits;
					}
					if (hits > 1) {
						std::cerr << "[Flow Safety] Ambiguous variable '$" << key
							<< "' found in multiple scope " << sp->scopeId
							<< " spaces; add scope name to Priority.\n";
					}
				}
			}
			*outVal = sp->getVar(key);
			return true;
		}
		*outVal = Var{};
		return false;
	}

	template<typename T>
	void assignActive(T val) {
		const char* vname = activeVar.c_str();
		if (std::strcmp(vname, "Return") == 0) {
			if (!primary) return;
			using D = std::decay_t<T>;
			uint8_t wantType = static_cast<uint8_t>(VarIds::Int);
			if constexpr (std::is_same_v<D, bool>) wantType = static_cast<uint8_t>(VarIds::Bool);
			else if constexpr (std::is_same_v<D, char>) wantType = static_cast<uint8_t>(VarIds::Char);
			else if constexpr (std::is_same_v<D, float>) wantType = static_cast<uint8_t>(VarIds::Float);
			else if constexpr (std::is_same_v<D, double>) wantType = static_cast<uint8_t>(VarIds::Double);
			else if constexpr (std::is_arithmetic_v<D>) wantType = static_cast<uint8_t>(VarIds::Int);
			else if constexpr (std::is_convertible_v<T, const char*> || std::is_same_v<D, std::string>) {
				wantType = static_cast<uint8_t>(VarIds::String);
			}
			if (!primary->isVarExisits(vname)) {
				primary->createVar(vname, val, false);
			} else if (primary->getVar(vname).type != wantType) {
				primary->delVar(vname);
				primary->createVar(vname, val, false);
			} else {
				primary->setVar(vname, val);
			}
			return;
		}
		auto [found, key] = resolveTargetPath(vname);
		if (found) {
			if (found->isVarExisits(key)) found->setVar(key, val);
			else found->createVar(key, val, false);
		} else if (globalSpace) {
			globalSpace->createVar(vname, val, false);
		} else if (primary) {
			primary->createVar(vname, val, false);
		}
	}
};

struct HandlerMasterVar {
public:
	// Store unique_ptr so map rehashes never invalidate ManagerVariable* (LAdress) pointers.
	std::unordered_map<std::string, std::unique_ptr<ManagerVariable>> Handler;
	std::unordered_map<std::string, FlowStructDef> StructTemplates;

	inline void defineStruct(const FlowStructDef& def) {
		if (def.name.empty()) return;
		StructTemplates[def.name] = def;
	}

	inline void removeStruct(const std::string& name) {
		StructTemplates.erase(name);
	}

	inline const FlowStructDef* getStructDef(const std::string& name) const {
		auto it = StructTemplates.find(name);
		return (it != StructTemplates.end()) ? &it->second : nullptr;
	}

	static inline std::vector<std::string> parseBalancedContainerItems(const std::string& raw) {
		std::vector<std::string> out;
		std::string cur;
		int depth = 0;
		bool inQuote = false;
		char qChar = '\0';
		auto trimStr = [](const std::string& s) -> std::string {
			size_t a = s.find_first_not_of(" \t\r\n");
			size_t b = s.find_last_not_of(" \t\r\n");
			return (a == std::string::npos || b == std::string::npos) ? "" : s.substr(a, b - a + 1);
		};
		auto unquoteItem = [](const std::string& s) -> std::string {
			if (s.size() >= 2 && ((s.front() == '"' && s.back() == '"') || (s.front() == '\'' && s.back() == '\''))) {
				return s.substr(1, s.size() - 2);
			}
			return s;
		};
		auto flush = [&]() {
			std::string t = trimStr(cur);
			cur.clear();
			if (!t.empty()) out.push_back(unquoteItem(t));
		};
		std::string body = trimStr(raw);
		if (body.size() >= 2 && ((body.front() == '[' && body.back() == ']') || (body.front() == '{' && body.back() == '}'))) {
			body = body.substr(1, body.size() - 2);
		}
		for (size_t i = 0; i < body.size(); ++i) {
			char ch = body[i];
			if (!inQuote && (ch == '"' || ch == '\'')) {
				inQuote = true;
				qChar = ch;
				cur.push_back(ch);
				continue;
			}
			if (inQuote) {
				if (ch == '\\' && i + 1 < body.size()) {
					cur.push_back(ch);
					cur.push_back(body[++i]);
					continue;
				}
				if (ch == qChar) inQuote = false;
				cur.push_back(ch);
				continue;
			}
			if (ch == '[' || ch == '{' || ch == '(') { ++depth; cur.push_back(ch); continue; }
			if (ch == ']' || ch == '}' || ch == ')') { depth = std::max(0, depth - 1); cur.push_back(ch); continue; }
			if (depth == 0 && (ch == ',' || ch == ';' || ch == '\n' || ch == '\r')) {
				flush();
				continue;
			}
			cur.push_back(ch);
		}
		flush();
		return out;
	}

	inline bool instantiateStruct(
		const std::string& parentStruct,
		const std::string& instanceName,
		const std::string& hostSpace = "Global",
		uint16_t scopeId = 1,
		const std::unordered_map<std::string, std::string>& overrides = {},
		std::string* errOut = nullptr
	) {
		if (instanceName.empty() || parentStruct.empty()) {
			if (errOut) *errOut = "Parent Struct and Instance Name are required.";
			return false;
		}
		const FlowStructDef* def = getStructDef(parentStruct);
		if (!def) {
			if (errOut) *errOut = "Parent Struct not found: " + parentStruct;
			return false;
		}

		addHandler(instanceName, scopeId);
		ManagerVariable* instPtr = getHandlerPtr(instanceName);
		if (!instPtr) {
			if (errOut) *errOut = "Failed to allocate Struct instance space.";
			return false;
		}
		instPtr->clear();
		instPtr->global = false;
		instPtr->isStructTemplate = false;
		instPtr->isStructInstance = true;
		instPtr->parentStruct = parentStruct;
		instPtr->scopeId = scopeId;

		std::unordered_set<std::string> visitedStructs;
		visitedStructs.insert(parentStruct);

		std::function<void(const FlowStructDef&, const std::string&, int)> populateFields =
			[&](const FlowStructDef& sdef, const std::string& prefix, int depth) {
				if (depth > 8) return;
				for (const auto& f : sdef.fields) {
					if (f.name.empty()) continue;
					const std::string fullKey = prefix.empty() ? f.name : (prefix + "." + f.name);
					auto ovIt = overrides.find(fullKey);
					if (ovIt == overrides.end() && prefix.empty()) ovIt = overrides.find(f.name);
					const std::string rawVal = (ovIt != overrides.end()) ? ovIt->second : f.defaultVal;

					std::string ftLower = f.type;
					std::transform(ftLower.begin(), ftLower.end(), ftLower.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });

					// Nested struct member?
					if (const FlowStructDef* nested = getStructDef(f.type)) {
						Var sv{};
						sv.type = static_cast<uint8_t>(VarIds::Struct);
						std::string tag = f.type + " {}";
						instPtr->createVar(fullKey, "struct", false);
						instPtr->setVar(fullKey, tag.c_str());
						if (visitedStructs.insert(f.type).second) {
							populateFields(*nested, fullKey, depth + 1);
							visitedStructs.erase(f.type);
						}
						continue;
					}

					// Collection member (array / vector / matrix or vector<...> / array<...>)
					if (ftLower == "array" || ftLower == "vector" || ftLower == "matrix" ||
						ftLower.rfind("array<", 0) == 0 || ftLower.rfind("vector<", 0) == 0 || ftLower.rfind("matrix<", 0) == 0) {
						std::string cKind = (ftLower.rfind("matrix", 0) == 0) ? "matrix"
							: ((ftLower.rfind("vector", 0) == 0) ? "vector" : "array");
						std::string et = f.elemType;
						if (et.empty()) {
							size_t lt = f.type.find('<');
							size_t gt = f.type.rfind('>');
							et = (lt != std::string::npos && gt != std::string::npos && gt > lt + 1)
								? f.type.substr(lt + 1, gt - lt - 1)
								: "double";
						}
						std::vector<std::string> items = parseBalancedContainerItems(rawVal);
						if (isNumericContainerElemType(et)) {
							std::vector<double> nums;
							nums.reserve(items.size());
							for (const auto& s : items) {
								try { nums.push_back(std::stod(s)); } catch (...) { nums.push_back(0.0); }
							}
							size_t r = (cKind == "matrix") ? std::max<size_t>(1, f.rows) : 1;
							size_t c = (cKind == "matrix") ? std::max<size_t>(1, f.cols) : (f.cols > 0 ? f.cols : nums.size());
							instPtr->createContainer(fullKey, cKind, et, r, c, nums.data(), nums.size(), false, true);
						} else {
							size_t r = (cKind == "matrix") ? std::max<size_t>(1, f.rows) : 1;
							size_t c = (cKind == "matrix") ? std::max<size_t>(1, f.cols) : (f.cols > 0 ? f.cols : items.size());
							instPtr->createContainerStr(fullKey, cKind, et, r, c, items, false, true);
						}
						continue;
					}

					// Scalar member
					instPtr->createVar(fullKey, ftLower, false);
					if (!rawVal.empty()) {
						try {
							if (ftLower == "int" || ftLower == "long") instPtr->setVar(fullKey, std::stoi(rawVal));
							else if (ftLower == "float") instPtr->setVar(fullKey, std::stof(rawVal));
							else if (ftLower == "double") instPtr->setVar(fullKey, std::stod(rawVal));
							else if (ftLower == "char") instPtr->setVar(fullKey, rawVal[0]);
							else if (ftLower == "bool") instPtr->setVar(fullKey, (rawVal == "true" || rawVal == "1"));
							else instPtr->setVar(fullKey, rawVal.c_str());
						} catch (...) {}
					}
				}
			};

		populateFields(*def, "", 0);

		// Also mirror a struct handle in hostSpace (Global or Local)
		std::string hSp = hostSpace.empty() ? "Global" : hostSpace;
		if (hSp == "Global" && !getHandlerPtr("Global")) defineGlobal();
		if (ManagerVariable* hostPtr = getHandlerPtr(hSp)) {
			if (hostPtr != instPtr) {
				std::lock_guard<std::recursive_mutex> lk(hostPtr->mtx);
				hostPtr->delVar(instanceName);
				Var sv{};
				sv.type = static_cast<uint8_t>(VarIds::Struct);
				std::string summary = parentStruct + " (" + std::to_string(def->fields.size()) + " fields)";
				hostPtr->createVar(instanceName, "struct", false);
				hostPtr->setVar(instanceName, summary.c_str());
			}
		}
		return true;
	}

	inline void addHandler(const std::string& name, uint16_t scopeId = 1) {
		auto [it, inserted] = Handler.try_emplace(name, std::make_unique<ManagerVariable>());
		if (inserted && it->second) {
			it->second->global = (name == "Global");
			it->second->scopeId = (name == "Global") ? 0 : scopeId;
		}
	}

	inline ManagerVariable* getHandlerPtr(const std::string& name) {
		auto it = Handler.find(name);
		return (it != Handler.end()) ? it->second.get() : nullptr;
	}

	inline const ManagerVariable* getHandlerPtr(const std::string& name) const {
		auto it = Handler.find(name);
		return (it != Handler.end()) ? it->second.get() : nullptr;
	}

	inline bool containsPtr(const ManagerVariable* target) const {
		if (!target) return false;
		for (const auto& [name, space] : Handler) {
			if (space.get() == target) {
				return true;
			}
		}
		return false;
	}

	inline ManagerVariable getHandler(const std::string& name) {
		auto it = Handler.find(name);
		if (it == Handler.end() || !it->second) {
			return ManagerVariable{};
		}
		return *(it->second);
	}

	inline void defineGlobal() {
		addHandler("Global", 0);
		if (auto* g = getHandlerPtr("Global")) {
			g->global = true;
			g->scopeId = 0;
		}
	}

	inline void defineGpu() {
		addHandler("GPU", 0);
		if (auto* g = getHandlerPtr("GPU")) {
			g->global = false;
			g->scopeId = 0;
		}
	}

	inline FlowScopeSession buildScopeSession(
		ManagerVariable* primary,
		const std::string& priorityRaw = "",
		int callerScopeOverride = -1
	) {
		FlowScopeSession sess;
		sess.owner = this;
		sess.globalSpace = getHandlerPtr("Global");
		if (!sess.globalSpace) {
			defineGlobal();
			sess.globalSpace = getHandlerPtr("Global");
		}
		sess.primary = primary ? primary : sess.globalSpace;
		sess.callerScopeId = (callerScopeOverride >= 0)
			? static_cast<uint16_t>(callerScopeOverride)
			: (sess.primary ? sess.primary->scopeId : 1);

		std::unordered_set<ManagerVariable*> added;
		auto pushUnique = [&](ManagerVariable* sp, bool isPrio) {
			if (!sp) return;
			if (sp->scopeId > sess.callerScopeId) return; // Enforce scopeId ceiling!
			if (isPrio) sess.prioritizedSet.insert(sp);
			if (added.insert(sp).second) {
				sess.searchOrder.push_back(sp);
			}
		};

		// 1. Check Priority list FIRST (before scope walk), filtering out hidden scopes (> callerScopeId)
		if (!priorityRaw.empty()) {
			std::string cur;
			auto flushTok = [&]() {
				size_t a = cur.find_first_not_of(" \t\r\n");
				size_t b = cur.find_last_not_of(" \t\r\n");
				if (a != std::string::npos && b != std::string::npos) {
					std::string token = cur.substr(a, b - a + 1);
					if (auto* sp = getHandlerPtr(token)) {
						if (sp->scopeId > sess.callerScopeId) {
							std::cerr << "[Flow Safety] Priority scope '" << token << "' (scope "
								<< sp->scopeId << ") hidden from caller scope " << sess.callerScopeId << ".\n";
						} else {
							pushUnique(sp, true);
						}
					}
				}
				cur.clear();
			};
			for (char ch : priorityRaw) {
				if (ch == ',' || ch == '|' || ch == ';') flushTok();
				else cur.push_back(ch);
			}
			flushTok();
		}

		// 2. Primary space (if within caller scope)
		pushUnique(sess.primary, false);

		// 3. Remaining spaces with scopeId <= callerScopeId, sorted descending by scopeId (down to Global=0)
		std::vector<std::pair<std::string, ManagerVariable*>> candidates;
		for (const auto& [name, uptr] : Handler) {
			ManagerVariable* sp = uptr.get();
			if (!sp || sp->scopeId > sess.callerScopeId) continue;
			if (sp != sess.primary && sp != sess.globalSpace && sess.prioritizedSet.find(sp) == sess.prioritizedSet.end()) {
				sess.peersByScope[sp->scopeId].push_back(sp);
			}
			candidates.emplace_back(name, sp);
		}
		std::sort(candidates.begin(), candidates.end(), [](const auto& a, const auto& b) {
			if (a.second->scopeId != b.second->scopeId) return a.second->scopeId > b.second->scopeId;
			return a.first < b.first;
		});
		for (const auto& [_, sp] : candidates) {
			pushUnique(sp, false);
		}
		return sess;
	}
};

inline ManagerVariable* FlowScopeSession::lookupStructSpace(const std::string& spaceName) const {
	if (!owner) return nullptr;
	return owner->getHandlerPtr(spaceName);
}

namespace flow_session_ops {
inline void setC(void* ctx, const char* name) {
	static_cast<FlowScopeSession*>(ctx)->activeVar = name ? name : "";
}
inline void assignInt(void* ctx, int val) { static_cast<FlowScopeSession*>(ctx)->assignActive(val); }
inline void assignFloat(void* ctx, float val) { static_cast<FlowScopeSession*>(ctx)->assignActive(val); }
inline void assignDouble(void* ctx, double val) { static_cast<FlowScopeSession*>(ctx)->assignActive(val); }
inline void assignChar(void* ctx, char val) { static_cast<FlowScopeSession*>(ctx)->assignActive(val); }
inline void assignString(void* ctx, const char* val) { static_cast<FlowScopeSession*>(ctx)->assignActive(val ? val : ""); }
inline void assignBool(void* ctx, bool val) { static_cast<FlowScopeSession*>(ctx)->assignActive(val); }
inline void createVarTyped(void* ctx, const char* name, const char* type, bool constant) {
	auto* sess = static_cast<FlowScopeSession*>(ctx);
	ManagerVariable* dst = (name && std::strcmp(name, "Return") == 0) ? sess->primary : sess->globalSpace;
	if (dst) dst->createVar(std::string(name ? name : ""), std::string(type ? type : ""), constant);
}
inline void createVarVal(void* ctx, const char* name, const Var* val, bool constant) {
	if (!val || !name || !name[0]) return;
	auto* sess = static_cast<FlowScopeSession*>(ctx);
	ManagerVariable* dst = (std::strcmp(name, "Return") == 0) ? sess->primary : sess->globalSpace;
	if (!dst || dst->isVarExisits(name)) return;
	switch (val->type) {
	case static_cast<uint8_t>(VarIds::Char):   dst->createVar(name, val->Char, constant); break;
	case static_cast<uint8_t>(VarIds::Int):    dst->createVar(name, val->Int, constant); break;
	case static_cast<uint8_t>(VarIds::Float):  dst->createVar(name, val->Float, constant); break;
	case static_cast<uint8_t>(VarIds::Double): dst->createVar(name, val->Double, constant); break;
	case static_cast<uint8_t>(VarIds::String): dst->createVar(name, val->String ? val->String : "", constant); break;
	case static_cast<uint8_t>(VarIds::Bool):   dst->createVar(name, val->Bool, constant); break;
	default: break;
	}
}
inline bool isVarExists(void* ctx, const char* name) {
	auto* sess = static_cast<FlowScopeSession*>(ctx);
	auto [sp, key] = sess->resolveTargetPath(name);
	return sp && sp->isVarExisits(key);
}
inline void setVar(void* ctx, const char* name, const Var* val) {
	if (!val || !name || !name[0]) return;
	auto* sess = static_cast<FlowScopeSession*>(ctx);
	auto [target, key] = sess->resolveTargetPath(name);
	if (!target) {
		target = (std::strcmp(name, "Return") == 0) ? sess->primary : sess->globalSpace;
		key = name;
	}
	if (!target) return;
	auto applyTo = [&](ManagerVariable* dst) {
		switch (val->type) {
		case static_cast<uint8_t>(VarIds::Char):   dst->isVarExisits(key) ? dst->setVar(key, val->Char) : dst->createVar(key, val->Char, false); break;
		case static_cast<uint8_t>(VarIds::Int):    dst->isVarExisits(key) ? dst->setVar(key, val->Int) : dst->createVar(key, val->Int, false); break;
		case static_cast<uint8_t>(VarIds::Float):  dst->isVarExisits(key) ? dst->setVar(key, val->Float) : dst->createVar(key, val->Float, false); break;
		case static_cast<uint8_t>(VarIds::Double): dst->isVarExisits(key) ? dst->setVar(key, val->Double) : dst->createVar(key, val->Double, false); break;
		case static_cast<uint8_t>(VarIds::String): dst->isVarExisits(key) ? dst->setVar(key, val->String ? val->String : "") : dst->createVar(key, val->String ? val->String : "", false); break;
		case static_cast<uint8_t>(VarIds::Bool):   dst->isVarExisits(key) ? dst->setVar(key, val->Bool) : dst->createVar(key, val->Bool, false); break;
		default: break;
		}
	};
	applyTo(target);
}
inline bool getVar(void* ctx, const char* name, Var* outVal) {
	return static_cast<FlowScopeSession*>(ctx)->getVar(name, outVal);
}
inline void delVar(void* ctx, const char* name) {
	auto* sess = static_cast<FlowScopeSession*>(ctx);
	auto [target, key] = sess->resolveTargetPath(name);
	if (target) target->delVar(key);
}
inline void onWarning(const char* msg) {
	if (msg && msg[0]) std::cerr << msg << "\n";
}
inline void createContainer(void* ctx, const char* name, const char* kind, const char* elemType, size_t rows, size_t cols, const double* initVals, size_t count, bool constant) {
	if (!name || !name[0]) return;
	auto* sess = static_cast<FlowScopeSession*>(ctx);
	auto [dst, key] = sess->resolveTargetPath(name);
	if (!dst) {
		dst = (sess->globalSpace ? sess->globalSpace : sess->primary);
		key = name;
	}
	if (dst) dst->createContainer(key, kind ? kind : "array", elemType ? elemType : "double", rows, cols, initVals, count, constant, false);
}
inline size_t getContainerRows(void* ctx, const char* name) {
	auto* sess = static_cast<FlowScopeSession*>(ctx);
	auto [dst, key] = sess->resolveTargetPath(name);
	return dst ? dst->getContainerRows(key) : 0;
}
inline size_t getContainerCols(void* ctx, const char* name) {
	auto* sess = static_cast<FlowScopeSession*>(ctx);
	auto [dst, key] = sess->resolveTargetPath(name);
	return dst ? dst->getContainerCols(key) : 0;
}
inline size_t getContainerSize(void* ctx, const char* name) {
	auto* sess = static_cast<FlowScopeSession*>(ctx);
	auto [dst, key] = sess->resolveTargetPath(name);
	return dst ? dst->getContainerSize(key) : 0;
}
inline double getContainerAt(void* ctx, const char* name, size_t idx) {
	auto* sess = static_cast<FlowScopeSession*>(ctx);
	auto [dst, key] = sess->resolveTargetPath(name);
	return dst ? dst->getContainerAt(key, idx) : 0.0;
}
inline void setContainerAt(void* ctx, const char* name, size_t idx, double val) {
	auto* sess = static_cast<FlowScopeSession*>(ctx);
	auto [dst, key] = sess->resolveTargetPath(name);
	if (dst) dst->setContainerAt(key, idx, val);
}
inline double getMatrixAt(void* ctx, const char* name, size_t r, size_t c) {
	auto* sess = static_cast<FlowScopeSession*>(ctx);
	auto [dst, key] = sess->resolveTargetPath(name);
	return dst ? dst->getMatrixAt(key, r, c) : 0.0;
}
inline void setMatrixAt(void* ctx, const char* name, size_t r, size_t c, double val) {
	auto* sess = static_cast<FlowScopeSession*>(ctx);
	auto [dst, key] = sess->resolveTargetPath(name);
	if (dst) dst->setMatrixAt(key, r, c, val);
}
inline void pushContainer(void* ctx, const char* name, double val) {
	auto* sess = static_cast<FlowScopeSession*>(ctx);
	auto [dst, key] = sess->resolveTargetPath(name);
	if (dst) dst->pushContainer(key, val);
}
inline void resizeContainer(void* ctx, const char* name, size_t rows, size_t cols) {
	auto* sess = static_cast<FlowScopeSession*>(ctx);
	auto [dst, key] = sess->resolveTargetPath(name);
	if (dst) dst->resizeContainer(key, rows, cols);
}
inline const char* getContainerStrAt(void* ctx, const char* name, size_t idx) {
	auto* sess = static_cast<FlowScopeSession*>(ctx);
	auto [dst, key] = sess->resolveTargetPath(name);
	return dst ? dst->getContainerStrAt(key, idx) : "";
}
inline void setContainerStrAt(void* ctx, const char* name, size_t idx, const char* val) {
	auto* sess = static_cast<FlowScopeSession*>(ctx);
	auto [dst, key] = sess->resolveTargetPath(name);
	if (dst) dst->setContainerStrAt(key, idx, val ? val : "");
}
inline const char* getMatrixStrAt(void* ctx, const char* name, size_t r, size_t c) {
	auto* sess = static_cast<FlowScopeSession*>(ctx);
	auto [dst, key] = sess->resolveTargetPath(name);
	return dst ? dst->getMatrixStrAt(key, r, c) : "";
}
inline void setMatrixStrAt(void* ctx, const char* name, size_t r, size_t c, const char* val) {
	auto* sess = static_cast<FlowScopeSession*>(ctx);
	auto [dst, key] = sess->resolveTargetPath(name);
	if (dst) dst->setMatrixStrAt(key, r, c, val ? val : "");
}
inline void pushContainerStr(void* ctx, const char* name, const char* val) {
	auto* sess = static_cast<FlowScopeSession*>(ctx);
	auto [dst, key] = sess->resolveTargetPath(name);
	if (dst) dst->pushContainerStr(key, val ? val : "");
}
inline void* internVarRef(void* ctx, void* mvSelf, const char* name) {
	auto* sess = static_cast<FlowScopeSession*>(ctx);
	const std::string key(name ? name : "");
	auto [it, inserted] = sess->refSlots.emplace(key, FlowVarRefRaw{ mvSelf, "" });
	it->second.mv = mvSelf;
	it->second.name = it->first.c_str();
	return &it->second;
}
inline const ManagerVariableOps& getOps() {
	static const ManagerVariableOps ops{
		&setC, &assignInt, &assignFloat, &assignDouble, &assignChar, &assignString, &assignBool,
		&createVarTyped, &createVarVal, &isVarExists, &setVar, &getVar, &delVar, &onWarning,
		&createContainer, &getContainerRows, &getContainerCols, &getContainerSize,
		&getContainerAt, &setContainerAt, &getMatrixAt, &setMatrixAt, &pushContainer, &resizeContainer,
		&getContainerStrAt, &setContainerStrAt, &getMatrixStrAt, &setMatrixStrAt, &pushContainerStr,
		&internVarRef
	};
	return ops;
}
} // namespace flow_session_ops

inline ManagerVariableBridge makeSessionBridge(FlowScopeSession& sess) {
	return ManagerVariableBridge{ &sess, &flow_session_ops::getOps() };
}