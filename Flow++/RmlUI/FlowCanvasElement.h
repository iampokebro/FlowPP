#pragma once

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <functional>
#include <limits>
#include <sstream>
#include <string>
#include <vector>

#include <RmlUi/Core/Core.h>
#include <RmlUi/Core/Element.h>
#include <RmlUi/Core/ElementInstancer.h>
#include <RmlUi/Core/Event.h>
#include <RmlUi/Core/FontEngineInterface.h>
#include <RmlUi/Core/Geometry.h>
#include <RmlUi/Core/ID.h>
#include <RmlUi/Core/Mesh.h>
#include <RmlUi/Core/MeshUtilities.h>
#include <RmlUi/Core/PropertyIdSet.h>
#include <RmlUi/Core/RenderManager.h>
#include <RmlUi/Core/TextShapingContext.h>

#include "FlowGraphModel.h"

namespace flow_rml {

inline Rml::ColourbPremultiplied rgbaPremul(uint8_t r, uint8_t g, uint8_t b, uint8_t a = 255) {
    if (a == 255) return Rml::ColourbPremultiplied(r, g, b, 255);
    if (a == 0) return Rml::ColourbPremultiplied(0, 0, 0, 0);
    return Rml::ColourbPremultiplied(
        static_cast<uint8_t>((static_cast<uint16_t>(r) * a) / 255),
        static_cast<uint8_t>((static_cast<uint16_t>(g) * a) / 255),
        static_cast<uint8_t>((static_cast<uint16_t>(b) * a) / 255),
        a
    );
}

struct CanvasPinHit {
    std::string nodeId;
    std::string pinName;
    bool isOut = false;
    bool isSignal = false;
};

class FlowCanvasElement final : public Rml::Element {
public:
    explicit FlowCanvasElement(const Rml::String& tag) : Rml::Element(tag) {
        SetProperty(Rml::PropertyId::OverflowX, Rml::Property(Rml::Style::Overflow::Hidden));
        SetProperty(Rml::PropertyId::OverflowY, Rml::Property(Rml::Style::Overflow::Hidden));
        SetProperty(Rml::PropertyId::Cursor, Rml::Property("arrow", Rml::Unit::STRING));
    }

    void BindModel(FlowWorkshopModel* model) {
        model_ = model;
        isPanning_ = false;
        draggingNode_ = false;
        draggingWire_ = false;
        dragNodeId_.clear();
        hoverNodeId_.clear();
        hoverPin_ = {};
        hoverWireIdx_ = -1;
        hoverSpliceWireIdx_ = -1;
        if (model_) {
            model_->targetPanX = model_->panX;
            model_->targetPanY = model_->panY;
            model_->targetZoom = model_->zoom;
        }
    }

    bool spliceWireOnDrop = true;

    std::function<void(const std::string& nodeId)> onNodeSelected;
    std::function<void(const std::string& nodeId)> onNodeDoubleClicked;
    std::function<void(const std::string& nodeId)> onNodeActionClicked;
    std::function<void(const std::string& nodeId)> onNodeCloseClicked;
    std::function<void(const std::string& nodeId)> onNodeCodeClicked;
    std::function<void(const std::string& nodeId, const std::string& attrKey)> onNodeFieldClicked;
    std::function<void(const std::string& nodeId, const std::string& attrKey, const std::string& searchSection)> onNodeFieldSearchClicked;
    std::function<void()> onCanvasClickedAway;
    std::function<void()> onGraphMutated;
    std::function<void(Rml::Vector2f worldPos)> onBlankRightClick;
    std::function<void(const CanvasPinHit& fromPin, Rml::Vector2f worldPos)> onDropWireOnBlank;
    std::function<void(float zoom)> onZoomChanged;

    void SetActiveInlineEditNodeId(const std::string& id) { activeInlineEditNodeId_ = id; }
    const std::string& GetActiveInlineEditNodeId() const { return activeInlineEditNodeId_; }
    void SetActiveInlineField(const std::string& nodeId, const std::string& attrKey) {
        activeInlineFieldNodeId_ = nodeId;
        activeInlineFieldKey_ = attrKey;
    }
    const std::string& GetActiveInlineFieldNodeId() const { return activeInlineFieldNodeId_; }
    const std::string& GetActiveInlineFieldKey() const { return activeInlineFieldKey_; }

    bool GetFieldBoxLocalRect(const std::string& nodeId, const std::string& attrKey,
                              float& outX, float& outY, float& outW, float& outH) const {
        if (!model_) return false;
        const GraphNodeItem* n = model_->findNode(nodeId);
        if (!n || n->isMinimized) return false;
        const auto specs = FlowWorkshopModel::getNodeFieldSpecs(*n);
        const float z = std::max(0.25f, model_->zoom);
        for (size_t i = 0; i < specs.size(); ++i) {
            if (specs[i].attrKey != attrKey) continue;
            float wx0, wy0, ww, wh, findX, findW;
            computeFieldWorldRect(*n, specs[i], i, wx0, wy0, ww, wh, findX, findW);
            outX = wx0 * z + model_->panX;
            outY = wy0 * z + model_->panY;
            outW = ww * z;
            outH = wh * z;
            return true;
        }
        return false;
    }

    bool GetCodeBoxLocalRect(const std::string& nodeId, float& outX, float& outY, float& outW, float& outH) const {
        if (!model_) return false;
        const GraphNodeItem* n = model_->findNode(nodeId);
        if (!n || n->isMinimized) return false;
        const bool isCodeCard = (n->kind == "CodeNode" || n->kind == "FuncInit" || n->kind == "InlineCode");
        if (!isCodeCard) return false;
        const float z = std::max(0.25f, model_->zoom);
        const float nsX = n->x * z + model_->panX;
        const float nsY = n->y * z + model_->panY;
        const float nw = n->w * z;
        const float nh = n->h * z;
        const float outStripH = FlowWorkshopModel::hasOutputStrip(n->kind) ? 24.0f * z : 0.0f;
        const float footY = nsY + nh - 32.0f * z;
        const size_t maxRows = std::max<size_t>(1, std::max(n->inPins.size(), n->outPins.size()));
        const float codeTopY = nsY + (44.0f + static_cast<float>(maxRows) * 22.0f + 2.0f) * z;
        const float codeBotY = footY - outStripH - 7.0f * z;
        const float gutW = 22.0f * z;
        outX = nsX + 10.0f * z + gutW;
        outY = codeTopY;
        outW = std::max(60.0f, (nw - 20.0f * z) - gutW);
        outH = std::max(36.0f * z, codeBotY - codeTopY);
        return true;
    }

    bool IsDraggingAny() const { return isPanning_ || draggingNode_ || draggingWire_; }
    void ClearHover() {
        hoverPin_ = {};
        hoverNodeId_.clear();
        hoverActionNodeId_.clear();
        hoverHdrNodeId_.clear();
        hoverHdrBtnKind_ = 0;
        hoverWireIdx_ = -1;
        hoverFieldNodeId_.clear();
        hoverFieldKey_.clear();
        hoverFieldIsSearch_ = false;
        activeCursor_.clear();
    }
    Rml::Vector2f LastMouseScreen() const { return lastMouseScreen_; }
    Rml::Vector2f GetSpawnWorldPos() {
        const Rml::Vector2f origin = GetAbsoluteOffset();
        const Rml::Vector2f sz = GetBox().GetSize();
        if (lastMouseScreen_.x >= origin.x && lastMouseScreen_.x <= origin.x + sz.x &&
            lastMouseScreen_.y >= origin.y && lastMouseScreen_.y <= origin.y + sz.y) {
            return ScreenToWorld(lastMouseScreen_);
        }
        return ScreenToWorld({ origin.x + sz.x * 0.45f, origin.y + sz.y * 0.42f });
    }

    Rml::Vector2f ScreenToWorld(Rml::Vector2f screenPos) {
        const Rml::Vector2f origin = GetAbsoluteOffset();
        const float z = model_ ? std::max(0.25f, model_->zoom) : 1.0f;
        const float px = model_ ? model_->panX : 0.0f;
        const float py = model_ ? model_->panY : 0.0f;
        return { (screenPos.x - origin.x - px) / z, (screenPos.y - origin.y - py) / z };
    }

    void FocusNode(const std::string& nodeId) {
        if (!model_) return;
        GraphNodeItem* n = model_->findNode(nodeId);
        if (!n) return;
        const Rml::Vector2f sz = GetBox().GetSize();
        const float z = std::max(0.25f, model_->zoom);
        model_->targetPanX = (sz.x * 0.5f) - (n->x + n->w * 0.5f) * z;
        model_->targetPanY = (sz.y * 0.5f) - (n->y + n->h * 0.5f) * z;
        model_->panX = model_->targetPanX;
        model_->panY = model_->targetPanY;
        model_->selectedNodeId = n->id;
        model_->selectedWireIdx = -1;
        if (onNodeSelected) onNodeSelected(n->id);
    }

    void ResetView() {
        if (!model_) return;
        model_->panX = 0.0f;
        model_->panY = 0.0f;
        model_->zoom = 1.0f;
        model_->targetPanX = 0.0f;
        model_->targetPanY = 0.0f;
        model_->targetZoom = 1.0f;
        if (onZoomChanged) onZoomChanged(model_->zoom);
    }

    void PanBy(float dx, float dy) {
        if (!model_) return;
        model_->panX += dx;
        model_->panY += dy;
        model_->targetPanX = model_->panX;
        model_->targetPanY = model_->panY;
        model_->dirty = true;
        model_->dirtyCachedToDisk = false;
    }

    void ZoomAtCenter(float factor) {
        if (!model_) return;
        const Rml::Vector2f origin = GetAbsoluteOffset();
        const Rml::Vector2f sz = GetBox().GetSize();
        zoomAroundScreenPoint({ origin.x + sz.x * 0.5f, origin.y + sz.y * 0.5f }, factor);
    }

    void MoveSelectedBy(float dx, float dy) {
        if (!model_ || model_->selectedNodeId.empty()) return;
        if (GraphNodeItem* n = model_->findNode(model_->selectedNodeId)) {
            n->x += dx;
            n->y += dy;
            model_->dirty = true;
            model_->dirtyCachedToDisk = false;
            if (onGraphMutated) onGraphMutated();
        }
    }

    void SelectNearestInDirection(float dirX, float dirY) {
        if (!model_ || model_->nodes.empty()) return;
        const GraphNodeItem* cur = model_->findNode(model_->selectedNodeId);
        if (!cur) {
            FocusNode(model_->nodes.front().id);
            return;
        }
        const float cx = cur->x + cur->w * 0.5f;
        const float cy = cur->y + cur->h * 0.5f;
        const GraphNodeItem* best = nullptr;
        float bestScore = std::numeric_limits<float>::max();
        for (const auto& cand : model_->nodes) {
            if (cand.id == cur->id) continue;
            float dx = (cand.x + cand.w * 0.5f) - cx;
            float dy = (cand.y + cand.h * 0.5f) - cy;
            float proj = dx * dirX + dy * dirY;
            if (proj <= 10.0f) continue;
            float perp = std::abs(dx * dirY - dy * dirX);
            float score = proj + perp * 1.8f;
            if (score < bestScore) {
                bestScore = score;
                best = &cand;
            }
        }
        if (best) FocusNode(best->id);
    }

