import SwiftUI

/// The open aircraft's logbooks: the map model, books, pages and entries, page images, and the writes Logbooks sends.
/// What was loaded stays on screen while a refresh runs or after one fails; `failed` with nothing loaded is the error state.
/// Books, pages and entries come from the phone's mirror (05 §6.1) once it has synced; the map comes from the server
/// and its last copy is kept on the phone for offline. `fromPhone` says the server couldn't be asked.
/// shortcut: the map is not computed on the phone (09 §3.12 item 7); offline it is the last one the server drew. Build it
/// from the mirror with the core's MapModel.kt when owners report an offline map missing pages they just confirmed.
@MainActor @Observable
final class BooksModel {
    let aircraft: AircraftAccess
    private(set) var map: MapData?
    private(set) var logbooks: [LogbookRow] = []
    private(set) var pages: [PageRow] = []
    private(set) var entries: [EntryRow] = []
    /// The rows as the mirror (or the server) gave them; `pages` and `entries` lay the review writes still on this phone
    /// over them (`overlayQueuedReview`).
    private var sourcePages: [PageRow] = []
    private var sourceEntries: [EntryRow] = []
    private(set) var identityTargets: [IdentityTarget] = []
    private(set) var loading = true
    private(set) var failed = false
    /// Shown from the phone's copy because the server couldn't be reached.
    private(set) var fromPhone = false

    /// Viewers and the demo read everything and change nothing (06 §1.5).
    var canEdit: Bool { aircraft.role != .viewer }
    var queue: [PageRow] { reviewQueue(pages: pages, entries: entries, logbooks: logbooks) }
    var readingNow: [PageRow] { pages.filter { beingRead.contains($0.extraction_status) } }

    private let api: StatusAPI
    private let token: @Sendable () async throws -> String
    private let images = NSCache<NSString, UIImage>()
    let offline: OfflineStore?

    init(aircraft: AircraftAccess, api: StatusAPI, offline: OfflineStore? = nil, token: @escaping @Sendable () async throws -> String) {
        self.aircraft = aircraft
        self.api = api
        self.offline = offline
        self.token = token
        Task { await refresh() }
    }

    func webReviewURL(_ page: PageRow) -> URL {
        api.apiURL.appending(path: "v2/aircraft/\(aircraft.id)/logbooks/review/\(page.id)")
    }

    func refresh() async {
        loading = true
        failed = false
        let id = aircraft.id, api = api
        // The mirror first (it is what this phone holds), synced first when there is signal.
        if let offline {
            await offline.sync()
            readMirror(offline)
        }
        do {
            let t = try await token()
            let m = try await api.map(token: t, aircraftId: id)
            map = m
            saveMap(m)
            identityTargets = try await api.identityTargets(token: t, aircraftId: id)
            fromPhone = false
            if offline?.hasPulled != true || logbooks.isEmpty {
                async let b = api.logbooks(token: t, aircraftId: id)
                async let p = api.pages(token: t, aircraftId: id)
                async let e = api.entries(token: t, aircraftId: id)
                let (books, rows, items) = try await (b, p, e)
                logbooks = books
                show(pages: rows, entries: items)
            }
        } catch {
            map = map ?? loadMap()
            fromPhone = true
            failed = logbooks.isEmpty && map == nil
        }
        loading = false
    }

    /// Logbooks, pages and entries from mirror.db, shaped like the server's rows (`_raw`).
    func readMirror(_ offline: OfflineStore) {
        guard offline.hasPulled else { return }
        let id = aircraft.id
        let b: [LogbookRow] = offline.rows("logbook", aircraftId: id)
        guard !b.isEmpty else { return }
        let componentTargets: [IdentityTarget] = offline.rawRows("component", aircraftId: id).compactMap { row in
            (try? JSONEncoder().encode(row)).flatMap { try? JSONDecoder().decode(IdentityTarget.self, from: $0) }
        }
        identityTargets = (offline.rows("aircraft", aircraftId: id) as [IdentityTarget]).filter { $0.id == id } + componentTargets
        logbooks = b
        show(pages: (offline.rows("page", aircraftId: id) as [PageRow]).sorted { ($0.page_sequence ?? .max, $0.id) < ($1.page_sequence ?? .max, $1.id) },
             entries: (offline.rows("log_entry", aircraftId: id) as [MirrorEntry]).filter { $0.replaced_by_entry_id == nil }.map(\.entry)
                .sorted { ($0.entry_date ?? "~") < ($1.entry_date ?? "~") })
    }

