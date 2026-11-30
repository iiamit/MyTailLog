import Foundation
import Security
import SQLite3

/// Whether the previous version's unsent work belongs to the account signed in now (core LegacyOwner, 05 §29.3 step 2).
enum LegacyOwner: String, Sendable {
    /// The old app's stored session is this user's: the import may run.
    case same
    /// Another account's session: never uploaded under this one. Keep for now or delete.
    case other
    /// No session could be read, or the ones found disagree: never uploaded. Keep for now or delete.
    case unknown
}

/// The previous app's stored Supabase session (05 §29.3 step 2), read only. apps/mobile kept it with
/// `@aparajita/capacitor-secure-storage`, which writes a generic-password Keychain item through KeychainSwift: no service,
/// the account `capacitor-storage_sb-<project ref>-auth-token`, the data the session JSON as UTF-8 (core LegacySession).
/// The native app has the same bundle id, so its default access group reaches the item.
enum LegacyCapacitorSession {
    /// The Supabase session item, not its PKCE code verifier (core LegacySession.isSessionKey).
    static func isSessionKey(_ account: String) -> Bool {
        account.hasPrefix("capacitor-storage_sb-") && account.hasSuffix("-auth-token")
    }

    /// The session texts among `items` (account to data), the readable ones only.
    static func sessions(_ items: [(account: String, data: Data)]) -> [String] {
        items.filter { isSessionKey($0.account) }.compactMap { String(data: $0.data, encoding: .utf8) }
    }

    /// Every generic-password item this app can read whose account is the old session's. Nothing is changed.
    static func readKeychain() -> [String] {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecMatchLimit as String: kSecMatchLimitAll,
            kSecReturnAttributes as String: true,
            kSecReturnData as String: true,
            kSecAttrSynchronizable as String: kSecAttrSynchronizableAny,
        ]
        var result: AnyObject?
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess, let rows = result as? [[String: Any]] else { return [] }
        return sessions(rows.compactMap { row in
            guard let account = row[kSecAttrAccount as String] as? String, let data = row[kSecValueData as String] as? Data else { return nil }
            return (account, data)
        })
    }
}

/// The previous app's files on this phone (05 §29.3). The Capacitor build (1.x) installed under the same bundle id and
/// kept unsent changes and held page scans in `Documents/mytaillogSQLite.db` (apps/mobile never set the SQLite plugin's
/// `iosDatabaseLocation`, so the plugin used the documents directory), and held documents as
/// `Documents/uploads/<id>.json` + `.b64`. `Library/CapacitorDatabase/` is looked at second, in case a build set that
/// location. Read here with SQLite, read-only, so nothing changes until the owner decides; the KMP core
/// (`LegacyImport.kt`) decides what each row becomes, the same way on Android.
struct LegacyCapacitorFiles: Sendable {
    /// Where the old database may be, most likely first.
    let dbCandidates: [URL]
    let uploads: URL
    /// App-wide, not per user: the old files belong to whoever imported them.
    let manifest: URL

    init(dbCandidates: [URL], uploads: URL, manifest: URL) {
        self.dbCandidates = dbCandidates
        self.uploads = uploads
        self.manifest = manifest
    }

    init(db: URL, uploads: URL, manifest: URL) { self.init(dbCandidates: [db], uploads: uploads, manifest: manifest) }

    static var standard: LegacyCapacitorFiles {
        let fm = FileManager.default
        let documents = fm.urls(for: .documentDirectory, in: .userDomainMask)[0]
        let library = fm.urls(for: .libraryDirectory, in: .userDomainMask)[0]
        return LegacyCapacitorFiles(
            dbCandidates: [documents.appending(path: "mytaillogSQLite.db"), library.appending(path: "CapacitorDatabase/mytaillogSQLite.db")],
            uploads: documents.appending(path: "uploads", directoryHint: .isDirectory),
            manifest: fm.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appending(path: "legacy-import.json"))
    }

