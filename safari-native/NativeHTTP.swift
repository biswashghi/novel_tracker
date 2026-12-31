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

    static let credentialDeadlineMs = 8000
    static let clientID = "novel-tracker-owner"
    static let betterIssuer = "https://api.novel.bghimire.com/better-auth"

    static func credentialRequest(_ action: String, _ fields: [String: String], platform: String) -> URLRequest {
        var request = URLRequest(url: URL(string: betterIssuer + "/extension/" + action)!)
        request.httpMethod = "POST"
        request.timeoutInterval = Double(credentialDeadlineMs) / 1000
        request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "content-type")
        request.setValue("1", forHTTPHeaderField: "x-novel-tracker-api-version")
        request.setValue(platform, forHTTPHeaderField: "x-novel-tracker-client-platform")
        request.setValue(Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "unknown",
                         forHTTPHeaderField: "x-novel-tracker-client-version")
        let values = fields.merging(["client_id": clientID]) { _, id in id }
        request.httpBody = Data(values.map { key, value in
            key + "=" + (value.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? "")
        }.joined(separator: "&").utf8)
        return request
    }

    static func credential(_ action: String, _ fields: [String: String], platform: String) async throws -> [String: Any] {
        let request = credentialRequest(action, fields, platform: platform)
        let (data, response) = try await restricted.data(for: request)
        guard (response as? HTTPURLResponse)?.statusCode == 200,
              let value = try JSONSerialization.jsonObject(with: data) as? [String: Any]
        else { throw SharedSession.Invalid() }
        return value
    }

    // Local authorization has already been removed. A slow issuer must
    // never keep the user signed in or block the extension's reply.
    static func endSyncSessions(_ tokens: [String], platform: String) {
        for token in tokens {
            restricted.dataTask(with: credentialRequest("end", ["refresh_token": token], platform: platform)).resume()
        }
    }

    static func syncSession(_ message: [String: Any], slot: SyncCredentials.Slot, platform: String) throws -> [String: Any] {
        var result = try SyncCredentials.handle(message, slot: slot)
        if let retired = result.removeValue(forKey: "retired") as? [String] {
            endSyncSessions(retired, platform: platform)
        }
        return result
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
