#if DEBUG
import SwiftUI

/// Item detail (M-STATUS-05) with the shipping Mark done (NAT-03) and tappable PageCite (NAT-16), on a synthetic
/// aircraft. The Logbooks transport is a local fixture and the outbox is a fresh one per launch; nothing calls a
/// service (sync has no token). "Waiting changes" shows the outbox count so the UI tests can see Save and Undo.
struct StatusItemUITestScreen: View {
    private let recs: Recs
    @State private var books: BooksModel
    private let snapshot: StatusSnapshot

    init(mode: String) {
        let base = URL(string: "https://status-fixture.test")!
        let aircraft = AircraftAccess(id: StatusFixture.aircraftId, tailNumber: "N734DM", isDemo: false, role: mode == "viewer" ? .viewer : .owner)
        let offline = OfflineStore(userId: "status-ui-\(UUID().uuidString.lowercased())", apiURL: base, root: FileManager.default.temporaryDirectory)
        recs = Recs(offline: offline, api: RecordsAPI(apiURL: base, token: { throw URLError(.userAuthenticationRequired) }), aircraft: aircraft, status: nil)
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [StatusFixtureProtocol.self]
        let api = StatusAPI(supabaseURL: base, apiKey: "fixture", apiURL: base, http: URLSession(configuration: config))
        _books = State(initialValue: BooksModel(aircraft: aircraft, api: api, token: { "fixture" }))
        snapshot = try! JSONDecoder().decode(StatusSnapshot.self, from: Data(StatusFixture.snapshot(vor: mode == "vor").utf8))
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: Tokens.Space.s3) {
                    if let item = snapshot.items.first { ItemDetail(item: item, snapshot: snapshot) }
                    Text("Waiting changes: \(recs.offline.items.count)").dFont(.small)
                }
                .padding(Tokens.Space.s4)
            }
            .background(Tokens.Colors.leaf)
        }
        .environment(recs)
        .environment(books)
    }
}

private enum StatusFixture {
    static let aircraftId = "73400000-0000-4000-a000-000000000001"
    static let logbookId = "73400000-0000-4000-a000-000000000002"
    static let pageId = "73400000-0000-4000-a000-000000000003"
    static let entryId = "73400000-0000-4000-a000-000000000004"

    static func snapshot(vor: Bool) -> String {
        let item = vor
            ? #"{"key":"mx:73400000-0000-4000-a000-0000000000a2","source":"maintenance","kind":"vor","label":"VOR check (91.171)","rule":"91.171 · every 30 days","line":"avionics","advisory":false,"ifrOnly":true,"status":"overdue","calendar":{"dueDate":"2026-10-31","daysLeft":-18,"calendarMonthRule":false},"hours":null,"first":"calendar","lastDone":{"date":"2026-10-01","hours":null,"pageLabel":null,"trust":"confirmed","signer":null},"waitingEntryId":null}"#
            : #"{"key":"mx:73400000-0000-4000-a000-0000000000a1","source":"maintenance","kind":"annual","label":"Annual inspection","rule":"91.409 · every 12 months","line":"airframe","advisory":false,"ifrOnly":false,"status":"due_soon","calendar":{"dueDate":"2026-12-31","daysLeft":43,"calendarMonthRule":true},"hours":null,"first":"calendar","lastDone":{"date":"2025-12-02","hours":2050.0,"pageLabel":"Airframe p. 12","trust":"confirmed","signer":"J. Torres A&P","entryId":"\#(entryId)","pageId":"\#(pageId)"},"waitingEntryId":null}"#
        return #"{"aircraftId":"\#(aircraftId)","today":"2026-11-18","situation":"attention","verdict":{"text":"One item is due soon.","emphasis":[],"lines":[]},"meters":{"tach":{"face":2165.3,"stitched":2165.3,"asOf":"2026-11-10"}},"rate":{"hoursPerWeek":3,"basis":"trailing_90","meter":"tach"},"items":[\#(item)],"lineAhead":{"from":"2026-11-18","to":"2027-11-18","rings":[],"undated":[]},"counts":{"overdue":0,"dueSoon":1,"noRecord":0,"pagesToReview":0},"computedAt":"2026-11-18T12:00:00Z"}"#
    }
}

private final class StatusFixtureProtocol: URLProtocol {
    override class func canInit(with request: URLRequest) -> Bool { request.url?.host == "status-fixture.test" }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        let path = request.url!.path
        var body: Any = []
        var image: Data?
        if path.hasSuffix("/map") {
            body = ["today": "2026-11-18", "range": ["from": "2000-01-01", "to": "2027-01-01"], "lines": [], "stops": [], "interchanges": [], "gaps": [], "eras": [], "squawks": [], "rings": [], "visits": [], "undatedEntries": 0]
        } else if path == "/rest/v1/logbook" {
            body = [["id": StatusFixture.logbookId, "type": "airframe", "title": "Airframe"]]
        } else if path == "/rest/v1/page" {
            body = [["id": StatusFixture.pageId, "logbook_id": StatusFixture.logbookId, "page_sequence": 12, "review_status": "confirmed", "extraction_status": "extracted", "updated_at": "2026-11-18T12:00:00Z"]]
        } else if path == "/rest/v1/log_entry" {
            body = [["id": StatusFixture.entryId, "page_id": StatusFixture.pageId, "logbook_id": StatusFixture.logbookId, "entry_date": "2025-12-02", "tach": 2050.0,
                     "description": "Annual inspection completed", "owner_confirmed": true, "trust": "confirmed", "updated_at": "2026-11-18T12:00:00Z",
                     "field_boxes": ["description": ["x": 0.1, "y": 0.42, "w": 0.7, "h": 0.06]]]]
        } else if path.hasSuffix("/image") {
            image = UIGraphicsImageRenderer(size: CGSize(width: 800, height: 1100)).image { context in
                UIColor.white.setFill(); context.fill(CGRect(x: 0, y: 0, width: 800, height: 1100))
                let text = "AIRFRAME LOGBOOK\n\nDec 2, 2025\nAnnual inspection completed\nTach 2050.0\n\nSynthetic test page"
                (text as NSString).draw(in: CGRect(x: 70, y: 380, width: 660, height: 600), withAttributes: [.font: UIFont.systemFont(ofSize: 30), .foregroundColor: UIColor.black])
            }.pngData()
        }
        let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: ["Content-Type": image == nil ? "application/json" : "image/png"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: image ?? (try! JSONSerialization.data(withJSONObject: body)))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}
#endif
