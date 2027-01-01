import AuthenticationServices
import CryptoKit
import WidgetKit

private let issuer = "https://auth.novel.bghimire.com/realms/novel-tracker"
private let apiBaseURL = "https://api.novel.bghimire.com"
private let apiVersion = "v1"
private let clientID = "novel-tracker-extension"
private let callbackURL = "noveltracker://oauth/callback"

/// Mirrors src/lib/config.js. The issuer selects eligible releases and readers.
///
/// Sign in with Apple is required by App Store guideline 4.8. Because it is
/// brokered rather than native, the same account also works from Chrome and
/// Firefox, where a native Apple flow would not exist.
struct SignInProvider: Identifiable {
    let id: String
    let label: String
    let idpHint: String
}

let signInProviders = [
    SignInProvider(id: "google", label: "Sign in with Google", idpHint: "google"),
    SignInProvider(id: "apple", label: "Sign in with Apple", idpHint: "apple")
]

enum OAuthError: LocalizedError {
    case couldNotStart
    case unverifiedResponse
    case tokenExchange
    case notSignedIn
    case deletion
    case appleSignInRequired

    var errorDescription: String? {
        switch self {
        case .couldNotStart: return "Could not open the sign-in page."
        case .unverifiedResponse: return "The authorization response could not be verified. Please try again."
        case .tokenExchange: return "The authentication server rejected the token exchange."
        case .notSignedIn: return "Please sign in again and retry."
        case .deletion: return "Please try again."
        case .appleSignInRequired: return "Sign out and sign back in with Apple before deleting this account. Your library is unchanged."
        }
    }
}

/// The app's side of the account: signing in and out, and deleting it.
@MainActor
final class AppAccount: NSObject, ASWebAuthenticationPresentationContextProviding {
    static let shared = AppAccount()
    /// Posted after the shared session appears, changes or goes away.
    static let changed = Notification.Name("NovelTrackerAccountChanged")

    private var authentication: ASWebAuthenticationSession?
    private var anchor: ASPresentationAnchor?

    var session: [String: Any]? { try? SharedSession.read() }

    var subject: String? {
        (session?["subject"] as? String).flatMap { $0.isEmpty ? nil : $0 }
    }

    func signIn(with provider: SignInProvider, from window: ASPresentationAnchor?) async throws {
        if try await directoryLogin(provider, from: window) { return }
        let verifier = randomValue(byteCount: 48)
        let state = randomValue(byteCount: 24)
        var parts = URLComponents(string: "\(issuer)/protocol/openid-connect/auth")!
        parts.queryItems = [
            .init(name: "client_id", value: clientID), .init(name: "redirect_uri", value: callbackURL),
            .init(name: "response_type", value: "code"), .init(name: "scope", value: "openid profile email offline_access"),
            .init(name: "state", value: state), .init(name: "nonce", value: randomValue(byteCount: 24)),
            .init(name: "code_challenge", value: Data(SHA256.hash(data: Data(verifier.utf8))).base64URL),
            .init(name: "code_challenge_method", value: "S256"),
            .init(name: "kc_idp_hint", value: provider.idpHint)
        ]
        let callback = try await authorize(parts.url!, from: window)
        let values = URLComponents(url: callback, resolvingAgainstBaseURL: false)?.queryItems
        guard values?.first(where: { $0.name == "state" })?.value == state,
              let code = values?.first(where: { $0.name == "code" })?.value else { throw OAuthError.unverifiedResponse }

        let tokens = try await requestTokens([
            "grant_type": "authorization_code", "client_id": clientID, "redirect_uri": callbackURL,
            "code": code, "code_verifier": verifier
        ])
        guard let access = tokens["access_token"] as? String, let refresh = tokens["refresh_token"] as? String else { throw OAuthError.tokenExchange }
        let idToken = tokens["id_token"] as? String ?? ""
        let claims = decodeJWT(idToken.isEmpty ? access : idToken)
        try SharedSession.write([
            "accessToken": access, "refreshToken": refresh, "idToken": idToken, "expiresAt": expiry(tokens),
            "subject": claims["sub"] as? String ?? "", "email": claims["email"] as? String ?? "",
            "name": claims["name"] as? String ?? claims["preferred_username"] as? String ?? "",
            // Keycloak's `provider` claim when the mapper is present,
            // otherwise the button that was tapped. Account deletion needs it
            // to know whether to revoke an Apple grant.
            "provider": claims["provider"] as? String ?? provider.id
        ])
        sessionChanged()
    }

