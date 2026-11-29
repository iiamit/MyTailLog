import Foundation
import Testing
@testable import MyTailLog

/// NAT-10: review confirms, edits, deletes, disputes and gap answers go through the OfflineStore outbox instead of a
/// direct push. With no signal they wait on the phone, in order, each with its row's base, and the store sends them when
/// it reconnects; Undo takes back what never left the phone.
@MainActor
@Suite(.serialized)
struct ReviewOutboxTests {
    let aircraftId = "00000000-0000-4000-8000-0000000000a1"
    let book = "00000000-0000-4000-8000-0000000000b1"
    let pageId = "00000000-0000-4000-8000-0000000000c1"
    let e1 = "00000000-0000-4000-8000-0000000000d1"
    let e2 = "00000000-0000-4000-8000-0000000000d2"
    let gapId = "00000000-0000-4000-8000-0000000000e1"

    /// A store with no signal whose mirror holds one logbook, one page with two entries, and one gap (a first pull).
    private func rig() -> (root: URL, store: OfflineStore, model: BooksModel) {
        let root = FileManager.default.temporaryDirectory.appending(path: "review-\(UUID().uuidString)", directoryHint: .isDirectory)
        let store = OfflineStore(userId: "u1", apiURL: URL(string: "https://example.invalid")!, root: root)
        store.forcedOffline = true
        store.core.applyPullPageJson(json: """
        {"changes":[
          {"table":"logbook","id":"\(book)","op":"upsert","seq":1,"row":{"id":"\(book)","aircraft_id":"\(aircraftId)","type":"airframe","title":null,"updated_at":"2026-11-01T00:00:00Z"}},
          {"table":"page","id":"\(pageId)","op":"upsert","seq":2,"row":{"id":"\(pageId)","aircraft_id":"\(aircraftId)","logbook_id":"\(book)","page_sequence":1,"review_status":"unreviewed","extraction_status":"extracted","landing_date":"2019-06-11","needs_look":false,"unread_rotated_content":false,"updated_at":"2026-11-02T00:00:00Z"}},
          {"table":"log_entry","id":"\(e1)","op":"upsert","seq":3,"row":{"id":"\(e1)","aircraft_id":"\(aircraftId)","page_id":"\(pageId)","logbook_id":"\(book)","entry_date":"2019-06-11","tach":1234.5,"description":"Annual inspection","owner_confirmed":false,"trust":"ai_read","entry_index":0,"field_confidence":{"tach":0.4},"updated_at":"2026-11-03T00:00:00Z"}},
          {"table":"log_entry","id":"\(e2)","op":"upsert","seq":4,"row":{"id":"\(e2)","aircraft_id":"\(aircraftId)","page_id":"\(pageId)","logbook_id":"\(book)","entry_date":"2019-07-01","description":"Oil change","owner_confirmed":false,"trust":"ai_read","entry_index":1,"updated_at":"2026-11-04T00:00:00Z"}},
          {"table":"logbook_gap","id":"\(gapId)","op":"upsert","seq":5,"row":{"id":"\(gapId)","aircraft_id":"\(aircraftId)","logbook_id":"\(book)","from_date":"2001-01-01","to_date":"2004-12-31","status":"open","updated_at":"2026-11-05T00:00:00Z"}}
        ],"nextCursor":5,"hasMore":false}
        """)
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
