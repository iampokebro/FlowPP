#pragma once

#include <dwrite.h>
#include <wrl/client.h>

#include <algorithm>
#include <cctype>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <filesystem>
#include <memory>
#include <string>
#include <unordered_map>
#include <vector>

#include <RmlUi/Core/CallbackTexture.h>
#include <RmlUi/Core/Core.h>
#include <RmlUi/Core/FontEngineInterface.h>
#include <RmlUi/Core/MeshUtilities.h>
#include <RmlUi/Core/RenderManager.h>

namespace flow_rml {

inline std::wstring utf8ToWide(const std::string& utf8) {
    if (utf8.empty()) return {};
    int needed = MultiByteToWideChar(CP_UTF8, 0, utf8.data(), static_cast<int>(utf8.size()), nullptr, 0);
    if (needed <= 0) return {};
    std::wstring out(needed, L'\0');
    MultiByteToWideChar(CP_UTF8, 0, utf8.data(), static_cast<int>(utf8.size()), out.data(), needed);
    return out;
}

inline size_t nextUtf8Codepoint(const char* ptr, const char* end, char32_t& outCp) {
    const unsigned char* s = reinterpret_cast<const unsigned char*>(ptr);
    const unsigned char* e = reinterpret_cast<const unsigned char*>(end);
    if (s >= e) { outCp = 0; return 0; }
    unsigned char b0 = s[0];
    if (b0 < 0x80) {
        outCp = b0;
        return 1;
    }
    if ((b0 & 0xE0) == 0xC0 && s + 1 < e) {
        outCp = ((b0 & 0x1F) << 6) | (s[1] & 0x3F);
        return 2;
    }
    if ((b0 & 0xF0) == 0xE0 && s + 2 < e) {
        outCp = ((b0 & 0x0F) << 12) | ((s[1] & 0x3F) << 6) | (s[2] & 0x3F);
        return 3;
    }
    if ((b0 & 0xF8) == 0xF0 && s + 3 < e) {
        outCp = ((b0 & 0x07) << 18) | ((s[1] & 0x3F) << 12) | ((s[2] & 0x3F) << 6) | (s[3] & 0x3F);
        return 4;
    }
    outCp = 0xFFFD;
    return 1;
}

class FlowFontEngineWin32 final : public Rml::FontEngineInterface {
public:
    static constexpr int ATLAS_SIZE = 256;

    struct GlyphEntry {
        uint16_t glyphIndex = 0;
        int pageIndex = -1;
        int width = 0;
        int height = 0;
        int bearingX = 0;
        int bearingY = 0;
        float advance = 0.0f;
        float u0 = 0.0f, v0 = 0.0f, u1 = 0.0f, v1 = 0.0f;
        bool rasterized = false;
    };

    struct AtlasPage {
        std::vector<Rml::byte> pixels;
        int cursorX = 2;
        int cursorY = 2;
        int rowHeight = 0;
        bool lockedUploaded = false;
        Rml::CallbackTexture texture;
        Rml::RenderManager* boundRenderManager = nullptr;

        AtlasPage() : pixels(static_cast<size_t>(ATLAS_SIZE) * ATLAS_SIZE * 4, 0) {}
    };

    struct SizedFontFace {
        uint64_t id = 0;
        Microsoft::WRL::ComPtr<IDWriteFontFace> face;
        Rml::FontMetrics metrics{};
        float emSize = 14.0f;
        float scale = 1.0f; // emSize / designUnitsPerEm
        int version = 1;
        std::vector<std::unique_ptr<AtlasPage>> pages;
        std::unordered_map<uint32_t, GlyphEntry> codepointCache;
    };

    void Initialize() override {
        if (!dwFactory_) {
            DWriteCreateFactory(DWRITE_FACTORY_TYPE_SHARED, __uuidof(IDWriteFactory),
                reinterpret_cast<IUnknown**>(dwFactory_.GetAddressOf()));
        }
        if (dwFactory_ && !sysCollection_) {
            dwFactory_->GetSystemFontCollection(sysCollection_.GetAddressOf(), FALSE);
        }
    }

    void Shutdown() override {
        ReleaseFontResources();
        fileFaces_.clear();
        sysCollection_.Reset();
        dwFactory_.Reset();
    }

    bool LoadFontFace(const Rml::String& file_name, int face_index, bool /*fallback_face*/, Rml::Style::FontWeight /*weight*/) override {
        return LoadFontFace(file_name, face_index, "", Rml::Style::FontStyle::Normal, Rml::Style::FontWeight::Normal, false);
    }

