import Foundation

/// Chapters saved from the share menu, waiting for the app to add them to the
/// library. One keychain item each, so the share menu and the app never
/// overwrite each other's changes.
struct SharedSave: Codable {
    var subject: String
    var chapter: SharedChapter

    private static let service = "app.noveltracker.shared-saves"
    private static let limit = 100
    /// Sync refuses much longer ones, which would lose the chapter later.
    private static let longestLink = 2048

    enum Failure: LocalizedError {
        case tooMany, linkTooLong
        var errorDescription: String? {
            switch self {
            case .tooMany: return "Open Novel Tracker to add the chapters you already shared, then try again."
            case .linkTooLong: return "This page's link is too long to save."
            }
        }
    }

    func store() throws {
        guard chapter.lastReadChapterUrl.utf8.count <= Self.longestLink else { throw Failure.linkTooLong }
        guard try Self.waiting(for: subject).count < Self.limit else { throw Failure.tooMany }
        try SharedKeychain.write(JSONEncoder().encode(self), service: Self.service, account: UUID().uuidString)
    }

    /// Oldest first, so the newest chapter ends up as the bookmark.
    static func waiting(for subject: String) throws -> [(id: String, chapter: SharedChapter)] {
        try SharedKeychain.readAll(service: service)
            .compactMap { id, data in (try? JSONDecoder().decode(SharedSave.self, from: data)).map { (id, $0) } }
            .filter { $0.1.subject == subject }
            .map { (id: $0.0, chapter: $0.1.chapter) }
            .sorted { $0.chapter.readAt < $1.chapter.readAt }
    }

    static func remove(id: String) throws { try SharedKeychain.delete(service: service, account: id) }

    static func removeAll(for subject: String) {
        for save in (try? waiting(for: subject)) ?? [] { try? remove(id: save.id) }
    }
}

/// The fields `saveChapterFromPage` takes, under the names the page script uses.
struct SharedChapter: Codable {
    var lastReadChapterUrl: String
    var title: String
    var lastReadChapterLabel: String
    var novelHomeUrl: String?
    var coverImageUrl: String?
    var isChapterPage: Bool?
    /// The title came from the reader, not from the page.
    var titleTyped = false
    var readAt = ""
}
