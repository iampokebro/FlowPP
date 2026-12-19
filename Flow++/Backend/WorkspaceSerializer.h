#pragma once

#include <algorithm>
#include <cctype>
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

inline std::filesystem::path getDefaultSpaceDir() {
	std::error_code ec;
	std::filesystem::path dir = flow_paths::getWritableDataDir() / "Space";
	std::filesystem::create_directories(dir / "coding", ec);
	std::filesystem::create_directories(dir / "gpu", ec);
	return dir;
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
	std::string masterDir = "";
	std::vector<std::string> recentProjects;
};

inline void recordRecentProject(WorkspaceAppMeta& meta, const std::string& rawDir) {
	namespace fs = std::filesystem;
	std::string clean = trim(rawDir);
	if (clean.empty()) return;
	std::string norm = fs::path(clean).lexically_normal().generic_string();
	while (norm.size() > 3 && norm.back() == '/') norm.pop_back();
	std::vector<std::string> next;
	next.push_back(norm);
	for (const auto& item : meta.recentProjects) {
		std::string cur = item;
		while (cur.size() > 3 && cur.back() == '/') cur.pop_back();
		if (cur != norm && !cur.empty()) {
			next.push_back(cur);
			if (next.size() >= 10) break;
		}
	}
	meta.recentProjects = std::move(next);
}

inline std::string normalizeComparablePath(const std::string& rawDir) {
	namespace fs = std::filesystem;
	std::string clean = trim(rawDir);
	if (clean.empty()) return "";
	std::string norm = fs::path(clean).lexically_normal().generic_string();
	while (norm.size() > 3 && norm.back() == '/') norm.pop_back();
	return norm;
}

inline void removeRecentProject(WorkspaceAppMeta& meta, const std::string& rawDir) {
	std::string target = normalizeComparablePath(rawDir);
	if (target.empty()) return;
	auto sameTarget = [&](const std::string& candidate) {
		std::string norm = normalizeComparablePath(candidate);
		if (norm.size() != target.size()) return false;
		for (size_t i = 0; i < norm.size(); ++i) {
			if (std::tolower(static_cast<unsigned char>(norm[i])) != std::tolower(static_cast<unsigned char>(target[i]))) return false;
		}
		return true;
	};
	std::vector<std::string> filtered;
	for (const auto& item : meta.recentProjects) {
		if (!item.empty() && !sameTarget(item)) filtered.push_back(item);
	}
	meta.recentProjects = std::move(filtered);
	if (sameTarget(meta.lastProjectDir)) meta.lastProjectDir.clear();
	std::string masterNorm = normalizeComparablePath(meta.masterDir);
	if (sameTarget(meta.masterDir) || masterNorm.rfind(target + "/", 0) == 0) {
		meta.masterDir = getDefaultSpaceDir().generic_string();
	}
}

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
	meta.masterDir = extractJsonStringField(raw, "masterDir", "");

	size_t rpPos = raw.find("\"recentProjects\"");
	if (rpPos != std::string::npos) {
		size_t arrStart = raw.find('[', rpPos);
		size_t arrEnd = (arrStart != std::string::npos) ? raw.find(']', arrStart) : std::string::npos;
		if (arrStart != std::string::npos && arrEnd != std::string::npos) {
			size_t cur = arrStart + 1;
			while (cur < arrEnd) {
				size_t q1 = raw.find('"', cur);
				if (q1 == std::string::npos || q1 >= arrEnd) break;
				size_t i = q1 + 1;
				std::string item;
				while (i < arrEnd) {
					char c = raw[i++];
					if (c == '\\' && i < arrEnd) {
						char n = raw[i++];
						item.push_back(n == 'n' ? '\n' : (n == 'r' ? '\r' : (n == 't' ? '\t' : n)));
					} else if (c == '"') {
						break;
					} else {
						item.push_back(c);
					}
				}
				if (!item.empty()) meta.recentProjects.push_back(item);
				cur = i;
			}
		}
	}
	return meta;
}