    bool LoadFontFace(const Rml::String& file_name, int face_index, const Rml::String& font_family,
        Rml::Style::FontStyle /*style*/, Rml::Style::FontWeight /*weight*/, bool /*fallback_face*/) override
    {
        Initialize();
        if (!dwFactory_) return false;
        std::wstring wPath = utf8ToWide(file_name);
        Microsoft::WRL::ComPtr<IDWriteFontFile> fontFile;
        if (FAILED(dwFactory_->CreateFontFileReference(wPath.c_str(), nullptr, fontFile.GetAddressOf()))) {
            return false;
        }
        BOOL supported = FALSE;
        DWRITE_FONT_FILE_TYPE fileType = DWRITE_FONT_FILE_TYPE_UNKNOWN;
        DWRITE_FONT_FACE_TYPE faceType = DWRITE_FONT_FACE_TYPE_UNKNOWN;
        UINT32 numFaces = 0;
        if (FAILED(fontFile->Analyze(&supported, &fileType, &faceType, &numFaces)) || !supported) {
            return false;
        }
        IDWriteFontFile* files[] = { fontFile.Get() };
        Microsoft::WRL::ComPtr<IDWriteFontFace> face;
        if (FAILED(dwFactory_->CreateFontFace(faceType, 1, files, static_cast<UINT32>(face_index), DWRITE_FONT_SIMULATIONS_NONE, face.GetAddressOf()))) {
            return false;
        }
        std::string key = Rml::StringUtilities::ToLower(font_family.empty() ? std::filesystem::path(file_name).stem().string() : font_family);
        fileFaces_[key] = face;
        return true;
    }

    bool LoadFontFace(Rml::Span<const Rml::byte> /*data*/, int /*face_index*/, const Rml::String& /*font_family*/,
        Rml::Style::FontStyle /*style*/, Rml::Style::FontWeight /*weight*/, bool /*fallback_face*/) override
    {
        // Map memory-loaded fonts (e.g., rmlui-debugger-font) cleanly to system Consolas fallback
        return true;
    }

    Rml::FontFaceHandle GetFontFaceHandle(const Rml::String& family, Rml::Style::FontStyle style,
        Rml::Style::FontWeight weight, int size) override
    {
        Initialize();
        if (size <= 0) size = 13;

        std::string cacheKey = Rml::StringUtilities::ToLower(family) + "|" +
            std::to_string(static_cast<int>(style)) + "|" +
            std::to_string(static_cast<int>(weight)) + "|" +
            std::to_string(size);

        if (auto it = handlesByKey_.find(cacheKey); it != handlesByKey_.end()) {
            return reinterpret_cast<Rml::FontFaceHandle>(it->second.get());
        }

        Microsoft::WRL::ComPtr<IDWriteFontFace> resolvedFace = resolveDWriteFace(family, style, weight);
        if (!resolvedFace) return 0;

        auto sf = std::make_unique<SizedFontFace>();
        sf->id = ++nextFaceId_;
        sf->face = resolvedFace;
        sf->emSize = static_cast<float>(size);

        DWRITE_FONT_METRICS dwm{};
        resolvedFace->GetMetrics(&dwm);
        sf->scale = sf->emSize / static_cast<float>(std::max<UINT16>(1, dwm.designUnitsPerEm));
        sf->metrics.size = size;
        sf->metrics.ascent = std::round(dwm.ascent * sf->scale);
        sf->metrics.descent = std::round(dwm.descent * sf->scale);
        sf->metrics.line_spacing = std::round((dwm.ascent + dwm.descent + dwm.lineGap) * sf->scale);
        sf->metrics.x_height = dwm.xHeight > 0 ? std::round(dwm.xHeight * sf->scale) : std::round(sf->metrics.ascent * 0.65f);
        sf->metrics.underline_position = -std::round(dwm.underlinePosition * sf->scale);
        sf->metrics.underline_thickness = std::max(1.0f, std::round(dwm.underlineThickness * sf->scale));

        UINT32 ellipsisCp = 0x2026;
        UINT16 ellipsisIdx = 0;
        sf->metrics.has_ellipsis = SUCCEEDED(resolvedFace->GetGlyphIndices(&ellipsisCp, 1, &ellipsisIdx)) && ellipsisIdx != 0;

        SizedFontFace* rawPtr = sf.get();
        handlesByKey_[cacheKey] = std::move(sf);
        return reinterpret_cast<Rml::FontFaceHandle>(rawPtr);
    }

    Rml::FontEffectsHandle PrepareFontEffects(Rml::FontFaceHandle /*handle*/, const Rml::FontEffectList& /*font_effects*/) override {
        return 1;
    }

