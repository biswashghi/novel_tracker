import Foundation
import Security
import CryptoKit

/// Small JSON records shared by the app, the Safari extension and the widget
/// through one keychain access group.
enum SharedKeychain {
#if SYNC_KEYCHAIN_TEST
    // A fresh namespace for each standalone, unsigned macOS test invocation.
    private static let testPrefix = "test." + UUID().uuidString + "."
#endif
    static func read(service: String, account: String) throws -> Data? {
        var query = item(service, account)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = result as? Data else { throw failure(status) }
        return data
    }

#if os(iOS)
    /// Every record of one service, by account.
    static func readAll(service: String) throws -> [String: Data] {
        var query = item(service, "")
        query[kSecAttrAccount as String] = nil
        query[kSecReturnData as String] = true
        query[kSecReturnAttributes as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitAll
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecItemNotFound { return [:] }
        guard status == errSecSuccess, let items = result as? [[String: Any]] else { throw failure(status) }
        return items.reduce(into: [:]) { records, item in
            if let account = item[kSecAttrAccount as String] as? String { records[account] = item[kSecValueData as String] as? Data }
        }
    }
#endif

    static func write(_ data: Data, service: String, account: String) throws {
        let query = item(service, account)
        let attributes: [String: Any] = [
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        ]
        let status = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
        if status == errSecSuccess { return }
        guard status == errSecItemNotFound else { throw failure(status) }
        removeLegacyCopy(service, account)
        let added = SecItemAdd(query.merging(attributes) { $1 } as CFDictionary, nil)
        guard added == errSecSuccess else { throw failure(added) }
    }

    static func delete(service: String, account: String) throws {
        removeLegacyCopy(service, account)
        let status = SecItemDelete(item(service, account) as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw failure(status) }
    }

    private static func item(_ service: String, _ account: String) -> [String: Any] {
        var query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account
        ]
        if let group = Bundle.main.object(forInfoDictionaryKey: "NovelTrackerKeychainAccessGroup") as? String, !group.isEmpty {
            query[kSecAttrAccessGroup as String] = group
        }
#if SYNC_KEYCHAIN_TEST
        query[kSecAttrService as String] = testPrefix + service
#elseif os(macOS)
        // Without this a Mac item belongs to the program that made it, and the
        // app can't read the session the extension saved.
        query[kSecUseDataProtectionKeychain as String] = true
#endif
        return query
    }

    // SecItemAdd is exclusive across the containing app and extension processes.
    // Hold this only for local Keychain changes. Fail busy and retry on the next
    // sync. A crashed writer leaves a recoverable, uniquely labelled lease.
    private static let staleAfter: TimeInterval = 30
    static func changingLogin<T>(_ work: () throws -> T) throws -> T {
        let query = item("app.noveltracker.auth", "session-writer")
        let label = UUID().uuidString
        let owner = query.merging([kSecAttrLabel as String: label]) { $1 }
        func acquire() -> OSStatus {
            var attributes = owner
            attributes[kSecValueData as String] = Data(label.utf8)
            attributes[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            return SecItemAdd(attributes as CFDictionary, nil)
        }
        let status = acquire()
        if status != errSecSuccess {
            guard status == errSecDuplicateItem else { throw failure(status) }
            var lookup = query
            lookup[kSecReturnAttributes as String] = true
            var result: CFTypeRef?
            guard SecItemCopyMatching(lookup as CFDictionary, &result) == errSecSuccess,
                  let metadata = result as? [String: Any],
                  let created = metadata[kSecAttrCreationDate as String] as? Date,
                  created.timeIntervalSinceNow < -staleAfter,
                  let old = metadata[kSecAttrLabel as String] as? String else { throw SharedSession.Changed() }
            var expired = query
            expired[kSecAttrLabel as String] = old
            guard SecItemDelete(expired as CFDictionary) == errSecSuccess,
                  acquire() == errSecSuccess else { throw SharedSession.Changed() }
        }
        defer { SecItemDelete(owner as CFDictionary) }
        return try work()
    }

    /// Mac versions up to 1.6 saved the extension's items without sharing them.
    /// Only the extension that made such an item can remove it without a prompt.
    private static func removeLegacyCopy(_ service: String, _ account: String) {
#if os(macOS)
        guard Bundle.main.bundlePath.hasSuffix(".appex") else { return }
        var query = item(service, account)
        query[kSecUseDataProtectionKeychain as String] = nil
        SecItemDelete(query as CFDictionary)
#endif
    }

    private static func failure(_ status: OSStatus) -> NSError {
        NSError(domain: NSOSStatusErrorDomain, code: Int(status))
    }
}

/// The signed-in session. Token refresh, sign-in and sign-out on either side
/// update this one copy.
enum SharedSession {
    private static let service = "app.noveltracker.auth"
    private static let account = "keycloak-session"
    private static let fields = Set(["accessToken", "refreshToken", "idToken", "expiresAt", "subject", "email", "name", "provider"])

