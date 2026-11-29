import Foundation
import Testing
@testable import MyTailLog

/// NAT-10: review confirms, edits, deletes, disputes and gap answers go through the OfflineStore outbox instead of a
/// direct push. With no signal they wait on the phone, in order, each with its row's base, and the store sends them when
/// it reconnects; Undo takes back what never left the phone.
/// Answers the core's sync routes as /api/sync/v2 would, so a queued review is really pushed on reconnect: access lists
/// the aircraft, push applies each write to the stub's copy of the row and returns it with a new updated_at, and pull
/// has nothing new. It records what each push sent.
private final class ReviewSyncStub: URLProtocol {
    nonisolated(unsafe) static var rows: [String: [String: Any]] = [:]
    nonisolated(unsafe) static var pushes: [[[String: Any]]] = []
    nonisolated(unsafe) static var aircraftId = ""
    nonisolated(unsafe) static var stamp = 0

    static func reset(aircraftId: String, rows: [[String: Any]]) {
        self.aircraftId = aircraftId
        self.rows = Dictionary(rows.map { ($0["id"] as! String, $0) }, uniquingKeysWith: { a, _ in a })
        pushes = []
        stamp = 0
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}

    override func startLoading() {
        let path = request.url?.path ?? ""
        var status = 200
        var body: Any = [String: Any]()
        if path.hasSuffix("/api/sync/v2/access") {
            body = ["roles": [["aircraftId": Self.aircraftId, "role": "owner"]]]
        } else if path.hasSuffix("/api/sync/v2/pull") {
            body = ["changes": [Any](), "nextCursor": 5, "hasMore": false] as [String: Any]
        } else if path.hasSuffix("/api/sync/v2/push") {
            let sent = ((try? JSONSerialization.jsonObject(with: bodyData())) as? [String: Any])?["mutations"] as? [[String: Any]] ?? []
            Self.pushes.append(sent)
            body = ["results": sent.map(Self.apply)]
        } else {
            status = 404
        }
        let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: (try? JSONSerialization.data(withJSONObject: body)) ?? Data())
        client?.urlProtocolDidFinishLoading(self)
    }

    private func bodyData() -> Data {
        if let data = request.httpBody { return data }
        guard let stream = request.httpBodyStream else { return Data() }
        stream.open()
        defer { stream.close() }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 4096)
        while stream.hasBytesAvailable {
            let n = stream.read(&buffer, maxLength: buffer.count)
            if n <= 0 { break }
            data.append(buffer, count: n)
        }
        return data
    }

    private static func apply(_ m: [String: Any]) -> [String: Any] {
        let id = m["id"] as? String ?? ""
        let payload = m["payload"] as? [String: Any] ?? [:]
        guard let rowId = (payload["entryId"] ?? payload["pageId"] ?? payload["gapId"]) as? String, var row = rows[rowId] else {
            return ["id": id, "status": "error", "error": "Not found."]
        }
        switch m["type"] as? String {
        case "entry.confirm":
            let confirmed = payload["confirmed"] as? Bool ?? false
            row["owner_confirmed"] = confirmed
            row["trust"] = confirmed ? "confirmed" : "ai_read"
        case "entry.update":
            for (k, v) in payload["fields"] as? [String: Any] ?? [:] { row[k] = v }
            row["owner_confirmed"] = true
            row["trust"] = "confirmed"
        case "page.review":
            row["review_status"] = payload["status"]
        default:
            break
        }
        stamp += 1
        row["updated_at"] = String(format: "2026-11-20T00:00:%02dZ", stamp)
        rows[rowId] = row
        return ["id": id, "status": "ok", "row": row]
    }
}

@MainActor
@Suite(.serialized)
struct ReviewOutboxTests {
    let aircraftId = "00000000-0000-4000-8000-0000000000a1"
    let book = "00000000-0000-4000-8000-0000000000b1"
    let pageId = "00000000-0000-4000-8000-0000000000c1"
    let e1 = "00000000-0000-4000-8000-0000000000d1"
    let e2 = "00000000-0000-4000-8000-0000000000d2"
    let gapId = "00000000-0000-4000-8000-0000000000e1"

