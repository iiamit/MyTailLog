import Foundation
import Network
@preconcurrency import MyTailLogCore

/// The phone's offline store for one signed-in user (05 §6): mirror.db and outbox.db through the KMP core, the page
/// files waiting to upload, and when sync runs (05 §6.7). Views read its published lists; `revision` moves after every
/// pull so screens reading the mirror reload.
@MainActor @Observable
final class OfflineStore {
    let userId: String
    let dir: URL
    private(set) var items: [OutboxItem] = []
    private(set) var files: [FileJob] = []
    private(set) var activity: [ActivityRow] = []
    private(set) var online = true
    private(set) var syncing = false
    private(set) var failed = false
    private(set) var lastSyncAt: Date?
    /// Bumped after each pull that applied changes, and after local writes.
    private(set) var revision = 0
    /// Tail numbers whose access ended at a sync (share removed, transferred away, deleted): "You no longer have access
    /// to N4321J." in the alarm bar until M-SYS-01 is opened. The core already dropped them from the mirror.
    private(set) var lostAccess: [String] = []
    /// The server's minAppVersion when this build is older (05 §6.8, NAT-06): nothing is uploaded or pushed, and the
    /// shell shows "Update MyTailLog to keep syncing" with "Keep working offline". Writes stay queued.
    private(set) var updateRequired: String?

    #if DEBUG
    /// The hermetic UI-test launch's URLProtocol stub, handed to the core's HTTP session (REL-01). Nil otherwise.
    nonisolated(unsafe) static var stubProtocols: [AnyClass]?
    /// UI fixtures only: the store as a gated pull leaves it.
    func setUpdateRequiredForUITest(_ version: String?) { updateRequired = version }
    #endif
    /// "3 changes and 2 pages from the previous version are on this phone." until the owner uploads or deletes them
    /// (05 §29.3, LegacyImport.swift).
    var legacyNotice: String?
    /// The previous (Capacitor) version's files; nil in tests that don't model them.
    var legacy: LegacyCapacitorFiles?
    /// The previous version's stored Supabase session texts (05 §29.3 step 2); none read means the owner is unknown.
    var legacySessions: @Sendable () -> [String] = { [] }
    /// Whose work the old files hold, read once from `legacySessions` (LegacyImport.swift `legacyOwner`).
    var legacyOwnerRead: LegacyOwner?

    /// Debug transport switch for the airplane-mode scripts in the simulator (07 B-OFFLINE): launch with
    /// `-MTLForceOffline YES` and nothing reaches the network; flip it from M-SYS-01 in Debug builds.
    var forcedOffline = UserDefaults.standard.bool(forKey: "MTLForceOffline") {
        didSet { UserDefaults.standard.set(forcedOffline, forKey: "MTLForceOffline"); if !forcedOffline { schedule(after: 0) } }
    }
    var isOffline: Bool { forcedOffline || !online }

    /// The access token for API calls; the app sets it from SessionStore (05 §8.1).
    var token: @Sendable () async throws -> String = { throw URLError(.userAuthenticationRequired) }
    let apiURL: URL

    /// Internal so the Capacitor import (LegacyImport.swift) reaches the core's mapping; screens go through the store.
    let core: OfflineCore
    private(set) var uploader: Uploader!
    private let monitor = NWPathMonitor()
    private var pending: Task<Void, Never>?

    /// The store of the signed-in user, so the background URLSession and BGTasks reach the same one (05 §9).
    private(set) static var current: OfflineStore?

    static func open(userId: String, apiURL: URL) -> OfflineStore {
        if let c = current, c.userId == userId { return c }
        current?.close()
        let s = OfflineStore(userId: userId, apiURL: apiURL)
        current = s
        // Unsent work the previous version left: the notice, or the end of an import (05 §29.3).
        s.legacy = .standard
        s.legacySessions = { LegacyCapacitorSession.readKeychain() }
        s.checkLegacy()
        return s
    }

