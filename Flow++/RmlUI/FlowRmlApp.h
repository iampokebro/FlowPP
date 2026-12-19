#pragma once

#include <algorithm>
#include <cctype>
#include <chrono>
#include <cstdio>
#include <filesystem>
#include <functional>
#include <memory>
#include <sstream>
#include <string>
#include <tuple>
#include <unordered_set>
#include <vector>

#include <RmlUi/Core/Context.h>
#include <RmlUi/Core/Core.h>
#include <RmlUi/Core/Element.h>
#include <RmlUi/Core/ElementDocument.h>
#include <RmlUi/Core/Elements/ElementFormControlInput.h>
#include <RmlUi/Core/Elements/ElementFormControlTextArea.h>
#include <RmlUi/Core/Event.h>
#include <RmlUi/Core/EventListener.h>
#include <RmlUi/Core/Factory.h>
#include <RmlUi/Core/StringUtilities.h>
#include <RmlUi/Debugger.h>

#include "../Backend/DataManager.h"
#include "../Backend/FlowValidator.h"
#include "../Backend/HeadlessRunner.h"
#include "../Backend/PlatformLogs.h"
#include "../Backend/PlatformPaths.h"
#include "../Backend/StandaloneBuilder.h"
#include "../Backend/WorkspaceSerializer.h"

#include "FlowCanvasElement.h"
#include "FlowFontEngineWin32.h"
#include "FlowGraphModel.h"
#include "FlowRmlBackend.h"

namespace flow_rml {

class FlowLambdaListener final : public Rml::EventListener {
public:
    explicit FlowLambdaListener(std::function<void(Rml::Event&)> fn) : fn_(std::move(fn)) {}
    void ProcessEvent(Rml::Event& event) override {
        if (fn_) fn_(event);
    }
private:
    std::function<void(Rml::Event&)> fn_;
};

class FlowRmlApp {
public:
    using BrowseFn = std::function<std::string(const std::string& mode, const std::string& initialDir)>;

    explicit FlowRmlApp(DataManager& dm, BrowseFn browseFn)
        : dm_(dm), browseFn_(std::move(browseFn)) {}

    ~FlowRmlApp() {
        Shutdown();
    }

    static FlowRmlApp*& ActiveInstance() {
        static FlowRmlApp* inst = nullptr;
        return inst;
    }

    static bool HandleKeyDownGlobal(Rml::Context* ctx, Rml::Input::KeyIdentifier key, int mods, float /*dp*/, bool priority) {
        if (!priority || !ActiveInstance()) return true;
        return ActiveInstance()->onGlobalKeyDown(ctx, key, mods);
    }

    bool InitializeAndLoad(int /*iconResId*/, bool isReleaseBuild) {
        ActiveInstance() = this;
        isReleaseBuild_ = isReleaseBuild;

        Rml::SetSystemInterface(GetSystemInterface());
        Rml::SetRenderInterface(GetRenderInterface());
        Rml::SetFileInterface(GetFileInterface());

        fontEngine_ = std::make_unique<FlowFontEngineWin32>();
        Rml::SetFontEngineInterface(fontEngine_.get());

        if (!Rml::Initialise()) return false;
        rmlInitialized_ = true;

        canvasInstancer_ = std::make_unique<Rml::ElementInstancerGeneric<FlowCanvasElement>>();
        Rml::Factory::RegisterElementInstancer("flowcanvas", canvasInstancer_.get());

        context_ = Rml::CreateContext("main", { 1320, 840 });
        if (!context_) return false;

        doc_ = context_->LoadDocument("flow_ide.rml");
        if (!doc_) return false;

        canvasEl_ = dynamic_cast<FlowCanvasElement*>(doc_->GetElementById("nodeCanvas"));
        if (canvasEl_) {
            canvasEl_->onNodeSelected = [this](const std::string& nid) { populateInspector(nid); };
            canvasEl_->onNodeDoubleClicked = [this](const std::string& nid) {
                closeInlineCanvasEditor();
                openNodeEditorModal(nid);
            };
            canvasEl_->onNodeActionClicked = [this](const std::string& nid) {
                closeInlineCanvasEditor();
                executeSingleNodeRuntime(nid);
            };
            canvasEl_->onNodeCloseClicked = [this](const std::string& nid) {
                closeNodeById(nid);
            };
            canvasEl_->onNodeCodeClicked = [this](const std::string& nid) {
                closeInlineNodeField();
                openInlineCanvasEditor(nid);
            };
            canvasEl_->onNodeFieldClicked = [this](const std::string& nid, const std::string& attrKey) {
                closeInlineCanvasEditor();
                openInlineNodeField(nid, attrKey);
            };
            canvasEl_->onNodeFieldSearchClicked = [this](const std::string& nid, const std::string& attrKey, const std::string& sec) {
                closeInlineCanvasEditor();
                openTypePickerModalForNode(nid, attrKey, sec);
            };
            canvasEl_->onCanvasClickedAway = [this]() {
                closeInlineCanvasEditor();
            };
            canvasEl_->onGraphMutated = [this]() {
                markActiveDirty();
                syncInlineCanvasEditorPos();
            };
            canvasEl_->onDropWireOnBlank = [this](const CanvasPinHit& fromPin, Rml::Vector2f wp) {
                hasPendingDropWire_ = true;
                pendingDropWire_ = fromPin;
                pendingSpawnPos_ = wp;
                activeSearchSec_ = fromPin.isSignal ? "main" : "call";
                openPaletteModal(true);
            };
            canvasEl_->onZoomChanged = [this](float z) {
                updateZoomDisplay(z);
                syncInlineCanvasEditorPos();
            };
        }

        bindStaticButtons();
        bindDocumentDragAndInputs();
        bindInlineCanvasEditor();
        bindInlineNodeField();
        updateGpuDeviceButton();
        loadInitialWorkspaces();
        doc_->Show();
        ShowBackendWindow(true);

        logToolchain("Flow++ GPU RmlUi IDE ready (DirectX 11 + DirectWrite).", false);
        logControl("Program & Node Control Output ready.", false);
        logConsole("Drag empty space to pan • Wheel to zoom • Space to search nodes • Double-click node to edit code • Coding/GPU auto-cached.", false);
        return true;
    }

    void Run() {
        RunMainLoop(context_, &FlowRmlApp::HandleKeyDownGlobal, [this](Rml::Context* /*ctx*/) {
            this->onFrameTick();
        });
        saveAllTabsIfDebugCache();
        Shutdown();
    }

    void Shutdown() {
        doc_ = nullptr;
        canvasEl_ = nullptr;
        if (context_) {
            Rml::RemoveContext("main");
            context_ = nullptr;
        }
        if (rmlInitialized_) {
            Rml::Shutdown();
            rmlInitialized_ = false;
        }
        suggestListeners_.clear();
        retiredSuggestListeners_.clear();
        tpListeners_.clear();
        tabListeners_.clear();
        expListeners_.clear();
        searchListeners_.clear();
        dynamicListeners_.clear();
        listeners_.clear();
        fontEngine_.reset();
        ActiveInstance() = nullptr;
    }

private:
    struct SearchCatalogItem {
        std::string section; // main, vars, thread, dimension, codes, call, app
        std::string kind;    // Graph node kind ("Start", "CallFunc", "CreateVar", ...)
        std::string title;
        std::string desc;
        std::string presetFunc;
        std::string presetSpace;
        std::string presetArgs;
        std::string presetVarType;
    };

    struct EditorSuggestItem {
        std::string insertText;
        std::string label;
        std::string kind;   // "!fn" | "sFunc" | "var" | "builtin" | "kw" | "type"
        std::string detail;
        bool isBang = false;
    };

    struct TypePickerItem {
        std::string value;
        std::string cat;    // prim | struct | sfml | func
        std::string insertKey1; // optional function name when picking a method/function
        std::string detail;
    };

    DataManager& dm_;
    BrowseFn browseFn_;
    bool isReleaseBuild_ = false;
    bool rmlInitialized_ = false;
    bool debuggerInitialized_ = false;
    bool debuggerVisible_ = false;

    std::unique_ptr<FlowFontEngineWin32> fontEngine_;
    std::unique_ptr<Rml::ElementInstancerGeneric<FlowCanvasElement>> canvasInstancer_;
    std::vector<std::unique_ptr<FlowLambdaListener>> listeners_;
    std::vector<std::unique_ptr<FlowLambdaListener>> dynamicListeners_;
    std::vector<std::unique_ptr<FlowLambdaListener>> tabListeners_;
    std::vector<std::unique_ptr<FlowLambdaListener>> expListeners_;
    std::vector<std::unique_ptr<FlowLambdaListener>> searchListeners_;
    std::vector<std::unique_ptr<FlowLambdaListener>> suggestListeners_;
    std::vector<std::unique_ptr<FlowLambdaListener>> retiredSuggestListeners_;
    std::string pendingCursorEndElemId_;
    int pendingCursorEndTicks_ = 0;
    bool suppressAutoSuggestOnce_ = false;
    bool gpuDevicesEnumerated_ = false;
    int lastDisplayedZoomPct_ = -1;
    std::string lastPerfText_;
    std::unordered_map<std::string, size_t> compiledCodeNodeHashes_;
    std::string lastBuiltCppHashKey_;
    std::string lastBuiltExePath_;
    std::string inlineEditNodeId_;

    Rml::Context* context_ = nullptr;
    Rml::ElementDocument* doc_ = nullptr;
    FlowCanvasElement* canvasEl_ = nullptr;

    std::vector<std::unique_ptr<FlowWorkshopModel>> tabs_;
    int activeTabIdx_ = -1;
    std::string activeDim_ = "coding";
    std::unordered_map<std::string, std::string> lastActiveDirByDim_;

    bool explorerOpen_ = true;
    bool consoleOpen_ = true;
    bool consoleLifted_ = false;
    bool resizingConsole_ = false;
    float consoleDragStartY_ = 0.0f;
    float consoleDragStartH_ = 175.0f;
    bool pauseOnExit_ = true;
    bool gpuAutoResize_ = false;
    std::vector<std::pair<std::string, bool>> controlLines_;
    std::vector<std::pair<std::string, bool>> toolchainLines_;
    std::string openMenuName_;
    std::string activeSearchSec_ = "main";
    std::string searchQuery_;
    std::vector<SearchCatalogItem> searchFiltered_;
    std::vector<EditorSuggestItem> suggestFiltered_;
    struct FieldSuggestItem {
        std::string value;
        std::string detail;
    };
    std::vector<TypePickerItem> tpFiltered_;
    std::string activeTpSec_ = "all";
    std::string tpQuery_;
    bool tpForModal_ = false;
    std::string tpNodeId_;
    std::string tpNodeAttr_;
    std::string inlineFieldNodeId_;
    std::string inlineFieldKey_;
    std::vector<FieldSuggestItem> fieldSuggestAll_;
    std::vector<FieldSuggestItem> fieldSuggestFiltered_;
    std::vector<std::unique_ptr<FlowLambdaListener>> fieldSuggestListeners_;
    std::string fieldSuggestSourceElemId_;
    std::string fieldSuggestNodeId_;
    std::string fieldSuggestAttrKey_;
    bool fieldSuggestTypedFilter_ = false;
    size_t fieldSuggestSelectedIdx_ = 0;
    bool fieldSuggestCursorActive_ = false;
    std::vector<std::unique_ptr<FlowLambdaListener>> tpListeners_;
    size_t suggestSelectedIdx_ = 0;

    Rml::Vector2f pendingSpawnPos_{ 180.0f, 160.0f };
    bool hasPendingDropWire_ = false;
    CanvasPinHit pendingDropWire_;
    std::string editingModalNodeId_;

    int gpuDeviceCount_ = 0;
    int gpuSelectedIdx_ = 0;
    std::vector<std::string> gpuDeviceNames_;

    std::chrono::steady_clock::time_point lastPollTime_ = std::chrono::steady_clock::now();
    std::chrono::steady_clock::time_point lastMutationTime_ = std::chrono::steady_clock::now();
    std::vector<std::pair<std::string, bool>> consoleLines_;

    FlowWorkshopModel* activeModel() {
        if (activeTabIdx_ >= 0 && activeTabIdx_ < static_cast<int>(tabs_.size())) {
            return tabs_[activeTabIdx_].get();
        }
        return nullptr;
    }

    const FlowWorkshopModel* activeModel() const {
        if (activeTabIdx_ >= 0 && activeTabIdx_ < static_cast<int>(tabs_.size())) {
            return tabs_[activeTabIdx_].get();
        }
        return nullptr;
    }

    static bool isElementOrDescendant(Rml::Element* el, const std::string& targetId) {
        while (el) {
            if (el->GetId() == targetId) return true;
            el = el->GetParentNode();
        }
        return false;
    }

    void bindClick(const std::string& elemId, std::function<void()> fn) {
        if (!doc_) return;
        if (Rml::Element* el = doc_->GetElementById(elemId)) {
            auto l = std::make_unique<FlowLambdaListener>([fn = std::move(fn)](Rml::Event& ev) {
                ev.StopPropagation();
                fn();
            });
            el->AddEventListener(Rml::EventId::Click, l.get());
            listeners_.push_back(std::move(l));
        }
    }

    void toggleDropdown(const std::string& name) {
        if (openMenuName_ == name) {
            closeAllDropdowns();
            return;
        }
        closeAllDropdowns();
        openMenuName_ = name;
        const std::pair<const char*, const char*> pairs[] = {
            {"file", "menuDropFile"}, {"edit", "menuDropEdit"}, {"proj", "menuDropProj"}
        };
        const std::pair<const char*, const char*> trigs[] = {
            {"file", "menuTrigFile"}, {"edit", "menuTrigEdit"}, {"proj", "menuTrigProj"}
        };
        for (size_t i = 0; i < 3; ++i) {
            if (name == pairs[i].first) {
                if (auto* d = doc_->GetElementById(pairs[i].second)) d->SetClass("hidden", false);
                if (auto* t = doc_->GetElementById(trigs[i].second)) t->SetClass("active", true);
            }
        }
    }

    void closeAllDropdowns() {
        openMenuName_.clear();
        for (const char* id : { "menuDropFile", "menuDropEdit", "menuDropProj" }) {
            if (auto* d = doc_->GetElementById(id)) d->SetClass("hidden", true);
        }
        for (const char* id : { "menuTrigFile", "menuTrigEdit", "menuTrigProj" }) {
            if (auto* t = doc_->GetElementById(id)) t->SetClass("active", false);
        }
    }

    void bindDocumentDragAndInputs() {
        if (!doc_) return;

        // Global Mousemove & Mouseup capture so canvas pan / node drag / wire drag never freeze outside canvas bounds
        auto mm = std::make_unique<FlowLambdaListener>([this](Rml::Event& ev) {
            const float my = ev.GetParameter<float>("mouse_y", 0.0f);
            if (resizingConsole_ && doc_) {
                if (Rml::Element* dk = doc_->GetElementById("consoleDock")) {
                    const float nextH = std::max(96.0f, std::min(540.0f, consoleDragStartH_ + (consoleDragStartY_ - my)));
                    dk->SetProperty("height", std::to_string(static_cast<int>(nextH)) + "px");
                }
            }
            if (canvasEl_) {
                const Rml::Vector2f mouse{ ev.GetParameter<float>("mouse_x", 0.0f), my };
                const bool shiftDown = ev.GetParameter<int>("shift_key", 0) != 0;
                if (canvasEl_->IsDraggingAny() || ev.GetTargetElement() == canvasEl_) {
                    canvasEl_->HandleMouseMove(mouse, shiftDown);
                } else {
                    canvasEl_->ClearHover();
                }
            }
        });
        doc_->AddEventListener(Rml::EventId::Mousemove, mm.get());
        listeners_.push_back(std::move(mm));

        auto mu = std::make_unique<FlowLambdaListener>([this](Rml::Event& ev) {
            resizingConsole_ = false;
            if (canvasEl_ && canvasEl_->IsDraggingAny()) {
                const Rml::Vector2f mouse{ ev.GetParameter<float>("mouse_x", 0.0f), ev.GetParameter<float>("mouse_y", 0.0f) };
                const bool shiftDown = ev.GetParameter<int>("shift_key", 0) != 0;
                canvasEl_->HandleMouseUp(mouse, shiftDown);
            }
        });
        doc_->AddEventListener(Rml::EventId::Mouseup, mu.get());
        listeners_.push_back(std::move(mu));

        if (Rml::Element* sp = doc_->GetElementById("consoleSplitter")) {
            auto lSp = std::make_unique<FlowLambdaListener>([this](Rml::Event& ev) {
                if (ev.GetParameter<int>("button", 0) != 0) return;
                resizingConsole_ = true;
                consoleDragStartY_ = ev.GetParameter<float>("mouse_y", 0.0f);
                if (Rml::Element* dk = doc_->GetElementById("consoleDock")) {
                    consoleDragStartH_ = std::max(96.0f, dk->GetBox().GetSize().y);
                } else {
                    consoleDragStartH_ = 175.0f;
                }
                ev.StopPropagation();
            });
            sp->AddEventListener(Rml::EventId::Mousedown, lSp.get());
            listeners_.push_back(std::move(lSp));
        }

        // Close open menubar dropdowns & suggestion popups on outside click
        auto md = std::make_unique<FlowLambdaListener>([this](Rml::Event& ev) {
            Rml::Element* tgt = ev.GetTargetElement();
            if (!openMenuName_.empty() && !isElementOrDescendant(tgt, "topMenubar")) {
                closeAllDropdowns();
            }
            if (isFieldSuggestOpen() && !isElementOrDescendant(tgt, "fieldSuggestPopup")) {
                if (fieldSuggestSourceElemId_.empty() || !isElementOrDescendant(tgt, fieldSuggestSourceElemId_)) {
                    closeFieldSuggestPopup();
                }
            }
        });
        doc_->AddEventListener(Rml::EventId::Mousedown, md.get());
        listeners_.push_back(std::move(md));

        bindAutoSuggestInput("inspSpace", false);
        bindAutoSuggestInput("inspType", false);
        bindAutoSuggestInput("inspKey1", false);
        bindAutoSuggestInput("inspVal", false);
        bindAutoSuggestInput("neType", true);
        bindAutoSuggestInput("neKey1", true);
        bindAutoSuggestInput("neVal", true);

        if (Rml::Element* tInp = doc_->GetElementById("tpInput")) {
            auto kl = std::make_unique<FlowLambdaListener>([this](Rml::Event& /*ev*/) {
                if (auto* inp = dynamic_cast<Rml::ElementFormControlInput*>(doc_->GetElementById("tpInput"))) {
                    tpQuery_ = inp->GetValue();
                    renderTypePickerResults();
                }
            });
            tInp->AddEventListener(Rml::EventId::Keyup, kl.get());
            tInp->AddEventListener(Rml::EventId::Change, kl.get());
            listeners_.push_back(std::move(kl));
        }

        if (Rml::Element* tpBar = doc_->GetElementById("tpTabsBar")) {
            Rml::ElementList btns;
            tpBar->GetElementsByTagName(btns, "button");
            for (Rml::Element* b : btns) {
                std::string sec = b->GetAttribute<Rml::String>("data-tpsec", "all");
                auto l = std::make_unique<FlowLambdaListener>([this, sec](Rml::Event& ev) {
                    ev.StopPropagation();
                    setTypePickerSection(sec);
                });
                b->AddEventListener(Rml::EventId::Click, l.get());
                listeners_.push_back(std::move(l));
            }
        }

        // Live search input filtering
        if (Rml::Element* sInp = doc_->GetElementById("searchInput")) {
            auto kl = std::make_unique<FlowLambdaListener>([this](Rml::Event& /*ev*/) {
                if (auto* inp = dynamic_cast<Rml::ElementFormControlInput*>(doc_->GetElementById("searchInput"))) {
                    searchQuery_ = inp->GetValue();
                    renderSearchResults();
                }
            });
            sInp->AddEventListener(Rml::EventId::Keyup, kl.get());
            sInp->AddEventListener(Rml::EventId::Change, kl.get());
            listeners_.push_back(std::move(kl));
        }

        // Live code editor gutter & stats
        if (Rml::Element* neTa = doc_->GetElementById("neCode")) {
            auto cl = std::make_unique<FlowLambdaListener>([this](Rml::Event& /*ev*/) {
                refreshCodeEditorMeta();
            });
            neTa->AddEventListener(Rml::EventId::Keyup, cl.get());
            neTa->AddEventListener(Rml::EventId::Change, cl.get());
            listeners_.push_back(std::move(cl));
        }

        // 7-Tab Search Section switching
        if (Rml::Element* bar = doc_->GetElementById("searchTabsBar")) {
            Rml::ElementList btns;
            bar->GetElementsByTagName(btns, "button");
            for (Rml::Element* b : btns) {
                std::string sec = b->GetAttribute<Rml::String>("data-sec", "");
                if (sec.empty()) continue;
                auto l = std::make_unique<FlowLambdaListener>([this, sec](Rml::Event& ev) {
                    ev.StopPropagation();
                    setSearchSection(sec);
                });
                b->AddEventListener(Rml::EventId::Click, l.get());
                listeners_.push_back(std::move(l));
            }
        }
    }

    void bindStaticButtons() {
        // Ribbon Menubar
        bindClick("menuTrigFile", [this]() { toggleDropdown("file"); });
        bindClick("menuTrigEdit", [this]() { toggleDropdown("edit"); });
        bindClick("menuTrigProj", [this]() { toggleDropdown("proj"); });

        bindClick("miFileNew", [this]() { closeAllDropdowns(); createNewWorkshopTab(); });
        bindClick("miFileSave", [this]() { closeAllDropdowns(); saveActiveWorkshop(); });
        bindClick("miFileSaveAll", [this]() { closeAllDropdowns(); saveAllTabs(); });
        bindClick("miFileNewProj", [this]() { closeAllDropdowns(); createNewProjectInteractive(); });
        bindClick("miFileOpenProj", [this]() { closeAllDropdowns(); openProjectInteractive(); });
        bindClick("miFileLauncher", [this]() { closeAllDropdowns(); showLauncher(); });
        bindClick("miFileCloseTab", [this]() { closeAllDropdowns(); closeTabAt(activeTabIdx_); });
        bindClick("miFileExit", [this]() { closeAllDropdowns(); CloseBackendWindow(); });

        bindClick("miEditSearch", [this]() { closeAllDropdowns(); openPaletteModal(true); });
        bindClick("miEditDelSelected", [this]() { closeAllDropdowns(); deleteSelectedNode(); });
        bindClick("miEditToggleSplice", [this]() {
            closeAllDropdowns();
            if (canvasEl_) {
                canvasEl_->spliceWireOnDrop = !canvasEl_->spliceWireOnDrop;
                if (auto* el = doc_->GetElementById("miEditToggleSplice")) {
                    el->SetInnerRML(canvasEl_->spliceWireOnDrop ? "Wire Splice on Drop: ON" : "Wire Splice on Drop: OFF");
                }
                logConsole(std::string("Wire Splice on Drop: ") + (canvasEl_->spliceWireOnDrop ? "Enabled" : "Disabled"), false);
            }
        });
        bindClick("miEditAutoLayout", [this]() { closeAllDropdowns(); runAutoLayout(); });
        bindClick("miEditResetZoom", [this]() { closeAllDropdowns(); if (canvasEl_) { canvasEl_->ResetView(); updateZoomDisplay(1.0f); } });

        bindClick("miProjProps", [this]() { closeAllDropdowns(); openPropsModal(); });
        bindClick("miProjSurgical", [this]() { closeAllDropdowns(); runActiveWorkshop(false, true); });
        bindClick("miProjValidate", [this]() { closeAllDropdowns(); runValidateActive(); });
        bindClick("miProjViewCpp", [this]() { closeAllDropdowns(); showGeneratedCppModal(); });
        bindClick("miProjViewFlow", [this]() { closeAllDropdowns(); showRawFlowModal(); });
        bindClick("miProjAiHelper", [this]() { closeAllDropdowns(); openAiHelperModal(); });
        bindClick("miProjHealth", [this]() { closeAllDropdowns(); showHealthModal(); });
        bindClick("miProjReloadLibs", [this]() {
            closeAllDropdowns();
            dm_.LA.parseHeaderFiles(LoadFiles, LocalSaveFile, true);
            dm_.init();
            renderSearchResults();
            logConsole("Reloaded AST built-in headers & OpenCL symbols cleanly.", false);
        });

        // Scope Steppers
        bindClick("btnScopeDec", [this]() { stepScope(-1); });
        bindClick("btnScopeInc", [this]() { stepScope(1); });

        // Topbar / Tabbar / Docks
        bindClick("btnSaveWorkshop", [this]() { saveActiveWorkshop(); });
        bindClick("btnHealth", [this]() { showHealthModal(); });
        bindClick("btnModeToggle", [this]() { toggleMode(); });
        bindClick("btnDimCoding", [this]() { switchDimension("coding"); });
        bindClick("btnDimGpu", [this]() { switchDimension("gpu"); });
        bindClick("btnGpuDevice", [this]() { cycleOpenClDevice(); });

        bindClick("btnToggleExplorer", [this]() { toggleExplorerPane(); });
        bindClick("btnNewWorkspaceTab", [this]() { createNewWorkshopTab(); });
        bindClick("btnExpNewWs", [this]() { createNewWorkshopTab(); });
        bindClick("btnAutoLayout", [this]() { runAutoLayout(); });
        bindClick("btnLintGraph", [this]() { runValidateActive(); });
        bindClick("btnViewCpp", [this]() { showGeneratedCppModal(); });
        bindClick("btnViewFlow", [this]() { showRawFlowModal(); });
        bindClick("btnAiHelper", [this]() { openAiHelperModal(); });

        bindClick("btnCloseAiHelper", [this]() { closeAiHelperModal(); });
        bindClick("btnCancelAiHelper", [this]() { closeAiHelperModal(); });
        bindClick("btnAiCopyPrompt", [this]() { copyAiPromptToClipboard(); });
        bindClick("btnAiWriteGuide", [this]() { exportProjectAiGuide(); });
        bindClick("btnAiApplyCode", [this]() { applyAiPastedInput(); });

        // Floating Execution & Zoom Docks (Run, Surgical, Forward, Compile + Node)
        bindClick("btnRunStart", [this]() { runActiveWorkshop(false, false); });
        bindClick("btnRunSurgical", [this]() { runActiveWorkshop(false, true); });
        bindClick("btnRunForward", [this]() { runForwardFromCheckpoint(); });
        bindClick("btnRunCompile", [this]() { runActiveWorkshop(true, false); });
        bindClick("btnAddNode", [this]() {
            hasPendingDropWire_ = false;
            if (canvasEl_) pendingSpawnPos_ = canvasEl_->GetSpawnWorldPos();
            openPaletteModal(true);
        });
        bindClick("btnZoomOut", [this]() { if (canvasEl_) canvasEl_->ZoomAtCenter(0.86f); });
        bindClick("btnZoomIn", [this]() { if (canvasEl_) canvasEl_->ZoomAtCenter(1.16f); });
        bindClick("btnZoomReset", [this]() { if (canvasEl_) { canvasEl_->ResetView(); updateZoomDisplay(1.0f); } });

        // Console Dock (Split Control | Toolchain + Lift + Hide)
        bindClick("btnClearControl", [this]() { clearControlConsole(); });
        bindClick("btnClearToolchain", [this]() { clearToolchainConsole(); });
        bindClick("btnLiftConsole", [this]() { toggleLiftConsole(); });
        bindClick("btnHideConsole", [this]() { setConsoleVisible(false); });
        bindClick("btnShowConsole", [this]() { setConsoleVisible(true); });

        // Project Properties Modal
        bindClick("btnCloseProps", [this]() { closePropsModal(); });
        bindClick("btnCancelProps", [this]() { closePropsModal(); });
        bindClick("btnSaveProps", [this]() { savePropsModal(); });
        bindClick("btnPropPauseToggle", [this]() {
            pauseOnExit_ = !pauseOnExit_;
            syncPropsToggles();
        });
        bindClick("btnPropGpuResizeToggle", [this]() {
            gpuAutoResize_ = !gpuAutoResize_;
            syncPropsToggles();
        });

        bindClick("btnCloseTypePicker", [this]() { closeTypePickerModal(); });
        bindClick("btnPickInspType", [this]() { openTypePickerModal(false); });
        bindClick("btnPickNeType", [this]() { openTypePickerModal(true); });
        bindClick("btnUseCustomType", [this]() {
            if (!tpQuery_.empty()) acceptTypePickerValue(tpQuery_, "");
        });

        // Inspector & Modals
        bindClick("btnApplyNodeEdit", [this]() { applyInspectorEdits(); });
        bindClick("btnOpenNodeModal", [this]() {
            if (auto* m = activeModel(); m && !m->selectedNodeId.empty()) openNodeEditorModal(m->selectedNodeId);
        });
        bindClick("btnDeleteNode", [this]() { deleteSelectedNode(); });
        bindClick("btnClosePalette", [this]() { openPaletteModal(false); });
        bindClick("btnCloseCodeModal", [this]() { closeCodeModal(); });
        bindClick("btnCloseNodeEditor", [this]() { closeNodeEditorModal(); });
        bindClick("btnCancelNodeEditor", [this]() { closeNodeEditorModal(); });
        bindClick("btnApplyNodeEditor", [this]() { applyNodeEditorModal(); });
        bindClick("btnEditorExecNode", [this]() {
            applyNodeEditorModalFieldsOnly();
            if (!editingModalNodeId_.empty()) {
                executeSingleNodeRuntime(editingModalNodeId_);
                if (auto* m = activeModel()) {
                    if (auto* n = m->findNode(editingModalNodeId_)) syncEditorTimerBadge(*n);
                }
            }
        });
        bindClick("btnSnipLoop", [this]() { insertEditorSnippet("for (int i = 0; i < 10; ++i) {\n    \n}\n"); });
        bindClick("btnSnipPrint", [this]() { insertEditorSnippet("std::cout << \"value=\" << x << std::endl;\n"); });
        bindClick("btnSnipRet", [this]() { insertEditorSnippet("return 0;\n"); });
        bindClick("btnSnipBang", [this]() { insertEditorSnippet("!"); });
        bindClick("btnSnipFormat", [this]() { formatNodeEditorCode(); });

        // Launcher
        bindClick("btnLauncherCreate", [this]() { createNewProjectInteractive(); hideLauncher(); });
        bindClick("btnLauncherBrowse", [this]() { openProjectInteractive(); hideLauncher(); });
        bindClick("btnLauncherDebug", [this]() {
            auto meta = flow_ws::loadWorkspaceAppMeta();
            meta.mode = "debug";
            flow_ws::saveWorkspaceAppMeta(meta, &flow_validator::escapeJson);
            refreshModePill();
            hideLauncher();
            const std::filesystem::path spaceDir = flow_ws::getDefaultSpaceDir();
            flow_ws::seedEmptyWorkshopFolder(spaceDir / "coding" / "main", "coding");
            flow_ws::seedEmptyWorkshopFolder(spaceDir / "gpu" / "main", "gpu");
            loadWorkshopDir((spaceDir / activeDim_ / "main").generic_string(), "main", true, activeDim_);
            refreshExplorer();
        });
        bindClick("btnLauncherClose", [this]() { hideLauncher(); });
    }

