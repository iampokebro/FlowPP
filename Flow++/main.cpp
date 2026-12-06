#define NOMINMAX

#include <iostream>
#include <cstring>
#include <filesystem>

#include <Windows.h>

#include <include/cef_app.h>
#include <include/cef_browser.h>
#include <include/cef_client.h>

std::string DllFolder = "Special/";

#include "Background Process Window/CefSystem.hpp"

#include "Backend/DataManager.h"
#include "Backend/Functionlity/FlyCompiler/flyCompiler.hpp"
#include "Backend/Cores/SmartFunction/SmartFunction.h"

using namespace std::literals;

constexpr size_t WND_SIZE_W = 1000;
constexpr size_t WND_SIZE_H = 800;
constexpr bool DEBUG_M = true;

std::string MLF = "appData/Externals/Global Base/";
std::vector<std::string> LoadFiles  = { MLF + "G1.hpp" };
std::string LocalSaveFile("appData/Backend/AST/Base.json");

FlyCompiler FC{};
DataManager DM{};

CefRefPtr<NanoClient> client(new NanoClient);

LRESULT CALLBACK WndProcess(HWND hWnd, UINT uMsg, WPARAM wParam, LPARAM lParam);
#include "Background Process Window/WndOthers.h"

int APIENTRY WinMain(HINSTANCE hInstance, HINSTANCE hPrevInstance, LPSTR lpCmdLine, int nCmdShow) {

	CefMainArgs mainArgs(hInstance);
	CefRefPtr<NanoApp> pApp(new NanoApp);

	if (const auto code = CefExecuteProcess(mainArgs, pApp.get(), nullptr); code >= 0) {
		exit((int)code);
	}

	{
		CefSettings settings;
		settings.no_sandbox = true;
		settings.multi_threaded_message_loop = true;
		{
			std::string path = (std::filesystem::current_path() / "cef_cache"s).string();
			CefString(&settings.cache_path).FromString(path);
		}

		CefInitialize(mainArgs, settings, pApp.get(), nullptr);
	}

	const char* WndClass = "$CEF_WND$";
	RegWndClass(WndClass, hInstance);

	HWND window = CreateWindowEx(
		0, WndClass,
		"FLOW++",
		WS_OVERLAPPEDWINDOW,
		160, 120, WND_SIZE_W, WND_SIZE_H,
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

	ShowWindow(window, nCmdShow);
	UpdateWindow(window);

	
	setUpBrowser(window, "app://local/appData/Frontend/index.html");

	//ReSizeWnd(window);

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
	case WM_APP_WIN_CLOSE: {
		PostMessage(hWnd, WM_CLOSE, 0, 0);
		return 0;
	}
	case WM_CREATE: {
		if (DEBUG_M) {
			AllocConsole();
			FILE* fOut = nullptr;
			freopen_s(&fOut, "CONOUT$", "w", stdout);
			freopen_s(&fOut, "CONOUT$", "w", stderr);
		}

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