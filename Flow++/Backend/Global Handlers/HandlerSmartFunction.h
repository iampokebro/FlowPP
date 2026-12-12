#pragma once

#include <iostream>
#include <string>
#include <cstring>
#include <unordered_map>

#include "../Cores/SmartFunction/SmartFunction.h"
#include "../Functionlity/FlyCompiler/flyCompiler.hpp"
#include "MasterHandlerVar.h"

extern FlyCompiler FC;

struct HandlerSmartFunction {
	std::unordered_map<std::string, Function> Handler;
	std::vector<std::string> GlobalIncludes;
	std::unordered_map<std::string, std::vector<std::string>> IncludeGroups;
	std::vector<std::string> LibraryFiles;
	std::string ProjectDir;
	bool IncludeEntireProject = false;

	void syncCompilerIncludeDirs() {
		std::vector<std::string> dirs;
		if (!ProjectDir.empty()) dirs.push_back(ProjectDir);
		FC.setIncludeDirs(dirs);
		if (!LibraryFiles.empty()) FC.setLibraryFiles(LibraryFiles);
	}

public:
	std::string lastError;

	bool addFunction(
		std::string& FuncName,
		std::string& FuncGroup,
		std::string& retType,
		std::string& Imports,
		std::string& Code,
		ManagerBase& MB,
		uint16_t scopeId = 1,
		const std::string& priority = ""
	) {
		syncCompilerIncludeDirs();
		lastError.clear();

		auto it = Handler.find(FuncName);
		if (it != Handler.end()) {
			Function Fn = it->second;
			Fn.FuncGroup = FuncGroup;
			Fn.retType = retType;
			Fn.Imports = Imports;
			Fn.Code = Code;
			Fn.scopeId = scopeId;
			Fn.Priority = priority;
			Fn.ExportSymbol.clear();
			Fn.Local = nullptr;
			Fn.Global = nullptr;
			Fn.Compile(1, 1, GlobalIncludes, IncludeGroups, ProjectDir, IncludeEntireProject);
			if (!Fn.CompileError.empty()) { lastError = Fn.CompileError; return false; }
			if (!FC.compileFunction(MB, FuncName, FuncGroup, Fn.Code, Fn.ExportSymbol)) { lastError = FC.getLastError(); return false; }
			it->second = std::move(Fn);
			return true;
		}

		Function Fn{};
		Fn.FuncName = FuncName;
		Fn.FuncGroup = FuncGroup;
		Fn.retType = retType;
		Fn.Imports = Imports;
		Fn.Code = Code;
		Fn.scopeId = scopeId;
		Fn.Priority = priority;
		Fn.Compile(1, 1, GlobalIncludes, IncludeGroups, ProjectDir, IncludeEntireProject);
		if (!Fn.CompileError.empty()) { lastError = Fn.CompileError; return false; }

		if (!FC.compileFunction(MB, FuncName, FuncGroup, Fn.Code, Fn.ExportSymbol)) { lastError = FC.getLastError(); return false; }
		Handler[FuncName] = std::move(Fn);
		return true;
	}

	void exeFunction(
		std::string& FuncName,
		uintptr_t LocalAddress,
		ManagerBase& MB,
		HandlerMasterVar& hmv,
		std::string& response,
		const std::string& runtimePriority = "",
		int runtimeScope = -1
	) {
		auto it = Handler.find(FuncName);
		if (it == Handler.end()) {
			response = "SmartFunction not found: " + FuncName;
			return;
		}

		ManagerVariable* localPtr = reinterpret_cast<ManagerVariable*>(LocalAddress);
		if (!localPtr || (reinterpret_cast<uintptr_t>(localPtr) % alignof(ManagerVariable)) != 0 || !hmv.containsPtr(localPtr)) {
			std::cerr << "Invalid or stale LocalAddress for " << FuncName << ": 0x"
				<< std::hex << LocalAddress << std::dec << "\n";
			response = "Invalid LocalAddress";
			return;
		}

		ManagerVariable* globalPtr = hmv.getHandlerPtr("Global");
		if (!globalPtr) {
			hmv.defineGlobal();
			globalPtr = hmv.getHandlerPtr("Global");
		}

		it->second.initManagerVar(localPtr);

		const std::string& effPriority = runtimePriority.empty() ? it->second.Priority : runtimePriority;
		const int effScope = (runtimeScope >= 0) ? runtimeScope : static_cast<int>(it->second.scopeId);
		FlowScopeSession session = hmv.buildScopeSession(localPtr, effPriority, effScope);
		ManagerVariableBridge localBridge = makeSessionBridge(session);
		ManagerVariableBridge globalBridge = globalPtr->makeBridge();

		MB.Execute(FuncName, { &localBridge, &globalBridge });

		it->second.Local = nullptr;
		it->second.Global = nullptr;

		if (auto retIt = localPtr->Handler.find("Return"); retIt != localPtr->Handler.end()) {
			std::string retStr;
			switch (retIt->second.type) {
			case static_cast<uint8_t>(VarIds::Int):    retStr = std::to_string(retIt->second.Int); break;
			case static_cast<uint8_t>(VarIds::Float):  retStr = std::to_string(retIt->second.Float); break;
			case static_cast<uint8_t>(VarIds::Double): retStr = std::to_string(retIt->second.Double); break;
			case static_cast<uint8_t>(VarIds::Char):   retStr = std::string(1, retIt->second.Char); break;
			case static_cast<uint8_t>(VarIds::Bool):   retStr = retIt->second.Bool ? "true" : "false"; break;
			case static_cast<uint8_t>(VarIds::String): retStr = (retIt->second.String ? retIt->second.String : ""); break;
			default: break;
			}
			if (!it->second.retType.empty() && it->second.retType != "void") {
				response = std::move(retStr);
				return;
			}
		}

		response = "Successful";
	}
};