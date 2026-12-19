#define NOMINMAX

#include <algorithm>
#include <filesystem>
#include <iostream>
#include <string>
#include <vector>

#if defined(_WIN32)
  #include <Windows.h>
  #include <shobjidl.h>
#endif

#include "resource.h"
#include "Backend/PlatformPaths.h"
#include "Backend/PlatformLogs.h"

std::string DllFolder = "Special/";

#include "Backend/DataManager.h"
#include "Backend/Functionlity/FlyCompiler/flyCompiler.hpp"
#include "Backend/Cores/SmartFunction/SmartFunction.h"
#include "Backend/HeadlessRunner.h"

std::string MLF;
std::vector<std::string> LoadFiles;
std::string LocalSaveFile;

FlyCompiler FC{};
DataManager DM{};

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

#include "RmlUI/FlowRmlBackend.h"
#include "RmlUI/FlowRmlApp.h"

std::string flowHandleBrowseDialog(const std::string& mode, const std::string& initialDir) {
	std::string result;
	HRESULT hrCom = CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE);
	HWND ownerHwnd = flow_rml::GetWindowHandle();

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
			if (SUCCEEDED(sdlg->Show(ownerHwnd))) {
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
			if (SUCCEEDED(dlg->Show(ownerHwnd))) {
				IShellItem* item = nullptr;
				if (SUCCEEDED(dlg->GetResult(&item))) readItemPath(item);
			}
			dlg->Release();
		}
	}
	if (SUCCEEDED(hrCom)) CoUninitialize();
	return result;
}

int APIENTRY WinMain(HINSTANCE /*hInstance*/, HINSTANCE /*hPrevInstance*/, LPSTR /*lpCmdLine*/, int /*nCmdShow*/) {
	if (int cliRc = flow_headless::tryHandleHeadlessCliWinMain(); cliRc >= 0) {
		return cliRc;
	}

	initPortablePaths();
	flow_logs::initConsoleCapture(true);

	DM.LA.loadCachedAstOrParse(LoadFiles, LocalSaveFile);
	DM.init();

	bool isReleaseBuild = false;
#if defined(NDEBUG)
	isReleaseBuild = true;
#endif

	if (!flow_rml::InitializeBackend("Flow++ - Visual C++ & OpenCL IDE (RmlUi DX11)", 1320, 840, true, IDI_FLOW_ICON)) {
		std::cerr << "Failed to initialize Flow++ RmlUi DX11 backend.\n";
		return 1;
	}

	{
		flow_rml::FlowRmlApp app(DM, flowHandleBrowseDialog);
		if (!app.InitializeAndLoad(IDI_FLOW_ICON, isReleaseBuild)) {
			flow_rml::ShutdownBackend();
			std::cerr << "Failed to load Flow++ RmlUi IDE document.\n";
			return 1;
		}
		app.Run();
	}

	flow_rml::ShutdownBackend();
	return 0;
}

#else

int main(int argc, char* argv[]) {
	if (int cliRc = flow_headless::tryHandleHeadlessCli(argc, argv); cliRc >= 0) {
		return cliRc;
	}
	initPortablePaths();
	flow_logs::initConsoleCapture(true);
	DM.LA.loadCachedAstOrParse(LoadFiles, LocalSaveFile);
	DM.init();
	std::cout << "Flow++ Headless CLI ready. Run with --help for CLI options.\n";
	return 0;
}

#endif
