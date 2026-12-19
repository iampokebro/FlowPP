#include "FlowRmlBackend.h"
#include "../Backend/PlatformPaths.h"

#include "../ThirdParty/RmlUi/Backends/RmlUi_Include_Windows.h"
#include "../ThirdParty/RmlUi/Backends/RmlUi_Platform_Win32.h"
#include "../ThirdParty/RmlUi/Backends/RmlUi_Renderer_DX11.h"

#include <wincodec.h>
#include <wrl/client.h>

#include <chrono>
#include <cstdio>
#include <filesystem>
#include <optional>
#include <vector>

#include <RmlUi/Core/Context.h>
#include <RmlUi/Core/Core.h>
#include <RmlUi/Core/Element.h>
#include <RmlUi/Core/Log.h>

#pragma comment(lib, "d3d11.lib")
#pragma comment(lib, "dxgi.lib")
#pragma comment(lib, "d3dcompiler.lib")
#pragma comment(lib, "dwrite.lib")
#pragma comment(lib, "windowscodecs.lib")

namespace flow_rml {

class FlowFileInterface final : public Rml::FileInterface {
public:
    std::filesystem::path resolvePath(const Rml::String& path) const {
        namespace fs = std::filesystem;
        std::error_code ec;
        fs::path p(path);
        if (p.is_absolute() && fs::exists(p, ec)) return p;

        const fs::path appData = flow_paths::getAppDataDir();
        const fs::path exeDir = flow_paths::getExecutableDir();
        const fs::path candidates[] = {
            appData / "RmlUI" / p,
            appData / "Frontend" / p,
            appData / p,
            exeDir / p,
            exeDir / ".." / ".." / p,
            fs::current_path(ec) / p
        };
        for (const auto& c : candidates) {
            if (fs::exists(c, ec) && !fs::is_directory(c, ec)) {
                return fs::weakly_canonical(c, ec);
            }
        }
        return appData / "RmlUI" / p;
    }

    Rml::FileHandle Open(const Rml::String& path) override {
        const std::filesystem::path resolved = resolvePath(path);
        FILE* fp = nullptr;
        _wfopen_s(&fp, resolved.wstring().c_str(), L"rb");
        return reinterpret_cast<Rml::FileHandle>(fp);
    }

    void Close(Rml::FileHandle file) override {
        if (file) std::fclose(reinterpret_cast<FILE*>(file));
    }

    size_t Read(void* buffer, size_t size, Rml::FileHandle file) override {
        if (!file) return 0;
        return std::fread(buffer, 1, size, reinterpret_cast<FILE*>(file));
    }

    bool Seek(Rml::FileHandle file, long offset, int origin) override {
        if (!file) return false;
        return std::fseek(reinterpret_cast<FILE*>(file), offset, origin) == 0;
    }

    size_t Tell(Rml::FileHandle file) override {
        if (!file) return 0;
        long pos = std::ftell(reinterpret_cast<FILE*>(file));
        return pos >= 0 ? static_cast<size_t>(pos) : 0;
    }
};

class FlowRenderInterface_DX11 final : public RenderInterface_DX11 {
public:
    explicit FlowRenderInterface_DX11(ID3D11Device* p_d3d_device, FlowFileInterface& file_if)
        : RenderInterface_DX11(p_d3d_device), fileIf_(file_if) {}

    Rml::TextureHandle LoadTexture(Rml::Vector2i& texture_dimensions, const Rml::String& source) override {
        const std::filesystem::path resolved = fileIf_.resolvePath(source);
        std::error_code ec;
        if (!std::filesystem::exists(resolved, ec)) {
            return 0;
        }

        Microsoft::WRL::ComPtr<IWICImagingFactory> wic;
        HRESULT hr = CoCreateInstance(CLSID_WICImagingFactory, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&wic));
        if (FAILED(hr) || !wic) return 0;

        Microsoft::WRL::ComPtr<IWICBitmapDecoder> decoder;
        hr = wic->CreateDecoderFromFilename(resolved.wstring().c_str(), nullptr, GENERIC_READ, WICDecodeMetadataCacheOnDemand, &decoder);
        if (FAILED(hr) || !decoder) return 0;