    static func read() throws -> [String: Any]? {
        guard let data = try SharedKeychain.read(service: service, account: account) else { return nil }
        guard let session = try JSONSerialization.jsonObject(with: data) as? [String: Any] else { throw Invalid() }
        return session
    }

    // A native message can arrive after the app has rotated or replaced the login.
    static func matches(_ current: [String: Any]?, expected: [String: Any]) -> Bool {
        ["subject", "accessToken", "refreshToken"].allSatisfy { key in
            guard let value = expected[key] as? String else { return false }
            return current?[key] as? String == value
        }
    }

    // A one-use refresh token may be rotated by either process. Reserve it
    // before leaving for the network. A replacement token is immediately usable.
    private static let rotation = "reserved-refresh"
    private static let rotationTimeout: TimeInterval = 30
    static func reserveRefresh(_ expected: [String: Any]) throws {
        try SharedKeychain.changingLogin {
            guard matches(try read(), expected: expected),
                  let token = expected["refreshToken"] as? String, !token.isEmpty else { throw Changed() }
            let key = Data(SHA256.hash(data: Data(token.utf8))).base64EncodedString()
            let now = Date().timeIntervalSince1970
            if let data = try SharedKeychain.read(service: service, account: rotation),
               let reserved = try JSONSerialization.jsonObject(with: data) as? [String: Double],
               let started = reserved[key], now >= started, now - started < rotationTimeout { throw Changed() }
            try SharedKeychain.write(JSONSerialization.data(withJSONObject: [key: now]), service: service, account: rotation)
        }
    }

    struct Changed: LocalizedError {
        var errorDescription: String? { "The shared account changed" }
    }

    static func write(_ session: [String: Any], expected: [String: Any]? = nil, allowMissing: Bool = false) throws {
        try SharedKeychain.changingLogin {
            let current = try read()
            if let expected {
                if !matches(current, expected: expected) {
                    guard current == nil, allowMissing, try canRestoreLegacy(expected) else { throw Changed() }
                }
            } else if current != nil { throw Changed() }
            try save(session)
        }
    }

    fileprivate static func save(_ session: [String: Any]) throws {
        guard
            session["accessToken"] is String,
            session["refreshToken"] is String,
            session["expiresAt"] is NSNumber,
            session["subject"] is String,
            Set(session.keys).isSubset(of: fields)
        else { throw Invalid() }
        try SharedKeychain.write(JSONSerialization.data(withJSONObject: session), service: service, account: account)
    }

    private static let hintAccount = "returning-login"

    static func forgetLoginHint() {
        try? SharedKeychain.delete(service: service, account: hintAccount)
    }

    static func canRestoreLegacy(_ expected: [String: Any]) throws -> Bool {
        guard let access = expected["accessToken"] as? String, !access.isEmpty, !isBetterLogin(access),
              let refresh = expected["refreshToken"] as? String, !refresh.isEmpty else { return false }
        return try SharedKeychain.read(service: service, account: hintAccount) == nil
    }

    static func loginHint() -> String? {
        guard let data = try? SharedKeychain.read(service: service, account: hintAccount) else { return nil }
        return String(data: data, encoding: .utf8)
    }

    static func isBetterLogin(_ token: String, subject: String? = nil) -> Bool {
        let parts = token.split(separator: ".")
        guard parts.count == 3 else { return false }
        var text = String(parts[1]).replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        text += String(repeating: "=", count: (4 - text.count % 4) % 4)
        guard let bytes = Data(base64Encoded: text),
              let claims = try? JSONSerialization.jsonObject(with: bytes) as? [String: Any] else { return false }
        return claims["iss"] as? String == "https://api.novel.bghimire.com/better-auth" &&
            (subject == nil || claims["sub"] as? String == subject)
    }

    static func clear(expected: [String: Any]? = nil) throws -> [String] {
        try SharedKeychain.changingLogin {
            guard let current = try read() else { return [] }
            if let expected, !matches(current, expected: expected) { throw Changed() }
            return try remove(current)
        }
    }

