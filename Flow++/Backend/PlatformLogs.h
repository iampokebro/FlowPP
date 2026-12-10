#pragma once

#include <atomic>
#include <cstdio>
#include <cstdint>
#include <deque>
#include <iostream>
#include <mutex>
#include <sstream>
#include <streambuf>
#include <string>
#include <thread>

#if defined(_WIN32)
  #ifndef NOMINMAX
    #define NOMINMAX
  #endif
  #include <windows.h>
  #include <fcntl.h>
  #include <io.h>
#else
  #include <unistd.h>
#endif

namespace flow_logs {

struct LogEntry {
    uint64_t seq = 0;
    bool isErr = false;
    std::string text;
};

struct LogStore {
    std::mutex mtx;
    std::deque<LogEntry> entries;
    uint64_t nextSeq = 1;
    static constexpr size_t kMaxEntries = 800;
};

inline LogStore& getStore() {
    static LogStore store;
    return store;
}

inline std::string escapeLogJson(const std::string& s) {
    std::string out;
    out.reserve(s.size() + 8);
    for (unsigned char c : s) {
        switch (c) {
        case '"':  out += "\\\""; break;
        case '\\': out += "\\\\"; break;
        case '\n': out += "\\n"; break;
        case '\r': out += "\\r"; break;
        case '\t': out += "\\t"; break;
        default:
            if (c < 0x20) out += ' ';
            else out += static_cast<char>(c);
            break;
        }
    }
    return out;
}

inline void pushLog(const std::string& text, bool isErr = false) {
    if (text.empty()) return;
    auto& st = getStore();
    std::lock_guard<std::mutex> lock(st.mtx);
    st.entries.push_back(LogEntry{ st.nextSeq++, isErr, text });
    while (st.entries.size() > LogStore::kMaxEntries) {
        st.entries.pop_front();
    }
#if defined(_WIN32)
    OutputDebugStringA((text + "\n").c_str());
#endif
}

inline std::string fetchLogsJsonSince(uint64_t sinceSeq) {
    auto& st = getStore();
    std::lock_guard<std::mutex> lock(st.mtx);
    std::string json = "{\"nextSeq\":" + std::to_string(st.nextSeq) + ",\"lines\":[";
    bool first = true;
    for (const auto& e : st.entries) {
        if (e.seq < sinceSeq) continue;
        if (!first) json += ",";
        first = false;
        json += "{\"seq\":" + std::to_string(e.seq) +
            ",\"err\":" + (e.isErr ? "true" : "false") +
            ",\"text\":\"" + escapeLogJson(e.text) + "\"}";
    }
    json += "]}";
    return json;
}

inline void clearLogs() {
    auto& st = getStore();
    std::lock_guard<std::mutex> lock(st.mtx);
    st.entries.clear();
}

class FlowTeeStreambuf : public std::streambuf {
public:
    explicit FlowTeeStreambuf(bool isErr) : m_isErr(isErr) {}

protected:
    int overflow(int ch) override {
        if (ch == EOF) return !EOF;
        std::lock_guard<std::mutex> lock(m_bufMtx);
        char c = static_cast<char>(ch);
        if (c == '\n') {
            flushLineLocked();
        } else if (c != '\r') {
            m_line.push_back(c);
        }
        return ch;
    }

    int sync() override {
        std::lock_guard<std::mutex> lock(m_bufMtx);
        flushLineLocked();
        return 0;
    }

private:
    void flushLineLocked() {
        if (!m_line.empty()) {
            pushLog(m_line, m_isErr);
            m_line.clear();
        }
    }

    bool m_isErr = false;
    std::mutex m_bufMtx;
    std::string m_line;
};

inline void startPipeReader(int readFd, bool isErr) {
    std::thread([readFd, isErr]() {
        char buf[1024];
        std::string pending;
        while (true) {
#if defined(_WIN32)
            int n = _read(readFd, buf, sizeof(buf));
#else
            ssize_t n = ::read(readFd, buf, sizeof(buf));
#endif
            if (n <= 0) break;
            for (int i = 0; i < static_cast<int>(n); ++i) {
                char c = buf[i];
                if (c == '\n') {
                    if (!pending.empty()) {
                        pushLog(pending, isErr);
                        pending.clear();
                    }
                } else if (c != '\r') {
                    pending.push_back(c);
                }
            }
            if (!pending.empty()) {
                pushLog(pending, isErr);
                pending.clear();
            }
        }
    }).detach();
}

inline void redirectSingleStreamIfDetached(FILE* stream, int targetFd, unsigned long stdHandleId, bool isErr) {
#if defined(_WIN32)
    // Only bind a pipe to fd 1/2 when the process has no live OS handle (e.g. GUI subsystem / after FreeConsole).
    // Replacing an already-inherited handle via _dup2 closes the underlying HANDLE shared with /MT DLLs (0xC0000008).
    int curFd = _fileno(stream);
    if (curFd >= 0 && _get_osfhandle(curFd) != -1) {
        return;
    }
    int fds[2] = { -1, -1 };
    if (_pipe(fds, 65536, _O_BINARY) != 0) return;
    if (curFd < 0) {
        FILE* dummy = nullptr;
        freopen_s(&dummy, "NUL", "w", stream);
        curFd = _fileno(stream);
    }
    if (curFd < 0) curFd = targetFd;
    _dup2(fds[1], curFd);
    _close(fds[1]);
    SetStdHandle(stdHandleId, reinterpret_cast<HANDLE>(_get_osfhandle(curFd)));
    std::setvbuf(stream, nullptr, _IONBF, 0);
    startPipeReader(fds[0], isErr);
#else
    (void)stream;
    (void)targetFd;
    (void)stdHandleId;
    (void)isErr;
#endif
}

inline void installStdioPipeCapture() {
#if defined(_WIN32)
    redirectSingleStreamIfDetached(stdout, 1, STD_OUTPUT_HANDLE, false);
    redirectSingleStreamIfDetached(stderr, 2, STD_ERROR_HANDLE, true);
#endif
}

inline void initConsoleCapture(bool detachConsoleWindow = false) {
    static std::once_flag once;
    std::call_once(once, [detachConsoleWindow]() {
#if defined(_WIN32)
        if (detachConsoleWindow && GetConsoleWindow() != nullptr) {
            FreeConsole();
        }
#endif
        installStdioPipeCapture();
        static FlowTeeStreambuf outBuf(false);
        static FlowTeeStreambuf errBuf(true);
        std::cout.rdbuf(&outBuf);
        std::cerr.rdbuf(&errBuf);
    });
}

} // namespace flow_logs