        Microsoft::WRL::ComPtr<IWICBitmapFrameDecode> frame;
        hr = decoder->GetFrame(0, &frame);
        if (FAILED(hr) || !frame) return 0;

        UINT w = 0, h = 0;
        frame->GetSize(&w, &h);
        if (w == 0 || h == 0) return 0;

        Microsoft::WRL::ComPtr<IWICFormatConverter> converter;
        hr = wic->CreateFormatConverter(&converter);
        if (FAILED(hr) || !converter) return 0;

        hr = converter->Initialize(frame.Get(), GUID_WICPixelFormat32bppPRGBA, WICBitmapDitherTypeNone, nullptr, 0.0, WICBitmapPaletteTypeCustom);
        if (FAILED(hr)) return 0;

        std::vector<Rml::byte> pixels(static_cast<size_t>(w) * h * 4, 0);
        hr = converter->CopyPixels(nullptr, w * 4, static_cast<UINT>(pixels.size()), pixels.data());
        if (FAILED(hr)) return 0;

        texture_dimensions = { static_cast<int>(w), static_cast<int>(h) };
        return GenerateTexture({ pixels.data(), pixels.size() }, texture_dimensions);
    }

private:
    FlowFileInterface& fileIf_;
};

#ifndef DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2
  #define DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 ((HANDLE)-4)
#endif
#ifndef WM_DPICHANGED
  #define WM_DPICHANGED 0x02E0
#endif

using ProcSetProcessDpiAwarenessContext = BOOL(WINAPI*)(HANDLE value);
using ProcGetDpiForWindow = UINT(WINAPI*)(HWND hwnd);
using ProcAdjustWindowRectExForDpi = BOOL(WINAPI*)(LPRECT lpRect, DWORD dwStyle, BOOL bMenu, DWORD dwExStyle, UINT dpi);

struct DeviceResources {
    ID3D11Device* pd3dDevice = nullptr;
    ID3D11DeviceContext* pd3dDeviceContext = nullptr;
    IDXGISwapChain* pSwapChain = nullptr;
    bool swapchain_occluded = false;
    ID3D11RenderTargetView* pMainRenderTargetView = nullptr;
};

struct BackendState {
    FlowFileInterface file_interface;
    SystemInterface_Win32 system_interface;
    std::optional<FlowRenderInterface_DX11> render_interface;
    TextInputMethodEditor_Win32 ime;

    HINSTANCE instance_handle = nullptr;
    std::wstring class_name = L"FlowPlusPlusRmlUiWnd";
    HWND window_handle = nullptr;
    DeviceResources d3d;

    bool has_dpi_support = false;
    ProcGetDpiForWindow procGetDpiForWindow = nullptr;
    ProcAdjustWindowRectExForDpi procAdjustWindowRectExForDpi = nullptr;

    bool context_dimensions_dirty = true;
    bool buffer_dimensions_dirty = true;
    Rml::Vector2i window_dimensions{ 1280, 820 };
    bool running = true;
    bool com_initialized = false;

    Rml::Context* context = nullptr;
    KeyDownCallback key_down_callback = nullptr;

    std::chrono::steady_clock::time_point fps_window_start = std::chrono::steady_clock::now();
    int fps_frame_count = 0;
    float current_fps = 0.0f;
    int refresh_hz = 60;
};

static int QueryMonitorRefreshHz(HWND hwnd) {
    HMONITOR mon = hwnd ? MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST) : nullptr;
    if (mon) {
        MONITORINFOEXW mi{};
        mi.cbSize = sizeof(mi);
        if (GetMonitorInfoW(mon, &mi)) {
            DEVMODEW dm{};
            dm.dmSize = sizeof(dm);
            if (EnumDisplaySettingsW(mi.szDevice, ENUM_CURRENT_SETTINGS, &dm) && dm.dmDisplayFrequency > 1) {
                return static_cast<int>(dm.dmDisplayFrequency);
            }
        }
    }
    DEVMODEW dm{};
    dm.dmSize = sizeof(dm);
    if (EnumDisplaySettingsW(nullptr, ENUM_CURRENT_SETTINGS, &dm) && dm.dmDisplayFrequency > 1) {
        return static_cast<int>(dm.dmDisplayFrequency);
    }
    return 60;
}