    /// The mirror's first pull: one logbook, one page with two entries, and one gap.
    private var seedChanges: [[String: Any]] {
        let rows: [(String, String, [String: Any])] = [
            ("logbook", book, ["id": book, "aircraft_id": aircraftId, "type": "airframe", "title": NSNull(), "updated_at": "2026-11-01T00:00:00Z"]),
            ("page", pageId, ["id": pageId, "aircraft_id": aircraftId, "logbook_id": book, "page_sequence": 1, "review_status": "unreviewed",
                              "extraction_status": "extracted", "landing_date": "2019-06-11", "needs_look": false,
                              "unread_rotated_content": false, "updated_at": "2026-11-02T00:00:00Z"]),
            ("log_entry", e1, ["id": e1, "aircraft_id": aircraftId, "page_id": pageId, "logbook_id": book, "entry_date": "2019-06-11",
                               "tach": 1234.5, "description": "Annual inspection", "owner_confirmed": false, "trust": "ai_read",
                               "entry_index": 0, "field_confidence": ["tach": 0.4], "updated_at": "2026-11-03T00:00:00Z"]),
            ("log_entry", e2, ["id": e2, "aircraft_id": aircraftId, "page_id": pageId, "logbook_id": book, "entry_date": "2019-07-01",
                               "description": "Oil change", "owner_confirmed": false, "trust": "ai_read", "entry_index": 1,
                               "updated_at": "2026-11-04T00:00:00Z"]),
            ("logbook_gap", gapId, ["id": gapId, "aircraft_id": aircraftId, "logbook_id": book, "from_date": "2001-01-01",
                                    "to_date": "2004-12-31", "status": "open", "updated_at": "2026-11-05T00:00:00Z"]),
        ]
        return rows.enumerated().map { i, r in ["table": r.0, "id": r.1, "op": "upsert", "seq": i + 1, "row": r.2] }
    }

    /// A store with no signal over that mirror. `stubbed`: the core's sync requests go to ReviewSyncStub.
    private func rig(stubbed: Bool = false) -> (root: URL, store: OfflineStore, model: BooksModel) {
        let root = FileManager.default.temporaryDirectory.appending(path: "review-\(UUID().uuidString)", directoryHint: .isDirectory)
        let store = OfflineStore(userId: "u1", apiURL: URL(string: "https://example.invalid")!, root: root,
                                 protocolClasses: stubbed ? [ReviewSyncStub.self] : nil)
        store.forcedOffline = true
        let changes = seedChanges
        if stubbed { ReviewSyncStub.reset(aircraftId: aircraftId, rows: changes.map { $0["row"] as! [String: Any] }) }
        let page = try! JSONSerialization.data(withJSONObject: ["changes": changes, "nextCursor": 5, "hasMore": false] as [String: Any])
        store.core.applyPullPageJson(json: String(decoding: page, as: UTF8.self))
        store.reload()
        let model = BooksModel(aircraft: AircraftAccess(id: aircraftId, tailNumber: "N123AB", isDemo: false, role: .owner),
                               api: StatusAPI(supabaseURL: URL(string: "https://example.invalid")!, apiKey: "anon", apiURL: URL(string: "https://example.invalid")!),
                               offline: store, token: { throw URLError(.notConnectedToInternet) })
        model.readMirror(store)
        return (root, store, model)
    }

    private func cleanUp(_ root: URL, _ store: OfflineStore) {
        store.close()
        UserDefaults.standard.removeObject(forKey: "MTLForceOffline")
        try? FileManager.default.removeItem(at: root)
    }

    @Test func confirmingAPageOfflineQueuesItsWritesInOrderWithTheirBases() async throws {
        let (root, store, model) = rig()
        defer { cleanUp(root, store) }
        let page = try #require(model.page(pageId))
        #expect(model.entries(on: page).count == 2)

        let result = await model.confirm(page, outcomes: [e1: ["tach": .edited("1243.5")]])
        let confirmation = try result.get()
        // Nothing reached a server (there is no signal): the three writes wait on the phone, in order.
        let queued = store.items.filter { confirmation.mutationIds.contains($0.id) }
        #expect(queued.map(\.type) == ["entry.update", "entry.confirm", "page.review"])
        #expect(queued.map(\.targetId) == [e1, e2, pageId])
        #expect(queued.map(\.targetTable) == ["log_entry", "log_entry", "page"])
        #expect(queued.allSatisfy { $0.status == "pending" })
        #expect(queued.map(\.label) == ["Logbook entry", "Logbook entry", "Page review"])
        #expect(model.waiting(confirmation.mutationIds))
        #expect(store.waiting.count == 3, "Waiting to upload lists them; the store sends them when it reconnects")
    }