    private func show(pages: [PageRow], entries: [EntryRow]) {
        sourcePages = pages
        sourceEntries = entries
        overlayQueued()
    }

    /// Lays the review writes waiting on this phone over the rows, so a page confirmed offline leaves the queue at once.
    private func overlayQueued() {
        let id = aircraft.id
        let items = offline?.items.filter { $0.aircraftId == id } ?? []
        let shown = overlayQueuedReview(pages: sourcePages, entries: sourceEntries, items: items)
        pages = shown.pages
        entries = shown.entries
    }

    private var mapURL: URL? { offline?.dir.appending(path: "Cache/map-\(aircraft.id).json") }
    private func saveMap(_ m: MapData) { if let url = mapURL, let data = try? JSONEncoder().encode(m) { try? data.write(to: url) } }
    private func loadMap() -> MapData? { mapURL.flatMap { try? Data(contentsOf: $0) }.flatMap { try? JSONDecoder().decode(MapData.self, from: $0) } }

    /// The lands-in line for a page of `logbook` dated in a year (05 §15.1): open gaps on its map line, then its pages' dates.
    func placement(logbook: LogbookRow) -> (Int?) -> String? {
        let lines = Set(map?.lines.filter { $0.logbookId == logbook.id }.map(\.lineId) ?? [])
        let gaps = map?.gaps.filter { lines.contains($0.lineId) && $0.status == "open" }.map { LandsIn.Gap(from: $0.from, to: $0.to) } ?? []
        let dated = pages.filter { $0.logbook_id == logbook.id }.compactMap { p in
            p.page_sequence.flatMap { seq in p.landing_date.map { LandsIn.Page(sequence: seq, landingDate: $0) } }
        }
        let name = logbook.name
        return { LandsIn.line(year: $0, logbook: name, gaps: gaps, pages: dated) }
    }

    /// Reading progress and the allowance; nil offline or on failure.
    func readingQueue() async -> ReadingQueue? {
        guard offline?.isOffline != true, let t = try? await token() else { return nil }
        return try? await api.readingQueue(token: t, aircraftId: aircraft.id)
    }

    func detailsPending(_ page: PageRow) -> Bool {
        offline?.items.contains { $0.type == "page.details" && $0.targetId == page.id } == true
    }

    func reviewIdentity(_ page: PageRow, decision: [String: Any]) async -> String? {
        guard canEdit else { return "The owner or an editor reviews these details." }
        guard let offline else {
            do {
                let value = try JSONDecoder().decode(AnyJSON.self, from: JSONSerialization.data(withJSONObject: decision))
                let mutation = Mutation(type: "page.details", aircraftId: aircraft.id, payload: ["pageId": .value(.string(page.id)), "decision": .json(value)], base: page.updated_at)
                let (_, problem) = await push([mutation])
                if problem == nil { await refresh() }
                return problem
            } catch { return "Could not save this decision. Try again." }
        }
        do {
            try offline.enqueue(type: "page.details", aircraftId: aircraft.id,
                payload: ["pageId": page.id, "decision": decision], label: "Review aircraft details",
                target: ("page", page.id), base: page.updated_at)
            if !offline.isOffline { await offline.sync(); readMirror(offline) }
            if let item = offline.items.first(where: { $0.type == "page.details" && $0.targetId == page.id }) {
                return item.error ?? "Saved on this phone. Sync this decision before reviewing more details on this page."
            }
            await refresh()
            return nil
        } catch { return "Could not save this decision. Try again." }
    }

    func rereadIdentity(_ page: PageRow) async -> String? {
        do {
            var request = URLRequest(url: api.apiURL.appending(path: "api/pages/\(page.id)/extract"))
            request.httpMethod = "POST"
            request.setValue("Bearer \(try await token())", forHTTPHeaderField: "Authorization")
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = Data("{\"queue\":true}".utf8)
            let (_, response) = try await api.http.data(for: request)
            guard let response = response as? HTTPURLResponse, (200..<300).contains(response.statusCode) else { return "Could not queue this page. Try again when online." }
            await refresh(); return nil
        } catch { return "Connect to read this page for aircraft details." }
    }

    func logbook(_ id: String) -> LogbookRow? { logbooks.first { $0.id == id } }
    func page(_ id: String) -> PageRow? { pages.first { $0.id == id } }
    func entry(_ id: String) -> EntryRow? { entries.first { $0.id == id } }
    func label(_ page: PageRow) -> String { pageLabel(page, logbooks: logbooks) }
    /// "Engine logbook, page 13" (the spoken and caption form of a PageCite).
    func longLabel(_ page: PageRow) -> String {
        let name = logbook(page.logbook_id)?.name ?? "Logbook"
        return page.page_sequence.map { "\(name) logbook, page \($0)" } ?? "\(name) logbook"
    }

