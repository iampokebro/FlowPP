#define NOMINMAX

#include <iostream>
#include <cstring>
#include <filesystem>

#if defined(_WIN32)
  #include <Windows.h>
  #include <shobjidl.h>
#endif

#include <include/cef_app.h>
#include <include/cef_browser.h>
#include <include/cef_client.h>

#if !defined(_WIN32)
  #include <include/base/cef_callback.h>
  #include <include/views/cef_browser_view.h>
  #include <include/views/cef_window.h>
  #include <include/wrapper/cef_closure_task.h>
  #include <include/wrapper/cef_helpers.h>
#endif

#include "Backend/PlatformPaths.h"
#include "Backend/PlatformLogs.h"

std::string DllFolder = "Special/";

#include "Background Process Window/CefSystem.hpp"

#include "Backend/DataManager.h"
#include "Backend/Functionlity/FlyCompiler/flyCompiler.hpp"
#include "Backend/Cores/SmartFunction/SmartFunction.h"

using namespace std::literals;

constexpr size_t WND_SIZE_W = 1000;
constexpr size_t WND_SIZE_H = 800;
constexpr bool DEBUG_M = true;

std::string MLF;
std::vector<std::string> LoadFiles;
std::string LocalSaveFile;

FlyCompiler FC{};
DataManager DM{};

CefRefPtr<NanoClient> client(new NanoClient);

inline void initPortablePaths() {
	namespace fs = std::filesystem;
	const fs::path appData = flow_paths::getAppDataDir();
	const fs::path writable = flow_paths::getWritableDataDir();
	MLF = (appData / "Externals" / "Global Base").string() + "/";
	LoadFiles = { (appData / "Externals" / "Global Base" / "G1.hpp").string() };
	LocalSaveFile = (writable / "Backend" / "AST" / "Base.json").string();
	DllFolder = (writable / "Special").string() + "/";
}

#if defined(_WIN32)

LRESULT CALLBACK WndProcess(HWND hWnd, UINT uMsg, WPARAM wParam, LPARAM lParam);
#include "Background Process Window/WndOthers.h"

void flowHandleWindowCommand(const std::string& cmd, std::string& responseOut) {
	if (g_mainWindow) {
		if (cmd == "Drag") PostMessage(g_mainWindow, WM_APP_WIN_DRAG, 0, 0);
		else if (cmd == "Min") PostMessage(g_mainWindow, WM_APP_WIN_MIN, 0, 0);
		else if (cmd == "Max") PostMessage(g_mainWindow, WM_APP_WIN_MAX, 0, 0);
		else if (cmd == "MaxForce") PostMessage(g_mainWindow, WM_APP_WIN_MAX_FORCE, 0, 0);
		else if (cmd == "Launcher") PostMessage(g_mainWindow, WM_APP_WIN_LAUNCHER, 0, 0);
		else if (cmd == "Close") PostMessage(g_mainWindow, WM_APP_WIN_CLOSE, 0, 0);
	}
	responseOut = (g_mainWindow && IsZoomed(g_mainWindow)) ? "1" : "0";
}

