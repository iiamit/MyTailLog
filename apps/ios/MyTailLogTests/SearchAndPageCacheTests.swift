import Foundation
import Testing
@testable import MyTailLog

/// NAT-08 and NAT-09 over the real KMP core, with no network: offline search, Ask's citations and allowance against a
/// stub, and the page-image cache's LRU, pinning and airplane-mode restart.
/// A value the stubs and clocks below change from main-actor closures.
@MainActor private final class Box<T> {
    var value: T
    init(_ value: T) { self.value = value }
}

/// The same for the page cache's clock and pinned set, which the cache actor reads off the main actor.
private final class Shared<T>: @unchecked Sendable {
    private let lock = NSLock()
    private var stored: T
    init(_ value: T) { stored = value }
    var value: T {
        get { lock.withLock { stored } }
        set { lock.withLock { stored = newValue } }
    }
}

/// Answers AskClient's requests locally, as the web's Ask route would, so its wire decoding is exercised.
private final class AskRouteStub: URLProtocol {
    struct Reply { let status: Int; let body: String }
    nonisolated(unsafe) static var reply = Reply(status: 200, body: "{}")
    nonisolated(unsafe) static var seen: [URLRequest] = []

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        Self.seen.append(request)
        let r = Self.reply
        let response = HTTPURLResponse(url: request.url!, statusCode: r.status, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(r.body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}

    static func client() -> AskClient {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [AskRouteStub.self]
        return AskClient(apiURL: URL(string: "https://example.invalid")!, http: URLSession(configuration: config), token: { "tok" })
    }
}

@MainActor
@Suite(.serialized)
struct SearchAndPageCacheTests {
    private func tempRoot() -> URL {
        FileManager.default.temporaryDirectory.appending(path: "nat-\(UUID().uuidString)", directoryHint: .isDirectory)
    }

    private func store(_ root: URL) -> OfflineStore {
        let s = OfflineStore(userId: "u1", apiURL: URL(string: "https://example.invalid")!, root: root)
        s.forcedOffline = true
        return s
    }