static Rml::UniquePtr<BackendState> g_state;

static float GetDpiRatio(HWND hwnd) {
    if (g_state && g_state->has_dpi_support && g_state->procGetDpiForWindow && hwnd) {
        UINT dpi = g_state->procGetDpiForWindow(hwnd);
        if (dpi > 0) return static_cast<float>(dpi) / 96.0f;
    }
    return 1.0f;
}

static void CreateRenderTarget() {
    if (!g_state || !g_state->d3d.pSwapChain || !g_state->d3d.pd3dDevice) return;
    ID3D11Texture2D* pBackBuffer = nullptr;
    if (SUCCEEDED(g_state->d3d.pSwapChain->GetBuffer(0, IID_PPV_ARGS(&pBackBuffer))) && pBackBuffer) {
        g_state->d3d.pd3dDevice->CreateRenderTargetView(pBackBuffer, nullptr, &g_state->d3d.pMainRenderTargetView);
        pBackBuffer->Release();
    }
}

static void CleanupRenderTarget() {
    if (g_state && g_state->d3d.pMainRenderTargetView) {
        g_state->d3d.pMainRenderTargetView->Release();
        g_state->d3d.pMainRenderTargetView = nullptr;
    }
}

static bool CreateDeviceD3D(HWND hwnd) {
    DXGI_SWAP_CHAIN_DESC sd{};
    sd.BufferCount = 2;
    sd.BufferDesc.Format = DXGI_FORMAT_R8G8B8A8_UNORM;
    sd.BufferDesc.RefreshRate.Numerator = 60;
    sd.BufferDesc.RefreshRate.Denominator = 1;
    sd.Flags = DXGI_SWAP_CHAIN_FLAG_ALLOW_MODE_SWITCH;
    sd.BufferUsage = DXGI_USAGE_RENDER_TARGET_OUTPUT;
    sd.OutputWindow = hwnd;
    sd.SampleDesc.Count = 1;
    sd.Windowed = TRUE;
    sd.SwapEffect = DXGI_SWAP_EFFECT_FLIP_DISCARD;

    D3D_FEATURE_LEVEL featureLevel{};
    const D3D_FEATURE_LEVEL featureLevels[2] = { D3D_FEATURE_LEVEL_11_0, D3D_FEATURE_LEVEL_10_0 };
    HRESULT res = D3D11CreateDeviceAndSwapChain(
        nullptr, D3D_DRIVER_TYPE_HARDWARE, nullptr, 0, featureLevels, 2, D3D11_SDK_VERSION,
        &sd, &g_state->d3d.pSwapChain, &g_state->d3d.pd3dDevice, &featureLevel, &g_state->d3d.pd3dDeviceContext);
    if (res == DXGI_ERROR_UNSUPPORTED) {
        res = D3D11CreateDeviceAndSwapChain(
            nullptr, D3D_DRIVER_TYPE_WARP, nullptr, 0, featureLevels, 2, D3D11_SDK_VERSION,
            &sd, &g_state->d3d.pSwapChain, &g_state->d3d.pd3dDevice, &featureLevel, &g_state->d3d.pd3dDeviceContext);
    }
    if (FAILED(res)) return false;
    CreateRenderTarget();
    return true;
}

static void CleanupDeviceD3D() {
    CleanupRenderTarget();
    if (!g_state) return;
    if (g_state->d3d.pSwapChain) { g_state->d3d.pSwapChain->Release(); g_state->d3d.pSwapChain = nullptr; }
    if (g_state->d3d.pd3dDeviceContext) { g_state->d3d.pd3dDeviceContext->Release(); g_state->d3d.pd3dDeviceContext = nullptr; }
    if (g_state->d3d.pd3dDevice) { g_state->d3d.pd3dDevice->Release(); g_state->d3d.pd3dDevice = nullptr; }
}