    @Test func undoTakesBackAConfirmationThatNeverLeftThePhone() async throws {
        let (root, store, model) = rig()
        defer { cleanUp(root, store) }
        let page = try #require(model.page(pageId))
        let confirmation = try await model.confirm(page, outcomes: [:]).get()
        #expect(store.items.count == 3)
        #expect(await model.undo(confirmation) == nil)
        #expect(store.items.isEmpty, "no un-confirm writes for changes the server never saw")
    }

    @Test func aGapAnswerOfflineQueuesWithTheGapsPulledBase() async throws {
        let (root, store, model) = rig()
        defer { cleanUp(root, store) }
        let gap = MapData.Gap(id: gapId, lineId: book, logbook: "Airframe", from: "2001-01-01", to: "2004-12-31", status: "open", unconfirmedPages: 0)
        #expect(await model.answer(gap: gap, .noPagesExist, note: "Sold to a new owner") == nil)
        let item = try #require(store.items.first { $0.type == "gap.setStatus" })
        #expect(item.targetTable == "logbook_gap")
        #expect(item.targetId == gapId)
        #expect(item.payload["status"] == .string("no_pages_exist"))
        #expect(item.payload["note"] == .string("Sold to a new owner"))
    }

    @Test func disputesAndDeletesQueueToo() async throws {
        let (root, store, model) = rig()
        defer { cleanUp(root, store) }
        let page = try #require(model.page(pageId))
        let entry = try #require(model.entry(e2))
        #expect(await model.dispute(page) == nil)
        #expect(await model.delete(entry) == nil)
        #expect(store.items.map(\.type) == ["page.review", "entry.delete"])
        #expect(store.items.first?.payload["status"] == .string("disputed"))
        #expect(store.items.last?.targetId == e2)
    }

    @Test func aViewerCantQueueReviewWrites() async throws {
        let (root, store, _) = rig()
        defer { cleanUp(root, store) }
        let viewer = BooksModel(aircraft: AircraftAccess(id: aircraftId, tailNumber: "N123AB", isDemo: false, role: .viewer),
                                api: StatusAPI(supabaseURL: URL(string: "https://example.invalid")!, apiKey: "anon", apiURL: URL(string: "https://example.invalid")!),
                                offline: store, token: { throw URLError(.notConnectedToInternet) })
        viewer.readMirror(store)
        let page = try #require(viewer.page(pageId))
        #expect(await viewer.dispute(page) != nil)
        #expect(store.items.isEmpty)
    }

    @Test func aPageConfirmedOfflineLeavesTheQueueAtOnceAndUndoBringsItBack() async throws {
        let (root, store, model) = rig()
        defer { cleanUp(root, store) }
        #expect(model.queue.map(\.id) == [pageId])
        let page = try #require(model.page(pageId))
        let confirmation = try await model.confirm(page, outcomes: [e1: ["tach": .edited("1243.5")]]).get()
        // Nothing synced, yet the page reads as reviewed: it can't be reviewed twice on the same stale bases.
        #expect(model.queue.isEmpty)
        #expect(model.page(pageId)?.review_status == "confirmed")
        #expect(model.entry(e1)?.owner_confirmed == true)
        #expect(model.entry(e1)?.tach == 1243.5)
        #expect(model.entry(e2)?.trust == "confirmed")
        #expect(await model.undo(confirmation) == nil)
        #expect(model.queue.map(\.id) == [pageId])
        #expect(model.entry(e1)?.tach == 1234.5)
        #expect(model.entry(e1)?.owner_confirmed == false)
    }