    @Test func offlineSearchFindsAnEntryByAWord() throws {
        let root = tempRoot()
        defer { UserDefaults.standard.removeObject(forKey: "MTLForceOffline"); try? FileManager.default.removeItem(at: root) }
        let s = store(root)
        s.applyServerRow("log_entry", json: #"{"id":"e1","aircraft_id":"a1","logbook_id":"lb","page_id":"p13","entry_date":"2005-09-14","description":"Engine overhauled to new limits. 0 SMOH.","owner_confirmed":true,"trust":"confirmed"}"#)
        s.applyServerRow("log_entry", json: #"{"id":"e2","aircraft_id":"a1","logbook_id":"lb","page_id":"p20","entry_date":"2024-03-02","description":"Annual inspection completed.","owner_confirmed":false,"trust":"ai_read"}"#)
        let hits = s.search(aircraftId: "a1", text: "overhauled")
        #expect(hits.map(\.id) == ["e1"])
        #expect(hits.first?.title == "Engine overhauled to new limits")
        #expect(hits.first?.pageId == "p13")
        #expect(s.search(aircraftId: "a1", text: "annual").first?.trust == "ai_read")
        #expect(s.search(aircraftId: "a2", text: "overhauled").isEmpty)
        #expect(s.looksLikeQuestion("When was the engine overhauled"))
        #expect(!s.looksLikeQuestion("magneto"))
        // The index lives in mirror.db: it is still there after a relaunch.
        s.close()
        let again = store(root)
        #expect(again.search(aircraftId: "a1", text: "SMOH").map(\.id) == ["e1"])
        again.close()
    }

    @Test func askShowsCitationsAndTheAllowanceGoesDown() async {
        let left = Box(12)
        let model = SearchAskModel(
            search: { _, _ in [] }, isQuestion: { $0.hasSuffix("?") },
            ask: { _, _ in
                left.value -= 1
                return AskAnswer(answer: "On Sep 14, 2005.", citations: [AskCitation(id: "e1", date: "2005-09-14", label: "Engine", snippet: "Engine overhauled.", pageId: "p13")],
                                 allowance: AskAllowance(used: 30 - left.value, cap: 30, left: left.value))
            },
            allowance: { _ in AskAllowance(used: 30 - left.value, cap: 30, left: left.value) })
        model.show("a1")
        await model.opened(online: true)
        #expect(model.allowance?.left == 12)
        model.type("When was the engine overhauled?")
        #expect(model.readsAsQuestion)
        await model.ask()
        #expect(model.answer?.citations.map(\.pageId) == ["p13"])
        #expect(model.allowance?.left == 11)
        #expect(model.recent == ["When was the engine overhauled?"])
        // Another aircraft clears the conversation.
        model.show("a2")
        #expect(model.answer == nil && model.allowance == nil)
        // A citation opens its entry, and with it the page.
        #expect(searchLanding(kind: "entry", id: "e1", tablet: false) == Landing(section: .books, then: .push(BooksRoute.entry("e1"))))
        #expect(searchLanding(kind: "squawk", id: "s1", tablet: false) == Landing(section: .maint, then: .push(RecRoute.squawk("s1"))))
    }

    @Test func anotherAccountGetsItsOwnSearchAndNoRecentQuestions() async throws {
        let rootA = tempRoot(), rootB = tempRoot()
        defer {
            UserDefaults.standard.removeObject(forKey: "MTLForceOffline")
            try? FileManager.default.removeItem(at: rootA); try? FileManager.default.removeItem(at: rootB)
        }
        let stubAsk: SearchAskModel.Ask = { _, _ in AskAnswer(answer: "From A's logbooks.") }
        let noAllowance: SearchAskModel.Allowance = { _ in nil }
        func live(_ s: OfflineStore) -> SearchAskModel { SearchAskModel.live(s, ask: stubAsk, allowance: noAllowance) }
        let a = OfflineStore(userId: "ua", apiURL: URL(string: "https://example.invalid")!, root: rootA)
        a.forcedOffline = true
        a.applyServerRow("log_entry", json: #"{"id":"ea","aircraft_id":"a1","logbook_id":"lb","entry_date":"2005-09-14","description":"Engine overhauled.","owner_confirmed":true,"trust":"confirmed"}"#)
        let first = SearchAskModel.forUser("ua", existing: nil, make: { live(a) })
        first.show("a1")
        first.type("overhauled")
        #expect(first.hits.map(\.id) == ["ea"])
        await first.ask("When was the engine overhauled?")
        #expect(first.recent == ["When was the engine overhauled?"])
        // The same user keeps the model; sign-out closes A's store and B signs in on the same phone.
        let same = SearchAskModel.forUser("ua", existing: first, make: { live(a) })
        #expect(same === first)
        a.close()
        let b = OfflineStore(userId: "ub", apiURL: URL(string: "https://example.invalid")!, root: rootB)
        b.forcedOffline = true
        b.applyServerRow("log_entry", json: #"{"id":"eb","aircraft_id":"a1","logbook_id":"lb","entry_date":"2024-03-02","description":"Magneto timed.","owner_confirmed":true,"trust":"confirmed"}"#)
        let next = SearchAskModel.forUser("ub", existing: first, make: { live(b) })
        #expect(next !== first)
        #expect(next.userId == "ub")
        #expect(next.recent.isEmpty)
        next.show("a1")
        next.type("magneto")
        #expect(next.hits.map(\.id) == ["eb"])
        next.type("overhauled")
        #expect(next.hits.isEmpty)
        b.close()
    }

    @Test func theCapIsSaidInWordsWithWhatIsLeft() async {
        let model = SearchAskModel(
            search: { _, _ in [] }, isQuestion: { _ in true },
            ask: { _, _ in throw AskRefusal(status: 429, message: "30 of 30 questions asked in the last 24 hours. Search still works.", allowance: AskAllowance(used: 30, cap: 30, left: 0)) },
            allowance: { _ in nil })
        model.show("a1")
        model.type("Last annual?")
        await model.ask()
        #expect(model.error == "30 of 30 questions asked in the last 24 hours. Search still works.")
        #expect(model.allowance?.left == 0)
        #expect(!model.asking)
    }

    @Test func aCitedPageOpensOfflineAfterARestart() async throws {
        let root = tempRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let clock = Shared(Date(timeIntervalSince1970: 1_000_000))
        let page = Data(repeating: 1, count: 400)
        let first = PageImageCache(root: root, ceiling: { 1_000 }, pinned: { ["cited"] }, now: { clock.value })
        await first.store("cited", thumb: false, version: "2026-11-01T10:00:00Z", data: page)
        for i in 1...5 {
            clock.value += 10
            await first.store("seen\(i)", thumb: false, version: "2026-11-01T10:00:00Z", data: Data(repeating: 2, count: 400))
        }
        // Reopened with no signal: the cited page is on the phone; the oldest viewed others went over the ceiling.
        let reopened = PageImageCache(root: root, ceiling: { 1_000 }, pinned: { ["cited"] }, now: { clock.value })
        #expect(await reopened.current("cited", thumb: false, version: "2026-11-01T10:00:00Z") == page)
        #expect(await !reopened.has("seen1", thumb: false, version: nil))
        #expect(await reopened.has("seen5", thumb: false, version: nil))
        #expect(await reopened.usage.pages == 1_200) // the pinned 400 plus 800 unpinned under the ceiling
    }

    @Test func overTheCeilingTheLeastRecentlyViewedPageGoesAndClearKeepsPinnedAndThumbnails() async throws {
        let root = tempRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let clock = Shared(Date(timeIntervalSince1970: 2_000_000))
        let c = PageImageCache(root: root, ceiling: { 1_000 }, pinned: { ["pinned"] }, now: { clock.value })
        await c.store("pinned", thumb: false, version: "1", data: Data(count: 400)); clock.value += 10
        await c.store("a", thumb: false, version: "1", data: Data(count: 400)); clock.value += 10
        await c.store("b", thumb: false, version: "1", data: Data(count: 400)); clock.value += 10
        _ = await c.any("a", thumb: false) // a view moves "a" ahead of "b"
        clock.value += 10
        await c.store("c", thumb: false, version: "1", data: Data(count: 400))
        #expect(await c.has("pinned", thumb: false, version: "1"))
        #expect(await c.has("a", thumb: false, version: "1"))
        #expect(await !c.has("b", thumb: false, version: "1"))
        for i in 0..<5 { await c.store("t\(i)", thumb: true, version: "1", data: Data(count: 500)) }
        #expect(await c.clearUnpinned() == 2)
        #expect(await c.usage.pages == 400)
        #expect(await c.usage.thumbs == 2_500)
        // An older version still shows offline; the current one is asked for by version.
        await c.store("p", thumb: true, version: "2026-01-01T00:00:00Z", data: Data([1]))
        #expect(await c.current("p", thumb: true, version: "2026-02-01T00:00:00Z") == nil)
        #expect(await c.any("p", thumb: true) == Data([1]))
    }

    @Test func aBackfillPassWorksOutThePinnedPagesOnce() async throws {
        let root = tempRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let lookups = Shared(0)
        let clock = Shared(Date(timeIntervalSince1970: 3_000_000))
        let c = PageImageCache(root: root, ceiling: { 1_000 }, pinned: { lookups.value += 1; return ["cited"] }, now: { clock.value })
        for id in ["cited", "a", "b", "d"] {
            await c.store(id, thumb: false, version: "1", data: Data(count: 400), trimNow: false); clock.value += 10
        }
        #expect(lookups.value == 0)
        #expect(await c.usage.pages == 1_600)
        #expect(await c.trim(pinned: ["cited"]) == ["a"]) // unpinned 1 200 over the 1 000 ceiling: the oldest goes
        #expect(lookups.value == 0, "the pass's own cited set is used")
        let kept = [await c.has("cited", thumb: false, version: "1"), await c.has("b", thumb: false, version: "1"), await c.has("d", thumb: false, version: "1")]
        #expect(kept == [true, true, true])
    }

    @Test func whenAccessToAnAircraftEndsItsCachedImagesGoAndTheBackfillSkipsWhatIsHeld() async throws {
        let root = tempRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let c = PageImageCache(root: root, ceiling: { nil }, pinned: { ["shared"] })
        for id in ["mine", "shared"] {
            await c.store(id, thumb: true, version: "1", data: Data(count: 10))
            await c.store(id, thumb: false, version: "1", data: Data(count: 40))
        }
        let mine = MirrorPageRow(id: "mine", aircraftId: "a1", version: "1")
        let fresh = MirrorPageRow(id: "fresh", aircraftId: "a1", version: "1")
        #expect(await c.backfillPlan(pages: [mine, fresh], cited: ["fresh"]) == [BackfillItem(page: fresh, thumb: true), BackfillItem(page: fresh, thumb: false)])
        // Access to aircraft a2 ended: the pull took "shared" out of the mirror, so its files go, pinned or not.
        #expect(await c.dropUnmirrored(["mine", "fresh"]) == 2)
        #expect(await !c.has("shared", thumb: true, version: nil))
        #expect(await !c.has("shared", thumb: false, version: nil))
        #expect(await c.has("mine", thumb: false, version: "1"))
        let reopened = PageImageCache(root: root, ceiling: { nil }, pinned: { [] })
        #expect(await reopened.any("shared", thumb: false) == nil, "gone after a restart too")
        #expect(await reopened.any("mine", thumb: true) == Data(count: 10))
    }

    @Test func askClientDecodesTheRoutesAnswerAllowanceAndRefusals() async throws {
        let client = AskRouteStub.client()
        AskRouteStub.seen = []
        AskRouteStub.reply = .init(status: 200, body: #"{"answer":"The annual was done on 2025-06-01.","citations":[{"id":"e1","date":"2025-06-01","label":"Airframe, page 13","snippet":"Annual inspection completed.","pageId":"p13"},{"id":"e2","date":null,"label":"Engine","snippet":"Oil changed.","pageId":null}],"allowance":{"used":19,"cap":30,"left":11,"nextFreeAt":"2026-11-30T09:00:00.000Z"}}"#)
        let answer = try await client.ask("a1", question: "  When was the last annual?  ")
        #expect(answer.answer == "The annual was done on 2025-06-01.")
        #expect(answer.citations.map(\.pageId) == ["p13", nil])
        #expect(answer.citations.first?.label == "Airframe, page 13")
        #expect(answer.allowance == AskAllowance(used: 19, cap: 30, left: 11, nextFreeAt: "2026-11-30T09:00:00.000Z"))
        let sent = try #require(AskRouteStub.seen.last)
        #expect(sent.httpMethod == "POST")
        #expect(sent.url?.path() == "/api/aircraft/a1/ask")
        #expect(sent.value(forHTTPHeaderField: "Authorization") == "Bearer tok")

        // The cap: a 429 carries the words and the allowance.
        AskRouteStub.reply = .init(status: 429, body: #"{"error":"30 of 30 questions asked in the last 24 hours. Search still works.","allowance":{"used":30,"cap":30,"left":0,"nextFreeAt":null}}"#)
        do {
            _ = try await client.ask("a1", question: "Again?")
            Issue.record("a 429 must throw")
        } catch let refusal as AskRefusal {
            #expect(refusal == AskRefusal(status: 429, message: "30 of 30 questions asked in the last 24 hours. Search still works.", allowance: AskAllowance(used: 30, cap: 30, left: 0)))
        }

        // A body that isn't the route's JSON (a gateway's 503): the generic words, no allowance.
        AskRouteStub.reply = .init(status: 503, body: "<html>Service Unavailable</html>")
        do {
            _ = try await client.ask("a1", question: "Again?")
            Issue.record("a 503 must throw")
        } catch let refusal as AskRefusal {
            #expect(refusal == AskRefusal(status: 503, message: SearchAskModel.askFailed, allowance: nil))
        }

        // GET: the allowance before asking.
        AskRouteStub.reply = .init(status: 200, body: #"{"allowance":{"used":18,"cap":30,"left":12,"nextFreeAt":null}}"#)
        #expect(try await client.allowance("a1") == AskAllowance(used: 18, cap: 30, left: 12))
        #expect(AskRouteStub.seen.last?.httpMethod == "GET")
    }
}