inline void saveWorkspaceAppMeta(const WorkspaceAppMeta& meta, std::string(*escapeFn)(const std::string&)) {
	std::string json = "{\n";
	json += "  \"mode\": \"" + escapeFn(meta.mode) + "\",\n";
	json += "  \"autoLoadCache\": " + std::string(meta.autoLoadCache ? "true" : "false") + ",\n";
	json += "  \"projectsRoot\": \"" + escapeFn(meta.projectsRoot) + "\",\n";
	json += "  \"lastProjectDir\": \"" + escapeFn(meta.lastProjectDir) + "\",\n";
	json += "  \"masterDir\": \"" + escapeFn(meta.masterDir) + "\",\n";
	json += "  \"recentProjects\": [";
	for (size_t i = 0; i < meta.recentProjects.size(); ++i) {
		if (i > 0) json += ", ";
		json += "\"" + escapeFn(meta.recentProjects[i]) + "\"";
	}
	json += "]\n";
	json += "}\n";
	writeTextFile(getWorkspaceMetaPath(), json);
}

inline std::string sanitizeFolderName(const std::string& raw) {
	std::string out;
	std::string s = trim(raw);
	for (unsigned char c : s) {
		if (c < 32 || c == '/' || c == '\\' || c == ':' || c == '*' ||
			c == '?' || c == '"' || c == '<' || c == '>') {
			continue;
		}
		out.push_back(static_cast<char>(c));
	}
	while (!out.empty() && (out.back() == '.' || out.back() == ' ')) out.pop_back();
	while (!out.empty() && (out.front() == '.' || out.front() == ' ')) out.erase(out.begin());
	return out;
}

inline bool isAllowedFlowFileName(const std::string& name) {
	return name == "definitions.flow" || name == "graph.flow" ||
		name == "layout.flow" || name == "flowpp_projects.json" ||
		name == "flowpp_project.json";
}

inline std::string extractFlowSyncFlag(const std::string& content) {
	std::istringstream iss(content);
	std::string line;
	while (std::getline(iss, line)) {
		std::string t = trim(line);
		if (t.empty()) continue;
		for (auto& ch : t) ch = static_cast<char>(std::tolower(static_cast<unsigned char>(ch)));
		if (t == "update" || t == "# update" || t == "@update" || t == "@flow-sync update") return "update";
		if (t == "updated" || t == "# updated" || t == "@updated" || t == "@flow-sync updated") return "updated";
		break;
	}
	return "";
}

inline bool isFlowSyncFlagLine(const std::string& line) {
	std::string t = trim(line);
	for (auto& ch : t) ch = static_cast<char>(std::tolower(static_cast<unsigned char>(ch)));
	return t == "update" || t == "updated" ||
		t == "# update" || t == "# updated" ||
		t == "@update" || t == "@updated" ||
		t == "@flow-sync update" || t == "@flow-sync updated";
}

inline std::string setFlowSyncFlag(const std::string& content, const std::string& flag = "updated") {
	std::string norm = content;
	std::string out;
	out.reserve(norm.size() + 16);
	out += flag + "\n";

	size_t pos = 0;
	bool checkedFirst = false;
	while (pos < norm.size()) {
		size_t nl = norm.find('\n', pos);
		std::string line = (nl == std::string::npos) ? norm.substr(pos) : norm.substr(pos, nl - pos);
		if (!checkedFirst) {
			std::string t = trim(line);
			if (t.empty()) {
				pos = (nl == std::string::npos) ? norm.size() : nl + 1;
				continue;
			}
			checkedFirst = true;
			if (isFlowSyncFlagLine(t)) {
				pos = (nl == std::string::npos) ? norm.size() : nl + 1;
				continue;
			}
		}
		out += norm.substr(pos);
		break;
	}
	return out;
}

