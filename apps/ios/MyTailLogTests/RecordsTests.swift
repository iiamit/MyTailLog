import Foundation
import UIKit
import Testing
@testable import MyTailLog

/// Wording and arithmetic of Maintenance, Aircraft, Documents and the flight's "what it moved" (06, 12): the same cases
/// as Android's MaintTextTest so both phones say the same thing.
struct MaintTextTests {
    let today = "2026-11-19"

    private func item(_ key: String, _ status: String, hours: DueItem.Hours? = nil, label: String? = nil) -> DueItem {
        DueItem(key: key, source: "maintenance", label: label ?? key, rule: "", line: nil, advisory: false, ifrOnly: false, status: status,
                calendar: nil, hours: hours, first: nil, lastDone: nil, waitingEntryId: nil)
    }

    @Test func adSentencesSayWhetherItRecursItsLastComplianceOrWhyNot() {
        #expect(adSentence(status: "complied", recurring: true, intervalHours: 100, intervalMonths: nil, compliedDate: "2026-07-14", compliedHours: 4168.3,
                           nextDate: nil, nextHours: 4268.3, reason: nil, tach: 4212.4)
                == "Recurring, every 100 hours. Complied Jul 14, 2026 at 4168.3; next at tach 4268.3, 55.9 h.")
        #expect(adSentence(status: "complied", recurring: false, intervalHours: nil, intervalMonths: nil, compliedDate: "2019-03-02", compliedHours: nil,
                           nextDate: nil, nextHours: nil, reason: nil, tach: 4212.4) == "One-time. Complied Mar 2, 2019.")
        #expect(adSentence(status: "not_applicable", recurring: false, intervalHours: nil, intervalMonths: nil, compliedDate: nil, compliedHours: nil,
                           nextDate: nil, nextHours: nil, reason: "a different pump part number is installed", tach: nil)
                == "Reason: a different pump part number is installed.")
        #expect(adSentence(status: "open", recurring: false, intervalHours: nil, intervalMonths: nil, compliedDate: nil, compliedHours: nil,
                           nextDate: nil, nextHours: nil, reason: nil, tach: nil) == "One-time. No compliance recorded yet.")
    }

    @Test func adStatusSettlesOneTimeAndNotApplicableAndTakesTheRestFromTheDueList() {
        #expect(adStatus("not_applicable", recurring: false, due: nil).1 == "Not applicable")
        #expect(adStatus("complied", recurring: false, due: nil).1 == "Complied")
        let soon = adStatus("complied", recurring: true, due: item("ad:1", "due_soon"))
        #expect(soon.0 == .dueSoon && soon.1 == "Due soon")
        #expect(["Not applicable", "Complied", "Current", "Overdue", "Due soon"].sorted { adRank($0) < adRank($1) }
                == ["Overdue", "Due soon", "Current", "Complied", "Not applicable"])
    }

    @Test func itemRulesAndTheEditorPreviewShowBothLimitsAndWhichComesFirst() {
        #expect(itemRule(regulatory: true, months: 12, hours: nil, calendarMonth: true) == "Required · every 12 calendar months")
        #expect(itemRule(regulatory: false, months: nil, hours: 50, calendarMonth: false) == "Advisory · every 50 hours")
        // The annual runs to the end of the month.
        #expect(nextDue(kind: "annual", lastDate: "2026-07-14", lastHours: nil, months: 12, hours: nil).date == "2027-07-31")
        #expect(nextDue(kind: "oil_change", lastDate: "2026-07-14", lastHours: nil, months: 4, hours: nil).date == "2026-11-14")
        #expect(nextDuePreview(kind: "annual", lastDate: "2026-07-14", lastHours: 4168.3, months: 12, hours: 100, meter: "tach", now: 4212.4,
                               hoursPerDay: 0.6, today: today)
                == "Next due works out to Jul 31, 2027, or tach 4268.3, the hours first, about Feb 20, 2027.")
        #expect(nextDuePreview(kind: "oil_change", lastDate: nil, lastHours: 4212.4, months: nil, hours: 50, meter: "tach", now: 4212.4,
                               hoursPerDay: nil, today: today) == "Next due works out to tach 4262.4.")
        #expect(nextDuePreview(kind: "other", lastDate: nil, lastHours: nil, months: 12, hours: nil, meter: "tach", now: nil, hoursPerDay: nil, today: today) == nil)
    }

    @Test func squawkWordsNeverRestOnColourAlone() {
        #expect(squawkMeta(severity: "medium", reportedAt: "2026-11-09T10:00:00Z", reporter: "Dana Morgan", photos: 1, today: today)
                == "Watch · 10 days ago · Dana · 1 photo")
        #expect(squawkReported(reportedAt: "2026-10-21T10:00:00Z", reporter: "Dana Morgan", photos: 2, today: today) == "Reported Oct 21 by Dana · 2 photos")
        #expect(severityWord("high") == "Ground")
        #expect(severityMark("high") == .overdue) // a slip, the word beside it
        #expect(severityWord("anything else") == "Low")
    }

    @Test func oilBurnAndWeightAndBalance() throws {
        #expect(abs(try #require(hoursPerQuart([(4100, 1), (4109.2, 1)])) - 9.2) < 1e-9)
        #expect(burnIntervals([(4100, 1), (4109, 1), (4118, 2)]) == [9, 4.5])
        #expect(hoursPerQuart([(4100, 1)]) == nil)
        #expect(abs(try #require(moment(1447.80, 39.61)) - 57_347.36) < 0.01)
        let rev = Rec(row: ["id": .string("w"), "revision_date": .string("2019-05-01")])
        let pump = Rec(row: ["id": .string("c"), "name": .string("Rapco vacuum pump"), "install_date": .string("2021-03-02"), "is_installed": .bool(true)])
        #expect(staleSince(rev, [pump]) == "Rapco vacuum pump (2021)")
    }

    @Test func aFlightListsEveryHoursItemItMovedWithBeforeAndAfter() {
        let oil = item("mx:oil", "current", hours: DueItem.Hours(meter: "tach", dueAt: 4221.9, remaining: 9.5, projectedDate: nil, projectionBasis: "rate"),
                       label: "Oil and filter")
        let moved = movedBy([oil, item("mx:annual", "current", label: "Annual inspection")], meter: "tach", before: 4212.4, after: 4214.8)
        #expect(moved.count == 1)
        #expect(abs(moved[0].before - 9.5) < 1e-9 && abs(moved[0].after - 7.1) < 1e-9 && moved[0].label == "Oil and filter")
        #expect(flightLabel(last: 4212.4, now: 4214.8) == "Flight, tach 4212.4 to 4214.8")
    }

    @Test func readsTheFederalRegisterAndTheTimeChecks() throws {
        let fr = #"{"count":1,"results":[{"title":"Airworthiness Directives; Lycoming Engines","effective_on":"2026-06-01","html_url":"https://fr/x","abstract":"We are adopting…","docket_ids":["FAA-2025-1","AD 2026-11-04"]}]}"#
        let ad = try #require(RecordsAPI.parseFoundAds(Data(fr.utf8)).first)
        #expect(ad.adNumber == "2026-11-04" && ad.effectiveOn == "2026-06-01")
        let tc = #"[{"component":"prop","entryId":"e1","pageRef":{"pageId":"p","label":"Propeller p. 12"},"written":936.5,"calculated":963.5,"result":"apart","difference":27.0,"digitSwap":true,"dismissed":false}]"#
        let check = try #require(RecordsAPI.parseTimeChecks(Data(tc.utf8)).first)
        #expect(check.pageLabel == "Propeller p. 12" && check.apart && check.digitSwap)
    }

    @Test func documentsCarryAboardAndReadings() {
        #expect(carryAboard == ["airworthiness_cert", "registration", "poh_afm", "weight_balance"])
        #expect(docMeta(mime: "application/pdf", createdAt: "2026-01-05T10:00:00Z") == "PDF · added Jan 2026")
        #expect(readingSource("myflightbook") == "from MyFlightBook")
        #expect(readingSource("api") == "from a connected app")
        #expect(editableReading("tach_photo") && !editableReading("myflightbook"))
    }
}