std::string flowHandleBrowseDialog(const std::string& mode, const std::string& initialDir) {
	std::string result;
	HRESULT hrCom = CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE);

	auto setInitialFolder = [&](IFileDialog* fdlg) {
		std::string dirStr = initialDir.empty() ? "C:\\" : initialDir;
		std::replace(dirStr.begin(), dirStr.end(), '/', '\\');
		int wLen = MultiByteToWideChar(CP_UTF8, 0, dirStr.c_str(), -1, nullptr, 0);
		if (wLen > 0) {
			std::wstring wDir(wLen, L'\0');
			MultiByteToWideChar(CP_UTF8, 0, dirStr.c_str(), -1, wDir.data(), wLen);
			IShellItem* folderItem = nullptr;
			if (SUCCEEDED(SHCreateItemFromParsingName(wDir.c_str(), nullptr, IID_PPV_ARGS(&folderItem))) && folderItem) {
				fdlg->SetFolder(folderItem);
				folderItem->Release();
			}
		}
	};

	auto readItemPath = [&](IShellItem* item) {
		if (!item) return;
		PWSTR pathW = nullptr;
		if (SUCCEEDED(item->GetDisplayName(SIGDN_FILESYSPATH, &pathW)) && pathW) {
			int bytes = WideCharToMultiByte(CP_UTF8, 0, pathW, -1, nullptr, 0, nullptr, nullptr);
			if (bytes > 1) {
				result.resize(bytes - 1);
				WideCharToMultiByte(CP_UTF8, 0, pathW, -1, result.data(), bytes, nullptr, nullptr);
				std::replace(result.begin(), result.end(), '\\', '/');
			}
			CoTaskMemFree(pathW);
		}
		item->Release();
	};

	if (mode == "saveproj") {
		IFileSaveDialog* sdlg = nullptr;
		if (SUCCEEDED(CoCreateInstance(CLSID_FileSaveDialog, nullptr, CLSCTX_ALL, IID_PPV_ARGS(&sdlg))) && sdlg) {
			DWORD opts = 0;
			sdlg->GetOptions(&opts);
			sdlg->SetOptions((opts & ~FOS_OVERWRITEPROMPT) | FOS_FORCEFILESYSTEM | FOS_NOCHANGEDIR);
			sdlg->SetTitle(L"Save Flow++ Project Folder");
			sdlg->SetFileName(L"FlowProject");
			setInitialFolder(sdlg);
			if (SUCCEEDED(sdlg->Show(g_mainWindow))) {
				IShellItem* item = nullptr;
				if (SUCCEEDED(sdlg->GetResult(&item))) readItemPath(item);
			}
			sdlg->Release();
		}
	} else {
		IFileOpenDialog* dlg = nullptr;
		if (SUCCEEDED(CoCreateInstance(CLSID_FileOpenDialog, nullptr, CLSCTX_ALL, IID_PPV_ARGS(&dlg))) && dlg) {
			DWORD opts = 0;
			dlg->GetOptions(&opts);
			if (mode == "dir" || mode == "openproj" || mode == "master") {
				dlg->SetOptions(opts | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_NOCHANGEDIR);
				if (mode == "openproj") dlg->SetTitle(L"Open Flow++ Workshop Folder");
				else if (mode == "master") dlg->SetTitle(L"Select Master Workspace Folder");
			} else {
				dlg->SetOptions(opts | FOS_FILEMUSTEXIST | FOS_FORCEFILESYSTEM | FOS_NOCHANGEDIR);
				const COMDLG_FILTERSPEC filters[] = {
					{ L"All Files & Extensionless Headers (*.*)", L"*.*" },
					{ L"C/C++ Headers & Libraries (*.h;*.hpp;*.a;*.lib)", L"*.h;*.hpp;*.hxx;*.hh;*.a;*.lib;*.dll" }
				};
				dlg->SetFileTypes(2, filters);
				dlg->SetFileTypeIndex(1);
			}
			if (!initialDir.empty() || mode == "openproj") {
				setInitialFolder(dlg);
			}
			if (SUCCEEDED(dlg->Show(g_mainWindow))) {
				IShellItem* item = nullptr;
				if (SUCCEEDED(dlg->GetResult(&item))) readItemPath(item);
			}
			dlg->Release();
		}
	}
	if (SUCCEEDED(hrCom)) CoUninitialize();
	return result;
}

int APIENTRY WinMain(HINSTANCE hInstance, HINSTANCE hPrevInstance, LPSTR lpCmdLine, int nCmdShow) {

	CefMainArgs mainArgs(hInstance);
	CefRefPtr<NanoApp> pApp(new NanoApp);

	if (const auto code = CefExecuteProcess(mainArgs, pApp.get(), nullptr); code >= 0) {
		exit((int)code);
	}

	initPortablePaths();
	flow_logs::initConsoleCapture(true);

	{
		CefSettings settings;
		settings.no_sandbox = true;
		settings.multi_threaded_message_loop = true;
		{
			std::string path = (flow_paths::getWritableDataDir() / "cef_cache").string();
			CefString(&settings.cache_path).FromString(path);
		}

		CefInitialize(mainArgs, settings, pApp.get(), nullptr);
	}

	const char* WndClass = "$CEF_WND$";
	RegWndClass(WndClass, hInstance);

	bool startLauncherWindow = false;
#if defined(NDEBUG)
	startLauncherWindow = true;
#else
	startLauncherWindow = (flow_ws::loadWorkspaceAppMeta().mode == "release");
#endif

	int initW = startLauncherWindow ? 840 : WND_SIZE_W;
	int initH = startLauncherWindow ? 520 : WND_SIZE_H;
	int initX = 160;
	int initY = 120;
	if (startLauncherWindow) {
		RECT wa{};
		if (SystemParametersInfoA(SPI_GETWORKAREA, 0, &wa, 0)) {
			initX = wa.left + ((wa.right - wa.left) - initW) / 2;
			initY = wa.top + ((wa.bottom - wa.top) - initH) / 2;
		}
	}

	HWND window = CreateWindowEx(
		0, WndClass,
		"FLOW++",
		WS_OVERLAPPEDWINDOW,
		initX, initY, initW, initH,
		NULL, NULL,
		hInstance,
		NULL
	);

	if (window == NULL) {
		CefShutdown();
		std::cerr << "Failed to create window\n";
		return 1;
	}

	g_mainWindow = window;
	SetWindowPos(window, NULL, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_FRAMECHANGED);

	ShowWindow(window, startLauncherWindow ? SW_SHOWNORMAL : SW_MAXIMIZE);
	UpdateWindow(window);

	setUpBrowser(window, "app://local/appData/Frontend/index.html");

	MSG msg = {};
	while (GetMessage(&msg, NULL, 0, 0) > 0) {
		TranslateMessage(&msg);
		DispatchMessageA(&msg);
	}

	CefShutdown();

	return static_cast<int>(msg.wParam);
}

