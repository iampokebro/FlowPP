#pragma once

#include <iostream>
#include <string>

#include "Global Handlers/HandlerMasterFunction.h"
#include "Global Handlers/MasterHandlerVar.h"
#include "Global Handlers/HandlerSmartFunction.h"

#include "Cores/SmartFunction/StringParser.h"
#include "Functionlity/LoaderAbstract/LoaderAbstract.h"
#include "DefinationMaster.h"

extern std::vector<std::string> LoadFiles;
extern std::string LocalSaveFile;

/// Calls
/// Func = Normal Function
/// sFunc = Smart Function
/// Var = Variables
/// Calls

struct DataManager {
public:

	HandlerMasterFunction HMF{}; ///Grand Father Of Function Handler
	HandlerMasterVar HMV{}; /// Grand Father Of Varaiable Handler
	HandlerSmartFunction HSF{}; /// Father Of Smart Function
	LoaderAbstract LA{}; // Global Abstract Unit

	void init() {
		HMF.defineGlobal();
		HMV.defineGlobal();
	}

	void Manage(std::string& querry, std::string& respone) {
		std::string Call = ExtractPhrase(querry, "Call=");
		if (Call == "Func") defFunc(querry, respone, HMF, &LA, LocalSaveFile); // normal + lazy-loaded builtin function
		else if (Call == "iFunc") initSFunc(querry, respone, HSF, HMF);
		else if (Call == "sFunc") exeSFunc(querry, respone, HSF, HMF, HMV);
		else if (Call == "lSFunc") listSFuncs(respone, HSF);
		else if (Call == "lSpace") LocalSpace(querry, respone, HMV);
		else if (Call == "lSpaces") listVarSpaces(respone, HMV);
		else if (Call == "lvSpace") LVarSpace(querry, respone, HMV);
		else if (Call == "proj") handleProjectCommand(querry, respone, HSF, LA, LoadFiles, LocalSaveFile, &HMF);
		else if (Call == "ws") handleWorkspaceCommand(querry, respone);
		else if (Call == "cNode") handleCodeNodeCommand(querry, respone, HMF, HSF, LA);
		else if (Call == "lCFunc") listCustomFunctions(respone);
		else if (Call == "lineExec") executeLineInstruction(querry, respone, HMV, HSF);
		else if (Call == "logs") {
			std::string cmd = ExtractPhrase(querry, "CMD=");
			if (cmd == "clear") {
				flow_logs::clearLogs();
				respone = "Successful";
			} else {
				uint64_t since = 0;
				std::string sStr = ExtractPhrase(querry, "Since=");
				if (!sStr.empty()) {
					try { since = std::stoull(sStr); } catch (...) {}
				}
				respone = flow_logs::fetchLogsJsonSince(since);
			}
		}
		else {
			return;
		}
	}

};