    /// The old database: the first candidate that exists (the most likely one when none does).
    var db: URL { dbCandidates.first { FileManager.default.fileExists(atPath: $0.path(percentEncoded: false)) } ?? dbCandidates[0] }

    /// The old rows as JSON text for the core: action and capture rows as column maps, documents as their metadata, and
    /// the ids of every held document body (one without readable metadata is still counted).
    struct Snapshot { let actions: String; let captures: String; let documents: String; let bodies: String }

    var present: Bool {
        FileManager.default.fileExists(atPath: db.path(percentEncoded: false)) || !documentMetas().isEmpty || !documentBodyIds().isEmpty
    }

    /// Nil when the old database can't be read; then nothing is touched or offered.
    func read() -> Snapshot? {
        let docs = documentMetas().compactMap { try? JSONSerialization.jsonObject(with: Data(contentsOf: $0)) }.filter { $0 is [String: Any] }
        let docsJSON = Self.json(docs)
        let bodiesJSON = Self.json(documentBodyIds())
        guard FileManager.default.fileExists(atPath: db.path(percentEncoded: false)) else {
            return Snapshot(actions: "[]", captures: "[]", documents: docsJSON, bodies: bodiesJSON)
        }
        guard let handle = open() else { return nil }
        defer { sqlite3_close(handle) }
        let tables = Set(Self.rows(handle, "SELECT name FROM sqlite_master WHERE type = 'table'").compactMap { $0["name"] as? String })
        var actions: [[String: Any]] = []
        if tables.contains("action_queue") {
            let columns = Set(Self.rows(handle, "PRAGMA table_info(action_queue)").compactMap { $0["name"] as? String })
            // As the core's LegacyCapacitor.actionsSql: a queue from before the v2 upgrade has no base or status column.
            let base = columns.contains("base") ? "base" : "NULL AS base"
            let status = columns.contains("status") ? "status" : "'pending' AS status"
            actions = Self.rows(handle, "SELECT id, aircraft_id, type, label, payload, created_at, \(base), \(status) FROM action_queue ORDER BY created_at, id")
        }
        let captures = tables.contains("capture_queue")
            ? Self.rows(handle, "SELECT id, aircraft_id, logbook_id, page_sequence, captured_at, is_handwritten FROM capture_queue ORDER BY captured_at, id")
            : []
        return Snapshot(actions: Self.json(actions), captures: Self.json(captures), documents: docsJSON, bodies: bodiesJSON)
    }

    /// One held page's JPEG and thumbnail, decoded.
    func image(_ id: String) -> (jpeg: Data, thumb: Data?)? {
        guard let handle = open() else { return nil }
        defer { sqlite3_close(handle) }
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(handle, "SELECT image, thumbnail FROM capture_queue WHERE id = ?", -1, &stmt, nil) == SQLITE_OK else { return nil }
        defer { sqlite3_finalize(stmt) }
        sqlite3_bind_text(stmt, 1, id, -1, unsafeBitCast(-1, to: sqlite3_destructor_type.self))
        guard sqlite3_step(stmt) == SQLITE_ROW, let jpeg = Self.text(stmt, 0).flatMap(Self.decode) else { return nil }
        return (jpeg, Self.text(stmt, 1).flatMap(Self.decode))
    }

    func document(_ id: String) -> Data? {
        (try? String(contentsOf: uploads.appending(path: "\(id).b64"), encoding: .utf8)).flatMap(Self.decode)
    }

    /// The database (wherever it is), the files SQLite keeps beside it, and the held documents.
    func delete() {
        let fm = FileManager.default
        for candidate in dbCandidates {
            for suffix in ["", "-journal", "-wal", "-shm"] { try? fm.removeItem(atPath: candidate.path(percentEncoded: false) + suffix) }
        }
        try? fm.removeItem(at: uploads)
    }

    func readManifest() -> String? { try? String(contentsOf: manifest, encoding: .utf8) }

