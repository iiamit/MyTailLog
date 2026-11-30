import XCTest
@testable import MyTailLog

/// The hangar rules, held to the same cases as core's HangarTest.kt and HangarApiTest.kt.
final class HangarTests: XCTestCase {
    func testTailsAreUpperCasedAndUsMarksGetTheirN() {
        XCTAssertEqual(HangarRules.normalizeTail(" 734dm "), "N734DM")
        XCTAssertEqual(HangarRules.normalizeTail("n734dm"), "N734DM")
        XCTAssertEqual(HangarRules.normalizeTail("N 734 DM"), "N734DM")
        XCTAssertEqual(HangarRules.normalizeTail("c-gabc"), "C-GABC")
        XCTAssertEqual(HangarRules.normalizeTail("   "), "")
    }

    func testLookupNeedsAPlausibleMark() {
        XCTAssertTrue(HangarRules.isLookupTail("N734DM"))
        XCTAssertTrue(HangarRules.isLookupTail("C-GABC"))
        XCTAssertFalse(HangarRules.isLookupTail("N"))
        XCTAssertFalse(HangarRules.isLookupTail("-ABC"))
        XCTAssertFalse(HangarRules.isLookupTail("N734DM!"))
        XCTAssertFalse(HangarRules.isLookupTail("N12345678901"))
    }

    func testAnnualDateUsesTheEndOfTheMonthWithoutADay() {
        let today = "2026-11-29"
        XCTAssertEqual(HangarRules.annualDate(year: 2026, month: 3, day: 14, today: today), "2026-03-14")
        XCTAssertEqual(HangarRules.annualDate(year: 2026, month: 2, day: nil, today: today), "2026-02-28")
        XCTAssertEqual(HangarRules.annualDate(year: 2024, month: 2, day: nil, today: today), "2024-02-29")
        XCTAssertEqual(HangarRules.annualDate(year: 2026, month: 11, day: nil, today: today), "2026-11-29")
    }

    func testAnnualDateRefusesFutureAndImpossibleDates() {
        let today = "2026-11-29"
        XCTAssertNil(HangarRules.annualDate(year: 2026, month: 11, day: 30, today: today))
        XCTAssertNil(HangarRules.annualDate(year: 2026, month: 12, day: nil, today: today))
        XCTAssertNil(HangarRules.annualDate(year: 2027, month: 1, day: 1, today: today))
        XCTAssertNil(HangarRules.annualDate(year: 2026, month: 4, day: 31, today: today))
        XCTAssertNil(HangarRules.annualDate(year: 2026, month: 13, day: nil, today: today))
        XCTAssertNil(HangarRules.annualDate(year: 1899, month: 6, day: nil, today: today))
    }

    func testHeardAboutMatchesTheWebsAnswers() {
        XCTAssertEqual(HangarRules.heardAbout.map(\.key),
                       ["reddit", "facebook_group", "forum", "type_club", "search", "app_store", "friend_or_mechanic", "myflightbook", "other"])
    }

    func testHangarOrderPutsOwnAircraftFirstAndTheDemoLast() {
        let list = [
            AircraftAccess(id: "d", tailNumber: "N734DM", isDemo: true, role: .viewer),
            AircraftAccess(id: "v", tailNumber: "N100AA", isDemo: false, role: .viewer),
            AircraftAccess(id: "o2", tailNumber: "N9OWN", isDemo: false, role: .owner),
            AircraftAccess(id: "e", tailNumber: "N200BB", isDemo: false, role: .editor),
            AircraftAccess(id: "o1", tailNumber: "N1OWN", isDemo: false, role: .owner),
        ]
        XCTAssertEqual(HangarRules.order(list).map(\.id), ["o1", "o2", "e", "v", "d"])
        XCTAssertTrue(HangarRules.needsHangar(aircraft: [list[0]], loaded: true))
        XCTAssertFalse(HangarRules.needsHangar(aircraft: [list[0]], loaded: false))
        XCTAssertFalse(HangarRules.needsHangar(aircraft: list, loaded: true))
    }

    func testEnrollSendsTheFormFieldsAndWhatWasTypedWins() {
        let record = RegistryRecord(tailNumber: "N734DM", make: "CESSNA", model: "172N", serialNumber: "17269841", year: 1978)
        let body = HangarAPI.enrollBody(id: "c1", tail: "N734DM", record: record, manual: nil)
        XCTAssertEqual(body["id"] as? String, "c1")
        XCTAssertEqual(body["tail_number"] as? String, "N734DM")
        XCTAssertEqual(body["make"] as? String, "CESSNA")
        XCTAssertEqual(body["year"] as? Int, 1978)
        let manual = HangarAPI.enrollBody(id: "c2", tail: "N12345", record: nil, manual: ManualDetails(make: "Piper", model: " "))
        XCTAssertEqual(Set(manual.keys), ["id", "tail_number", "make"])
    }

    func testRegistryReplyDecodes() throws {
        struct Reply: Decodable { let record: RegistryRecord? }
        let json = #"{"ok":true,"record":{"tailNumber":"N734DM","make":"CESSNA","model":"172N","serialNumber":"17269841","year":1978,"engineMake":"LYCOMING","engineModel":"O-320-H2AD","registrantName":"DANA MORGAN","status":"V","modeSCodeHex":"A9C1B2"}}"#
        let r = try XCTUnwrap(JSONDecoder().decode(Reply.self, from: Data(json.utf8)).record)
        XCTAssertEqual(r.aircraftLine, "1978 CESSNA 172N")
        XCTAssertEqual(r.engineLine, "LYCOMING O-320-H2AD")
    }