    private static func remove(_ current: [String: Any]) throws -> [String] {
        if let subject = current["subject"] as? String {
            let hint = Data(SHA256.hash(data: Data(subject.utf8))).base64EncodedString()
                .replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
                .replacingOccurrences(of: "=", with: "")
            try? SharedKeychain.write(Data(hint.utf8), service: service, account: hintAccount)
        }
        LastTrackedStore.clear()
        try SharedKeychain.delete(service: service, account: account)
        try? SharedKeychain.delete(service: service, account: rotation)
        var tokens = SyncCredentials.clearAll()
        if let access = current["accessToken"] as? String, isBetterLogin(access),
           let refresh = current["refreshToken"] as? String { tokens.append(refresh) }
        return tokens
    }

    struct Invalid: LocalizedError {
        var errorDescription: String? { "The shared authentication session is invalid" }
    }
}

/// A secondary sync login belongs to one Keycloak session. Each process
/// rotates its own credentials without touching the shared sign-in.
enum SyncCredentials {
    enum Slot: String, CaseIterable { case app, webExtension }
    private static let service = "app.noveltracker.sync"
    private static let bindingLength = (256 + 5) / 6 // unpadded base64url SHA-256
    private static let fields = Set(["revision", "provisional", "issuer", "sessionId", "subject", "provider", "accessToken", "refreshToken", "expiresAt"])

    static func handle(_ message: [String: Any], slot: Slot) throws -> [String: Any] {
        if message["operation"] as? String == "reserveRefresh" {
            guard let expected = message["expected"] as? [String: Any] else { throw SharedSession.Invalid() }
            try SharedSession.reserveRefresh(expected)
            return ["ok": true]
        }
        if message["operation"] as? String == "read" { return try perform(message, slot: slot) }
        return try SharedKeychain.changingLogin { try perform(message, slot: slot) }
    }

    private static func perform(_ message: [String: Any], slot: Slot) throws -> [String: Any] {
        guard let expected = message["expected"] as? [String: Any],
              let subject = expected["subject"] as? String, !subject.isEmpty,
              let binding = message["binding"] as? String, binding.utf8.count == bindingLength
        else { throw SharedSession.Changed() }
        let login = try SharedSession.read()
#if os(macOS)
        // Through 1.6 the Mac extension used a private Keychain. Ask its
        // existing refresh flow to establish the shared login, never copy
        // the caller's proposed credential into an empty slot on a read.
        if slot == .webExtension, message["operation"] as? String == "read",
           login == nil, try SharedSession.canRestoreLegacy(expected) {
            return ["refreshLegacy": true]
        }
#endif
        guard SharedSession.matches(login, expected: expected) else { throw SharedSession.Changed() }

        let account = slot.rawValue
        let item = try read(slot)
        let stored = item?["record"] as? [String: Any]
        let current = item?["binding"] as? String == binding && stored?["subject"] as? String == subject ? stored : nil
        if message["operation"] as? String == "read" {
            if let current { return ["ok": true, "record": current] }
            return ["ok": true]
        }
        guard message["expectedRevision"] as? String == (current?["revision"] as? String ?? "")
        else { throw SharedSession.Changed() }
        switch message["operation"] as? String {
        case "write":
            guard let record = message["record"] as? [String: Any], Set(record.keys) == fields,
                  record["subject"] as? String == subject, record["provider"] as? String == expected["provider"] as? String,
                  let revision = record["revision"] as? String, UUID(uuidString: revision) != nil,
                  let provisional = record["provisional"] as? Bool,
                  provisional || (current?["revision"] as? String == revision && current?["provisional"] as? Bool == true),
                  record["issuer"] as? String == "https://api.novel.bghimire.com/better-auth",
                  record["accessToken"] is String, record["refreshToken"] is String, record["expiresAt"] is NSNumber
            else { throw SharedSession.Invalid() }
            let data = try JSONSerialization.data(withJSONObject: ["binding": binding, "record": record] as [String: Any])
            try SharedKeychain.write(data, service: service, account: account)
        case "promote":
            // Only the committed, probed pair already stored in this slot can
            // become primary. The old binding stops matching as soon as we save.
            guard let current, current["provisional"] as? Bool == false,
                  current["provider"] as? String == expected["provider"] as? String,
                  let record = message["record"] as? [String: Any],
                  SharedSession.matches(current, expected: record),
                  let access = current["accessToken"] as? String, SharedSession.isBetterLogin(access, subject: subject),
                  let old = expected["accessToken"] as? String, !SharedSession.isBetterLogin(old),
                  let login = try SharedSession.read(), SharedSession.matches(login, expected: expected)
            else { throw SharedSession.Changed() }
            var next = login
            for key in ["accessToken", "refreshToken", "expiresAt"] { next[key] = current[key] }
            next["idToken"] = ""
            try SharedSession.save(next)
            guard SharedSession.matches(try SharedSession.read(), expected: next) else { throw SharedSession.Changed() }
            let retired = clearAll().filter { $0 != next["refreshToken"] as? String }
            return ["ok": true, "retired": retired]
        case "clear":
            guard current != nil else { throw SharedSession.Changed() }
            try SharedKeychain.delete(service: service, account: account)
        default:
            throw SharedSession.Invalid()
        }
        return ["ok": true]
    }

