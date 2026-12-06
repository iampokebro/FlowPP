#pragma once

#include <cstring>
#include <iostream>
#include <memory>
#include <string>
#include <unordered_map>

#include "../Functionlity/ManagerVariable/ManagerVariable.h"

struct HandlerMasterVar {
public:
	// Store unique_ptr so map rehashes never invalidate ManagerVariable* (LAdress) pointers.
	std::unordered_map<std::string, std::unique_ptr<ManagerVariable>> Handler;

	inline void addHandler(const std::string& name) {
		Handler.try_emplace(name, std::make_unique<ManagerVariable>());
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
		addHandler("Global");
		if (auto* g = getHandlerPtr("Global")) {
			g->global = true;
		}
	}
};