    private func directoryLogin(_ provider: SignInProvider, from window: ASPresentationAnchor?) async throws -> Bool {
        guard try SharedSession.read() == nil else { throw SharedSession.Changed() }
        let hint = SharedSession.loginHint() ?? ""
        let verifier = randomValue(byteCount: 32), state = randomValue(byteCount: 32)
        let fields = ["hint": hint, "provider": provider.id, "redirect_uri": callbackURL, "state": state,
                      "code_challenge": Data(SHA256.hash(data: Data(verifier.utf8))).base64URL]
        guard let start = try? await NativeHTTP.credential("login-start", fields, platform: Self.clientPlatform),
              let ticket = start["request"] as? String else { return false }
        var url = URLComponents(string: NativeHTTP.betterIssuer + "/authorize")!
        url.queryItems = [.init(name: "request", value: ticket)]
        let callback = try await authorize(url.url!, from: window)
        let values = URLComponents(url: callback, resolvingAgainstBaseURL: false)?.queryItems
        guard callback.absoluteString.components(separatedBy: "?").first == callbackURL,
              values?.first(where: { $0.name == "state" })?.value == state else { throw OAuthError.unverifiedResponse }
        if values?.first(where: { $0.name == "error" })?.value == "use_keycloak" { return false }
        guard let code = values?.first(where: { $0.name == "code" })?.value else { throw OAuthError.unverifiedResponse }
        let tokens = try await NativeHTTP.credential("login", ["code": code, "code_verifier": verifier], platform: Self.clientPlatform)
        guard let access = tokens["access_token"] as? String, let refresh = tokens["refresh_token"] as? String,
              let subject = decodeJWT(access)["sub"] as? String, !subject.isEmpty,
              Self.validLogin(tokens, provider.id, subject), session == nil else { throw OAuthError.unverifiedResponse }
        try SharedSession.write(["accessToken": access, "refreshToken": refresh, "expiresAt": expiry(tokens),
            "subject": subject, "email": tokens["email"] as? String ?? "", "provider": provider.id])
        sessionChanged()
        return true
    }

    private static func validLogin(_ tokens: [String: Any], _ provider: String, _ subject: String) -> Bool {
        guard let access = tokens["access_token"] as? String, SharedSession.isBetterLogin(access),
              tokens["provider"] as? String == provider, tokens["refresh_token"] is String else { return false }
        let claims = decodeJWT(access)
        let audiences = claims["aud"] as? [String] ?? [claims["aud"] as? String ?? ""]
        return claims["sub"] as? String == subject && claims["client_id"] as? String == NativeHTTP.clientID &&
            audiences.contains(apiBaseURL) && claims["sid"] is String &&
            ((claims["exp"] as? NSNumber)?.doubleValue ?? 0) > Date().timeIntervalSince1970
    }

    func signOut(expected: [String: Any]? = nil) throws {
        NativeHTTP.endSyncSessions(try SharedSession.clear(expected: expected), platform: Self.clientPlatform)
        sessionChanged()
    }