LRESULT CALLBACK WndProcess(HWND hWnd, UINT uMsg, WPARAM wParam, LPARAM lParam) {
	switch (uMsg) {
	case WM_DESTROY:
		g_mainWindow = nullptr;
		PostQuitMessage(0);
		break;
	case WM_NCCALCSIZE: {
		if (wParam == TRUE) {
			if (IsZoomed(hWnd)) {
				auto* params = reinterpret_cast<NCCALCSIZE_PARAMS*>(lParam);
				HMONITOR mon = MonitorFromWindow(hWnd, MONITOR_DEFAULTTONEAREST);
				MONITORINFO mi{ sizeof(mi) };
				if (GetMonitorInfo(mon, &mi)) {
					params->rgrc[0] = mi.rcWork;
				}
			}
			return 0;
		}
		break;
	}
	case WM_NCHITTEST: {
		if (!IsZoomed(hWnd)) {
			RECT wr;
			GetWindowRect(hWnd, &wr);
			const int x = static_cast<int>(static_cast<short>(LOWORD(lParam)));
			const int y = static_cast<int>(static_cast<short>(HIWORD(lParam)));
			const int grip = 6;
			const bool left = x < wr.left + grip;
			const bool right = x >= wr.right - grip;
			const bool top = y < wr.top + grip;
			const bool bottom = y >= wr.bottom - grip;
			if (top && left) return HTTOPLEFT;
			if (top && right) return HTTOPRIGHT;
			if (bottom && left) return HTBOTTOMLEFT;
			if (bottom && right) return HTBOTTOMRIGHT;
			if (left) return HTLEFT;
			if (right) return HTRIGHT;
			if (top) return HTTOP;
			if (bottom) return HTBOTTOM;
		}
		return HTCLIENT;
	}
	case WM_APP_WIN_DRAG: {
		ReleaseCapture();
		SendMessage(hWnd, WM_NCLBUTTONDOWN, HTCAPTION, 0);
		return 0;
	}
	case WM_APP_WIN_MIN: {
		ShowWindow(hWnd, SW_MINIMIZE);
		return 0;
	}
	case WM_APP_WIN_MAX: {
		ShowWindow(hWnd, IsZoomed(hWnd) ? SW_RESTORE : SW_MAXIMIZE);
		ReSizeWnd(hWnd);
		return 0;
	}
	case WM_APP_WIN_MAX_FORCE: {
		if (!IsZoomed(hWnd)) {
			ShowWindow(hWnd, SW_MAXIMIZE);
		}
		ReSizeWnd(hWnd);
		return 0;
	}
	case WM_APP_WIN_LAUNCHER: {
		if (IsZoomed(hWnd)) {
			ShowWindow(hWnd, SW_RESTORE);
		}
		RECT wa{};
		int w = 840, h = 520, x = 160, y = 120;
		if (SystemParametersInfoA(SPI_GETWORKAREA, 0, &wa, 0)) {
			x = wa.left + ((wa.right - wa.left) - w) / 2;
			y = wa.top + ((wa.bottom - wa.top) - h) / 2;
		}
		SetWindowPos(hWnd, NULL, x, y, w, h, SWP_NOZORDER | SWP_FRAMECHANGED);
		ReSizeWnd(hWnd);
		return 0;
	}
	case WM_APP_WIN_CLOSE: {
		PostMessage(hWnd, WM_CLOSE, 0, 0);
		return 0;
	}
	case WM_CREATE: {
		flow_logs::initConsoleCapture(true);

		DM.LA.parseHeaderFiles(LoadFiles, LocalSaveFile, true);
		DM.init();
		break;
	}
	case WM_SIZE: {
		if (client && client->GetBrowser()) {
			ReSizeWnd(hWnd);
		}
		break;
	}
	default:
		break;
	}
	return DefWindowProc(hWnd, uMsg, wParam, lParam);
}

#else

static CefRefPtr<CefWindow> g_cefWindow;

class FlowBrowserViewDelegate : public CefBrowserViewDelegate {
public:
	FlowBrowserViewDelegate() = default;
private:
	IMPLEMENT_REFCOUNTING(FlowBrowserViewDelegate);
	DISALLOW_COPY_AND_ASSIGN(FlowBrowserViewDelegate);
};

class FlowWindowDelegate : public CefWindowDelegate {
public:
	explicit FlowWindowDelegate(CefRefPtr<CefBrowserView> browserView)
		: m_browserView(browserView) {}

