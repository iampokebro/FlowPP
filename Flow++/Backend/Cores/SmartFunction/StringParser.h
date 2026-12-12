#pragma once
#include <cstring>
#include <string>
#include <vector>
#include <climits>
#include <iostream>
#include <sstream>
#include <any>
#include <algorithm>
#include <cctype>
#include <stdexcept>

inline size_t getWordIndex(const std::string& Str, size_t& From) {
    From = Str.find_first_not_of(" ,", From);
    if (From == std::string::npos) return std::string::npos;

    size_t found = Str.find_first_of(" ,", From);
    if (found == std::string::npos) return Str.size();

    if (found == From && Str[From] == ',') {
        return From + 1;
    }

    return found;
}

inline std::string getWord(const std::string& Str, size_t& From) {
    if (From == std::string::npos || From >= Str.size()) return "--1";

    size_t Last = getWordIndex(Str, From);
    if (Last == std::string::npos) return "--1";

    std::string word = Str.substr(From, Last - From);

    From = Last;
    return word;
}

inline std::vector<std::string> getWordArray(const std::string& Str) {
    size_t From = 0;
    std::string word = "";
    std::vector<std::string> Words;
    while (true) {
        word = getWord(Str, From);
        if (word == "--1") break;
        Words.push_back(word);
        if (From >= Str.size()) break;
    }

    return Words;
}


inline size_t findVar(std::string& str, size_t& start) {
    start = str.find_first_of("$", start);
    if (start == std::string::npos || start >= str.size()) return std::string::npos;
    size_t last = str.find_first_of(" \t\r\n,()*/%$+-=;@'\"<>&|!?:[]{}.", start + 1);
    if (last == std::string::npos) return str.size();
    return last;
}

inline std::string ExtractPhrase(std::string& querry, std::string value) {
    size_t pos = 0;
    size_t find = std::string::npos;
    while ((find = querry.find(value, pos)) != std::string::npos) {
        if (find == 0 || querry[find - 1] == '&') break;
        pos = find + 1;
    }
    if (find == std::string::npos) return "";

    size_t start = find + value.size();
    size_t end = querry.find('&', start);
    return (end == std::string::npos) ? querry.substr(start) : querry.substr(start, end - start);
};

inline std::string urlDecodeSimple(const std::string& in) {
    std::string out;
    out.reserve(in.size());
    for (size_t i = 0; i < in.size(); ++i) {
        if (in[i] == '%' && i + 2 < in.size()) {
            auto hexVal = [](char ch) -> int {
                if (ch >= '0' && ch <= '9') return ch - '0';
                if (ch >= 'a' && ch <= 'f') return ch - 'a' + 10;
                if (ch >= 'A' && ch <= 'F') return ch - 'A' + 10;
                return -1;
            };
            int hi = hexVal(in[i + 1]);
            int lo = hexVal(in[i + 2]);
            if (hi >= 0 && lo >= 0) {
                out.push_back(static_cast<char>((hi << 4) | lo));
                i += 2;
                continue;
            }
        } else if (in[i] == '+') {
            out.push_back(' ');
            continue;
        }
        out.push_back(in[i]);
    }
    return out;
}

// Helper to trim whitespace around parsed values
inline std::string trim(const std::string& str) {
    size_t first = str.find_first_not_of(" \t\n\r");
    if (first == std::string::npos) return "";
    size_t last = str.find_last_not_of(" \t\n\r");
    return str.substr(first, (last - first + 1));
}

// Splits a comma-separated string into a vector of trimmed tokens
inline std::vector<std::string> splitComma(const std::string& s) {
    std::vector<std::string> tokens;
    std::stringstream ss(s);
    std::string item;
    while (std::getline(ss, item, ',')) {
        tokens.push_back(trim(item));
    }
    return tokens;
}