    void HandleMouseMove(Rml::Vector2f mouse, bool shiftDown) {
        lastMouseScreen_ = mouse;
        if (!model_) return;
        const Rml::Vector2f world = ScreenToWorld(mouse);

        if (isPanning_) {
            setCanvasCursor("move");
            const float dx = mouse.x - panAnchorMouse_.x;
            const float dy = mouse.y - panAnchorMouse_.y;
            model_->panX = panOrigin_.x + dx;
            model_->panY = panOrigin_.y + dy;
            model_->targetPanX = model_->panX;
            model_->targetPanY = model_->panY;
            model_->dirty = true;
            model_->dirtyCachedToDisk = false;
            return;
        }
        if (draggingNode_) {
            setCanvasCursor("move");
            if (GraphNodeItem* n = model_->findNode(dragNodeId_)) {
                n->x = world.x - dragNodeOffset_.x;
                n->y = world.y - dragNodeOffset_.y;
                model_->dirty = true;
                model_->dirtyCachedToDisk = false;
                updateSpliceHover(*n, shiftDown);
            }
            return;
        }
        if (draggingWire_) {
            setCanvasCursor("cross");
            wireDragEndWorld_ = world;
            hoverPin_ = hitTestPin(world);
            return;
        }

        // Idle hover feedback
        hoverPin_ = hitTestPin(world);
        hoverNodeId_.clear();
        hoverActionNodeId_.clear();
        hoverHdrNodeId_.clear();
        hoverHdrBtnKind_ = 0;
        hoverWireIdx_ = -1;
        hoverFieldNodeId_.clear();
        hoverFieldKey_.clear();
        hoverFieldIsSearch_ = false;
        bool hoverCodeBox = false;
        bool hoverFieldBox = false;
        if (hoverPin_.nodeId.empty()) {
            hoverHdrBtnKind_ = hitTestHeaderButton(world, hoverHdrNodeId_);
            if (hoverHdrBtnKind_ == 0) {
                hoverActionNodeId_ = hitTestActionButton(world);
            }
            const auto order = orderedNodeIndices();
            for (int oi = static_cast<int>(order.size()) - 1; oi >= 0; --oi) {
                const GraphNodeItem& n = model_->nodes[order[oi]];
                if (world.x >= n.x && world.x <= n.x + n.w && world.y >= n.y && world.y <= n.y + n.h) {
                    hoverNodeId_ = n.id;
                    if (hoverHdrBtnKind_ == 0 && hoverActionNodeId_.empty()) {
                        hoverCodeBox = hitTestCodeBox(n, world);
                        if (!hoverCodeBox) {
                            std::string fKey, fSec;
                            bool fSearch = false;
                            if (hitTestFieldBox(n, world, fKey, fSearch, fSec)) {
                                hoverFieldNodeId_ = n.id;
                                hoverFieldKey_ = fKey;
                                hoverFieldIsSearch_ = fSearch;
                                hoverFieldBox = !fSearch;
                            }
                        }
                    }
                    break;
                }
            }
            if (hoverNodeId_.empty()) {
                hoverWireIdx_ = hitTestWire(world);
            }
        }
        if (hoverCodeBox || hoverFieldBox) {
            setCanvasCursor("text");
        } else if (!hoverPin_.nodeId.empty() || hoverHdrBtnKind_ != 0 || !hoverActionNodeId_.empty() || hoverFieldIsSearch_ || !hoverNodeId_.empty() || hoverWireIdx_ >= 0) {
            setCanvasCursor("pointer");
        } else {
            setCanvasCursor("arrow");
        }
    }

    void HandleMouseUp(Rml::Vector2f mouse, bool shiftDown) {
        if (!model_) return;
        const Rml::Vector2f world = ScreenToWorld(mouse);

        if (draggingWire_) {
            CanvasPinHit dst = hitTestPin(world);
            if (!dst.nodeId.empty() && dst.nodeId != wireStartPin_.nodeId &&
                dst.isOut != wireStartPin_.isOut && dst.isSignal == wireStartPin_.isSignal)
            {
                const CanvasPinHit& outP = wireStartPin_.isOut ? wireStartPin_ : dst;
                const CanvasPinHit& inP = wireStartPin_.isOut ? dst : wireStartPin_;
                bool exists = false;
                for (const auto& w : model_->wires) {
                    if (w.srcNode == outP.nodeId && w.srcPin == outP.pinName &&
                        w.dstNode == inP.nodeId && w.dstPin == inP.pinName) {
                        exists = true;
                        break;
                    }
                }
                if (!exists) {
                    model_->wires.push_back({ outP.nodeId, outP.pinName, inP.nodeId, inP.pinName, outP.isSignal });
                    model_->dirty = true;
                    model_->dirtyCachedToDisk = false;
                    if (onGraphMutated) onGraphMutated();
                }
            } else if (dst.nodeId.empty()) {
                // Dragged a wire onto blank space -> open Search Palette and auto-wire!
                const float distSq = (world.x - wireStartWorld_.x) * (world.x - wireStartWorld_.x) +
                                     (world.y - wireStartWorld_.y) * (world.y - wireStartWorld_.y);
                if (distSq > 225.0f && onDropWireOnBlank) {
                    onDropWireOnBlank(wireStartPin_, world);
                }
            }
        }

        if (draggingNode_) {
            if (!shiftDown && spliceWireOnDrop && hoverSpliceWireIdx_ >= 0 &&
                hoverSpliceWireIdx_ < static_cast<int>(model_->wires.size()))
            {
                if (GraphNodeItem* n = model_->findNode(dragNodeId_)) {
                    trySpliceNodeIntoWire(*n, hoverSpliceWireIdx_);
                }
            }
            if (onGraphMutated) onGraphMutated();
        }
        if (isPanning_ && onGraphMutated) onGraphMutated();

        isPanning_ = false;
        draggingNode_ = false;
        draggingWire_ = false;
        dragNodeId_.clear();
        hoverSpliceWireIdx_ = -1;
        setCanvasCursor("arrow");
        HandleMouseMove(mouse, shiftDown);
    }

protected:
    void OnUpdate() override {
        Rml::Element::OnUpdate();
        if (!model_) return;

        // Smooth camera animation (parity with canvas.js targetZoom/targetPan)
        const float dz = model_->targetZoom - model_->zoom;
        const float dx = model_->targetPanX - model_->panX;
        const float dy = model_->targetPanY - model_->panY;
        if (std::abs(dz) > 0.0005f || std::abs(dx) > 0.1f || std::abs(dy) > 0.1f) {
            model_->zoom += dz * 0.30f;
            model_->panX += dx * 0.30f;
            model_->panY += dy * 0.30f;
            if (onZoomChanged) onZoomChanged(model_->zoom);
        } else if (dz != 0.0f || dx != 0.0f || dy != 0.0f) {
            model_->zoom = model_->targetZoom;
            model_->panX = model_->targetPanX;
            model_->panY = model_->targetPanY;
            if (onZoomChanged) onZoomChanged(model_->zoom);
        }
    }

