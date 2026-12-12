#define NOMINMAX
#pragma once

#if defined(_WIN32)
  #include <Windows.h>
  extern HWND g_mainWindow;
#endif

#include <include/cef_app.h>
#include <include/cef_browser.h>
#include <include/cef_client.h>
#include <include/cef_focus_handler.h>
#include <include/cef_keyboard_handler.h>
#include <include/cef_task.h>

#include "CefHandlers/ResoureFileHandler/FileResoureHandler.hpp"
#include "CefHandlers/QuerryHandler/QuerryHandler.h"

class NanoClient : public CefClient, public CefLifeSpanHandler, public CefKeyboardHandler, public CefFocusHandler {
private:
	CefRefPtr<CefBrowser> m_browser;
	int m_camMask = 0; // bitmask: 1=W, 2=S, 4=A, 8=D
	uint64_t m_camSeq = 0;
	bool m_camTaskActive = false;

	static int camBitForVk(int vk) {
		switch (vk) {
		case 'W': return 1;
		case 'S': return 2;
		case 'A': return 4;
		case 'D': return 8;
		default: return 0;
		}
	}

	static int readPhysicalCamMask() {
#if defined(_WIN32)
		const bool ctrl = (GetAsyncKeyState(VK_CONTROL) & 0x8000) != 0;
		const bool alt  = (GetAsyncKeyState(VK_MENU) & 0x8000) != 0;
		const bool shft = (GetAsyncKeyState(VK_SHIFT) & 0x8000) != 0;
		if (!ctrl || alt || shft) return 0;
		int m = 0;
		if (GetAsyncKeyState('W') & 0x8000) m |= 1;
		if (GetAsyncKeyState('S') & 0x8000) m |= 2;
		if (GetAsyncKeyState('A') & 0x8000) m |= 4;
		if (GetAsyncKeyState('D') & 0x8000) m |= 8;
		return m;
#else
		return 0;
#endif
	}

	class CamMaskTask : public CefTask {
		CefRefPtr<NanoClient> m_client;
		CefRefPtr<CefBrowser> m_browser;
		uint64_t m_seq;
	public:
		CamMaskTask(NanoClient* client, CefRefPtr<CefBrowser> browser, uint64_t seq)
			: m_client(client), m_browser(browser), m_seq(seq) {}

		void Execute() override {
			if (!m_client || m_client->m_camSeq != m_seq || m_client->m_camMask == 0) {
				if (m_client && m_client->m_camSeq == m_seq) m_client->m_camTaskActive = false;
				return;
			}
			const int physMask = NanoClient::readPhysicalCamMask();
			if (physMask != m_client->m_camMask) {
				m_client->applyCamMask(m_browser, physMask);
				if (physMask == 0) {
					m_client->m_camTaskActive = false;
					return;
				}
			}
			CefPostDelayedTask(TID_UI, this, 16);
		}
		IMPLEMENT_REFCOUNTING(CamMaskTask);
	};

	void applyCamMask(CefRefPtr<CefBrowser> browser, int nextMask) {
		if (nextMask == m_camMask) return;
		m_camMask = nextMask;
		if (browser && browser->GetMainFrame()) {
			browser->GetMainFrame()->ExecuteJavaScript(
				"window.__flowCamMask && window.__flowCamMask(" + std::to_string(m_camMask) + ");", "", 0);
		}
		if (m_camMask != 0 && !m_camTaskActive) {
			m_camTaskActive = true;
			CefPostDelayedTask(TID_UI, new CamMaskTask(this, browser, m_camSeq), 16);
		} else if (m_camMask == 0) {
			++m_camSeq;
			m_camTaskActive = false;
		}
	}
public:
	NanoClient() {};

	virtual CefRefPtr<CefLifeSpanHandler> GetLifeSpanHandler() override { return this; }
	virtual CefRefPtr<CefKeyboardHandler> GetKeyboardHandler() override { return this; }
	virtual CefRefPtr<CefFocusHandler> GetFocusHandler() override { return this; }

	virtual void OnGotFocus(CefRefPtr<CefBrowser> browser) override {
		applyCamMask(browser, 0);
	}