/// The outbox laid over the mirror (06 §1.4): what a waiting change shows before the server has it.
struct OverlayTests {
    private func waiting(_ id: String, _ type: String, _ table: String, _ row: String, _ payload: [String: AnyJSON], status: String = "pending",
                         error: String? = nil) -> OutboxItem {
        OutboxItem(id: id, aircraftId: "a", type: type, label: type, createdAt: 0, attempts: 0, nextTryAt: nil, status: status, error: error,
                   targetTable: table, targetId: row, dependsOn: nil, payload: payload)
    }

    @Test func createsAppearUpdatesSetTheirColumnsAndDeletesDisappear() {
        let server: [Row] = [["id": .string("s1"), "description": .string("Nav light"), "severity": .string("low"), "status": .string("open")],
                             ["id": .string("s2"), "description": .string("Brake"), "severity": .string("medium"), "status": .string("open")]]
        let out = overlay("squawk", rows: server, waiting: [
            waiting("m1", "squawk.create", "squawk", "s3", ["description": .string("Oil leak"), "severity": .string("high"), "reportedAt": .string("2026-11-19")]),
            waiting("m2", "squawk.resolve", "squawk", "s1", ["resolvedAt": .string("2026-11-19")]),
            waiting("m3", "squawk.delete", "squawk", "s2", [:]),
            waiting("m4", "oil.create", "oil_addition", "o1", ["quarts": .number(1)]),
        ])
        #expect(out.map(\.id) == ["s1", "s3"])
        #expect(out[0].s("status") == "resolved" && out[0].pending && out[0].s("description") == "Nav light")
        #expect(out[1].s("severity") == "high" && out[1].s("status") == "open" && out[1].pending)
    }

