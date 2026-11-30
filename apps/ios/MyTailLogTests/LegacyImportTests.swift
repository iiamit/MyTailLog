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
    let item = "00000000-0000-4000-8000-0000000000c1"
    let page1 = "00000000-0000-4000-8000-0000000000e1"
    let pages: Set<String> = ["00000000-0000-4000-8000-0000000000e1", "00000000-0000-4000-8000-0000000000e2", "00000000-0000-4000-8000-0000000000e3"]

    private var fixtures: URL {
        URL(fileURLWithPath: #filePath).deletingLastPathComponent().appending(path: "../../../packages/shared/fixtures/capacitor").standardized
    }

    /// The old app's container copied from the fixture: by default the database in Documents/ (where the plugin kept it
    /// without `iosDatabaseLocation`) and the held documents in Documents/uploads; and a store.
    /// The old app's stored Supabase session for `userId`, as supabase-js wrote it (05 §29.3 step 2).
    private static func session(_ userId: String) -> String {
        #"{"access_token":"x.y.z","refresh_token":"r","user":{"id":"\#(userId)"}}"#
    }

    /// `oldUser` is the account whose session the old app kept (nil: none could be read).
    private func rig(dbIn folder: String = "Documents", oldUser: String? = "u1") throws -> (root: URL, old: LegacyCapacitorFiles, store: OfflineStore) {
        let root = FileManager.default.temporaryDirectory.appending(path: "legacy-\(UUID().uuidString)", directoryHint: .isDirectory)
        let fm = FileManager.default
        let candidates = [root.appending(path: "Documents/mytaillogSQLite.db"), root.appending(path: "Library/CapacitorDatabase/mytaillogSQLite.db")]
        let old = LegacyCapacitorFiles(dbCandidates: candidates,
                                       uploads: root.appending(path: "Documents/uploads", directoryHint: .isDirectory),
                                       manifest: root.appending(path: "Library/Application Support/legacy-import.json"))
        let db = root.appending(path: "\(folder)/mytaillogSQLite.db")
        try fm.createDirectory(at: db.deletingLastPathComponent(), withIntermediateDirectories: true)
        try fm.createDirectory(at: old.uploads.deletingLastPathComponent(), withIntermediateDirectories: true)
        try fm.copyItem(at: fixtures.appending(path: "mytaillogSQLite.db"), to: db)
        try fm.copyItem(at: fixtures.appending(path: "uploads"), to: old.uploads)
        let store = OfflineStore(userId: "u1", apiURL: URL(string: "https://example.invalid")!, root: root.appending(path: "Store"))
        store.forcedOffline = true
        store.legacy = old
        let sessions = oldUser.map { [Self.session($0)] } ?? []
        store.legacySessions = { sessions }
        return (root, old, store)
    }

    /// This phone's first pull: the annual the old mark-done was made on.
    private func pull(_ store: OfflineStore) {
        store.core.applyPullPageJson(json: """
        {"changes":[{"table":"maintenance_item","id":"\(item)","op":"upsert","seq":10,
          "row":{"id":"\(item)","aircraft_id":"00000000-0000-4000-8000-0000000000a2","updated_at":"2026-09-30T00:00:00Z"}}],
         "nextCursor":10,"hasMore":false}
        """)
    }

    private func exists(_ url: URL) -> Bool { FileManager.default.fileExists(atPath: url.path(percentEncoded: false)) }

    private func cleanUp(_ root: URL, _ store: OfflineStore) {
        store.close()
        UserDefaults.standard.removeObject(forKey: "MTLForceOffline")
        try? FileManager.default.removeItem(at: root)
    }

    @Test func theOldDatabaseIsLookedForInDocumentsFirst() throws {
        let fm = FileManager.default
        let documents = fm.urls(for: .documentDirectory, in: .userDomainMask)[0]
        let library = fm.urls(for: .libraryDirectory, in: .userDomainMask)[0]
        let standard = LegacyCapacitorFiles.standard
        // @capacitor-community/sqlite without iosDatabaseLocation: databaseLocation "Documents" = the documents directory.
        #expect(standard.dbCandidates.first?.standardizedFileURL == documents.appending(path: "mytaillogSQLite.db").standardizedFileURL)
        #expect(standard.dbCandidates.contains { $0.standardizedFileURL == library.appending(path: "CapacitorDatabase/mytaillogSQLite.db").standardizedFileURL })
        // blob-upload.ts: Directory.Data is the documents directory on iOS.
        #expect(standard.uploads.standardizedFileURL == documents.appending(path: "uploads", directoryHint: .isDirectory).standardizedFileURL)
    }

    @Test func firstLaunchFindsTheOldDatabaseShowsTheNoticeAndKeepsTheFiles() throws {
        let (root, old, store) = try rig()
        defer { cleanUp(root, store) }
        store.checkLegacy()
        #expect(store.legacyNotice == "6 changes, 3 pages and 1 document from the previous version are on this phone.")
        #expect(SyncBars.text(store) == store.legacyNotice)
        #expect(old.db == old.dbCandidates[0])
        #expect(exists(old.db))
        #expect(exists(old.uploads.appending(path: "\(doc).b64")))
        #expect(store.items.isEmpty)
        #expect(!store.canImportLegacy, "waits for the first pull")
        #expect(try store.importLegacy() == nil, "the import itself refuses before the first pull")
        #expect(store.items.isEmpty)
        #expect(old.readManifest() == nil)
    }

    @Test func anotherAccountsUnsentWorkIsNeverUploadedUnderThisOne() throws {
        let (root, old, store) = try rig(oldUser: "dana")
        defer { cleanUp(root, store) }
        pull(store)
        store.checkLegacy()
        #expect(store.legacyOwner == .other)
        // Still shown, so the owner can decide, but never offered for upload.
        #expect(store.legacyNotice == "6 changes, 3 pages and 1 document from the previous version are on this phone.")
        #expect(!store.canImportLegacy)
        #expect(try store.importLegacy() == nil)
        #expect(store.items.isEmpty)
        #expect(store.heldPages.isEmpty)
        #expect(old.readManifest() == nil)
        #expect(WaitingScreen.legacyReason(.other).contains("a different account"))
        // "Keep them for now": the notice goes, the files stay.
        store.keepLegacyForNow()
        #expect(store.legacyNotice == nil)
        #expect(exists(old.db))
        #expect(exists(old.uploads.appending(path: "\(doc).b64")))
    }

    @Test func withoutAReadableOldSessionNothingIsUploaded() throws {
        let (root, old, store) = try rig(oldUser: nil)
        defer { cleanUp(root, store) }
        pull(store)
        store.checkLegacy()
        #expect(store.legacyOwner == .unknown)
        #expect(!store.canImportLegacy)
        #expect(try store.importLegacy() == nil)
        #expect(store.items.isEmpty)
        #expect(exists(old.db))
    }

    @Test func onlyTheOldSessionItemIsRead() {
        let items: [(account: String, data: Data)] = [
            ("capacitor-storage_sb-abcdefghijklmnop-auth-token", Data(Self.session("dana").utf8)),
            ("capacitor-storage_sb-abcdefghijklmnop-auth-token-code-verifier", Data("verifier".utf8)),
            ("mytaillog.session", Data("the native app's own".utf8)),
        ]
        #expect(LegacyCapacitorSession.sessions(items) == [Self.session("dana")])
    }

    @Test func aDatabaseInLibraryCapacitorDatabaseIsFoundAndRemovedToo() throws {
        let (root, old, store) = try rig(dbIn: "Library/CapacitorDatabase")
        defer { cleanUp(root, store) }
        store.checkLegacy()
        #expect(store.legacyNotice == "6 changes, 3 pages and 1 document from the previous version are on this phone.")
        #expect(old.db == old.dbCandidates[1])
        store.discardLegacy()
        #expect(!exists(old.dbCandidates[1]))
    }

    @Test func importLandsInTheOutboxAndTheOldFilesGoOnlyWhenEverythingIsSettled() throws {
        let (root, old, store) = try rig()
        defer { cleanUp(root, store) }
        pull(store)
        store.checkLegacy()
        #expect(store.canImportLegacy)
        let welcome = try store.importLegacy()
        #expect(welcome == "Welcome to the new MyTailLog. 6 changes, 3 pages and 1 document from the previous version are still on this phone and will upload.")
        #expect(store.legacyNotice == nil)

        let legacyIds = (1...6).map { "00000000-0000-4000-8000-00000000000\($0)" }
        #expect(Set(store.items.map(\.id)).isSuperset(of: legacyIds), "every old change is in the outbox under its own id")
        #expect(store.items.filter { $0.type == "batch.create" }.count == 2, "two logbooks: two scans")
        // The old mark-done takes its base from the pulled item; the unknown and online-only types wait for the owner.
        #expect(store.refused.count == 2)
        #expect(Set(store.heldPages.map(\.meta.pageId)) == pages, "pages keep the old app's ids")
        #expect(store.heldDocuments.map(\.id) == [doc])
        #expect(try store.importLegacy() == nil, "never imported twice")

        store.settleLegacy()
        #expect(exists(old.db), "kept while anything imported is on this phone")

        // The owner discards every change and page (acceptance removes them the same way).
        for item in store.items { store.discard(item.id) }
        for job in store.files { store.removeFileJob(job) }
        store.reload()
        store.settleLegacy()
        #expect(!exists(old.dbCandidates[0]))
        #expect(!exists(old.uploads))
        #expect(old.readManifest() == nil)
        #expect(store.activity.contains { $0.text.hasPrefix("Imported from the previous version: 6 changes, 3 pages and 1 document") })
    }

    @Test func aRetryAfterAnImportThatStoppedPartwayClosesTheFirstAttemptsScan() throws {
        let (root, old, store) = try rig()
        defer { cleanUp(root, store) }
        pull(store)
        store.checkLegacy()
        // The first attempt moved one page under its (stable) batch id and stopped before batch.create and the manifest.
        let snapshot = try #require(old.read())
        let summary = try JSONDecoder().decode(LegacySummary.self, from: Data(store.core.legacySummaryJson(
            actionsJson: "[]", capturesJson: snapshot.captures, documentsJson: "[]", documentBodyIdsJson: "[]").utf8))
        let batch = try #require(summary.batches.first { $0.pages.contains { $0.id == page1 } })
        let url = store.pagesDir.appending(path: "\(page1).jpg")
        try Data([0xFF, 0xD8, 0xFF, 0xD9]).write(to: url)
        let firstJob = "first-attempt-job"
        try store.addFile(id: firstJob, kind: "page", aircraftId: batch.aircraftId, path: url, bytes: 4,
                          meta: FileMeta(pageId: page1, logbookId: batch.logbookId, batchId: batch.batchId, capturedAt: "2026-10-01T00:00:00Z", isHandwritten: batch.handwritten))

        _ = try store.importLegacy()
        #expect(store.files.filter { $0.kind == "page" && $0.meta.pageId == page1 }.count == 1, "the page is not moved twice")
        #expect(store.items.filter { $0.id == batch.batchId && $0.type == "batch.create" }.count == 1, "the first attempt's scan is created")
        let manifest = try #require(old.readManifest())
        #expect(manifest.contains(firstJob), "the first attempt's file job is in the manifest")
        #expect(manifest.contains(batch.batchId))
        #expect(store.core.legacyPending(manifestJson: manifest) > 0)
    }

    @Test func aHeldDocumentWithUnreadableMetadataIsCountedAndKept() throws {
        let (root, old, store) = try rig()
        defer { cleanUp(root, store) }
        let broken = "00000000-0000-4000-8000-0000000000f9"
        try "JVBERi0=".write(to: old.uploads.appending(path: "\(broken).b64"), atomically: true, encoding: .utf8)
        try "{\"id\":\"\(broken)\",\"aircra".write(to: old.uploads.appending(path: "\(broken).json"), atomically: true, encoding: .utf8)
        store.checkLegacy()
        #expect(store.legacyNotice == "6 changes, 3 pages and 2 documents from the previous version are on this phone.")

        // Only that document left: still not "nothing to keep", so its body isn't deleted unseen.
        try FileManager.default.removeItem(at: old.dbCandidates[0])
        try FileManager.default.removeItem(at: old.uploads.appending(path: "\(doc).b64"))
        try FileManager.default.removeItem(at: old.uploads.appending(path: "\(doc).json"))
        store.checkLegacy()
        #expect(store.legacyNotice == "1 document from the previous version is on this phone.")
        #expect(exists(old.uploads.appending(path: "\(broken).b64")))
    }

    @Test func unreadableOriginalsPreventImportAndAutomaticDeletion() throws {
        for missingBody in [false, true] {
            let (root, old, store) = try rig()
            defer { cleanUp(root, store) }
            pull(store)
            if missingBody {
                try FileManager.default.removeItem(at: old.uploads.appending(path: "\(doc).b64"))
            } else {
                try Data("{broken".utf8).write(to: old.uploads.appending(path: "\(doc).json"))
            }
            store.checkLegacy()
            #expect(try store.importLegacy() == nil)
            store.settleLegacy()
            #expect(store.items.isEmpty)
            #expect(store.files.isEmpty)
            #expect(old.readManifest() == nil)
            #expect(exists(old.dbCandidates[0]))
            #expect(exists(old.uploads))
            #expect(store.legacyNotice?.contains("Nothing was imported or deleted") == true)
        }
    }

    @Test func deleteThemRemovesTheOldFilesAndQueuesNothing() throws {
        let (root, old, store) = try rig()
        defer { cleanUp(root, store) }
        store.checkLegacy()
        store.discardLegacy()
        #expect(!exists(old.dbCandidates[0]))
        #expect(store.items.isEmpty)
        #expect(store.legacyNotice == nil)
    }
}
