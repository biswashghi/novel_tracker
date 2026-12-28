import Foundation

struct ReadingItem: Codable, Identifiable {
    var id: String
    var title: String
    var workIds: [String]?
    var otherTitles: [String]
    var chapter: String
    var url: URL
    var at: String
    /// "3 new", or empty.
    var fresh: String
}

/// What the widgets show: the novels to continue, written by the app whenever
/// its library changes and removed at sign-out.
struct ReadingSnapshot: Codable {
    var items: [ReadingItem]
    /// When the app's library last matched the account.
    var syncedAt: String
    /// The account the items belong to.
    var subject: String?

    private static let service = "app.noveltracker.status"
    private static let account = "continue-reading"

    /// `nil` when nobody is signed in. Signing out in Safari ends the shared
    /// session but leaves this copy, so it goes the next time it is read.
    static func current() -> ReadingSnapshot? {
        guard let data = try? SharedKeychain.read(service: service, account: account),
              let saved = try? JSONDecoder().decode(ReadingSnapshot.self, from: data),
              let session = try? SharedSession.read() ?? [:] else { return nil }
        guard let subject = session["subject"] as? String, subject == saved.subject else {
            clear()
            return nil
        }
        return saved.including(LastTrackedStore.read(for: subject))
    }

    func save(for subject: String) throws {
        var owned = self
        guard try SharedSession.read()?["subject"] as? String == subject else { throw SharedSession.Invalid() }
        owned.subject = subject
        try SharedKeychain.write(JSONEncoder().encode(owned), service: Self.service, account: Self.account)
    }

    static func clear() {
        try? SharedKeychain.delete(service: service, account: account)
    }

    /// A chapter just read in Safari reaches the widget before the app syncs.
    /// One from before the last sync is already in `items`, or was deleted.
    func including(_ tracked: [String: String]?) -> ReadingSnapshot {
        guard let tracked, let title = tracked["title"], let label = tracked["chapterLabel"], let at = tracked["at"],
              let url = tracked["chapterUrl"].flatMap(URL.init(string:)),
              let readAt = ISO8601DateFormatter.javaScriptDate(at),
              readAt > ISO8601DateFormatter.javaScriptDate(syncedAt) ?? .distantPast
        else { return self }
        var result = self
        let known = tracked["novelId"].flatMap { id in
            items.firstIndex { $0.id == id || $0.workIds?.contains(id) == true }
        }
        var item = known.map { result.items.remove(at: $0) }
            ?? ReadingItem(id: "last-tracked", title: title, otherTitles: [], chapter: label, url: url, at: at, fresh: "")
        if item.url != url { item.fresh = "" }
        item.chapter = label
        item.url = url
        item.at = at
        result.items.insert(item, at: 0)
        return result
    }
}