static LRESULT CALLBACK WindowProc(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam) {
    switch (msg) {
    case WM_CLOSE:
        if (g_state) g_state->running = false;
        return 0;
    case WM_SIZE: {
        const int w = LOWORD(lParam);
        const int h = HIWORD(lParam);
        if (g_state && w > 0 && h > 0 && wParam != SIZE_MINIMIZED) {
            g_state->window_dimensions = { w, h };
            g_state->buffer_dimensions_dirty = true;
            g_state->context_dimensions_dirty = true;
        }
        return 0;
    }
    case WM_DPICHANGED: {
        if (g_state) {
            g_state->context_dimensions_dirty = true;
            RECT* const suggested = reinterpret_cast<RECT*>(lParam);
            SetWindowPos(hwnd, nullptr, suggested->left, suggested->top,
                suggested->right - suggested->left, suggested->bottom - suggested->top,
                SWP_NOZORDER | SWP_NOACTIVATE);
        }
        return 0;
    }
    case WM_KEYDOWN: {
        if (g_state && g_state->key_down_callback && g_state->context) {
            const Rml::Input::KeyIdentifier key = RmlWin32::ConvertKey(static_cast<int>(wParam));
            const int mods = RmlWin32::GetKeyModifierState();
            const float ratio = GetDpiRatio(hwnd);
            if (!g_state->key_down_callback(g_state->context, key, mods, ratio, true))
                return 0;
        }
        break;
    }
    default:
        break;
    }

    if (g_state && g_state->context) {
        if (!RmlWin32::WindowProcedure(g_state->context, g_state->ime, hwnd, msg, wParam, lParam))
            return 0;
    }

    if (msg == WM_KEYDOWN && g_state && g_state->key_down_callback && g_state->context) {
        const Rml::Input::KeyIdentifier key = RmlWin32::ConvertKey(static_cast<int>(wParam));
        const int mods = RmlWin32::GetKeyModifierState();
        const float ratio = GetDpiRatio(hwnd);
        if (!g_state->key_down_callback(g_state->context, key, mods, ratio, false))
            return 0;
    }

    return DefWindowProcW(hwnd, msg, wParam, lParam);
}