    func entries(on page: PageRow) -> [EntryRow] { MyTailLog.entries(on: page, entries) }

    /// The page image (thumbnail or full scan): in memory for the session, on disk for offline (05 §7.3). The disk copy
    /// of the page's current version first; else fetched and kept; with no signal an older copy still shows.
    func image(_ pageId: String, thumb: Bool) async -> UIImage? {
        let key = "\(pageId)|\(thumb)" as NSString
        if let hit = images.object(forKey: key) { return hit }
        let version = page(pageId)?.updated_at
        let disk = offline?.pageImages
        var data = await disk?.current(pageId, thumb: thumb, version: version)
        if data == nil, let version, let t = try? await token(),
           let fetched = try? await api.pageImage(token: t, pageId: pageId, thumb: thumb, version: version) {
            await disk?.store(pageId, thumb: thumb, version: version, data: fetched)
            data = fetched
        }
        if data == nil { data = await disk?.any(pageId, thumb: thumb) }
        guard let data, let image = UIImage(data: data) else { return nil }
        images.setObject(image, forKey: key)
        return image
    }

    func evidence(_ gapId: String) async -> GapEvidence? {
        guard let t = try? await token() else { return nil }
        return try? await api.gapEvidence(token: t, aircraftId: aircraft.id, gapId: gapId)
    }

    /// Sends writes straight to the server; nil when every one landed, else what to tell the owner. Only the fallback
    /// for a model without an offline store (previews): review writes go through `write` and the outbox.
    func push(_ mutations: [Mutation]) async -> (results: [PushResult], problem: String?) {
        do {
            let results = try await api.push(token: token(), mutations)
            return (results, pushProblem(results))
        } catch {
            return ([], "That didn't save. Check your connection and try again.")
        }
    }

    /// Review writes (NAT-10, 05 §6.4): confirms, edits, deletes, disputes and gap answers go into the OfflineStore
    /// outbox like Capture and Maintenance, in order, each with its row's base. With signal they are sent at once; without
    /// it they wait on the phone and upload when the phone reconnects (the store syncs on reconnect). Nil when they are
    /// sent or safely queued; the server's reason when it refused one or it met a change made elsewhere (M-SYS-01 keeps
    /// those). Without a store (previews) they go straight to the server.
    func write(_ mutations: [Mutation]) async -> String? { await send(Self.inOrder(mutations)) }

    /// `write` for mutations already given their outbox ids (`inOrder`), so the caller knows them (Undo).
    private func send(_ mutations: [Mutation]) async -> String? {
        guard !mutations.isEmpty else { return nil }
        guard canEdit else { return "The owner or an editor reviews these pages." }
        guard let offline else { return await push(mutations).problem }
        do {
            for m in mutations {
                let target = Self.target(m)
                try offline.enqueue(id: m.id, type: m.type, aircraftId: m.aircraftId, payload: try Self.payload(m),
                                    label: Self.label(m.type), target: target, base: m.base)
            }
        } catch {
            return "Could not save this on the phone. Try again."
        }
        if !offline.isOffline { await offline.sync() }
        readMirror(offline)
        overlayQueued()
        let ids = Set(mutations.map(\.id))
        if let stuck = offline.items.first(where: { ids.contains($0.id) && ($0.status == "refused" || $0.status == "conflict") }) {
            return stuck.error ?? (stuck.status == "conflict"
                ? "This changed somewhere else too. Choose which to keep in Waiting to upload."
                : "The server didn't accept this change. It is in Waiting to upload.")
        }
        return nil
    }

    private static var lastIdMs: UInt64 = 0
    private static var idSequence: UInt64 = 0

    /// The outbox sends in (created_at, id) order and a batch is queued within one millisecond, so the writes get
    /// time-ordered UUIDs (version 7: milliseconds, then a sequence) that sort in the order they were made: an entry's
    /// edit before its un-confirm, entries before their page.
    static func inOrder(_ mutations: [Mutation], now: Date = Date()) -> [Mutation] {
        mutations.map { m in
            var m = m
            m.id = nextId(now)
            return m
        }
    }