    const Rml::FontMetrics& GetFontMetrics(Rml::FontFaceHandle handle) override {
        auto* sf = reinterpret_cast<SizedFontFace*>(handle);
        if (!sf) {
            static Rml::FontMetrics empty{};
            return empty;
        }
        return sf->metrics;
    }

    int GetStringWidth(Rml::FontFaceHandle handle, Rml::StringView string, const Rml::TextShapingContext& tsc,
        Rml::Character /*prior_character*/) override
    {
        auto* sf = reinterpret_cast<SizedFontFace*>(handle);
        if (!sf || string.empty()) return 0;

        float width = 0.0f;
        const char* p = string.begin();
        const char* e = string.end();
        while (p < e) {
            char32_t cp = 0;
            size_t step = nextUtf8Codepoint(p, e, cp);
            if (step == 0) break;
            p += step;
            if (cp == 0 || cp == '\n' || cp == '\r') continue;
            const GlyphEntry* g = getOrMeasureGlyph(*sf, cp, false);
            if (g) width += g->advance + tsc.letter_spacing;
        }
        return static_cast<int>(std::ceil(width));
    }

    int GenerateString(Rml::RenderManager& render_manager, Rml::FontFaceHandle face_handle,
        Rml::FontEffectsHandle /*effects*/, Rml::StringView string, Rml::Vector2f position,
        Rml::ColourbPremultiplied colour, float /*opacity*/, const Rml::TextShapingContext& tsc,
        Rml::TexturedMeshList& mesh_list) override
    {
        auto* sf = reinterpret_cast<SizedFontFace*>(face_handle);
        if (!sf || string.empty()) return 0;

        std::unordered_map<int, Rml::Mesh> pageMeshes;
        float penX = std::round(position.x);
        const float baselineY = std::round(position.y);

        const char* p = string.begin();
        const char* e = string.end();
        while (p < e) {
            char32_t cp = 0;
            size_t step = nextUtf8Codepoint(p, e, cp);
            if (step == 0) break;
            p += step;
            if (cp == 0 || cp == '\n' || cp == '\r') continue;

            const GlyphEntry* g = getOrMeasureGlyph(*sf, cp, true);
            if (!g) continue;

            if (g->width > 0 && g->height > 0 && g->pageIndex >= 0) {
                AtlasPage& page = *sf->pages[g->pageIndex];
                ensurePageCallbackTexture(render_manager, page);
                Rml::Mesh& m = pageMeshes[g->pageIndex];
                Rml::Vector2f origin(penX + static_cast<float>(g->bearingX), baselineY - static_cast<float>(g->bearingY));
                Rml::Vector2f dims(static_cast<float>(g->width), static_cast<float>(g->height));
                Rml::MeshUtilities::GenerateQuad(m, origin, dims, colour, {g->u0, g->v0}, {g->u1, g->v1});
            }
            penX += g->advance + tsc.letter_spacing;
        }

        for (auto& kv : pageMeshes) {
            if (!kv.second.indices.empty()) {
                AtlasPage& page = *sf->pages[kv.first];
                Rml::TexturedMesh tm;
                tm.mesh = std::move(kv.second);
                tm.texture = page.texture;
                mesh_list.push_back(std::move(tm));
            }
        }
        return static_cast<int>(std::ceil(penX - std::round(position.x)));
    }

    int GetVersion(Rml::FontFaceHandle handle) override {
        auto* sf = reinterpret_cast<SizedFontFace*>(handle);
        return sf ? sf->version : 0;
    }

    void ReleaseFontResources() override {
        handlesByKey_.clear();
    }

private:
    Microsoft::WRL::ComPtr<IDWriteFactory> dwFactory_;
    Microsoft::WRL::ComPtr<IDWriteFontCollection> sysCollection_;
    std::unordered_map<std::string, Microsoft::WRL::ComPtr<IDWriteFontFace>> fileFaces_;
    std::unordered_map<std::string, std::unique_ptr<SizedFontFace>> handlesByKey_;
    uint64_t nextFaceId_ = 0;