bool InitializeBackend(const char* window_name, int width, int height, bool allow_resize, int icon_resource_id) {
    if (g_state) return false;

    g_state = Rml::MakeUnique<BackendState>();
    g_state->instance_handle = GetModuleHandleW(nullptr);
    g_state->com_initialized = SUCCEEDED(CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE));

    HMODULE user32 = GetModuleHandleA("User32.dll");
    if (user32) {
        auto pSetDpi = reinterpret_cast<ProcSetProcessDpiAwarenessContext>(reinterpret_cast<void*>(GetProcAddress(user32, "SetProcessDpiAwarenessContext")));
        g_state->procGetDpiForWindow = reinterpret_cast<ProcGetDpiForWindow>(reinterpret_cast<void*>(GetProcAddress(user32, "GetDpiForWindow")));
        g_state->procAdjustWindowRectExForDpi = reinterpret_cast<ProcAdjustWindowRectExForDpi>(reinterpret_cast<void*>(GetProcAddress(user32, "AdjustWindowRectExForDpi")));
        if (pSetDpi && g_state->procGetDpiForWindow && g_state->procAdjustWindowRectExForDpi) {
            if (pSetDpi(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2)) {
                g_state->has_dpi_support = true;
            }
        }
    }

    HICON appIcon = icon_resource_id != 0
        ? LoadIconW(g_state->instance_handle, MAKEINTRESOURCEW(icon_resource_id))
        : LoadIconW(nullptr, MAKEINTRESOURCEW(32512));

    WNDCLASSEXW wc{};
    wc.cbSize = sizeof(WNDCLASSEXW);
    wc.style = CS_CLASSDC;
    wc.lpfnWndProc = WindowProc;
    wc.hInstance = g_state->instance_handle;
    wc.hIcon = appIcon;
    wc.hIconSm = appIcon;
    wc.hCursor = LoadCursorW(nullptr, MAKEINTRESOURCEW(32512));
    wc.lpszClassName = g_state->class_name.c_str();
    if (!RegisterClassExW(&wc)) {
        g_state.reset();
        return false;
    }

    DWORD style = WS_OVERLAPPEDWINDOW;
    if (!allow_resize) style &= ~(WS_THICKFRAME | WS_MAXIMIZEBOX);
    DWORD exStyle = WS_EX_APPWINDOW | WS_EX_WINDOWEDGE;

    const std::wstring wTitle = RmlWin32::ConvertToUTF16(Rml::String(window_name));
    HWND hwnd = CreateWindowExW(exStyle, g_state->class_name.c_str(), wTitle.c_str(), style,
        0, 0, 0, 0, nullptr, nullptr, g_state->instance_handle, nullptr);
    if (!hwnd) {
        UnregisterClassW(g_state->class_name.c_str(), g_state->instance_handle);
        g_state.reset();
        return false;
    }

    g_state->window_handle = hwnd;
    const float dpiRatio = GetDpiRatio(hwnd);
    width = static_cast<int>(width * dpiRatio);
    height = static_cast<int>(height * dpiRatio);

    RECT wr{ 0, 0, static_cast<LONG>(width), static_cast<LONG>(height) };
    if (g_state->has_dpi_support && g_state->procAdjustWindowRectExForDpi) {
        g_state->procAdjustWindowRectExForDpi(&wr, style, FALSE, exStyle, static_cast<UINT>(dpiRatio * 96.0f));
    } else {
        AdjustWindowRectEx(&wr, style, FALSE, exStyle);
    }

    int screenW = GetSystemMetrics(SM_CXSCREEN);
    int screenH = GetSystemMetrics(SM_CYSCREEN);
    int wndW = static_cast<int>(wr.right - wr.left);
    int wndH = static_cast<int>(wr.bottom - wr.top);
    int posX = std::max(0, (screenW - wndW) / 2);
    int posY = std::max(0, (screenH - wndH) / 2);
    SetWindowPos(hwnd, HWND_TOP, posX, posY, wndW, wndH, SWP_NOACTIVATE);

    RECT clientRect{};
    GetClientRect(hwnd, &clientRect);
    g_state->window_dimensions = { static_cast<int>(clientRect.right), static_cast<int>(clientRect.bottom) };

    if (!CreateDeviceD3D(hwnd)) {
        DestroyWindow(hwnd);
        UnregisterClassW(g_state->class_name.c_str(), g_state->instance_handle);
        g_state.reset();
        return false;
    }

    g_state->system_interface.SetWindow(hwnd);
    g_state->render_interface.emplace(g_state->d3d.pd3dDevice, g_state->file_interface);
    g_state->render_interface->SetViewport(g_state->window_dimensions.x, g_state->window_dimensions.y);
    g_state->refresh_hz = QueryMonitorRefreshHz(hwnd);
    g_state->fps_window_start = std::chrono::steady_clock::now();

    return true;
}

void ShowBackendWindow(bool show) {
    if (!g_state || !g_state->window_handle) return;
    ShowWindow(g_state->window_handle, show ? SW_SHOWMAXIMIZED : SW_HIDE);
    if (show) {
        UpdateWindow(g_state->window_handle);
        SetProcessWorkingSetSize(GetCurrentProcess(), static_cast<SIZE_T>(-1), static_cast<SIZE_T>(-1));
    }
}

void ShutdownBackend() {
    if (!g_state) return;
    g_state->render_interface.reset();
    CleanupDeviceD3D();
    if (g_state->window_handle) {
        DestroyWindow(g_state->window_handle);
        g_state->window_handle = nullptr;
    }
    UnregisterClassW(g_state->class_name.c_str(), g_state->instance_handle);
    if (g_state->com_initialized) CoUninitialize();
    g_state.reset();
}

Rml::SystemInterface* GetSystemInterface() { return g_state ? &g_state->system_interface : nullptr; }
Rml::RenderInterface* GetRenderInterface() { return (g_state && g_state->render_interface) ? &(*g_state->render_interface) : nullptr; }
Rml::FileInterface* GetFileInterface() { return g_state ? &g_state->file_interface : nullptr; }
HWND GetWindowHandle() { return g_state ? g_state->window_handle : nullptr; }