    @Test func aRefusedReviewWriteLeavesThePageInTheQueue() {
        let page = PageRow(id: pageId, logbook_id: book, page_sequence: 1, review_status: "unreviewed", extraction_status: "extracted",
                           landing_date: nil, needs_look: false, unread_rotated_content: false, updated_at: "a")
        func item(_ id: String, _ status: String, _ review: String) -> OutboxItem {
            OutboxItem(id: id, aircraftId: aircraftId, type: "page.review", label: "", createdAt: 0, attempts: 0, nextTryAt: nil,
                       status: status, error: nil, targetTable: "page", targetId: pageId, dependsOn: nil,
                       payload: ["pageId": .string(pageId), "status": .string(review)])
        }
        let refused = overlayQueuedReview(pages: [page], entries: [], items: [item("1", "refused", "confirmed")])
        #expect(refused.pages.first?.review_status == "unreviewed", "a refused write puts the page back in the queue")
        let disputed = overlayQueuedReview(pages: [page], entries: [], items: [item("2", "pending", "disputed")])
        #expect(disputed.pages.first?.review_status == "disputed")
    }

    @Test func aDeleteQueuedOfflineHidesTheEntry() async throws {
        let (root, store, model) = rig()
        defer { cleanUp(root, store) }
        let entry = try #require(model.entry(e2))
        #expect(await model.delete(entry) == nil)
        #expect(model.entry(e2) == nil)
        #expect(model.entries(on: try #require(model.page(pageId))).map(\.id) == [e1])
    }

    @Test func aReviewQueuedOfflineIsSentInOrderWithItsBasesWhenThePhoneReconnects() async throws {
        let (root, store, model) = rig(stubbed: true)
        defer { cleanUp(root, store) }
        store.token = { "test-token" }
        let page = try #require(model.page(pageId))
        let confirmation = try await model.confirm(page, outcomes: [e1: ["tach": .edited("1243.5")]]).get()
        #expect(ReviewSyncStub.pushes.isEmpty, "no signal: nothing sent")
        #expect(store.items.count == 3)

        // Signal returns: the store pushes the batch in the order it was made, each write with the base it was made on.
        store.forcedOffline = false
        #expect(await store.sync())
        let sent = ReviewSyncStub.pushes.flatMap { $0 }
        #expect(sent.map { $0["type"] as? String } == ["entry.update", "entry.confirm", "page.review"])
        #expect(sent.map { $0["id"] as? String } == confirmation.mutationIds)
        #expect(sent.map { $0["base"] as? String } == ["2026-11-03T00:00:00Z", "2026-11-04T00:00:00Z", "2026-11-02T00:00:00Z"])
        #expect(((sent.first?["payload"] as? [String: Any])?["fields"] as? [String: Any])?["tach"] as? Double == 1243.5)
        #expect(store.items.isEmpty, "every write left the outbox")
        model.readMirror(store)
        #expect(model.page(pageId)?.review_status == "confirmed")
        #expect(model.queue.isEmpty)

        // Undo after the writes landed: each landed write gets its undo write (the edit put back, then the un-confirms).
        store.forcedOffline = true
        #expect(await model.undo(confirmation) == nil)
        #expect(store.items.map(\.type) == ["entry.update", "entry.confirm", "entry.confirm", "page.review"])
        #expect(store.items.first?.payload["fields"] == .object(["tach": .number(1234.5)]))
        #expect(store.items.last?.payload["status"] == .string("unreviewed"))
        #expect(model.queue.map(\.id) == [pageId], "undone offline: the page is back in the queue at once")
    }

    @Test func aBatchGetsIdsThatSortInTheOrderItWasMade() {
        let ms = (0..<20).map { i in Mutation(type: "entry.confirm", aircraftId: aircraftId, payload: ["entryId": .value(.string("e\(i)"))], base: nil) }
        let at = Date(timeIntervalSince1970: 1_900_000_000)
        let first = BooksModel.inOrder(ms, now: at), second = BooksModel.inOrder(ms, now: at)
        let ids = (first + second).map(\.id)
        #expect(ids == ids.sorted(), "same millisecond, still in order, across batches too")
        #expect(Set(ids).count == ids.count)
        #expect(ids.allSatisfy { UUID(uuidString: $0) != nil && $0 == $0.lowercased() && Array($0)[14] == "7" })
    }

    @Test func reviewWritesAreLabelledAndTargetedForWaitingToUpload() {
        let m = Mutation(type: "entry.delete", aircraftId: aircraftId, payload: ["entryId": .value(.string(e1))], base: "b")
        #expect(BooksModel.label(m.type) == "Delete a logbook entry")
        #expect(BooksModel.target(m)?.table == "log_entry")
        #expect(BooksModel.target(m)?.id == e1)
        #expect((try? BooksModel.payload(m))?["entryId"] as? String == e1)
    }
}
