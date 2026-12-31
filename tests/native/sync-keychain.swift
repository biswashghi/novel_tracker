#if !SYNC_KEYCHAIN_TEST
#error("Requires isolated test Keychain namespace")
#endif
import Foundation

@main
struct SyncKeychainTest {
    static func main() throws {
        let login: [String: Any] = ["accessToken": "login", "refreshToken": "primary",
                                    "expiresAt": 100, "subject": "fixture", "provider": "apple"]
        let binding = String(repeating: "x", count: 43)
        var message: [String: Any] = ["operation": "write", "binding": binding, "expected": login, "expectedRevision": ""]
        try SharedSession.write(login)
        defer { _ = try? SharedSession.clear(); SharedSession.forgetLoginHint() }
        for slot in SyncCredentials.Slot.allCases {
            let revision = UUID().uuidString
            var record: [String: Any] = ["issuer": "https://api.novel.bghimire.com/better-auth",
                "subject": "fixture", "provider": "apple", "accessToken": "secondary",
                "refreshToken": slot.rawValue, "sessionId": "signin", "revision": revision,
                "provisional": true, "expiresAt": 100]
            message["expectedRevision"] = ""
            message["record"] = record
            _ = try SyncCredentials.handle(message, slot: slot)
            record["provisional"] = false
            message["record"] = record
            do {
                _ = try SyncCredentials.handle(message, slot: slot)
                fatalError("Stale writer won")
            } catch is SharedSession.Changed {}
            message["expectedRevision"] = revision
            _ = try SyncCredentials.handle(message, slot: slot)
            var read = message
            read["operation"] = "read"
            let result = try SyncCredentials.handle(read, slot: slot)["record"] as? [String: Any]
            precondition(result?["provisional"] as? Bool == false && result?["refreshToken"] as? String == slot.rawValue)
        }
        let tokens = try SharedSession.clear()
        precondition(SharedSession.loginHint()?.count == 43)
        precondition(Set(tokens) == Set(["app", "webExtension"]))
        precondition(SyncCredentials.clearAll().isEmpty)
        do {
            _ = try SyncCredentials.handle(message, slot: .webExtension)
            fatalError("Late credential resurrected a signed-out account")
        } catch is SharedSession.Changed {}
        print("Both isolated Keychain slots passed stage, commit, stale writer and logout checks")
    }
}