    void ProcessDefaultAction(Rml::Event& ev) override {
        Rml::Element::ProcessDefaultAction(ev);
        if (!model_) return;

        const Rml::EventId eid = ev.GetId();
        const bool shiftDown = ev.GetParameter<int>("shift_key", 0) != 0;

        if (eid == Rml::EventId::Mousedown) {
            const int btn = ev.GetParameter<int>("button", 0);
            const Rml::Vector2f mouse{ ev.GetParameter<float>("mouse_x", 0.0f), ev.GetParameter<float>("mouse_y", 0.0f) };
            const Rml::Vector2f world = ScreenToWorld(mouse);
            lastMouseScreen_ = mouse;

            if (btn == 1 || btn == 2) { // Right or Middle button: pan canvas smoothly
                if (onCanvasClickedAway) onCanvasClickedAway();
                isPanning_ = true;
                panAnchorMouse_ = mouse;
                panOrigin_ = { model_->panX, model_->panY };
                setCanvasCursor("move");
                ev.StopPropagation();
                return;
            }

            if (btn == 0) {
                // 0. Header window buttons (_, expand, X) on topmost hit node
                std::string hdrNodeId;
                const int hdrBtn = hitTestHeaderButton(world, hdrNodeId);
                if (hdrBtn != 0 && !hdrNodeId.empty()) {
                    if (onCanvasClickedAway) onCanvasClickedAway();
                    model_->selectedNodeId = hdrNodeId;
                    model_->selectedWireIdx = -1;
                    if (hdrBtn == 1) { // Minimize toggle
                        if (GraphNodeItem* n = model_->findNode(hdrNodeId)) {
                            n->isMinimized = !n->isMinimized;
                            model_->rebuildPinsForNode(*n);
                            model_->dirty = true;
                            model_->dirtyCachedToDisk = false;
                            if (onGraphMutated) onGraphMutated();
                        }
                    } else if (hdrBtn == 2) { // Fullscreen / Resize editor
                        if (onNodeDoubleClicked) onNodeDoubleClicked(hdrNodeId);
                    } else if (hdrBtn == 3) { // Close / remove node
                        if (onNodeCloseClicked) onNodeCloseClicked(hdrNodeId);
                    }
                    ev.StopPropagation();
                    return;
                }
                // 1. Pin hit -> start Bezier wire drag
                CanvasPinHit ph = hitTestPin(world);
                if (!ph.nodeId.empty()) {
                    if (onCanvasClickedAway) onCanvasClickedAway();
                    draggingWire_ = true;
                    wireStartPin_ = ph;
                    wireStartWorld_ = world;
                    wireDragEndWorld_ = world;
                    setCanvasCursor("cross");
                    ev.StopPropagation();
                    return;
                }
                // 1b. On-node Run / Compile button hit -> trigger runtime action cleanly
                std::string actNodeId = hitTestActionButton(world);
                if (!actNodeId.empty()) {
                    if (onCanvasClickedAway) onCanvasClickedAway();
                    model_->selectedNodeId = actNodeId;
                    model_->selectedWireIdx = -1;
                    if (onNodeSelected) onNodeSelected(actNodeId);
                    if (onNodeActionClicked) onNodeActionClicked(actNodeId);
                    ev.StopPropagation();
                    return;
                }
                // 2. Node hit (visual topmost first) -> edit code in-graph or select & drag
                const auto order = orderedNodeIndices();
                for (int oi = static_cast<int>(order.size()) - 1; oi >= 0; --oi) {
                    GraphNodeItem& n = model_->nodes[order[oi]];
                    if (world.x >= n.x && world.x <= n.x + n.w && world.y >= n.y && world.y <= n.y + n.h) {
                        model_->selectedNodeId = n.id;
                        model_->selectedWireIdx = -1;
                        if (onNodeSelected) onNodeSelected(n.id);
                        if (hitTestCodeBox(n, world) && onNodeCodeClicked) {
                            onNodeCodeClicked(n.id);
                            ev.StopPropagation();
                            return;
                        }
                        {
                            std::string fKey, fSec;
                            bool fSearch = false;
                            if (hitTestFieldBox(n, world, fKey, fSearch, fSec)) {
                                if (fSearch && onNodeFieldSearchClicked) {
                                    if (onCanvasClickedAway) onCanvasClickedAway();
                                    onNodeFieldSearchClicked(n.id, fKey, fSec);
                                    ev.StopPropagation();
                                    return;
                                }
                                if (!fSearch && onNodeFieldClicked) {
                                    onNodeFieldClicked(n.id, fKey);
                                    ev.StopPropagation();
                                    return;
                                }
                            }
                        }
                        if (onCanvasClickedAway) onCanvasClickedAway();
                        draggingNode_ = true;
                        dragNodeId_ = n.id;
                        dragNodeOffset_ = { world.x - n.x, world.y - n.y };
                        setCanvasCursor("move");
                        ev.StopPropagation();
                        return;
                    }
                }
                if (onCanvasClickedAway) onCanvasClickedAway();
                // 3. Wire hit -> select wire
                int wIdx = hitTestWire(world);
                if (wIdx >= 0) {
                    model_->selectedWireIdx = wIdx;
                    model_->selectedNodeId.clear();
                    if (onNodeSelected) onNodeSelected("");
                    ev.StopPropagation();
                    return;
                }
                // 4. Blank space -> deselect & pan infinite canvas smoothly
                model_->selectedNodeId.clear();
                model_->selectedWireIdx = -1;
                if (onNodeSelected) onNodeSelected("");
                isPanning_ = true;
                panAnchorMouse_ = mouse;
                panOrigin_ = { model_->panX, model_->panY };
                setCanvasCursor("move");
                ev.StopPropagation();
            }
        } else if (eid == Rml::EventId::Mousemove) {
            const Rml::Vector2f mouse{ ev.GetParameter<float>("mouse_x", 0.0f), ev.GetParameter<float>("mouse_y", 0.0f) };
            HandleMouseMove(mouse, shiftDown);
        } else if (eid == Rml::EventId::Mouseup) {
            const Rml::Vector2f mouse{ ev.GetParameter<float>("mouse_x", 0.0f), ev.GetParameter<float>("mouse_y", 0.0f) };
            HandleMouseUp(mouse, shiftDown);
        } else if (eid == Rml::EventId::Dblclick) {
            const Rml::Vector2f mouse{ ev.GetParameter<float>("mouse_x", 0.0f), ev.GetParameter<float>("mouse_y", 0.0f) };
            const Rml::Vector2f world = ScreenToWorld(mouse);
            const auto order = orderedNodeIndices();
            for (int oi = static_cast<int>(order.size()) - 1; oi >= 0; --oi) {
                const GraphNodeItem& n = model_->nodes[order[oi]];
                if (world.x >= n.x && world.x <= n.x + n.w && world.y >= n.y && world.y <= n.y + n.h) {
                    if (onNodeDoubleClicked) onNodeDoubleClicked(n.id);
                    ev.StopPropagation();
                    return;
                }
            }
        } else if (eid == Rml::EventId::Mousescroll) {
            const float deltaY = ev.GetParameter<float>("wheel_delta_y", 0.0f);
            if (deltaY != 0.0f) {
                const Rml::Vector2f origin = GetAbsoluteOffset();
                const Rml::Vector2f sz = GetBox().GetSize();
                Rml::Vector2f anchor = lastMouseScreen_;
                if (anchor.x < origin.x || anchor.x > origin.x + sz.x ||
                    anchor.y < origin.y || anchor.y > origin.y + sz.y) {
                    anchor = { origin.x + sz.x * 0.5f, origin.y + sz.y * 0.5f };
                }
                const float factor = (deltaY < 0.0f) ? 1.13f : 0.885f;
                zoomAroundScreenPoint(anchor, factor);
                ev.StopPropagation();
            }
        }
    }

