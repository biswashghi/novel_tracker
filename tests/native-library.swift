import Foundation

@main
struct NativeLibraryChecks {
    @MainActor
    static func main() throws {
        let login = ["subject": "reader", "accessToken": "access", "refreshToken": "refresh"]
        precondition(SharedSession.matches(login, expected: login))
        precondition(!SharedSession.matches(nil, expected: login))
        for key in login.keys {
            var changed = login
            changed[key] = "replacement"
            precondition(!SharedSession.matches(changed, expected: login))
        }

        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let store = try LibraryStore(folder: folder)
        let items = Dictionary(uniqueKeysWithValues: (0..<500).map { ("key-\($0)", "本-\($0)") })
        try store.set(items)
        let saved = try store.get(Array(items.keys))
        precondition(saved == items)
        try store.remove(Array(items.keys))
        let cleared = try store.get(Array(items.keys))
        precondition(cleared.isEmpty)

        let destination = folder.appendingPathComponent("backup.json")
        let temporary = folder.appendingPathComponent("download")
        try Data("old".utf8).write(to: destination)
        do {
            try BackupFile.commit(temporary, to: destination)
            preconditionFailure("A missing download must fail")
        } catch {
            let old = try Data(contentsOf: destination)
            precondition(old == Data("old".utf8))
        }
        try Data("new".utf8).write(to: temporary)
        try BackupFile.commit(temporary, to: destination)
        let new = try Data(contentsOf: destination)
        precondition(new == Data("new".utf8) && !FileManager.default.fileExists(atPath: temporary.path))

        let status = ["novelId": "linked", "title": "Same title", "chapterLabel": "Two",
                      "chapterUrl": "https://example.org/2", "at": "2026-01-01T00:00:00.000Z", "source": "auto"]
        for subject in ["", "other", "owner"] {
            let data = try JSONSerialization.data(withJSONObject: ["subject": subject, "status": status] as [String: Any])
            precondition((LastTrackedStore.decode(data, for: "owner") == status) == (subject == "owner"))
        }
        let itemsToRead = ["unrelated", "root"].map { id in
            ReadingItem(id: id, title: "Same title", workIds: id == "root" ? ["linked"] : [], otherTitles: [],
                        chapter: "One", url: URL(string: "https://example.org/1")!, at: "", fresh: "")
        }
        let snapshot = ReadingSnapshot(items: itemsToRead, syncedAt: "", subject: "owner").including(status)
        precondition(snapshot.items.map { $0.id } == ["root", "unrelated"])
        precondition(snapshot.items.map { $0.chapter } == ["Two", "One"])
        // The native overlay can show a new Safari save before the next app sync.
        let synced = ReadingSnapshot(items: itemsToRead, syncedAt: status["at"]!, subject: "owner")
        precondition(synced.including(status).items.map { $0.id } == ["unrelated", "root"])
        var newSave = status
        newSave["novelId"] = "new"
        newSave["at"] = "2026-01-02T00:00:00.000Z"
        let overlay = synced.including(newSave)
        precondition(overlay.items.map { $0.id } == ["last-tracked", "unrelated", "root"])
        precondition(overlay.items.first?.fresh == "")
        precondition(synced.items.count == 2)
        var bounded = status
        bounded["title"] = String(repeating: "T", count: 300)
        bounded["chapterLabel"] = String(repeating: "L", count: 300)
        bounded["chapterUrl"] = "https://example.org/".padding(toLength: 2048, withPad: "a", startingAt: 0)
        precondition(LastTrackedStore.validated(bounded) != nil)
        for key in ["title", "chapterLabel", "chapterUrl"] {
            var oversized = bounded
            oversized[key]! += "x"
            precondition(LastTrackedStore.validated(oversized) == nil)
        }
    }
}