    /// `protocolClasses` (tests only): URLProtocol stubs that answer the core's sync requests.
    init(userId: String, apiURL: URL, root: URL? = nil, protocolClasses: [AnyClass]? = nil) {
        self.userId = userId
        self.apiURL = apiURL
        let base = root ?? FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        dir = base.appending(path: "users/\(userId)", directoryHint: .isDirectory)
        Self.prepare(dir)
        // Explicit stubs (unit tests), else the hermetic UI-test launch's stub (HermeticBackend.swift, REL-01, Debug only).
        var stubs: [AnyClass]? = protocolClasses
        #if DEBUG
        if stubs == nil { stubs = Self.stubProtocols }
        #endif
        if let stubs {
            core = OfflineCore(dir: dir.path(percentEncoded: false), baseUrl: apiURL.absoluteString,
                               protocolClasses: stubs.map { $0 as AnyObject })
        } else {
            core = OfflineCore(dir: dir.path(percentEncoded: false), baseUrl: apiURL.absoluteString)
        }
        core.appVersion = Self.appVersion
        updateRequired = core.updateRequired()
        lastSyncAt = UserDefaults.standard.object(forKey: "lastSync.\(userId)") as? Date
        uploader = Uploader(store: self)
        reload()
        monitor.pathUpdateHandler = { [weak self] path in
            let up = path.status == .satisfied
            Task { @MainActor in
                guard let self, self.online != up else { return }
                self.online = up
                // Connectivity regained: push, then pull (05 §6.7).
                if up { self.schedule(after: 0) }
            }
        }
        monitor.start(queue: .global(qos: .utility))
    }

