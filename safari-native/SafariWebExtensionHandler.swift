import AuthenticationServices
import SafariServices
import WidgetKit

@available(macOS 12.0, iOS 15.0, *)
final class SafariWebExtensionHandler: NSObject, NSExtensionRequestHandling, ASWebAuthenticationPresentationContextProviding {
    private var authenticationSession: ASWebAuthenticationSession?

    func beginRequest(with context: NSExtensionContext) {
        guard
            let request = context.inputItems.first as? NSExtensionItem,
            let message = request.userInfo?[SFExtensionMessageKey] as? [String: Any],
            let messageType = message["type"] as? String
        else { return complete(context, error: "Unsupported native message") }

        ExtensionStateStore.write(true)

        switch messageType {
        case "novel-tracker.oauth.authorize": authorize(message, context: context)
        case "novel-tracker.http.request": performHTTPRequest(message, context: context)
        case "novel-tracker.sync-session":
            do { complete(context, payload: try NativeHTTP.syncSession(message, slot: .webExtension, platform: "safari")) }
            catch { complete(context, error: error.localizedDescription) }
        case "novel-tracker.auth.get": readSession(context)
        case "novel-tracker.auth.store": storeSession(message, context: context)
        case "novel-tracker.auth.clear": clearSession(message, context: context)
        case "novel-tracker.status.store": storeLastTracked(message, context: context)
        default: complete(context, error: "Unsupported native message")
        }
    }

    private func authorize(_ message: [String: Any], context: NSExtensionContext) {
#if os(iOS)
        complete(context, error: "Open the Novel Tracker app and sign in before using Safari sync.")
#else
        guard
            let value = message["authorizationUrl"] as? String,
            let url = URL(string: value), url.scheme == "https",
            url.host == "auth.novel.bghimire.com" ||
                (url.host == "api.novel.bghimire.com" && url.path == "/better-auth/authorize"),
            message["callbackScheme"] as? String == "noveltracker"
        else { return complete(context, error: "Invalid authorization request") }
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            let session = ASWebAuthenticationSession(url: url, callbackURLScheme: "noveltracker") { [weak self] callback, error in
                guard let self else { return }
                if let callback { self.complete(context, payload: ["callbackUrl": callback.absoluteString]) }
                else { self.complete(context, error: error?.localizedDescription ?? "Authentication was cancelled") }
                self.authenticationSession = nil
            }
            session.presentationContextProvider = self
            session.prefersEphemeralWebBrowserSession = false
            self.authenticationSession = session
            if !session.start() {
                self.complete(context, error: "Safari could not start authentication")
                self.authenticationSession = nil
            }
        }
#endif
    }

    private func readSession(_ context: NSExtensionContext) {
        do { complete(context, payload: ["session": try SharedSession.read() ?? NSNull(), "loginHint": SharedSession.loginHint() ?? ""]) }
        catch { complete(context, error: error.localizedDescription) }
    }

    private func storeSession(_ message: [String: Any], context: NSExtensionContext) {
        guard let session = message["session"] as? [String: Any] else { return complete(context, error: "Invalid authentication session") }
        do {
#if os(macOS)
            let allowMissing = true
#else
            let allowMissing = false
#endif
            try SharedSession.write(session, expected: message["expected"] as? [String: Any], allowMissing: allowMissing)
            complete(context, payload: ["stored": true])
        }
        catch { complete(context, error: error.localizedDescription) }
    }

    private func clearSession(_ message: [String: Any], context: NSExtensionContext) {
        do {
            guard let expected = message["expected"] as? [String: Any] else { throw SharedSession.Changed() }
            NativeHTTP.endSyncSessions(try SharedSession.clear(expected: expected), platform: "safari")
            complete(context, payload: ["cleared": true])
        }
        catch { complete(context, error: error.localizedDescription) }
    }

    private func storeLastTracked(_ message: [String: Any], context: NSExtensionContext) {
        guard let status = LastTrackedStore.validated(message["status"]) else {
            return complete(context, error: "Invalid tracking status")
        }
        do {
            try LastTrackedStore.write(status, for: message["subject"] as? String ?? "")
            WidgetCenter.shared.reloadAllTimelines()
            complete(context, payload: ["stored": true])
        }
        catch { complete(context, error: error.localizedDescription) }
    }

    private func performHTTPRequest(_ message: [String: Any], context: NSExtensionContext) {
        NativeHTTP.send(message) { [weak self] response in self?.complete(context, payload: response) }
    }

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor { ASPresentationAnchor() }

    private func complete(_ context: NSExtensionContext, error: String) { complete(context, payload: ["error": error]) }
    private func complete(_ context: NSExtensionContext, payload: [String: Any]) {
        let response = NSExtensionItem()
        response.userInfo = [SFExtensionMessageKey: payload]
        context.completeRequest(returningItems: [response], completionHandler: nil)
    }
}