    bool onGlobalKeyDown(Rml::Context* ctx, Rml::Input::KeyIdentifier key, int mods) {
        Rml::Element* focused = ctx ? ctx->GetFocusElement() : nullptr;
        const std::string fTag = focused ? focused->GetTagName() : "";
        const bool typing = (fTag == "input" || fTag == "textarea");
        const bool ctrl = (mods & Rml::Input::KM_CTRL) != 0;

        if (key == Rml::Input::KI_F8) {
            if (!debuggerInitialized_ && context_) {
                Rml::Debugger::Initialise(context_);
                debuggerInitialized_ = true;
            }
            debuggerVisible_ = !debuggerVisible_;
            Rml::Debugger::SetVisible(debuggerVisible_);
            return false;
        }
        if (key == Rml::Input::KI_ESCAPE) {
            if (isFieldSuggestOpen()) {
                closeFieldSuggestPopup();
                return false;
            }
            closeAllDropdowns();
            closeAiHelperModal();
            closeTypePickerModal();
            closePropsModal();
            openPaletteModal(false);
            closeCodeModal();
            closeNodeEditorModal();
            closeInlineCanvasEditor();
            hideLauncher();
            return false;
        }

        // Handle Node Code Editor modal shortcuts
        if (isNodeEditorOpen()) {
            if (ctrl && (key == Rml::Input::KI_S || key == Rml::Input::KI_RETURN)) {
                applyNodeEditorModal();
                return false;
            }
            if (ctrl && key == Rml::Input::KI_SPACE) {
                if (!suggestFiltered_.empty()) {
                    acceptEditorSuggestion(suggestSelectedIdx_ < suggestFiltered_.size() ? suggestSelectedIdx_ : 0);
                }
                return false;
            }
            if ((mods & Rml::Input::KM_ALT) != 0 && (key == Rml::Input::KI_DOWN || key == Rml::Input::KI_UP) && !suggestFiltered_.empty()) {
                if (key == Rml::Input::KI_DOWN) suggestSelectedIdx_ = (suggestSelectedIdx_ + 1) % suggestFiltered_.size();
                else suggestSelectedIdx_ = (suggestSelectedIdx_ + suggestFiltered_.size() - 1) % suggestFiltered_.size();
                refreshEditorSuggestions();
                return false;
            }
            if (key == Rml::Input::KI_TAB && focused && focused->GetId() == "neCode") {
                if (auto* ta = dynamic_cast<Rml::ElementFormControlTextArea*>(focused)) {
                    const std::string cur = ta->GetValue();
                    const std::string tok = extractTrailingCodeToken(cur);
                    if (!tok.empty() && !suggestFiltered_.empty()) {
                        acceptEditorSuggestion(suggestSelectedIdx_ < suggestFiltered_.size() ? suggestSelectedIdx_ : 0);
                    } else {
                        ta->SetValue(cur + "    ");
                        refreshCodeEditorMeta();
                    }
                }
                return false;
            }
        }

        // Handle palette keyboard nav
        if (isPaletteOpen()) {
            if (key == Rml::Input::KI_LEFT || key == Rml::Input::KI_RIGHT) {
                stepSearchSection(key == Rml::Input::KI_RIGHT ? 1 : -1);
                return false;
            }
            if (key == Rml::Input::KI_RETURN && !searchFiltered_.empty()) {
                spawnCatalogItem(searchFiltered_.front());
                openPaletteModal(false);
                return false;
            }
            return true;
        }

        if (ctrl && (mods & Rml::Input::KM_SHIFT) != 0 && key == Rml::Input::KI_A) {
            openAiHelperModal();
            return false;
        }
        if (ctrl && key == Rml::Input::KI_S) {
            saveActiveWorkshop();
            return false;
        }
        if (ctrl && key == Rml::Input::KI_N) {
            createNewWorkshopTab();
            return false;
        }
        if (ctrl && key == Rml::Input::KI_O) {
            openProjectInteractive();
            return false;
        }
        if (key == Rml::Input::KI_ESCAPE && isTypePickerOpen()) {
            closeTypePickerModal();
            return false;
        }
        if (key == Rml::Input::KI_RETURN && isTypePickerOpen() && !tpFiltered_.empty()) {
            acceptTypePickerValue(tpFiltered_.front().value, tpFiltered_.front().insertKey1);
            return false;
        }
        if (key == Rml::Input::KI_ESCAPE && isPropsOpen()) {
            closePropsModal();
            return false;
        }
        if (ctrl && key == Rml::Input::KI_0) {
            if (canvasEl_) { canvasEl_->ResetView(); updateZoomDisplay(1.0f); }
            return false;
        }
        if (ctrl && key == Rml::Input::KI_OEM_3) {
            setConsoleVisible(!consoleOpen_);
            return false;
        }

        if (!typing && key == Rml::Input::KI_SPACE) {
            if (ctrl) {
                deleteSelectedNode();
            } else {
                hasPendingDropWire_ = false;
                if (canvasEl_) pendingSpawnPos_ = canvasEl_->GetSpawnWorldPos();
                openPaletteModal(true);
            }
            return false;
        }
        if (!typing && (key == Rml::Input::KI_DELETE || key == Rml::Input::KI_BACK)) {
            deleteSelectedNode();
            return false;
        }
        if (!typing && canvasEl_) {
            if (ctrl && key == Rml::Input::KI_W) { canvasEl_->PanBy(0.0f, 55.0f); return false; }
            if (ctrl && key == Rml::Input::KI_A) { canvasEl_->PanBy(55.0f, 0.0f); return false; }
            if (ctrl && key == Rml::Input::KI_D) { canvasEl_->PanBy(-55.0f, 0.0f); return false; }
            if (key == Rml::Input::KI_UP) {
                if (ctrl) canvasEl_->MoveSelectedBy(0.0f, -20.0f);
                else canvasEl_->SelectNearestInDirection(0.0f, -1.0f);
                return false;
            }
            if (key == Rml::Input::KI_DOWN) {
                if (ctrl) canvasEl_->MoveSelectedBy(0.0f, 20.0f);
                else canvasEl_->SelectNearestInDirection(0.0f, 1.0f);
                return false;
            }
            if (key == Rml::Input::KI_LEFT) {
                if (ctrl) canvasEl_->MoveSelectedBy(-20.0f, 0.0f);
                else canvasEl_->SelectNearestInDirection(-1.0f, 0.0f);
                return false;
            }
            if (key == Rml::Input::KI_RIGHT) {
                if (ctrl) canvasEl_->MoveSelectedBy(20.0f, 0.0f);
                else canvasEl_->SelectNearestInDirection(1.0f, 0.0f);
                return false;
            }
        }
        return true;
    }

    void onFrameTick() {
        retiredSuggestListeners_.clear();
        if (pendingCursorEndTicks_ > 0 && --pendingCursorEndTicks_ == 0 && !pendingCursorEndElemId_.empty() && doc_) {
            if (auto* inp = dynamic_cast<Rml::ElementFormControlInput*>(doc_->GetElementById(pendingCursorEndElemId_))) {
                const int endPos = static_cast<int>(inp->GetValue().size());
                inp->SetSelectionRange(endPos, endPos);
            }
            pendingCursorEndElemId_.clear();
        }
        syncInlineCanvasEditorPos();
        const auto now = std::chrono::steady_clock::now();

        // Auto-cache dirty workshops after ~800ms of inactivity in Debug mode
        if (auto* m = activeModel()) {
            if (m->dirty && !m->dirtyCachedToDisk &&
                std::chrono::duration_cast<std::chrono::milliseconds>(now - lastMutationTime_).count() >= 800)
            {
                auto meta = flow_ws::loadWorkspaceAppMeta();
                if (meta.mode != "release") {
                    writeModelToDisk(*m);
                    m->dirtyCachedToDisk = true;
                    m->dirty = false;
                    refreshTabsUi();
                }
            }
        }

        if (std::chrono::duration_cast<std::chrono::milliseconds>(now - lastPollTime_).count() >= 750) {
            lastPollTime_ = now;
            pollLiveSyncFromDisk();
            if (auto* m = activeModel()) updateZoomDisplay(m->zoom);
        }
        updatePerfDisplay();
    }

    void updatePerfDisplay() {
        if (!doc_) return;
        const int fps = static_cast<int>(std::round(GetCurrentFps()));
        const int hz = GetMonitorRefreshHz();
        const std::string txt = "GPU " + (fps > 0 ? std::to_string(fps) : std::string("--"))
            + " FPS | " + std::to_string(hz) + " Hz";
        if (txt == lastPerfText_) return;
        lastPerfText_ = txt;
        if (Rml::Element* el = doc_->GetElementById("gpuPerfLabel")) {
            el->SetInnerRML(txt);
        }
    }

    void updateZoomDisplay(float z) {
        if (!doc_) return;
        const int pct = static_cast<int>(std::round(z * 100.0f));
        if (pct == lastDisplayedZoomPct_) return;
        lastDisplayedZoomPct_ = pct;
        if (Rml::Element* zEl = doc_->GetElementById("statusZoom")) {
            zEl->SetInnerRML(std::to_string(pct) + "%");
        }
    }

    static void appendConsoleLinesTo(Rml::ElementDocument* doc, const char* elemId,
        std::vector<std::pair<std::string, bool>>& store, const std::string& text, bool isErr)
    {
        std::istringstream iss(text);
        std::string line;
        while (std::getline(iss, line)) {
            if (line.empty()) continue;
            store.emplace_back(line, isErr);
            if (store.size() > 350) {
                store.erase(store.begin(), store.begin() + (store.size() - 350));
            }
        }
        if (doc) {
            if (Rml::Element* body = doc->GetElementById(elemId)) {
                std::ostringstream html;
                for (const auto& entry : store) {
                    html << "<div class=\"con-line" << (entry.second ? " err" : "") << "\">"
                         << Rml::StringUtilities::EncodeRml(entry.first) << "</div>";
                }
                body->SetInnerRML(html.str());
                body->SetScrollTop(body->GetScrollHeight());
            }
        }
    }

    void logControl(const std::string& text, bool isErr = false) {
        appendConsoleLinesTo(doc_, "controlConsoleBody", controlLines_, text, isErr);
    }

    void logToolchain(const std::string& text, bool isErr = false) {
        appendConsoleLinesTo(doc_, "toolchainConsoleBody", toolchainLines_, text, isErr);
    }

    void logConsole(const std::string& text, bool isErr) {
        logToolchain(text, isErr);
    }

    void clearControlConsole() {
        controlLines_.clear();
        if (doc_) {
            if (Rml::Element* body = doc_->GetElementById("controlConsoleBody")) body->SetInnerRML("");
        }
    }

    void clearToolchainConsole() {
        toolchainLines_.clear();
        if (doc_) {
            if (Rml::Element* body = doc_->GetElementById("toolchainConsoleBody")) body->SetInnerRML("");
        }
    }

    void toggleLiftConsole() {
        if (!consoleOpen_) setConsoleVisible(true);
        consoleLifted_ = !consoleLifted_;
        if (doc_) {
            if (Rml::Element* dk = doc_->GetElementById("consoleDock")) {
                dk->RemoveProperty("height");
                dk->SetClass("lifted", consoleLifted_);
            }
            if (Rml::Element* btn = doc_->GetElementById("btnLiftConsole")) {
                btn->SetInnerRML(consoleLifted_ ? "Restore" : "Lift");
            }
        }
    }

    void setConsoleVisible(bool vis) {
        consoleOpen_ = vis;
        if (auto* dk = doc_->GetElementById("consoleDock")) dk->SetClass("hidden", !vis);
        if (auto* sb = doc_->GetElementById("btnShowConsole")) sb->SetClass("hidden", vis);
    }

    bool isPropsOpen() const {
        if (!doc_) return false;
        if (Rml::Element* ov = doc_->GetElementById("propsOverlay")) return !ov->IsClassSet("hidden");
        return false;
    }

    void syncPropsToggles() {
        if (!doc_) return;
        if (Rml::Element* b1 = doc_->GetElementById("btnPropPauseToggle")) {
            b1->SetInnerRML(pauseOnExit_ ? "Pause EXE on Exit (_getch): ON" : "Pause EXE on Exit (_getch): OFF");
        }
        if (Rml::Element* b2 = doc_->GetElementById("btnPropGpuResizeToggle")) {
            b2->SetInnerRML(gpuAutoResize_ ? "GPU MatMul Mode: AUTO-RESIZE" : "GPU MatMul Mode: STRICT");
        }
    }

    void openPropsModal() {
        if (!doc_) return;
        auto joinVec = [](const std::vector<std::string>& v) {
            std::string s;
            for (size_t i = 0; i < v.size(); ++i) {
                if (i > 0) s += ", ";
                s += v[i];
            }
            return s;
        };
        if (auto* inp = dynamic_cast<Rml::ElementFormControlInput*>(doc_->GetElementById("propIncludes"))) {
            inp->SetValue(joinVec(dm_.HSF.GlobalIncludes));
        }
        if (auto* inp = dynamic_cast<Rml::ElementFormControlInput*>(doc_->GetElementById("propLibraries"))) {
            inp->SetValue(joinVec(dm_.HSF.LibraryFiles));
        }
        if (auto* inp = dynamic_cast<Rml::ElementFormControlInput*>(doc_->GetElementById("propBuiltinLibs"))) {
            inp->SetValue(joinVec(LoadFiles));
        }
        syncPropsToggles();
        if (Rml::Element* ov = doc_->GetElementById("propsOverlay")) ov->SetClass("hidden", false);
    }

    void closePropsModal() {
        if (doc_) {
            if (Rml::Element* ov = doc_->GetElementById("propsOverlay")) ov->SetClass("hidden", true);
        }
    }

    void savePropsModal() {
        if (!doc_) return;
        auto splitCsv = [](const std::string& raw) {
            std::vector<std::string> out;
            std::stringstream ss(raw);
            std::string tok;
            while (std::getline(ss, tok, ',')) {
                tok = Rml::StringUtilities::StripWhitespace(tok);
                if (!tok.empty()) out.push_back(tok);
            }
            return out;
        };
        if (auto* inp = dynamic_cast<Rml::ElementFormControlInput*>(doc_->GetElementById("propIncludes"))) {
            dm_.HSF.GlobalIncludes = splitCsv(inp->GetValue());
        }
        if (auto* inp = dynamic_cast<Rml::ElementFormControlInput*>(doc_->GetElementById("propLibraries"))) {
            dm_.HSF.LibraryFiles = splitCsv(inp->GetValue());
            FC.setLibraryFiles(dm_.HSF.LibraryFiles);
        }
        if (auto* inp = dynamic_cast<Rml::ElementFormControlInput*>(doc_->GetElementById("propBuiltinLibs"))) {
            auto libs = splitCsv(inp->GetValue());
            if (!libs.empty()) {
                LoadFiles = std::move(libs);
                dm_.LA.parseHeaderFiles(LoadFiles, LocalSaveFile, true);
                dm_.init();
            }
        }
        std::string gq = std::string("Call=gpu&CMD=setConfig&AutoResize=") + (gpuAutoResize_ ? "true" : "false");
        std::string gResp;
        dm_.Manage(gq, gResp);
        logToolchain(std::string("[Properties] Saved (pauseOnExit=") + (pauseOnExit_ ? "ON" : "OFF") +
                     ", gpuMatMul=" + (gpuAutoResize_ ? "AUTO-RESIZE" : "STRICT") + ").", false);
        closePropsModal();
    }

    void toggleExplorerPane() {
        explorerOpen_ = !explorerOpen_;
        if (auto* pane = doc_->GetElementById("explorerPane")) pane->SetClass("hidden", !explorerOpen_);
        if (auto* btn = doc_->GetElementById("btnToggleExplorer")) btn->SetClass("active", explorerOpen_);
    }

    void stepScope(int delta) {
        auto* m = activeModel();
        if (!m) return;
        m->globalScope = std::max(0, m->globalScope + delta);
        syncScopeDisplay();
        markActiveDirty();
    }

    void syncScopeDisplay() {
        auto* m = activeModel();
        if (Rml::Element* el = doc_->GetElementById("globalScopeVal")) {
            el->SetInnerRML(std::to_string(m ? m->globalScope : 1));
        }
    }

    void refreshModePill() {
        auto meta = flow_ws::loadWorkspaceAppMeta();
        const bool isRel = (meta.mode == "release");
        if (Rml::Element* pill = doc_->GetElementById("btnModeToggle")) {
            pill->SetInnerRML(isRel ? "RELEASE" : "DEBUG");
            pill->SetClass("is-release", isRel);
            pill->SetClass("is-debug", !isRel);
        }
    }

    std::filesystem::path resolveActiveSpaceRoot() const {
        auto meta = flow_ws::loadWorkspaceAppMeta();
        if (meta.mode == "release" && !meta.masterDir.empty() && std::filesystem::exists(meta.masterDir)) {
            return std::filesystem::path(meta.masterDir);
        }
        return flow_ws::getDefaultSpaceDir();
    }

    void refreshOpenClDeviceList() {
        gpuDevicesEnumerated_ = true;
        gpuDeviceNames_.clear();
        std::string resp;
        std::string q = "Call=gpu&CMD=listDevices";
        dm_.Manage(q, resp);
        // Extract simple device names from JSON or summary
        size_t pos = 0;
        while ((pos = resp.find("\"name\":\"", pos)) != std::string::npos) {
            pos += 8;
            size_t endQ = resp.find('"', pos);
            if (endQ == std::string::npos) break;
            gpuDeviceNames_.push_back(resp.substr(pos, endQ - pos));
            pos = endQ + 1;
        }
        gpuDeviceCount_ = static_cast<int>(gpuDeviceNames_.size());
        updateGpuDeviceButton();
    }

    void updateGpuDeviceButton() {
        if (Rml::Element* btn = doc_->GetElementById("btnGpuDevice")) {
            btn->SetClass("hidden", activeDim_ != "gpu");
            if (gpuDeviceNames_.empty()) {
                btn->SetInnerRML("OpenCL: Default");
            } else {
                const int idx = std::max(0, std::min(gpuSelectedIdx_, static_cast<int>(gpuDeviceNames_.size()) - 1));
                std::string nm = gpuDeviceNames_[idx];
                if (nm.size() > 26) nm = nm.substr(0, 23) + "...";
                btn->SetInnerRML("OpenCL [" + std::to_string(idx) + "]: " + Rml::StringUtilities::EncodeRml(nm));
            }
        }
    }

    void cycleOpenClDevice() {
        if (!gpuDevicesEnumerated_) refreshOpenClDeviceList();
        if (gpuDeviceNames_.empty()) {
            logConsole("[GPU] No OpenCL devices enumerated.", true);
            return;
        }
        gpuSelectedIdx_ = (gpuSelectedIdx_ + 1) % static_cast<int>(gpuDeviceNames_.size());
        std::string resp;
        std::string q = "Call=gpu&CMD=selectDevice&Index=" + std::to_string(gpuSelectedIdx_);
        dm_.Manage(q, resp);
        updateGpuDeviceButton();
        logConsole("[GPU] Selected OpenCL device #" + std::to_string(gpuSelectedIdx_) + ": " + gpuDeviceNames_[gpuSelectedIdx_], false);
    }

    void loadInitialWorkspaces() {
        auto meta = flow_ws::loadWorkspaceAppMeta();
        refreshModePill();

        const std::filesystem::path spaceRoot = resolveActiveSpaceRoot();
        flow_ws::seedEmptyWorkshopFolder(spaceRoot / "coding" / "main", "coding");
        flow_ws::seedEmptyWorkshopFolder(spaceRoot / "gpu" / "main", "gpu");

        if (isReleaseBuild_ || meta.mode == "release") {
            showLauncher();
        }

        std::filesystem::path targetDir = spaceRoot / "coding" / "main";
        loadWorkshopDir(targetDir.generic_string(), "main", true, "coding");
        refreshExplorer();
    }

    void showLauncher() {
        auto meta = flow_ws::loadWorkspaceAppMeta();
        if (Rml::Element* rl = doc_->GetElementById("launcherRecentList")) {
            rl->SetInnerRML("");
            for (auto& l : dynamicListeners_) retiredSuggestListeners_.push_back(std::move(l));
            dynamicListeners_.clear();
            std::ostringstream html;
            if (meta.recentProjects.empty()) {
                html << "<div class=\"exp-item\">No recent projects yet. Click + New Project Folder.</div>";
            } else {
                for (size_t i = 0; i < meta.recentProjects.size(); ++i) {
                    html << "<div class=\"exp-item\" data-recent-idx=\"" << i << "\">"
                         << Rml::StringUtilities::EncodeRml(meta.recentProjects[i]) << "</div>";
                }
            }
            rl->SetInnerRML(html.str());
            Rml::ElementList rows;
            rl->GetElementsByTagName(rows, "div");
            for (Rml::Element* r : rows) {
                std::string idxStr = r->GetAttribute<Rml::String>("data-recent-idx", "");
                if (idxStr.empty()) continue;
                size_t idx = std::stoul(idxStr);
                if (idx < meta.recentProjects.size()) {
                    std::string pDir = meta.recentProjects[idx];
                    auto l = std::make_unique<FlowLambdaListener>([this, pDir](Rml::Event& ev) {
                        ev.StopPropagation();
                        openProjectPath(pDir);
                        hideLauncher();
                    });
                    r->AddEventListener(Rml::EventId::Click, l.get());
                    dynamicListeners_.push_back(std::move(l));
                }
            }
        }
        if (Rml::Element* ov = doc_->GetElementById("launcherOverlay")) {
            ov->SetClass("hidden", false);
        }
    }

    void hideLauncher() {
        if (Rml::Element* ov = doc_->GetElementById("launcherOverlay")) {
            ov->SetClass("hidden", true);
        }
    }

    void writeModelToDisk(const FlowWorkshopModel& m) {
        std::string d, g, l;
        m.serializeToFlowStrings(d, g, l);
        std::filesystem::path dirPath(m.dir);
        flow_ws::writeTextFile(dirPath / "definitions.flow", d);
        flow_ws::writeTextFile(dirPath / "graph.flow", g);
        flow_ws::writeTextFile(dirPath / "layout.flow", l);
    }

    void saveAllTabsIfDebugCache() {
        auto meta = flow_ws::loadWorkspaceAppMeta();
        if (meta.mode == "release") return;
        for (auto& t : tabs_) {
            if (t->dirty || !t->dirtyCachedToDisk) {
                writeModelToDisk(*t);
                t->dirty = false;
                t->dirtyCachedToDisk = true;
            }
        }
    }

    void saveAllTabs() {
        for (auto& t : tabs_) {
            writeModelToDisk(*t);
            t->dirty = false;
            t->dirtyCachedToDisk = true;
        }
        refreshTabsUi();
        logConsole("Saved all " + std::to_string(tabs_.size()) + " open workshops.", false);
    }

    void loadWorkshopDir(const std::string& dirStr, const std::string& title, bool activate, const std::string& dimHint = "") {
        namespace fs = std::filesystem;
        fs::path dirPath(dirStr);
        const std::string resolvedHint = dimHint.empty() ? flow_ws::inferDimensionFromPath(dirPath, "coding") : dimHint;
        flow_ws::seedEmptyWorkshopFolder(dirPath, resolvedHint);

        std::error_code ec;
        std::string canonDir = fs::weakly_canonical(dirPath, ec).generic_string();
        if (canonDir.empty()) canonDir = dirPath.generic_string();

        for (size_t i = 0; i < tabs_.size(); ++i) {
            std::string existingCanon = fs::weakly_canonical(fs::path(tabs_[i]->dir), ec).generic_string();
            if (existingCanon.empty()) existingCanon = tabs_[i]->dir;
            if (existingCanon == canonDir) {
                if (activate) activateTab(static_cast<int>(i));
                return;
            }
        }

        auto m = std::make_unique<FlowWorkshopModel>();
        m->dir = dirPath.generic_string();
        m->title = title.empty() ? dirPath.filename().string() : title;
        const std::string defs = flow_ws::readTextFile(dirPath / "definitions.flow", nullptr);
        const std::string graph = flow_ws::readTextFile(dirPath / "graph.flow", nullptr);
        const std::string layout = flow_ws::readTextFile(dirPath / "layout.flow", nullptr);
        m->loadFromFlowStrings(defs, graph, layout, resolvedHint);
        for (auto& nd : m->nodes) {
            if (nd.kind == "Struct" || nd.kind == "StructInit") {
                syncStructNodeFromModel(*m, nd);
            }
            refreshInspectedNodeSummary(*m, nd);
        }

        // Seed Start -> End if empty coding workspace
        if (m->dimension == "coding" && m->nodes.empty()) {
            GraphNodeItem st{ "start_1", "Start", "coding", 120.0f, 140.0f };
            FlowWorkshopModel::rebuildPinsForNode(st);
            GraphNodeItem en{ "end_1", "End", "coding", 520.0f, 140.0f };
            FlowWorkshopModel::rebuildPinsForNode(en);
            m->nodes.push_back(std::move(st));
            m->nodes.push_back(std::move(en));
            m->wires.push_back({ "start_1", "thread_0", "end_1", "exec_in", true });
            writeModelToDisk(*m);
        }

        tabs_.push_back(std::move(m));
        if (activate || activeTabIdx_ < 0) {
            activateTab(static_cast<int>(tabs_.size()) - 1);
        } else {
            refreshTabsUi();
        }
    }

    void activateTab(int idx) {
        if (idx < 0 || idx >= static_cast<int>(tabs_.size())) return;

        // Auto-cache outgoing tab before switching!
        if (auto* prev = activeModel()) {
            lastActiveDirByDim_[prev->dimension] = prev->dir;
            if (prev->dirty) {
                auto meta = flow_ws::loadWorkspaceAppMeta();
                if (meta.mode != "release") {
                    writeModelToDisk(*prev);
                    prev->dirty = false;
                    prev->dirtyCachedToDisk = true;
                }
            }
        }

        activeTabIdx_ = idx;
        FlowWorkshopModel* m = activeModel();
        activeDim_ = (m->dimension == "gpu") ? "gpu" : "coding";
        lastActiveDirByDim_[activeDim_] = m->dir;
        if (canvasEl_) canvasEl_->BindModel(m);

        if (Rml::Element* pathEl = doc_->GetElementById("activePathLabel")) {
            pathEl->SetInnerRML(Rml::StringUtilities::EncodeRml(m->dir));
        }
        if (Rml::Element* dc = doc_->GetElementById("btnDimCoding")) dc->SetClass("active-coding", activeDim_ != "gpu");
        if (Rml::Element* dg = doc_->GetElementById("btnDimGpu")) dg->SetClass("active-gpu", activeDim_ == "gpu");
        updateGpuDeviceButton();
        syncScopeDisplay();
        updateZoomDisplay(m->zoom);

        populateInspector(m->selectedNodeId);
        refreshForwardButtonState();
        refreshTabsUi();
        refreshExplorer();
    }