    func saveManifest(_ json: String) throws {
        try FileManager.default.createDirectory(at: manifest.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data(json.utf8).write(to: manifest, options: .atomic)
    }

    func removeManifest() { try? FileManager.default.removeItem(at: manifest) }

    // MARK: SQLite

    private func open() -> OpaquePointer? {
        var handle: OpaquePointer?
        guard sqlite3_open_v2(db.path(percentEncoded: false), &handle, SQLITE_OPEN_READONLY, nil) == SQLITE_OK else {
            sqlite3_close(handle)
            return nil
        }
        return handle
    }

    private func documentMetas() -> [URL] {
        let names = (try? FileManager.default.contentsOfDirectory(at: uploads, includingPropertiesForKeys: nil)) ?? []
        return names.filter { $0.pathExtension == "json" }.sorted { $0.lastPathComponent < $1.lastPathComponent }
    }

    private func documentBodyIds() -> [String] {
        let names = (try? FileManager.default.contentsOfDirectory(at: uploads, includingPropertiesForKeys: nil)) ?? []
        return names.filter { $0.pathExtension == "b64" }.map { $0.deletingPathExtension().lastPathComponent }.sorted()
    }

    private static func rows(_ handle: OpaquePointer, _ sql: String) -> [[String: Any]] {
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(handle, sql, -1, &stmt, nil) == SQLITE_OK else { return [] }
        defer { sqlite3_finalize(stmt) }
        var out: [[String: Any]] = []
        while sqlite3_step(stmt) == SQLITE_ROW {
            var row: [String: Any] = [:]
            for i in 0..<sqlite3_column_count(stmt) {
                let name = String(cString: sqlite3_column_name(stmt, i))
                row[name] = text(stmt, i) ?? NSNull()
            }
            out.append(row)
        }
        return out
    }

    private static func text(_ stmt: OpaquePointer?, _ i: Int32) -> String? {
        guard sqlite3_column_type(stmt, i) != SQLITE_NULL, let c = sqlite3_column_text(stmt, i) else { return nil }
        return String(cString: c)
    }

    private static func decode(_ base64: String) -> Data? {
        let body = base64.firstIndex(of: ",").map { String(base64[base64.index(after: $0)...]) } ?? base64
        return Data(base64Encoded: body, options: .ignoreUnknownCharacters)
    }

    private static func json(_ value: Any) -> String {
        (try? JSONSerialization.data(withJSONObject: value)).map { String(decoding: $0, as: UTF8.self) } ?? "[]"
    }
}

/// What the core makes of the old rows (OfflineCore.legacySummaryJson).
struct LegacySummary: Decodable {
    struct Page: Decodable { let id: String; let capturedAt: String? }
    struct Batch: Decodable { let batchId: String; let aircraftId: String; let logbookId: String; let handwritten: Bool; let pages: [Page] }
    struct Document: Decodable { let id: String; let aircraftId: String; let type: String; let title: String; let fileName: String; let mimeType: String }
    let changes: Int
    let pages: Int
    let documents: Int
    let notice: String
    let welcome: String
    /// The activity line for held documents whose metadata couldn't be read, or nil.
    let unreadableLine: String?
    let batches: [Batch]
    let documentList: [Document]
    var isEmpty: Bool { changes + pages + documents == 0 }
}

/// The first-launch flow (05 §29.3): the notice that keeps the files, "Upload them" (only when the old app's stored session
/// is this user's, step 2), "Keep them for now", "Delete them", and removing the old files once everything imported was
/// accepted or discarded.
extension OfflineStore {
    /// Whose work the old files hold, from the old app's session (read once per store).
    var legacyOwner: LegacyOwner {
        if let read = legacyOwnerRead { return read }
        let sessions = legacySessions()
        let json = (try? JSONSerialization.data(withJSONObject: sessions)).map { String(decoding: $0, as: UTF8.self) } ?? "[]"
        let owner = LegacyOwner(rawValue: core.legacyOwnership(sessionsJson: json, signedInUserId: userId)) ?? .unknown
        legacyOwnerRead = owner
        return owner
    }

    /// "Keep them for now": the notice goes until the next launch; the files stay untouched.
    func keepLegacyForNow() { legacyNotice = nil }

