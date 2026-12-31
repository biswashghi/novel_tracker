import WebKit
import WidgetKit

#if os(iOS)
import UIKit
#else
import Cocoa
import UniformTypeIdentifiers
#endif

/// Shows the extension's own library page inside the app, for one signed-in
/// account. The page comes from the Safari extension in this app, so both
/// always run the same version; app-bridge.js stands in for the browser.
@MainActor
final class LibraryHost: NSObject {
    static let scheme = "novel-tracker-app"

    let subject: String
    let webView: WKWebView
    private let store: LibraryStore
    private let files: URL
    private let siteHosts: [String]
    private var accountDeleted = false
    private var siteRequests: [String: Task<Void, Never>] = [:]
#if os(macOS)
    private var destinations: [ObjectIdentifier: URL] = [:]
#endif
    private var downloads: [ObjectIdentifier: URL] = [:]

    private lazy var siteSession: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpShouldSetCookies = false
        configuration.httpCookieAcceptPolicy = .never
        configuration.timeoutIntervalForRequest = 20
        return URLSession(configuration: configuration, delegate: RefuseRedirects(), delegateQueue: nil)
    }()

    init(subject: String) throws {
        guard let files = Self.extensionFiles() else { throw CocoaError(.fileNoSuchFile) }
        self.subject = subject
        self.files = files
        store = try LibraryStore(subject: subject)
        siteHosts = try Self.siteHosts(in: files)

        let configuration = WKWebViewConfiguration()
        configuration.setURLSchemeHandler(FileHandler(root: files), forURLScheme: Self.scheme)
        webView = WKWebView(frame: .zero, configuration: configuration)
        super.init()

        let app: [String: String] = [
            "version": Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "unknown",
            "clientPlatform": AppAccount.clientPlatform,
            "os": Self.os
        ]
        let settings = String(decoding: try JSONEncoder().encode(app), as: UTF8.self)
        let scripts = try ["app-bridge.js", "background.js"].map { try String(contentsOf: files.appendingPathComponent($0), encoding: .utf8) }
        // The web view copies its configuration, but shares this controller.
        let controller = webView.configuration.userContentController
        for source in ["globalThis.novelTrackerApp = \(settings);"] + scripts {
            controller.addUserScript(WKUserScript(source: source, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        }
        controller.addScriptMessageHandler(WeakBridge(self), contentWorld: .page, name: "novelTracker")
        webView.navigationDelegate = self
        webView.uiDelegate = self
#if os(iOS)
        webView.isOpaque = false
        webView.backgroundColor = .clear
#endif
    }

    func load() {
        webView.load(URLRequest(url: URL(string: "\(Self.scheme)://library/options.html")!))
    }

    /// How much of the page's bottom edge the tab bar covers.
    var bottomInset: CGFloat = 0 {
        didSet { if bottomInset != oldValue { applyBottomInset() } }
    }

    private func applyBottomInset() {
        webView.evaluateJavaScript("document.documentElement.style.setProperty('--app-bottom-inset', '\(bottomInset)px')")
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { applyBottomInset() }

    func sync() async {
        _ = try? await webView.callAsyncJavaScript("await globalThis.novelTrackerSync?.()", contentWorld: .page)
    }

#if os(iOS)
    private static let os = "ios"
#else
    private static let os = "mac"
#endif

    private static func extensionFiles() -> URL? {
        guard let plugins = Bundle.main.builtInPlugInsURL,
              let entries = try? FileManager.default.contentsOfDirectory(at: plugins, includingPropertiesForKeys: nil) else { return nil }
        return entries.lazy
            .compactMap { Bundle(url: $0)?.resourceURL }
            .first { FileManager.default.fileExists(atPath: $0.appendingPathComponent("options.html").path) }
    }

    /// The sites the extension itself may read, from its manifest.
    private static func siteHosts(in files: URL) throws -> [String] {
        let manifest = try JSONSerialization.jsonObject(with: Data(contentsOf: files.appendingPathComponent("manifest.json"))) as? [String: Any]
        return (manifest?["host_permissions"] as? [String] ?? []).compactMap { pattern in
            pattern.components(separatedBy: "://").last?.components(separatedBy: "/").first
        }
    }

    private func mayRead(_ url: URL) -> Bool {
        guard url.scheme == "https", let host = url.host else { return false }
        return siteHosts.contains { pattern in
            pattern.hasPrefix("*.") ? host == pattern.dropFirst(2) || host.hasSuffix(pattern.dropFirst()) : host == pattern
        }
    }
}

// MARK: - Requests from the page

extension LibraryHost {
    fileprivate func answer(_ body: [String: Any], reply: @escaping (Any?, String?) -> Void) {
        do {
            switch body["op"] as? String {
            case "storage.get":
                reply(try store.get(body["keys"] as? [String] ?? []), nil)
            case "storage.set":
                try store.set(body["items"] as? [String: String] ?? [:])
                reply(true, nil)
            case "storage.remove":
                try store.remove(body["keys"] as? [String] ?? [])
                reply(true, nil)
            case "snapshot":
                // A late one must not bring a signed-out reader's titles back.
                guard AppAccount.shared.subject == subject, let text = body["snapshot"] as? String else { return reply(false, nil) }
                try JSONDecoder().decode(ReadingSnapshot.self, from: Data(text.utf8)).save(for: subject)
                WidgetCenter.shared.reloadAllTimelines()
                reply(true, nil)
#if os(iOS)
            case "shared.list":
                reply(try SharedSave.waiting(for: subject).map { save in
                    ["id": save.id, "chapter": String(decoding: try JSONEncoder().encode(save.chapter), as: UTF8.self)]
                }, nil)
            case "shared.remove":
                try SharedSave.remove(id: body["id"] as? String ?? "")
                reply(true, nil)
#else
            case "shared.list": reply([Any](), nil)
#endif
            case "cancelFetch":
                if let id = body["id"] as? String { siteRequests[id]?.cancel() }
                reply(true, nil)
            case "fetch":
                fetchFromSite(body, reply: reply)
            case "message":
                try answerNative(body["message"] as? [String: Any] ?? [:], reply: reply)
            default:
                reply(nil, "Unsupported request")
            }
        } catch {
            reply(nil, error.localizedDescription)
        }
    }

    /// The messages SafariWebExtensionHandler answers for the extension.
    private func answerNative(_ message: [String: Any], reply: @escaping (Any?, String?) -> Void) throws {
        switch message["type"] as? String {
        case "novel-tracker.sync-session":
            guard AppAccount.shared.subject == subject else { throw SharedSession.Changed() }
            reply(try NativeHTTP.syncSession(message, slot: .app, platform: AppAccount.clientPlatform), nil)
        case "novel-tracker.auth.get":
            guard let session = try SharedSession.read(), session["subject"] as? String == subject else {
                return reply(["session": NSNull()], nil)
            }
            reply(["session": session], nil)
        case "novel-tracker.auth.store":
            // A refresh that finishes after signing out must not undo it.
            guard let session = message["session"] as? [String: Any], session["subject"] as? String == subject,
                  AppAccount.shared.subject == subject else { return reply(["error": "The app signed out"], nil) }
            guard let expected = message["expected"] as? [String: Any] else { throw SharedSession.Changed() }
            try SharedSession.write(session, expected: expected)
            reply(["stored": true], nil)
        case "novel-tracker.auth.clear":
            if AppAccount.shared.subject == subject {
                guard let expected = message["expected"] as? [String: Any] else { throw SharedSession.Changed() }
                try AppAccount.shared.signOut(expected: expected)
            }
            if accountDeleted { AppAccount.shared.eraseLibrary(of: subject) }
            reply(["cleared": true], nil)
        case "novel-tracker.http.request":
            guard AppAccount.shared.subject == subject else { return reply(["error": "The app signed out"], nil) }
            let deletesAccount = message["method"] as? String == "DELETE" && (message["url"] as? String)?.hasSuffix("/account") == true
            NativeHTTP.send(message) { [weak self] response in
                DispatchQueue.main.async {
                    if deletesAccount, let status = response["status"] as? Int, (200..<300).contains(status) { self?.accountDeleted = true }
                    reply(response, nil)
                }
            }
        default:
            reply(["error": "Unsupported native message"], nil)
        }
    }

    private func fetchFromSite(_ body: [String: Any], reply: @escaping (Any?, String?) -> Void) {
        guard let id = body["id"] as? String, siteRequests[id] == nil,
              let url = (body["url"] as? String).flatMap(URL.init(string:)), mayRead(url) else {
            return reply(["error": "This site isn't supported"], nil)
        }
        var request = URLRequest(url: url)
        for (name, value) in body["headers"] as? [String: String] ?? [:] { request.setValue(value, forHTTPHeaderField: name) }
        siteRequests[id] = Task {
            defer { siteRequests[id] = nil }
            do {
                let (status, headers, text) = try await Self.readPage(request, in: siteSession)
                reply(["status": status, "headers": headers, "body": text], nil)
            } catch {
                reply(["error": error.localizedDescription], nil)
            }
        }
    }

    private nonisolated static func readPage(_ request: URLRequest, in session: URLSession) async throws -> (Int, [String: String], String) {
        let limit = 2 * 1024 * 1024
        let (bytes, response) = try await session.bytes(for: request)
        defer { bytes.task.cancel() }
        guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
        if (300..<400).contains(http.statusCode), http.statusCode != 304 { throw URLError(.httpTooManyRedirects) }
        guard response.expectedContentLength <= limit else { throw URLError(.dataLengthExceedsMaximum) }
        var data = Data()
        for try await byte in bytes {
            guard data.count < limit else { throw URLError(.dataLengthExceedsMaximum) }
            data.append(byte)
        }
        try Task.checkCancellation()
        var headers: [String: String] = [:]
        for field in ["content-type", "etag", "last-modified", "retry-after"] {
            headers[field] = http.value(forHTTPHeaderField: field)
        }
        return (http.statusCode, headers, String(decoding: data, as: UTF8.self))
    }
}

private final class RefuseRedirects: NSObject, URLSessionTaskDelegate {
    nonisolated func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                                newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

/// The web view keeps its message handler, which would otherwise keep the host.
private final class WeakBridge: NSObject, WKScriptMessageHandlerWithReply {
    private weak var host: LibraryHost?
    init(_ host: LibraryHost) { self.host = host }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard let host, message.frameInfo.isMainFrame, message.frameInfo.securityOrigin.protocol == LibraryHost.scheme,
              let body = message.body as? [String: Any] else { return replyHandler(nil, "Unsupported request") }
        host.answer(body, reply: replyHandler)
    }
}

// MARK: - Page files

extension LibraryHost {
    final class FileHandler: NSObject, WKURLSchemeHandler {
        private static let types = ["html": "text/html", "js": "text/javascript", "css": "text/css", "png": "image/png", "json": "application/json"]
        private let root: URL
        init(root: URL) { self.root = root.standardizedFileURL }

        func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
            guard let url = task.request.url else { return task.didFailWithError(URLError(.badURL)) }
            let file = root.appendingPathComponent(url.path).standardizedFileURL
            guard file.path.hasPrefix(root.path + "/"), let data = try? Data(contentsOf: file),
                  let type = Self.types[file.pathExtension],
                  let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: [
                      "Content-Type": "\(type); charset=utf-8",
                      "Content-Security-Policy": "script-src \(LibraryHost.scheme):; object-src 'none'; frame-src 'none'"
                  ])
            else { return task.didFailWithError(URLError(.fileDoesNotExist)) }
            task.didReceive(response)
            task.didReceive(data)
            task.didFinish()
        }

        func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
    }
}