    Microsoft::WRL::ComPtr<IDWriteFontFace> resolveDWriteFace(const Rml::String& familyList,
        Rml::Style::FontStyle style, Rml::Style::FontWeight weight)
    {
        std::vector<std::string> candidates;
        {
            std::string cur;
            for (char ch : familyList) {
                if (ch == ',') {
                    std::string t = Rml::StringUtilities::ToLower(Rml::StringUtilities::StripWhitespace(cur));
                    if (!t.empty()) candidates.push_back(t);
                    cur.clear();
                } else if (ch != '"' && ch != '\'') {
                    cur.push_back(ch);
                }
            }
            std::string t = Rml::StringUtilities::ToLower(Rml::StringUtilities::StripWhitespace(cur));
            if (!t.empty()) candidates.push_back(t);
        }

        // Map CSS generic families cleanly
        std::vector<std::wstring> searchNames;
        for (const auto& c : candidates) {
            if (auto fit = fileFaces_.find(c); fit != fileFaces_.end()) {
                return fit->second;
            }
            if (c == "monospace" || c == "rmlui-debugger-font" || c == "jetbrains mono" || c == "fira code") {
                searchNames.push_back(L"Consolas");
                searchNames.push_back(L"Courier New");
            } else if (c == "sans-serif" || c == "system-ui" || c == "inter") {
                searchNames.push_back(L"Segoe UI");
                searchNames.push_back(L"Arial");
            } else if (c == "serif") {
                searchNames.push_back(L"Georgia");
                searchNames.push_back(L"Times New Roman");
            } else {
                searchNames.push_back(utf8ToWide(c));
            }
        }
        searchNames.push_back(L"Segoe UI");
        searchNames.push_back(L"Consolas");
        searchNames.push_back(L"Arial");

        if (!sysCollection_) return nullptr;

        DWRITE_FONT_STYLE dwStyle = (style == Rml::Style::FontStyle::Italic) ? DWRITE_FONT_STYLE_ITALIC : DWRITE_FONT_STYLE_NORMAL;
        int wNum = static_cast<int>(weight);
        DWRITE_FONT_WEIGHT dwWeight = wNum >= 700 ? DWRITE_FONT_WEIGHT_BOLD
            : (wNum >= 600 ? DWRITE_FONT_WEIGHT_SEMI_BOLD
            : (wNum >= 500 ? DWRITE_FONT_WEIGHT_MEDIUM : DWRITE_FONT_WEIGHT_NORMAL));

        for (const auto& wFam : searchNames) {
            UINT32 famIdx = 0;
            BOOL exists = FALSE;
            if (SUCCEEDED(sysCollection_->FindFamilyName(wFam.c_str(), &famIdx, &exists)) && exists) {
                Microsoft::WRL::ComPtr<IDWriteFontFamily> famObj;
                if (SUCCEEDED(sysCollection_->GetFontFamily(famIdx, famObj.GetAddressOf()))) {
                    Microsoft::WRL::ComPtr<IDWriteFont> fontObj;
                    if (SUCCEEDED(famObj->GetFirstMatchingFont(dwWeight, DWRITE_FONT_STRETCH_NORMAL, dwStyle, fontObj.GetAddressOf()))) {
                        Microsoft::WRL::ComPtr<IDWriteFontFace> faceObj;
                        if (SUCCEEDED(fontObj->CreateFontFace(faceObj.GetAddressOf()))) {
                            return faceObj;
                        }
                    }
                }
            }
        }
        return nullptr;
    }

    static void ensurePageCallbackTexture(Rml::RenderManager& render_manager, AtlasPage& page) {
        if (page.boundRenderManager == &render_manager && page.texture) return;
        AtlasPage* rawPage = &page;
        page.boundRenderManager = &render_manager;
        page.texture = render_manager.MakeCallbackTexture([rawPage](const Rml::CallbackTextureInterface& cb) -> bool {
            rawPage->lockedUploaded = true;
            return cb.GenerateTexture({rawPage->pixels.data(), rawPage->pixels.size()}, {ATLAS_SIZE, ATLAS_SIZE});
        });
    }

