#pragma once

#include <cstring>
#include <string>

#include <vector>

inline bool isValidSpacePointer(const HandlerMasterVar& HMV, uintptr_t addr) {
	if (addr == 0) return false;
	const auto* target = reinterpret_cast<const ManagerVariable*>(addr);
	return HMV.containsPtr(target);
}

/// querry = "Call=Func&para={1, 2, 3}&type={int, float, int}&FName=Addition"
inline void defFunc(std::string& querry, std::string& respone, HandlerMasterFunction& HMF) {

	querry = CefURIDecode(querry, true, static_cast<cef_uri_unescape_rule_t>(
		UU_NORMAL | UU_SPACES |
		UU_URL_SPECIAL_CHARS_EXCEPT_PATH_SEPARATORS |
		UU_PATH_SEPARATORS
		)).ToString();

	std::vector<std::any> parameters = ExtractPara(querry);
	std::string FName = ExtractPhrase(querry, "FName=");
	
	auto it = HMF.Handler.find("Global");
	if (it == HMF.Handler.end()) return;

	respone = anyToString(it->second.Execute(FName, parameters));
	return;
}
///"Call=iFunc&FName=Name&FGroup=NULL&RType=int&Import=a long string&Code=A Long String"
inline void initSFunc(std::string& querry, std::string& respone, HandlerSmartFunction& HSF, HandlerMasterFunction& HMF) {
	std::string FuncName = ExtractPhrase(querry, "FName=");
	std::string FuncGroup = ExtractPhrase(querry, "FGroup=");
	std::string retType = ExtractPhrase(querry, "RType=");
	std::string Imports = ExtractPhrase(querry, "Import=");
	std::string Code = ExtractPhrase(querry, "Code=");

	if (!Imports.empty()) {
		Imports = CefURIDecode(Imports, true, static_cast<cef_uri_unescape_rule_t>(
			UU_NORMAL | UU_SPACES |
			UU_URL_SPECIAL_CHARS_EXCEPT_PATH_SEPARATORS |
			UU_PATH_SEPARATORS
			)).ToString();
		Replace(Imports, "%0A", "\n");
	}

	if (!Code.empty()) {
		Code = CefURIDecode(Code, true, static_cast<cef_uri_unescape_rule_t>(
			UU_NORMAL | UU_SPACES |
			UU_URL_SPECIAL_CHARS_EXCEPT_PATH_SEPARATORS |
			UU_PATH_SEPARATORS
			)).ToString();
		Replace(Code, "%0A", "\n");
	}

	const bool alreadyExists = HSF.Handler.find(FuncName) != HSF.Handler.end();
	if (HSF.addFunction(FuncName, FuncGroup, retType, Imports, Code, HMF.getHandlerRef("FUNCTION"))) {
		respone = alreadyExists ? "Updated" : "Successful";
	}
	else respone = "Unable To Register Function";
}

///"Call=sFunc&FName=Name&LAdress=uintptr_t"
inline void exeSFunc(
	std::string& querry,
	std::string& respone,
	HandlerSmartFunction& HSF,
	HandlerMasterFunction& HMF,
	HandlerMasterVar& HMV
) {
	std::string FuncName = ExtractPhrase(querry, "FName=");
	std::string ld = ExtractPhrase(querry, "LAdress=");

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

	HSF.exeFunction(FuncName, LAdress, HMF.getHandlerRef("FUNCTION"), HMV, respone);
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
	std::string json = "[";
	bool first = true;
	for (const auto& [vname, v] : space.Handler) {
		if (!first) json += ",";
		first = false;
		json += "{\"Name\":\"" + escapeJsonStr(vname) +
			"\",\"Type\":\"" + varTypeLower(v.type) +
			"\",\"Value\":\"" + escapeJsonStr(formatVarValue(v)) + "\"}";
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
		HMV.addHandler(sname);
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
		auto ct = space.Handler.find(vname);
		if (ct != space.Handler.end()) {
			response = "Variable Already Exists: " + vname;
			return;
		}

		std::string type = urlDecodeSimple(ExtractPhrase(querry, "Type="));
		std::string val = urlDecodeSimple(ExtractPhrase(querry, "Val="));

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
		if (!space.isVarExisits(vname)) {
			response = "Variable Not Found: " + vname;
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
	else if (cmd == "S") {
		auto ct = space.Handler.find(vname);
		if (ct == space.Handler.end()) {
			response = "Variable Not Found: " + vname;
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