// Extracts a generic parameter value (e.g., Func=DumbJson)
inline std::string ExtractParam(const std::string& query, const std::string& key) {
    std::string searchKey = key;
    if (searchKey.back() != '=') searchKey += "=";

    size_t startPos = query.find(searchKey);
    if (startPos == std::string::npos) return "";
    startPos += searchKey.length();

    size_t endPos = query.find('&', startPos);
    if (endPos == std::string::npos) {
        return trim(query.substr(startPos));
    }
    return trim(query.substr(startPos, endPos - startPos));
}

// Extracts the content between { and } for blocks like para={...} or type={...}
inline std::string ExtractBlockValue(const std::string& query, const std::string& key) {
    std::string searchKey = key + "={";
    size_t startPos = query.find(searchKey);
    if (startPos == std::string::npos) return "";
    startPos += searchKey.length();

    size_t endPos = query.find('}', startPos);
    if (endPos == std::string::npos) return "";

    return query.substr(startPos, endPos - startPos);
}

bool parseBool(std::string s) {
    // Trim leading/trailing whitespace
    while (!s.empty() && std::isspace(static_cast<unsigned char>(s.front()))) s.erase(s.begin());
    while (!s.empty() && std::isspace(static_cast<unsigned char>(s.back())))  s.pop_back();

    // Lowercase for case-insensitive matching ("True", "TRUE", "true")
    for (char& c : s) {
        c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
    }

    if (s == "true" || s == "1" || s == "yes") return true;
    if (s == "false" || s == "0" || s == "no") return false;

    throw std::runtime_error("Invalid boolean string: [" + s + "]");
}


inline std::vector<std::any> ExtractPara(std::string& query) {
    std::vector<std::any> params;

    std::string rawPara = ExtractBlockValue(query, "para");
    std::string rawType = ExtractBlockValue(query, "type");

    if (rawType.empty()) return params;

    std::vector<std::string> typeTokens = splitComma(rawType);
    std::vector<std::string> valTokens;
    if (typeTokens.size() == 1 && (typeTokens[0] == "string" || typeTokens[0] == "std::string")) {
        valTokens.push_back(rawPara);
    } else {
        valTokens = rawPara.empty() ? std::vector<std::string>{} : splitComma(rawPara);
        if (valTokens.empty() && typeTokens.size() == 1) {
            valTokens.push_back("");
        }
    }

    if (valTokens.size() != typeTokens.size()) {
        throw std::runtime_error("Parameter count and type count mismatch!");
    }

    for (size_t i = 0; i < valTokens.size(); ++i) {
        const std::string& val = valTokens[i];
        const std::string& type = typeTokens[i];


        if (type == "int") {
            params.push_back(std::stoi(val));
        }
        else if (type == "float") {
            params.push_back(std::stof(val));
        }
        else if (type == "double") {
            params.push_back(std::stod(val));
        }
        else if (type == "string") {
            params.push_back(val);
        }
        else if (type == "bool") {
            params.push_back(parseBool(val));
        }
        else {
            params.push_back(val);
        }

        //std::cout << val << "\n";
    }

    return params;
}


inline std::string anyToString(const std::any& a) {
    if (!a.has_value()) return "";
    if (a.type() == typeid(int))         return std::to_string(std::any_cast<int>(a));
    if (a.type() == typeid(float))       return std::to_string(std::any_cast<float>(a));
    if (a.type() == typeid(double))      return std::to_string(std::any_cast<double>(a));
    if (a.type() == typeid(bool))        return std::any_cast<bool>(a) ? "true" : "false";
    if (a.type() == typeid(std::string)) return std::any_cast<const std::string&>(a);
    if (a.type() == typeid(const char*)) return std::string(std::any_cast<const char*>(a));
    return "<unsupported type: " + std::string(a.type().name()) + ">";
}

inline void Replace(std::string& Str, std::string From, std::string To) {
    size_t pos = 0;

    while ((pos = Str.find(From, pos)) != std::string::npos) {
        Str.replace(Str.begin() + pos, Str.begin() + pos + From.size(), To);
        pos += To.size();
    }

    return;
}