    @Test func aRefusedChangeIsShownOnItsRowAndNotApplied() {
        let out = overlay("squawk", rows: [["id": .string("s1"), "status": .string("open")]], waiting: [
            waiting("m1", "squawk.resolve", "squawk", "s1", [:], status: "refused", error: "You don't have edit access to N734QA."),
        ])
        #expect(out[0].s("status") == "open" && out[0].refused == "You don't have edit access to N734QA." && !out[0].pending)
    }

    @Test func aChangeWithNothingToShowMakesNoRow() {
        #expect(overlay("maintenance_item", rows: [], waiting: [waiting("m1", "mx.seedStandard", "maintenance_item", "x", [:])]).isEmpty)
    }

    @Test func rowsReadTheirValuesAsTheServerSentThem() {
        let r = Rec(row: ["year": .number(1978), "tach": .string("4212.4"), "recurring": .bool(true), "blank": .string("")])
        #expect(r.s("year") == "1978" && r.d("tach") == 4212.4 && r.b("recurring") && r.s("blank") == nil)
        #expect(payload(["a": 1, "b": nil])["b"] is NSNull)
    }

    @Test func aDocumentsFileJobDecodesWithoutPageFields() throws {
        let json = #"{"type":"insurance","title":"Policy","fileName":"policy.pdf","mimeType":"application/pdf","trackExpiry":true}"#
        let meta = try JSONDecoder().decode(FileMeta.self, from: Data(json.utf8))
        #expect(meta.type == "insurance" && meta.trackExpiry == true && meta.pageId == "" && !meta.isHandwritten)
    }
}

/// Records written on the phone with the real KMP core, offline: they show at once and a local-only delete leaves nothing.
@MainActor
@Suite(.serialized)
struct RecordStoreTests {
    let aircraft = "d5c25951-f64a-5331-9b60-9ee02b456a25"