    private struct ActionImport: Decodable { let queued: [String]; let refused: [String]; let alreadyHere: [String] }

    private func legacySummary(_ s: LegacyCapacitorFiles.Snapshot) -> LegacySummary? {
        try? JSONDecoder().decode(LegacySummary.self, from: Data(core.legacySummaryJson(actionsJson: s.actions, capturesJson: s.captures, documentsJson: s.documents, documentBodyIdsJson: s.bodies).utf8))
    }

    /// On opening the store: finish an import whose work is all accepted, or show the notice. Nothing unsent is deleted.
    func checkLegacy() {
        guard let old = legacy else { return }
        if let manifest = old.readManifest() {
            legacyNotice = nil
            if core.legacyManifestUser(manifestJson: manifest) == userId { settleLegacy() }
            return
        }
        guard old.present else { legacyNotice = nil; return }
        guard let snapshot = old.read(), let summary = legacySummary(snapshot) else { return } // unreadable: keep, say nothing
        if summary.isEmpty {
            old.delete() // no queued rows and no held document files at all: nothing to keep
            legacyNotice = nil
        } else {
            _ = legacyOwner // read the old session now, not while a screen draws
            legacyNotice = summary.notice
        }
    }

    /// The import waits for the first pull: an old mark-done takes its base from the item as this phone pulled it.
    var canImportLegacy: Bool { legacyOwner == .same && legacyNotice != nil && hasPulled }

    /// Moves the old changes, pages and documents into this user's outbox and file jobs. The old files stay until every
    /// one is accepted or discarded. Returns the welcome line, or nil when there was nothing to import.
    func importLegacy() throws -> String? {
        // Before the first pull every old mark-done would be refused for want of its base, so the import waits for one.
        // Never another account's work, nor work whose account can't be read (05 §29.3 step 2).
        guard legacyOwner == .same, hasPulled, let old = legacy, old.readManifest() == nil, let snapshot = old.read(), let summary = legacySummary(snapshot),
              !summary.isEmpty else { return nil }
        // Never create a cleanup manifest that omits an unreadable original.
        guard summary.unreadableLine == nil,
              summary.batches.flatMap(\.pages).allSatisfy({ old.image($0.id)?.jpeg.isEmpty == false }),
              summary.documentList.allSatisfy({ old.document($0.id)?.isEmpty == false }) else {
            legacyNotice = "Some files from the previous version couldn't be read. Nothing was imported or deleted. Contact support@mytaillog.com for help."
            return nil
        }
        var mutationIds: [String] = []
        var fileJobIds: [String] = []
        let queuedIds = Set(items.map(\.id))
        // Pages an import that stopped partway already moved (same page ids, same batch id): their file jobs join the
        // manifest and their scan is closed below.
        let heldJobs = Dictionary(grouping: files.filter { !$0.meta.pageId.isEmpty }, by: \.meta.pageId)
        let protection: Data.WritingOptions = [.atomic, .completeFileProtectionUntilFirstUserAuthentication]

        for batch in summary.batches {
            var added = 0
            for page in batch.pages {
                mutationIds.append(page.id)
                if let jobs = heldJobs[page.id] { fileJobIds += jobs.map(\.id); continue } // imported before the app stopped
                if queuedIds.contains(page.id) { continue }
                guard let image = old.image(page.id) else { continue }
                let meta = FileMeta(pageId: page.id, logbookId: batch.logbookId, batchId: batch.batchId,
                                    capturedAt: page.capturedAt ?? Date().formatted(.iso8601), isHandwritten: batch.handwritten)
                let pageURL = pagesDir.appending(path: "\(page.id).jpg"), thumbURL = pagesDir.appending(path: "\(page.id)_thumb.jpg")
                try image.jpeg.write(to: pageURL, options: protection)
                if let thumb = image.thumb {
                    try thumb.write(to: thumbURL, options: protection)
                    let thumbJob = UUID().uuidString.lowercased()
                    try addFile(id: thumbJob, kind: "page_thumb", aircraftId: batch.aircraftId, path: thumbURL, bytes: thumb.count, meta: meta)
                    fileJobIds.append(thumbJob)
                }
                let pageJob = UUID().uuidString.lowercased()
                try addFile(id: pageJob, kind: "page", aircraftId: batch.aircraftId, path: pageURL, bytes: image.jpeg.count, meta: meta)
                fileJobIds.append(pageJob)
                added += 1
            }
            let inBatch = files.filter { $0.kind == "page" && $0.meta.batchId == batch.batchId }.count
            if inBatch > 0 {
                mutationIds.append(batch.batchId)
                if !queuedIds.contains(batch.batchId) && raw("scan_batch", id: batch.batchId) == nil {
                    closeBatch(batchId: batch.batchId, logbookId: batch.logbookId, aircraftId: batch.aircraftId, pages: inBatch, handwritten: batch.handwritten)
                }
            }
        }
        for doc in summary.documentList {
            fileJobIds.append(doc.id)
            if files.contains(where: { $0.id == doc.id }) { continue }
            guard let bytes = old.document(doc.id) else { continue }
            let url = dir.appending(path: "Outbox/docs/\(doc.id)")
            try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try bytes.write(to: url, options: protection)
            try addFile(id: doc.id, kind: Self.document, aircraftId: doc.aircraftId, path: url, bytes: bytes.count,
                        meta: FileMeta(type: doc.type, title: doc.title, fileName: doc.fileName, mimeType: doc.mimeType))
        }
        let result = try JSONDecoder().decode(ActionImport.self, from: Data(core.legacyImportActionsJson(actionsJson: snapshot.actions).utf8))
        mutationIds += result.queued + result.refused + result.alreadyHere
        let manifest = core.legacyManifestJson(userId: userId, mutationIdsJson: Self.idsJSON(mutationIds), fileJobIdsJson: Self.idsJSON(fileJobIds))
        try old.saveManifest(manifest)
        core.legacyLog(text: "Imported from the previous version: \(Self.amounts(summary)).")
        if let line = summary.unreadableLine { core.legacyLog(text: line) }
        legacyNotice = nil
        reload()
        schedule(after: 0)
        return summary.welcome
    }

