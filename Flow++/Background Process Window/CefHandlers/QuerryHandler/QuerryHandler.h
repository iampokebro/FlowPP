#pragma once

#define NOMINMAX

#include <iostream>
#include <filesystem>
#include <cstring>
#include <cmath>
#include <fstream>
#include <mutex>
#include <thread>

#include "include/cef_resource_handler.h"
#include "include/cef_response.h"
#include "include/cef_request.h"
#include "include/cef_callback.h"

#include "include/cef_scheme.h"

#include "include/cef_parser.h"

#include "../../../Backend/DataManager.h"

extern DataManager DM;
void flowHandleWindowCommand(const std::string& cmd, std::string& responseOut);
std::string flowHandleBrowseDialog(const std::string& mode, const std::string& initialDir = "");

inline std::mutex& getFlowDmMutex() {
	static std::mutex mtx;
	return mtx;
}

class NanoQueryHandler : public CefResourceHandler {
private:
	size_t offset = 0;
	std::string response_data_;
	int64_t offset_ = 0;
	IMPLEMENT_REFCOUNTING(NanoQueryHandler);
public:
	inline bool Open(CefRefPtr<CefRequest> request, bool& handel_request, CefRefPtr<CefCallback> callback) {
		std::string url = request->GetURL();
		CefURLParts parts;
		CefParseURL(url, parts);
		std::string querry = CefString(&parts.query).ToString();
		if (CefRefPtr<CefPostData> postData = request->GetPostData()) {
			CefPostData::ElementVector elems;
			postData->GetElements(elems);
			std::string postBody;
			for (const auto& el : elems) {
				if (el && el->GetType() == PDE_TYPE_BYTES && el->GetBytesCount() > 0) {
					std::string chunk(el->GetBytesCount(), '\0');
					el->GetBytes(chunk.size(), chunk.data());
					postBody += chunk;
				}
			}
			if (!postBody.empty()) {
				if (!querry.empty()) querry.push_back('&');
				querry += postBody;
			}
		}

		std::string call = ExtractPhrase(querry, "Call=");
		if (call == "win") {
			std::string cmd = ExtractPhrase(querry, "CMD=");
			flowHandleWindowCommand(cmd, response_data_);
			handel_request = true;
			return true;
		}
		if (call == "browse") {
			std::string mode = ExtractPhrase(querry, "Mode=");
			std::string initDir = urlDecodeSimple(ExtractPhrase(querry, "InitialDir="));
			handel_request = false;
			CefRefPtr<NanoQueryHandler> self(this);
			std::thread([self, mode, initDir, callback]() {
				self->response_data_ = flowHandleBrowseDialog(mode, initDir);
				callback->Continue();
			}).detach();
			return true;
		}

		if (call == "logs") {
			try {
				DM.Manage(querry, response_data_);
			} catch (const std::exception& e) {
				response_data_ = "C++ Error: " + std::string(e.what());
			}
			handel_request = true;
			return true;
		}

		if (call == "proj" || call == "ws" || call == "iFunc" || call == "Func" || call == "sFunc" || call == "cNode" || call == "lineExec" || call == "gFunc" || call == "build") {
			handel_request = false;
			CefRefPtr<NanoQueryHandler> self(this);
			std::thread([self, querry, callback]() mutable {
				try {
					std::lock_guard<std::mutex> lock(getFlowDmMutex());
					DM.Manage(querry, self->response_data_);
				} catch (const std::exception& e) {
					self->response_data_ = "C++ Error: " + std::string(e.what());
				}
				callback->Continue();
			}).detach();
			return true;
		}

		try {
			std::lock_guard<std::mutex> lock(getFlowDmMutex());
			DM.Manage(querry, response_data_);
		}
		catch (const std::exception& e) {
			response_data_ = "C++ Error: " + std::string(e.what());
		}

		handel_request = true;
		return true;
	}

	inline void GetResponseHeaders(CefRefPtr<CefResponse> response,
		int64_t& response_length,
		CefString& redirectURL) {
		response->SetMimeType("application/json");
		response->SetStatus(200);
		response->SetHeaderByName("Access-Control-Allow-Origin", "*", true);
		response->SetHeaderByName("Cache-Control", "no-store, no-cache, must-revalidate", true);
		response_length = response_data_.length();
	}

	bool Read(void* data_out,
		int bytesToRead,
		int& byteRead,
		CefRefPtr<CefResourceReadCallback> callback) {
		if (offset >= response_data_.size()) {
			byteRead = 0;
			return false;
		}

		int BTC = std::min(bytesToRead, static_cast<int>(response_data_.length() - static_cast<int>(offset)));
		memcpy(data_out, response_data_.c_str() + offset, BTC);

		offset += BTC;
		byteRead = BTC;
		return true;
	}

	void Cancel() override {}
};

class NanoQuerryHandlerFactory : public CefSchemeHandlerFactory {
public:
	CefRefPtr<CefResourceHandler> Create(
		CefRefPtr<CefBrowser> browser,
		CefRefPtr<CefFrame> frame,
		const CefString& scheme_name,
		CefRefPtr<CefRequest> request
	) override {
		return new NanoQueryHandler();
	}
private:
	IMPLEMENT_REFCOUNTING(NanoQuerryHandlerFactory);
};