    @Test func aSquawkWithAPhotoShowsOfflineAndDeletingItBeforeUploadLeavesNothing() throws {
        let root = FileManager.default.temporaryDirectory.appending(path: "records-\(UUID().uuidString)", directoryHint: .isDirectory)
        defer { UserDefaults.standard.removeObject(forKey: "MTLForceOffline"); try? FileManager.default.removeItem(at: root) }
        let s = OfflineStore(userId: "u1", apiURL: URL(string: "https://example.invalid")!, root: root)
        s.forcedOffline = true
        let access = AircraftAccess(id: aircraft, tailNumber: "N734QA", isDemo: false, role: .owner)
        let recs = Recs(offline: s, api: RecordsAPI(apiURL: s.apiURL, token: { "" }), aircraft: access, status: nil)

        let id = newId()
        #expect(recs.change("squawk.create", "squawk", id, "Squawk: Oil leak", ["id": id, "description": "Oil leak", "severity": "high",
                                                                                 "reportedAt": "2026-11-19T10:00:00Z"]) == id)
        addSquawkPhoto(recs, squawkId: id, jpeg: Data([0xFF, 0xD8, 0xFF, 0xD9]))
        #expect(recs.records("squawk").map(\.id) == [id])
        #expect(recs.records("squawk").first?.pending == true)
        #expect(recs.records("squawk_photo").count == 1)
        #expect(s.recordFiles.count == 1)
        // The photo's row waits on its file; the file on its squawk.
        #expect(s.items.first { $0.type == "squawkPhoto.create" }?.dependsOn == s.recordFiles.first?.id)

        recs.delete("squawk.delete", "squawk", id, "Delete squawk", ["squawkId": id])
        #expect(recs.records("squawk").isEmpty)
        #expect(s.items.isEmpty)
        #expect(s.recordFiles.isEmpty)
        s.close()
    }

    @Test func anEditOfAServerRowCarriesItsBase() throws {
        let root = FileManager.default.temporaryDirectory.appending(path: "records-\(UUID().uuidString)", directoryHint: .isDirectory)
        defer { UserDefaults.standard.removeObject(forKey: "MTLForceOffline"); try? FileManager.default.removeItem(at: root) }
        let s = OfflineStore(userId: "u1", apiURL: URL(string: "https://example.invalid")!, root: root)
        s.forcedOffline = true
        #expect(s.needsBase("squawk.resolve", ["squawkId": "x"]))
        #expect(!s.needsBase("squawk.create", ["id": "x"]))
        #expect(s.needsBase("mx.upsert", ["id": "x", "item": [:]]) && !s.needsBase("mx.upsert", ["item": [:]]))
        s.close()
    }
}

