#pragma once

#include <algorithm>
#include <cctype>
#include <cstring>
#include <iostream>
#include <memory>
#include <sstream>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <vector>

#include "../Functionlity/ManagerVariable/ManagerVariable.h"

struct FlowScopeSession {
	ManagerVariable* primary = nullptr;
	ManagerVariable* globalSpace = nullptr;
	std::vector<ManagerVariable*> searchOrder;
	std::unordered_set<ManagerVariable*> prioritizedSet;
	std::unordered_map<uint16_t, std::vector<ManagerVariable*>> peersByScope;
	uint16_t callerScopeId = 1;
	std::string activeVar = "Return";

	ManagerVariable* findTargetForExisting(const char* name) const {
		if (!name || !name[0]) return primary;
		if (std::strcmp(name, "Return") == 0) return primary;
		for (ManagerVariable* sp : searchOrder) {
			if (sp && sp->isVarExisits(name)) return sp;
		}
		return nullptr;
	}

	bool getVar(const char* name, Var* outVal) const {
		if (!outVal || !name || !name[0]) return false;
		if (std::strcmp(name, "Return") == 0) {
			if (!primary || !primary->isVarExisits(name)) { *outVal = Var{}; return false; }
			*outVal = primary->getVar(name);
			return true;
		}
		for (ManagerVariable* sp : searchOrder) {
			if (!sp || !sp->isVarExisits(name)) continue;
			// If matched outside explicit Priority & primary at a shared peer scopeId, warn on ambiguity
			if (prioritizedSet.find(sp) == prioritizedSet.end() && sp != primary && sp != globalSpace) {
				auto peerIt = peersByScope.find(sp->scopeId);
				if (peerIt != peersByScope.end() && peerIt->second.size() > 1) {
					int hits = 0;
					for (ManagerVariable* peer : peerIt->second) {
						if (peer && peer->isVarExisits(name)) ++hits;
					}
					if (hits > 1) {
						std::cerr << "[Flow Safety] Ambiguous variable '$" << name
							<< "' found in multiple scope " << sp->scopeId
							<< " spaces; add scope name to Priority.\n";
					}
				}
			}
			*outVal = sp->getVar(name);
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
			if (!primary->isVarExisits(vname)) primary->createVar(vname, val, false);
			else primary->setVar(vname, val);
			return;
		}
		if (ManagerVariable* found = findTargetForExisting(vname)) {
			found->setVar(vname, val);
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

	inline FlowScopeSession buildScopeSession(
		ManagerVariable* primary,
		const std::string& priorityRaw = "",
		int callerScopeOverride = -1
	) {
		FlowScopeSession sess;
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
	return static_cast<FlowScopeSession*>(ctx)->findTargetForExisting(name) != nullptr;
}
inline void setVar(void* ctx, const char* name, const Var* val) {
	if (!val || !name || !name[0]) return;
	auto* sess = static_cast<FlowScopeSession*>(ctx);
	ManagerVariable* target = sess->findTargetForExisting(name);
	if (!target) target = (std::strcmp(name, "Return") == 0) ? sess->primary : sess->globalSpace;
	if (!target) return;
	auto applyTo = [&](ManagerVariable* dst) {
		switch (val->type) {
		case static_cast<uint8_t>(VarIds::Char):   dst->isVarExisits(name) ? dst->setVar(name, val->Char) : dst->createVar(name, val->Char, false); break;
		case static_cast<uint8_t>(VarIds::Int):    dst->isVarExisits(name) ? dst->setVar(name, val->Int) : dst->createVar(name, val->Int, false); break;
		case static_cast<uint8_t>(VarIds::Float):  dst->isVarExisits(name) ? dst->setVar(name, val->Float) : dst->createVar(name, val->Float, false); break;
		case static_cast<uint8_t>(VarIds::Double): dst->isVarExisits(name) ? dst->setVar(name, val->Double) : dst->createVar(name, val->Double, false); break;
		case static_cast<uint8_t>(VarIds::String): dst->isVarExisits(name) ? dst->setVar(name, val->String ? val->String : "") : dst->createVar(name, val->String ? val->String : "", false); break;
		case static_cast<uint8_t>(VarIds::Bool):   dst->isVarExisits(name) ? dst->setVar(name, val->Bool) : dst->createVar(name, val->Bool, false); break;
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
	if (ManagerVariable* target = sess->findTargetForExisting(name)) target->delVar(name);
}
inline void onWarning(const char* msg) {
	if (msg && msg[0]) std::cerr << msg << "\n";
}
inline const ManagerVariableOps& getOps() {
	static const ManagerVariableOps ops{
		&setC, &assignInt, &assignFloat, &assignDouble, &assignChar, &assignString, &assignBool,
		&createVarTyped, &createVarVal, &isVarExists, &setVar, &getVar, &delVar, &onWarning
	};
	return ops;
}
} // namespace flow_session_ops

inline ManagerVariableBridge makeSessionBridge(FlowScopeSession& sess) {
	return ManagerVariableBridge{ &sess, &flow_session_ops::getOps() };
}