    void OnRender() override {
        Rml::Element::OnRender();
        if (!model_) return;

        Rml::RenderManager* rm = GetRenderManager();
        if (!rm) return;

        const Rml::Vector2f origin = GetAbsoluteOffset();
        const Rml::Vector2f size = GetBox().GetSize();
        if (size.x <= 1.0f || size.y <= 1.0f) return;

        const Rml::Rectanglei prevScissor = rm->GetScissorRegion();
        const Rml::Rectanglei myRect = Rml::Rectanglei::FromPositionSize(
            { static_cast<int>(origin.x), static_cast<int>(origin.y) },
            { static_cast<int>(size.x), static_cast<int>(size.y) }
        );
        rm->SetScissorRegion(myRect);

        const float z = std::max(0.25f, model_->zoom);
        const float px = model_->panX;
        const float py = model_->panY;
        const bool isGpu = (model_->dimension == "gpu");
        auto toScreen = [&](float wx, float wy) -> Rml::Vector2f {
            return { px + wx * z, py + wy * z };
        };

        Rml::Mesh bgMesh;
        // 1. Dimension-themed infinite canvas backdrop & grid
        Rml::MeshUtilities::GenerateQuad(bgMesh, { 0.0f, 0.0f }, size,
            isGpu ? rgbaPremul(5, 19, 16, 255) : rgbaPremul(7, 12, 24, 255));

        const float minorStep = 24.0f * z;
        const float majorStep = 120.0f * z;
        if (minorStep >= 8.0f) {
            const float sx0 = std::fmod(px, minorStep) + (px < 0 ? minorStep : 0.0f);
            const float sy0 = std::fmod(py, minorStep) + (py < 0 ? minorStep : 0.0f);
            const auto minorCol = isGpu ? rgbaPremul(16, 185, 129, 18) : rgbaPremul(148, 163, 184, 15);
            for (float x = sx0; x < size.x; x += minorStep) {
                Rml::MeshUtilities::GenerateQuad(bgMesh, { x, 0.0f }, { 1.0f, size.y }, minorCol);
            }
            for (float y = sy0; y < size.y; y += minorStep) {
                Rml::MeshUtilities::GenerateQuad(bgMesh, { 0.0f, y }, { size.x, 1.0f }, minorCol);
            }
        }
        {
            const float sx0 = std::fmod(px, majorStep) + (px < 0 ? majorStep : 0.0f);
            const float sy0 = std::fmod(py, majorStep) + (py < 0 ? majorStep : 0.0f);
            const auto majorCol = isGpu ? rgbaPremul(16, 185, 129, 42) : rgbaPremul(56, 189, 248, 30);
            for (float x = sx0; x < size.x; x += majorStep) {
                Rml::MeshUtilities::GenerateQuad(bgMesh, { x, 0.0f }, { 1.0f, size.y }, majorCol);
            }
            for (float y = sy0; y < size.y; y += majorStep) {
                Rml::MeshUtilities::GenerateQuad(bgMesh, { 0.0f, y }, { size.x, 1.0f }, majorCol);
            }
        }

        // 2. Bezier Wires (selection / hover / splice highlight)
        for (size_t wi = 0; wi < model_->wires.size(); ++wi) {
            const auto& w = model_->wires[wi];
            Rml::Vector2f p0, p3;
            if (!getPinWorldPos(w.srcNode, w.srcPin, true, p0) || !getPinWorldPos(w.dstNode, w.dstPin, false, p3)) continue;
            const Rml::Vector2f s0 = toScreen(p0.x, p0.y);
            const Rml::Vector2f s3 = toScreen(p3.x, p3.y);
            const int iwi = static_cast<int>(wi);
            const bool sel = (iwi == model_->selectedWireIdx);
            const bool hov = (iwi == hoverWireIdx_);
            const bool spl = (iwi == hoverSpliceWireIdx_);
            auto wCol = w.isSignal ? rgbaPremul(241, 245, 249, 225) : (isGpu ? rgbaPremul(52, 211, 153, 225) : rgbaPremul(56, 189, 248, 225));
            float thick = 2.3f;
            if (spl) { wCol = rgbaPremul(245, 158, 11, 255); thick = 4.2f; }
            else if (sel) { wCol = rgbaPremul(250, 204, 21, 255); thick = 3.5f; }
            else if (hov) { wCol = rgbaPremul(125, 211, 252, 255); thick = 3.2f; }
            appendBezierWire(bgMesh, s0, s3, thick * std::max(0.6f, z), wCol);
        }

        if (draggingWire_) {
            Rml::Vector2f pStart;
            if (getPinWorldPos(wireStartPin_.nodeId, wireStartPin_.pinName, wireStartPin_.isOut, pStart)) {
                const Rml::Vector2f s0 = toScreen(pStart.x, pStart.y);
                const Rml::Vector2f s1 = toScreen(wireDragEndWorld_.x, wireDragEndWorld_.y);
                appendBezierWire(bgMesh, wireStartPin_.isOut ? s0 : s1, wireStartPin_.isOut ? s1 : s0,
                    2.8f, wireStartPin_.isSignal ? rgbaPremul(248, 250, 252, 240) : rgbaPremul(56, 189, 248, 240));
            }
        }

        // Flush background grid + wires first (strictly behind all node cards)
        {
            Rml::Geometry bgGeom = rm->MakeGeometry(std::move(bgMesh));
            bgGeom.Render(origin);
        }

        // 3. Z-ordered Node Cards (back -> hovered -> selected/inline-edited), flushed per-node so front cards fully occlude back text & graphics
        struct TextDrawItem {
            Rml::Vector2f pos;
            std::string text;
            Rml::ColourbPremultiplied col;
            int fontSize;
            bool bold;
            bool mono = false;
            int align = 0; // 0=left, 1=center, 2=right
        };

        auto formatMs = [](double ms) -> std::string {
            if (ms < 0.0) return "Ready";
            char buf[48];
            if (ms < 10.0) std::snprintf(buf, sizeof(buf), "%.2f ms", ms);
            else if (ms < 100.0) std::snprintf(buf, sizeof(buf), "%.1f ms", ms);
            else std::snprintf(buf, sizeof(buf), "%.0f ms", ms);
            return std::string(buf);
        };

        auto lookupNodeCode = [&](const GraphNodeItem& n) -> std::string {
            if (n.kind == "InlineCode" && model_->inlines.count(n.id)) {
                return model_->inlines.at(n.id).code;
            }
            std::string key1;
            if (n.attrs.count("name")) key1 = n.attrs.at("name");
            else if (n.attrs.count("fName")) key1 = n.attrs.at("fName");
            if (n.kind == "CodeNode") {
                for (const auto& c : model_->codeNodes) {
                    if (c.name == key1) return c.code;
                }
            } else if (n.kind == "FuncInit") {
                for (const auto& s : model_->sFuncs) {
                    if (s.name == key1) return s.code;
                }
            }
            return "";
        };

        auto* fe = Rml::GetFontEngineInterface();
        const Rml::String emptyLang;
        Rml::TextShapingContext tsc{ emptyLang };

        const auto drawOrder = orderedNodeIndices();
        for (const size_t nodeIdx : drawOrder) {
            const GraphNodeItem& n = model_->nodes[nodeIdx];
            Rml::Mesh nodeMesh;
            std::vector<TextDrawItem> nodeTextQueue;

            const Rml::Vector2f ns = toScreen(n.x, n.y);
            const float nw = n.w * z;
            const float nh = n.h * z;
            const bool isSel = (n.id == model_->selectedNodeId);
            const bool isHov = (n.id == hoverNodeId_);
            const bool isChk = (n.id == model_->checkpointNodeId);
            const bool nodeGpu = (isGpu || n.dim == "gpu" || n.kind.find("Gpu") != std::string::npos);
            const bool isCodeCard = (n.kind == "CodeNode" || n.kind == "FuncInit" || n.kind == "InlineCode");

            const float cardR = 10.0f * z;
            if (isSel || isHov || isChk || n.hasError) {
                const auto glowCol = n.hasError
                    ? rgbaPremul(244, 63, 94, 65)
                    : (isChk
                        ? rgbaPremul(56, 189, 248, 70)
                        : (isSel
                            ? (nodeGpu ? rgbaPremul(16, 185, 129, 60) : rgbaPremul(34, 211, 238, 60))
                            : rgbaPremul(148, 163, 184, 30)));
                appendRoundedRect(nodeMesh, { ns.x - 4 * z, ns.y - 4 * z }, { nw + 8 * z, nh + 8 * z }, cardR + 3 * z, cardR + 3 * z, glowCol);
            }

            // Deep drop shadow + opaque obsidian card body so lower-z text never bleeds through
            appendRoundedRect(nodeMesh, { ns.x + 3 * z, ns.y + 6 * z }, { nw, nh }, cardR, cardR, rgbaPremul(0, 0, 0, 130));
            appendRoundedRect(nodeMesh, ns, { nw, nh }, cardR, cardR, rgbaPremul(9, 15, 29, 255));

            // Futuristic header colors & neon top edge accent
            auto hdrCol = rgbaPremul(23, 56, 122, 245);
            auto neonCol = rgbaPremul(56, 189, 248, 255);
            if (n.kind == "Start") { hdrCol = rgbaPremul(6, 78, 59, 245); neonCol = rgbaPremul(52, 211, 153, 255); }
            else if (n.kind == "End" || n.kind == "EndSignal" || n.kind == "EndDimension") { hdrCol = rgbaPremul(136, 19, 55, 245); neonCol = rgbaPremul(251, 113, 133, 255); }
            else if (n.kind.find("Var") != std::string::npos || n.kind.find("Vector") != std::string::npos || n.kind.find("Matrix") != std::string::npos) { hdrCol = rgbaPremul(76, 29, 149, 245); neonCol = rgbaPremul(167, 139, 250, 255); }
            else if (nodeGpu) { hdrCol = rgbaPremul(6, 95, 70, 245); neonCol = rgbaPremul(16, 185, 129, 255); }
            else if (isCodeCard) { hdrCol = rgbaPremul(120, 53, 15, 245); neonCol = rgbaPremul(251, 191, 36, 255); }
            else if (n.kind == "InspectedValue" || n.kind == "InspectedFunc") { hdrCol = rgbaPremul(19, 78, 74, 245); neonCol = rgbaPremul(45, 212, 191, 255); }
            else if (n.kind == "IfElse" || n.kind == "ForLoop" || n.kind == "WhileLoop") { hdrCol = rgbaPremul(14, 116, 144, 245); neonCol = rgbaPremul(34, 211, 238, 255); }

            const float hdrH = 29.0f * z;
            appendRoundedRect(nodeMesh, ns, { nw, hdrH }, cardR, 0.0f, hdrCol);
            appendRoundedRect(nodeMesh, { ns.x + 12.0f * z, ns.y + 1.0f * z }, { std::max(10.0f, nw - 24.0f * z), 2.2f * z }, 1.0f, 1.0f, neonCol);

            // Outer border
            const auto bCol = n.hasError
                ? rgbaPremul(248, 113, 113, 255)
                : (isChk ? rgbaPremul(56, 189, 248, 255)
                : (isSel ? neonCol : (isHov ? rgbaPremul(148, 163, 184, 225) : rgbaPremul(41, 59, 92, 210))));
            const float bt = (n.hasError || isSel || isChk) ? 2.0f : 1.15f;
            appendRoundedBorder(nodeMesh, ns, { nw, nh }, cardR, bt, bCol);

            auto qFontSz = [](float base, float scale) -> int {
                int s = std::max(8, static_cast<int>(std::round(base * scale)));
                return (s > 12) ? ((s + 1) & ~1) : s;
            };
            const int titleSz = qFontSz(13.0f, z);
            const int pinSz = qFontSz(11.0f, z);
            const int codeSz = qFontSz(11.0f, z);
            const int microSz = qFontSz(10.0f, z);

            // Header Window Buttons: [_] [expand] [X]
            const float hbW = 16.0f * z;
            const float hbH = 16.0f * z;
            const float hbY = ns.y + 6.5f * z;
            const float closeX = ns.x + nw - 23.0f * z;
            const float expandX = ns.x + nw - 43.0f * z;
            const float minX = ns.x + nw - (isCodeCard ? 63.0f : 43.0f) * z;
            float rightControlsWidth = (isCodeCard ? 69.0f : 49.0f) * z;

            // Minimize button [_]
            {
                const bool hovMin = (hoverHdrNodeId_ == n.id && hoverHdrBtnKind_ == 1);
                appendRoundedRect(nodeMesh, { minX, hbY }, { hbW, hbH }, 4.5f * z, 4.5f * z,
                    hovMin ? rgbaPremul(71, 85, 105, 255) : rgbaPremul(15, 23, 42, 200));
                appendSegment(nodeMesh, { minX + 4.0f * z, hbY + hbH - 4.5f * z }, { minX + hbW - 4.0f * z, hbY + hbH - 4.5f * z },
                    1.6f * std::max(0.75f, z), rgbaPremul(226, 232, 240, 255));
            }
            // Resize / Fullscreen Editor button for code nodes
            if (isCodeCard) {
                const bool hovExp = (hoverHdrNodeId_ == n.id && hoverHdrBtnKind_ == 2);
                appendRoundedRect(nodeMesh, { expandX, hbY }, { hbW, hbH }, 4.5f * z, 4.5f * z,
                    hovExp ? rgbaPremul(14, 116, 144, 255) : rgbaPremul(15, 23, 42, 200));
                appendRoundedBorder(nodeMesh, { expandX + 4.0f * z, hbY + 4.0f * z }, { hbW - 8.0f * z, hbH - 8.0f * z },
                    1.5f * z, 1.4f * std::max(0.75f, z), rgbaPremul(103, 232, 249, 255));
            }
            // Close button [X]
            {
                const bool hovCls = (hoverHdrNodeId_ == n.id && hoverHdrBtnKind_ == 3);
                appendRoundedRect(nodeMesh, { closeX, hbY }, { hbW, hbH }, 4.5f * z, 4.5f * z,
                    hovCls ? rgbaPremul(225, 29, 72, 255) : rgbaPremul(69, 10, 10, 190));
                const float pad = 4.5f * z;
                const auto xCol = rgbaPremul(254, 205, 211, 255);
                appendSegment(nodeMesh, { closeX + pad, hbY + pad }, { closeX + hbW - pad, hbY + hbH - pad }, 1.5f * std::max(0.75f, z), xCol);
                appendSegment(nodeMesh, { closeX + hbW - pad, hbY + pad }, { closeX + pad, hbY + hbH - pad }, 1.5f * std::max(0.75f, z), xCol);
            }

            // Optional GPU/JIT pill placed strictly to the left of window controls
            if (nodeGpu || n.isCompiled) {
                const std::string tagStr = nodeGpu ? "GPU" : "JIT";
                const float badgeW = 30.0f * z;
                const float badgeH = 15.0f * z;
                const float bx = ns.x + nw - rightControlsWidth - badgeW - 4.0f * z;
                const float by = ns.y + 7.0f * z;
                appendRoundedRect(nodeMesh, { bx, by }, { badgeW, badgeH }, 7.0f * z, 7.0f * z,
                    nodeGpu ? rgbaPremul(6, 78, 59, 240) : rgbaPremul(30, 58, 138, 240));
                appendRoundedBorder(nodeMesh, { bx, by }, { badgeW, badgeH }, 7.0f * z, 1.0f, neonCol);
                nodeTextQueue.push_back({ { bx + badgeW * 0.5f, by + 11.0f * z }, tagStr, rgbaPremul(224, 242, 254, 255), microSz, true, false, 1 });
                rightControlsWidth += badgeW + 8.0f * z;
            }

            // Clamped header title so text never collides with controls
            std::string titleText = n.kind;
            if (n.attrs.count("fName") && !n.attrs.at("fName").empty()) titleText += ": " + n.attrs.at("fName");
            else if (n.attrs.count("varName") && !n.attrs.at("varName").empty()) titleText += ": " + n.attrs.at("varName");
            else if (n.attrs.count("name") && !n.attrs.at("name").empty()) titleText += ": " + n.attrs.at("name");
            const size_t maxChars = static_cast<size_t>(std::max<int>(10, static_cast<int>((nw - rightControlsWidth - 18.0f * z) / std::max(5.5f, 7.0f * z))));
            if (titleText.size() > maxChars) titleText = titleText.substr(0, maxChars > 3 ? maxChars - 3 : maxChars) + "...";
            nodeTextQueue.push_back({ { ns.x + 11.0f * z, ns.y + 19.5f * z }, titleText, rgbaPremul(248, 250, 252, 255), titleSz, true });

            // Pins (always shown even when minimized, compactly positioned)
            for (const auto& ip : n.inPins) {
                const Rml::Vector2f ps = toScreen(n.x + ip.relX, n.y + ip.relY);
                const bool pHov = (hoverPin_.nodeId == n.id && hoverPin_.pinName == ip.name && !hoverPin_.isOut);
                const float r = (pHov ? 6.4f : 4.8f) * z;
                const auto pCol = pHov ? rgbaPremul(250, 204, 21, 255) : (ip.isSignal ? rgbaPremul(248, 250, 252, 255) : rgbaPremul(56, 189, 248, 255));
                if (ip.isSignal) {
                    appendRoundedRect(nodeMesh, { ps.x - r, ps.y - r * 0.85f }, { r * 2.0f, r * 1.7f }, 3.0f * z, 3.0f * z, pCol);
                } else {
                    appendCircle(nodeMesh, ps, r, pCol);
                }
                nodeTextQueue.push_back({ { ps.x + 9.0f * z, ps.y + 4.0f * z }, ip.name, rgbaPremul(203, 213, 225, 255), pinSz, false });
            }
            for (const auto& op : n.outPins) {
                const Rml::Vector2f ps = toScreen(n.x + op.relX, n.y + op.relY);
                const bool pHov = (hoverPin_.nodeId == n.id && hoverPin_.pinName == op.name && hoverPin_.isOut);
                const float r = (pHov ? 6.4f : 4.8f) * z;
                const auto pCol = pHov ? rgbaPremul(250, 204, 21, 255) : (op.isSignal ? rgbaPremul(248, 250, 252, 255) : rgbaPremul(56, 189, 248, 255));
                if (op.isSignal) {
                    appendRoundedRect(nodeMesh, { ps.x - r, ps.y - r * 0.85f }, { r * 2.0f, r * 1.7f }, 3.0f * z, 3.0f * z, pCol);
                } else {
                    appendCircle(nodeMesh, ps, r, pCol);
                }
                nodeTextQueue.push_back({ { ps.x - 9.0f * z, ps.y + 4.0f * z }, op.name, rgbaPremul(203, 213, 225, 255), pinSz, false, false, 2 });
            }

            if (!n.isMinimized) {
                const bool showOutStrip = FlowWorkshopModel::hasOutputStrip(n.kind);
                const float outStripH = showOutStrip ? 24.0f * z : 0.0f;
                const float footerH = 32.0f * z;
                const float footY = ns.y + nh - footerH;
                if (isCodeCard) {
                    const size_t maxRows = std::max<size_t>(1, std::max(n.inPins.size(), n.outPins.size()));
                    const float codeTopY = ns.y + (44.0f + static_cast<float>(maxRows) * 22.0f + 2.0f) * z;
                    const float codeBotY = footY - outStripH - 7.0f * z;
                    const float codeH = std::max(36.0f * z, codeBotY - codeTopY);
                    const float codeX = ns.x + 10.0f * z;
                    const float codeW = nw - 20.0f * z;
                    const float gutW = 22.0f * z;
                    const bool isEditingHere = (activeInlineEditNodeId_ == n.id);

                    appendRoundedRect(nodeMesh, { codeX, codeTopY }, { codeW, codeH }, 6.0f * z, 6.0f * z, rgbaPremul(3, 7, 18, 250));
                    appendRoundedRect(nodeMesh, { codeX, codeTopY }, { gutW, codeH }, 6.0f * z, 0.0f, rgbaPremul(7, 13, 28, 250));
                    appendRoundedBorder(nodeMesh, { codeX, codeTopY }, { codeW, codeH }, 6.0f * z, isEditingHere ? 1.6f : 1.0f,
                        isEditingHere ? rgbaPremul(34, 211, 238, 255) : rgbaPremul(30, 48, 80, 215));

                    std::string rawCode = lookupNodeCode(n);
                    std::vector<std::string> lines;
                    if (rawCode.empty()) {
                        lines.push_back("// Click here to edit code...");
                    } else {
                        std::istringstream iss(rawCode);
                        std::string ln;
                        while (std::getline(iss, ln) && lines.size() < 5) {
                            if (!ln.empty() && ln.back() == '\r') ln.pop_back();
                            if (ln.size() > 38) ln = ln.substr(0, 35) + "...";
                            lines.push_back(ln);
                        }
                        if (lines.empty()) lines.push_back("// Empty body");
                    }
                    const float lineStep = 14.5f * z;
                    for (size_t li = 0; li < lines.size(); ++li) {
                        const float ty = codeTopY + 14.0f * z + static_cast<float>(li) * lineStep;
                        if (ty > codeTopY + codeH - 4.0f * z) break;
                        nodeTextQueue.push_back({ { codeX + 6.0f * z, ty }, std::to_string(li + 1), rgbaPremul(71, 85, 105, 255), microSz, false, true });
                        if (!isEditingHere) {
                            const std::string& ltxt = lines[li];
                            auto lCol = rgbaPremul(226, 232, 240, 255);
                            std::string trimmed = Rml::StringUtilities::StripWhitespace(ltxt);
                            if (trimmed.rfind("//", 0) == 0 || trimmed.rfind("/*", 0) == 0) lCol = rgbaPremul(110, 231, 183, 220);
                            else if (trimmed.find('!') != std::string::npos || trimmed.rfind("#", 0) == 0) lCol = rgbaPremul(56, 189, 248, 255);
                            nodeTextQueue.push_back({ { codeX + gutW + 6.0f * z, ty }, ltxt, lCol, codeSz, false, true });
                        }
                    }
                } else {
                    const auto fieldSpecs = FlowWorkshopModel::getNodeFieldSpecs(n);
                    const size_t maxRows = std::max<size_t>(1, std::max(n.inPins.size(), n.outPins.size()));
                    float nextTop = ns.y + (44.0f + static_cast<float>(maxRows) * 22.0f + 2.0f) * z;

                    for (size_t fi = 0; fi < fieldSpecs.size(); ++fi) {
                        const auto& sp = fieldSpecs[fi];
                        float wx0, wy0, ww, wh, findX, findW;
                        computeFieldWorldRect(n, sp, fi, wx0, wy0, ww, wh, findX, findW);
                        const Rml::Vector2f fp = toScreen(wx0, wy0);
                        const Rml::Vector2f fsz{ ww * z, wh * z };
                        const float lblX = ns.x + 11.0f * z;

                        const std::string wiredSrc = sp.linkedPin.empty() ? "" : getConnectedPinSourceLabel(n, sp.linkedPin);
                        const bool isWired = !wiredSrc.empty();
                        const bool isActiveField = (activeInlineFieldNodeId_ == n.id && activeInlineFieldKey_ == sp.attrKey);
                        const bool isHovField = (hoverFieldNodeId_ == n.id && hoverFieldKey_ == sp.attrKey && !hoverFieldIsSearch_);

                        nodeTextQueue.push_back({ { lblX, fp.y + 13.5f * z }, sp.label,
                            isWired ? rgbaPremul(103, 232, 249, 255) : rgbaPremul(148, 163, 184, 255), microSz, isWired });

                        const auto wellBg = isWired ? rgbaPremul(8, 32, 46, 248) : rgbaPremul(4, 10, 22, 248);
                        const auto wellBrd = isActiveField ? rgbaPremul(34, 211, 238, 255)
                            : (isWired ? rgbaPremul(56, 189, 248, 220)
                            : (isHovField ? rgbaPremul(100, 116, 139, 240) : rgbaPremul(30, 48, 80, 210)));
                        appendRoundedRect(nodeMesh, fp, fsz, 4.5f * z, 4.5f * z, wellBg);
                        appendRoundedBorder(nodeMesh, fp, fsz, 4.5f * z, isActiveField ? 1.4f : 1.0f, wellBrd);

                        if (!isActiveField) {
                            std::string valTxt = n.attrs.count(sp.attrKey) ? n.attrs.at(sp.attrKey) : "";
                            bool showPh = false;
                            if (isWired) {
                                valTxt = valTxt.empty() ? ("<- " + wiredSrc) : (valTxt + " [<-" + wiredSrc + "]");
                            } else if (valTxt.empty()) {
                                valTxt = sp.placeholder;
                                showPh = true;
                            }
                            const size_t maxFC = static_cast<size_t>(std::max<int>(8, static_cast<int>((fsz.x - 10.0f * z) / std::max(4.8f, 6.0f * z))));
                            if (valTxt.size() > maxFC) valTxt = valTxt.substr(0, maxFC > 3 ? maxFC - 3 : maxFC) + "...";
                            const auto txtCol = showPh ? rgbaPremul(71, 85, 105, 255)
                                : (isWired ? rgbaPremul(125, 211, 252, 255) : rgbaPremul(226, 232, 240, 255));
                            nodeTextQueue.push_back({ { fp.x + 6.0f * z, fp.y + 13.5f * z }, valTxt, txtCol, microSz, false, true });
                        }

                        if (sp.hasTypeSearch && findW > 0.0f) {
                            const Rml::Vector2f spPos = toScreen(findX, wy0);
                            const Rml::Vector2f spSz{ findW * z, wh * z };
                            const bool hovS = (hoverFieldNodeId_ == n.id && hoverFieldKey_ == sp.attrKey && hoverFieldIsSearch_);
                            appendRoundedRect(nodeMesh, spPos, spSz, 4.5f * z, 4.5f * z,
                                hovS ? rgbaPremul(14, 116, 144, 255) : rgbaPremul(12, 74, 110, 235));
                            appendRoundedBorder(nodeMesh, spPos, spSz, 4.5f * z, 1.0f, rgbaPremul(56, 189, 248, 230));
                            nodeTextQueue.push_back({ { spPos.x + spSz.x * 0.5f, spPos.y + 13.5f * z }, "Find",
                                rgbaPremul(224, 242, 254, 255), microSz, true, false, 1 });
                        }
                        nextTop = fp.y + fsz.y + 5.0f * z;
                    }

                    if (n.kind == "InspectedValue" || n.kind == "InspectedFunc" || n.kind == "Struct" || n.kind == "StructInit") {
                        const float boxTop = nextTop;
                        const float boxBot = footY - outStripH - 7.0f * z;
                        const float boxH = std::max(28.0f * z, boxBot - boxTop);
                        const float boxX = ns.x + 10.0f * z;
                        const float boxW = nw - 20.0f * z;
                        appendRoundedRect(nodeMesh, { boxX, boxTop }, { boxW, boxH }, 6.0f * z, 6.0f * z, rgbaPremul(4, 12, 24, 248));
                        appendRoundedBorder(nodeMesh, { boxX, boxTop }, { boxW, boxH }, 6.0f * z, 1.0f, rgbaPremul(20, 83, 92, 220));

                        std::string targetSummary = n.attrs.count("inspectedSummary") ? n.attrs.at("inspectedSummary") : "";
                        if (targetSummary.empty()) {
                            std::string refType = n.attrs.count("varType") ? n.attrs.at("varType") : "";
                            std::string refVar = n.attrs.count("varName") ? n.attrs.at("varName") : "";
                            std::string fn = n.attrs.count("fName") ? n.attrs.at("fName") : "";
                            if (n.kind == "Struct" || n.kind == "StructInit") {
                                std::string fs = n.attrs.count("fieldsSpec") ? n.attrs.at("fieldsSpec") : "";
                                targetSummary = fs.empty() ? "Struct schema (click + Field or edit Fields)" : fs;
                            } else if (n.kind == "InspectedValue") {
                                targetSummary = refVar.empty() ? (refType.empty() ? "Wire instance or set var/type" : ("Type: " + refType)) : ("Var: " + refVar);
                            } else {
                                targetSummary = (refVar.empty() ? (refType.empty() ? "DUMMY" : ("DUMMY " + refType)) : ("LIVE " + refVar))
                                    + " -> " + (fn.empty() ? "pick func" : fn + "()");
                            }
                        }
                        std::istringstream iss(targetSummary);
                        std::string ln;
                        size_t li = 0;
                        while (std::getline(iss, ln) && li < 3) {
                            const float ty = boxTop + 13.0f * z + static_cast<float>(li) * 13.0f * z;
                            if (ty > boxTop + boxH - 3.0f * z) break;
                            if (ln.size() > 36) ln = ln.substr(0, 33) + "...";
                            const auto col = (li == 0) ? rgbaPremul(94, 234, 212, 255) : rgbaPremul(203, 213, 225, 255);
                            nodeTextQueue.push_back({ { boxX + 7.0f * z, ty }, ln, col, microSz, li == 0, true });
                            ++li;
                        }
                    }
                }

                // Mini response / return-pin output display strictly INSIDE the node on the LEFT side
                if (showOutStrip || !n.lastValue.empty()) {
                    const float outY = footY - 22.0f * z;
                    const float outX = ns.x + 10.0f * z;
                    const float outW = nw - 20.0f * z;
                    const float outH = 17.5f * z;
                    const bool hasRet = !n.lastValue.empty();
                    const bool hasResp = !n.execOutput.empty();
                    const bool dupSame = (hasRet && hasResp && n.execOutput == n.lastValue);
                    const bool showRightResp = hasResp && !dupSame;

                    float cursorX = outX;
                    if (hasRet) {
                        std::string retTxt = n.lastValue;
                        const bool changed = (!n.prevValue.empty() && n.prevValue != n.lastValue);
                        if (changed) retTxt = n.prevValue + " -> " + n.lastValue;
                        std::string retLabel = "ret: " + retTxt;
                        const float maxRetW = showRightResp ? (outW * 0.50f) : outW;
                        const size_t maxRetChars = static_cast<size_t>(std::max<int>(10, static_cast<int>((maxRetW - 12.0f * z) / std::max(5.0f, 6.2f * z))));
                        if (retLabel.size() > maxRetChars) retLabel = retLabel.substr(0, maxRetChars > 3 ? maxRetChars - 3 : maxRetChars) + "...";
                        const float rw = std::min(maxRetW, std::max(44.0f * z, static_cast<float>(retLabel.size()) * 6.3f * z + 14.0f * z));
                        appendRoundedRect(nodeMesh, { cursorX, outY }, { rw, outH }, 4.5f * z, 4.5f * z,
                            changed ? rgbaPremul(6, 78, 59, 240) : rgbaPremul(12, 42, 68, 240));
                        appendRoundedBorder(nodeMesh, { cursorX, outY }, { rw, outH }, 4.5f * z, 1.0f,
                            changed ? rgbaPremul(16, 185, 129, 255) : rgbaPremul(56, 189, 248, 220));
                        nodeTextQueue.push_back({ { cursorX + 6.0f * z, outY + 12.5f * z }, retLabel,
                            changed ? rgbaPremul(110, 231, 183, 255) : rgbaPremul(186, 230, 253, 255), microSz, true, true });
                        cursorX += rw + 5.0f * z;
                    }
                    const float remW = (outX + outW) - cursorX;
                    if ((!hasRet || showRightResp) && remW > 32.0f * z) {
                        const auto oBg = n.hasError ? rgbaPremul(50, 12, 18, 235)
                            : (hasResp ? rgbaPremul(6, 36, 32, 235) : rgbaPremul(8, 14, 26, 230));
                        const auto oBrd = n.hasError ? rgbaPremul(225, 29, 72, 190)
                            : (hasResp ? rgbaPremul(16, 185, 129, 175) : rgbaPremul(30, 41, 59, 200));
                        const auto oTxtCol = n.hasError ? rgbaPremul(254, 202, 202, 255)
                            : (hasResp ? rgbaPremul(110, 231, 183, 255) : rgbaPremul(100, 116, 139, 255));
                        appendRoundedRect(nodeMesh, { cursorX, outY }, { remW, outH }, 4.5f * z, 4.5f * z, oBg);
                        appendRoundedBorder(nodeMesh, { cursorX, outY }, { remW, outH }, 4.5f * z, 1.0f, oBrd);
                        std::string dispOut = hasResp ? ("> " + n.execOutput) : "> (no output yet)";
                        for (char& ch : dispOut) if (ch == '\n' || ch == '\r') ch = ' ';
                        const size_t maxOutChars = static_cast<size_t>(std::max<int>(10, static_cast<int>((remW - 12.0f * z) / std::max(5.0f, 6.2f * z))));
                        if (dispOut.size() > maxOutChars) dispOut = dispOut.substr(0, maxOutChars > 3 ? maxOutChars - 3 : maxOutChars) + "...";
                        nodeTextQueue.push_back({ { cursorX + 6.0f * z, outY + 12.5f * z }, dispOut, oTxtCol, microSz, false, true });
                    }
                }

                // Footer divider line
                appendSegment(nodeMesh, { ns.x + 8.0f * z, footY }, { ns.x + nw - 8.0f * z, footY }, 1.0f, rgbaPremul(30, 48, 80, 180));

                // Left Footer: Per-node execution timer pill
                const std::string timerTxt = formatMs(n.lastExecMs);
                const bool timedOk = (n.lastExecMs >= 0.0 && !n.hasError);
                const auto tBg = n.hasError ? rgbaPremul(69, 10, 10, 220) : (timedOk ? rgbaPremul(6, 78, 59, 200) : rgbaPremul(15, 23, 42, 220));
                const auto tBorder = n.hasError ? rgbaPremul(248, 113, 113, 220) : (timedOk ? rgbaPremul(16, 185, 129, 220) : rgbaPremul(51, 65, 85, 200));
                const auto tTextCol = n.hasError ? rgbaPremul(254, 202, 202, 255) : (timedOk ? rgbaPremul(110, 231, 183, 255) : rgbaPremul(148, 163, 184, 255));
                const float tPillW = std::max(64.0f, static_cast<float>(timerTxt.size()) * 6.4f + 22.0f) * z;
                const float tPillH = 20.0f * z;
                const float tPillX = ns.x + 10.0f * z;
                const float tPillY = footY + 6.0f * z;
                appendRoundedRect(nodeMesh, { tPillX, tPillY }, { tPillW, tPillH }, 7.0f * z, 7.0f * z, tBg);
                appendRoundedBorder(nodeMesh, { tPillX, tPillY }, { tPillW, tPillH }, 7.0f * z, 1.0f, tBorder);
                appendCircle(nodeMesh, { tPillX + 9.0f * z, tPillY + tPillH * 0.5f }, 3.0f * z, tBorder);
                nodeTextQueue.push_back({ { tPillX + 16.0f * z, tPillY + 13.5f * z }, timerTxt, tTextCol, microSz, timedOk });

                // Right Footer: Interactive Compile / Run / Set runtime pill button
                const std::string actLbl = getNodeActionLabel(n);
                if (!actLbl.empty()) {
                    const float bW = 72.0f * z;
                    const float bH = 20.0f * z;
                    const float bX = ns.x + nw - bW - 10.0f * z;
                    const float bY = footY + 6.0f * z;
                    const bool actHov = (hoverActionNodeId_ == n.id);
                    const bool isCompileBtn = (n.kind == "CodeNode" || n.kind == "FuncInit");
                    auto actBg = isCompileBtn
                        ? (actHov ? rgbaPremul(109, 40, 217, 255) : rgbaPremul(76, 29, 149, 235))
                        : (actHov ? rgbaPremul(5, 150, 105, 255) : rgbaPremul(6, 95, 70, 235));
                    auto actBrd = isCompileBtn ? rgbaPremul(167, 139, 250, 255) : rgbaPremul(52, 211, 153, 255);
                    if (n.kind.find("Create") != std::string::npos || n.kind == "GpuBuffer") {
                        actBg = actHov ? rgbaPremul(2, 132, 199, 255) : rgbaPremul(12, 74, 110, 235);
                        actBrd = rgbaPremul(56, 189, 248, 255);
                    }
                    appendRoundedRect(nodeMesh, { bX, bY }, { bW, bH }, 7.0f * z, 7.0f * z, actBg);
                    appendRoundedBorder(nodeMesh, { bX, bY }, { bW, bH }, 7.0f * z, actHov ? 1.5f : 1.0f, actBrd);
                    nodeTextQueue.push_back({ { bX + bW * 0.5f, bY + 13.5f * z }, actLbl, rgbaPremul(248, 250, 252, 255), microSz, true, false, 1 });
                }
            }

            // Flush THIS node's geometry immediately followed by THIS node's text for true painter's z-ordering
            Rml::Geometry nodeGeom = rm->MakeGeometry(std::move(nodeMesh));
            nodeGeom.Render(origin);

            if (fe) {
                for (const auto& td : nodeTextQueue) {
                    const Rml::String family = td.mono ? "Consolas" : "Segoe UI";
                    Rml::FontFaceHandle fh = fe->GetFontFaceHandle(family, Rml::Style::FontStyle::Normal,
                        td.bold ? Rml::Style::FontWeight::Bold : Rml::Style::FontWeight::Normal, td.fontSize);
                    if (!fh && td.mono) {
                        fh = fe->GetFontFaceHandle("Segoe UI", Rml::Style::FontStyle::Normal, Rml::Style::FontWeight::Normal, td.fontSize);
                    }
                    if (!fh) continue;
                    Rml::Vector2f drawPos = td.pos;
                    if (td.align != 0) {
                        const float strW = static_cast<float>(fe->GetStringWidth(fh, td.text, tsc));
                        if (td.align == 1) drawPos.x -= strW * 0.5f;
                        else if (td.align == 2) drawPos.x -= strW;
                    }
                    Rml::TexturedMeshList tms;
                    fe->GenerateString(*rm, fh, 1, td.text, drawPos, td.col, 1.0f, tsc, tms);
                    for (auto& tm : tms) {
                        Rml::Geometry tg = rm->MakeGeometry(std::move(tm.mesh));
                        tg.Render(origin, tm.texture);
                    }
                }
            }
        }

        rm->SetScissorRegion(prevScissor);
    }

private:
    FlowWorkshopModel* model_ = nullptr;
    bool isPanning_ = false;
    bool draggingNode_ = false;
    bool draggingWire_ = false;
    std::string dragNodeId_;
    Rml::Vector2f dragNodeOffset_{ 0.0f, 0.0f };
    Rml::Vector2f panAnchorMouse_{ 0.0f, 0.0f };
    Rml::Vector2f panOrigin_{ 0.0f, 0.0f };
    Rml::Vector2f lastMouseScreen_{ 0.0f, 0.0f };
    CanvasPinHit wireStartPin_;
    Rml::Vector2f wireStartWorld_{ 0.0f, 0.0f };
    Rml::Vector2f wireDragEndWorld_{ 0.0f, 0.0f };
    std::string hoverNodeId_;
    std::string hoverActionNodeId_;
    std::string hoverHdrNodeId_;
    int hoverHdrBtnKind_ = 0; // 1=minimize, 2=expand, 3=close
    std::string activeInlineEditNodeId_;
    std::string activeInlineFieldNodeId_;
    std::string activeInlineFieldKey_;
    std::string hoverFieldNodeId_;
    std::string hoverFieldKey_;
    bool hoverFieldIsSearch_ = false;
    CanvasPinHit hoverPin_;

