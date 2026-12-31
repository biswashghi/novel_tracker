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
        let payload = Data(#"{"iss":"https://api.novel.bghimire.com/better-auth","sub":"fixture"}"#.utf8)
        let access = "header." + payload.base64EncodedString() + ".signature"
        func stageAndCommit(_ slot: SyncCredentials.Slot) throws -> [String: Any] {
            let revision = UUID().uuidString
            var record: [String: Any] = ["issuer": "https://api.novel.bghimire.com/better-auth",
                "subject": "fixture", "provider": "apple", "accessToken": access,
                "refreshToken": slot.rawValue, "sessionId": "signin", "revision": revision,
                "provisional": true, "expiresAt": 100]
            var message: [String: Any] = ["operation": "write", "binding": binding, "expected": login,
                                           "expectedRevision": "", "record": record]
            _ = try SyncCredentials.handle(message, slot: slot)
            try rejected { _ = try SyncCredentials.handle(message, slot: slot) }
            message["expectedRevision"] = revision
            message["operation"] = "promote"
            try rejected { _ = try SyncCredentials.handle(message, slot: slot) }
            record["provisional"] = false
            message["record"] = record
            message["operation"] = "write"
            _ = try SyncCredentials.handle(message, slot: slot)
            message["operation"] = "read"
            let result = try SyncCredentials.handle(message, slot: slot)["record"] as? [String: Any]
            precondition(result?["provisional"] as? Bool == false && result?["refreshToken"] as? String == slot.rawValue)
            message["operation"] = "promote"
            return message
        }
        let legacyRead: [String: Any] = ["operation": "read", "expected": login, "binding": binding]
        let missing = try SyncCredentials.handle(legacyRead, slot: .webExtension)
        precondition(missing["refreshLegacy"] as? Bool == true)
        try rejected { _ = try SyncCredentials.handle(legacyRead, slot: .app) }
        var better = login
        better["accessToken"] = access
        try rejected {
            _ = try SyncCredentials.handle(["operation": "read", "expected": better, "binding": binding], slot: .webExtension)
        }
        try SharedSession.write(login, expected: login, allowMissing: true)
        defer { _ = try? SharedSession.clear(); SharedSession.forgetLoginHint() }
        _ = try stageAndCommit(.app)
        let late = try stageAndCommit(.webExtension)
        let tokens = try SharedSession.clear()
        precondition(SharedSession.loginHint()?.count == 43)
        try rejected { _ = try SyncCredentials.handle(legacyRead, slot: .webExtension) }
        try rejected { try SharedSession.write(login, expected: login, allowMissing: true) }
        precondition(Set(tokens) == Set(["app", "webExtension"]))
        precondition(SyncCredentials.clearAll().isEmpty)
        try rejected { _ = try SyncCredentials.handle(late, slot: .webExtension) }
        for selected in SyncCredentials.Slot.allCases {
            try SharedSession.write(login)
            var promotion: [String: Any] = [:]
            for slot in SyncCredentials.Slot.allCases {
                let candidate = try stageAndCommit(slot)
                if selected == slot { promotion = candidate }
            }
            var wrong = promotion
            wrong["expectedRevision"] = UUID().uuidString
            try rejected { _ = try SyncCredentials.handle(wrong, slot: selected) }
            wrong = promotion
            wrong["record"] = login
            try rejected { _ = try SyncCredentials.handle(wrong, slot: selected) }
            let result = try SyncCredentials.handle(promotion, slot: selected)
            let retired = result["retired"] as? [String]
            precondition(retired == SyncCredentials.Slot.allCases.filter { $0 != selected }.map { $0.rawValue })
            precondition(SyncCredentials.clearAll().isEmpty)
            let active = try SharedSession.read()!
            precondition(active["subject"] as? String == "fixture" && active["refreshToken"] as? String == selected.rawValue)
            try rejected { _ = try SyncCredentials.handle(promotion, slot: selected) }
            try rejected { try SharedSession.write(login, expected: login) }
            try rejected { _ = try SharedSession.clear(expected: login) }
            try SharedSession.reserveRefresh(active)
            try rejected { try SharedSession.reserveRefresh(active) }
            var rotated = active
            rotated["refreshToken"] = "rotated"
            try SharedSession.write(rotated, expected: active)
            try SharedSession.reserveRefresh(rotated)
            let revoked = try SharedSession.clear(expected: rotated)
            precondition(revoked == ["rotated"])
            try rejected { try SharedSession.write(rotated, expected: active, allowMissing: true) }
            try rejected { _ = try SyncCredentials.handle(promotion, slot: selected) }
        }
        try SharedKeychain.changingLogin {
            try rejected { try SharedKeychain.changingLogin { fatalError("Concurrent writer entered") } }
        }
        print("App and extension Keychain promotion, rotation, stale writer and logout checks passed")
    }

    static func rejected(_ operation: () throws -> Void) throws {
        do {
            try operation()
            fatalError("Unexpectedly accepted stale or uncommitted credentials")
        } catch is SharedSession.Changed {}
    }
}
