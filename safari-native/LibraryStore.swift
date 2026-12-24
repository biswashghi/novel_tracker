import CryptoKit
import Foundation
import SQLite3

/// The library page's `storage.local`, one database per account so that
/// signing in to another account can never merge two readers' libraries.
/// Values are the page's own JSON text, never re-encoded here.
@MainActor
final class LibraryStore {
    private var database: OpaquePointer?

    init(subject: String) throws {
        var folder = Self.folder(subject)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        // Restoring this on a second device would give both the same sync
        // identity. The account restores the library instead.
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try folder.setResourceValues(values)
        guard sqlite3_open(folder.appendingPathComponent("library.sqlite").path, &database) == SQLITE_OK else { throw failure() }
        try run("CREATE TABLE IF NOT EXISTS items (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID")
    }

    deinit { sqlite3_close_v2(database) }

    static func erase(subject: String) {
        try? FileManager.default.removeItem(at: folder(subject))
    }

    func get(_ keys: [String]) throws -> [String: String] {
        var result: [String: String] = [:]
        for key in keys {
            try run("SELECT value FROM items WHERE key = ?", [key]) { row in
                result[key] = String(cString: sqlite3_column_text(row, 0))
            }
        }
        return result
    }

    func set(_ items: [String: String]) throws {
        try transaction {
            for (key, value) in items { try run("REPLACE INTO items (key, value) VALUES (?, ?)", [key, value]) }
        }
    }

    func remove(_ keys: [String]) throws {
        try transaction {
            for key in keys { try run("DELETE FROM items WHERE key = ?", [key]) }
        }
    }

    private func transaction(_ body: () throws -> Void) throws {
        try run("BEGIN IMMEDIATE")
        do {
            try body()
            try run("COMMIT")
        } catch {
            try? run("ROLLBACK")
            throw error
        }
    }

    private func run(_ sql: String, _ values: [String] = [], row: ((OpaquePointer?) -> Void)? = nil) throws {
        var statement: OpaquePointer?
        guard sqlite3_prepare_v2(database, sql, -1, &statement, nil) == SQLITE_OK else { throw failure() }
        defer { sqlite3_finalize(statement) }
        let copied = unsafeBitCast(-1, to: sqlite3_destructor_type.self)
        for (index, value) in values.enumerated() {
            guard sqlite3_bind_text(statement, Int32(index + 1), value, -1, copied) == SQLITE_OK else { throw failure() }
        }
        while true {
            switch sqlite3_step(statement) {
            case SQLITE_ROW: row?(statement)
            case SQLITE_DONE: return
            default: throw failure()
            }
        }
    }

    private func failure() -> NSError {
        NSError(domain: "NovelTrackerLibrary", code: Int(sqlite3_extended_errcode(database)), userInfo: [
            NSLocalizedDescriptionKey: "The library could not be saved: \(String(cString: sqlite3_errmsg(database)))"
        ])
    }

    private static func folder(_ subject: String) -> URL {
        let name = SHA256.hash(data: Data(subject.utf8)).map { String(format: "%02x", $0) }.joined()
        return FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("Library/\(name)", isDirectory: true)
    }
}