    const GlyphEntry* getOrMeasureGlyph(SizedFontFace& sf, char32_t cp, bool needBitmap) {
        uint32_t key = static_cast<uint32_t>(cp);
        auto it = sf.codepointCache.find(key);
        if (it != sf.codepointCache.end()) {
            if (!needBitmap || it->second.rasterized) {
                return &it->second;
            }
        }

        GlyphEntry entry;
        UINT32 cpVal = key;
        sf.face->GetGlyphIndices(&cpVal, 1, &entry.glyphIndex);
        DWRITE_GLYPH_METRICS gm{};
        sf.face->GetDesignGlyphMetrics(&entry.glyphIndex, 1, &gm, FALSE);
        entry.advance = std::round(gm.advanceWidth * sf.scale);

        if (!needBitmap) {
            sf.codepointCache[key] = entry;
            return &sf.codepointCache[key];
        }

        entry.rasterized = true;
        if (cp <= 0x20 || entry.glyphIndex == 0) {
            sf.codepointCache[key] = entry;
            return &sf.codepointCache[key];
        }

        // Rasterize glyph via DirectWrite analysis and flatten to grayscale premultiplied RGBA
        DWRITE_GLYPH_RUN run{};
        run.fontFace = sf.face.Get();
        run.fontEmSize = sf.emSize;
        run.glyphCount = 1;
        run.glyphIndices = &entry.glyphIndex;
        FLOAT adv = entry.advance;
        run.glyphAdvances = &adv;

        Microsoft::WRL::ComPtr<IDWriteGlyphRunAnalysis> analysis;
        if (SUCCEEDED(dwFactory_->CreateGlyphRunAnalysis(
                &run, 1.0f, nullptr, DWRITE_RENDERING_MODE_NATURAL_SYMMETRIC,
                DWRITE_MEASURING_MODE_NATURAL, 0.0f, 0.0f, analysis.GetAddressOf())))
        {
            RECT box{};
            DWRITE_TEXTURE_TYPE texType = DWRITE_TEXTURE_CLEARTYPE_3x1;
            if (FAILED(analysis->GetAlphaTextureBounds(texType, &box)) || box.right <= box.left || box.bottom <= box.top) {
                texType = DWRITE_TEXTURE_ALIASED_1x1;
                analysis->GetAlphaTextureBounds(texType, &box);
            }
            int gw = static_cast<int>(box.right - box.left);
            int gh = static_cast<int>(box.bottom - box.top);
            if (gw > 0 && gh > 0 && gw <= ATLAS_SIZE - 4 && gh <= ATLAS_SIZE - 4) {
                const size_t chans = (texType == DWRITE_TEXTURE_CLEARTYPE_3x1) ? 3u : 1u;
                std::vector<BYTE> rawAlpha(static_cast<size_t>(gw) * gh * chans, 0);
                if (SUCCEEDED(analysis->CreateAlphaTexture(texType, &box, rawAlpha.data(), static_cast<UINT32>(rawAlpha.size())))) {
                    // Find an open (un-uploaded) atlas page with enough space
                    int chosenPageIdx = -1;
                    if (!sf.pages.empty()) {
                        AtlasPage& back = *sf.pages.back();
                        if (!back.lockedUploaded) {
                            if (back.cursorX + gw + 2 > ATLAS_SIZE) {
                                back.cursorX = 2;
                                back.cursorY += back.rowHeight + 2;
                                back.rowHeight = 0;
                            }
                            if (back.cursorY + gh + 2 <= ATLAS_SIZE) {
                                chosenPageIdx = static_cast<int>(sf.pages.size() - 1);
                            }
                        }
                    }
                    if (chosenPageIdx < 0) {
                        sf.pages.push_back(std::make_unique<AtlasPage>());
                        chosenPageIdx = static_cast<int>(sf.pages.size() - 1);
                    }

                    AtlasPage& page = *sf.pages[chosenPageIdx];
                    const int px = page.cursorX;
                    const int py = page.cursorY;
                    page.cursorX += gw + 2;
                    page.rowHeight = std::max(page.rowHeight, gh);

                    for (int y = 0; y < gh; ++y) {
                        for (int x = 0; x < gw; ++x) {
                            int cov = 0;
                            if (chans == 3u) {
                                size_t sIdx = (static_cast<size_t>(y) * gw + x) * 3;
                                cov = (static_cast<int>(rawAlpha[sIdx]) + rawAlpha[sIdx + 1] + rawAlpha[sIdx + 2] + 1) / 3;
                            } else {
                                cov = static_cast<int>(rawAlpha[static_cast<size_t>(y) * gw + x]);
                            }
                            BYTE a = static_cast<BYTE>(std::min(255, cov));
                            size_t dIdx = (static_cast<size_t>(py + y) * ATLAS_SIZE + (px + x)) * 4;
                            page.pixels[dIdx + 0] = a;
                            page.pixels[dIdx + 1] = a;
                            page.pixels[dIdx + 2] = a;
                            page.pixels[dIdx + 3] = a;
                        }
                    }

                    entry.pageIndex = chosenPageIdx;
                    entry.width = gw;
                    entry.height = gh;
                    entry.bearingX = static_cast<int>(box.left);
                    entry.bearingY = static_cast<int>(-box.top);
                    entry.u0 = static_cast<float>(px) / static_cast<float>(ATLAS_SIZE);
                    entry.v0 = static_cast<float>(py) / static_cast<float>(ATLAS_SIZE);
                    entry.u1 = static_cast<float>(px + gw) / static_cast<float>(ATLAS_SIZE);
                    entry.v1 = static_cast<float>(py + gh) / static_cast<float>(ATLAS_SIZE);
                }
            }
        }

        sf.codepointCache[key] = entry;
        return &sf.codepointCache[key];
    }
};

} // namespace flow_rml