struct MeterFaceTests {
    @Test func entryDefaultsUseTheDialAcrossTwoReplacementsAndBackdatedReadings() throws {
        let meter = try JSONDecoder().decode(StatusSnapshot.Meter.self, from: Data(#"{"face":105.0,"stitched":4105.0,"asOf":"2026-11-20"}"#.utf8))
        #expect(meter.face == 105 && meter.stitched == 4105)
        let old = Rec(row: ["id": .string("old"), "reading_date": .string("2026-10-01"), "tach": .number(3990)])
        let backdated = Rec(row: ["id": .string("backdated"), "reading_date": .string("2026-09-01"), "tach": .number(3980)], pending: true)
        #expect(latestMeterReading(meter, readings: [old, backdated], meter: "tach", resets: []).value == 105)
        let reset = Rec(row: ["id": .string("reset2"), "meter": .string("tach"), "reset_date": .string("2026-11-21"), "new_value": .number(0)], pending: true)
        #expect(latestMeterReading(meter, readings: [old], meter: "tach", resets: [reset]).value == 0)
        let current = Rec(row: ["id": .string("new"), "reading_date": .string("2026-11-22"), "tach": .number(1.2)], pending: true)
        #expect(latestMeterReading(meter, readings: [old, current], meter: "tach", resets: [reset]).value == 1.2)
    }

    @Test @MainActor func transientUploadRefusalsStayRetryable() {
        for status in [401, 408, 429, 500] { #expect(!Uploader.permanentRefusal(status)) }
        for status in [403, 413, 422] { #expect(Uploader.permanentRefusal(status)) }
    }
}

private final class DocumentAnalysisStub: URLProtocol {
    nonisolated(unsafe) static var status = 200
    nonisolated(unsafe) static var photo: Data?
    nonisolated(unsafe) static var requests: [(URLRequest, Data)] = []
    override class func canInit(with request: URLRequest) -> Bool { request.url?.host == "document.test" }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        var body = request.httpBody ?? Data()
        if body.isEmpty, let stream = request.httpBodyStream {
            stream.open(); defer { stream.close() }
            var buffer = [UInt8](repeating: 0, count: 1024)
            while stream.hasBytesAvailable { let n = stream.read(&buffer, maxLength: buffer.count); if n <= 0 { break }; body.append(buffer, count: n) }
        }
        Self.requests.append((request, body))
        let response = HTTPURLResponse(url: request.url!, statusCode: Self.status, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        let answer = Self.status == 409 ? #"{"error":"Review changed; reload it"}"# : #"{"analysis":null,"canEdit":true,"events":[]}"#
        client?.urlProtocol(self, didLoad: request.url?.path.contains("/squawk-photos/") == true ? (Self.photo ?? Data(answer.utf8)) : Data(answer.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

@Suite(.serialized)
struct DocumentAnalysisTests {
    @Test @MainActor func remoteSquawkPhotoDownloadsWithAuthorizationAndRemainsAvailableOffline() async throws {
        DocumentAnalysisStub.status = 200; DocumentAnalysisStub.requests = []
        DocumentAnalysisStub.photo = UIGraphicsImageRenderer(size: CGSize(width: 2, height: 2)).pngData { context in
            UIColor.red.setFill(); context.fill(CGRect(x: 0, y: 0, width: 2, height: 2))
        }
        defer { DocumentAnalysisStub.photo = nil; UserDefaults.standard.removeObject(forKey: "MTLForceOffline") }
        let root = FileManager.default.temporaryDirectory.appending(path: "Application Support/photo-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: root) }
        let store = OfflineStore(userId: "photo-user", apiURL: URL(string: "https://document.test")!, root: root)
        defer { store.close() }
        store.forcedOffline = false
        let recs = Recs(offline: store, api: api(), aircraft: AircraftAccess(id: "aircraft", tailNumber: "N734QA", isDemo: false, role: .viewer), status: nil)
        let file = try await recs.squawkPhotoFile("remote-photo")
        #expect(UIImage(contentsOfFile: file.path(percentEncoded: false)) != nil)
        let request = try #require(DocumentAnalysisStub.requests.first?.0)
        #expect(request.url?.path == "/api/aircraft/aircraft/squawk-photos/remote-photo")
        #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer test-token")
        store.forcedOffline = true
        #expect(try await recs.squawkPhotoFile("remote-photo") == file)
        #expect(DocumentAnalysisStub.requests.count == 1)
        await #expect(throws: URLError.self) { try await recs.squawkPhotoFile("not-cached") }
        #expect(DocumentAnalysisStub.requests.count == 1)
        let document = Rec(row: ["id": .string("image-document"), "file_name": .string("scan.jpg")])
        #expect(localDoc(recs, document) == nil)
        let documentFile = store.docURL(document.id, fileName: document.s("file_name"))
        try FileManager.default.createDirectory(at: documentFile.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data(contentsOf: file).write(to: documentFile)
        #expect(localDoc(recs, document) == documentFile)
        #expect(UIImage(contentsOfFile: documentFile.path(percentEncoded: false)) != nil)
    }

    @Test @MainActor func failedOrNonImageSquawkDownloadsAreNotCachedAndCanRetry() async throws {
        DocumentAnalysisStub.requests = []; DocumentAnalysisStub.photo = nil
        defer { DocumentAnalysisStub.status = 200; UserDefaults.standard.removeObject(forKey: "MTLForceOffline") }
        let root = FileManager.default.temporaryDirectory.appending(path: "Application Support/photo-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: root) }
        let store = OfflineStore(userId: "photo-user", apiURL: URL(string: "https://document.test")!, root: root)
        defer { store.close() }
        store.forcedOffline = false
        let recs = Recs(offline: store, api: api(), aircraft: AircraftAccess(id: "aircraft", tailNumber: "N734QA", isDemo: false, role: .owner), status: nil)
        for status in [403, 404, 500, 200] {
            DocumentAnalysisStub.status = status
            do { _ = try await recs.squawkPhotoFile("failed"); Issue.record("Expected download to fail") } catch {}
            #expect(!FileManager.default.fileExists(atPath: store.squawkPhotoURL("failed.jpg").path(percentEncoded: false)))
        }
        #expect(DocumentAnalysisStub.requests.count == 4)
    }

    @Test func rereadExcludesDeletedContinuationAndAlwaysRetainsPrimary() {
        #expect(documentAnalysisSources(primary: "front", selected: ["deleted", "alive", "front", "alive"], available: ["alive"]) == ["front", "alive"])
    }

    private func api() -> RecordsAPI {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [DocumentAnalysisStub.self]
        return RecordsAPI(apiURL: URL(string: "https://document.test/")!, token: { "test-token" }, http: URLSession(configuration: config))
    }

    @Test func peopleRequestsUseHTTPSAndPreserveEmailQueryCharacters() async throws {
        DocumentAnalysisStub.status = 200; DocumentAnalysisStub.requests = []
        var api = api()
        api.supabase = (URL(string: "https://document.test/")!, "test-key")
        let email = "pilot+club&role=owner%25@example.test"
        _ = try await api.people(aircraftId: "a1")
        try await api.setPerson(aircraftId: "a1", ownerId: "owner", email: email, role: "viewer")
        try await api.removePerson(aircraftId: "a1", email: email)
        let requests = DocumentAnalysisStub.requests
        #expect(requests.map { $0.0.httpMethod } == ["GET", "POST", "DELETE"])
        #expect(requests.allSatisfy { $0.0.url?.scheme == "https" && $0.0.url?.path == "/rest/v1/aircraft_share" })
        #expect(requests.allSatisfy { $0.0.value(forHTTPHeaderField: "Authorization") == "Bearer test-token" && $0.0.value(forHTTPHeaderField: "apikey") == "test-key" })
        let queries = try requests.map { request, _ in
            let url = try #require(request.url)
            return try #require(URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems)
        }
        #expect(queries[0] == [URLQueryItem(name: "aircraft_id", value: "eq.a1"), URLQueryItem(name: "select", value: "invited_email,role"), URLQueryItem(name: "order", value: "created_at")])
        #expect(queries[1] == [URLQueryItem(name: "on_conflict", value: "aircraft_id,invited_email")])
        #expect(queries[2] == [URLQueryItem(name: "aircraft_id", value: "eq.a1"), URLQueryItem(name: "invited_email", value: "eq.\(email)")])
        let deleteURL = try #require(requests[2].0.url)
        let encoded = try #require(URLComponents(url: deleteURL, resolvingAgainstBaseURL: false)?.percentEncodedQuery)
        #expect(encoded.contains("%2B") && !encoded.contains("+"))
        let person = try #require(JSONSerialization.jsonObject(with: requests[1].1) as? [String: Any])
        #expect(person["invited_email"] as? String == email)
        #expect(person["role"] as? String == "viewer")
    }

    @Test func peopleRejectHTTPBeforeReadingCredentialsOrSendingRequests() async throws {
        DocumentAnalysisStub.requests = []
        var api = api()
        api.supabase = (URL(string: "http://document.test/")!, "test-key")
        api = RecordsAPI(apiURL: api.apiURL, token: { Issue.record("HTTP must be rejected before reading the token"); return "test-token" }, supabase: api.supabase, http: api.http)
        for operation in 0..<3 {
            do {
                switch operation {
                case 0: _ = try await api.people(aircraftId: "a1")
                case 1: try await api.setPerson(aircraftId: "a1", ownerId: "owner", email: "pilot@example.test", role: "viewer")
                default: try await api.removePerson(aircraftId: "a1", email: "pilot@example.test")
                }
                Issue.record("HTTP must be rejected")
            } catch let error as RecordsAPI.Failure {
                #expect(error.status == 0 && error.message == "People need a secure connection.")
            }
        }
        #expect(DocumentAnalysisStub.requests.isEmpty)
    }

    @Test func groupedEvidencePointsToOriginalDocumentAndLocalPage() throws {
        let finding = try JSONDecoder().decode(Row.self, from: Data(#"{"id":"f1","kind":"installation","name":"Vacuum pump","date":"2008-11-28","evidence":[{"page":3,"quote":"Installed pump"}]}"#.utf8))
        let result = try JSONDecoder().decode(Row.self, from: Data(#"{"source_pages":[{"document_id":"front","page":1},{"document_id":"front","page":2},{"document_id":"continuation","page":1}]}"#.utf8))
        let event = documentFindingEvent(finding, result: result, documentId: "front")
        #expect(event["kind"]?.text == "equipment_install")
        #expect(event["title"]?.text == "Vacuum pump")
        #expect(event["event_date"]?.text == "2008-11-28")
        let citation = try #require(event.ownerRows("citations").first)
        #expect(citation["document_id"]?.text == "continuation")
        #expect(citation["page"]?.number == 1)
        #expect(citation["quote"]?.text == "Installed pump")
        #expect(event["is_installed"] == nil && event["component_id"] == nil)
    }

    @Test func canonicalFindingRetainsServerFieldsAndUnknownDates() {
        let canonical: Row = ["id": .string("f1"), "kind": .string("reference"), "title": .string("STC reference"), "event_date": .null]
        let result: Row = ["findings": .array([.object(canonical)])]
        #expect(documentFindingEvent(["id": .string("f1"), "kind": .string("major_alteration")], result: result, documentId: "front") == canonical)
        #expect(documentFindingEvent(["id": .string("f2"), "kind": .string("reference")], result: [:], documentId: "front")["event_date"] == .null)
    }

    @Test func authenticatedReadAndReviewRetainSourceOrderAndRevision() async throws {
        DocumentAnalysisStub.status = 200; DocumentAnalysisStub.requests = []
        let api = api()
        let answer = try await api.documentAnalysis("front")
        #expect(answer.analysis == nil && answer.canEdit)
        try await api.readDocument("front", action: "start", revision: nil, documents: ["front", "continuation"])
        try await api.reviewDocument("front", revision: 7, review: ["finding_id": .string("f1"), "decision": .string("accept"), "event": .object(["kind": .string("repair"), "title": .string("Historical repair")])])
        try await api.readDocument("front", action: "cancel", revision: 7, documents: ["front", "continuation"])
        let requests = DocumentAnalysisStub.requests
        #expect(requests.map { $0.0.url?.path } == ["/api/document/front/analysis", "/api/document/front/analysis", "/api/document/front/analysis/review", "/api/document/front/analysis"])
        #expect(requests.allSatisfy { $0.0.value(forHTTPHeaderField: "Authorization") == "Bearer test-token" })
        let start = try #require(JSONSerialization.jsonObject(with: requests[1].1) as? [String: Any])
        #expect(start["action"] as? String == "start")
        #expect(start["documents"] as? [String] == ["front", "continuation"])
        #expect(start["revision"] == nil)
        let review = try #require(JSONSerialization.jsonObject(with: requests[2].1) as? [String: Any])
        #expect(review["revision"] as? Int == 7)
        #expect((review["reviews"] as? [[String: Any]])?.first?["finding_id"] as? String == "f1")
        let cancel = try #require(JSONSerialization.jsonObject(with: requests[3].1) as? [String: Any])
        #expect(cancel["action"] as? String == "cancel" && cancel["documents"] == nil)
        #expect(cancel["revision"] as? Int == 7)
    }

    @Test func explicitEquipmentEffectsPreserveVersionAndAccessoryIdentity() throws {
        let fields: Row = ["name": .string("Vacuum pump"), "part_number": .string("00123"), "category": .string("engine")]
        #expect(documentComponentLabel(fields.merging(["serial_number": .string("0007")]) { _, value in value }) == "Vacuum pump · P/N 00123 · S/N 0007")
        #expect(documentComponentEffect(componentId: "new", action: "install", fields: fields, components: []) == nil)
        let accessory = fields.merging(["component_kind": .string("accessory")]) { _, value in value }
        let effect = try #require(documentComponentEffect(componentId: "new", action: "install", fields: accessory, components: []))
        #expect(effect["component_kind"]?.text == "accessory" && effect["part_number"]?.text == "00123")
        #expect(documentComponentEffect(componentId: "new", action: "remove", fields: accessory, components: []) == nil)
        let existing: Row = ["id": .string("pump"), "updated_at": .string("2026-12-01T12:00:00Z")]
        #expect(documentComponentEffect(componentId: "pump", action: "remove", fields: [:], components: [existing])?["expected_updated_at"]?.text == "2026-12-01T12:00:00Z")
        #expect(documentComponentEffect(componentId: "pump", action: "remove", fields: [:], components: [["id": .string("pump")]]) == nil)
        #expect(documentEventSource(["source_document_id": .null, "citations": .array([.object(["document_id": .string("surviving"), "page": .number(2)])])]) == "surviving")
        #expect(documentEventSource(["source_document_id": .null, "citations": .array([])]) == nil)
    }

    @Test func staleReviewDoesNotReturnSuccess() async throws {
        DocumentAnalysisStub.status = 409; DocumentAnalysisStub.requests = []
        defer { DocumentAnalysisStub.status = 200 }
        do {
            try await api().reviewDocument("front", revision: 3, review: ["finding_id": .string("f1"), "decision": .string("dismiss")])
            Issue.record("Expected stale review refusal")
        } catch let error as RecordsAPI.Failure {
            #expect(error.status == 409 && error.message == "Review changed; reload it")
        }
    }
}
