import UIKit
import WebKit

/// Reads a chapter when only its link was shared: opens it out of sight, on
/// supported sites only and without cookies, and runs share-page.js there.
@MainActor
final class ChapterReader: NSObject, WKNavigationDelegate {
    private var failed = false

    func read(_ address: String, in view: UIView) async -> [String: Any]? {
        guard let url = URL(string: address), Self.supports(url), let script = Self.resource("share-page", "js") else { return nil }
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.mediaTypesRequiringUserActionForPlayback = .all
        // Behind the form: a page outside any window doesn't finish loading.
        let page = WKWebView(frame: view.bounds, configuration: configuration)
        page.navigationDelegate = self
        page.accessibilityElementsHidden = true
        page.isUserInteractionEnabled = false
        view.insertSubview(page, at: 0)
        defer {
            page.stopLoading()
            page.removeFromSuperview()
        }
        page.load(URLRequest(url: url, timeoutInterval: 10))

        // Some sites fill in the chapter after loading, so wait until two
        // reads in a row agree.
        var previous: NSDictionary?
        let deadline = Date().addingTimeInterval(10)
        while Date() < deadline, !failed, !Task.isCancelled {
            try? await Task.sleep(for: .milliseconds(400))
            let result = try? await page.evaluateJavaScript(
                "\(script)\nvar shared = null; ExtensionPreprocessingJS.run({ completionFunction(value) { shared = value; } }); document.readyState === \"loading\" ? null : shared",
                contentWorld: .defaultClient
            ) as? [String: Any]
            // The parser says no for sign-in pages, bot checks and errors, and
            // often says nothing for a chapter.
            guard let result, result["ready"] as? Bool == true, result["isChapterPage"] as? Bool != false,
                  let read = (result["lastReadChapterUrl"] as? String).flatMap(URL.init(string:)), Self.supports(read),
                  (result["title"] as? String)?.isEmpty == false else { continue }
            if previous == result as NSDictionary { return result }
            previous = result as NSDictionary
        }
        return nil
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        action.targetFrame?.isMainFrame != true || action.request.url.map(Self.supports) == true ? .allow : .cancel
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { failed = true }

    private static func supports(_ url: URL) -> Bool {
        guard url.scheme == "https", let host = url.host?.lowercased() else { return false }
        return sites.contains { host == $0.host || ($0.subdomains && host.hasSuffix("." + $0.host)) }
    }

    private struct Site: Decodable { let host: String; let subdomains: Bool }
    private static let sites = resource("share-sites", "json").flatMap { try? JSONDecoder().decode([Site].self, from: Data($0.utf8)) } ?? []

    private static func resource(_ name: String, _ type: String) -> String? {
        Bundle.main.url(forResource: name, withExtension: type).flatMap { try? String(contentsOf: $0, encoding: .utf8) }
    }
}
