import Foundation
import Testing
@testable import MyTailLog

/// First launch over the Capacitor app (05 §29.3, NAT-05) with the synthetic fixture in packages/shared/fixtures/capacitor:
/// SQLite finds the old database read-only, the notice counts it and keeps the files, the import lands in the outbox
/// and the file jobs, and the old files go only once everything imported is accepted or discarded.
@MainActor
@Suite(.serialized)
struct LegacyImportTests {
    let doc = "00000000-0000-4000-8000-0000000000f1"
    let pages: Set<String> = ["00000000-0000-4000-8000-0000000000e1", "00000000-0000-4000-8000-0000000000e2", "00000000-0000-4000-8000-0000000000e3"]

    private var fixtures: URL {
        URL(fileURLWithPath: #filePath).deletingLastPathComponent().appending(path: "../../../packages/shared/fixtures/capacitor").standardized
    }

    /// The old app's container (Library/CapacitorDatabase and Documents/uploads) copied from the fixture, and a store.
    private func rig() throws -> (root: URL, old: LegacyCapacitorFiles, store: OfflineStore) {
        let root = FileManager.default.temporaryDirectory.appending(path: "legacy-\(UUID().uuidString)", directoryHint: .isDirectory)
        let fm = FileManager.default
        let old = LegacyCapacitorFiles(db: root.appending(path: "Library/CapacitorDatabase/mytaillogSQLite.db"),
                                       uploads: root.appending(path: "Documents/uploads", directoryHint: .isDirectory),
                                       manifest: root.appending(path: "Library/Application Support/legacy-import.json"))
        try fm.createDirectory(at: old.db.deletingLastPathComponent(), withIntermediateDirectories: true)
        try fm.createDirectory(at: old.uploads.deletingLastPathComponent(), withIntermediateDirectories: true)
        try fm.copyItem(at: fixtures.appending(path: "mytaillogSQLite.db"), to: old.db)
        try fm.copyItem(at: fixtures.appending(path: "uploads"), to: old.uploads)
        let store = OfflineStore(userId: "u1", apiURL: URL(string: "https://example.invalid")!, root: root.appending(path: "Store"))
        store.forcedOffline = true
        store.legacy = old
        return (root, old, store)
    }

    private func cleanUp(_ root: URL, _ store: OfflineStore) {
        store.close()
        UserDefaults.standard.removeObject(forKey: "MTLForceOffline")
        try? FileManager.default.removeItem(at: root)
    }

    @Test func firstLaunchFindsTheOldDatabaseShowsTheNoticeAndKeepsTheFiles() throws {
        let (root, old, store) = try rig()
        defer { cleanUp(root, store) }
        store.checkLegacy()
        #expect(store.legacyNotice == "6 changes, 3 pages and 1 document from the previous version are on this phone.")
        #expect(SyncBars.text(store) == store.legacyNotice)
        #expect(FileManager.default.fileExists(atPath: old.db.path(percentEncoded: false)))
        #expect(FileManager.default.fileExists(atPath: old.uploads.appending(path: "\(doc).b64").path(percentEncoded: false)))
        #expect(store.items.isEmpty)
        #expect(!store.canImportLegacy, "waits for the first pull")
    }

    @Test func importLandsInTheOutboxAndTheOldFilesGoOnlyWhenEverythingIsSettled() throws {
        let (root, old, store) = try rig()
        defer { cleanUp(root, store) }
        store.checkLegacy()
        let welcome = try store.importLegacy()
        #expect(welcome == "Welcome to the new MyTailLog. 6 changes, 3 pages and 1 document from the previous version are still on this phone and will upload.")
        #expect(store.legacyNotice == nil)

        let legacyIds = (1...6).map { "00000000-0000-4000-8000-00000000000\($0)" }
        #expect(Set(store.items.map(\.id)).isSuperset(of: legacyIds), "every old change is in the outbox under its own id")
        #expect(store.items.filter { $0.type == "batch.create" }.count == 2, "two logbooks: two scans")
        // No item was pulled on this phone, so the old mark-done can't be placed; with the unknown and online-only types
        // it waits as refused for the owner.
        #expect(store.refused.count == 3)
        #expect(Set(store.heldPages.map(\.meta.pageId)) == pages, "pages keep the old app's ids")
        #expect(store.heldDocuments.map(\.id) == [doc])
        #expect(try store.importLegacy() == nil, "never imported twice")

        store.settleLegacy()
        #expect(FileManager.default.fileExists(atPath: old.db.path(percentEncoded: false)), "kept while anything imported is on this phone")

        // The owner discards every change and page (acceptance removes them the same way).
        for item in store.items { store.discard(item.id) }
        for job in store.files { store.removeFileJob(job) }
        store.reload()
        store.settleLegacy()
        #expect(!FileManager.default.fileExists(atPath: old.db.path(percentEncoded: false)))
        #expect(!FileManager.default.fileExists(atPath: old.uploads.path(percentEncoded: false)))
        #expect(old.readManifest() == nil)
        #expect(store.activity.contains { $0.text.hasPrefix("Imported from the previous version: 6 changes, 3 pages and 1 document") })
    }

    @Test func deleteThemRemovesTheOldFilesAndQueuesNothing() throws {
        let (root, old, store) = try rig()
        defer { cleanUp(root, store) }
        store.checkLegacy()
        store.discardLegacy()
        #expect(!FileManager.default.fileExists(atPath: old.db.path(percentEncoded: false)))
        #expect(store.items.isEmpty)
        #expect(store.legacyNotice == nil)
    }
}
