#pragma once
#include <Windows.h>

#include <cstring>
#include "../resource.h"
extern CefRefPtr<NanoClient> client;

inline constexpr UINT WM_APP_WIN_DRAG  = WM_APP + 101;
inline constexpr UINT WM_APP_WIN_MIN   = WM_APP + 102;
inline constexpr UINT WM_APP_WIN_MAX       = WM_APP + 103;
inline constexpr UINT WM_APP_WIN_CLOSE     = WM_APP + 104;
inline constexpr UINT WM_APP_WIN_MAX_FORCE = WM_APP + 105;
inline constexpr UINT WM_APP_WIN_LAUNCHER  = WM_APP + 106;

inline HWND g_mainWindow = nullptr;

inline void RegWndClass(const char* WndClass, HINSTANCE hInstance) {
	WNDCLASSEXA wc = {};
	wc.cbSize = sizeof(wc);
	wc.lpfnWndProc = WndProcess;
	wc.hInstance = hInstance;
	wc.lpszClassName = WndClass;
	wc.hCursor = LoadCursorA(NULL, IDC_ARROW);
	wc.hIcon = LoadIconA(hInstance, MAKEINTRESOURCEA(IDI_FLOW_ICON));
	wc.hIconSm = static_cast<HICON>(LoadImageA(
		hInstance, MAKEINTRESOURCEA(IDI_FLOW_ICON), IMAGE_ICON,
		GetSystemMetrics(SM_CXSMICON), GetSystemMetrics(SM_CYSMICON), LR_DEFAULTCOLOR
	));
	wc.hbrBackground = CreateSolidBrush(RGB(11, 13, 17));

	RegisterClassExA(&wc);
}

inline RECT getBrowserChildRect(HWND hWnd) {
	RECT rect;
	GetClientRect(hWnd, &rect);
	if (!IsZoomed(hWnd)) {
		const int border = 3;
		rect.left += border;
		rect.top += border;
		rect.right -= border;
		rect.bottom -= border;
	}
	return rect;
}

inline void setUpBrowser(HWND window, std::string link) {
	RECT rect = getBrowserChildRect(window);

	CefWindowInfo wndInfo;
	CefBrowserSettings bSetting;
	CefRect cRect;
	cRect.width = rect.right - rect.left;
	cRect.height = rect.bottom - rect.top;
	cRect.x = rect.left;
	cRect.y = rect.top;

	bSetting.javascript = STATE_ENABLED;
	bSetting.javascript_access_clipboard = STATE_ENABLED;

	wndInfo.SetAsChild(window, cRect);
	CefBrowserHost::CreateBrowser(wndInfo, client, link, bSetting, nullptr, nullptr);
}

inline void ReSizeWnd(HWND hWnd) {
	if (!client || !client->GetBrowser()) return;
	CefWindowHandle hwndBrowser = client->GetBrowser()->GetHost()->GetWindowHandle();
	if (!hwndBrowser) return;

	RECT rect = getBrowserChildRect(hWnd);
	SetWindowPos(hwndBrowser, NULL, rect.left, rect.top, rect.right - rect.left, rect.bottom - rect.top, SWP_NOZORDER);
}