	void OnWindowCreated(CefRefPtr<CefWindow> window) override {
		g_cefWindow = window;
		window->AddChildView(m_browserView);
		window->Show();
#if !defined(NDEBUG)
		if (flow_ws::loadWorkspaceAppMeta().mode != "release") {
			window->Maximize();
		}
#endif
		m_browserView->RequestFocus();
	}

	void OnWindowDestroyed(CefRefPtr<CefWindow> window) override {
		m_browserView = nullptr;
		g_cefWindow = nullptr;
		CefQuitMessageLoop();
	}

	bool IsFrameless(CefRefPtr<CefWindow> window) override {
		return true;
	}

	CefRect GetInitialBounds(CefRefPtr<CefWindow> window) override {
#if defined(NDEBUG)
		return CefRect(220, 140, 840, 520);
#else
		if (flow_ws::loadWorkspaceAppMeta().mode == "release") {
			return CefRect(220, 140, 840, 520);
		}
		return CefRect(160, 120, static_cast<int>(WND_SIZE_W), static_cast<int>(WND_SIZE_H));
#endif
	}

private:
	CefRefPtr<CefBrowserView> m_browserView;
	IMPLEMENT_REFCOUNTING(FlowWindowDelegate);
	DISALLOW_COPY_AND_ASSIGN(FlowWindowDelegate);
};

void flowHandleWindowCommand(const std::string& cmd, std::string& responseOut) {
	responseOut = (g_cefWindow && g_cefWindow->IsMaximized()) ? "1" : "0";
	CefPostTask(TID_UI, base::BindOnce([](std::string c) {
		if (!g_cefWindow) return;
		if (c == "Min") {
			g_cefWindow->Minimize();
		} else if (c == "Max") {
			if (g_cefWindow->IsMaximized()) g_cefWindow->Restore();
			else g_cefWindow->Maximize();
		} else if (c == "MaxForce") {
			if (!g_cefWindow->IsMaximized()) g_cefWindow->Maximize();
		} else if (c == "Launcher") {
			if (g_cefWindow->IsMaximized()) g_cefWindow->Restore();
		} else if (c == "Close") {
			g_cefWindow->Close();
		}
	}, cmd));
}

std::string flowHandleBrowseDialog(const std::string& mode, const std::string& initialDir) {
	std::string dirArg = initialDir.empty() ? "/" : initialDir;
	std::string cmd;
	if (mode == "saveproj") {
		cmd = "zenity --file-selection --save --filename='" + dirArg + "/FlowProject' 2>/dev/null || kdialog --getsavefilename '" + dirArg + "' 2>/dev/null";
	} else if (mode == "dir" || mode == "openproj") {
		cmd = "zenity --file-selection --directory --filename='" + dirArg + "/' 2>/dev/null || kdialog --getexistingdirectory '" + dirArg + "' 2>/dev/null";
	} else {
		cmd = "zenity --file-selection --file-filter='C++ Headers | *.h *.hpp *.hxx' --file-filter='All | *' 2>/dev/null || kdialog --getopenfilename 2>/dev/null";
	}
	FILE* pipe = popen(cmd.c_str(), "r");
	if (!pipe) return "";
	char buf[2048] = {};
	std::string out;
	while (fgets(buf, sizeof(buf), pipe)) out += buf;
	pclose(pipe);
	while (!out.empty() && (out.back() == '\n' || out.back() == '\r')) out.pop_back();
	return out;
}

int main(int argc, char* argv[]) {
	CefMainArgs mainArgs(argc, argv);
	CefRefPtr<NanoApp> pApp(new NanoApp);

	if (const int code = CefExecuteProcess(mainArgs, pApp.get(), nullptr); code >= 0) {
		return code;
	}

	initPortablePaths();
	flow_logs::initConsoleCapture(true);

	CefSettings settings;
	settings.no_sandbox = true;
	std::string cachePath = (flow_paths::getWritableDataDir() / "cef_cache").string();
	CefString(&settings.cache_path).FromString(cachePath);

	if (!CefInitialize(mainArgs, settings, pApp.get(), nullptr)) {
		return 1;
	}

	DM.LA.parseHeaderFiles(LoadFiles, LocalSaveFile, true);
	DM.init();

	CefBrowserSettings bSetting;
	bSetting.javascript = STATE_ENABLED;
	bSetting.javascript_access_clipboard = STATE_ENABLED;

	CefRefPtr<CefBrowserView> browserView = CefBrowserView::CreateBrowserView(
		client,
		"app://local/appData/Frontend/index.html",
		bSetting,
		nullptr,
		nullptr,
		new FlowBrowserViewDelegate()
	);
	CefWindow::CreateTopLevelWindow(new FlowWindowDelegate(browserView));

	CefRunMessageLoop();
	CefShutdown();
	return 0;
}

#endif