// MARK: - Leaving the page

extension LibraryHost: WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { return decisionHandler(.cancel) }
        if action.shouldPerformDownload { return decisionHandler(.download) }
        if url.scheme == Self.scheme { return decisionHandler(.allow) }
        openInBrowser(url)
        decisionHandler(.cancel)
    }

    /// Continue and site links ask for a new tab.
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction,
                 windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = action.request.url { openInBrowser(url) }
        return nil
    }

    /// iOS ends a background page's process to free memory.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { load() }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) { download.delegate = self }

    func openInBrowser(_ url: URL) {
        guard ["http", "https"].contains(url.scheme ?? "") else { return }
#if os(iOS)
        UIApplication.shared.open(url)
#else
        NSWorkspace.shared.open(url)
#endif
    }

    func downloadDidFinish(_ download: WKDownload) {
        guard let file = downloads.removeValue(forKey: ObjectIdentifier(download)) else { return }
#if os(iOS)
        let share = UIActivityViewController(activityItems: [file], applicationActivities: nil)
        share.popoverPresentationController?.sourceView = webView
        share.popoverPresentationController?.sourceRect = CGRect(x: webView.bounds.maxX - 60, y: 60, width: 1, height: 1)
        presenter?.present(share, animated: true)
#else
        guard let destination = destinations.removeValue(forKey: ObjectIdentifier(download)) else {
            try? FileManager.default.removeItem(at: file)
            return
        }
        do {
            try BackupFile.commit(file, to: destination)
            NSWorkspace.shared.activateFileViewerSelecting([destination])
        } catch {
            show(message: "Could not export your library: \(error.localizedDescription)") {}
        }
#endif
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        if let file = downloads.removeValue(forKey: ObjectIdentifier(download)) { try? FileManager.default.removeItem(at: file) }
#if os(macOS)
        destinations.removeValue(forKey: ObjectIdentifier(download))
#endif
        show(message: "Could not export your library: \(error.localizedDescription)") {}
    }