	virtual bool OnPreKeyEvent(CefRefPtr<CefBrowser> browser,
	                           const CefKeyEvent& event,
	                           CefEventHandle os_event,
	                           bool* is_keyboard_shortcut) override {
		const int vk = event.windows_key_code;
		const bool ctrlDown = (event.modifiers & EVENTFLAG_CONTROL_DOWN) != 0;
		const bool altDown  = (event.modifiers & EVENTFLAG_ALT_DOWN) != 0;
		const bool shiftDown = (event.modifiers & EVENTFLAG_SHIFT_DOWN) != 0;
		const bool isRepeat = (event.modifiers & EVENTFLAG_IS_REPEAT) != 0;
		const int camBit = camBitForVk(vk);

		if (m_camMask != 0) {
			if (!ctrlDown || altDown || shiftDown || (event.type == KEYEVENT_KEYUP && (vk == 0x11 || vk == 0xA2 || vk == 0xA3))) {
				applyCamMask(browser, 0);
			} else if (event.type == KEYEVENT_KEYUP && camBit != 0) {
				applyCamMask(browser, readPhysicalCamMask() & ~camBit);
			}
		}

		if (ctrlDown && !altDown && !shiftDown && camBit != 0) {
			if (is_keyboard_shortcut) *is_keyboard_shortcut = false;
			if (event.type == KEYEVENT_RAWKEYDOWN && !isRepeat) {
				applyCamMask(browser, readPhysicalCamMask() | camBit);
			} else if (event.type == KEYEVENT_KEYUP) {
				applyCamMask(browser, readPhysicalCamMask() & ~camBit);
			}
			// Consume Ctrl+W completely so Chrome never triggers Close Tab; let A/S/D reach inputs (Ctrl+A)
			return (vk == 'W');
		}
		if (ctrlDown && (vk == 'N' || vk == 'R' || vk == 'P' || vk == 'S')) {
			if (is_keyboard_shortcut) *is_keyboard_shortcut = false;
			return false;
		}
		if (altDown && vk == 0x20) {
			if (is_keyboard_shortcut) *is_keyboard_shortcut = false;
			if (event.type == KEYEVENT_RAWKEYDOWN && !isRepeat && browser && browser->GetMainFrame()) {
				browser->GetMainFrame()->ExecuteJavaScript(
					"window.__flowCefKey && window.__flowCefKey('alt_space', true);", "", 0);
			}
			return true; // Prevent Windows Alt+Space system menu popup during Alt wire cancel
		}
		return false;
	}

	virtual bool OnKeyEvent(CefRefPtr<CefBrowser> browser,
	                        const CefKeyEvent& event,
	                        CefEventHandle os_event) override {
		const int vk = event.windows_key_code;
		const bool ctrlDown = (event.modifiers & EVENTFLAG_CONTROL_DOWN) != 0;
		const bool altDown  = (event.modifiers & EVENTFLAG_ALT_DOWN) != 0;
		const bool shiftDown = (event.modifiers & EVENTFLAG_SHIFT_DOWN) != 0;
		const int camBit = camBitForVk(vk);

		if (m_camMask != 0) {
			if (!ctrlDown || altDown || shiftDown || (event.type == KEYEVENT_KEYUP && (vk == 0x11 || vk == 0xA2 || vk == 0xA3))) {
				applyCamMask(browser, 0);
			} else if (event.type == KEYEVENT_KEYUP && camBit != 0) {
				applyCamMask(browser, readPhysicalCamMask() & ~camBit);
			}
		}

		if (ctrlDown && !altDown && !shiftDown && camBit != 0) {
			return true;
		}
		if (ctrlDown && (vk == 'N' || vk == 'R' || vk == 'P')) {
			return true;
		}
		if (altDown && vk == 0x20) {
			return true;
		}
		return false;
	}

	virtual void OnAfterCreated(CefRefPtr<CefBrowser> browser) override {
		m_browser = browser;
#if defined(_WIN32)
		if (g_mainWindow) {
			PostMessage(g_mainWindow, WM_SIZE, 0, 0);
		}
#endif
	}

	virtual void OnBeforeClose(CefRefPtr<CefBrowser> browser) override {
		m_browser = nullptr;
#if !defined(_WIN32)
		CefQuitMessageLoop();
#endif
	}

	CefRefPtr<CefBrowser> GetBrowser() { return m_browser; }

	IMPLEMENT_REFCOUNTING(NanoClient);
};



class NanoApp : public CefApp, public CefBrowserProcessHandler {
public:

	CefRefPtr<CefBrowserProcessHandler> GetBrowserProcessHandler() override {
		return this;
	}

	void OnContextInitialized() override {
		CefRegisterSchemeHandlerFactory("app", "local", new NanoSchemeHandlerFactory{});
		CefRegisterSchemeHandlerFactory("app", "func", new NanoQuerryHandlerFactory{});
	}

	void OnRegisterCustomSchemes(CefRawPtr<CefSchemeRegistrar> registrar) override {
		registrar->AddCustomScheme(
			"app",
			CEF_SCHEME_OPTION_STANDARD |
			CEF_SCHEME_OPTION_SECURE |
			CEF_SCHEME_OPTION_CSP_BYPASSING |
			CEF_SCHEME_OPTION_CORS_ENABLED |
			CEF_SCHEME_OPTION_FETCH_ENABLED
		);

	}
public:
	IMPLEMENT_REFCOUNTING(NanoApp);
};