    /// "Delete them" (asked first): the old files go and nothing is imported.
    func discardLegacy() {
        guard let old = legacy else { return }
        let summary = old.read().flatMap { legacySummary($0) }
        old.delete()
        old.removeManifest()
        if let summary { core.legacyLog(text: "Deleted from the previous version: \(Self.amounts(summary)).") }
        legacyNotice = nil
        reload()
    }

    /// After a sync: every imported change and file accepted or discarded, so the old files go (05 §29.3 step 6).
    func settleLegacy() {
        guard let old = legacy, let manifest = old.readManifest(), core.legacyManifestUser(manifestJson: manifest) == userId,
              core.legacyPending(manifestJson: manifest) == 0 else { return }
        old.delete()
        old.removeManifest()
        core.legacyLog(text: "The previous version's files were removed from this phone.")
        reload()
    }

    /// Sign-out: work imported from the previous version left with the outbox, as the old app's own sign-out discarded it.
    func forgetLegacy() {
        guard let old = legacy, let manifest = old.readManifest(), core.legacyManifestUser(manifestJson: manifest) == userId else { return }
        old.delete()
        old.removeManifest()
    }

    private static func idsJSON(_ ids: [String]) -> String {
        (try? JSONSerialization.data(withJSONObject: Array(Set(ids)).sorted())).map { String(decoding: $0, as: UTF8.self) } ?? "[]"
    }

    private static func amounts(_ s: LegacySummary) -> String {
        let parts = [s.changes > 0 ? SyncBars.plural(s.changes, "change") : nil, s.pages > 0 ? SyncBars.plural(s.pages, "page") : nil,
                     s.documents > 0 ? SyncBars.plural(s.documents, "document") : nil].compactMap { $0 }
        return parts.count > 1 ? parts.dropLast().joined(separator: ", ") + " and " + parts.last! : parts.first ?? "nothing"
    }
}