inline std::string readWorkshopDimensionFromFlow(const std::filesystem::path& wsDir) {
	namespace fs = std::filesystem;
	bool ok = false;
	std::string raw = readTextFile(wsDir / "definitions.flow", &ok);
	if (ok && !raw.empty()) {
		std::istringstream iss(raw);
		std::string line;
		while (std::getline(iss, line)) {
			std::string t = trim(line);
			if (t.empty() || isFlowSyncFlagLine(t)) continue;
			if (t.rfind("@flow-meta", 0) == 0) {
				if (t.find("dimension=gpu") != std::string::npos) return "gpu";
				if (t.find("dimension=coding") != std::string::npos) return "coding";
				break;
			}
			if (t.front() != '#') break;
		}
	}
	if (wsDir.has_parent_path()) {
		std::string parentName = wsDir.parent_path().filename().string();
		for (auto& ch : parentName) ch = static_cast<char>(std::tolower(static_cast<unsigned char>(ch)));
		if (parentName == "gpu") return "gpu";
	}
	return "coding";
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

inline bool isIgnoredExplorerDir(const std::string& name) {
	if (name.empty() || name.front() == '.') return true;
	return name == "cef_cache" || name == "node_modules" || name == "Special" || name == "x64" || name == "LLVM_DIR" || name == "CEF_ROOT";
}

inline bool hasFlowWorkshopFiles(const std::filesystem::path& dir) {
	namespace fs = std::filesystem;
	std::error_code ec;
	return fs::exists(dir / "definitions.flow", ec) ||
		fs::exists(dir / "graph.flow", ec) ||
		fs::exists(dir / "layout.flow", ec);
}

inline void countGraphStats(const std::filesystem::path& graphPath, size_t& nodeCount, size_t& wireCount) {
	nodeCount = 0;
	wireCount = 0;
	bool ok = false;
	std::string raw = readTextFile(graphPath, &ok);
	if (!ok || raw.empty()) return;
	std::istringstream iss(raw);
	std::string line;
	bool inWires = false;
	while (std::getline(iss, line)) {
		std::string t = trim(line);
		if (t.empty() || t.front() == '#' || isFlowSyncFlagLine(t)) continue;
		if (t == "@wires") { inWires = true; continue; }
		if (t == "@end") { inWires = false; continue; }
		if (inWires) {
			if (t.find("->") != std::string::npos) ++wireCount;
		} else if (t.rfind("@node ", 0) == 0) {
			++nodeCount;
		}
	}
}

inline std::string serializeWorkshopEntryJson(
	const std::filesystem::path& wsDir,
	const std::string& displayName,
	const std::string& subfolderName,
	std::string(*escapeFn)(const std::string&)
) {
	namespace fs = std::filesystem;
	std::error_code ec;
	const char* fileNames[3] = { "definitions.flow", "graph.flow", "layout.flow" };
	size_t nCount = 0, wCount = 0;
	countGraphStats(wsDir / "graph.flow", nCount, wCount);
	const std::string wsDim = readWorkshopDimensionFromFlow(wsDir);

	std::string json = "{\"name\":\"" + escapeFn(displayName) +
		"\",\"subfolder\":\"" + escapeFn(subfolderName) +
		"\",\"dimension\":\"" + escapeFn(wsDim) +
		"\",\"dir\":\"" + escapeFn(wsDir.generic_string()) +
		"\",\"exists\":" + std::string(hasFlowWorkshopFiles(wsDir) ? "true" : "false") +
		",\"nodeCount\":" + std::to_string(nCount) +
		",\"wireCount\":" + std::to_string(wCount) +
		",\"files\":[";
	for (int i = 0; i < 3; ++i) {
		fs::path fp = wsDir / fileNames[i];
		bool fExists = fs::exists(fp, ec);
		uintmax_t fSize = fExists ? fs::file_size(fp, ec) : 0;
		if (ec) fSize = 0;
		if (i > 0) json += ",";
		json += "{\"name\":\"" + std::string(fileNames[i]) +
			"\",\"exists\":" + std::string(fExists ? "true" : "false") +
			",\"size\":" + std::to_string(static_cast<unsigned long long>(fSize)) + "}";
	}
	json += "]}";
	return json;
}

inline std::string scanMasterTreeJson(
	const std::filesystem::path& masterDir,
	const std::filesystem::path& cacheDir,
	std::string(*escapeFn)(const std::string&)
) {
	namespace fs = std::filesystem;
	std::error_code ec;
	const bool masterExists = !masterDir.empty() && fs::exists(masterDir, ec) && fs::is_directory(masterDir, ec);

	struct SubGroup {
		std::string name;
		std::string dir;
		std::vector<std::string> workshopJsons;
	};
	std::vector<SubGroup> subfolders;
	std::vector<std::string> directWorkshops;

	if (masterExists) {
		// Ensure coding and gpu dimension folders exist under active Space/master root
		std::error_code dimEc;
		if (!fs::exists(masterDir / "definitions.flow", dimEc)) {
			fs::create_directories(masterDir / "coding", dimEc);
			fs::create_directories(masterDir / "gpu", dimEc);
		}
		std::vector<fs::path> lvl1Dirs;
		for (const auto& ent : fs::directory_iterator(masterDir, fs::directory_options::skip_permission_denied, ec)) {
			if (!ent.is_directory(ec)) continue;
			std::string dname = ent.path().filename().string();
			if (isIgnoredExplorerDir(dname)) continue;
			lvl1Dirs.push_back(ent.path());
		}
		std::sort(lvl1Dirs.begin(), lvl1Dirs.end(), [](const fs::path& a, const fs::path& b) {
			return a.filename().string() < b.filename().string();
		});

		for (const fs::path& subPath : lvl1Dirs) {
			const std::string subName = subPath.filename().string();
			if (hasFlowWorkshopFiles(subPath)) {
				directWorkshops.push_back(serializeWorkshopEntryJson(subPath, subName, "", escapeFn));
				continue;
			}

			SubGroup sg;
			sg.name = subName;
			sg.dir = subPath.generic_string();

			std::vector<fs::path> lvl2Dirs;
			for (const auto& child : fs::directory_iterator(subPath, fs::directory_options::skip_permission_denied, ec)) {
				if (!child.is_directory(ec)) continue;
				std::string cname = child.path().filename().string();
				if (isIgnoredExplorerDir(cname)) continue;
				lvl2Dirs.push_back(child.path());
			}
			std::sort(lvl2Dirs.begin(), lvl2Dirs.end(), [](const fs::path& a, const fs::path& b) {
				return a.filename().string() < b.filename().string();
			});

			for (const fs::path& wsPath : lvl2Dirs) {
				sg.workshopJsons.push_back(
					serializeWorkshopEntryJson(wsPath, wsPath.filename().string(), subName, escapeFn)
				);
			}

			// Show subfolder if it contains a catalog, subfolder marker, workshops, or is a clean folder under Master
			subfolders.push_back(std::move(sg));
		}
	}

	std::string out = "{\"ok\":true,\"masterDir\":\"" + escapeFn(masterDir.generic_string()) +
		"\",\"masterExists\":" + std::string(masterExists ? "true" : "false") +
		",\"subfolders\":[";
	for (size_t i = 0; i < subfolders.size(); ++i) {
		if (i > 0) out += ",";
		out += "{\"name\":\"" + escapeFn(subfolders[i].name) +
			"\",\"dir\":\"" + escapeFn(subfolders[i].dir) +
			"\",\"workshops\":[";
		for (size_t k = 0; k < subfolders[i].workshopJsons.size(); ++k) {
			if (k > 0) out += ",";
			out += subfolders[i].workshopJsons[k];
		}
		out += "]}";
	}
	out += "],\"directWorkshops\":[";
	for (size_t i = 0; i < directWorkshops.size(); ++i) {
		if (i > 0) out += ",";
		out += directWorkshops[i];
	}
	out += "],\"cacheWorkshop\":" + serializeWorkshopEntryJson(cacheDir, "Debug Cache", "", escapeFn) + "}";
	return out;
}

inline std::string inferDimensionFromPath(const std::filesystem::path& wsDir, const std::string& fallback = "coding") {
	std::string low = wsDir.generic_string();
	std::transform(low.begin(), low.end(), low.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
	if (low.find("/gpu/") != std::string::npos || (low.size() >= 4 && low.compare(low.size() - 4, 4, "/gpu") == 0)) {
		return "gpu";
	}
	if (low.find("/coding/") != std::string::npos || (low.size() >= 7 && low.compare(low.size() - 7, 7, "/coding") == 0)) {
		return "coding";
	}
	return (fallback == "gpu") ? "gpu" : "coding";
}

inline bool seedEmptyWorkshopFolder(const std::filesystem::path& wsDir, const std::string& dimensionHint = "") {
	std::error_code ec;
	std::filesystem::create_directories(wsDir, ec);
	const std::string resolvedDim = inferDimensionFromPath(wsDir, dimensionHint.empty() ? "coding" : dimensionHint);
	bool okAll = true;
	if (!std::filesystem::exists(wsDir / "definitions.flow", ec)) {
		okAll &= writeTextFile(wsDir / "definitions.flow",
			"updated\n@flow-meta type=definitions version=1 globalScope=1 dimension=" + resolvedDim + "\n\n");
	}
	if (!std::filesystem::exists(wsDir / "graph.flow", ec)) {
		okAll &= writeTextFile(wsDir / "graph.flow", "updated\n@flow-meta type=graph version=1\n\n@wires\n@end\n");
	}
	if (!std::filesystem::exists(wsDir / "layout.flow", ec)) {
		okAll &= writeTextFile(wsDir / "layout.flow", "updated\n@flow-meta type=layout version=1\n@viewport panX=0 panY=0 zoom=1 globalScope=1\n\n");
	}
	return okAll;
}

} // namespace flow_ws