    func deleteAccount() async throws {
        guard let subject else { throw OAuthError.notSignedIn }
        let token = try await accessToken()
        guard self.subject == subject, session?["accessToken"] as? String == token else { throw OAuthError.notSignedIn }
        var request = URLRequest(url: URL(string: "\(apiBaseURL)/\(apiVersion)/account")!)
        request.httpMethod = "DELETE"
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.setValue(String(apiVersion.dropFirst()), forHTTPHeaderField: "X-Novel-Tracker-API-Version")
        request.setValue(
            Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "unknown",
            forHTTPHeaderField: "X-Novel-Tracker-Client-Version"
        )
        request.setValue(Self.clientPlatform, forHTTPHeaderField: "X-Novel-Tracker-Client-Platform")
        let (data, response) = try await URLSession.shared.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        if status == 409, (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["error"] as? String == "apple_reauthentication_required" {
            throw OAuthError.appleSignInRequired
        }
        guard (200..<300).contains(status) else { throw OAuthError.deletion }
        eraseLibrary(of: subject)
        if let current = session, current["subject"] as? String == subject, current["accessToken"] as? String == token {
            try signOut(expected: current)
            SharedSession.forgetLoginHint()
        }
    }

    /// Everything this device keeps for a deleted account.
    func eraseLibrary(of subject: String) {
        LibraryStore.erase(subject: subject)
#if os(iOS)
        SharedSave.removeAll(for: subject)
#endif
    }

    /// Call after anything else, such as the library page, changed the session.
    func sessionChanged() {
        if subject == nil { ReadingSnapshot.clear() }
        WidgetCenter.shared.reloadAllTimelines()
        NotificationCenter.default.post(name: Self.changed, object: nil)
    }

    /// The API's usage counts know the iOS app by name; the Mac app counts as Safari.
#if os(iOS)
    static let clientPlatform = "safari-ios-app"
#else
    static let clientPlatform = "safari"
#endif

    /// Refresh through the issuer that created this login before deleting an account.
    private func accessToken() async throws -> String {
        guard var session, let access = session["accessToken"] as? String,
              let refresh = session["refreshToken"] as? String else { throw OAuthError.notSignedIn }
        if Date().timeIntervalSince1970 * 1000 < (session["expiresAt"] as? NSNumber)?.doubleValue ?? 0 { return access }
        let expected = session
        let tokens: [String: Any]
        if SharedSession.isBetterLogin(access) {
            try SharedSession.reserveRefresh(expected)
            tokens = try await NativeHTTP.credential("refresh", ["refresh_token": refresh], platform: Self.clientPlatform)
            guard let provider = session["provider"] as? String, let owner = session["subject"] as? String,
                  Self.validLogin(tokens, provider, owner), tokens["refresh_token"] as? String != refresh
            else { throw OAuthError.unverifiedResponse }
        } else {
            tokens = try await requestTokens(["grant_type": "refresh_token", "client_id": clientID, "refresh_token": refresh])
        }
        guard let refreshed = tokens["access_token"] as? String else { throw OAuthError.tokenExchange }
        session["accessToken"] = refreshed
        session["refreshToken"] = tokens["refresh_token"] as? String ?? refresh
        session["expiresAt"] = expiry(tokens)
        try SharedSession.write(session, expected: expected)
        return refreshed
    }

    private func authorize(_ url: URL, from window: ASPresentationAnchor?) async throws -> URL {
        anchor = window
        defer { authentication = nil }
        return try await withCheckedThrowingContinuation { continuation in
            // A session that fails to start may still call its handler.
            var waiting: CheckedContinuation<URL, Error>? = continuation
            func finish(_ result: Result<URL, Error>) {
                waiting?.resume(with: result)
                waiting = nil
            }
            let request = ASWebAuthenticationSession(url: url, callbackURLScheme: "noveltracker") { callback, error in
                DispatchQueue.main.async {
                    finish(callback.map(Result.success) ?? .failure(error ?? OAuthError.unverifiedResponse))
                }
            }
            request.presentationContextProvider = self
            request.prefersEphemeralWebBrowserSession = false
            authentication = request
            if !request.start() { finish(.failure(OAuthError.couldNotStart)) }
        }
    }

    private func requestTokens(_ form: [String: String]) async throws -> [String: Any] {
        var request = URLRequest(url: URL(string: "\(issuer)/protocol/openid-connect/token")!)
        request.httpMethod = "POST"
        request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        request.httpBody = Data(formEncoded(form).utf8)
        let (data, response) = try await URLSession.shared.data(for: request)
        guard let status = (response as? HTTPURLResponse)?.statusCode, (200..<300).contains(status),
              let tokens = try JSONSerialization.jsonObject(with: data) as? [String: Any] else { throw OAuthError.tokenExchange }
        return tokens
    }

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        anchor ?? ASPresentationAnchor()
    }
}

private func expiry(_ tokens: [String: Any]) -> Double {
    let seconds = (tokens["expires_in"] as? NSNumber)?.doubleValue ?? 300
    return Date().timeIntervalSince1970 * 1000 + max(0, seconds - 30) * 1000
}
private func randomValue(byteCount: Int) -> String { var bytes = [UInt8](repeating: 0, count: byteCount); _ = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes); return Data(bytes).base64URL }
private func formEncoded(_ values: [String: String]) -> String { var components = URLComponents(); components.queryItems = values.map(URLQueryItem.init); return components.percentEncodedQuery ?? "" }
private func decodeJWT(_ token: String) -> [String: Any] { let parts = token.split(separator: "."); guard parts.count > 1, let data = Data(base64URLEncoded: String(parts[1])), let value = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return [:] }; return value }
private extension Data {
    var base64URL: String { base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "") }
    init?(base64URLEncoded value: String) { var input = value.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/"); input += String(repeating: "=", count: (4 - input.count % 4) % 4); self.init(base64Encoded: input) }
}
