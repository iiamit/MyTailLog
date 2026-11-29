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

    @Test func aCitedPageOpensOfflineAfterARestart() throws {
        let root = tempRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let clock = Box(Date(timeIntervalSince1970: 1_000_000))
        let page = Data(repeating: 1, count: 400)
        let first = PageImageCache(root: root, ceiling: { 1_000 }, pinned: { ["cited"] }, now: { clock.value })
        first.store("cited", thumb: false, version: "2026-11-01T10:00:00Z", data: page)
        for i in 1...5 {
            clock.value += 10
            first.store("seen\(i)", thumb: false, version: "2026-11-01T10:00:00Z", data: Data(repeating: 2, count: 400))
        }
        // Reopened with no signal: the cited page is on the phone; the oldest viewed others went over the ceiling.
        let reopened = PageImageCache(root: root, ceiling: { 1_000 }, pinned: { ["cited"] }, now: { clock.value })
        #expect(reopened.current("cited", thumb: false, version: "2026-11-01T10:00:00Z") == page)
        #expect(!reopened.has("seen1", thumb: false, version: nil))
        #expect(reopened.has("seen5", thumb: false, version: nil))
        #expect(reopened.usage.pages == 1_200) // the pinned 400 plus 800 unpinned under the ceiling
    }

    @Test func overTheCeilingTheLeastRecentlyViewedPageGoesAndClearKeepsPinnedAndThumbnails() throws {
        let root = tempRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let clock = Box(Date(timeIntervalSince1970: 2_000_000))
        let c = PageImageCache(root: root, ceiling: { 1_000 }, pinned: { ["pinned"] }, now: { clock.value })
        c.store("pinned", thumb: false, version: "1", data: Data(count: 400)); clock.value += 10
        c.store("a", thumb: false, version: "1", data: Data(count: 400)); clock.value += 10
        c.store("b", thumb: false, version: "1", data: Data(count: 400)); clock.value += 10
        _ = c.any("a", thumb: false) // a view moves "a" ahead of "b"
        clock.value += 10
        c.store("c", thumb: false, version: "1", data: Data(count: 400))
        #expect(c.has("pinned", thumb: false, version: "1"))
        #expect(c.has("a", thumb: false, version: "1"))
        #expect(!c.has("b", thumb: false, version: "1"))
        for i in 0..<5 { c.store("t\(i)", thumb: true, version: "1", data: Data(count: 500)) }
        #expect(c.clearUnpinned() == 2)
        #expect(c.usage.pages == 400)
        #expect(c.usage.thumbs == 2_500)
        // An older version still shows offline; the current one is asked for by version.
        c.store("p", thumb: true, version: "2026-01-01T00:00:00Z", data: Data([1]))
        #expect(c.current("p", thumb: true, version: "2026-02-01T00:00:00Z") == nil)
        #expect(c.any("p", thumb: true) == Data([1]))
    }

    @Test func aBackfillPassWorksOutThePinnedPagesOnce() throws {
        let root = tempRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let lookups = Box(0)
        let clock = Box(Date(timeIntervalSince1970: 3_000_000))
        let c = PageImageCache(root: root, ceiling: { 1_000 }, pinned: { lookups.value += 1; return ["cited"] }, now: { clock.value })
        for id in ["cited", "a", "b", "d"] {
            c.store(id, thumb: false, version: "1", data: Data(count: 400), trimNow: false); clock.value += 10
        }
        #expect(lookups.value == 0)
        #expect(c.usage.pages == 1_600)
        #expect(c.trim(pinned: ["cited"]) == ["a"]) // unpinned 1 200 over the 1 000 ceiling: the oldest goes
        #expect(lookups.value == 0, "the pass's own cited set is used")
        #expect(c.has("cited", thumb: false, version: "1") && c.has("b", thumb: false, version: "1") && c.has("d", thumb: false, version: "1"))
    }
}