    static void computeFieldWorldRect(const GraphNodeItem& n, const FlowWorkshopModel::NodeFieldSpec& sp, size_t idx,
                                      float& outBoxX, float& outBoxY, float& outBoxW, float& outBoxH,
                                      float& outFindX, float& outFindW) {
        const size_t maxRows = std::max<size_t>(1, std::max(n.inPins.size(), n.outPins.size()));
        const float topY = n.y + 44.0f + static_cast<float>(maxRows) * 22.0f + 2.0f;
        outBoxX = n.x + 68.0f;
        outBoxY = topY + static_cast<float>(idx) * 24.0f;
        outBoxH = 20.0f;
        const float rightEdge = n.x + n.w - 10.0f;
        if (sp.hasTypeSearch) {
            outFindW = 40.0f;
            outFindX = rightEdge - outFindW;
            outBoxW = std::max(44.0f, (outFindX - 4.0f) - outBoxX);
        } else {
            outFindW = 0.0f;
            outFindX = rightEdge;
            outBoxW = std::max(44.0f, rightEdge - outBoxX);
        }
    }

    bool hitTestFieldBox(const GraphNodeItem& n, Rml::Vector2f world,
                         std::string& outAttrKey, bool& outIsSearch, std::string& outSearchSec) const {
        if (n.isMinimized) return false;
        const auto specs = FlowWorkshopModel::getNodeFieldSpecs(n);
        for (size_t i = 0; i < specs.size(); ++i) {
            float bx, by, bw, bh, fx, fw;
            computeFieldWorldRect(n, specs[i], i, bx, by, bw, bh, fx, fw);
            if (world.y >= by && world.y <= by + bh) {
                if (specs[i].hasTypeSearch && fw > 0.0f && world.x >= fx && world.x <= fx + fw) {
                    outAttrKey = specs[i].attrKey;
                    outIsSearch = true;
                    outSearchSec = specs[i].searchSection;
                    return true;
                }
                if (world.x >= bx && world.x <= bx + bw) {
                    outAttrKey = specs[i].attrKey;
                    outIsSearch = false;
                    outSearchSec = specs[i].searchSection;
                    return true;
                }
            }
        }
        return false;
    }