void MinimizeWindow() { if (g_state && g_state->window_handle) ShowWindow(g_state->window_handle, SW_MINIMIZE); }
bool IsWindowMaximized() { return g_state && g_state->window_handle && IsZoomed(g_state->window_handle); }
bool ToggleMaximizeWindow() {
    if (!g_state || !g_state->window_handle) return false;
    ShowWindow(g_state->window_handle, IsWindowMaximized() ? SW_RESTORE : SW_MAXIMIZE);
    return IsWindowMaximized();
}
void BeginWindowDrag() {
    if (g_state && g_state->window_handle) {
        ReleaseCapture();
        SendMessageW(g_state->window_handle, WM_NCLBUTTONDOWN, HTCAPTION, 0);
    }
}
void CloseBackendWindow() {
    if (g_state) g_state->running = false;
}

bool ProcessEvents(Rml::Context* context, KeyDownCallback key_down_callback, bool /*power_save*/) {
    if (!g_state) return false;
    g_state->context = context;
    g_state->key_down_callback = key_down_callback;

    MSG msg{};
    while (PeekMessageW(&msg, nullptr, 0U, 0U, PM_REMOVE)) {
        if (msg.message == WM_QUIT) g_state->running = false;
        TranslateMessage(&msg);
        DispatchMessageW(&msg);
    }

    g_state->context = nullptr;
    g_state->key_down_callback = nullptr;

    if (context && g_state->buffer_dimensions_dirty && g_state->window_dimensions.x > 0 && g_state->window_dimensions.y > 0) {
        CleanupRenderTarget();
        g_state->d3d.pSwapChain->ResizeBuffers(0, static_cast<UINT>(g_state->window_dimensions.x),
            static_cast<UINT>(g_state->window_dimensions.y), DXGI_FORMAT_UNKNOWN, 0);
        CreateRenderTarget();
        g_state->render_interface->SetViewport(g_state->window_dimensions.x, g_state->window_dimensions.y);
        g_state->buffer_dimensions_dirty = false;
    }

    if (context && g_state->context_dimensions_dirty) {
        context->SetDimensions(g_state->window_dimensions);
        context->SetDensityIndependentPixelRatio(GetDpiRatio(g_state->window_handle));
        g_state->context_dimensions_dirty = false;
    }

    return g_state->running;
}

void BeginFrame() {
    if (!g_state || !g_state->render_interface) return;
    g_state->render_interface->Clear(g_state->d3d.pMainRenderTargetView);
    g_state->render_interface->BeginFrame();
}

void PresentFrame() {
    if (!g_state || !g_state->render_interface || !g_state->d3d.pSwapChain) return;
    g_state->render_interface->EndFrame(g_state->d3d.pMainRenderTargetView);
    HRESULT hr = g_state->d3d.pSwapChain->Present(1, 0);
    g_state->d3d.swapchain_occluded = (hr == DXGI_STATUS_OCCLUDED);

    ++g_state->fps_frame_count;
    const auto now = std::chrono::steady_clock::now();
    const auto elapsedMs = std::chrono::duration_cast<std::chrono::milliseconds>(now - g_state->fps_window_start).count();
    if (elapsedMs >= 500) {
        g_state->current_fps = static_cast<float>(g_state->fps_frame_count) * 1000.0f / static_cast<float>(elapsedMs);
        g_state->fps_frame_count = 0;
        g_state->fps_window_start = now;
        g_state->refresh_hz = QueryMonitorRefreshHz(g_state->window_handle);
    }
}

float GetCurrentFps() {
    return g_state ? g_state->current_fps : 0.0f;
}

int GetMonitorRefreshHz() {
    return g_state ? g_state->refresh_hz : 60;
}

void RunMainLoop(Rml::Context* context, KeyDownCallback key_down_callback, const FrameTickCallback& on_tick) {
    while (ProcessEvents(context, key_down_callback, false)) {
        if (on_tick) on_tick(context);
        if (context) context->Update();
        if (g_state && g_state->window_dimensions.x > 0 && g_state->window_dimensions.y > 0 && g_state->d3d.pMainRenderTargetView) {
            BeginFrame();
            if (context) context->Render();
            PresentFrame();
        } else {
            Sleep(16);
        }
    }
}

} // namespace flow_rml
