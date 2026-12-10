#pragma once

#include <chrono>
#include <ctime>
#include <filesystem>
#include <fstream>
#include <iomanip>
#include <sstream>
#include <string>
#include <unordered_map>
#include <vector>

#include "Cores/SmartFunction/StringParser.h"
#include "PlatformPaths.h"

namespace flow_ws {

inline std::string defaultSystemRoot() {
#if defined(_WIN32)
	return "C:/";
#else
	return "/";
#endif
}

inline std::filesystem::path getDebugCacheDir() {
	return flow_paths::getAppDataDir() / "Cache" / "Workspace";
}

inline std::filesystem::path getWorkspaceMetaPath() {
	return flow_paths::getAppDataDir() / "flowpp_workspace_meta.json";
}

inline std::string readTextFile(const std::filesystem::path& p, bool* outOk = nullptr) {
	std::ifstream in(p, std::ios::binary);
	if (!in.is_open()) {
		if (outOk) *outOk = false;
		return "";
	}
	std::ostringstream ss;
	ss << in.rdbuf();
	if (outOk) *outOk = true;
	return ss.str();
}

inline bool writeTextFile(const std::filesystem::path& p, const std::string& content) {
	std::error_code ec;
	if (p.has_parent_path()) {
		std::filesystem::create_directories(p.parent_path(), ec);
	}
	std::ofstream out(p, std::ios::binary | std::ios::trunc);
	if (!out.is_open()) return false;
	out.write(content.data(), static_cast<std::streamsize>(content.size()));
	return out.good();
}

inline std::string isoUtcNow() {
	auto now = std::chrono::system_clock::now();
	std::time_t t = std::chrono::system_clock::to_time_t(now);
	std::tm tmVal{};
#if defined(_WIN32)
	gmtime_s(&tmVal, &t);
#else
	gmtime_r(&t, &tmVal);
#endif
	char buf[32] = {};
	std::strftime(buf, sizeof(buf), "%Y-%m-%dT%H:%M:%SZ", &tmVal);
	return std::string(buf);
}

inline std::string extractJsonStringField(const std::string& json, const std::string& key, const std::string& fallback = "") {
	const std::string pat = "\"" + key + "\"";
	size_t pos = json.find(pat);
	if (pos == std::string::npos) return fallback;
	pos = json.find(':', pos + pat.size());
	if (pos == std::string::npos) return fallback;
	pos = json.find('"', pos + 1);
	if (pos == std::string::npos) return fallback;
	++pos;
	std::string out;
	while (pos < json.size()) {
		char c = json[pos++];
		if (c == '\\' && pos < json.size()) {
			char n = json[pos++];
			switch (n) {
			case 'n': out.push_back('\n'); break;
			case 'r': out.push_back('\r'); break;
			case 't': out.push_back('\t'); break;
			case '"': out.push_back('"'); break;
			case '\\': out.push_back('\\'); break;
			case '/': out.push_back('/'); break;
			default: out.push_back(n); break;
			}
		} else if (c == '"') {
			break;
		} else {
			out.push_back(c);
		}
	}
	return out;
}

inline bool extractJsonBoolField(const std::string& json, const std::string& key, bool fallback) {
	const std::string pat = "\"" + key + "\"";
	size_t pos = json.find(pat);
	if (pos == std::string::npos) return fallback;
	pos = json.find(':', pos + pat.size());
	if (pos == std::string::npos) return fallback;
	pos = json.find_first_not_of(" \t\r\n", pos + 1);
	if (pos == std::string::npos) return fallback;
	if (json.compare(pos, 4, "true") == 0) return true;
	if (json.compare(pos, 5, "false") == 0) return false;
	return fallback;
}

struct WorkspaceAppMeta {
	std::string mode = "debug"; // "debug" | "release"
	bool autoLoadCache = false;
	std::string projectsRoot = defaultSystemRoot();
	std::string lastProjectDir = "";
};

inline WorkspaceAppMeta loadWorkspaceAppMeta() {
	WorkspaceAppMeta meta;
	bool ok = false;
	std::string raw = readTextFile(getWorkspaceMetaPath(), &ok);
	if (!ok || raw.empty()) return meta;
	std::string m = extractJsonStringField(raw, "mode", "debug");
	meta.mode = (m == "release") ? "release" : "debug";
	meta.autoLoadCache = extractJsonBoolField(raw, "autoLoadCache", false);
	std::string r = extractJsonStringField(raw, "projectsRoot", "");
	if (!r.empty()) meta.projectsRoot = r;
	meta.lastProjectDir = extractJsonStringField(raw, "lastProjectDir", "");
	return meta;
}

inline void saveWorkspaceAppMeta(const WorkspaceAppMeta& meta, std::string(*escapeFn)(const std::string&)) {
	std::string json = "{\n";
	json += "  \"mode\": \"" + escapeFn(meta.mode) + "\",\n";
	json += "  \"autoLoadCache\": " + std::string(meta.autoLoadCache ? "true" : "false") + ",\n";
	json += "  \"projectsRoot\": \"" + escapeFn(meta.projectsRoot) + "\",\n";
	json += "  \"lastProjectDir\": \"" + escapeFn(meta.lastProjectDir) + "\"\n";
	json += "}\n";
	writeTextFile(getWorkspaceMetaPath(), json);
}

inline std::filesystem::path normalizeProjectDirPath(const std::string& rawPath) {
	namespace fs = std::filesystem;
	std::string clean = trim(rawPath);
	if (clean.empty()) return {};
	fs::path p(clean);
	if (p.has_extension() && p.extension() == ".flow") {
		p = p.parent_path();
	}
	return p.lexically_normal();
}

inline std::string updateFolderRootCatalogJson(
	const std::filesystem::path& parentRoot,
	const std::filesystem::path& projectDir,
	const std::string& globalScope,
	const std::string& includesJsonArr,
	const std::string& libsJsonArr,
	const std::string& nodesCount,
	const std::string& wiresCount,
	std::string(*escapeFn)(const std::string&)
) {
	namespace fs = std::filesystem;
	const fs::path catalogPath = parentRoot / "flowpp_projects.json";
	std::string existingRaw = readTextFile(catalogPath);

	struct ProjEntry {
		std::string name;
		std::string path;
		std::string nodeCount = "0";
		std::string wireCount = "0";
		std::string globalScope = "1";
		std::string updatedAt;
	};
	std::vector<ProjEntry> entries;

	// Scan existing "projects": { ... } entries cleanly without discarding sibling folders
	size_t projBlockPos = existingRaw.find("\"projects\"");
	if (projBlockPos != std::string::npos) {
		size_t braceStart = existingRaw.find('{', projBlockPos);
		if (braceStart != std::string::npos) {
			size_t cur = braceStart + 1;
			while (cur < existingRaw.size()) {
				size_t q1 = existingRaw.find('"', cur);
				if (q1 == std::string::npos) break;
				size_t closeTop = existingRaw.find('}', cur);
				if (closeTop != std::string::npos && closeTop < q1) break;
				size_t q2 = existingRaw.find('"', q1 + 1);
				if (q2 == std::string::npos) break;
				std::string pName = existingRaw.substr(q1 + 1, q2 - q1 - 1);
				size_t objStart = existingRaw.find('{', q2);
				size_t objEnd = (objStart != std::string::npos) ? existingRaw.find('}', objStart) : std::string::npos;
				if (objStart == std::string::npos || objEnd == std::string::npos) break;
				std::string sub = existingRaw.substr(objStart, objEnd - objStart + 1);
				ProjEntry pe;
				pe.name = pName;
				pe.path = extractJsonStringField(sub, "path", "");
				pe.nodeCount = extractJsonStringField(sub, "nodeCount", "0");
				pe.wireCount = extractJsonStringField(sub, "wireCount", "0");
				pe.globalScope = extractJsonStringField(sub, "globalScope", "1");
				pe.updatedAt = extractJsonStringField(sub, "updatedAt", "");
				entries.push_back(std::move(pe));
				cur = objEnd + 1;
			}
		}
	}

	// Also auto-discover any sibling project folders under parentRoot containing definitions.flow
	std::error_code ec;
	if (fs::exists(parentRoot, ec) && fs::is_directory(parentRoot, ec)) {
		for (const auto& dirEnt : fs::directory_iterator(parentRoot, fs::directory_options::skip_permission_denied, ec)) {
			if (!dirEnt.is_directory(ec)) continue;
			if (!fs::exists(dirEnt.path() / "definitions.flow", ec)) continue;
			std::string cname = dirEnt.path().filename().string();
			std::string cpath = dirEnt.path().generic_string();
			bool found = false;
			for (auto& pe : entries) {
				if (pe.name == cname) { found = true; break; }
			}
			if (!found) {
				ProjEntry pe;
				pe.name = cname;
				pe.path = cpath;
				entries.push_back(std::move(pe));
			}
		}
	}

	const std::string projName = projectDir.filename().empty()
		? projectDir.generic_string()
		: projectDir.filename().string();
	const std::string nowStr = isoUtcNow();
	bool updated = false;
	for (auto& pe : entries) {
		if (pe.name == projName) {
			pe.path = projectDir.generic_string();
			pe.nodeCount = nodesCount.empty() ? "0" : nodesCount;
			pe.wireCount = wiresCount.empty() ? "0" : wiresCount;
			pe.globalScope = globalScope.empty() ? "1" : globalScope;
			pe.updatedAt = nowStr;
			updated = true;
			break;
		}
	}
	if (!updated) {
		ProjEntry pe;
		pe.name = projName;
		pe.path = projectDir.generic_string();
		pe.nodeCount = nodesCount.empty() ? "0" : nodesCount;
		pe.wireCount = wiresCount.empty() ? "0" : wiresCount;
		pe.globalScope = globalScope.empty() ? "1" : globalScope;
		pe.updatedAt = nowStr;
		entries.push_back(std::move(pe));
	}

	std::string out = "{\n";
	out += "  \"version\": 1,\n";
	out += "  \"projectsRoot\": \"" + escapeFn(parentRoot.generic_string()) + "\",\n";
	out += "  \"lastProject\": \"" + escapeFn(projName) + "\",\n";
	out += "  \"globalProperties\": {\n";
	out += "    \"globalScope\": \"" + escapeFn(globalScope.empty() ? "1" : globalScope) + "\",\n";
	out += "    \"sfuncIncludes\": " + (includesJsonArr.empty() ? "[]" : includesJsonArr) + ",\n";
	out += "    \"loadedBuiltinLibs\": " + (libsJsonArr.empty() ? "[]" : libsJsonArr) + "\n";
	out += "  },\n";
	out += "  \"projects\": {\n";
	for (size_t i = 0; i < entries.size(); ++i) {
		const auto& pe = entries[i];
		out += "    \"" + escapeFn(pe.name) + "\": {\n";
		out += "      \"path\": \"" + escapeFn(pe.path) + "\",\n";
		out += "      \"nodeCount\": \"" + escapeFn(pe.nodeCount) + "\",\n";
		out += "      \"wireCount\": \"" + escapeFn(pe.wireCount) + "\",\n";
		out += "      \"globalScope\": \"" + escapeFn(pe.globalScope) + "\",\n";
		out += "      \"updatedAt\": \"" + escapeFn(pe.updatedAt) + "\"\n";
		out += (i + 1 < entries.size()) ? "    },\n" : "    }\n";
	}
	out += "  }\n}\n";

	writeTextFile(catalogPath, out);
	return catalogPath.generic_string();
}

} // namespace flow_ws