    std::string getConnectedPinSourceLabel(const GraphNodeItem& n, const std::string& pinName) const {
        if (!model_ || pinName.empty()) return "";
        for (const auto& w : model_->wires) {
            if (!w.isSignal && w.dstNode == n.id && w.dstPin == pinName) {
                if (const GraphNodeItem* src = model_->findNode(w.srcNode)) {
                    if (src->attrs.count("varName") && !src->attrs.at("varName").empty()) return src->attrs.at("varName");
                    if (src->attrs.count("name") && !src->attrs.at("name").empty()) return src->attrs.at("name");
                    if (src->attrs.count("fName") && !src->attrs.at("fName").empty()) return src->attrs.at("fName");
                    return src->kind;
                }
                return w.srcNode;
            }
        }
        return "";
    }
    int hoverWireIdx_ = -1;
    int hoverSpliceWireIdx_ = -1;
    std::string activeCursor_;

    void setCanvasCursor(const char* name) {
        if (!name || activeCursor_ == name) return;
        activeCursor_ = name;
        SetProperty(Rml::PropertyId::Cursor, Rml::Property(name, Rml::Unit::STRING));
        if (auto* sys = Rml::GetSystemInterface()) {
            sys->SetMouseCursor(name);
        }
        if (auto* ctx = GetContext()) {
            ctx->EnableMouseCursor(true);
        }
    }

