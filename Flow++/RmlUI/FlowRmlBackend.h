#pragma once

#include <functional>
#include <string>

#include <RmlUi/Core/Context.h>
#include <RmlUi/Core/FileInterface.h>
#include <RmlUi/Core/Input.h>
#include <RmlUi/Core/RenderInterface.h>
#include <RmlUi/Core/SystemInterface.h>

#if defined(_WIN32)
  #ifndef NOMINMAX
    #define NOMINMAX
  #endif
  #include <windows.h>
#endif

namespace flow_rml {

using KeyDownCallback = bool (*)(Rml::Context* context, Rml::Input::KeyIdentifier key, int key_modifier, float native_dp_ratio, bool priority);
using FrameTickCallback = std::function<void(Rml::Context* context)>;

bool InitializeBackend(const char* window_name, int width, int height, bool allow_resize, int icon_resource_id = 0);
void ShutdownBackend();
void ShowBackendWindow(bool show = true);

Rml::SystemInterface* GetSystemInterface();
Rml::RenderInterface* GetRenderInterface();
Rml::FileInterface* GetFileInterface();

HWND GetWindowHandle();
void MinimizeWindow();
bool ToggleMaximizeWindow();
bool IsWindowMaximized();
void BeginWindowDrag();
void CloseBackendWindow();

bool ProcessEvents(Rml::Context* context, KeyDownCallback key_down_callback = nullptr, bool power_save = false);
void BeginFrame();
void PresentFrame();
float GetCurrentFps();
int GetMonitorRefreshHz();

void RunMainLoop(Rml::Context* context, KeyDownCallback key_down_callback, const FrameTickCallback& on_tick);

} // namespace flow_rml
