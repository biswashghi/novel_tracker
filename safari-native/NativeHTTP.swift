import Foundation

/// Account and sync requests made for the extension's JavaScript, which can't
/// always reach these hosts itself. Nothing else is reachable through it.
enum NativeHTTP {
    static func request(from message: [String: Any]) -> URLRequest? {
        guard
            let value = message["url"] as? String, let url = URL(string: value), url.scheme == "https",
            ["auth.novel.bghimire.com", "api.novel.bghimire.com"].contains(url.host ?? ""),
            let method = message["method"] as? String, ["GET", "POST", "DELETE"].contains(method)
        else { return nil }
        var request = URLRequest(url: url)
        request.httpMethod = method
        for (name, value) in message["headers"] as? [String: String] ?? [:] { request.setValue(value, forHTTPHeaderField: name) }
        if let body = message["body"] as? String, !body.isEmpty { request.httpBody = Data(body.utf8) }
        return request
    }

    static func send(_ message: [String: Any], completion: @escaping ([String: Any]) -> Void) {
        guard let request = request(from: message) else { return completion(["error": "Invalid native HTTP request"]) }
        URLSession.shared.dataTask(with: request) { data, response, error in
            if let error { return completion(["error": error.localizedDescription]) }
            guard let response = response as? HTTPURLResponse else { return completion(["error": "Server returned an invalid response"]) }
            completion(["status": response.statusCode, "body": String(data: data ?? Data(), encoding: .utf8) ?? ""])
        }.resume()
    }
}