    /// Per-user folders; pages wait in Outbox/pages, readable after first unlock and included in backup (05 §7.1).
    private static func prepare(_ dir: URL) {
        let fm = FileManager.default
        let pages = dir.appending(path: "Outbox/pages", directoryHint: .isDirectory)
        try? fm.createDirectory(at: pages, withIntermediateDirectories: true,
                                attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
        try? fm.createDirectory(at: dir.appending(path: "Cache"), withIntermediateDirectories: true)
        // mirror.db is rebuildable: kept out of the device backup (05 §6.2).
        var mirror = dir.appending(path: "mirror.db")
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        if fm.fileExists(atPath: mirror.path()) { try? mirror.setResourceValues(values) }
    }

    /// Closed stores ignore late callbacks (the path monitor, a debounced sync).
    private var closed = false

    func close() {
        guard !closed else { return }
        closed = true
        uploader?.invalidate()
        uploader = nil
        monitor.cancel()
        pending?.cancel()
        if !syncing { core.close() }
    }

    /// Sign-out (05 §8.6): the database files, the held pages and the cache go.
    func wipe() {
        forgetLegacy()
        uploader?.cancelAll()
        close()
        try? FileManager.default.removeItem(at: dir)
        UserDefaults.standard.removeObject(forKey: "lastSync.\(userId)")
        if Self.current === self { Self.current = nil }
    }

    // MARK: Reads

    var waiting: [OutboxItem] { items.filter { $0.status != "conflict" && $0.status != "refused" } }
    var conflicts: [OutboxItem] { items.filter { $0.status == "conflict" } }
    var refused: [OutboxItem] { items.filter { $0.status == "refused" } }
    /// Page files not yet on the server (thumbnails ride along with their page).
    var heldPages: [FileJob] { files.filter { $0.kind == "page" && $0.status != "registered" } }
    /// Documents not yet on the server: their upload is their create, so no outbox change stands for them.
    var heldDocuments: [FileJob] { files.filter { $0.kind == Self.document || $0.kind == Self.inboxDocument } }

    func reload() {
        guard !closed else { return }
        items = decode(core.outboxJson()) ?? []
        files = decode(core.filesJson()) ?? []
        activity = decode(core.activityJson(limit: 200)) ?? []
    }

    /// Every mirror row of `table` for one aircraft, decoded from `_raw` (the server's own row shape).
    func rows<T: Decodable>(_ table: String, aircraftId: String, as: T.Type = T.self) -> [T] {
        guard !closed else { return [] }
        let raw = core.rowsJson(table: table, aircraftId: aircraftId)
        // One bad row must not hide the rest.
        guard let array = try? JSONDecoder().decode([AnyJSON].self, from: Data(raw.utf8)) else { return [] }
        return array.compactMap { row in (try? JSONEncoder().encode(row)).flatMap { try? JSONDecoder().decode(T.self, from: $0) } }
    }

    /// Every row of `table` for one aircraft as the server sent it; tables the mirror keeps untyped (component, document,
    /// weight_balance…) come from unknown_record (05 §6.2).
    func rawRows(_ table: String, aircraftId: String) -> [[String: AnyJSON]] {
        guard !closed else { return [] }
        let raw = core.isTyped(table: table) ? core.rowsJson(table: table, aircraftId: aircraftId)
            : core.unknownRowsJson(table: table, aircraftId: aircraftId)
        return (try? JSONDecoder().decode([[String: AnyJSON]].self, from: Data(raw.utf8))) ?? []
    }

    func rawRow(_ table: String, id: String) -> [String: AnyJSON]? {
        raw(table, id: id).flatMap { try? JSONDecoder().decode([String: AnyJSON].self, from: Data($0.utf8)) }
    }

    /// Whether a change carries the base `updated_at` of the row it edits (the core's catalogue, 05 §6.4).
    func needsBase(_ type: String, _ payload: [String: Any]) -> Bool {
        guard !closed, let data = try? JSONSerialization.data(withJSONObject: payload) else { return false }
        return core.needsBase(type: type, payload: String(decoding: data, as: UTF8.self))
    }

    func aircraftRows<T: Decodable>(as: T.Type = T.self) -> [T] { closed ? [] : decode(core.aircraftJson()) ?? [] }
    func raw(_ table: String, id: String) -> String? { closed ? nil : core.rawJson(table: table, id: id) }
    var hasPulled: Bool { !closed && core.cursor() > 0 }

    func diff(_ id: String) -> [FieldDiffRow] { closed ? [] : decode(core.diffJson(mutationId: id)) ?? [] }

    /// Whether "Keep both changes" may be offered: the core's rule, with the server's column aliases (09 §5.5).
    func canKeepBoth(_ id: String) -> Bool { !closed && core.canKeepBoth(mutationId: id) }

    /// The core's conflict rules on one case, as JSON (tests hold them to packages/shared/fixtures/sync-conflicts.json).
    func conflictCase(type: String, payload: String, baseRow: String?, serverRow: String?) -> String {
        core.conflictCaseJson(type: type, payload: payload, baseRow: baseRow, serverRow: serverRow)
    }

    func dismissAccessNotice() { lostAccess = [] }

    // MARK: Search and page images (06 M-ASK-01, 05 §7.3)

    /// The aircraft's records matching `text`, from the mirror's index: works with no signal.
    func search(aircraftId: String, text: String) -> [SearchHitRow] {
        guard !closed else { return [] }
        return decode(core.searchJson(aircraftId: aircraftId, text: text, limit: 60)) ?? []
    }

    /// A server row applied outside a pull (a push reply, a UI-test fixture); `json` is the row object as text.
    func applyServerRow(_ table: String, json: String) {
        guard !closed else { return }
        core.upsertRowJson(table: table, row: json)
        revision += 1
    }

    /// Whether the search text reads as a question, so the Ask row leads (the core's rule, shared with Android).
    func looksLikeQuestion(_ text: String) -> Bool { !closed && core.looksLikeQuestion(text: text) }

    /// Pages cited by what is due: the page cache never evicts them.
    func citedPages() -> Set<String> { closed ? [] : Set(core.citedPageIds()) }

    /// Page thumbnails and images on this phone, under `Cache/` (05 §7.1). An actor: its disk work runs off the main
    /// thread, and creating it does no IO.
    @ObservationIgnored private(set) lazy var pageImages = PageImageCache(
        root: dir.appending(path: "Cache", directoryHint: .isDirectory),
        pinned: { [weak self] in await self?.citedPages() ?? [] })

    @ObservationIgnored private var backfilling = false

    /// After a pull (05 §7.3): images of pages the mirror no longer holds go (access ended), then every missing
    /// thumbnail and the image of every cited page are fetched, one at a time.
    /// shortcut: the full offline copy (Settings "Keep a full offline copy", background URLSession) is not built on
    /// iOS yet; pages other than cited ones are kept on first view.
    func backfillImages() async {
        guard !closed, !isOffline, !backfilling else { return }
        backfilling = true
        defer { backfilling = false }
        let pages: [MirrorPageRow] = decode(core.mirrorPagesJson(aircraftId: nil)) ?? []
        // The cited set is read from the mirror once for the pass, not once per stored image.
        let cited = citedPages()
        let cache = pageImages
        await cache.dropUnmirrored(Set(pages.map(\.id)))
        for item in await cache.backfillPlan(pages: pages, cited: cited) {
            guard !closed, !isOffline, !Task.isCancelled else { break }
            guard let data = try? await fetchPageImage(item.page.id, thumb: item.thumb, version: item.page.version) else { continue }
            guard !closed else { break }
            await cache.store(item.page.id, thumb: item.thumb, version: item.page.version, data: data, trimNow: false)
        }
        if !closed { await cache.trim(pinned: cited) }
    }

    private func fetchPageImage(_ pageId: String, thumb: Bool, version: String?) async throws -> Data {
        var url = apiURL.appending(path: "api/page/\(pageId)/image")
        url.append(queryItems: (thumb ? [URLQueryItem(name: "thumb", value: "1")] : []) + (version.map { [URLQueryItem(name: "v", value: $0)] } ?? []))
        var request = URLRequest(url: url, timeoutInterval: 30)
        request.setValue("Bearer \(try await token())", forHTTPHeaderField: "Authorization")
        let (data, response) = try await URLSession.shared.data(for: request)
        guard let status = (response as? HTTPURLResponse)?.statusCode, (200..<300).contains(status) else { throw URLError(.badServerResponse) }
        return data
    }

    private func noteLostAccess(_ report: PushReport) {
        let tails = report.lostAccess.filter { !lostAccess.contains($0) }
        if !tails.isEmpty { lostAccess += tails }
    }

    private func decode<T: Decodable>(_ s: String) -> T? { try? JSONDecoder().decode(T.self, from: Data(s.utf8)) }

    // MARK: Writes

    /// Queue one change (05 §6.4) and push it soon. Throws the core's refusal (unknown or online-only type, no base).
    func enqueue(id: String = UUID().uuidString.lowercased(), type: String, aircraftId: String, payload: [String: Any],
                 label: String, target: (table: String, id: String)? = nil, base: String? = nil, baseRow: String? = nil,
                 dependsOn: String? = nil) throws {
        guard !closed else { throw CocoaError(.fileWriteUnknown) }
        let json = String(decoding: try JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys]), as: UTF8.self)
        try core.enqueue(id: id, type: type, aircraftId: aircraftId, payload: json, label: label,
                         targetTable: target?.table, targetId: target?.id, base: base, baseRow: baseRow, dependsOn: dependsOn)
        reload()
        revision += 1
        schedule(after: 1.5)
    }

    /// Mark done (NAT-03, 06 M-STATUS-06/07): the core checks and builds the `mx.complete` change from `request` (a
    /// MarkDoneRequest as JSON) and it is queued under `id` against the item's mirrored row. Returns the reason it can't
    /// be saved, or nil once it is in the outbox.
    func markDone(id: String, aircraftId: String, itemId: String, request: String, today: String) -> String? {
        let failed = "Not saved: that didn't save on this phone. Try again."
        guard !closed else { return failed }
        let built = core.markDoneJson(mutationId: id, requestJson: request, today: today)
        guard let out = (try? JSONSerialization.jsonObject(with: Data(built.utf8))) as? [String: Any] else { return failed }
        if let problem = out["problem"] as? String { return problem }
        guard let payload = out["payload"] as? [String: Any], let label = out["label"] as? String else { return failed }
        let base = rawRow("maintenance_item", id: itemId)?["updated_at"]?.text ?? notOnServer
        do {
            try enqueue(id: id, type: "mx.complete", aircraftId: aircraftId, payload: payload, label: label,
                        target: ("maintenance_item", itemId), base: base, baseRow: raw("maintenance_item", id: itemId))
            return nil
        } catch {
            return failed
        }
    }

    /// The item as Status will show it once that change syncs, worked out by the core from this phone's mirror; nil when
    /// the aircraft or the item isn't on this phone yet.
    func markDonePreview(aircraftId: String, id: String, request: String, today: String) -> DueItem? {
        guard !closed else { return nil }
        let json = core.markDonePreviewJson(aircraftId: aircraftId, mutationId: id, requestJson: request, today: today)
        return json.isEmpty ? nil : decode(json)
    }

    /// Discard a waiting or refused change (M-SYS-01). A page's registration takes its held files with it.
    func discard(_ id: String) {
        guard !closed else { return }
        _ = core.discard(mutationId: id)
        for f in files where f.meta.pageId == id { removeFileJob(f) }
        reload()
        revision += 1
    }

    func resolve(_ id: String, _ choice: String) async -> String? {
        do {
            try await core.resolve(mutationId: id, choice: choice)
            reload()
            revision += 1
            schedule(after: 0)
            return nil
        } catch {
            return "That didn't work. Try again."
        }
    }

    // MARK: Files (05 §7.2)

    func addFile(id: String, kind: String, aircraftId: String, path: URL, bytes: Int, meta: FileMeta) throws {
        guard !closed else { throw CocoaError(.fileWriteUnknown) }
        let json = String(decoding: try JSONEncoder().encode(meta), as: UTF8.self)
        _ = core.addFile(id: id, kind: kind, aircraftId: aircraftId, localPath: path.lastPathComponent, bytes: Int64(bytes),
                         sha256: nil, meta: json, createdAt: Int64(Date().timeIntervalSince1970 * 1000))
        reload()
    }

    func setFile(_ id: String, _ status: String, progress: Double = 0, error: String? = nil, attempt: Bool = false) {
        guard !closed else { return }
        _ = core.setFileStatus(id: id, status: status, progress: progress, error: error, attemptDelta: attempt ? 1 : 0)
        reload()
    }

    /// Paths are stored relative to their folder so a restored backup (new container path) still finds them.
    func fileURL(_ job: FileJob) -> URL {
        switch job.kind {
        case Self.squawkPhoto: squawkPhotoURL(job.localPath)
        case Self.document: dir.appending(path: "Outbox/docs/\(job.localPath)")
        case Self.inboxDocument: dir.appending(path: "Outbox/inbox/\(job.localPath)")
        default: pagesDir.appending(path: job.localPath)
        }
    }
    var pagesDir: URL { dir.appending(path: "Outbox/pages", directoryHint: .isDirectory) }

    // MARK: Squawk photos and documents (05 §7.2 file jobs of kind squawk_photo and document)

    static let squawkPhoto = "squawk_photo"
    static let document = "document"
    static let inboxDocument = "inbox_document"

    /// A squawk photo kept on this phone; it stays after upload so the squawk shows it offline.
    func squawkPhotoURL(_ name: String) -> URL { dir.appending(path: "squawk_photos/\(name)") }

    /// A document's offline copy, by its server id and the file's extension.
    func docURL(_ id: String, fileName: String?) -> URL {
        let ext = fileName.flatMap { $0.contains(".") ? $0.split(separator: ".").last : nil }
            .map { String($0.lowercased().filter { $0.isLetter || $0.isNumber }.prefix(8)) } ?? ""
        return dir.appending(path: "docs/\(id).\(ext.isEmpty ? "bin" : ext)")
    }

    /// Held squawk photos and documents still to upload.
    var recordFiles: [FileJob] { files.filter { $0.kind == Self.squawkPhoto || $0.kind == Self.document || $0.kind == Self.inboxDocument } }

    /// Keeps `bytes` at `url` and records its upload job. Returns the job id.
    @discardableResult
    func addRecordFile(kind: String, aircraftId: String, url: URL, bytes: Data, meta: FileMeta) throws -> String {
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try bytes.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        let id = UUID().uuidString.lowercased()
        try addFile(id: id, kind: kind, aircraftId: aircraftId, path: url, bytes: bytes.count, meta: meta)
        revision += 1
        return id
    }

    /// A squawk photo or document reached the server: its job goes; the file stays as the offline copy.
    func recordFileDone(_ job: FileJob) {
        guard !closed else { return }
        _ = core.removeFile(id: job.id)
        reload()
        revision += 1
    }

    func removeFileJob(_ job: FileJob) {
        guard !closed else { return }
        uploader?.cancel(job.id)
        _ = core.removeFile(id: job.id)
        try? FileManager.default.removeItem(at: fileURL(job))
    }

    /// A page's image reached storage: queue `page.register` once its batch is queued (05 §7.2 step 3).
    func pageUploaded(_ job: FileJob) {
        guard !closed else { return }
        guard job.kind == "page" else {
            _ = core.removeFile(id: job.id) // the thumbnail is on the server; its file stays for the queue until the page goes
            reload()
            return
        }
        setFile(job.id, "uploaded", progress: 1)
        registerUploaded()
    }

    /// `page.register` for every uploaded page whose batch `batch.create` is queued or on the server.
    func registerUploaded() {
        let queued = Set(items.map(\.id))
        for job in files where job.kind == "page" && job.status == "uploaded" {
            if let b = job.meta.batchId, !queued.contains(b), raw("scan_batch", id: b) == nil { continue }
            if !queued.contains(job.meta.pageId), raw("page", id: job.meta.pageId) == nil {
                var payload: [String: Any] = [
                    "id": job.meta.pageId, "logbookId": job.meta.logbookId,
                    "storagePath": "\(job.aircraftId)/\(job.meta.logbookId)/\(job.meta.pageId).jpg",
                    "capturedAt": job.meta.capturedAt, "isHandwritten": job.meta.isHandwritten,
                ]
                if let b = job.meta.batchId { payload["batchId"] = b }
                if let p = job.meta.phash { payload["phash"] = p }
                do {
                    try enqueue(id: job.meta.pageId, type: "page.register", aircraftId: job.aircraftId, payload: payload,
                                label: "Page photo", target: ("page", job.meta.pageId),
                                // Sent only after its batch landed: same-millisecond rows have no order of their own.
                                dependsOn: job.meta.batchId.flatMap { queued.contains($0) ? $0 : nil })
                } catch {
                    continue
                }
            }
            setFile(job.id, "registered", progress: 1)
        }
    }

    /// Close a scanning session: one `batch.create` for its pages, then register what already uploaded.
    func closeBatch(batchId: String, logbookId: String, aircraftId: String, pages: Int, handwritten: Bool) {
        guard pages > 0 else { return }
        try? enqueue(id: batchId, type: "batch.create", aircraftId: aircraftId,
                     payload: ["id": batchId, "logbookId": logbookId, "source": "phone_camera", "expectedPages": pages, "isHandwritten": handwritten],
                     label: pages == 1 ? "1 page scanned" : "\(pages) pages scanned", target: ("scan_batch", batchId))
        registerUploaded()
    }

    /// Housekeeping after a sync: registered pages whose registration landed leave the phone; sessions the app died
    /// during are closed (05 §6.1: server acceptance is the only thing that removes work).
    private func settleFiles() {
        let queued = Set(items.map(\.id))
        for job in files where job.kind == "page" && job.status == "registered" && !queued.contains(job.meta.pageId) {
            removeFileJob(job)
            try? FileManager.default.removeItem(at: pagesDir.appending(path: "\(job.meta.pageId)_thumb.jpg"))
        }
        reload()
    }

    func recoverSessions(except open: String?) {
        let onServer = Set(files.compactMap(\.meta.batchId).filter { raw("scan_batch", id: $0) != nil })
        for b in orphanBatches(files: files, queued: Set(items.map(\.id)), onServer: onServer) where b.batchId != open {
            closeBatch(batchId: b.batchId, logbookId: b.logbookId, aircraftId: b.aircraftId, pages: b.pages, handwritten: b.handwritten)
        }
        registerUploaded()
    }

    // MARK: Sync (05 §6.7)

    /// The open camera session's batch, never closed by recovery while the camera is up.
    var openBatch: String?

    func schedule(after seconds: Double) {
        pending?.cancel()
        pending = Task { [weak self] in
            if seconds > 0 { try? await Task.sleep(for: .seconds(seconds)) }
            guard !Task.isCancelled else { return }
            _ = await self?.sync()
        }
    }

    /// This build's version (CFBundleShortVersionString), held against the pull's minAppVersion.
    static var appVersion: String? { Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String }

    /// "Rebuild from the server" (06 M-SYS-02 › Sync, 05 §6.8): the mirror is dropped and pulled again from cursor 0.
    /// The outbox is untouched, so changes on this phone are kept. Throws when there is no signal.
    func rebuild() async throws {
        guard !closed, !syncing else { throw CancellationError() }
        syncing = true
        defer { syncing = false; if closed { core.close() } }
        core.accessToken = try await token()
        _ = try await core.rebuild()
        guard !closed else { return }
        updateRequired = core.updateRequired()
        reload()
        revision += 1
    }

    /// Files first, then push, then pull (07 B-OFFLINE). Offline it only refreshes what the screens show.
    @discardableResult
    func sync() async -> Bool {
        guard !closed else { return false }
        reload()
        recoverSessions(except: openBatch)
        guard !isOffline, !syncing, !Task.isCancelled else { return false }
        syncing = true
        // A store closed mid-sync closes its databases once the engine is done with them.
        defer { syncing = false; if closed { core.close() } }
        do {
            core.accessToken = try await token()
            try Task.checkCancellation()
            // An older build than the server's minimum uploads nothing (05 §6.8); core.sync() then only asks again.
            let gated = core.updateRequired() != nil
            if !gated { await uploader?.drain() }
            guard !closed, !Task.isCancelled else { return false }
            let before = core.cursor()
            var report = try await core.sync()
            guard !closed, !Task.isCancelled else { return false }
            reload()
            noteLostAccess(report)
            updateRequired = report.updateRequired
            if report.updateRequired != nil {
                if core.cursor() != before { revision += 1 }
                return false
            }
            // The server lowered its minimum (or this is a newer build): a whole sync now, files first.
            if gated, !report.offline {
                await uploader?.drain()
                guard !closed, !Task.isCancelled else { return false }
                report = try await core.sync()
                guard !closed, !Task.isCancelled else { return false }
                reload()
                noteLostAccess(report)
            }
            // Aircraft that left or joined the mirror (09 access changes) move no cursor, so screens are told here.
            var accessChanged = !report.lostAccess.isEmpty || report.gainedAccess > 0
            // A squawk that just landed lets its photos go up; their rows then follow in a second push.
            if !recordFiles.isEmpty, await uploader?.drain() == true, !closed {
                report = try await core.sync()
                guard !closed, !Task.isCancelled else { return false }
                reload()
                noteLostAccess(report)
                accessChanged = accessChanged || !report.lostAccess.isEmpty || report.gainedAccess > 0
            }
            settleFiles()
            trimCache()
            // Thumbnails and cited pages for offline, after each pull (05 §7.3); not awaited, so the sync line moves on.
            Task { [weak self] in await self?.backfillImages() }
            settleLegacy()
            failed = false
            if !report.offline {
                lastSyncAt = Date()
                UserDefaults.standard.set(lastSyncAt, forKey: "lastSync.\(userId)")
            }
            if core.cursor() != before || report.ok > 0 || report.conflicts > 0 || report.refused > 0 || accessChanged { revision += 1 }
            return !report.offline && items.isEmpty && files.isEmpty && !Task.isCancelled
        } catch {
            reload()
            // A network failure is "offline", not a failed sync; a server or auth refusal is.
            failed = !(error as NSError).isNetwork
            return false
        }
    }
}

private extension NSError {
    var isNetwork: Bool {
        domain == NSURLErrorDomain || (userInfo[NSUnderlyingErrorKey] as? NSError)?.domain == NSURLErrorDomain
            || localizedDescription.localizedCaseInsensitiveContains("network") || localizedDescription.localizedCaseInsensitiveContains("offline")
    }
}