    private static func nextId(_ now: Date) -> String {
        let ms = max(UInt64(max(now.timeIntervalSince1970, 0) * 1000), lastIdMs)
        if ms == lastIdMs { idSequence += 1 } else { lastIdMs = ms; idSequence = 0 }
        if idSequence > 0xFFF { lastIdMs += 1; idSequence = 0 }
        let t = lastIdMs, seq = idSequence
        let r1 = UInt64.random(in: 0...0x3FFF), r2 = UInt64.random(in: 0...0xFFFF_FFFF_FFFF)
        return String(format: "%08llx-%04llx-7%03llx-%04llx-%012llx",
                      (t >> 16) & 0xFFFF_FFFF, t & 0xFFFF, seq, 0x8000 | r1, r2)
    }

    /// Whether any of these writes is still on this phone (offline, or not yet sent).
    func waiting(_ ids: [String]) -> Bool {
        let set = Set(ids)
        return offline?.items.contains { set.contains($0.id) } == true
    }

    /// The outbox label for a review write (what Waiting to upload lists).
    nonisolated static func label(_ type: String) -> String {
        switch type {
        case "page.review": "Page review"
        case "gap.setStatus": "Logbook gap"
        case "entry.delete": "Delete a logbook entry"
        default: "Logbook entry"
        }
    }

    /// The row a review write changes: its conflicts and "On this phone" captions attach to it.
    nonisolated static func target(_ m: Mutation) -> (table: String, id: String)? {
        func id(_ k: String) -> String? { if case .value(.string(let s)) = m.payload[k] { return s }; return nil }
        if m.type.hasPrefix("entry."), let e = id("entryId") { return ("log_entry", e) }
        if m.type == "page.review", let p = id("pageId") { return ("page", p) }
        if m.type == "gap.setStatus", let g = id("gapId") { return ("logbook_gap", g) }
        return nil
    }

    /// The mutation's payload as the outbox stores it (plain JSON).
    nonisolated static func payload(_ m: Mutation) throws -> [String: Any] {
        let data = try JSONEncoder().encode(m.payload)
        return (try JSONSerialization.jsonObject(with: data) as? [String: Any]) ?? [:]
    }

    /// A row's updated_at as this phone last pulled it, or nil.
    private func mirrorStamp(_ table: String, _ id: String) -> String? {
        if case .string(let s)? = offline?.rawRow(table, id: id)?["updated_at"] { return s }
        return nil
    }

    /// M-BOOKS-04: the owner's answer to a gap. The gap row's updated_at is the base (09 §5): as this phone pulled it,
    /// else read from the server.
    func answer(gap: MapData.Gap, _ answer: GapAnswer, note: String) async -> String? {
        struct Stamp: Decodable { let updated_at: String }
        var base = mirrorStamp("logbook_gap", gap.id)
        if base == nil {
            do {
                let rows: [Stamp] = try await api.get(api.rest("logbook_gap", ["select": "updated_at", "id": "eq.\(gap.id)"]), token())
                base = rows.first?.updated_at
            } catch {
                return "This phone hasn't synced this gap yet. Connect to the internet and try again."
            }
        }
        let problem = await write([gapMutation(aircraftId: aircraft.id, gapId: gap.id, answer: answer, note: note, base: base)])
        if problem == nil { await refreshAfterWrite() }
        return problem
    }

    /// After a write: the server's map again when there is signal; the mirror (already read) otherwise.
    private func refreshAfterWrite() async {
        if offline == nil || offline?.isOffline == false { await refresh() }
    }

    /// "Something's wrong with this page": marks it disputed so it leaves the clean path.
    func dispute(_ page: PageRow) async -> String? {
        let problem = await write([pageReview(aircraftId: aircraft.id, page: page, status: "disputed")])
        if problem == nil { await refreshAfterWrite() }
        return problem
    }

    /// Deletes an entry the reader made up (M-REVIEW-01).
    func delete(_ e: EntryRow) async -> String? {
        let problem = await write([Mutation(type: "entry.delete", aircraftId: aircraft.id, payload: ["entryId": .value(.string(e.id))], base: e.updated_at)])
        if problem == nil { await refreshAfterWrite() }
        return problem
    }

    /// What one confirmation wrote, for its Undo.
    struct Confirmation {
        let page: PageRow
        let before: [EntryRow]
        let outcomes: [String: [String: FieldOutcome]]
        let stamps: [String: String]
        /// The writes it queued, with their outbox ids; any still on the phone are simply taken back by Undo.
        var mutations: [Mutation] = []
        var mutationIds: [String] { mutations.map(\.id) }
    }