    private static func read(_ slot: Slot) throws -> [String: Any]? {
        guard let data = try SharedKeychain.read(service: service, account: slot.rawValue) else { return nil }
        guard let item = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              item["binding"] is String, item["record"] is [String: Any] else { throw SharedSession.Invalid() }
        return item
    }

    static func clearAll() -> [String] {
        return Slot.allCases.compactMap { slot in
            let item = try? read(slot)
            let record = item?["record"] as? [String: Any]
            try? SharedKeychain.delete(service: service, account: slot.rawValue)
            return record?["refreshToken"] as? String
        }
    }
}

/// The chapter most recently saved or followed in Safari. The app and widget
/// can't read the extension's storage, so the extension hands it over here.
enum LastTrackedStore {
    // The native boundary independently validates the JS bookmark contract.
    static let maxTextLength = 300
    static let maxURLLength = 2048
    private static let service = "app.noveltracker.status"
    private static let account = "last-tracked"

    static func validated(_ value: Any?) -> [String: String]? {
        guard let status = value as? [String: Any],
              Set(status.keys).isSubset(of: ["title", "chapterLabel", "chapterUrl", "source", "at", "novelId"]),
              let title = status["title"] as? String, title.count <= maxTextLength,
              let chapterLabel = status["chapterLabel"] as? String, chapterLabel.count <= maxTextLength,
              let chapterUrl = status["chapterUrl"] as? String, chapterUrl.count <= maxURLLength,
              let url = URL(string: chapterUrl), ["http", "https"].contains(url.scheme ?? ""),
              let source = status["source"] as? String, ["auto", "manual", "share"].contains(source),
              let at = status["at"] as? String, at.count <= 40
        else { return nil }
        var result = ["title": title, "chapterLabel": chapterLabel, "chapterUrl": chapterUrl, "source": source, "at": at]
        if let id = status["novelId"] as? String, !id.isEmpty, id.count <= 300 { result["novelId"] = id }
        return result
    }

    static func read(for owner: String? = nil) -> [String: String]? {
        guard let data = try? SharedKeychain.read(service: service, account: account),
              let session = try? SharedSession.read() ?? [:] else { return nil }
        let subject = session["subject"] as? String ?? ""
        guard owner == nil || owner == subject else { return nil }
        return decode(data, for: subject)
    }

    static func decode(_ data: Data, for subject: String) -> [String: String]? {
        guard let stored = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              stored["subject"] as? String == subject else { return nil }
        return validated(stored["status"])
    }

    static func write(_ status: [String: String], for subject: String) throws {
        guard subject == (try SharedSession.read()?["subject"] as? String ?? "") else { throw SharedSession.Invalid() }
        let data = try JSONSerialization.data(withJSONObject: ["subject": subject, "status": status] as [String: Any])
        try SharedKeychain.write(data, service: service, account: account)
    }

    static func clear() {
        try? SharedKeychain.delete(service: service, account: account)
    }
}

/// Whether the Safari extension is on, for the share menu, which can't ask.
/// The app records what iOS reports (26.2 and later) and the extension records
/// that it ran, so before 26.2 switching it off goes unnoticed.
enum ExtensionStateStore {
    private static let service = "app.noveltracker.status"
    private static let account = "extension-on"

    static var isOn: Bool { (try? SharedKeychain.read(service: service, account: account)) == Data([1]) }

    static func write(_ on: Bool) {
        guard on != isOn else { return }
        try? SharedKeychain.write(Data([on ? 1 : 0]), service: service, account: account)
    }
}

extension ISO8601DateFormatter {
    /// The format of JavaScript's `Date.toISOString()`.
    nonisolated static func javaScriptDate(_ value: String) -> Date? {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter.date(from: value)
    }
}