#if os(iOS)
    private var presenter: UIViewController? { webView.window?.rootViewController }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let file = folder.appendingPathComponent(suggestedFilename)
        downloads[ObjectIdentifier(download)] = file
        completionHandler(file)
    }

    private func show(message: String, done: @escaping () -> Void) {
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in done() })
        guard let presenter else { return done() }
        presenter.present(alert, animated: true)
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping (Bool) -> Void) {
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(false) })
        alert.addAction(UIAlertAction(title: "Continue", style: .destructive) { _ in completionHandler(true) })
        guard let presenter else { return completionHandler(false) }
        presenter.present(alert, animated: true)
    }
#else
    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        let panel = NSSavePanel()
        panel.nameFieldStringValue = suggestedFilename
        panel.begin { result in
            guard result == .OK, let file = panel.url else { return completionHandler(nil) }
            // Keep any existing backup intact until the entire download succeeds.
            let temporary = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            self.destinations[ObjectIdentifier(download)] = file
            self.downloads[ObjectIdentifier(download)] = temporary
            completionHandler(temporary)
        }
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping ([URL]?) -> Void) {
        let panel = NSOpenPanel()
        panel.allowedContentTypes = [.json]
        panel.begin { completionHandler($0 == .OK ? panel.urls : nil) }
    }

    private func show(message: String, done: @escaping () -> Void) {
        let alert = NSAlert()
        alert.messageText = message
        alert.runModal()
        done()
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping (Bool) -> Void) {
        let alert = NSAlert()
        alert.messageText = message
        alert.addButton(withTitle: "Continue")
        alert.addButton(withTitle: "Cancel")
        completionHandler(alert.runModal() == .alertFirstButtonReturn)
    }
#endif

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping () -> Void) {
        show(message: message, done: completionHandler)
    }
}