    void closeTabAt(int idx) {
        if (idx < 0 || idx >= static_cast<int>(tabs_.size())) return;
        closeInlineCanvasEditor();
        if (tabs_.size() <= 1) {
            logConsole("Cannot close the last open workshop tab.", false);
            return;
        }
        if (tabs_[idx]->dirty) {
            writeModelToDisk(*tabs_[idx]);
        }
        tabs_.erase(tabs_.begin() + idx);
        int nextIdx = std::min(idx, static_cast<int>(tabs_.size()) - 1);
        activeTabIdx_ = -1;
        activateTab(nextIdx);
    }

    void createNewWorkshopTab() {
        const std::filesystem::path spaceRoot = resolveActiveSpaceRoot();
        const std::string dim = (activeDim_ == "gpu") ? "gpu" : "coding";
        int num = 1;
        std::filesystem::path targetDir;
        std::string name;
        std::error_code ec;
        for (;;) {
            name = (dim == "gpu" ? "gpu_" : "workshop_") + std::to_string(num++);
            targetDir = spaceRoot / dim / name;
            if (!std::filesystem::exists(targetDir, ec)) break;
        }
        flow_ws::seedEmptyWorkshopFolder(targetDir, dim);
        loadWorkshopDir(targetDir.generic_string(), name, true, dim);
        refreshExplorer();
        logConsole("Created new " + dim + " workshop `" + name + "`.", false);
    }

    void refreshTabsUi() {
        Rml::Element* strip = doc_->GetElementById("tabsStrip");
        if (!strip) return;
        for (auto& l : tabListeners_) retiredSuggestListeners_.push_back(std::move(l));
        tabListeners_.clear();
        strip->SetInnerRML("");

        std::ostringstream html;
        for (size_t i = 0; i < tabs_.size(); ++i) {
            const bool act = (static_cast<int>(i) == activeTabIdx_);
            const bool isGpu = (tabs_[i]->dimension == "gpu");
            html << "<div class=\"ws-tab" << (act ? " active" : "") << (isGpu ? " gpu-tab" : "")
                 << "\" data-tab-idx=\"" << i << "\">"
                 << "<span>" << Rml::StringUtilities::EncodeRml(tabs_[i]->title + (tabs_[i]->dirty ? " *" : ""))
                 << " [" << (isGpu ? "gpu" : "coding") << "]</span>"
                 << "<span class=\"ws-tab-close\" data-close-idx=\"" << i << "\">x</span></div>";
        }
        strip->SetInnerRML(html.str());

        Rml::ElementList spans;
        strip->GetElementsByTagName(spans, "span");
        for (Rml::Element* sp : spans) {
            std::string cIdxStr = sp->GetAttribute<Rml::String>("data-close-idx", "");
            if (cIdxStr.empty()) continue;
            int cIdx = std::stoi(cIdxStr);
            auto cl = std::make_unique<FlowLambdaListener>([this, cIdx](Rml::Event& ev) {
                ev.StopPropagation();
                closeTabAt(cIdx);
            });
            sp->AddEventListener(Rml::EventId::Click, cl.get());
            tabListeners_.push_back(std::move(cl));
        }

        Rml::ElementList els;
        strip->GetElementsByTagName(els, "div");
        for (Rml::Element* el : els) {
            std::string idxStr = el->GetAttribute<Rml::String>("data-tab-idx", "");
            if (idxStr.empty()) continue;
            int idx = std::stoi(idxStr);
            auto l = std::make_unique<FlowLambdaListener>([this, idx](Rml::Event& ev) {
                ev.StopPropagation();
                activateTab(idx);
            });
            el->AddEventListener(Rml::EventId::Click, l.get());
            tabListeners_.push_back(std::move(l));
        }
    }

    void refreshExplorer() {
        Rml::Element* exp = doc_->GetElementById("explorerList");
        if (!exp) return;
        for (auto& l : expListeners_) retiredSuggestListeners_.push_back(std::move(l));
        expListeners_.clear();
        exp->SetInnerRML("");

        std::filesystem::path root = resolveActiveSpaceRoot();
        std::ostringstream html;
        std::error_code ec;

        const std::string curDir = activeModel() ? activeModel()->dir : "";
        std::string curCanon = std::filesystem::weakly_canonical(std::filesystem::path(curDir), ec).generic_string();
        if (curCanon.empty()) curCanon = curDir;

        for (const char* sub : { "coding", "gpu" }) {
            html << "<div class=\"exp-group-hdr\">" << (std::string(sub) == "gpu" ? "GPU (OPENCL)" : "CODING (C++ CPU)") << "</div>";
            std::filesystem::path subDir = root / sub;
            std::filesystem::create_directories(subDir, ec);
            std::vector<std::filesystem::path> dirs;
            for (const auto& ent : std::filesystem::directory_iterator(subDir, ec)) {
                if (ent.is_directory(ec)) dirs.push_back(ent.path());
            }
            std::sort(dirs.begin(), dirs.end(), [](const auto& a, const auto& b) {
                return a.filename().string() < b.filename().string();
            });
            if (dirs.empty()) {
                flow_ws::seedEmptyWorkshopFolder(subDir / "main", sub);
                dirs.push_back(subDir / "main");
            }
            for (const auto& d : dirs) {
                std::string dCanon = std::filesystem::weakly_canonical(d, ec).generic_string();
                if (dCanon.empty()) dCanon = d.generic_string();
                const bool isAct = (!curCanon.empty() && dCanon == curCanon);
                const std::string cls = isAct ? (std::string(sub) == "gpu" ? "exp-item active-gpu" : "exp-item active") : "exp-item";
                const std::string name = d.filename().string();
                html << "<div class=\"" << cls << "\" data-exp-dir=\"" << Rml::StringUtilities::EncodeRml(d.generic_string())
                     << "\" data-exp-title=\"" << Rml::StringUtilities::EncodeRml(name)
                     << "\" data-exp-dim=\"" << sub << "\">"
                     << Rml::StringUtilities::EncodeRml(name) << "</div>";
            }
        }
        exp->SetInnerRML(html.str());

        Rml::ElementList els;
        exp->GetElementsByTagName(els, "div");
        for (Rml::Element* el : els) {
            std::string d = el->GetAttribute<Rml::String>("data-exp-dir", "");
            std::string t = el->GetAttribute<Rml::String>("data-exp-title", "");
            std::string dmStr = el->GetAttribute<Rml::String>("data-exp-dim", "coding");
            if (d.empty()) continue;
            auto l = std::make_unique<FlowLambdaListener>([this, d, t, dmStr](Rml::Event& ev) {
                ev.StopPropagation();
                loadWorkshopDir(d, t, true, dmStr);
            });
            el->AddEventListener(Rml::EventId::Click, l.get());
            listeners_.push_back(std::move(l));
        }
    }

    void markActiveDirty() {
        lastMutationTime_ = std::chrono::steady_clock::now();
        if (auto* m = activeModel()) {
            m->dirty = true;
            m->dirtyCachedToDisk = false;
            refreshTabsUi();
        }
    }

    void saveActiveWorkshop() {
        auto* m = activeModel();
        if (!m) return;
        writeModelToDisk(*m);
        m->dirty = false;
        m->dirtyCachedToDisk = true;
        refreshTabsUi();
        logConsole("Saved workshop `" + m->title + "` [" + m->dimension + "] (top flag: updated).", false);
    }

    void switchDimension(const std::string& dim) {
        const std::string nextDim = (dim == "gpu") ? "gpu" : "coding";
        if (nextDim == "gpu" && !gpuDevicesEnumerated_) refreshOpenClDeviceList();
        if (nextDim == activeDim_ && activeModel() && activeModel()->dimension == nextDim) return;

        // 1. Cache outgoing workshop safely before switching dimensions
        if (auto* cur = activeModel()) {
            lastActiveDirByDim_[cur->dimension] = cur->dir;
            writeModelToDisk(*cur);
            cur->dirty = false;
            cur->dirtyCachedToDisk = true;
        }

        // 2. Restore last active tab in target dimension if open
        if (lastActiveDirByDim_.count(nextDim)) {
            const std::string& wantDir = lastActiveDirByDim_[nextDim];
            for (size_t i = 0; i < tabs_.size(); ++i) {
                if (tabs_[i]->dir == wantDir && tabs_[i]->dimension == nextDim) {
                    activateTab(static_cast<int>(i));
                    logConsole("[Dimension] Switched to cached " + nextDim + " workshop `" + tabs_[i]->title + "`.", false);
                    return;
                }
            }
        }
        for (size_t i = 0; i < tabs_.size(); ++i) {
            if (tabs_[i]->dimension == nextDim) {
                activateTab(static_cast<int>(i));
                logConsole("[Dimension] Switched to " + nextDim + " workshop `" + tabs_[i]->title + "`.", false);
                return;
            }
        }

        // 3. Otherwise open or seed Space/<dim>/main
        const std::filesystem::path root = resolveActiveSpaceRoot();
        const std::filesystem::path target = root / nextDim / "main";
        flow_ws::seedEmptyWorkshopFolder(target, nextDim);
        loadWorkshopDir(target.generic_string(), "main", true, nextDim);
        logConsole("[Dimension] Opened " + nextDim + "/main workspace.", false);
    }

    void toggleMode() {
        auto meta = flow_ws::loadWorkspaceAppMeta();
        saveAllTabsIfDebugCache();
        meta.mode = (meta.mode == "release") ? "debug" : "release";
        flow_ws::saveWorkspaceAppMeta(meta, &flow_validator::escapeJson);
        refreshModePill();
        if (meta.mode == "release") {
            showLauncher();
        } else {
            const std::filesystem::path spaceDir = flow_ws::getDefaultSpaceDir();
            loadWorkshopDir((spaceDir / activeDim_ / "main").generic_string(), "main", true, activeDim_);
            refreshExplorer();
        }
    }

    void createNewProjectInteractive() {
        std::string picked = browseFn_ ? browseFn_("dir", "") : "";
        if (picked.empty()) return;
        std::filesystem::path projRoot = std::filesystem::path(picked) / "FlowProject";
        std::filesystem::path codingMain = projRoot / "Space" / "coding" / "main";
        std::filesystem::path gpuMain = projRoot / "Space" / "gpu" / "main";
        flow_ws::seedEmptyWorkshopFolder(codingMain, "coding");
        flow_ws::seedEmptyWorkshopFolder(gpuMain, "gpu");
        auto meta = flow_ws::loadWorkspaceAppMeta();
        meta.mode = "release";
        meta.masterDir = (projRoot / "Space").generic_string();
        flow_ws::recordRecentProject(meta, projRoot.generic_string());
        flow_ws::saveWorkspaceAppMeta(meta, &flow_validator::escapeJson);
        refreshModePill();
        tabs_.clear();
        lastActiveDirByDim_.clear();
        activeTabIdx_ = -1;
        loadWorkshopDir(codingMain.generic_string(), "main", true, "coding");
        refreshExplorer();
        writeProjectAiGuideFile(projRoot);
        logConsole("Created new Flow++ project at: " + projRoot.generic_string(), false);
    }

    void openProjectInteractive() {
        std::string picked = browseFn_ ? browseFn_("openproj", "") : "";
        if (!picked.empty()) openProjectPath(picked);
    }

    void openProjectPath(const std::string& pathStr) {
        std::filesystem::path p(pathStr);
        std::filesystem::path targetDir = p;
        std::string master = p.generic_string();
        if (std::filesystem::exists(p / "Space" / "coding" / "main")) {
            master = (p / "Space").generic_string();
            targetDir = p / "Space" / "coding" / "main";
        } else if (std::filesystem::exists(p / "coding" / "main")) {
            master = p.generic_string();
            targetDir = p / "coding" / "main";
        }
        auto meta = flow_ws::loadWorkspaceAppMeta();
        meta.mode = "release";
        meta.masterDir = master;
        flow_ws::recordRecentProject(meta, pathStr);
        flow_ws::saveWorkspaceAppMeta(meta, &flow_validator::escapeJson);
        refreshModePill();
        tabs_.clear();
        lastActiveDirByDim_.clear();
        activeTabIdx_ = -1;
        loadWorkshopDir(targetDir.generic_string(), targetDir.filename().string(), true, "coding");
        refreshExplorer();
    }

    void pollLiveSyncFromDisk() {
        for (size_t i = 0; i < tabs_.size(); ++i) {
            auto& t = tabs_[i];
            std::filesystem::path dirPath(t->dir);
            bool okD = false, okG = false, okL = false;
            std::string d = flow_ws::readTextFile(dirPath / "definitions.flow", &okD);
            std::string g = flow_ws::readTextFile(dirPath / "graph.flow", &okG);
            std::string l = flow_ws::readTextFile(dirPath / "layout.flow", &okL);
            if ((okD && flow_ws::extractFlowSyncFlag(d) == "update") ||
                (okG && flow_ws::extractFlowSyncFlag(g) == "update") ||
                (okL && flow_ws::extractFlowSyncFlag(l) == "update"))
            {
                if (okD) flow_ws::writeTextFile(dirPath / "definitions.flow", flow_ws::setFlowSyncFlag(d, "updated"));
                if (okG) flow_ws::writeTextFile(dirPath / "graph.flow", flow_ws::setFlowSyncFlag(g, "updated"));
                if (okL) flow_ws::writeTextFile(dirPath / "layout.flow", flow_ws::setFlowSyncFlag(l, "updated"));
                if (static_cast<int>(i) == activeTabIdx_) closeInlineCanvasEditor();
                t->loadFromFlowStrings(d, g, l, t->dimension);
                for (auto& nd : t->nodes) {
                    if (nd.kind == "Struct" || nd.kind == "StructInit") syncStructNodeFromModel(*t, nd);
                    refreshInspectedNodeSummary(*t, nd);
                }
                if (static_cast<int>(i) == activeTabIdx_) {
                    populateInspector(t->selectedNodeId);
                    syncScopeDisplay();
                }
                refreshTabsUi();
                logConsole("[Live Sync] Reloaded `" + t->title + "` from disk (`update` -> `updated`).", false);
            }
        }
    }

    void runAutoLayout() {
        if (auto* m = activeModel()) {
            m->autoLayoutNodes();
            markActiveDirty();
            logConsole("[Auto-Layout] Arranged " + std::to_string(m->nodes.size()) + " nodes topologically.", false);
        }
    }

    bool runValidateActive() {
        auto* m = activeModel();
        if (!m) return false;
        std::string d, g, l;
        m->serializeToFlowStrings(d, g, l);
        auto rep = flow_validator::validateFlowStrings(d, g, l);
        for (auto& n : m->nodes) n.hasError = false;
        for (const auto& w : rep.warnings) {
            logConsole("[Validate WARN] " + (w.nodeId.empty() ? "" : ("[" + w.nodeId + "] ")) + w.message + " Hint: " + w.hint, false);
        }
        if (rep.ok) {
            logConsole("[Validate] OK (" + rep.dimension + "): " + std::to_string(rep.nodeCount) + " nodes, " + std::to_string(rep.wireCount) + " wires.", false);
        } else {
            for (const auto& e : rep.errors) {
                if (auto* n = m->findNode(e.nodeId)) n->hasError = true;
                if (m->checkpointNodeId.empty() && !e.nodeId.empty()) {
                    m->checkpointNodeId = e.nodeId;
                }
                logConsole("[Validate ERROR] " + (e.nodeId.empty() ? "" : ("[" + e.nodeId + "] ")) + e.message + " Hint: " + e.hint, true);
            }
            refreshForwardButtonState();
        }
        return rep.ok;
    }

    void refreshForwardButtonState() {
        if (!doc_) return;
        const auto* m = activeModel();
        const bool hasChk = (m && !m->checkpointNodeId.empty());
        if (Rml::Element* btn = doc_->GetElementById("btnRunForward")) {
            btn->SetClass("has-checkpoint", hasChk);
        }
    }

    void runForwardFromCheckpoint() {
        auto* m = activeModel();
        if (!m) return;
        if (!m->checkpointNodeId.empty()) {
            const std::string chk = m->checkpointNodeId;
            m->checkpointNodeId.clear();
            refreshForwardButtonState();
            logConsole("[Forward] Resuming execution from checkpoint node `" + chk + "`...", false);
            runActiveWorkshop(false, false);
            return;
        }
        if (!m->selectedNodeId.empty()) {
            logConsole("[Forward] Running forward downstream from selected node `" + m->selectedNodeId + "`...", false);
            runActiveWorkshop(false, true);
            return;
        }
        logConsole("[Forward] No paused checkpoint — running workshop forward from Start.", false);
        runActiveWorkshop(false, false);
    }

    void runActiveWorkshop(bool launchSeparateExeWindow, bool surgicalFromSelected) {
        auto* m = activeModel();
        if (!m) return;
        saveActiveWorkshop();

        if (!launchSeparateExeWindow) {
            runThreePhaseGraph(*m, surgicalFromSelected);
            return;
        }

        // Compile button: full C++20 transpilation & standalone -O3 executable build
        if (m->dimension == "gpu") {
            if (!gpuDevicesEnumerated_) refreshOpenClDeviceList();
            logConsole("[GPU OpenCL] Compiling GPU dimension `" + m->title + "`...", false);
            ensureCodeNodesCompiledCached(*m, true);
            if (runValidateActive()) {
                logConsole("[GPU OpenCL] Active device #" + std::to_string(gpuSelectedIdx_) + " ready.", false);
            }
            return;
        }

        if (!runValidateActive()) return;
        ensureCodeNodesCompiledCached(*m, false);

        std::filesystem::path wsPath(m->dir);
        std::string trErr;
        std::string cpp = flow_headless::transpileFlowDirToCpp(wsPath, pauseOnExit_, &trErr);
        if (cpp.empty()) {
            logConsole("[Compile ERROR] " + trErr, true);
            return;
        }
        std::filesystem::path buildDir = wsPath / "build";
        auto bres = flow_build::buildCppSourceToExe(cpp, m->title, buildDir, true, false);
        if (!bres.ok) {
            if (!m->selectedNodeId.empty()) m->checkpointNodeId = m->selectedNodeId;
            refreshForwardButtonState();
            logConsole("[Compile ERROR]\n" + bres.error, true);
            return;
        }
        m->checkpointNodeId.clear();
        refreshForwardButtonState();
        logConsole("[Compile OK] " + bres.compiler + " (" + std::to_string(static_cast<int>(bres.elapsedMs)) + " ms) -> " + bres.exePath, false);
    }

    bool executeSingleNodeViaDataManager(FlowWorkshopModel& m, GraphNodeItem& n) {
        const auto t0 = std::chrono::steady_clock::now();
        const bool isGpuNode = (m.dimension == "gpu" || n.dim == "gpu");

        if (n.kind == "InlineCode") {
            ensureCodeNodesCompiledCached(m, false);
            InlineBlockDef ib;
            if (m.inlines.count(n.id)) ib = m.inlines[n.id];
            std::string resp;
            std::string q = isGpuNode
                ? ("Call=gpu&CMD=runInline&RType=" + urlEncodeQuery(ib.rType.empty() ? "void" : ib.rType) +
                   "&Code=" + urlEncodeQuery(ib.code) + "&Global=1&Local=0")
                : ("Call=lineExec&Space=" + urlEncodeQuery(ib.space.empty() ? "Global" : ib.space) +
                   "&RType=" + urlEncodeQuery(ib.rType.empty() ? "void" : ib.rType) +
                   "&ScopeId=" + std::to_string(ib.scope > 0 ? ib.scope : m.globalScope) +
                   "&Priority=" + urlEncodeQuery(ib.priority) +
                   "&Import=" + urlEncodeQuery(ib.imports) +
                   "&Code=" + urlEncodeQuery(ib.code));
            dm_.Manage(q, resp);
            const double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
            n.lastExecMs = ms;
            const bool err = (resp.rfind("Compile Error", 0) == 0 || resp.rfind("Error", 0) == 0 ||
                              resp.rfind("Runtime Trap", 0) == 0 || resp.find("Exception") != std::string::npos ||
                              resp.find("\"ok\":false") != std::string::npos);
            n.hasError = err;
            n.isCompiled = !err;
            n.execOutput = err ? resp : (resp.empty() ? "Done" : resp);
            if (!err && !resp.empty() && resp != "Done") {
                n.prevValue = n.lastValue;
                n.lastValue = resp;
            }
            if (err) {
                logToolchain("[InlineCode " + n.id + "] (" + formatMsStr(ms) + ") " + resp, true);
            } else {
                logControl("[InlineCode " + n.id + "] (" + formatMsStr(ms) + ") " + (resp.empty() ? "Done" : resp), false);
            }
            return !err;
        }

        if (n.kind == "InspectedValue") {
            const std::string resolvedVar = resolveInspectedTargetVar(m, n);
            std::string resolvedType = resolveWiredDataType(m, n);
            if (resolvedType.empty()) resolvedType = n.attrs.count("varType") ? n.attrs["varType"] : "";
            if (resolvedType.empty() && !resolvedVar.empty()) resolvedType = findDeclaredVarType(m, resolvedVar);
            std::string spaceName = n.attrs.count("space") && !n.attrs["space"].empty() ? n.attrs["space"] : "Global";
            const auto members = collectTypeMembers(m, resolvedType);

            std::string valAssign = n.attrs.count("val") ? Rml::StringUtilities::StripWhitespace(n.attrs["val"]) : "";
            if (!valAssign.empty() && !resolvedVar.empty()) {
                size_t eq = valAssign.find('=');
                if (eq != std::string::npos) {
                    std::string fld = Rml::StringUtilities::StripWhitespace(valAssign.substr(0, eq));
                    std::string rhs = Rml::StringUtilities::StripWhitespace(valAssign.substr(eq + 1));
                    std::string lq = "Call=lvSpace&SName=" + urlEncodeQuery(spaceName) +
                                     "&VName=" + urlEncodeQuery(resolvedVar + "." + fld) +
                                     "&CMD=C&Type=auto&Upsert=1&Val=" + urlEncodeQuery(rhs);
                    std::string lresp;
                    dm_.Manage(lq, lresp);
                } else {
                    std::string lq = "Call=lvSpace&SName=" + urlEncodeQuery(spaceName) +
                                     "&VName=" + urlEncodeQuery(resolvedVar) +
                                     "&CMD=C&Type=" + urlEncodeQuery(resolvedType.empty() ? "struct" : resolvedType) +
                                     "&Upsert=1&Val=" + urlEncodeQuery(valAssign);
                    std::string lresp;
                    dm_.Manage(lq, lresp);
                }
            }

            std::ostringstream sum;
            sum << (resolvedVar.empty() ? "Type: " : ("Ref: " + resolvedVar + " : "))
                << (resolvedType.empty() ? "auto" : resolvedType);
            std::ostringstream outDisp;
            outDisp << (resolvedVar.empty() ? resolvedType : resolvedVar) << " { ";
            for (size_t i = 0; i < members.size(); ++i) {
                sum << "\n" << members[i].second << " " << members[i].first;
                if (i < 4) {
                    if (i > 0) outDisp << ", ";
                    outDisp << members[i].second << " " << members[i].first;
                }
            }
            if (members.empty()) {
                sum << "\n(No parsed fields; open C++/header)";
                outDisp << "ref active";
            }
            outDisp << " }";
            n.attrs["inspectedSummary"] = sum.str();
            const double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
            n.lastExecMs = ms;
            n.hasError = false;
            n.execOutput = outDisp.str();
            n.prevValue = n.lastValue;
            n.lastValue = resolvedVar.empty() ? resolvedType : ("&" + resolvedVar);
            logControl("[InspectedValue " + n.id + "] " + n.execOutput, false);
            return true;
        }

        if (n.kind == "InspectedFunc") {
            const std::string resolvedVar = resolveInspectedTargetVar(m, n);
            std::string resolvedType = n.attrs.count("varType") ? n.attrs["varType"] : "";
            if (resolvedType.empty() && !resolvedVar.empty()) resolvedType = findDeclaredVarType(m, resolvedVar);
            const std::string fnName = n.attrs.count("fName") ? n.attrs["fName"] : (n.attrs.count("name") ? n.attrs["name"] : "");
            std::string rawArgs = n.attrs.count("args") ? n.attrs["args"] : "";
            if (rawArgs.size() >= 2 && rawArgs.front() == '[' && rawArgs.back() == ']') {
                rawArgs = rawArgs.substr(1, rawArgs.size() - 2);
            }
            if (fnName.empty()) {
                n.lastExecMs = 0.0;
                n.hasError = true;
                n.execOutput = "Select a function/type first";
                logToolchain("[InspectedFunc " + n.id + "] Missing function name.", true);
                return false;
            }

            ensureCodeNodesCompiledCached(m, false);
            const bool isLiveTarget = !resolvedVar.empty();
            std::string resp;
            if (isLiveTarget) {
                // Real live variable target: execute & persist mutation on local/global variable
                std::string spaceName = n.attrs.count("space") && !n.attrs["space"].empty() ? n.attrs["space"] : "Global";
                std::string paraStr = "{" + rawArgs + "}";
                std::string q = "Call=Func&Space=" + urlEncodeQuery(spaceName) +
                                "&para=" + urlEncodeQuery(paraStr) +
                                "&FName=" + urlEncodeQuery(fnName);
                dm_.Manage(q, resp);
                if (resp.rfind("Function not found", 0) == 0 || resp.rfind("Custom function not found", 0) == 0) {
                    std::string codeSnippet = "$" + resolvedVar + "." + fnName + "(" + rawArgs + ");";
                    std::string lq = "Call=lineExec&Space=" + urlEncodeQuery(spaceName) +
                                     "&RType=void&ScopeId=" + std::to_string(m.globalScope) +
                                     "&Code=" + urlEncodeQuery(codeSnippet);
                    dm_.Manage(lq, resp);
                }
            } else {
                // Data-type-only target: instantiate an isolated temporary dummy so local variables are never affected!
                std::string dummyCode;
                if (!resolvedType.empty() && resolvedType != "void" && resolvedType != "auto") {
                    dummyCode = resolvedType + " __flow_dummy{}; __flow_dummy." + fnName + "(" + rawArgs + ");";
                } else {
                    dummyCode = fnName + "(" + rawArgs + ");";
                }
                std::string lq = "Call=lineExec&Space=Global&RType=void&ScopeId=" + std::to_string(m.globalScope) +
                                 "&Code=" + urlEncodeQuery(dummyCode);
                dm_.Manage(lq, resp);
            }
            const double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
            n.lastExecMs = ms;
            const bool err = (resp.rfind("Compile Error", 0) == 0 || resp.rfind("Error", 0) == 0 || resp.rfind("Runtime Trap", 0) == 0);
            n.hasError = err;
            n.isCompiled = !err;
            n.attrs["inspectedSummary"] = (isLiveTarget ? ("LIVE " + resolvedVar) : ("DUMMY " + (resolvedType.empty() ? "tmp" : resolvedType)))
                + " -> " + fnName + "(" + rawArgs + ")";
            n.execOutput = (isLiveTarget ? "[LIVE] " : "[DUMMY] ") + (resp.empty() ? "Done" : resp);
            if (!err && !resp.empty() && resp != "Done") {
                n.prevValue = n.lastValue;
                n.lastValue = resp;
            }
            logControl("[InspectedFunc " + n.id + "] (" + formatMsStr(ms) + ") " + n.execOutput, err);
            if (err) logToolchain("[InspectedFunc " + n.id + "] " + resp, true);
            return !err;
        }

        if (n.kind == "CallFunc" || n.kind == "FunctionCall" || n.kind == "GraphFuncCall") {
            const std::string fnName = n.attrs.count("fName") ? n.attrs["fName"] : (n.attrs.count("name") ? n.attrs["name"] : "");
            const std::string spaceName = n.attrs.count("space") && !n.attrs["space"].empty() ? n.attrs["space"] : "Global";
            std::string rawArgs = n.attrs.count("args") ? n.attrs["args"] : "";
            std::string paraStr = "{";
            if (!rawArgs.empty() && rawArgs.front() == '[' && rawArgs.back() == ']') {
                paraStr += rawArgs.substr(1, rawArgs.size() - 2);
            } else {
                paraStr += rawArgs;
            }
            paraStr += "}";
            std::string resp;
            std::string q = isGpuNode
                ? ("Call=gpu&CMD=runBuiltin&FName=" + urlEncodeQuery(fnName) + "&para=" + urlEncodeQuery(paraStr))
                : ("Call=Func&Space=" + urlEncodeQuery(spaceName) + "&para=" + urlEncodeQuery(paraStr) + "&FName=" + urlEncodeQuery(fnName));
            dm_.Manage(q, resp);
            const double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
            n.lastExecMs = ms;
            const bool err = (resp.rfind("Function not found", 0) == 0 || resp.rfind("Custom function not found", 0) == 0 ||
                              resp.rfind("Runtime Trap", 0) == 0 || resp.rfind("Error", 0) == 0);
            n.hasError = err;
            n.isCompiled = !err;
            n.execOutput = err ? resp : (resp.empty() ? "Done" : resp);
            if (!err && !resp.empty()) {
                n.prevValue = n.lastValue;
                n.lastValue = resp;
            }
            if (err) {
                logToolchain("[Call " + fnName + "] (" + formatMsStr(ms) + ") " + resp, true);
            } else {
                logControl("[Call " + fnName + "] (" + formatMsStr(ms) + ") " + (resp.empty() ? "Done" : resp), false);
            }
            return !err;
        }

        if (n.kind.find("Create") != std::string::npos || n.kind == "GpuBuffer" || n.kind == "UseVar" || n.kind == "UseStruct") {
            std::string vn = n.attrs.count("varName") ? n.attrs["varName"] : "x";
            std::string vt = resolveWiredDataType(m, n);
            if (vt.empty()) vt = n.attrs.count("varType") ? n.attrs["varType"] : (n.kind == "UseStruct" ? "struct" : "int");
            std::string vv = n.attrs.count("val") ? n.attrs["val"] : "";
            std::string sp = resolveWiredSpace(m, n);
            std::string resp;
            std::string q = "Call=lvSpace&SName=" + urlEncodeQuery(sp) + "&VName=" + urlEncodeQuery(vn) +
                            "&CMD=C&Type=" + urlEncodeQuery(vt) + "&Upsert=1&Val=" + urlEncodeQuery(vv);
            dm_.Manage(q, resp);
            ensureVarSyncedToSpace(m, sp, vn, vt, vv);
            const double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
            n.lastExecMs = ms;
            const bool err = (resp.find("Failed") != std::string::npos || resp.find("Locked") != std::string::npos);
            n.hasError = err;
            n.prevValue = n.lastValue;
            n.lastValue = vv.empty() ? ("<" + vt + ">") : vv;
            n.execOutput = vn + " (" + vt + ") = " + n.lastValue;
            if (n.kind == "GpuBuffer") {
                logToolchain("[GPU Buffer] Allocated/updated `" + vn + "` (" + vt + ") in " + formatMsStr(ms), err);
            }
            return !err;
        }

        if (n.kind == "Thread" || n.kind == "ThreadFork" || n.kind == "Merge" || n.kind == "WaitIdle") {
            n.lastExecMs = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
            n.hasError = false;
            n.execOutput = "Synced";
            logToolchain("[Concurrency] " + n.kind + " (" + n.id + ") synchronized (" + formatMsStr(n.lastExecMs) + ")", false);
            return true;
        }

        if (n.kind == "GpuDispatch" || n.kind == "SendDimension") {
            n.lastExecMs = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
            n.hasError = false;
            n.execOutput = "Dispatched #" + std::to_string(gpuSelectedIdx_);
            logToolchain("[GPU Dispatch] " + n.kind + " (" + n.id + ") -> Device #" + std::to_string(gpuSelectedIdx_) + " (" + formatMsStr(n.lastExecMs) + ")", false);
            return true;
        }

        n.lastExecMs = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
        n.hasError = false;
        return true;
    }