    func testAddSheetFollowsC6() {
        XCTAssertEqual(addSheetActions(canEdit: true), [.flight, .oil, .scan, .squawk, .document, .writeEntry])
        XCTAssertEqual(addSheetActions(canEdit: false), [.squawk])
        XCTAssertEqual(writeEntryURL(apiURL: URL(string: "https://mytaillog.com")!, aircraftId: "a1").absoluteString,
                       "https://mytaillog.com/aircraft/a1/entries/new")
    }

    // Owner decision 8: GET /api/hangar/summary and the Hangar's status order (core HangarApiTest's cases).
    func testSummaryDecodesAndAnUnknownLevelIsNeverFine() throws {
        let json = #"{"asOf":"2026-11-29T15:00:00.000Z","aircraft":[{"id":"a1","level":"overdue","verdict":"2 items are overdue.","oldestOverdue":"Transponder check","counts":{"overdue":2,"dueSoon":0}},{"id":"a2","level":"due_soon"},{"id":"a3","level":"something_new"},{"id":"a4"}],"limit":200,"truncated":false}"#
        let s = try JSONDecoder().decode(HangarSummary.self, from: Data(json.utf8))
        XCTAssertEqual(s.asOf, "2026-11-29T15:00:00.000Z")
        XCTAssertEqual(s.row("a1")?.worst, .overdue)
        XCTAssertEqual(s.row("a1")?.oldestOverdue, "Transponder check")
        XCTAssertEqual(s.row("a2")?.worst, .dueSoon)
        XCTAssertEqual(s.row("a3")?.worst, .unknown)
        XCTAssertEqual(s.row("a4")?.worst, .unknown)
        XCTAssertEqual(s.status("missing").worst, .unknown)
        XCTAssertFalse(s.stale)
        XCTAssertEqual(HangarLevel.unknown.word, "No status yet")
        XCTAssertEqual(HangarLevel.ok.mark, .current)
    }

    func testStatusOrderSortsWorstFirstThenByTail() {
        func a(_ id: String, _ tail: String, _ role: AircraftRole = .owner, demo: Bool = false) -> AircraftAccess {
            AircraftAccess(id: id, tailNumber: tail, isDemo: demo, role: role)
        }
        let list = [a("d", "N734DM", .viewer, demo: true), a("ok", "N100OK"), a("none", "N050NA"), a("soon2", "N300DS", .viewer),
                    a("od", "N900OD", .editor), a("soon1", "N200DS"), a("unk", "N010UN")]
        let summary = HangarSummary(asOf: "t", aircraft: [
            HangarStatusRow(id: "d", level: "overdue"), HangarStatusRow(id: "ok", level: "ok"), HangarStatusRow(id: "soon2", level: "due_soon"),
            HangarStatusRow(id: "od", level: "overdue"), HangarStatusRow(id: "soon1", level: "due_soon"), HangarStatusRow(id: "unk", level: "unknown"),
        ])
        XCTAssertEqual(HangarRules.statusOrder(list, summary: summary).map(\.id), ["od", "soon1", "soon2", "ok", "unk", "none", "d"])
        XCTAssertEqual(HangarRules.statusOrder(list, summary: nil), HangarRules.order(list))
    }

    func testTheKeptSummaryIsUsedOnlyWhenTheServerCantBeReached() async throws {
        var kept: Data?
        let fresh = HangarSummary(asOf: "2026-11-29T15:00:00Z", aircraft: [HangarStatusRow(id: "a1", level: "overdue", verdict: "Overdue.")])
        func read(_ fetch: () async throws -> HangarSummary?) async -> HangarSummary? {
            await HangarAPI.keptSummary(fetch: fetch, load: { kept }, save: { kept = $0 })
        }
        let online = await read { fresh }
        XCTAssertEqual(online, fresh)
        XCTAssertNotNil(kept)
        let unreachable = await read { throw URLError(.notConnectedToInternet) }
        let offline = try XCTUnwrap(unreachable)
        XCTAssertTrue(offline.stale)
        XCTAssertEqual(offline.aircraft, fresh.aircraft)
        let outage = await read { throw HangarAPI.HTTPError(status: 503) }
        XCTAssertEqual(outage?.stale, true)
        // A refusal (signed out, a server without the endpoint) gives no summary rather than an old one as current.
        let refused = await read { throw HangarAPI.HTTPError(status: 401) }
        XCTAssertNil(refused)
        let missing = await read { throw HangarAPI.HTTPError(status: 404) }
        XCTAssertNil(missing)
        // The stale flag never reaches the kept copy.
        let reread = try JSONDecoder().decode(HangarSummary.self, from: try XCTUnwrap(kept))
        XCTAssertFalse(reread.stale)
    }

    func testAsOfReadsInThePhonesZone() {
        XCTAssertEqual(HangarRules.asOfText("2026-11-29T15:05:00.000Z", zone: TimeZone(identifier: "America/New_York")!), "Nov 29, 10:05 AM")
        XCTAssertEqual(HangarRules.asOfText("not a time"), "not a time")
    }
}
