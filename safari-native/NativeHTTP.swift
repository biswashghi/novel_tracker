import Foundation

/// Account and sync requests made for the extension's JavaScript, which can't
/// always reach these hosts itself. Nothing else is reachable through it.
enum NativeHTTP {
    private final class NoRedirects: NSObject, URLSessionTaskDelegate {
        func urlSession(_ session: URLSession, task: URLSessionTask,
                        willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                        completionHandler: @escaping (URLRequest?) -> Void) {
            completionHandler(nil)
        }
    }

    private static let restricted: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.urlCache = nil
        config.urlCredentialStorage = nil
        return URLSession(configuration: config, delegate: NoRedirects(), delegateQueue: nil)
    }()

    static func request(from message: [String: Any]) -> URLRequest? {
        guard
            let value = message["url"] as? String, let url = URL(string: value), url.scheme == "https",
            ["auth.novel.bghimire.com", "api.novel.bghimire.com"].contains(url.host ?? ""),
            let method = message["method"] as? String, ["GET", "POST", "DELETE"].contains(method)
        else { return nil }
        var request = URLRequest(url: url)
        request.httpMethod = method
        if let timeout = message["timeoutMs"] as? NSNumber, timeout.doubleValue > 0 {
            request.timeoutInterval = min(request.timeoutInterval, timeout.doubleValue / 1000)
        }
        for (name, value) in message["headers"] as? [String: String] ?? [:] { request.setValue(value, forHTTPHeaderField: name) }
        if let body = message["body"] as? String, !body.isEmpty { request.httpBody = Data(body.utf8) }
        return request
    }

    // Local authorization has already been removed. A slow issuer must
    // never keep the user signed in or block the extension's reply.
    static func endSyncSessions(_ tokens: [String], platform: String) {
        for token in tokens {
            guard let encoded = token.addingPercentEncoding(withAllowedCharacters: .alphanumerics) else { continue }
            send([
                "url": "https://api.novel.bghimire.com/better-auth/extension/end",
                "method": "POST", "restricted": true, "timeoutMs": 8000,
                "headers": [
                    "content-type": "application/x-www-form-urlencoded",
                    "x-novel-tracker-api-version": "1",
                    "x-novel-tracker-client-platform": platform,
                    "x-novel-tracker-client-version": Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "unknown"
                ],
                "body": "client_id=novel-tracker-owner&refresh_token=\(encoded)"
            ]) { _ in }
        }
    }

    static func send(_ message: [String: Any], completion: @escaping ([String: Any]) -> Void) {
        guard let request = request(from: message) else { return completion(["error": "Invalid native HTTP request"]) }
        let session = message["restricted"] as? Bool == true ? restricted : URLSession.shared
        session.dataTask(with: request) { data, response, error in
            if let error { return completion(["error": error.localizedDescription]) }
            guard let response = response as? HTTPURLResponse else { return completion(["error": "Server returned an invalid response"]) }
            var headers = [String: String]()
            if request.url?.host == "api.novel.bghimire.com", request.url?.path == "/v1/sync",
               response.statusCode == 200, request.httpMethod == "GET" {
                for field in ["x-novel-tracker-sync-auth", "x-novel-tracker-ticket"] {
                    headers[field] = response.value(forHTTPHeaderField: field)
                }
            }
            if request.url?.host == "api.novel.bghimire.com", response.statusCode == 503 {
                let retry = "x-novel-tracker-retry-auth"
                headers[retry] = response.value(forHTTPHeaderField: retry)
            }
            completion(["headers": headers, "status": response.statusCode, "body": String(data: data ?? Data(), encoding: .utf8) ?? ""])
        }.resume()
    }
}