    bool evalBranchConditionViaDataManager(FlowWorkshopModel& m, const std::string& expr) {
        std::string trimmed = Rml::StringUtilities::StripWhitespace(expr);
        if (trimmed.empty() || trimmed == "true" || trimmed == "1") return true;
        if (trimmed == "false" || trimmed == "0") return false;
        std::string resp;
        std::string q = "Call=lineExec&Space=Global&RType=bool&ScopeId=" + std::to_string(m.globalScope) +
                        "&Code=" + urlEncodeQuery("return (" + trimmed + ");");
        dm_.Manage(q, resp);
        std::string rLow = Rml::StringUtilities::ToLower(Rml::StringUtilities::StripWhitespace(resp));
        return (rLow == "1" || rLow == "true");
    }

    void runThreePhaseGraph(FlowWorkshopModel& m, bool surgicalFromSelected) {
        const auto runT0 = std::chrono::steady_clock::now();
        for (auto& n : m.nodes) n.hasError = false;

        // Phase 1: Reverse BFS from End node(s) to Start node(s) over active signal wires
        std::unordered_set<std::string> startIds;
        std::vector<std::string> endIds;
        for (const auto& nd : m.nodes) {
            if (nd.kind == "Start") startIds.insert(nd.id);
            else if (nd.kind == "End" || nd.kind == "EndSignal" || nd.kind == "EndDimension") endIds.push_back(nd.id);
        }

        if (startIds.empty()) {
            for (const auto& eid : endIds) if (auto* en = m.findNode(eid)) en->hasError = true;
            logConsole("[Run Invalid] No Start node found in workshop.", true);
            return;
        }
        if (endIds.empty()) {
            for (const auto& sid : startIds) if (auto* sn = m.findNode(sid)) sn->hasError = true;
            logConsole("[Run Invalid] Invalid connection: No End node found in workshop.", true);
            return;
        }

        std::unordered_map<std::string, std::vector<std::string>> revAdj;
        for (const auto& w : m.wires) {
            if (w.isSignal) revAdj[w.dstNode].push_back(w.srcNode);
        }
        std::unordered_set<std::string> canReachEnd;
        std::vector<std::string> bfsQ = endIds;
        for (const auto& eid : endIds) canReachEnd.insert(eid);
        std::vector<std::string> validStarts;
        for (size_t qi = 0; qi < bfsQ.size(); ++qi) {
            const std::string cur = bfsQ[qi];
            if (startIds.count(cur)) validStarts.push_back(cur);
            if (revAdj.count(cur)) {
                for (const auto& prev : revAdj[cur]) {
                    if (canReachEnd.insert(prev).second) bfsQ.push_back(prev);
                }
            }
        }

        if (validStarts.empty()) {
            for (const auto& eid : endIds) if (auto* en = m.findNode(eid)) { en->hasError = true; en->lastExecMs = 0.0; }
            for (const auto& sid : startIds) if (auto* sn = m.findNode(sid)) { sn->hasError = true; sn->lastExecMs = 0.0; }
            logConsole("[Run Invalid] Invalid connection: No valid signal connection from Start to End.", true);
            return;
        }

        // Phase 2: Declare all non-signal initializer nodes (Vars -> CodeNodes -> FuncInits) via cache
        for (auto& nd : m.nodes) {
            bool hasSigIn = false;
            for (const auto& ip : nd.inPins) { if (ip.isSignal) { hasSigIn = true; break; } }
            if (!hasSigIn && (nd.kind.find("Create") != std::string::npos || nd.kind == "GpuBuffer")) {
                executeSingleNodeViaDataManager(m, nd);
            }
        }
        ensureCodeNodesCompiledCached(m, false);
        for (const auto& sf : m.sFuncs) {
            const std::string fCacheKey = m.dir + "|" + m.dimension + "|sf|" + sf.name;
            const size_t fh = std::hash<std::string>{}(sf.ret + "|" + std::to_string(sf.scope) + "|" + sf.priority + "|" + sf.imports + "|" + sf.code);
            auto fit = compiledCodeNodeHashes_.find(fCacheKey);
            if (fit == compiledCodeNodeHashes_.end() || fit->second != fh) {
                std::string resp;
                std::string q = "Call=iFunc&FName=" + urlEncodeQuery(sf.name) +
                                "&FGroup=" + urlEncodeQuery(sf.group) +
                                "&RType=" + urlEncodeQuery(sf.ret.empty() ? "void" : sf.ret) +
                                "&Scope=" + std::to_string(sf.scope) +
                                "&Priority=" + urlEncodeQuery(sf.priority) +
                                "&Import=" + urlEncodeQuery(sf.imports) +
                                "&Code=" + urlEncodeQuery(sf.code);
                dm_.Manage(q, resp);
                if (resp.find("Error") == std::string::npos && resp.find("Failed") == std::string::npos) {
                    compiledCodeNodeHashes_[fCacheKey] = fh;
                }
            }
        }

        // Phase 3: Execute every connected node along signal wires from Start (or selected node) to End
        std::vector<std::string> entrySeeds = validStarts;
        if (surgicalFromSelected && !m.selectedNodeId.empty()) {
            if (!canReachEnd.count(m.selectedNodeId)) {
                logConsole("[Forward Invalid] Selected node `" + m.selectedNodeId + "` has no valid signal connection to End.", true);
                return;
            }
            entrySeeds = { m.selectedNodeId };
        }

        m.checkpointNodeId.clear();
        refreshForwardButtonState();

        int stepsExecuted = 0;
        bool reachedEnd = false;
        std::unordered_set<std::string> activeGuard;

        auto collectTargets = [&](const std::string& srcId, const std::string& outPin) {
            std::vector<std::string> nexts;
            for (const auto& w : m.wires) {
                if (!w.isSignal || w.srcNode != srcId) continue;
                if (outPin.empty() || w.srcPin == outPin) nexts.push_back(w.dstNode);
            }
            return nexts;
        };

        std::function<bool(const std::string&)> execNodeRec = [&](const std::string& nid) -> bool {
            if (stepsExecuted >= 20000) {
                logConsole("[Run Halted] Step limit exceeded (20000 steps).", true);
                return false;
            }
            if (activeGuard.count(nid)) return true; // avoid cyclic signal re-entry
            GraphNodeItem* nd = m.findNode(nid);
            if (!nd) return true;
            activeGuard.insert(nid);
            ++stepsExecuted;

            const auto nt0 = std::chrono::steady_clock::now();
            if (nd->kind == "End" || nd->kind == "EndSignal" || nd->kind == "EndDimension") {
                nd->lastExecMs = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - nt0).count();
                nd->hasError = false;
                nd->isCompiled = true;
                nd->execOutput = "Reached End";
                reachedEnd = true;
                activeGuard.erase(nid);
                return true;
            }

            if (nd->kind == "Start") {
                nd->lastExecMs = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - nt0).count();
                nd->hasError = false;
                nd->execOutput = "Fired thread_0";
                for (const auto& nxt : collectTargets(nid, "")) {
                    if (!execNodeRec(nxt)) { activeGuard.erase(nid); return false; }
                    if (reachedEnd) break;
                }
                activeGuard.erase(nid);
                return true;
            }

            if (nd->kind == "IfElse") {
                const bool cond = evalBranchConditionViaDataManager(m, nd->attrs.count("cond") ? nd->attrs["cond"] : "true");
                nd->lastExecMs = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - nt0).count();
                nd->execOutput = cond ? "Branch: TRUE" : "Branch: FALSE";
                for (const auto& nxt : collectTargets(nid, cond ? "true_out" : "false_out")) {
                    if (!execNodeRec(nxt)) { activeGuard.erase(nid); return false; }
                    if (reachedEnd) break;
                }
                activeGuard.erase(nid);
                return true;
            }