    std::vector<size_t> orderedNodeIndices() const {
        std::vector<size_t> order;
        if (!model_) return order;
        order.reserve(model_->nodes.size());
        auto priorityOf = [&](const GraphNodeItem& n) -> int {
            if (n.id == activeInlineEditNodeId_) return 3;
            if (n.id == model_->selectedNodeId) return 2;
            if (n.id == hoverNodeId_) return 1;
            return 0;
        };
        for (int prio = 0; prio <= 3; ++prio) {
            for (size_t i = 0; i < model_->nodes.size(); ++i) {
                if (priorityOf(model_->nodes[i]) == prio) order.push_back(i);
            }
        }
        return order;
    }

    static bool hitTestCodeBox(const GraphNodeItem& n, Rml::Vector2f world) {
        if (n.isMinimized) return false;
        const bool isCodeCard = (n.kind == "CodeNode" || n.kind == "FuncInit" || n.kind == "InlineCode");
        if (!isCodeCard) return false;
        const float outStripH = FlowWorkshopModel::hasOutputStrip(n.kind) ? 24.0f : 0.0f;
        const size_t maxRows = std::max<size_t>(1, std::max(n.inPins.size(), n.outPins.size()));
        const float codeTopY = n.y + 44.0f + static_cast<float>(maxRows) * 22.0f + 2.0f;
        const float codeBotY = n.y + n.h - 32.0f - outStripH - 7.0f;
        const float codeX0 = n.x + 10.0f;
        const float codeX1 = n.x + n.w - 10.0f;
        return world.x >= codeX0 && world.x <= codeX1 && world.y >= codeTopY && world.y <= codeBotY;
    }

    int hitTestHeaderButton(Rml::Vector2f world, std::string& outNodeId) const {
        outNodeId.clear();
        if (!model_) return 0;
        const auto order = orderedNodeIndices();
        for (int oi = static_cast<int>(order.size()) - 1; oi >= 0; --oi) {
            const GraphNodeItem& n = model_->nodes[order[oi]];
            if (world.y < n.y + 4.0f || world.y > n.y + 25.0f) continue;
            if (world.x >= n.x + n.w - 25.0f && world.x <= n.x + n.w - 5.0f) {
                outNodeId = n.id;
                return 3; // close
            }
            const bool isCodeCard = (n.kind == "CodeNode" || n.kind == "FuncInit" || n.kind == "InlineCode");
            if (isCodeCard && world.x >= n.x + n.w - 45.0f && world.x <= n.x + n.w - 25.0f) {
                outNodeId = n.id;
                return 2; // expand / fullscreen
            }
            const float minLeft = n.x + n.w - (isCodeCard ? 65.0f : 45.0f);
            const float minRight = minLeft + 20.0f;
            if (world.x >= minLeft && world.x <= minRight) {
                outNodeId = n.id;
                return 1; // minimize
            }
        }
        return 0;
    }

    static std::string getNodeActionLabel(const GraphNodeItem& n) {
        if (n.kind == "CodeNode" || n.kind == "FuncInit") return n.isCompiled ? "Recompile" : "Compile";
        if (n.kind == "InlineCode" || n.kind == "CallFunc" || n.kind == "FunctionCall" ||
            n.kind == "GraphFuncCall" || n.kind == "Start" || n.kind == "IfElse" ||
            n.kind == "ForLoop" || n.kind == "WhileLoop" || n.kind == "GpuDispatch" ||
            n.kind == "InspectedFunc") return "Run";
        if (n.kind == "Struct" || n.kind == "StructInit") return "+ Field";
        if (n.kind == "InspectedValue") return "Inspect";
        if (n.kind == "CreateVar" || n.kind == "UseVar" || n.kind == "GpuUseVar" ||
            n.kind == "CreateArray" || n.kind == "CreateVector" ||
            n.kind == "CreateMatrix" || n.kind == "GpuBuffer") return "Set";
        return "";
    }

    std::string hitTestActionButton(Rml::Vector2f world) const {
        if (!model_) return "";
        const auto order = orderedNodeIndices();
        for (int oi = static_cast<int>(order.size()) - 1; oi >= 0; --oi) {
            const GraphNodeItem& n = model_->nodes[order[oi]];
            if (n.isMinimized) continue;
            if (getNodeActionLabel(n).empty()) continue;
            const float bx0 = n.x + n.w - 82.0f;
            const float by0 = n.y + n.h - 28.0f;
            const float bx1 = n.x + n.w - 8.0f;
            const float by1 = n.y + n.h - 4.0f;
            if (world.x >= bx0 && world.x <= bx1 && world.y >= by0 && world.y <= by1) {
                return n.id;
            }
        }
        return "";
    }

    void zoomAroundScreenPoint(Rml::Vector2f screenPt, float factor) {
        if (!model_) return;
        const Rml::Vector2f origin = GetAbsoluteOffset();
        const float oldTarget = std::max(0.25f, model_->targetZoom);
        const float newTarget = std::max(0.25f, std::min(2.5f, oldTarget * factor));
        const float localX = screenPt.x - origin.x;
        const float localY = screenPt.y - origin.y;
        const float worldX = (localX - model_->targetPanX) / oldTarget;
        const float worldY = (localY - model_->targetPanY) / oldTarget;
        model_->targetZoom = newTarget;
        model_->targetPanX = localX - worldX * newTarget;
        model_->targetPanY = localY - worldY * newTarget;
        model_->dirty = true;
        model_->dirtyCachedToDisk = false;
    }

    void updateSpliceHover(const GraphNodeItem& node, bool shiftDown) {
        hoverSpliceWireIdx_ = -1;
        if (!model_ || shiftDown || !spliceWireOnDrop) return;
        const Rml::Vector2f center{ node.x + node.w * 0.5f, node.y + node.h * 0.5f };
        for (int wi = static_cast<int>(model_->wires.size()) - 1; wi >= 0; --wi) {
            const auto& w = model_->wires[wi];
            if (w.srcNode == node.id || w.dstNode == node.id) continue;
            Rml::Vector2f p0, p3;
            if (!getPinWorldPos(w.srcNode, w.srcPin, true, p0) || !getPinWorldPos(w.dstNode, w.dstPin, false, p3)) continue;
            const float dx = std::max(45.0f, std::abs(p3.x - p0.x) * 0.5f);
            const Rml::Vector2f p1{ p0.x + dx, p0.y }, p2{ p3.x - dx, p3.y };
            for (int s = 1; s < 16; ++s) {
                float t = static_cast<float>(s) / 16.0f;
                float u = 1.0f - t;
                float bx = u*u*u*p0.x + 3*u*u*t*p1.x + 3*u*t*t*p2.x + t*t*t*p3.x;
                float by = u*u*u*p0.y + 3*u*u*t*p1.y + 3*u*t*t*p2.y + t*t*t*p3.y;
                if (bx >= node.x - 10.0f && bx <= node.x + node.w + 10.0f &&
                    by >= node.y - 10.0f && by <= node.y + node.h + 10.0f) {
                    hoverSpliceWireIdx_ = wi;
                    return;
                }
            }
        }
    }