    /// M-REVIEW-03 "Confirm page and next". Returns the confirmation for Undo, or the problem. Works offline: the writes
    /// wait in the outbox.
    func confirm(_ page: PageRow, outcomes: [String: [String: FieldOutcome]]) async -> Result<Confirmation, Problem> {
        let before = entries(on: page)
        let ms = Self.inOrder(confirmMutations(aircraftId: aircraft.id, page: page, entries: before, outcomes: outcomes))
        guard offline != nil else { return await confirmOnline(page, before: before, outcomes: outcomes, ms) }
        if let problem = await send(ms) { return .failure(Problem(text: problem)) }
        // Sent: the rows' new updated_at (pulled back after the push) are Undo's bases. Still queued: Undo takes them back.
        var stamps: [String: String] = [:]
        for e in before { if let at = mirrorStamp("log_entry", e.id) { stamps[e.id] = at } }
        if let at = mirrorStamp("page", page.id) { stamps[page.id] = at }
        await refreshAfterWrite()
        return .success(Confirmation(page: page, before: before, outcomes: outcomes, stamps: stamps, mutations: ms))
    }

    private func confirmOnline(_ page: PageRow, before: [EntryRow], outcomes: [String: [String: FieldOutcome]],
                               _ ms: [Mutation]) async -> Result<Confirmation, Problem> {
        let (results, problem) = await push(ms)
        if let problem { return .failure(Problem(text: problem)) }
        var stamps: [String: String] = [:]
        for (m, r) in zip(ms, results) {
            if case .value(.string(let id)) = m.payload["entryId"] ?? m.payload["pageId"], let at = r.row?.updated_at { stamps[id] = at }
        }
        await refresh()
        return .success(Confirmation(page: page, before: before, outcomes: outcomes, stamps: stamps))
    }

    /// Undo puts back what the owner edited, then un-confirms the entries and the page. Writes of the confirmation still
    /// on this phone (waiting, refused or in conflict) are taken back from the outbox instead: the server never applied
    /// them. Each write is judged on its own, so an entry whose edit landed gets its edit put back even if a later write
    /// for it is still held. While a write is being sent its outcome isn't known, so Undo waits for it.
    func undo(_ c: Confirmation) async -> String? {
        guard let offline else { return await undoOnline(c) }
        let ids = Set(c.mutationIds)
        let held = offline.items.filter { ids.contains($0.id) }
        if held.contains(where: { $0.status == "sending" }) {
            return "This page is uploading right now. Try Undo again in a moment."
        }
        held.forEach { offline.discard($0.id) }
        readMirror(offline)
        overlayQueued()
        let heldIds = Set(held.map(\.id))
        let sent = c.mutations.filter { !heldIds.contains($0.id) }
        if sent.isEmpty { return nil }
        func entryId(_ m: Mutation) -> String? { if case .value(.string(let e)) = m.payload["entryId"] { return e }; return nil }
        // What was sent needs undo writes, based on the rows as this phone pulled them back.
        let edited = Set(sent.filter { $0.type == "entry.update" }.compactMap(entryId))
        let confirmed = edited.union(sent.filter { $0.type == "entry.confirm" }.compactMap(entryId))
        let pageSent = sent.contains { $0.type == "page.review" }
        var stamps: [String: String] = c.stamps
        for id in confirmed { if let at = mirrorStamp("log_entry", id) { stamps[id] = at } }
        if let at = mirrorStamp("page", c.page.id) { stamps[c.page.id] = at }
        let edits = undoEditsMutations(aircraftId: aircraft.id, before: c.before.filter { edited.contains($0.id) },
                                       stamps: stamps, outcomes: c.outcomes)
        if !edits.isEmpty {
            if let problem = await write(edits) { return problem }
            for id in edited { if let at = mirrorStamp("log_entry", id) { stamps[id] = at } }
        }
        let back = undoConfirmMutations(aircraftId: aircraft.id, page: c.page, before: c.before.filter { confirmed.contains($0.id) }, stamps: stamps)
            .filter { pageSent || $0.type != "page.review" }
        let problem = await write(back)
        await refreshAfterWrite()
        return problem
    }

    private func undoOnline(_ c: Confirmation) async -> String? {
        var stamps = c.stamps
        let edits = undoEditsMutations(aircraftId: aircraft.id, before: c.before, stamps: stamps, outcomes: c.outcomes)
        if !edits.isEmpty {
            let (results, problem) = await push(edits)
            if let problem { return problem }
            for (m, r) in zip(edits, results) {
                if case .value(.string(let id)) = m.payload["entryId"], let at = r.row?.updated_at { stamps[id] = at }
            }
        }
        let problem = await push(undoConfirmMutations(aircraftId: aircraft.id, page: c.page, before: c.before, stamps: stamps)).problem
        await refresh()
        return problem
    }

    struct Problem: Error { let text: String }
}