            if (nd->kind == "ForLoop") {
                int sIdx = 0, eIdx = 1, step = 1;
                try {
                    if (nd->attrs.count("start")) sIdx = std::stoi(nd->attrs["start"]);
                    if (nd->attrs.count("end")) eIdx = std::stoi(nd->attrs["end"]);
                    if (nd->attrs.count("step")) step = std::stoi(nd->attrs["step"]);
                } catch (...) {}
                if (step == 0) step = 1;
                int iters = 0;
                for (int idx = sIdx; (step > 0 ? idx < eIdx : idx > eIdx) && iters < 10000; idx += step, ++iters) {
                    for (const auto& nxt : collectTargets(nid, "loop_body")) {
                        if (!execNodeRec(nxt)) { activeGuard.erase(nid); return false; }
                        if (reachedEnd) break;
                    }
                    if (reachedEnd) break;
                }
                nd->lastExecMs = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - nt0).count();
                if (!reachedEnd) {
                    for (const auto& nxt : collectTargets(nid, "completed")) {
                        if (!execNodeRec(nxt)) { activeGuard.erase(nid); return false; }
                    }
                }
                activeGuard.erase(nid);
                return true;
            }

            if (nd->kind == "WhileLoop") {
                int iters = 0;
                const std::string condExpr = nd->attrs.count("cond") ? nd->attrs["cond"] : "false";
                while (iters < 10000 && evalBranchConditionViaDataManager(m, condExpr)) {
                    ++iters;
                    for (const auto& nxt : collectTargets(nid, "loop_body")) {
                        if (!execNodeRec(nxt)) { activeGuard.erase(nid); return false; }
                        if (reachedEnd) break;
                    }
                    if (reachedEnd) break;
                }
                nd->lastExecMs = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - nt0).count();
                if (!reachedEnd) {
                    for (const auto& nxt : collectTargets(nid, "completed")) {
                        if (!execNodeRec(nxt)) { activeGuard.erase(nid); return false; }
                    }
                }
                activeGuard.erase(nid);
                return true;
            }

            if (!executeSingleNodeViaDataManager(m, *nd)) {
                m.checkpointNodeId = nid;
                refreshForwardButtonState();
                activeGuard.erase(nid);
                return false;
            }

            for (const auto& nxt : collectTargets(nid, "")) {
                if (!execNodeRec(nxt)) { activeGuard.erase(nid); return false; }
                if (reachedEnd) break;
            }
            activeGuard.erase(nid);
            return true;
        };

        bool ok = true;
        for (const auto& sid : entrySeeds) {
            if (!execNodeRec(sid)) { ok = false; break; }
        }

        const double totalMs = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - runT0).count();
        if (ok) {
            logControl("[Run OK] Reached End (" + std::to_string(stepsExecuted) + " nodes) in " + formatMsStr(totalMs), false);
        }
    }

    static std::string urlEncodeQuery(const std::string& raw) {
        static const char* hex = "0123456789ABCDEF";
        std::string out;
        out.reserve(raw.size() * 2);
        for (unsigned char c : raw) {
            if ((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') ||
                c == '-' || c == '_' || c == '.' || c == '~') {
                out.push_back(static_cast<char>(c));
            } else {
                out.push_back('%');
                out.push_back(hex[(c >> 4) & 0xF]);
                out.push_back(hex[c & 0xF]);
            }
        }
        return out;
    }

    static std::string formatMsStr(double ms) {
        if (ms < 0.0) return "Ready";
        char buf[48];
        if (ms < 10.0) std::snprintf(buf, sizeof(buf), "%.2f ms", ms);
        else if (ms < 100.0) std::snprintf(buf, sizeof(buf), "%.1f ms", ms);
        else std::snprintf(buf, sizeof(buf), "%.0f ms", ms);
        return std::string(buf);
    }

    void executeSingleNodeRuntime(const std::string& nid) {
        auto* m = activeModel();
        if (!m) return;
        GraphNodeItem* n = m->findNode(nid);
        if (!n) return;

        const auto t0 = std::chrono::steady_clock::now();
        const bool isGpuNode = (m->dimension == "gpu" || n->dim == "gpu");

        if (n->kind == "CodeNode") {
            std::string cname = n->attrs.count("name") ? n->attrs["name"] : n->id;
            std::string codeBody, prio;
            int sc = m->globalScope;
            for (const auto& c : m->codeNodes) {
                if (c.name == cname) { codeBody = c.code; prio = c.priority; sc = c.scope; break; }
            }
            std::string resp;
            std::string q = isGpuNode
                ? ("Call=gpu&CMD=compileModule&Name=" + urlEncodeQuery(cname) + "&Code=" + urlEncodeQuery(codeBody))
                : ("Call=cNode&Cmd=compile&Name=" + urlEncodeQuery(cname) + "&Scope=" + std::to_string(sc) +
                   "&Priority=" + urlEncodeQuery(prio) + "&Code=" + urlEncodeQuery(codeBody));
            dm_.Manage(q, resp);
            const double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
            n->lastExecMs = ms;
            const bool ok = (resp.find("\"ok\":true") != std::string::npos);
            n->isCompiled = ok;
            n->hasError = !ok;
            n->execStatus = ok ? "Compiled" : "Error";
            n->execOutput = ok ? "JIT Compiled OK" : resp;
            logConsole("[" + cname + "] " + (ok ? "JIT Compiled in " : "Compile Error in ") + formatMsStr(ms) + ": " + resp, !ok);
            if (isNodeEditorOpen()) refreshEditorSuggestions();
            return;
        }

        if (n->kind == "FuncInit") {
            std::string fname = n->attrs.count("fName") ? n->attrs["fName"] : "myFunc";
            SFuncBlockDef sf{ fname, "", "void", m->globalScope, "", "", "", n->dim, "" };
            for (const auto& s : m->sFuncs) {
                if (s.name == fname) { sf = s; break; }
            }
            std::string resp;
            std::string q = "Call=iFunc&FName=" + urlEncodeQuery(sf.name) +
                            "&FGroup=" + urlEncodeQuery(sf.group) +
                            "&RType=" + urlEncodeQuery(sf.ret.empty() ? "void" : sf.ret) +
                            "&Scope=" + std::to_string(sf.scope) +
                            "&Priority=" + urlEncodeQuery(sf.priority) +
                            "&Import=" + urlEncodeQuery(sf.imports) +
                            "&Code=" + urlEncodeQuery(sf.code);
            dm_.Manage(q, resp);
            const double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
            n->lastExecMs = ms;
            const bool ok = (resp.find("Error") == std::string::npos && resp.find("Failed") == std::string::npos);
            n->isCompiled = ok;
            n->hasError = !ok;
            n->execOutput = resp.empty() ? "Registered" : resp;
            logConsole("[FuncInit " + fname + "] " + formatMsStr(ms) + " -> " + (resp.empty() ? "Registered" : resp), !ok);
            if (isNodeEditorOpen()) refreshEditorSuggestions();
            return;
        }

        if (n->kind == "Struct" || n->kind == "StructInit") {
            std::string spec = n->attrs.count("fieldsSpec") ? Rml::StringUtilities::StripWhitespace(n->attrs["fieldsSpec"]) : "";
            auto fields = parseStructFieldsSpec(spec);
            std::string newFld = "f" + std::to_string(fields.size() + 1);
            if (!spec.empty() && spec.back() != ';') spec += "; ";
            spec += "int " + newFld + "=0";
            n->attrs["fieldsSpec"] = spec;
            syncStructNodeToModel(*m, *n);
            FlowWorkshopModel::rebuildPinsForNode(*n);
            n->lastExecMs = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
            n->hasError = false;
            n->execOutput = "+ int " + newFld + " = 0";
            markActiveDirty();
            populateInspector(n->id);
            logToolchain("[Struct " + (n->attrs.count("name") ? n->attrs["name"] : n->id) + "] Added field `" + newFld + "`.", false);
            return;
        }

        if (n->kind == "InlineCode" || n->kind == "CallFunc" || n->kind == "FunctionCall" ||
            n->kind == "GraphFuncCall" || n->kind == "InspectedValue" || n->kind == "InspectedFunc" ||
            n->kind.find("Create") != std::string::npos || n->kind == "GpuBuffer" ||
            n->kind == "UseVar" || n->kind == "UseStruct") {
            executeSingleNodeViaDataManager(*m, *n);
            return;
        }

        // Start / Control nodes -> run 3-phase End->Start validated signal execution
        runActiveWorkshop(false, n->kind != "Start");
    }

    // ---- 7-Tab Interactive Search Palette ----
    bool isPaletteOpen() const {
        if (!doc_) return false;
        if (Rml::Element* ov = doc_->GetElementById("paletteOverlay")) {
            return !ov->IsClassSet("hidden");
        }
        return false;
    }

    void openPaletteModal(bool show) {
        if (Rml::Element* ov = doc_->GetElementById("paletteOverlay")) {
            ov->SetClass("hidden", !show);
            if (show) {
                if (Rml::Element* titleEl = doc_->GetElementById("searchModalTitle")) {
                    titleEl->SetInnerRML(hasPendingDropWire_ ? "Drop Wire -> Add & Auto-Connect Node" : "Search Nodes & Functions (Space)");
                }
                searchQuery_.clear();
                if (auto* inp = dynamic_cast<Rml::ElementFormControlInput*>(doc_->GetElementById("searchInput"))) {
                    inp->SetValue("");
                    inp->Focus();
                }
                setSearchSection(activeSearchSec_);
            } else {
                hasPendingDropWire_ = false;
            }
        }
    }

    void setSearchSection(const std::string& sec) {
        activeSearchSec_ = sec;
        if (Rml::Element* bar = doc_->GetElementById("searchTabsBar")) {
            Rml::ElementList btns;
            bar->GetElementsByTagName(btns, "button");
            for (Rml::Element* b : btns) {
                std::string s = b->GetAttribute<Rml::String>("data-sec", "");
                b->SetClass("active", s == sec);
            }
        }
        renderSearchResults();
    }

    void stepSearchSection(int delta) {
        static const char* kSecs[] = { "main", "vars", "thread", "dimension", "codes", "call", "app" };
        int idx = 0;
        for (int i = 0; i < 7; ++i) {
            if (activeSearchSec_ == kSecs[i]) { idx = i; break; }
        }
        idx = (idx + delta + 7) % 7;
        setSearchSection(kSecs[idx]);
    }

    std::vector<SearchCatalogItem> buildCatalog() const {
        std::vector<SearchCatalogItem> items = {
            {"main", "Start", "Start", "Entry signal node (Multi-thread launch)", "", "", "", ""},
            {"main", "End", "End", "Terminate execution signal", "", "", "", ""},
            {"main", "IfElse", "If / Else", "Conditional branch on value/expression", "", "", "", ""},
            {"main", "ForLoop", "For Loop", "Indexed loop (loop_body -> done_out)", "", "", "", ""},
            {"main", "WhileLoop", "While Loop", "Condition-controlled loop", "", "", "", ""},
            {"main", "Include", "Include ($Group)", "Import C++ headers (#include <vector>, <cmath>)", "", "", "", ""},

            {"vars", "CreateVar", "Create Var", "Declare any primitive or custom struct/class variable", "", "Global", "0", "int"},
            {"vars", "UseVar", "Use Var", "Read or mutate an existing variable", "", "Global", "", "int"},
            {"vars", "InspectedValue", "Inspected Value", "Inspect & copy/set members of a struct/class or reference", "", "Global", "", ""},
            {"vars", "InspectedFunc", "Inspected Function", "Call method/function on live variable or safe dummy type", "", "Global", "", ""},
            {"vars", "CreateArray", "Create Array", "Fixed-size typed array container", "", "Global", "", "int"},
            {"vars", "CreateVector", "Create Vector", "Growable std::vector container", "", "Global", "", "int"},
            {"vars", "CreateMatrix", "Create Matrix", "2D numeric grid container", "", "Global", "", "double"},
            {"vars", "LocalSpace", "LocalSpace", "Scoped local variable namespace", "", "Local_1", "", ""},
            {"vars", "Struct", "Struct Definition", "Custom composite struct fields", "", "Global", "", ""},

            {"thread", "ThreadFork", "Thread Fork", "Fork execution across parallel threads", "", "", "", ""},
            {"thread", "Merge", "Merge (All / Any)", "Synchronize parallel thread branches", "", "", "", ""},
            {"thread", "WaitIdle", "Wait Idle", "Barrier until worker threads complete", "", "", "", ""},

            {"dimension", "SendDimension", "Send Dimension", "Cross-dimension portal (Coding <-> GPU)", "", "", "", ""},
            {"dimension", "GetDimension", "Get Dimension", "Receive execution/data in target dimension", "", "", "", ""},
            {"dimension", "EndDimension", "End Dimension", "Return control from dimension portal", "", "", "", ""},
            {"dimension", "GpuBuffer", "GPU Buffer (OpenCL)", "Allocate OpenCL cl_mem device buffer", "", "gpu", "", "float"},
            {"dimension", "GpuDispatch", "GPU Dispatch", "Launch OpenCL ND-range kernel", "", "gpu", "", ""},
            {"dimension", "SendSignal", "Send Signal", "Cross-workshop portal call", "", "", "", ""},
            {"dimension", "GetSignal", "Get Signal", "Cross-workshop portal receiver", "", "", "", ""},
            {"dimension", "EndSignal", "End Signal", "Cross-workshop portal return", "", "", "", ""},

            {"codes", "CodeNode", "Code Node (C++ / OpenCL)", "Reusable module (!func()) editable via double-click", "", "", "", ""},
            {"codes", "FuncInit", "Function Init (SmartFunc)", "Define reusable compiled SmartFunction", "", "", "", ""},
            {"codes", "InlineCode", "Inline Code Snippet", "Inline C++ statement block inside graph", "", "", "", ""},
            {"codes", "FunctionCall", "SmartFunc Call", "Invoke a defined SmartFunction / CodeNode", "myFunc", "Global", "", ""},

            {"call", "CallFunc", "Print (Console Output)", "Print text or values to stdout/console", "Print", "Global", "[\"Hello Flow++\"]", ""},
            {"call", "CallFunc", "Input (Read Console)", "Read user input from stdin", "Input", "Global", "[]", ""}
        };

        // Append parsed AST headers & OpenCL library symbols cleanly
        size_t astLimit = 0;
        for (const auto& fd : dm_.LA.ParsedFunctions) {
            if (fd.Name.empty()) continue;
            const bool isGpuFn = (fd.Workspace == "gpu");
            if (isGpuFn || astLimit < 120) {
                items.push_back({
                    isGpuFn ? "dimension" : "call",
                    "CallFunc",
                    fd.Name + " (" + (fd.Header.empty() ? "C++" : fd.Header) + ")",
                    fd.Type + " — " + fd.Description,
                    fd.Name,
                    isGpuFn ? "gpu" : "Global",
                    "[]",
                    fd.Type
                });
                if (!isGpuFn) ++astLimit;
            }
        }

        // App functions / existing SmartFuncs in active workshop
        if (const auto* m = activeModel()) {
            for (const auto& sf : m->sFuncs) {
                items.push_back({
                    "app", "FunctionCall", "sFunc: " + sf.name,
                    "Workshop SmartFunction (" + sf.ret + ")", sf.name, "Global", "[]", sf.ret
                });
            }
            for (const auto& cn : m->codeNodes) {
                items.push_back({
                    "app", "CallFunc", "!" + cn.name + "()",
                    "Workshop CodeNode (" + cn.dim + ")", "!" + cn.name, cn.dim, "[]", "void"
                });
            }
        }
        return items;
    }

    void renderSearchResults() {
        Rml::Element* listEl = doc_->GetElementById("searchResults");
        if (!listEl) return;
        for (auto& l : searchListeners_) retiredSuggestListeners_.push_back(std::move(l));
        searchListeners_.clear();
        listEl->SetInnerRML("");
        searchFiltered_.clear();

        const auto all = buildCatalog();
        const std::string qLow = Rml::StringUtilities::ToLower(Rml::StringUtilities::StripWhitespace(searchQuery_));

        for (const auto& it : all) {
            if (qLow.empty()) {
                if (it.section != activeSearchSec_) continue;
            } else {
                const std::string hay = Rml::StringUtilities::ToLower(it.title + " " + it.kind + " " + it.desc + " " + it.presetFunc);
                if (hay.find(qLow) == std::string::npos) continue;
            }
            searchFiltered_.push_back(it);
            if (searchFiltered_.size() >= 48) break;
        }

        std::ostringstream html;
        if (searchFiltered_.empty()) {
            html << "<div class=\"exp-item\">No matching nodes in `" << activeSearchSec_ << "`. Try another tab or clear filter.</div>";
        } else {
            for (size_t i = 0; i < searchFiltered_.size(); ++i) {
                const auto& it = searchFiltered_[i];
                html << "<div class=\"search-res-item\" data-sr-idx=\"" << i << "\">"
                     << "<div><span class=\"search-res-title\">" << Rml::StringUtilities::EncodeRml(it.title)
                     << "</span> <span class=\"search-res-sub\">[" << Rml::StringUtilities::EncodeRml(it.kind) << "]</span></div>"
                     << "<span class=\"search-res-sub\">" << Rml::StringUtilities::EncodeRml(it.desc) << "</span>"
                     << "</div>";
            }
        }
        listEl->SetInnerRML(html.str());

        Rml::ElementList rows;
        listEl->GetElementsByTagName(rows, "div");
        for (Rml::Element* row : rows) {
            std::string idxStr = row->GetAttribute<Rml::String>("data-sr-idx", "");
            if (idxStr.empty()) continue;
            size_t idx = std::stoul(idxStr);
            if (idx < searchFiltered_.size()) {
                SearchCatalogItem picked = searchFiltered_[idx];
                auto l = std::make_unique<FlowLambdaListener>([this, picked](Rml::Event& ev) {
                    ev.StopPropagation();
                    spawnCatalogItem(picked);
                    openPaletteModal(false);
                });
                row->AddEventListener(Rml::EventId::Click, l.get());
                searchListeners_.push_back(std::move(l));
            }
        }
    }

    void spawnCatalogItem(const SearchCatalogItem& item) {
        auto* m = activeModel();
        if (!m) return;
        GraphNodeItem n;
        n.id = m->generateUniqueNodeId(Rml::StringUtilities::ToLower(item.kind));
        n.kind = item.kind;
        n.dim = m->dimension;
        n.x = pendingSpawnPos_.x;
        n.y = pendingSpawnPos_.y;

        if (item.kind == "CallFunc" || item.kind == "FunctionCall") {
            n.attrs["fName"] = item.presetFunc.empty() ? "Print" : item.presetFunc;
            n.attrs["space"] = item.presetSpace.empty() ? "Global" : item.presetSpace;
            n.attrs["args"] = item.presetArgs.empty() ? "[]" : item.presetArgs;
        } else if (item.kind == "CreateVar" || item.kind == "UseVar" || item.kind == "CreateArray" ||
                   item.kind == "CreateVector" || item.kind == "CreateMatrix" || item.kind == "GpuBuffer") {
            n.attrs["space"] = item.presetSpace.empty() ? "Global" : item.presetSpace;
            n.attrs["varName"] = "x";
            n.attrs["varType"] = item.presetVarType.empty() ? "int" : item.presetVarType;
            n.attrs["val"] = "0";
        } else if (item.kind == "InspectedValue") {
            n.attrs["space"] = item.presetSpace.empty() ? "Global" : item.presetSpace;
            n.attrs["varType"] = item.presetVarType;
            n.attrs["varName"] = "";
            n.attrs["val"] = "";
        } else if (item.kind == "Struct" || item.kind == "StructInit") {
            std::string sName = "Struct" + std::to_string(m->structs.size() + 1);
            n.attrs["name"] = sName;
            n.attrs["prevStructName"] = sName;
            n.attrs["fieldsSpec"] = "int x=0; int y=0";
            syncStructNodeToModel(*m, n);
        } else if (item.kind == "UseStruct") {
            n.attrs["space"] = item.presetSpace.empty() ? "Global" : item.presetSpace;
            n.attrs["varType"] = (!m->structs.empty() ? m->structs.front().name : "Struct1");
            n.attrs["parentStruct"] = n.attrs["varType"];
            n.attrs["varName"] = "obj";
        } else if (item.kind == "InspectedFunc") {
            n.attrs["space"] = item.presetSpace.empty() ? "Global" : item.presetSpace;
            n.attrs["varType"] = item.presetVarType;
            n.attrs["varName"] = "";
            n.attrs["fName"] = item.presetFunc;
            n.attrs["args"] = "";
        } else if (item.kind == "CodeNode") {
            n.attrs["name"] = "Module_" + n.id;
            m->codeNodes.push_back({ n.attrs["name"], m->globalScope, "", m->dimension, "// Write C++23 / OpenCL C99 here\n" });
        } else if (item.kind == "FuncInit") {
            n.attrs["fName"] = "myFunc";
            m->sFuncs.push_back({ "myFunc", "", "void", m->globalScope, "", "", "", m->dimension, "return;" });
        } else if (item.kind == "InlineCode") {
            m->inlines[n.id] = { n.id, "Global", m->globalScope, "void", "", "", m->dimension, "// inline C++ statement" };
        }

        FlowWorkshopModel::rebuildPinsForNode(n);
        m->nodes.push_back(n);
        m->selectedNodeId = n.id;

        // Auto-wire if spawned via dragging a wire onto empty canvas!
        if (hasPendingDropWire_ && !pendingDropWire_.nodeId.empty() && pendingDropWire_.nodeId != n.id) {
            const auto& pins = pendingDropWire_.isOut ? m->nodes.back().inPins : m->nodes.back().outPins;
            for (const auto& p : pins) {
                if (p.isSignal == pendingDropWire_.isSignal) {
                    if (pendingDropWire_.isOut) {
                        m->wires.push_back({ pendingDropWire_.nodeId, pendingDropWire_.pinName, n.id, p.name, p.isSignal });
                    } else {
                        m->wires.push_back({ n.id, p.name, pendingDropWire_.nodeId, pendingDropWire_.pinName, p.isSignal });
                    }
                    break;
                }
            }
            hasPendingDropWire_ = false;
        }

        markActiveDirty();
        if (n.kind == "CreateVar" || n.kind == "GpuCreateVar") {
            maybeAutoSpawnStructRef(*m, n.id);
        }
        populateInspector(n.id);
    }

    // ---- Double-click Code / Node Editor Modal ----
    bool isNodeEditorOpen() const {
        if (!doc_) return false;
        if (Rml::Element* ov = doc_->GetElementById("nodeEditorOverlay")) {
            return !ov->IsClassSet("hidden");
        }
        return false;
    }

    void syncEditorTimerBadge(const GraphNodeItem& n) {
        if (Rml::Element* tb = doc_->GetElementById("neTimerBadge")) {
            tb->SetInnerRML(formatMsStr(n.lastExecMs));
            tb->SetClass("is-ok", n.lastExecMs >= 0.0 && !n.hasError);
            tb->SetClass("is-err", n.hasError);
        }
    }

    static std::string extractTrailingCodeToken(const std::string& code) {
        size_t end = code.size();
        while (end > 0 && std::isspace(static_cast<unsigned char>(code[end - 1]))) {
            // If ends with whitespace right after token, no active prefix unless user ended directly on char
            return "";
        }
        size_t pos = end;
        while (pos > 0) {
            char c = code[pos - 1];
            if (std::isalnum(static_cast<unsigned char>(c)) || c == '_' || c == '!' || c == '$' || c == ':') {
                --pos;
            } else {
                break;
            }
        }
        return code.substr(pos, end - pos);
    }

    static void extractCppSignaturesFromCodeBlock(const std::string& code, const std::string& originModule,
        const std::string& tabTitle, std::vector<EditorSuggestItem>& out, std::unordered_set<std::string>& seen)
    {
        std::istringstream iss(code);
        std::string line;
        while (std::getline(iss, line)) {
            std::string tr = Rml::StringUtilities::StripWhitespace(line);
            if (tr.empty() || tr.rfind("//", 0) == 0 || tr.rfind("#", 0) == 0 || tr.rfind("/*", 0) == 0) continue;
            size_t lp = tr.find('(');
            size_t rp = (lp != std::string::npos) ? tr.find(')', lp) : std::string::npos;
            if (lp == std::string::npos || rp == std::string::npos || lp == 0) continue;
            // Must look like a definition (`{` on same line or end with `{` / `)` without `;`)
            bool hasBraceOrDecl = (tr.find('{', rp) != std::string::npos) || (tr.find(';', rp) == std::string::npos);
            if (!hasBraceOrDecl) continue;

            std::string head = Rml::StringUtilities::StripWhitespace(tr.substr(0, lp));
            size_t sp = head.find_last_of(" \t*&");
            if (sp == std::string::npos) continue; // Needs return type + fn name (avoids `if (` / `for (` / `return(`)
            std::string fnName = head.substr(sp + 1);
            std::string retType = Rml::StringUtilities::StripWhitespace(head.substr(0, sp + 1));
            if (fnName.empty() || fnName == "if" || fnName == "for" || fnName == "while" || fnName == "switch" || fnName == "catch") continue;
            if (!std::isalpha(static_cast<unsigned char>(fnName[0])) && fnName[0] != '_') continue;

            std::string args = Rml::StringUtilities::StripWhitespace(tr.substr(lp + 1, rp - lp - 1));
            std::string bang = "!" + fnName;
            if (seen.insert(bang).second) {
                out.push_back({
                    bang + "(" + (args.empty() ? ")" : ""),
                    bang + "(" + args + ")",
                    "!fn",
                    retType + " • " + originModule + " (" + tabTitle + ")",
                    true
                });
            }
        }
    }

    std::vector<EditorSuggestItem> buildEditorCompletions() {
        std::vector<EditorSuggestItem> items;
        std::unordered_set<std::string> seen;

        // 1. Live compiled custom !func entries from DataManager (any CodeNode across workspace)
        std::string cJson;
        std::string cq = "Call=lCFunc";
        dm_.Manage(cq, cJson);
        size_t pos = 0;
        while ((pos = cJson.find("\"Name\":\"", pos)) != std::string::npos) {
            pos += 8;
            size_t endN = cJson.find('"', pos);
            if (endN == std::string::npos) break;
            std::string fn = cJson.substr(pos, endN - pos);
            std::string mod = "Custom";
            size_t cnPos = cJson.find("\"CodeNode\":\"", endN);
            if (cnPos != std::string::npos && cnPos - endN < 120) {
                cnPos += 12;
                size_t endC = cJson.find('"', cnPos);
                if (endC != std::string::npos) mod = cJson.substr(cnPos, endC - cnPos);
            }
            std::string bang = "!" + fn;
            if (seen.insert(bang).second) {
                items.push_back({ bang + "()", bang + "(...)", "!fn", "Compiled CodeNode `" + mod + "`", true });
            }
            pos = endN + 1;
        }

        // 2. Scan ALL open tabs (CodeNodes + sFuncs + Vars) even BEFORE compilation!
        for (const auto& t : tabs_) {
            if (!t) continue;
            for (const auto& cn : t->codeNodes) {
                extractCppSignaturesFromCodeBlock(cn.code, cn.name, t->title, items, seen);
            }
            for (const auto& sf : t->sFuncs) {
                if (!sf.name.empty() && seen.insert("sf:" + sf.name).second) {
                    items.push_back({ sf.name + "()", sf.name + "()", "sFunc", sf.ret + " • " + t->title, false });
                }
            }
            for (const auto& sp : t->spaces) {
                for (const auto& v : sp.vars) {
                    if (!v.name.empty() && seen.insert("v:" + v.name).second) {
                        items.push_back({ v.name, v.name, "var", v.type + " (" + sp.name + " • " + t->title + ")", false });
                    }
                }
            }
            for (const auto& nd : t->nodes) {
                if (nd.attrs.count("varName") && !nd.attrs.at("varName").empty()) {
                    const std::string& vn = nd.attrs.at("varName");
                    if (seen.insert("v:" + vn).second) {
                        std::string vt = nd.attrs.count("varType") ? nd.attrs.at("varType") : "var";
                        items.push_back({ vn, vn, "var", vt + " (" + t->title + ")", false });
                    }
                }
            }
        }

        // 3. Scan OTHER un-opened workshops on disk under Space/{coding,gpu}/* for !funcName cross-file discovery
        const std::filesystem::path spaceRoot = resolveActiveSpaceRoot();
        for (const char* dimSub : { "coding", "gpu" }) {
            std::error_code ec;
            const std::filesystem::path dimDir = spaceRoot / dimSub;
            if (!std::filesystem::exists(dimDir, ec)) continue;
            for (const auto& entry : std::filesystem::directory_iterator(dimDir, ec)) {
                if (!entry.is_directory()) continue;
                const std::string wsName = entry.path().filename().generic_string();
                const std::filesystem::path defsPath = entry.path() / "definitions.flow";
                bool okRead = false;
                std::string defsTxt = flow_ws::readTextFile(defsPath, &okRead);
                if (!okRead) continue;
                FlowWorkshopModel tmp;
                tmp.loadFromFlowStrings(defsTxt, "", "");
                for (const auto& cn : tmp.codeNodes) {
                    extractCppSignaturesFromCodeBlock(cn.code, cn.name, wsName + "/" + dimSub, items, seen);
                }
                for (const auto& sf : tmp.sFuncs) {
                    if (!sf.name.empty() && seen.insert("sf:" + sf.name).second) {
                        items.push_back({ sf.name + "()", sf.name + "()", "sFunc", sf.ret + " • " + wsName, false });
                    }
                }
            }
        }

        // 4. Built-in C++23 & OpenCL keywords, types, and std functions
        static const std::tuple<const char*, const char*, const char*> kLang[] = {
            {"for (int i = 0; i < n; ++i) {\n    \n}", "for loop", "kw"},
            {"while () {\n    \n}", "while loop", "kw"},
            {"if () {\n    \n}", "if branch", "kw"},
            {"else {\n    \n}", "else branch", "kw"},
            {"return ", "return", "kw"},
            {"auto ", "auto", "kw"},
            {"const ", "const", "kw"},
            {"constexpr ", "constexpr", "kw"},
            {"struct ", "struct", "kw"},
            {"void ", "void", "type"},
            {"int ", "int", "type"},
            {"float ", "float", "type"},
            {"double ", "double", "type"},
            {"bool ", "bool", "type"},
            {"size_t ", "size_t", "type"},
            {"std::string ", "std::string", "type"},
            {"std::vector<> ", "std::vector<T>", "type"},
            {"std::cout <<  << std::endl;", "std::cout << ...", "builtin"},
            {"std::sqrt()", "std::sqrt(x)", "builtin"},
            {"std::abs()", "std::abs(x)", "builtin"},
            {"__kernel void ", "__kernel void", "kw"},
            {"__global ", "__global ptr", "type"},
            {"get_global_id(0)", "get_global_id(0)", "builtin"},
            {"barrier(CLK_GLOBAL_MEM_FENCE);", "barrier(...)", "builtin"}
        };
        for (const auto& row : kLang) {
            if (seen.insert(std::get<1>(row)).second) {
                items.push_back({ std::get<0>(row), std::get<1>(row), std::get<2>(row), "Language / Std", false });
            }
        }
        return items;
    }

    void refreshEditorSuggestions() {
        if (!doc_) return;
        std::string code;
        if (auto* ta = dynamic_cast<Rml::ElementFormControlTextArea*>(doc_->GetElementById("neCode"))) {
            code = ta->GetValue();
        }
        const std::string tok = extractTrailingCodeToken(code);
        const std::string tokLow = Rml::StringUtilities::ToLower(tok);

        if (Rml::Element* tp = doc_->GetElementById("neCursorToken")) {
            tp->SetInnerRML(tok.empty() ? "all" : Rml::StringUtilities::EncodeRml(tok));
        }

        const auto all = buildEditorCompletions();
        suggestFiltered_.clear();

        if (!tokLow.empty() && tokLow[0] == '!') {
            // Prioritize CodeNode !func matches first!
            for (const auto& it : all) {
                if (!it.isBang) continue;
                if (Rml::StringUtilities::ToLower(it.label).find(tokLow) == 0 ||
                    Rml::StringUtilities::ToLower(it.insertText).find(tokLow) != std::string::npos) {
                    suggestFiltered_.push_back(it);
                }
            }
            if (suggestFiltered_.empty()) {
                // Unknown/unrecognized !funcName: suggest cross-node creation / direct call syntax!
                suggestFiltered_.push_back({
                    tok + "()",
                    tok + "()",
                    "!fn",
                    "Unrecognized !func (define in any CodeNode & Compile)",
                    true
                });
            }
        } else if (!tokLow.empty()) {
            for (const auto& it : all) {
                if (Rml::StringUtilities::ToLower(it.label).rfind(tokLow, 0) == 0 ||
                    Rml::StringUtilities::ToLower(it.insertText).rfind(tokLow, 0) == 0) {
                    suggestFiltered_.push_back(it);
                }
            }
            for (const auto& it : all) {
                if (suggestFiltered_.size() >= 18) break;
                if (Rml::StringUtilities::ToLower(it.label).rfind(tokLow, 0) != 0 &&
                    Rml::StringUtilities::ToLower(it.label).find(tokLow) != std::string::npos) {
                    suggestFiltered_.push_back(it);
                }
            }
        } else {
            // Show !funcs, sFuncs, vars, then common keywords
            for (const auto& it : all) {
                if (it.isBang || it.kind == "sFunc" || it.kind == "var") suggestFiltered_.push_back(it);
            }
            for (const auto& it : all) {
                if (suggestFiltered_.size() >= 16) break;
                if (!it.isBang && it.kind != "sFunc" && it.kind != "var") suggestFiltered_.push_back(it);
            }
        }
        if (suggestFiltered_.size() > 18) suggestFiltered_.resize(18);
        if (suggestSelectedIdx_ >= suggestFiltered_.size()) suggestSelectedIdx_ = 0;

        Rml::Element* listEl = doc_->GetElementById("neSuggestList");
        if (!listEl) return;
        for (auto& sl : suggestListeners_) retiredSuggestListeners_.push_back(std::move(sl));
        suggestListeners_.clear();
        std::ostringstream html;
        if (suggestFiltered_.empty()) {
            html << "<div class=\"intel-item\"><span class=\"intel-sub\">No matching symbols. Type ! for CodeNode functions.</span></div>";
        } else {
            for (size_t i = 0; i < suggestFiltered_.size(); ++i) {
                const auto& it = suggestFiltered_[i];
                std::string kCls = "intel-kind";
                if (it.kind == "!fn") kCls += " is-bang";
                else if (it.kind == "sFunc") kCls += " is-sfunc";
                else if (it.kind == "var") kCls += " is-var";
                html << "<div class=\"intel-item" << (i == suggestSelectedIdx_ ? " active" : "") << "\" data-sug-idx=\"" << i << "\">"
                     << "<div class=\"intel-top\">"
                     << "<span class=\"intel-label" << (it.isBang ? " is-bang" : "") << "\">" << Rml::StringUtilities::EncodeRml(it.label) << "</span>"
                     << "<span class=\"" << kCls << "\">" << Rml::StringUtilities::EncodeRml(it.kind) << "</span>"
                     << "</div>"
                     << "<div class=\"intel-sub\">" << Rml::StringUtilities::EncodeRml(it.detail) << "</div>"
                     << "</div>";
            }
        }
        listEl->SetInnerRML(html.str());

        Rml::ElementList rows;
        listEl->GetElementsByTagName(rows, "div");
        for (Rml::Element* row : rows) {
            std::string idxStr = row->GetAttribute<Rml::String>("data-sug-idx", "");
            if (idxStr.empty()) continue;
            size_t idx = std::stoul(idxStr);
            auto l = std::make_unique<FlowLambdaListener>([this, idx](Rml::Event& ev) {
                ev.StopPropagation();
                acceptEditorSuggestion(idx);
            });
            row->AddEventListener(Rml::EventId::Click, l.get());
            suggestListeners_.push_back(std::move(l));
        }
    }

    void acceptEditorSuggestion(size_t idx) {
        if (idx >= suggestFiltered_.size()) return;
        if (auto* ta = dynamic_cast<Rml::ElementFormControlTextArea*>(doc_->GetElementById("neCode"))) {
            std::string cur = ta->GetValue();
            const std::string tok = extractTrailingCodeToken(cur);
            if (!tok.empty() && cur.size() >= tok.size()) {
                cur.erase(cur.size() - tok.size());
            }
            cur += suggestFiltered_[idx].insertText;
            ta->SetValue(cur);
            ta->Focus();
            refreshCodeEditorMeta();
        }
    }

    void refreshCodeEditorMeta() {
        if (!doc_) return;
        std::string code;
        if (auto* ta = dynamic_cast<Rml::ElementFormControlTextArea*>(doc_->GetElementById("neCode"))) {
            code = ta->GetValue();
        }
        int lines = 1;
        for (char c : code) if (c == '\n') ++lines;
        if (Rml::Element* gutter = doc_->GetElementById("neLineGutter")) {
            std::ostringstream gs;
            for (int i = 1; i <= lines; ++i) {
                if (i > 1) gs << "<br/>";
                gs << i;
            }
            gutter->SetInnerRML(gs.str());
        }
        if (Rml::Element* st = doc_->GetElementById("neStats")) {
            st->SetInnerRML(std::to_string(lines) + (lines == 1 ? " line • " : " lines • ") + std::to_string(code.size()) + " chars");
        }
        refreshEditorSuggestions();
    }

    void insertEditorSnippet(const std::string& snippet) {
        if (auto* ta = dynamic_cast<Rml::ElementFormControlTextArea*>(doc_->GetElementById("neCode"))) {
            std::string cur = ta->GetValue();
            if (!cur.empty() && cur.back() != '\n') cur.push_back('\n');
            cur += snippet;
            ta->SetValue(cur);
            ta->Focus();
            refreshCodeEditorMeta();
        }
    }

    void formatNodeEditorCode() {
        if (auto* ta = dynamic_cast<Rml::ElementFormControlTextArea*>(doc_->GetElementById("neCode"))) {
            std::istringstream iss(ta->GetValue());
            std::string line;
            std::ostringstream out;
            int indent = 0;
            bool first = true;
            while (std::getline(iss, line)) {
                std::string trimmed = Rml::StringUtilities::StripWhitespace(line);
                if (!trimmed.empty() && trimmed.front() == '}') indent = std::max(0, indent - 1);
                if (!first) out << '\n';
                first = false;
                if (!trimmed.empty()) {
                    for (int k = 0; k < indent; ++k) out << "    ";
                    out << trimmed;
                    if (trimmed.back() == '{') ++indent;
                }
            }
            ta->SetValue(out.str());
            refreshCodeEditorMeta();
        }
    }

    void openNodeEditorModal(const std::string& nid) {
        auto* m = activeModel();
        if (!m) return;
        GraphNodeItem* n = m->findNode(nid);
        if (!n) return;
        editingModalNodeId_ = nid;

        const bool isGpuNode = (m->dimension == "gpu" || n->dim == "gpu");
        if (auto* t = doc_->GetElementById("neTitle")) {
            t->SetInnerRML(Rml::StringUtilities::EncodeRml("Edit " + n->kind + " (" + n->id + ")"));
        }
        if (auto* kb = doc_->GetElementById("neKindBadge")) {
            kb->SetInnerRML(Rml::StringUtilities::EncodeRml(n->kind));
        }
        if (auto* lb = doc_->GetElementById("neLangBadge")) {
            lb->SetInnerRML(isGpuNode ? "OpenCL C99" : "C++23");
            lb->SetClass("is-gpu", isGpuNode);
        }

        std::string key1 = n->attrs.count("varName") ? n->attrs["varName"]
            : (n->attrs.count("fName") ? n->attrs["fName"]
            : (n->attrs.count("name") ? n->attrs["name"] : ""));
        std::string val = n->attrs.count("val") ? n->attrs["val"] : (n->attrs.count("args") ? n->attrs["args"] : "");

        if (auto* fb = doc_->GetElementById("neFileBadge")) {
            std::string baseName = key1.empty() ? n->id : key1;
            fb->SetInnerRML(Rml::StringUtilities::EncodeRml(baseName + (isGpuNode ? ".cl" : ".cpp")));
        }

        std::string codeBody;
        if (n->kind == "InlineCode" && m->inlines.count(n->id)) codeBody = m->inlines[n->id].code;
        else if (n->kind == "CodeNode") {
            for (const auto& c : m->codeNodes) if (c.name == key1) { codeBody = c.code; break; }
        } else if (n->kind == "FuncInit") {
            for (const auto& s : m->sFuncs) if (s.name == key1) { codeBody = s.code; break; }
        }

        std::string vtype = n->attrs.count("varType") ? n->attrs["varType"] : (!n->retType.empty() ? n->retType : "");
        if (auto* inp = dynamic_cast<Rml::ElementFormControlInput*>(doc_->GetElementById("neType"))) inp->SetValue(vtype);
        if (auto* inp = dynamic_cast<Rml::ElementFormControlInput*>(doc_->GetElementById("neKey1"))) inp->SetValue(key1);
        if (auto* inp = dynamic_cast<Rml::ElementFormControlInput*>(doc_->GetElementById("neVal"))) inp->SetValue(val);
        if (auto* ta = dynamic_cast<Rml::ElementFormControlTextArea*>(doc_->GetElementById("neCode"))) {
            ta->SetValue(codeBody);
        }
        syncEditorTimerBadge(*n);
        suggestSelectedIdx_ = 0;
        refreshCodeEditorMeta();
        if (auto* ov = doc_->GetElementById("nodeEditorOverlay")) ov->SetClass("hidden", false);
        if (auto* ta = dynamic_cast<Rml::ElementFormControlTextArea*>(doc_->GetElementById("neCode"))) {
            ta->Focus();
        }
    }

    void closeNodeEditorModal() {
        editingModalNodeId_.clear();
        for (auto& sl : suggestListeners_) retiredSuggestListeners_.push_back(std::move(sl));
        suggestListeners_.clear();
        if (auto* ov = doc_->GetElementById("nodeEditorOverlay")) ov->SetClass("hidden", true);
    }

    void applyNodeEditorModalFieldsOnly() {
        auto* m = activeModel();
        if (!m || editingModalNodeId_.empty()) return;
        GraphNodeItem* n = m->findNode(editingModalNodeId_);
        if (!n) return;

        std::string t1, k1, v1, codeBody;
        if (auto* inp = dynamic_cast<Rml::ElementFormControlInput*>(doc_->GetElementById("neType"))) t1 = inp->GetValue();
        if (auto* inp = dynamic_cast<Rml::ElementFormControlInput*>(doc_->GetElementById("neKey1"))) k1 = inp->GetValue();
        if (auto* inp = dynamic_cast<Rml::ElementFormControlInput*>(doc_->GetElementById("neVal"))) v1 = inp->GetValue();
        if (auto* ta = dynamic_cast<Rml::ElementFormControlTextArea*>(doc_->GetElementById("neCode"))) codeBody = ta->GetValue();

        if (!t1.empty()) {
            if (n->kind == "FuncInit" || n->kind == "CallFunc" || n->kind == "FunctionCall") n->retType = t1;
            n->attrs["varType"] = t1;
        }
        applyFieldsToNode(*m, *n, k1, v1, n->attrs.count("space") ? n->attrs["space"] : n->dim, codeBody);
        FlowWorkshopModel::rebuildPinsForNode(*n);
        if (n->kind == "CreateVar" || n->kind == "GpuCreateVar") {
            maybeAutoSpawnStructRef(*m, n->id);
        }
        refreshInspectedNodeSummary(*m, *n);
        markActiveDirty();
        populateInspector(n->id);
    }

    void applyNodeEditorModal() {
        applyNodeEditorModalFieldsOnly();
        closeNodeEditorModal();
    }

    void showModalText(const std::string& title, const std::string& bodyText) {
        if (Rml::Element* t = doc_->GetElementById("codeModalTitle")) t->SetInnerRML(Rml::StringUtilities::EncodeRml(title));
        if (Rml::Element* b = doc_->GetElementById("codeModalBody")) {
            std::string encoded = Rml::StringUtilities::EncodeRml(bodyText);
            encoded = Rml::StringUtilities::Replace(encoded, "\n", "<br/>");
            b->SetInnerRML(encoded);
        }
        if (Rml::Element* ov = doc_->GetElementById("codeModalOverlay")) ov->SetClass("hidden", false);
    }

    void closeCodeModal() {
        if (Rml::Element* ov = doc_->GetElementById("codeModalOverlay")) ov->SetClass("hidden", true);
    }

    void showGeneratedCppModal() {
        auto* m = activeModel();
        if (!m) return;
        saveActiveWorkshop();
        std::string err;
        std::string cpp = flow_headless::transpileFlowDirToCpp(std::filesystem::path(m->dir), m->pauseOnExit, &err);
        showModalText("Generated C++20 (-O3): " + m->title, cpp.empty() ? err : cpp);
    }

    void showRawFlowModal() {
        auto* m = activeModel();
        if (!m) return;
        std::string d, g, l;
        m->serializeToFlowStrings(d, g, l);
        showModalText(".flow Files Preview: " + m->title,
            "=== definitions.flow ===\n" + d + "\n=== graph.flow ===\n" + g + "\n=== layout.flow ===\n" + l);
    }

    void showHealthModal() {
        namespace fs = std::filesystem;
        std::error_code ec;
        const auto r = flow_headless::collectHealthReport();
        const fs::path incDir = flow_paths::getAppDataDir() / "Backend" / "Include";
        const fs::path clangDir = flow_paths::getExecutableDir() / "clang";
        const bool mvIncOk = fs::exists(incDir / "ManagerVariable.h", ec) && fs::exists(incDir / "FunctionProviderVariableList.h", ec);
        const bool clangResOk = fs::exists(clangDir, ec);
        const auto* m = activeModel();

        std::ostringstream ss;
        ss << "==========================================================\n"
           << "  FLOW++ TOOLCHAIN & RUNTIME HEALTH DIAGNOSTICS\n"
           << "==========================================================\n"
           << "Overall Status      : " << (r.ok ? "HEALTHY (READY)" : "ISSUES DETECTED") << "\n"
           << "UI & GPU Renderer   : RmlUi + DirectX 11 + DirectWrite\n"
           << "Executable Dir      : " << r.exeDir << "\n"
           << "AppData Root        : " << r.appDataDir << " [" << (r.appDataOk ? "OK" : "MISSING") << "]\n"
           << "RmlUI Templates     : " << (r.rmluiAssetsOk ? "OK (flow_ide.rml / flow_ide.rcss)" : "MISSING") << "\n\n"
           << "--- Live C++ JIT & LibClang ---\n"
           << "FlyClangJIT.dll     : " << (r.jitDllOk ? "Loaded / Found" : "MISSING") << "\n"
           << "libclang.dll        : " << (r.libclangOk ? "Loaded / Found" : "MISSING") << "\n"
           << "Clang Resource Dir  : " << (clangResOk ? "Synced (clang/)" : "MISSING") << "\n"
           << "JIT Runtime Headers : " << (mvIncOk ? "Synced (ManagerVariable + FunctionProvider)" : "MISSING") << "\n"
           << "Global Extra Inc    : " << dm_.HSF.GlobalIncludes.size() << " header(s)\n"
           << "Linked Libs         : " << dm_.HSF.LibraryFiles.size() << " archive(s)\n"
           << "AST Parsed Symbols  : " << dm_.LA.ParsedFunctions.size() << " function(s)\n\n"
           << "--- OpenCL / GPU Compute ---\n"
           << "OpenCL Devices (" << r.openclDeviceCount << ")  : " << r.openclSummary << "\n"
           << "Active Device Index : #" << gpuSelectedIdx_ << "\n"
           << "GPU MatMul Parity   : " << (gpuAutoResize_ ? "LEGACY AUTO-RESIZE" : "STRICT (Explicit Diagnostics)") << "\n\n"
           << "--- Native C++20/23 Compilers (" << r.compilers.size() << ") ---\n";
        for (const auto& c : r.compilers) {
            ss << "  * " << c.label << "\n    Path: " << c.path << "\n";
        }
        ss << "\n--- Active Session Telemetry ---\n"
           << "Open Workshops      : " << tabs_.size() << " (Active Dimension: " << activeDim_ << ")\n"
           << "Pause EXE (_getch)  : " << (pauseOnExit_ ? "ON" : "OFF") << "\n";
        if (m) {
            ss << "Active Graph        : " << m->title << " (" << m->nodes.size() << " nodes, "
               << m->wires.size() << " wires, " << m->codeNodes.size() << " CodeNodes, "
               << m->structs.size() << " @structs, Scope=" << m->globalScope << ")\n";
        }
        showModalText("Toolchain Health Check (Full Diagnostics)", ss.str());
    }

    static std::string resolveInspectedTargetVar(const FlowWorkshopModel& m, const GraphNodeItem& n) {
        std::string explicitVar = n.attrs.count("varName") ? Rml::StringUtilities::StripWhitespace(n.attrs.at("varName")) : "";
        if (!explicitVar.empty()) return explicitVar;
        for (const auto& w : m.wires) {
            if (!w.isSignal && w.dstNode == n.id && (w.dstPin == "instance_in" || w.dstPin == "var_in")) {
                if (const GraphNodeItem* src = m.findNode(w.srcNode)) {
                    if (src->attrs.count("varName") && !src->attrs.at("varName").empty()) return src->attrs.at("varName");
                    return resolveInspectedTargetVar(m, *src);
                }
            }
        }
        return "";
    }

    static std::string findDeclaredVarType(const FlowWorkshopModel& m, const std::string& varName) {
        for (const auto& sp : m.spaces) {
            for (const auto& v : sp.vars) {
                if (v.name == varName) return v.type;
            }
        }
        for (const auto& nd : m.nodes) {
            if (nd.attrs.count("varName") && nd.attrs.at("varName") == varName && nd.attrs.count("varType")) {
                return nd.attrs.at("varType");
            }
        }
        return "";
    }

    static std::vector<std::pair<std::string, std::string>> collectTypeMembers(const FlowWorkshopModel& m, const std::string& typeName) {
        std::vector<std::pair<std::string, std::string>> out;
        if (typeName.empty()) return out;
        for (const auto& st : m.structs) {
            if (st.name == typeName) {
                for (const auto& f : st.fields) out.emplace_back(f.name, f.type);
                return out;
            }
        }
        // Also inspect C++ `struct TypeName { ... };` or `class TypeName { ... };` from CodeNodes
        for (const auto& cn : m.codeNodes) {
            for (const char* kw : { "struct ", "class " }) {
                const std::string needle = std::string(kw) + typeName;
                size_t p = cn.code.find(needle);
                if (p == std::string::npos) continue;
                size_t lb = cn.code.find('{', p + needle.size());
                if (lb == std::string::npos) continue;
                int depth = 1;
                size_t cur = lb + 1;
                while (cur < cn.code.size() && depth > 0) {
                    if (cn.code[cur] == '{') ++depth;
                    else if (cn.code[cur] == '}') --depth;
                    ++cur;
                }
                std::string body = cn.code.substr(lb + 1, (cur > lb + 1 ? cur - lb - 2 : 0));
                std::istringstream iss(body);
                std::string ln;
                while (std::getline(iss, ln)) {
                    std::string tr = Rml::StringUtilities::StripWhitespace(ln);
                    if (tr.empty() || tr.rfind("//", 0) == 0 || tr == "public:" || tr == "private:" || tr == "protected:") continue;
                    if (tr.find('(') != std::string::npos) continue;
                    size_t semi = tr.find(';');
                    if (semi == std::string::npos) continue;
                    std::string decl = Rml::StringUtilities::StripWhitespace(tr.substr(0, semi));
                    size_t eq = decl.find('=');
                    if (eq != std::string::npos) decl = Rml::StringUtilities::StripWhitespace(decl.substr(0, eq));
                    size_t sp = decl.find_last_of(" \t*&");
                    if (sp != std::string::npos) {
                        std::string ft = Rml::StringUtilities::StripWhitespace(decl.substr(0, sp + 1));
                        std::string fn = Rml::StringUtilities::StripWhitespace(decl.substr(sp + 1));
                        if (!ft.empty() && !fn.empty()) out.emplace_back(fn, ft);
                    }
                }
                if (!out.empty()) return out;
            }
        }
        return out;
    }

    static bool isKnownStructOrClassType(const FlowWorkshopModel& m, const std::string& typeName) {
        if (typeName.empty()) return false;
        if (typeName == "int" || typeName == "float" || typeName == "double" || typeName == "bool" ||
            typeName == "char" || typeName == "std::string" || typeName == "string" || typeName == "void" ||
            typeName == "size_t" || typeName == "auto") return false;
        for (const auto& st : m.structs) if (st.name == typeName) return true;
        return !collectTypeMembers(m, typeName).empty() || typeName.find("::") != std::string::npos;
    }

    static std::string resolveWiredDataType(const FlowWorkshopModel& m, const GraphNodeItem& n) {
        for (const auto& w : m.wires) {
            if (!w.isSignal && w.dstNode == n.id && w.dstPin == "type_in") {
                if (const GraphNodeItem* src = m.findNode(w.srcNode)) {
                    if ((src->kind == "Struct" || src->kind == "StructInit") && src->attrs.count("name") && !src->attrs.at("name").empty()) {
                        return src->attrs.at("name");
                    }
                    if (src->attrs.count("varType") && !src->attrs.at("varType").empty()) {
                        return src->attrs.at("varType");
                    }
                }
            }
        }
        return "";
    }

    static std::string resolveWiredSpace(const FlowWorkshopModel& m, const GraphNodeItem& n) {
        for (const auto& w : m.wires) {
            if (!w.isSignal && w.dstNode == n.id && (w.dstPin == "space_in" || w.dstPin == "var_in")) {
                if (const GraphNodeItem* src = m.findNode(w.srcNode)) {
                    if ((src->kind == "LocalSpace" || src->kind == "GpuSpace") && src->attrs.count("name") && !src->attrs.at("name").empty()) {
                        return src->attrs.at("name");
                    }
                    if (src->attrs.count("space") && !src->attrs.at("space").empty()) {
                        return src->attrs.at("space");
                    }
                }
            }
        }
        return (n.attrs.count("space") && !n.attrs.at("space").empty()) ? n.attrs.at("space") : "Global";
    }

    static std::vector<StructFieldDef> parseStructFieldsSpec(const std::string& rawSpec) {
        std::vector<StructFieldDef> fields;
        std::string cur;
        int angle = 0;
        auto flush = [&](const std::string& tok) {
            std::string tr = Rml::StringUtilities::StripWhitespace(tok);
            if (tr.empty()) return;
            std::string val;
            size_t eq = tr.find('=');
            if (eq != std::string::npos) {
                val = Rml::StringUtilities::StripWhitespace(tr.substr(eq + 1));
                tr = Rml::StringUtilities::StripWhitespace(tr.substr(0, eq));
            }
            std::string ft = "int", fn = tr;
            size_t col = tr.find(':');
            if (col != std::string::npos) {
                fn = Rml::StringUtilities::StripWhitespace(tr.substr(0, col));
                ft = Rml::StringUtilities::StripWhitespace(tr.substr(col + 1));
            } else {
                size_t sp = tr.find_last_of(" \t*&");
                if (sp != std::string::npos) {
                    ft = Rml::StringUtilities::StripWhitespace(tr.substr(0, sp + 1));
                    fn = Rml::StringUtilities::StripWhitespace(tr.substr(sp + 1));
                }
            }
            if (!fn.empty()) fields.push_back({ fn, ft.empty() ? "int" : ft, "", val });
        };
        for (char c : rawSpec) {
            if (c == '<') ++angle;
            else if (c == '>' && angle > 0) --angle;
            if ((c == ';' || c == '\n') && angle == 0) {
                flush(cur);
                cur.clear();
            } else {
                cur.push_back(c);
            }
        }
        flush(cur);
        return fields;
    }

    static std::string formatStructFieldsSpec(const StructBlockDef& st) {
        std::ostringstream ss;
        for (size_t i = 0; i < st.fields.size(); ++i) {
            if (i > 0) ss << "; ";
            ss << st.fields[i].type << " " << st.fields[i].name;
            if (!st.fields[i].val.empty()) ss << "=" << st.fields[i].val;
        }
        return ss.str();
    }

    static void syncStructNodeToModel(FlowWorkshopModel& m, GraphNodeItem& n) {
        if (n.kind != "Struct" && n.kind != "StructInit") return;
        std::string sName = n.attrs.count("name") ? Rml::StringUtilities::StripWhitespace(n.attrs["name"]) : "";
        if (sName.empty()) sName = n.id;
        n.attrs["name"] = sName;
        const std::string prevName = n.attrs.count("prevStructName") ? n.attrs["prevStructName"] : sName;
        auto parsed = parseStructFieldsSpec(n.attrs.count("fieldsSpec") ? n.attrs["fieldsSpec"] : "");
        StructBlockDef* target = nullptr;
        for (auto& st : m.structs) {
            if (st.name == prevName || st.name == sName) { target = &st; break; }
        }
        if (!target) {
            m.structs.push_back({ sName, n.dim.empty() ? m.dimension : n.dim, parsed });
            target = &m.structs.back();
        } else {
            target->name = sName;
            if (!parsed.empty() || n.attrs.count("fieldsSpec")) target->fields = parsed;
        }
        n.attrs["prevStructName"] = sName;
        std::ostringstream sum;
        sum << "struct " << sName << " (" << target->fields.size() << " fields)";
        for (const auto& f : target->fields) {
            sum << "\n" << f.type << " " << f.name << (f.val.empty() ? "" : (" = " + f.val));
        }
        n.attrs["inspectedSummary"] = sum.str();
    }

    static void syncStructNodeFromModel(const FlowWorkshopModel& m, GraphNodeItem& n) {
        if (n.kind != "Struct" && n.kind != "StructInit") return;
        std::string sName = n.attrs.count("name") ? n.attrs["name"] : "";
        for (const auto& st : m.structs) {
            if (st.name == sName) {
                if (!n.attrs.count("fieldsSpec") || n.attrs["fieldsSpec"].empty()) {
                    n.attrs["fieldsSpec"] = formatStructFieldsSpec(st);
                }
                n.attrs["prevStructName"] = st.name;
                break;
            }
        }
    }

    static void ensureVarSyncedToSpace(FlowWorkshopModel& m, const std::string& spaceName,
                                       const std::string& vName, const std::string& vType, const std::string& vVal) {
        if (vName.empty()) return;
        std::string spn = spaceName.empty() ? "Global" : spaceName;
        SpaceBlockDef* sp = nullptr;
        for (auto& s : m.spaces) if (s.name == spn) { sp = &s; break; }
        if (!sp) {
            m.spaces.push_back({ spn, m.globalScope, {} });
            sp = &m.spaces.back();
        }
        for (auto& v : sp->vars) {
            if (v.name == vName) {
                if (!vType.empty()) v.type = vType;
                v.val = vVal;
                return;
            }
        }
        sp->vars.push_back({ vName, vType.empty() ? "int" : vType, vVal, false, "", "", "" });
    }

    static void refreshInspectedNodeSummary(const FlowWorkshopModel& m, GraphNodeItem& n) {
        if (n.kind == "Struct" || n.kind == "StructInit") {
            std::string sName = n.attrs.count("name") ? n.attrs.at("name") : n.id;
            std::vector<StructFieldDef> fields = parseStructFieldsSpec(n.attrs.count("fieldsSpec") ? n.attrs.at("fieldsSpec") : "");
            if (fields.empty()) {
                for (const auto& st : m.structs) if (st.name == sName) { fields = st.fields; break; }
            }
            std::ostringstream ss;
            ss << "struct " << sName << " (" << fields.size() << " fields)";
            for (const auto& f : fields) ss << "\n" << f.type << " " << f.name << (f.val.empty() ? "" : (" = " + f.val));
            n.attrs["inspectedSummary"] = ss.str();
            return;
        }
        if (n.kind != "InspectedValue" && n.kind != "InspectedFunc") return;
        std::string rVar = resolveInspectedTargetVar(m, n);
        std::string rType = resolveWiredDataType(m, n);
        if (rType.empty()) rType = n.attrs.count("varType") ? n.attrs.at("varType") : "";
        if (rType.empty() && !rVar.empty()) rType = findDeclaredVarType(m, rVar);
        if (n.kind == "InspectedValue") {
            std::ostringstream ss;
            ss << (rVar.empty() ? ("Type: " + (rType.empty() ? "?" : rType)) : ("Ref: " + rVar + " (" + rType + ")"));
            for (const auto& fld : collectTypeMembers(m, rType)) {
                ss << "\n" << fld.second << " " << fld.first;
            }
            n.attrs["inspectedSummary"] = ss.str();
        } else {
            std::string fn = n.attrs.count("fName") ? n.attrs.at("fName") : "";
            n.attrs["inspectedSummary"] = (rVar.empty() ? ("DUMMY " + (rType.empty() ? "type" : rType)) : ("LIVE " + rVar))
                + " -> " + (fn.empty() ? "pick func" : fn + "()");
        }
    }

    void maybeAutoSpawnStructRef(FlowWorkshopModel& m, const std::string& createVarId) {
        GraphNodeItem* cv = m.findNode(createVarId);
        if (!cv) return;
        const std::string vt = cv->attrs.count("varType") ? cv->attrs["varType"] : "";
        if (!isKnownStructOrClassType(m, vt)) return;
        for (const auto& w : m.wires) {
            if (w.srcNode == createVarId && w.srcPin == "instance") return;
        }
        GraphNodeItem ref;
        ref.id = m.generateUniqueNodeId("inspectedvalue");
        ref.kind = "InspectedValue";
        ref.dim = m.dimension;
        ref.x = cv->x + cv->w + 48.0f;
        ref.y = cv->y;
        ref.attrs["space"] = cv->attrs.count("space") ? cv->attrs["space"] : "Global";
        ref.attrs["varType"] = vt;
        ref.attrs["varName"] = ""; // Copies & shares reference via instance_in automatically without requiring a name!
        FlowWorkshopModel::rebuildPinsForNode(ref);
        refreshInspectedNodeSummary(m, ref);
        m.nodes.push_back(ref);
        m.wires.push_back({ cv->id, "instance", ref.id, "instance_in", false });
        logToolchain("[Auto-Ref] Connected `" + cv->id + ".instance` -> `" + ref.id + ".instance_in` (" + vt + ").", false);
    }

    bool isTypePickerOpen() const {
        if (!doc_) return false;
        if (Rml::Element* ov = doc_->GetElementById("typePickerOverlay")) return !ov->IsClassSet("hidden");
        return false;
    }

    void openTypePickerModal(bool forModal) {
        tpForModal_ = forModal;
        tpNodeId_.clear();
        tpNodeAttr_.clear();
        tpQuery_.clear();
        activeTpSec_ = "all";
        if (auto* ov = doc_->GetElementById("typePickerOverlay")) {
            ov->SetClass("hidden", false);
            if (auto* inp = dynamic_cast<Rml::ElementFormControlInput*>(doc_->GetElementById("tpInput"))) {
                inp->SetValue("");
                inp->Focus();
            }
            setTypePickerSection("all");
        }
    }

    bool isFieldSuggestOpen() const {
        if (!doc_) return false;
        if (Rml::Element* pop = doc_->GetElementById("fieldSuggestPopup")) return !pop->IsClassSet("hidden");
        return false;
    }

    static std::string resolveFormInputAttrKey(const GraphNodeItem* n, const std::string& elemId) {
        if (elemId == "inspSpace") return "space";
        if (elemId == "inspType" || elemId == "neType") return "varType";
        if (elemId == "inspKey1" || elemId == "neKey1") {
            if (!n) return "varName";
            if (n->kind == "CallFunc" || n->kind == "FunctionCall" || n->kind == "GraphFuncCall" ||
                n->kind == "InspectedFunc" || n->kind == "FuncInit" || n->kind == "GpuDispatch") return "fName";
            if (n->kind == "Struct" || n->kind == "StructInit" || n->kind == "LocalSpace" ||
                n->kind == "GpuSpace" || n->kind == "CodeNode") return "name";
            return "varName";
        }
        if (elemId == "inspVal" || elemId == "neVal") {
            if (n && (n->kind == "Struct" || n->kind == "StructInit")) return "fieldsSpec";
            if (n && (n->kind == "CallFunc" || n->kind == "FunctionCall" || n->kind == "GraphFuncCall" || n->kind == "InspectedFunc")) return "args";
            return "val";
        }
        return "val";
    }

    void bindAutoSuggestInput(const std::string& elemId, bool isModalField) {
        if (!doc_) return;
        Rml::Element* el = doc_->GetElementById(elemId);
        if (!el) return;

        auto openFn = [this, elemId, isModalField](bool fromClick) {
            if (suppressAutoSuggestOnce_) return;
            if (fromClick && fieldSuggestSourceElemId_ == elemId && isFieldSuggestOpen()) return;
            auto* m = activeModel();
            if (!m) return;
            const std::string nid = isModalField ? editingModalNodeId_ : m->selectedNodeId;
            const GraphNodeItem* n = nid.empty() ? nullptr : m->findNode(nid);
            if (auto* inp = dynamic_cast<Rml::ElementFormControlInput*>(doc_->GetElementById(elemId))) {
                const int endPos = static_cast<int>(inp->GetValue().size());
                inp->SetSelectionRange(endPos, endPos);
                pendingCursorEndElemId_ = elemId;
                pendingCursorEndTicks_ = 1;
                openFieldSuggestPopup(elemId, nid, resolveFormInputAttrKey(n, elemId), inp);
            }
        };

        auto lFocus = std::make_unique<FlowLambdaListener>([openFn](Rml::Event& /*ev*/) { openFn(false); });
        el->AddEventListener(Rml::EventId::Focus, lFocus.get());
        listeners_.push_back(std::move(lFocus));

        auto lClick = std::make_unique<FlowLambdaListener>([openFn](Rml::Event& /*ev*/) { openFn(true); });
        el->AddEventListener(Rml::EventId::Click, lClick.get());
        listeners_.push_back(std::move(lClick));

        auto lKeyup = std::make_unique<FlowLambdaListener>([this, elemId](Rml::Event& ev) {
            const int key = ev.GetParameter<int>("key_identifier", 0);
            if (key == Rml::Input::KI_DOWN || key == Rml::Input::KI_UP ||
                key == Rml::Input::KI_ESCAPE || key == Rml::Input::KI_RETURN || key == Rml::Input::KI_TAB) return;
            if (fieldSuggestSourceElemId_ == elemId && isFieldSuggestOpen()) {
                fieldSuggestTypedFilter_ = true;
                fieldSuggestSelectedIdx_ = 0;
                fieldSuggestCursorActive_ = false;
                renderFieldSuggestPopup();
            }
        });
        el->AddEventListener(Rml::EventId::Keyup, lKeyup.get());
        listeners_.push_back(std::move(lKeyup));

        auto lKeydown = std::make_unique<FlowLambdaListener>([this, elemId](Rml::Event& ev) {
            if (fieldSuggestSourceElemId_ != elemId || !isFieldSuggestOpen()) return;
            const int key = ev.GetParameter<int>("key_identifier", 0);
            if (key == Rml::Input::KI_DOWN && !fieldSuggestFiltered_.empty()) {
                fieldSuggestSelectedIdx_ = fieldSuggestCursorActive_ ? ((fieldSuggestSelectedIdx_ + 1) % fieldSuggestFiltered_.size()) : 0;
                fieldSuggestCursorActive_ = true;
                renderFieldSuggestPopup();
                ev.StopPropagation();
            } else if (key == Rml::Input::KI_UP && !fieldSuggestFiltered_.empty()) {
                fieldSuggestSelectedIdx_ = fieldSuggestCursorActive_
                    ? ((fieldSuggestSelectedIdx_ + fieldSuggestFiltered_.size() - 1) % fieldSuggestFiltered_.size())
                    : (fieldSuggestFiltered_.size() - 1);
                fieldSuggestCursorActive_ = true;
                renderFieldSuggestPopup();
                ev.StopPropagation();
            } else if (key == Rml::Input::KI_RETURN && fieldSuggestCursorActive_ && !fieldSuggestFiltered_.empty()) {
                applyFieldSuggestion(fieldSuggestSelectedIdx_);
                ev.StopPropagation();
            }
        });
        el->AddEventListener(Rml::EventId::Keydown, lKeydown.get());
        listeners_.push_back(std::move(lKeydown));
    }

    std::vector<FieldSuggestItem> buildFieldSuggestions(const FlowWorkshopModel& m, const GraphNodeItem* n, const std::string& attrKey) const {
        std::vector<FieldSuggestItem> out;
        std::unordered_set<std::string> seen;
        auto push = [&](const std::string& v, const std::string& d) {
            if (seen.insert(v).second) out.push_back({ v, d });
        };

        if (attrKey == "space") {
            push("Global", "Global default variable space (scope " + std::to_string(m.globalScope) + ")");
            for (const auto& sp : m.spaces) {
                push(sp.name, "Space (" + std::to_string(sp.vars.size()) + " vars, scope=" + std::to_string(sp.scope) + ")");
            }
            for (const auto& nd : m.nodes) {
                if (nd.kind == "LocalSpace" || nd.kind == "GpuSpace") {
                    std::string sn = nd.attrs.count("name") && !nd.attrs.at("name").empty() ? nd.attrs.at("name")
                        : (nd.attrs.count("space") ? nd.attrs.at("space") : "");
                    if (!sn.empty()) push(sn, nd.kind + " node (`" + nd.id + "`)");
                }
            }
            if (m.dimension == "gpu") push("GPU", "GPU shared variable space");
            return out;
        }

        if (attrKey == "varType" || attrKey == "parentStruct") {
            const auto cat = buildTypePickerCatalog();
            // Put user structs/classes first when inspecting or instantiating a struct
            const bool structFirst = (n && (n->kind == "UseStruct" || n->kind == "InspectedValue" || n->kind == "InspectedFunc"));
            if (structFirst) {
                for (const auto& it : cat) if (it.cat == "struct" && !it.value.empty()) push(it.value, it.detail);
            }
            for (const auto& it : cat) {
                if (it.cat == "func") continue;
                if (!it.value.empty()) push(it.value, "[" + it.cat + "] " + it.detail);
            }
            return out;
        }

        if (attrKey == "fName") {
            const std::string targetType = (n && n->attrs.count("varType")) ? n->attrs.at("varType") : "";
            if (!targetType.empty()) {
                for (const auto& cn : m.codeNodes) {
                    if (cn.code.find(targetType) == std::string::npos) continue;
                    std::vector<EditorSuggestItem> fnSug;
                    std::unordered_set<std::string> fSeen;
                    extractCppSignaturesFromCodeBlock(cn.code, cn.name, m.title, fnSug, fSeen);
                    for (const auto& fs : fnSug) {
                        std::string clean = fs.label;
                        size_t p = clean.find('(');
                        if (p != std::string::npos) clean = clean.substr(0, p);
                        if (!clean.empty() && clean.front() == '!') clean = clean.substr(1);
                        push(clean, targetType + " / `" + cn.name + "`: " + fs.detail);
                    }
                }
            }
            for (const auto& sf : m.sFuncs) {
                push(sf.name, "SmartFunc -> " + sf.ret);
            }
            for (const auto& cf : getCustomCodeNodeManager().listAllFunctions()) {
                push(cf.name, "CodeNode C++ `" + cf.codeNode + "` -> " + cf.returnType);
            }
            for (const auto& cn : m.codeNodes) {
                std::vector<EditorSuggestItem> fnSug;
                std::unordered_set<std::string> fSeen;
                extractCppSignaturesFromCodeBlock(cn.code, cn.name, m.title, fnSug, fSeen);
                for (const auto& fs : fnSug) {
                    std::string clean = fs.label;
                    size_t p = clean.find('(');
                    if (p != std::string::npos) clean = clean.substr(0, p);
                    if (!clean.empty() && clean.front() == '!') clean = clean.substr(1);
                    push(clean, "In `" + cn.name + "` (" + fs.detail + ")");
                }
            }
            size_t astLim = 0;
            for (const auto& fd : dm_.LA.ParsedFunctions) {
                if (fd.Name.empty() || fd.Name[0] == '_') continue;
                if (m.dimension == "coding" && fd.Workspace == "gpu") continue;
                if (astLim++ > 80) break;
                push(fd.Name, fd.Type + " • " + (fd.Header.empty() ? "C++" : fd.Header));
            }
            return out;
        }

        if (attrKey == "varName") {
            if (n && n->kind == "InspectedFunc") {
                push("", "Dummy Mode (isolated temp object; no local mutation)");
            }
            const std::string curSp = (n && n->attrs.count("space") && !n->attrs.at("space").empty()) ? n->attrs.at("space") : "Global";
            for (const auto& sp : m.spaces) {
                if (sp.name != curSp) continue;
                for (const auto& v : sp.vars) push(v.name, v.type + " in `" + sp.name + "`" + (v.val.empty() ? "" : (" = " + v.val)));
            }
            for (const auto& nd : m.nodes) {
                if ((nd.kind == "CreateVar" || nd.kind == "UseStruct" || nd.kind == "GpuCreateVar") && nd.attrs.count("varName") && !nd.attrs.at("varName").empty()) {
                    std::string vt = nd.attrs.count("varType") ? nd.attrs.at("varType") : "var";
                    push(nd.attrs.at("varName"), vt + " on `" + nd.id + "`");
                }
            }
            for (const auto& sp : m.spaces) {
                if (sp.name == curSp) continue;
                for (const auto& v : sp.vars) push(v.name, v.type + " in `" + sp.name + "`" + (v.val.empty() ? "" : (" = " + v.val)));
            }
            return out;
        }

        if (attrKey == "fieldsSpec") {
            push("int x=0; int y=0", "Starter 2D integer fields");
            push("float x=0.0f; float y=0.0f", "Starter 2D float fields");
            push("int id=0; std::string label=\"\"; bool active=true", "Record with id, label, flag");
            for (const auto& st : m.structs) {
                push(st.name + " item", "Nested @struct `" + st.name + "` field");
            }
            return out;
        }

        if (attrKey == "op") {
            for (const char* op : { "==", "!=", "<", "<=", ">", ">=", "&&", "||" }) {
                push(op, "Comparison / logic operator");
            }
            return out;
        }

        if (attrKey == "name") {
            if (n && (n->kind == "LocalSpace" || n->kind == "GpuSpace")) {
                for (const auto& sp : m.spaces) if (sp.name != "Global") push(sp.name, "Existing space");
                push("LocalSpace1", "New local space");
                return out;
            }
            for (const auto& st : m.structs) push(st.name, "Existing @struct (" + std::to_string(st.fields.size()) + " fields)");
            return out;
        }

        if (attrKey == "val" && n && n->kind == "InspectedValue") {
            std::string rVar = resolveInspectedTargetVar(m, *n);
            std::string rType = resolveWiredDataType(m, *n);
            if (rType.empty() && n->attrs.count("varType")) rType = n->attrs.at("varType");
            if (rType.empty() && !rVar.empty()) rType = findDeclaredVarType(m, rVar);
            for (const auto& f : collectTypeMembers(m, rType)) {
                push(f.first + " = ", "Assign member `" + f.second + " " + f.first + "`");
            }
        }

        if (attrKey == "args" && n && n->attrs.count("fName") && !n->attrs.at("fName").empty()) {
            const std::string fn = n->attrs.at("fName");
            for (const auto& fd : dm_.LA.ParsedFunctions) {
                if (fd.Name == fn && !fd.Parameter.empty()) {
                    std::ostringstream hint;
                    for (size_t i = 0; i < fd.Parameter.size(); ++i) {
                        if (i > 0) hint << ", ";
                        hint << fd.Parameter[i][0] << " " << fd.Parameter[i][1];
                    }
                    push("", "Signature: " + fn + "(" + hint.str() + ")");
                    break;
                }
            }
        }

        // Default expressions / arguments / values: surface all real workspace vars, functions & literals
        for (const auto& sp : m.spaces) {
            for (const auto& v : sp.vars) {
                push("$" + v.name, v.type + " var in `" + sp.name + "`");
            }
        }
        for (const auto& nd : m.nodes) {
            if ((nd.kind == "CreateVar" || nd.kind == "UseStruct") && nd.attrs.count("varName") && !nd.attrs.at("varName").empty()) {
                push("$" + nd.attrs.at("varName"), "Canvas var `" + nd.attrs.at("varName") + "`");
            }
        }
        for (const auto& sf : m.sFuncs) {
            push("!" + sf.name + "()", "Call SmartFunc -> " + sf.ret);
        }
        for (const auto& cf : getCustomCodeNodeManager().listAllFunctions()) {
            push("!" + cf.name + "()", "Call C++ func in `" + cf.codeNode + "`");
        }
        for (const char* lit : { "0", "1", "0.0f", "true", "false", "\"\"" }) {
            push(lit, "Literal");
        }
        return out;
    }

    void positionFieldSuggestPopup(Rml::Element* anchorEl) {
        if (!doc_ || !anchorEl) return;
        Rml::Element* pop = doc_->GetElementById("fieldSuggestPopup");
        if (!pop) return;
        const Rml::Vector2f pos = anchorEl->GetAbsoluteOffset();
        const Rml::Vector2f sz = anchorEl->GetBox().GetSize();
        Rml::Vector2f vp{ 1280.0f, 800.0f };
        if (context_) {
            const Rml::Vector2i d = context_->GetDimensions();
            vp = { static_cast<float>(d.x), static_cast<float>(d.y) };
        }
        const float popW = std::max(260.0f, sz.x);
        float px = std::min(std::max(8.0f, pos.x), std::max(8.0f, vp.x - popW - 12.0f));
        float py = pos.y + sz.y + 4.0f;
        if (py + 245.0f > vp.y - 8.0f) {
            py = std::max(8.0f, pos.y - 245.0f - 4.0f);
        }
        pop->SetProperty("left", std::to_string(static_cast<int>(std::round(px))) + "px");
        pop->SetProperty("top", std::to_string(static_cast<int>(std::round(py))) + "px");
        pop->SetProperty("width", std::to_string(static_cast<int>(std::round(popW))) + "px");
    }

    void openFieldSuggestPopup(const std::string& sourceElemId, const std::string& nodeId,
                               const std::string& attrKey, Rml::Element* anchorEl) {
        const auto* m = activeModel();
        if (!m || !doc_ || !anchorEl) return;
        const GraphNodeItem* n = nodeId.empty() ? nullptr : m->findNode(nodeId);
        fieldSuggestSourceElemId_ = sourceElemId;
        fieldSuggestNodeId_ = nodeId;
        fieldSuggestAttrKey_ = attrKey;
        fieldSuggestTypedFilter_ = false;
        fieldSuggestSelectedIdx_ = 0;
        fieldSuggestCursorActive_ = false;
        fieldSuggestAll_ = buildFieldSuggestions(*m, n, attrKey);

        if (Rml::Element* hdr = doc_->GetElementById("fieldSuggestHdr")) {
            hdr->SetInnerRML(Rml::StringUtilities::EncodeRml("SUGGESTIONS • " + attrKey + " (" + std::to_string(fieldSuggestAll_.size()) + ") — click or type to filter"));
        }
        positionFieldSuggestPopup(anchorEl);
        if (Rml::Element* pop = doc_->GetElementById("fieldSuggestPopup")) {
            pop->SetClass("hidden", false);
        }
        renderFieldSuggestPopup();
    }

    void renderFieldSuggestPopup() {
        if (!doc_) return;
        Rml::Element* listEl = doc_->GetElementById("fieldSuggestList");
        if (!listEl) return;
        for (auto& l : fieldSuggestListeners_) retiredSuggestListeners_.push_back(std::move(l));
        fieldSuggestListeners_.clear();

        std::string query;
        if (fieldSuggestTypedFilter_) {
            if (auto* inp = dynamic_cast<Rml::ElementFormControlInput*>(doc_->GetElementById(fieldSuggestSourceElemId_))) {
                query = Rml::StringUtilities::ToLower(Rml::StringUtilities::StripWhitespace(inp->GetValue()));
            }
        }
        fieldSuggestFiltered_.clear();
        for (const auto& it : fieldSuggestAll_) {
            if (!query.empty()) {
                std::string hay = Rml::StringUtilities::ToLower(it.value + " " + it.detail);
                if (hay.find(query) == std::string::npos) continue;
            }
            fieldSuggestFiltered_.push_back(it);
            if (fieldSuggestFiltered_.size() >= 60) break;
        }
        if (fieldSuggestSelectedIdx_ >= fieldSuggestFiltered_.size()) fieldSuggestSelectedIdx_ = 0;

        std::ostringstream html;
        if (fieldSuggestFiltered_.empty()) {
            html << "<div class=\"field-suggest-row\"><span class=\"field-suggest-meta\">No match — type custom text</span></div>";
        } else {
            for (size_t i = 0; i < fieldSuggestFiltered_.size(); ++i) {
                const bool act = (fieldSuggestCursorActive_ && i == fieldSuggestSelectedIdx_);
                const auto& it = fieldSuggestFiltered_[i];
                const std::string lbl = it.value.empty() ? "(empty / dummy)" : it.value;
                html << "<div class=\"field-suggest-row" << (act ? " active" : "") << "\" data-fs-idx=\"" << i << "\">"
                     << "<span class=\"field-suggest-val\">" << Rml::StringUtilities::EncodeRml(lbl) << "</span>"
                     << "</div>";
            }
        }
        listEl->SetInnerRML(html.str());

        Rml::ElementList rows;
        listEl->GetElementsByTagName(rows, "div");
        for (Rml::Element* row : rows) {
            std::string idxStr = row->GetAttribute<Rml::String>("data-fs-idx", "");
            if (idxStr.empty()) continue;
            size_t idx = std::stoul(idxStr);
            auto l = std::make_unique<FlowLambdaListener>([this, idx](Rml::Event& ev) {
                ev.StopPropagation();
                applyFieldSuggestion(idx);
            });
            row->AddEventListener(Rml::EventId::Mousedown, l.get());
            fieldSuggestListeners_.push_back(std::move(l));
        }
    }

    void applyFieldSuggestion(size_t idx) {
        if (idx >= fieldSuggestFiltered_.size() || !doc_) return;
        const std::string chosen = fieldSuggestFiltered_[idx].value;
        const std::string srcId = fieldSuggestSourceElemId_;
        closeFieldSuggestPopup();

        if (auto* inp = dynamic_cast<Rml::ElementFormControlInput*>(doc_->GetElementById(srcId))) {
            inp->SetValue(chosen);
            suppressAutoSuggestOnce_ = true;
            inp->Focus();
            suppressAutoSuggestOnce_ = false;
            inp->SetSelectionRange(static_cast<int>(chosen.size()), static_cast<int>(chosen.size()));
            pendingCursorEndElemId_ = srcId;
            pendingCursorEndTicks_ = 2;
        }
        if (srcId == "inlineNodeField") {
            commitInlineNodeField(true);
        } else if (srcId.rfind("insp", 0) == 0) {
            applyInspectorEdits();
        } else if (srcId.rfind("ne", 0) == 0) {
            applyNodeEditorModalFieldsOnly();
        }
    }

    void closeFieldSuggestPopup() {
        for (auto& l : fieldSuggestListeners_) retiredSuggestListeners_.push_back(std::move(l));
        fieldSuggestListeners_.clear();
        fieldSuggestSourceElemId_.clear();
        fieldSuggestCursorActive_ = false;
        if (doc_) {
            if (Rml::Element* pop = doc_->GetElementById("fieldSuggestPopup")) pop->SetClass("hidden", true);
        }
    }
    void openTypePickerModalForNode(const std::string& nid, const std::string& attrKey, const std::string& sec) {
        tpForModal_ = false;
        tpNodeId_ = nid;
        tpNodeAttr_ = attrKey;
        tpQuery_.clear();
        activeTpSec_ = sec.empty() ? "all" : (sec == "sfml" ? "hdr" : sec);
        if (auto* ov = doc_->GetElementById("typePickerOverlay")) {
            ov->SetClass("hidden", false);
            if (auto* inp = dynamic_cast<Rml::ElementFormControlInput*>(doc_->GetElementById("tpInput"))) {
                inp->SetValue("");
                inp->Focus();
            }
            setTypePickerSection(activeTpSec_);
        }
    }

    void closeTypePickerModal() {
        for (auto& l : tpListeners_) retiredSuggestListeners_.push_back(std::move(l));
        tpListeners_.clear();
        if (doc_) {
            if (Rml::Element* ov = doc_->GetElementById("typePickerOverlay")) ov->SetClass("hidden", true);
        }
    }

    void setTypePickerSection(const std::string& sec) {
        activeTpSec_ = sec;
        if (Rml::Element* bar = doc_->GetElementById("tpTabsBar")) {
            Rml::ElementList btns;
            bar->GetElementsByTagName(btns, "button");
            for (Rml::Element* b : btns) {
                std::string s = b->GetAttribute<Rml::String>("data-tpsec", "");
                b->SetClass("active", s == sec);
            }
        }
        renderTypePickerResults();
    }

    static std::string stripTypeDecorators(std::string raw) {
        std::string s = Rml::StringUtilities::StripWhitespace(raw);
        for (;;) {
            if (s.rfind("const ", 0) == 0) { s = Rml::StringUtilities::StripWhitespace(s.substr(6)); continue; }
            if (s.rfind("volatile ", 0) == 0) { s = Rml::StringUtilities::StripWhitespace(s.substr(9)); continue; }
            if (s.rfind("struct ", 0) == 0) { s = Rml::StringUtilities::StripWhitespace(s.substr(7)); continue; }
            if (s.rfind("class ", 0) == 0) { s = Rml::StringUtilities::StripWhitespace(s.substr(6)); continue; }
            break;
        }
        while (!s.empty() && (s.back() == '&' || s.back() == '*' || s.back() == ' ')) s.pop_back();
        return Rml::StringUtilities::StripWhitespace(s);
    }

    std::vector<TypePickerItem> buildTypePickerCatalog() const {
        std::vector<TypePickerItem> out = {
            {"int", "prim", "", "32-bit signed integer"},
            {"float", "prim", "", "32-bit floating point"},
            {"double", "prim", "", "64-bit floating point"},
            {"bool", "prim", "", "Boolean (true / false)"},
            {"char", "prim", "", "Single byte character"},
            {"size_t", "prim", "", "Unsigned size index"},
            {"std::string", "prim", "", "Standard C++ UTF-8 string"},
            {"void", "prim", "", "No return value"},
            {"array", "prim", "", "Fixed-size Flow++ array container"},
            {"vector", "prim", "", "Growable Flow++ vector container"},
            {"matrix", "prim", "", "2D numeric Flow++ matrix container"},
            {"std::vector<int>", "hdr", "", "STL dynamic int vector"},
            {"std::vector<float>", "hdr", "", "STL dynamic float vector"},
            {"std::vector<double>", "hdr", "", "STL dynamic double vector"},
            {"std::vector<std::string>", "hdr", "", "STL dynamic string vector"}
        };
        std::unordered_set<std::string> seen;
        for (const auto& it : out) seen.insert("t:" + it.value);

        if (const auto* m = activeModel()) {
            for (const auto& st : m->structs) {
                if (seen.insert("s:" + st.name).second) {
                    out.push_back({ st.name, "struct", "", "@struct (" + std::to_string(st.fields.size()) + " fields)" });
                    seen.insert("t:" + st.name);
                }
            }
            for (const auto& cn : m->codeNodes) {
                std::istringstream iss(cn.code);
                std::string ln;
                while (std::getline(iss, ln)) {
                    std::string tr = Rml::StringUtilities::StripWhitespace(ln);
                    for (const char* kw : { "struct ", "class ", "enum " }) {
                        if (tr.rfind(kw, 0) == 0) {
                            std::string rest = Rml::StringUtilities::StripWhitespace(tr.substr(std::strlen(kw)));
                            size_t end = rest.find_first_of(" \t:{;");
                            std::string cname = (end == std::string::npos) ? rest : rest.substr(0, end);
                            if (!cname.empty() && seen.insert("s:" + cname).second) {
                                out.push_back({ cname, "struct", "", "C++ class/struct in `" + cn.name + "`" });
                                seen.insert("t:" + cname);
                            }
                        }
                    }
                }
                std::vector<EditorSuggestItem> fnSug;
                std::unordered_set<std::string> fSeen;
                extractCppSignaturesFromCodeBlock(cn.code, cn.name, m->title, fnSug, fSeen);
                for (const auto& fs : fnSug) {
                    std::string cleanFn = fs.label;
                    size_t p = cleanFn.find('(');
                    if (p != std::string::npos) cleanFn = cleanFn.substr(0, p);
                    if (!cleanFn.empty() && cleanFn.front() == '!') cleanFn = cleanFn.substr(1);
                    if (!cleanFn.empty() && seen.insert("f:" + cleanFn).second) {
                        out.push_back({ "", "func", cleanFn, "Function in `" + cn.name + "`: " + fs.detail });
                    }
                }
            }
            for (const auto& sf : m->sFuncs) {
                if (!sf.name.empty() && seen.insert("f:" + sf.name).second) {
                    out.push_back({ sf.ret, "func", sf.name, "SmartFunc `" + sf.name + "` (" + sf.ret + ")" });
                }
            }
        }

        // Dynamically harvest types from active project/AST parsed headers (never hardcoded external libs)
        size_t hdrTypeLim = 0;
        for (const auto& hf : dm_.LA.ActiveHeaderFiles) {
            std::error_code ec;
            std::filesystem::path hp(hf);
            if (!std::filesystem::exists(hp, ec)) continue;
            std::ifstream ifs(hp);
            std::string ln;
            size_t lineCount = 0;
            while (std::getline(ifs, ln) && lineCount++ < 1500 && hdrTypeLim < 120) {
                std::string tr = Rml::StringUtilities::StripWhitespace(ln);
                for (const char* kw : { "struct ", "class ", "enum class ", "enum " }) {
                    if (tr.rfind(kw, 0) == 0 && tr.find(';') == std::string::npos) {
                        std::string rest = Rml::StringUtilities::StripWhitespace(tr.substr(std::strlen(kw)));
                        size_t end = rest.find_first_of(" \t:{;<");
                        std::string cname = (end == std::string::npos) ? rest : rest.substr(0, end);
                        if (!cname.empty() && cname[0] != '_' && seen.insert("t:" + cname).second) {
                            out.push_back({ cname, "hdr", "", "Header type in `" + hp.filename().string() + "`" });
                            ++hdrTypeLim;
                        }
                    }
                }
            }
        }

        size_t astLim = 0;
        for (const auto& fd : dm_.LA.ParsedFunctions) {
            if (fd.Name.empty() || fd.Name[0] == '_') continue;
            std::string rt = stripTypeDecorators(fd.Type);
            if (!rt.empty() && rt[0] != '_' && rt.find(' ') == std::string::npos && seen.insert("t:" + rt).second) {
                out.push_back({ rt, "hdr", "", "AST return type (`" + (fd.Header.empty() ? "C++" : fd.Header) + "`)" });
            }
            for (const auto& pr : fd.Parameter) {
                std::string pt = stripTypeDecorators(pr[0]);
                if (!pt.empty() && pt != "type" && pt[0] != '_' && pt.find(' ') == std::string::npos && seen.insert("t:" + pt).second) {
                    out.push_back({ pt, "hdr", "", "AST param type (`" + (fd.Header.empty() ? "C++" : fd.Header) + "`)" });
                }
            }
            if (astLim++ < 100 && seen.insert("f:" + fd.Name).second) {
                out.push_back({ fd.Type, "func", fd.Name, fd.Type + " • " + (fd.Header.empty() ? "C++" : fd.Header) });
            }
        }
        return out;
    }

    void renderTypePickerResults() {
        Rml::Element* listEl = doc_->GetElementById("tpResults");
        if (!listEl) return;
        for (auto& l : tpListeners_) retiredSuggestListeners_.push_back(std::move(l));
        tpListeners_.clear();

        const auto all = buildTypePickerCatalog();
        const std::string qLow = Rml::StringUtilities::ToLower(tpQuery_);
        tpFiltered_.clear();
        for (const auto& it : all) {
            if (activeTpSec_ != "all" && it.cat != activeTpSec_) continue;
            if (!qLow.empty()) {
                std::string hay = Rml::StringUtilities::ToLower(it.value + " " + it.insertKey1 + " " + it.detail);
                if (hay.find(qLow) == std::string::npos) continue;
            }
            tpFiltered_.push_back(it);
            if (tpFiltered_.size() >= 60) break;
        }
        std::ostringstream html;
        if (tpFiltered_.empty()) {
            html << "<div class=\"exp-item\">No matches. Click 'Use Custom Text' to apply `" << Rml::StringUtilities::EncodeRml(tpQuery_) << "`.</div>";
        } else {
            for (size_t i = 0; i < tpFiltered_.size(); ++i) {
                const auto& it = tpFiltered_[i];
                std::string title = it.insertKey1.empty() ? it.value : (it.insertKey1 + "()");
                html << "<div class=\"search-res-item\" data-tp-idx=\"" << i << "\">"
                     << "<div><span class=\"search-res-title\">" << Rml::StringUtilities::EncodeRml(title)
                     << "</span> <span class=\"search-res-sub\">[" << Rml::StringUtilities::EncodeRml(it.cat) << "]</span></div>"
                     << "</div>";
            }
        }
        listEl->SetInnerRML(html.str());
        Rml::ElementList rows;
        listEl->GetElementsByTagName(rows, "div");
        for (Rml::Element* row : rows) {
            std::string idxStr = row->GetAttribute<Rml::String>("data-tp-idx", "");
            if (idxStr.empty()) continue;
            size_t idx = std::stoul(idxStr);
            if (idx < tpFiltered_.size()) {
                auto picked = tpFiltered_[idx];
                auto l = std::make_unique<FlowLambdaListener>([this, picked](Rml::Event& ev) {
                    ev.StopPropagation();
                    acceptTypePickerValue(picked.value, picked.insertKey1);
                });
                row->AddEventListener(Rml::EventId::Click, l.get());
                tpListeners_.push_back(std::move(l));
            }
        }
    }

    void acceptTypePickerValue(const std::string& typeVal, const std::string& fnVal) {
        if (!tpNodeId_.empty()) {
            const std::string targetId = tpNodeId_;
            const std::string targetAttr = tpNodeAttr_.empty() ? "varType" : tpNodeAttr_;
            closeTypePickerModal();
            tpNodeId_.clear();
            tpNodeAttr_.clear();
            if (auto* m = activeModel()) {
                if (GraphNodeItem* n = m->findNode(targetId)) {
                    if (targetAttr == "fName") {
                        std::string pickedFn = !fnVal.empty() ? fnVal : typeVal;
                        if (!pickedFn.empty()) n->attrs["fName"] = pickedFn;
                        if (!typeVal.empty() && !fnVal.empty()) n->attrs["varType"] = typeVal;
                    } else {
                        if (!typeVal.empty()) n->attrs[targetAttr] = typeVal;
                        if (!fnVal.empty()) n->attrs["fName"] = fnVal;
                        if (n->kind == "UseStruct" && !typeVal.empty()) n->attrs["parentStruct"] = typeVal;
                    }
                    if (n->kind == "CreateVar" || n->kind == "GpuCreateVar") {
                        ensureVarSyncedToSpace(*m, n->attrs.count("space") ? n->attrs["space"] : "Global",
                            n->attrs.count("varName") ? n->attrs["varName"] : "",
                            n->attrs.count("varType") ? n->attrs["varType"] : "int",
                            n->attrs.count("val") ? n->attrs["val"] : "");
                        maybeAutoSpawnStructRef(*m, n->id);
                    }
                    FlowWorkshopModel::rebuildPinsForNode(*n);
                    refreshInspectedNodeSummary(*m, *n);
                    markActiveDirty();
                    if (m->selectedNodeId == n->id) populateInspector(n->id);
                }
            }
            return;
        }
        const char* typeElemId = tpForModal_ ? "neType" : "inspType";
        const char* keyElemId = tpForModal_ ? "neKey1" : "inspKey1";
        if (!typeVal.empty()) {
            if (auto* inp = dynamic_cast<Rml::ElementFormControlInput*>(doc_->GetElementById(typeElemId))) {
                inp->SetValue(typeVal);
            }
        }
        if (!fnVal.empty()) {
            if (auto* inp = dynamic_cast<Rml::ElementFormControlInput*>(doc_->GetElementById(keyElemId))) {
                inp->SetValue(fnVal);
            }
        }
        closeTypePickerModal();
        if (tpForModal_) {
            applyNodeEditorModalFieldsOnly();
        } else {
            applyInspectorEdits();
        }
    }

    void populateInspector(const std::string& nid) {
        auto* m = activeModel();
        Rml::Element* emptyMsg = doc_->GetElementById("inspEmptyMsg");
        Rml::Element* fields = doc_->GetElementById("inspFields");
        if (!m || nid.empty() || !m->findNode(nid)) {
            if (emptyMsg) emptyMsg->SetProperty(Rml::PropertyId::Display, Rml::Property(Rml::Style::Display::Block));
            if (fields) fields->SetProperty(Rml::PropertyId::Display, Rml::Property(Rml::Style::Display::None));
            return;
        }
        GraphNodeItem* n = m->findNode(nid);
        if (emptyMsg) emptyMsg->SetProperty(Rml::PropertyId::Display, Rml::Property(Rml::Style::Display::None));
        if (fields) fields->SetProperty(Rml::PropertyId::Display, Rml::Property(Rml::Style::Display::Block));

        if (Rml::Element* t = doc_->GetElementById("inspTitle")) t->SetInnerRML(Rml::StringUtilities::EncodeRml(n->id + " : " + n->kind));

        auto setInput = [&](const char* eid, const std::string& v) {
            if (auto* inp = dynamic_cast<Rml::ElementFormControlInput*>(doc_->GetElementById(eid))) inp->SetValue(v);
        };
        std::string vtype = n->attrs.count("varType") ? n->attrs["varType"] : (!n->retType.empty() ? n->retType : "");
        std::string key1 = n->attrs.count("varName") ? n->attrs["varName"]
            : (n->attrs.count("fName") ? n->attrs["fName"]
            : (n->attrs.count("name") ? n->attrs["name"] : ""));
        std::string val = n->attrs.count("fieldsSpec") ? n->attrs["fieldsSpec"]
            : (n->attrs.count("val") ? n->attrs["val"] : (n->attrs.count("args") ? n->attrs["args"] : ""));
        std::string sp = n->attrs.count("space") ? n->attrs["space"] : n->dim;
        setInput("inspType", vtype);
        setInput("inspKey1", key1);
        setInput("inspVal", val);
        setInput("inspSpace", sp);

        if (Rml::Element* mp = doc_->GetElementById("inspMemberPreview")) {
            if (n->kind == "InspectedValue" || n->kind == "InspectedFunc" || n->kind == "Struct" || n->kind == "StructInit") {
                refreshInspectedNodeSummary(*m, *n);
                std::string raw = n->attrs.count("inspectedSummary") ? n->attrs["inspectedSummary"] : "";
                std::string enc = Rml::StringUtilities::Replace(Rml::StringUtilities::EncodeRml(raw), "\n", "<br/>");
                mp->SetInnerRML(enc);
                mp->SetClass("hidden", false);
            } else {
                mp->SetClass("hidden", true);
            }
        }

        std::string codeBody;
        if (n->kind == "InlineCode" && m->inlines.count(n->id)) codeBody = m->inlines[n->id].code;
        else if (n->kind == "CodeNode") {
            for (const auto& c : m->codeNodes) if (c.name == key1) { codeBody = c.code; break; }
        } else if (n->kind == "FuncInit") {
            for (const auto& s : m->sFuncs) if (s.name == key1) { codeBody = s.code; break; }
        }
        if (auto* ta = dynamic_cast<Rml::ElementFormControlTextArea*>(doc_->GetElementById("inspCode"))) {
            ta->SetValue(codeBody);
        }
    }

    static void applyFieldsToNode(FlowWorkshopModel& m, GraphNodeItem& n, const std::string& k1,
        const std::string& v1, const std::string& sp, const std::string& codeBody)
    {
        if (n.kind == "CreateVar" || n.kind == "UseVar" || n.kind == "GpuCreateVar" || n.kind == "GpuUseVar" ||
            n.kind == "CreateArray" || n.kind == "CreateVector" || n.kind == "CreateMatrix" || n.kind == "GpuBuffer") {
            n.attrs["varName"] = k1;
            n.attrs["val"] = v1;
            n.attrs["space"] = sp;
            if (n.kind == "CreateVar" || n.kind == "GpuCreateVar") {
                ensureVarSyncedToSpace(m, sp, k1, n.attrs.count("varType") ? n.attrs["varType"] : "int", v1);
            }
        } else if (n.kind == "Struct" || n.kind == "StructInit") {
            n.attrs["name"] = k1;
            n.attrs["fieldsSpec"] = v1;
            syncStructNodeToModel(m, n);
        } else if (n.kind == "UseStruct") {
            n.attrs["varName"] = k1;
            n.attrs["space"] = sp;
            if (n.attrs.count("varType")) n.attrs["parentStruct"] = n.attrs["varType"];
        } else if (n.kind == "InspectedValue") {
            n.attrs["varName"] = k1;
            n.attrs["val"] = v1;
            n.attrs["space"] = sp;
        } else if (n.kind == "InspectedFunc") {
            n.attrs["fName"] = k1;
            n.attrs["args"] = v1;
            n.attrs["space"] = sp;
        } else if (n.kind == "CallFunc" || n.kind == "FunctionCall") {
            n.attrs["fName"] = k1;
            n.attrs["args"] = v1;
            n.attrs["space"] = sp;
        } else if (n.kind == "CodeNode") {
            std::string oldName = n.attrs["name"];
            n.attrs["name"] = k1;
            bool updated = false;
            for (auto& c : m.codeNodes) {
                if (c.name == oldName || c.name == k1) { c.name = k1; c.code = codeBody; updated = true; break; }
            }
            if (!updated && !k1.empty()) m.codeNodes.push_back({ k1, m.globalScope, "", n.dim, codeBody });
        } else if (n.kind == "FuncInit") {
            std::string oldFn = n.attrs["fName"];
            n.attrs["fName"] = k1;
            bool updated = false;
            for (auto& s : m.sFuncs) {
                if (s.name == oldFn || s.name == k1) { s.name = k1; s.code = codeBody; updated = true; break; }
            }
            if (!updated && !k1.empty()) m.sFuncs.push_back({ k1, "", "void", m.globalScope, "", "", "", n.dim, codeBody });
        } else if (n.kind == "InlineCode") {
            m.inlines[n.id].space = sp;
            m.inlines[n.id].code = codeBody;
        }
    }

    void applyInspectorEdits() {
        auto* m = activeModel();
        if (!m || m->selectedNodeId.empty()) return;
        GraphNodeItem* n = m->findNode(m->selectedNodeId);
        if (!n) return;

        auto getInput = [&](const char* eid) -> std::string {
            if (auto* inp = dynamic_cast<Rml::ElementFormControlInput*>(doc_->GetElementById(eid))) return inp->GetValue();
            return "";
        };
        std::string t1 = getInput("inspType");
        std::string k1 = getInput("inspKey1");
        std::string v1 = getInput("inspVal");
        std::string sp = getInput("inspSpace");
        std::string codeBody;
        if (auto* ta = dynamic_cast<Rml::ElementFormControlTextArea*>(doc_->GetElementById("inspCode"))) {
            codeBody = ta->GetValue();
        }

        if (!t1.empty()) {
            if (n->kind == "FuncInit" || n->kind == "CallFunc" || n->kind == "FunctionCall") n->retType = t1;
            n->attrs["varType"] = t1;
        } else if (n->kind == "InspectedValue" || n->kind == "InspectedFunc") {
            n->attrs["varType"] = "";
        }
        applyFieldsToNode(*m, *n, k1, v1, sp, codeBody);
        FlowWorkshopModel::rebuildPinsForNode(*n);
        if (n->kind == "CreateVar" || n->kind == "GpuCreateVar") {
            maybeAutoSpawnStructRef(*m, n->id);
        }
        refreshInspectedNodeSummary(*m, *n);
        markActiveDirty();
        populateInspector(n->id);
    }

    void ensureCodeNodesCompiledCached(FlowWorkshopModel& m, bool forceAll) {
        for (const auto& cn : m.codeNodes) {
            const std::string cacheId = m.dir + "|" + m.dimension + "|" + cn.name;
            const size_t h = std::hash<std::string>{}(std::to_string(cn.scope) + "|" + cn.priority + "|" + cn.code);
            auto it = compiledCodeNodeHashes_.find(cacheId);
            if (!forceAll && it != compiledCodeNodeHashes_.end() && it->second == h) {
                for (auto& nd : m.nodes) {
                    if (nd.kind == "CodeNode" && nd.attrs.count("name") && nd.attrs["name"] == cn.name) {
                        nd.isCompiled = true;
                        nd.hasError = false;
                        if (nd.lastExecMs < 0.0) nd.lastExecMs = 0.01;
                    }
                }
                continue;
            }
            const auto ct0 = std::chrono::steady_clock::now();
            std::string resp;
            std::string q = "Call=cNode&Cmd=compile&Name=" + urlEncodeQuery(cn.name) +
                            "&Scope=" + std::to_string(cn.scope) +
                            "&Priority=" + urlEncodeQuery(cn.priority) +
                            "&Code=" + urlEncodeQuery(cn.code);
            dm_.Manage(q, resp);
            const double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - ct0).count();
            const bool ok = (resp.find("\"ok\":true") != std::string::npos);
            if (ok) compiledCodeNodeHashes_[cacheId] = h;
            for (auto& nd : m.nodes) {
                if (nd.kind == "CodeNode" && nd.attrs.count("name") && nd.attrs["name"] == cn.name) {
                    nd.lastExecMs = ms;
                    nd.isCompiled = ok;
                    nd.hasError = !ok;
                    nd.execOutput = ok ? "JIT Compiled OK" : resp;
                }
            }
        }
    }

    void bindInlineCanvasEditor() {
        if (!doc_) return;
        if (Rml::Element* el = doc_->GetElementById("inlineCanvasCode")) {
            auto lCommit = std::make_unique<FlowLambdaListener>([this](Rml::Event& /*ev*/) {
                commitInlineCanvasEditor();
            });
            el->AddEventListener(Rml::EventId::Keyup, lCommit.get());
            el->AddEventListener(Rml::EventId::Change, lCommit.get());
            listeners_.push_back(std::move(lCommit));

            auto lKey = std::make_unique<FlowLambdaListener>([this](Rml::Event& ev) {
                const int key = ev.GetParameter<int>("key_identifier", 0);
                if (key == Rml::Input::KI_ESCAPE) {
                    closeInlineCanvasEditor();
                    ev.StopPropagation();
                }
            });
            el->AddEventListener(Rml::EventId::Keydown, lKey.get());
            listeners_.push_back(std::move(lKey));
        }
    }

    void openInlineCanvasEditor(const std::string& nid) {
        auto* m = activeModel();
        if (!m || !doc_ || !canvasEl_) return;
        GraphNodeItem* n = m->findNode(nid);
        if (!n || n->isMinimized) return;

        std::string key1 = n->attrs.count("name") ? n->attrs["name"] : (n->attrs.count("fName") ? n->attrs["fName"] : "");
        std::string body;
        if (n->kind == "InlineCode" && m->inlines.count(n->id)) {
            body = m->inlines[n->id].code;
        } else if (n->kind == "CodeNode") {
            for (const auto& c : m->codeNodes) if (c.name == key1) { body = c.code; break; }
        } else if (n->kind == "FuncInit") {
            for (const auto& s : m->sFuncs) if (s.name == key1) { body = s.code; break; }
        } else {
            return;
        }

        inlineEditNodeId_ = nid;
        canvasEl_->SetActiveInlineEditNodeId(nid);
        if (auto* ta = dynamic_cast<Rml::ElementFormControlTextArea*>(doc_->GetElementById("inlineCanvasCode"))) {
            ta->SetValue(body);
            ta->SetClass("hidden", false);
            syncInlineCanvasEditorPos();
            ta->Focus();
        }
    }

    void bindInlineNodeField() {
        if (!doc_) return;
        if (Rml::Element* el = doc_->GetElementById("inlineNodeField")) {
            auto lCommit = std::make_unique<FlowLambdaListener>([this](Rml::Event& ev) {
                commitInlineNodeField(false);
                if (ev.GetId() == Rml::EventId::Keyup) {
                    const int key = ev.GetParameter<int>("key_identifier", 0);
                    if (key != Rml::Input::KI_DOWN && key != Rml::Input::KI_UP &&
                        key != Rml::Input::KI_ESCAPE && key != Rml::Input::KI_RETURN && key != Rml::Input::KI_TAB) {
                        if (fieldSuggestSourceElemId_ == "inlineNodeField" && isFieldSuggestOpen()) {
                            fieldSuggestTypedFilter_ = true;
                            fieldSuggestSelectedIdx_ = 0;
                            fieldSuggestCursorActive_ = false;
                            renderFieldSuggestPopup();
                        }
                    }
                }
            });
            el->AddEventListener(Rml::EventId::Keyup, lCommit.get());
            el->AddEventListener(Rml::EventId::Change, lCommit.get());
            listeners_.push_back(std::move(lCommit));

            auto lKey = std::make_unique<FlowLambdaListener>([this](Rml::Event& ev) {
                const int key = ev.GetParameter<int>("key_identifier", 0);
                const int mods = ev.GetParameter<int>("modifiers", 0);
                if (key == Rml::Input::KI_DOWN && fieldSuggestSourceElemId_ == "inlineNodeField" && isFieldSuggestOpen() && !fieldSuggestFiltered_.empty()) {
                    fieldSuggestSelectedIdx_ = fieldSuggestCursorActive_ ? ((fieldSuggestSelectedIdx_ + 1) % fieldSuggestFiltered_.size()) : 0;
                    fieldSuggestCursorActive_ = true;
                    renderFieldSuggestPopup();
                    ev.StopPropagation();
                } else if (key == Rml::Input::KI_UP && fieldSuggestSourceElemId_ == "inlineNodeField" && isFieldSuggestOpen() && !fieldSuggestFiltered_.empty()) {
                    fieldSuggestSelectedIdx_ = fieldSuggestCursorActive_
                        ? ((fieldSuggestSelectedIdx_ + fieldSuggestFiltered_.size() - 1) % fieldSuggestFiltered_.size())
                        : (fieldSuggestFiltered_.size() - 1);
                    fieldSuggestCursorActive_ = true;
                    renderFieldSuggestPopup();
                    ev.StopPropagation();
                } else if (key == Rml::Input::KI_ESCAPE) {
                    closeInlineNodeField(false);
                    ev.StopPropagation();
                } else if (key == Rml::Input::KI_RETURN) {
                    if (fieldSuggestSourceElemId_ == "inlineNodeField" && isFieldSuggestOpen() && fieldSuggestCursorActive_ && !fieldSuggestFiltered_.empty()) {
                        applyFieldSuggestion(fieldSuggestSelectedIdx_);
                    } else {
                        closeInlineNodeField(true);
                    }
                    ev.StopPropagation();
                } else if (key == Rml::Input::KI_TAB) {
                    advanceInlineNodeField();
                    ev.StopPropagation();
                } else if (key == Rml::Input::KI_SPACE && (mods & Rml::Input::KM_CTRL) != 0) {
                    const std::string nid = inlineFieldNodeId_;
                    const std::string fk = inlineFieldKey_;
                    std::string sec = "all";
                    if (auto* m = activeModel()) {
                        if (auto* nd = m->findNode(nid)) {
                            for (const auto& sp : FlowWorkshopModel::getNodeFieldSpecs(*nd)) {
                                if (sp.attrKey == fk && sp.hasTypeSearch) {
                                    sec = sp.searchSection;
                                    closeInlineNodeField(false);
                                    openTypePickerModalForNode(nid, fk, sec);
                                    ev.StopPropagation();
                                    return;
                                }
                            }
                        }
                    }
                }
            });
            el->AddEventListener(Rml::EventId::Keydown, lKey.get());
            listeners_.push_back(std::move(lKey));
        }
    }

    void openInlineNodeField(const std::string& nid, const std::string& attrKey) {
        auto* m = activeModel();
        if (!m || !doc_ || !canvasEl_) return;
        GraphNodeItem* n = m->findNode(nid);
        if (!n || n->isMinimized) return;

        inlineFieldNodeId_ = nid;
        inlineFieldKey_ = attrKey;
        canvasEl_->SetActiveInlineField(nid, attrKey);
        if (auto* inp = dynamic_cast<Rml::ElementFormControlInput*>(doc_->GetElementById("inlineNodeField"))) {
            const std::string curVal = n->attrs.count(attrKey) ? n->attrs[attrKey] : "";
            inp->SetValue(curVal);
            inp->SetClass("hidden", false);
            syncInlineFieldPos();
            inp->Focus();
            inp->SetSelectionRange(static_cast<int>(curVal.size()), static_cast<int>(curVal.size()));
            pendingCursorEndElemId_ = "inlineNodeField";
            pendingCursorEndTicks_ = 2;
            openFieldSuggestPopup("inlineNodeField", nid, attrKey, inp);
        }
    }

    void advanceInlineNodeField() {
        const std::string nid = inlineFieldNodeId_;
        const std::string curKey = inlineFieldKey_;
        closeInlineNodeField(true);
        auto* m = activeModel();
        if (!m) return;
        GraphNodeItem* n = m->findNode(nid);
        if (!n) return;
        const auto specs = FlowWorkshopModel::getNodeFieldSpecs(*n);
        for (size_t i = 0; i < specs.size(); ++i) {
            if (specs[i].attrKey == curKey && i + 1 < specs.size()) {
                openInlineNodeField(nid, specs[i + 1].attrKey);
                return;
            }
        }
    }

    void commitInlineNodeField(bool finalize) {
        if (inlineFieldNodeId_.empty() || inlineFieldKey_.empty() || !doc_) return;
        auto* m = activeModel();
        if (!m) return;
        GraphNodeItem* n = m->findNode(inlineFieldNodeId_);
        if (!n) return;
        auto* inp = dynamic_cast<Rml::ElementFormControlInput*>(doc_->GetElementById("inlineNodeField"));
        if (!inp) return;
        const std::string val = inp->GetValue();
        bool changed = false;
        if (!n->attrs.count(inlineFieldKey_) || n->attrs[inlineFieldKey_] != val) {
            n->attrs[inlineFieldKey_] = val;
            changed = true;
        }
        if (n->kind == "Struct" || n->kind == "StructInit") {
            syncStructNodeToModel(*m, *n);
        }
        if (n->kind == "UseStruct" && inlineFieldKey_ == "varType") {
            n->attrs["parentStruct"] = val;
        }
        if (n->kind == "CreateVar" || n->kind == "GpuCreateVar") {
            ensureVarSyncedToSpace(*m, n->attrs.count("space") ? n->attrs["space"] : "Global",
                n->attrs.count("varName") ? n->attrs["varName"] : "",
                n->attrs.count("varType") ? n->attrs["varType"] : "int",
                n->attrs.count("val") ? n->attrs["val"] : "");
            if (finalize && inlineFieldKey_ == "varType") {
                maybeAutoSpawnStructRef(*m, n->id);
            }
        }
        if (changed || finalize) {
            FlowWorkshopModel::rebuildPinsForNode(*n);
            refreshInspectedNodeSummary(*m, *n);
            markActiveDirty();
            if (m->selectedNodeId == n->id) populateInspector(n->id);
        }
    }

    void closeInlineNodeField(bool finalize = true) {
        if (fieldSuggestSourceElemId_ == "inlineNodeField") closeFieldSuggestPopup();
        if (inlineFieldNodeId_.empty() && (!canvasEl_ || canvasEl_->GetActiveInlineFieldNodeId().empty())) return;
        commitInlineNodeField(finalize);
        inlineFieldNodeId_.clear();
        inlineFieldKey_.clear();
        if (canvasEl_) canvasEl_->SetActiveInlineField("", "");
        if (doc_) {
            if (Rml::Element* el = doc_->GetElementById("inlineNodeField")) {
                el->SetClass("hidden", true);
            }
        }
    }

    void syncInlineFieldPos() {
        if (inlineFieldNodeId_.empty() || inlineFieldKey_.empty() || !doc_ || !canvasEl_) return;
        Rml::Element* el = doc_->GetElementById("inlineNodeField");
        if (!el) return;
        float lx = 0, ly = 0, lw = 0, lh = 0;
        if (!canvasEl_->GetFieldBoxLocalRect(inlineFieldNodeId_, inlineFieldKey_, lx, ly, lw, lh)) {
            closeInlineNodeField(false);
            return;
        }
        el->SetProperty("left", std::to_string(static_cast<int>(std::round(lx))) + "px");
        el->SetProperty("top", std::to_string(static_cast<int>(std::round(ly))) + "px");
        el->SetProperty("width", std::to_string(static_cast<int>(std::round(lw))) + "px");
        el->SetProperty("height", std::to_string(static_cast<int>(std::round(lh))) + "px");
        if (fieldSuggestSourceElemId_ == "inlineNodeField" && isFieldSuggestOpen()) {
            positionFieldSuggestPopup(el);
        }
    }

    void closeInlineCanvasEditor() {
        closeInlineNodeField(true);
        if (inlineEditNodeId_.empty() && (!canvasEl_ || canvasEl_->GetActiveInlineEditNodeId().empty())) return;
        commitInlineCanvasEditor();
        inlineEditNodeId_.clear();
        if (canvasEl_) canvasEl_->SetActiveInlineEditNodeId("");
        if (doc_) {
            if (Rml::Element* el = doc_->GetElementById("inlineCanvasCode")) {
                el->SetClass("hidden", true);
            }
        }
    }

    void commitInlineCanvasEditor() {
        if (inlineEditNodeId_.empty() || !doc_) return;
        auto* m = activeModel();
        if (!m) return;
        GraphNodeItem* n = m->findNode(inlineEditNodeId_);
        if (!n) return;
        auto* ta = dynamic_cast<Rml::ElementFormControlTextArea*>(doc_->GetElementById("inlineCanvasCode"));
        if (!ta) return;
        const std::string body = ta->GetValue();
        std::string key1 = n->attrs.count("name") ? n->attrs["name"] : (n->attrs.count("fName") ? n->attrs["fName"] : "");
        std::string sp = n->attrs.count("space") ? n->attrs["space"] : "Global";
        bool changed = false;
        if (n->kind == "InlineCode") {
            if (m->inlines[n->id].code != body) {
                m->inlines[n->id].space = sp;
                m->inlines[n->id].code = body;
                changed = true;
            }
        } else if (n->kind == "CodeNode") {
            for (auto& c : m->codeNodes) {
                if (c.name == key1) {
                    if (c.code != body) { c.code = body; changed = true; }
                    break;
                }
            }
        } else if (n->kind == "FuncInit") {
            for (auto& s : m->sFuncs) {
                if (s.name == key1) {
                    if (s.code != body) { s.code = body; changed = true; }
                    break;
                }
            }
        }
        if (changed) {
            markActiveDirty();
            if (auto* inspTa = dynamic_cast<Rml::ElementFormControlTextArea*>(doc_->GetElementById("inspCode"))) {
                if (m->selectedNodeId == n->id) inspTa->SetValue(body);
            }
        }
    }

    void syncInlineCanvasEditorPos() {
        syncInlineFieldPos();
        if (inlineEditNodeId_.empty() || !doc_ || !canvasEl_) return;
        Rml::Element* el = doc_->GetElementById("inlineCanvasCode");
        if (!el) return;
        float lx = 0, ly = 0, lw = 0, lh = 0;
        if (!canvasEl_->GetCodeBoxLocalRect(inlineEditNodeId_, lx, ly, lw, lh)) {
            closeInlineCanvasEditor();
            return;
        }
        el->SetProperty("left", std::to_string(static_cast<int>(std::round(lx))) + "px");
        el->SetProperty("top", std::to_string(static_cast<int>(std::round(ly))) + "px");
        el->SetProperty("width", std::to_string(static_cast<int>(std::round(lw))) + "px");
        el->SetProperty("height", std::to_string(static_cast<int>(std::round(lh))) + "px");
        if (fieldSuggestSourceElemId_ == "inlineNodeField" && isFieldSuggestOpen()) {
            positionFieldSuggestPopup(el);
        }
    }

    std::string buildAiPromptForActive() const {
        const auto* m = activeModel();
        if (!m) return "No active workshop loaded.";
        std::ostringstream ss;
        ss << "You are writing C++20/OpenCL code & graph logic for a Flow++ project.\n"
           << "Workshop Dir: " << m->dir << " (dimension: " << m->dimension << ", scope: " << m->globalScope << ")\n"
           << "Live Sync Rule: Put `update` on line 1 of any modified .flow file; Flow++ reloads & resets it to `updated`.\n"
           << "CLI Shortcuts: flow ctx | flow vr | flow apply \"<code>\" | flow build from here to end | flow build laststop to end\n"
           << "Explicit CLI : Flow++.exe --validate \"" << m->dir << "\" --json && Flow++.exe --run \"" << m->dir << "\" --no-pause --json\n\n"
           << "Existing State:\n- Spaces:";
        for (const auto& sp : m->spaces) {
            ss << " " << sp.name << "(" << sp.vars.size() << " vars)";
        }
        ss << "\n- Structs:";
        for (const auto& st : m->structs) ss << " " << st.name;
        ss << "\n- CodeNodes:";
        for (const auto& cn : m->codeNodes) ss << " " << cn.name;
        ss << "\n- Nodes (" << m->nodes.size() << "):";
        for (size_t i = 0; i < m->nodes.size() && i < 20; ++i) {
            ss << " " << m->nodes[i].id << ":" << m->nodes[i].kind;
        }
        ss << "\n\nRespond EITHER with:\n"
           << "1) Plain C++ structs/functions or statements (I will auto-wrap into CodeNode / InlineCode wired before End), OR\n"
           << "2) Flow++ DSL lines (@struct / @space / @code / @inline / @node / @wires). Keep flow clean & prefer @space over var-node spam.\n\n"
           << "Task: <describe what you want added>";
        return ss.str();
    }

    void writeProjectAiGuideFile(const std::filesystem::path& projRoot) const {
        std::ostringstream ss;
        ss << "# FLOW++ AI AUTHORING GUIDE\n\n"
           << "1. **Fast CMD Shortcuts (`flow ...`)** *(git/cmake style — auto-resolves active workshop)*:\n"
           << "   - `flow h` — Toolchain health JSON\n"
           << "   - `flow ctx [dir]` — Dump active `.flow` context\n"
           << "   - `flow v` / `flow check` — Validate workshop\n"
           << "   - `flow b` / `flow build` — Compile `-O3` EXE\n"
           << "   - `flow r` / `flow run` — Compile & run (`--no-pause`)\n"
           << "   - `flow vr` — Validate + run in 1 command\n"
           << "   - `flow build from here to end` / `flow build laststop to end` — Build/resume partial node range to `End`\n"
           << "   - `flow run from here to end` / `flow run laststop to end` — Run/resume partial node range to `End`\n"
           << "   - `flow apply \"<code>\"` or `flow apply @patch.flow` — Apply C++ or `.flow`, set `update`, & validate\n"
           << "2. **Edit `.flow` files safely**: Write `definitions.flow`, `graph.flow`, `layout.flow`, and place `update` on line 1 when done so the open IDE hot-reloads cleanly.\n"
           << "3. **Best Practice**: Put reusable structs/classes/helpers in `@code` blocks, store persistent state in `@space Global` / `@space LocalSpace` (`@var`), and keep graph `@node`s topological (`Start -> ... -> End`).\n";
        flow_ws::writeTextFile(projRoot / "FLOWPP_AI_GUIDE.md", ss.str());
        std::ostringstream cmd;
        cmd << "@echo off\r\n\"" << flow_paths::getExecutablePath().string() << "\" %*\r\n";
        flow_ws::writeTextFile(projRoot / "flow.cmd", cmd.str());
    }

    void openAiHelperModal() {
        if (!doc_) return;
        if (auto* ov = doc_->GetElementById("aiHelperOverlay")) {
            ov->SetClass("hidden", false);
            if (auto* pTa = dynamic_cast<Rml::ElementFormControlTextArea*>(doc_->GetElementById("aiPromptPreview"))) {
                pTa->SetValue(buildAiPromptForActive());
            }
            if (auto* cTa = dynamic_cast<Rml::ElementFormControlTextArea*>(doc_->GetElementById("aiPasteCode"))) {
                cTa->Focus();
            }
        }
    }

    void closeAiHelperModal() {
        if (!doc_) return;
        if (Rml::Element* ov = doc_->GetElementById("aiHelperOverlay")) {
            ov->SetClass("hidden", true);
        }
    }

    void copyAiPromptToClipboard() {
        std::string txt = buildAiPromptForActive();
        if (auto* pTa = dynamic_cast<Rml::ElementFormControlTextArea*>(doc_->GetElementById("aiPromptPreview"))) {
            if (!pTa->GetValue().empty()) txt = pTa->GetValue();
        }
        if (auto* sys = Rml::GetSystemInterface()) {
            sys->SetClipboardText(txt);
        }
        logToolchain("[AI Helper] Copied tailored workshop AI prompt to clipboard.", false);
    }

    void exportProjectAiGuide() {
        const auto* m = activeModel();
        std::filesystem::path root = resolveActiveSpaceRoot().parent_path();
        if (m && root.empty()) root = std::filesystem::path(m->dir);
        writeProjectAiGuideFile(root);
        logToolchain("[AI Helper] Wrote `" + (root / "FLOWPP_AI_GUIDE.md").generic_string() + "`.", false);
    }

    void applyAiPastedInput() {
        auto* m = activeModel();
        if (!m || !doc_) return;
        auto* ta = dynamic_cast<Rml::ElementFormControlTextArea*>(doc_->GetElementById("aiPasteCode"));
        if (!ta) return;
        std::string raw = Rml::StringUtilities::StripWhitespace(ta->GetValue());
        if (raw.empty()) return;

        // Strip optional ```cpp / ``` markdown fences
        if (raw.rfind("```", 0) == 0) {
            size_t nl = raw.find('\n');
            if (nl != std::string::npos) raw = raw.substr(nl + 1);
            size_t endFence = raw.rfind("```");
            if (endFence != std::string::npos) raw = raw.substr(0, endFence);
            raw = Rml::StringUtilities::StripWhitespace(raw);
        }
        if (raw.empty()) return;

        const bool hasFlowDirectives = (raw.find("@node ") != std::string::npos || raw.find("@code ") != std::string::npos ||
            raw.find("@struct ") != std::string::npos || raw.find("@inline ") != std::string::npos ||
            raw.find("@space ") != std::string::npos || raw.find("@wires") != std::string::npos);

        if (hasFlowDirectives) {
            std::string curDefs, curGraph, curLayout;
            m->serializeToFlowStrings(curDefs, curGraph, curLayout);
            std::string mergedDefs = curDefs + "\n" + raw;
            std::string mergedGraph = curGraph;
            if (raw.find("@node ") != std::string::npos || raw.find("@wires") != std::string::npos) {
                mergedGraph = curGraph + "\n" + raw;
            }
            m->loadFromFlowStrings(mergedDefs, mergedGraph, curLayout, m->dimension);
            for (auto& nd : m->nodes) {
                if (nd.kind == "Struct" || nd.kind == "StructInit") syncStructNodeFromModel(*m, nd);
                refreshInspectedNodeSummary(*m, nd);
            }
            m->autoLayoutNodes();
            saveActiveWorkshop();
            closeAiHelperModal();
            logToolchain("[AI Helper] Merged .flow snippets into `" + m->title + "` and saved.", false);
            return;
        }

        // Smart raw C++ mode: struct/class/function definitions -> CodeNode; statements -> wired InlineCode before End
        const bool looksLikeDecl = (raw.find("struct ") != std::string::npos || raw.find("class ") != std::string::npos ||
            (raw.find('{') != std::string::npos && raw.find(')') != std::string::npos && raw.find("for") != 0 && raw.find("if") != 0));
        if (looksLikeDecl) {
            GraphNodeItem cn;
            cn.id = m->generateUniqueNodeId("codenode");
            cn.kind = "CodeNode";
            cn.dim = m->dimension;
            const std::string modName = "AI_" + cn.id;
            cn.attrs["name"] = modName;
            FlowWorkshopModel::rebuildPinsForNode(cn);
            m->codeNodes.push_back({ modName, m->globalScope, "", m->dimension, raw });
            m->nodes.push_back(cn);
            m->selectedNodeId = cn.id;
            m->autoLayoutNodes();
            saveActiveWorkshop();
            populateInspector(cn.id);
            closeAiHelperModal();
            logToolchain("[AI Helper] Added CodeNode `" + modName + "` from pasted C++.", false);
        } else {
            GraphNodeItem inl;
            inl.id = m->generateUniqueNodeId("inlinecode");
            inl.kind = "InlineCode";
            inl.dim = m->dimension;
            FlowWorkshopModel::rebuildPinsForNode(inl);
            m->inlines[inl.id] = { inl.id, "Global", m->globalScope, "void", "", "", m->dimension, raw };

            // Splice directly before End (or append after Start) if possible
            std::string endId;
            for (const auto& nd : m->nodes) if (nd.kind == "End") { endId = nd.id; break; }
            if (!endId.empty()) {
                for (auto& w : m->wires) {
                    if (w.isSignal && w.dstNode == endId) {
                        std::string prevEndDst = w.dstNode;
                        std::string prevEndPin = w.dstPin;
                        w.dstNode = inl.id;
                        w.dstPin = "exec_in";
                        m->wires.push_back({ inl.id, "exec_out", prevEndDst, prevEndPin, true });
                        break;
                    }
                }
            }
            m->nodes.push_back(inl);
            m->selectedNodeId = inl.id;
            m->autoLayoutNodes();
            saveActiveWorkshop();
            populateInspector(inl.id);
            closeAiHelperModal();
            logToolchain("[AI Helper] Added & wired InlineCode `" + inl.id + "` before End.", false);
        }
    }

    void closeNodeById(const std::string& target) {
        auto* m = activeModel();
        if (!m || target.empty()) return;
        if (inlineEditNodeId_ == target) closeInlineCanvasEditor();
        if (inlineFieldNodeId_ == target) closeInlineNodeField(false);
        if (editingModalNodeId_ == target) closeNodeEditorModal();
        m->nodes.erase(std::remove_if(m->nodes.begin(), m->nodes.end(), [&](const GraphNodeItem& x) { return x.id == target; }), m->nodes.end());
        m->wires.erase(std::remove_if(m->wires.begin(), m->wires.end(), [&](const GraphWireItem& w) { return w.srcNode == target || w.dstNode == target; }), m->wires.end());
        if (m->selectedNodeId == target) {
            m->selectedNodeId.clear();
            populateInspector("");
        }
        markActiveDirty();
    }

    void deleteSelectedNode() {
        auto* m = activeModel();
        if (!m) return;
        if (!m->selectedNodeId.empty()) {
            closeNodeById(m->selectedNodeId);
        } else if (m->selectedWireIdx >= 0 && m->selectedWireIdx < static_cast<int>(m->wires.size())) {
            m->wires.erase(m->wires.begin() + m->selectedWireIdx);
            m->selectedWireIdx = -1;
            markActiveDirty();
        }
    }
};

} // namespace flow_rml