    void trySpliceNodeIntoWire(const GraphNodeItem& node, int wireIdx) {
        if (!model_ || wireIdx < 0 || wireIdx >= static_cast<int>(model_->wires.size())) return;
        const GraphWireItem oldW = model_->wires[wireIdx];
        std::string inPin, outPin;
        for (const auto& ip : node.inPins) { if (ip.isSignal == oldW.isSignal) { inPin = ip.name; break; } }
        for (const auto& op : node.outPins) { if (op.isSignal == oldW.isSignal) { outPin = op.name; break; } }
        if (inPin.empty() || outPin.empty()) return;
        model_->wires.erase(model_->wires.begin() + wireIdx);
        model_->wires.push_back({ oldW.srcNode, oldW.srcPin, node.id, inPin, oldW.isSignal });
        model_->wires.push_back({ node.id, outPin, oldW.dstNode, oldW.dstPin, oldW.isSignal });
        model_->dirty = true;
        model_->dirtyCachedToDisk = false;
    }

    bool getPinWorldPos(const std::string& nodeId, const std::string& pinName, bool isOut, Rml::Vector2f& outPos) const {
        if (!model_) return false;
        const GraphNodeItem* n = model_->findNode(nodeId);
        if (!n) return false;
        const auto& pins = isOut ? n->outPins : n->inPins;
        for (const auto& p : pins) {
            if (p.name == pinName) {
                outPos = { n->x + p.relX, n->y + p.relY };
                return true;
            }
        }
        if (!pins.empty()) {
            outPos = { n->x + pins[0].relX, n->y + pins[0].relY };
            return true;
        }
        return false;
    }

    CanvasPinHit hitTestPin(Rml::Vector2f world) const {
        if (!model_) return {};
        const float rSq = 12.0f * 12.0f;
        const auto order = orderedNodeIndices();
        for (int oi = static_cast<int>(order.size()) - 1; oi >= 0; --oi) {
            const auto& n = model_->nodes[order[oi]];
            for (const auto& p : n.inPins) {
                float dx = world.x - (n.x + p.relX);
                float dy = world.y - (n.y + p.relY);
                if (dx * dx + dy * dy <= rSq) return { n.id, p.name, false, p.isSignal };
            }
            for (const auto& p : n.outPins) {
                float dx = world.x - (n.x + p.relX);
                float dy = world.y - (n.y + p.relY);
                if (dx * dx + dy * dy <= rSq) return { n.id, p.name, true, p.isSignal };
            }
        }
        return {};
    }

    int hitTestWire(Rml::Vector2f world) const {
        if (!model_) return -1;
        for (int wi = static_cast<int>(model_->wires.size()) - 1; wi >= 0; --wi) {
            const auto& w = model_->wires[wi];
            Rml::Vector2f p0, p3;
            if (!getPinWorldPos(w.srcNode, w.srcPin, true, p0) || !getPinWorldPos(w.dstNode, w.dstPin, false, p3)) continue;
            const float dx = std::max(48.0f, std::abs(p3.x - p0.x) * 0.5f);
            const Rml::Vector2f p1{ p0.x + dx, p0.y };
            const Rml::Vector2f p2{ p3.x - dx, p3.y };
            for (int s = 0; s <= 16; ++s) {
                float t = static_cast<float>(s) / 16.0f;
                float u = 1.0f - t;
                float bx = u*u*u*p0.x + 3*u*u*t*p1.x + 3*u*t*t*p2.x + t*t*t*p3.x;
                float by = u*u*u*p0.y + 3*u*u*t*p1.y + 3*u*t*t*p2.y + t*t*t*p3.y;
                if ((world.x - bx) * (world.x - bx) + (world.y - by) * (world.y - by) <= 10.0f * 10.0f) {
                    return wi;
                }
            }
        }
        return -1;
    }

    static void appendSegment(Rml::Mesh& mesh, Rml::Vector2f a, Rml::Vector2f b, float thickness, Rml::ColourbPremultiplied col) {
        const float dx = b.x - a.x;
        const float dy = b.y - a.y;
        const float len = std::sqrt(dx * dx + dy * dy);
        if (len < 0.001f) return;
        const float nx = (-dy / len) * (thickness * 0.5f);
        const float ny = (dx / len) * (thickness * 0.5f);

        const int base = static_cast<int>(mesh.vertices.size());
        mesh.vertices.push_back({ { a.x + nx, a.y + ny }, col, { 0.0f, 0.0f } });
        mesh.vertices.push_back({ { a.x - nx, a.y - ny }, col, { 0.0f, 0.0f } });
        mesh.vertices.push_back({ { b.x - nx, b.y - ny }, col, { 0.0f, 0.0f } });
        mesh.vertices.push_back({ { b.x + nx, b.y + ny }, col, { 0.0f, 0.0f } });
        mesh.indices.push_back(base + 0);
        mesh.indices.push_back(base + 1);
        mesh.indices.push_back(base + 2);
        mesh.indices.push_back(base + 0);
        mesh.indices.push_back(base + 2);
        mesh.indices.push_back(base + 3);
    }

    static void appendCircle(Rml::Mesh& mesh, Rml::Vector2f c, float r, Rml::ColourbPremultiplied col, int segs = 12) {
        if (r <= 0.1f) return;
        const int base = static_cast<int>(mesh.vertices.size());
        mesh.vertices.push_back({ c, col, { 0.0f, 0.0f } });
        constexpr float kTwoPi = 6.283185307f;
        for (int i = 0; i <= segs; ++i) {
            const float a = kTwoPi * (static_cast<float>(i) / static_cast<float>(segs));
            mesh.vertices.push_back({ { c.x + std::cos(a) * r, c.y + std::sin(a) * r }, col, { 0.0f, 0.0f } });
        }
        for (int i = 0; i < segs; ++i) {
            mesh.indices.push_back(base);
            mesh.indices.push_back(base + 1 + i);
            mesh.indices.push_back(base + 2 + i);
        }
    }

    static std::vector<Rml::Vector2f> buildRoundedPerimeter(Rml::Vector2f pos, Rml::Vector2f sz, float rTop, float rBot, int segs = 6) {
        const float maxR = std::min(sz.x * 0.45f, sz.y * 0.45f);
        const float rt = std::max(0.0f, std::min(rTop, maxR));
        const float rb = std::max(0.0f, std::min(rBot, maxR));
        std::vector<Rml::Vector2f> pts;
        pts.reserve(4 * (segs + 1));
        constexpr float kHalfPi = 1.570796327f;

        auto pushArc = [&](Rml::Vector2f c, float r, float a0) {
            if (r <= 0.25f) {
                pts.push_back(c);
                return;
            }
            for (int i = 0; i <= segs; ++i) {
                const float a = a0 + kHalfPi * (static_cast<float>(i) / static_cast<float>(segs));
                pts.push_back({ c.x + std::cos(a) * r, c.y + std::sin(a) * r });
            }
        };

        // Top-left -> Top-right -> Bottom-right -> Bottom-left (clockwise in screen space)
        pushArc({ pos.x + rt, pos.y + rt }, rt, 2.0f * kHalfPi);
        pushArc({ pos.x + sz.x - rt, pos.y + rt }, rt, 3.0f * kHalfPi);
        pushArc({ pos.x + sz.x - rb, pos.y + sz.y - rb }, rb, 0.0f);
        pushArc({ pos.x + rb, pos.y + sz.y - rb }, rb, kHalfPi);
        return pts;
    }

    static void appendRoundedRect(Rml::Mesh& mesh, Rml::Vector2f pos, Rml::Vector2f sz, float rTop, float rBot, Rml::ColourbPremultiplied col, int segs = 6) {
        if (sz.x <= 0.1f || sz.y <= 0.1f) return;
        const auto pts = buildRoundedPerimeter(pos, sz, rTop, rBot, segs);
        if (pts.size() < 3) return;
        const int base = static_cast<int>(mesh.vertices.size());
        const Rml::Vector2f center{ pos.x + sz.x * 0.5f, pos.y + sz.y * 0.5f };
        mesh.vertices.push_back({ center, col, { 0.0f, 0.0f } });
        for (const auto& p : pts) {
            mesh.vertices.push_back({ p, col, { 0.0f, 0.0f } });
        }
        const int count = static_cast<int>(pts.size());
        for (int i = 0; i < count; ++i) {
            mesh.indices.push_back(base);
            mesh.indices.push_back(base + 1 + i);
            mesh.indices.push_back(base + 1 + ((i + 1) % count));
        }
    }

    static void appendRoundedBorder(Rml::Mesh& mesh, Rml::Vector2f pos, Rml::Vector2f sz, float r, float thickness, Rml::ColourbPremultiplied col, int segs = 6) {
        if (sz.x <= 0.1f || sz.y <= 0.1f) return;
        const auto pts = buildRoundedPerimeter(pos, sz, r, r, segs);
        if (pts.size() < 3) return;
        const size_t n = pts.size();
        for (size_t i = 0; i < n; ++i) {
            appendSegment(mesh, pts[i], pts[(i + 1) % n], thickness, col);
        }
    }

    static void appendBezierWire(Rml::Mesh& mesh, Rml::Vector2f p0, Rml::Vector2f p3, float thickness, Rml::ColourbPremultiplied col) {
        const float dx = std::max(45.0f, std::abs(p3.x - p0.x) * 0.5f);
        const Rml::Vector2f p1{ p0.x + dx, p0.y };
        const Rml::Vector2f p2{ p3.x - dx, p3.y };
        Rml::Vector2f prev = p0;
        constexpr int STEPS = 20;
        for (int i = 1; i <= STEPS; ++i) {
            float t = static_cast<float>(i) / static_cast<float>(STEPS);
            float u = 1.0f - t;
            Rml::Vector2f cur{
                u*u*u*p0.x + 3*u*u*t*p1.x + 3*u*t*t*p2.x + t*t*t*p3.x,
                u*u*u*p0.y + 3*u*u*t*p1.y + 3*u*t*t*p2.y + t*t*t*p3.y
            };
            appendSegment(mesh, prev, cur, thickness, col);
            prev = cur;
        }
    }
};

} // namespace flow_rml
