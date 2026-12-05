#if DEBUG
import SwiftUI
import PDFKit

/// Deterministic simulator coverage of real owner screens, without changing a user's records or calling a service.
struct OwnerWorkspaceUITestScreen: View {
    let mode: String
    @State private var selectedMode: String?
    @State private var tabs = TabModel()
    private let recs: Recs
    @Environment(\.horizontalSizeClass) private var sizeClass

    init(mode: String) {
        self.mode = mode
        _selectedMode = State(initialValue: mode == "home" ? nil : mode)
        let base = URL(string: "https://owner-workspace.test")!
        let offline = OfflineStore(userId: "owner-workspace-ui", apiURL: base, root: FileManager.default.temporaryDirectory.appending(path: "Application Support", directoryHint: .isDirectory))
        offline.forcedOffline = false
        if mode == "home" || mode.hasPrefix("form337") {
            OwnerWorkspaceFixtureProtocol.resetForm337()
            offline.applyServerRow("document", json: #"{"id":"form337-source","aircraft_id":"00000000-0000-4000-8000-000000000001","type":"form_337","title":"Vacuum system alteration","file_name":"sample-337.pdf","mime_type":"application/pdf"}"#)
            let file = offline.docURL("form337-source", fileName: "sample-337.pdf")
            try? FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
            let renderer = UIGraphicsPDFRenderer(bounds: CGRect(x: 0, y: 0, width: 612, height: 792))
            let data = renderer.pdfData { context in
                for page in 1...2 {
                    context.beginPage()
                    ("SAMPLE FAA FORM 337 — Page \(page)\nN123AB · Airframe\nInstalled vacuum pump, 2008-11-28\nDemonstration document only." as NSString).draw(in: CGRect(x: 40, y: 60, width: 532, height: 650), withAttributes: [.font: UIFont.systemFont(ofSize: 20)])
                }
            }
            try? data.write(to: file)
        }
        if mode == "squawk-photo" {
            offline.applyServerRow("squawk", json: #"{"id":"remote-squawk","aircraft_id":"00000000-0000-4000-8000-000000000001","description":"Inspect fuel line","severity":"medium","status":"open"}"#)
            offline.applyServerRow("squawk_photo", json: #"{"id":"remote-photo","aircraft_id":"00000000-0000-4000-8000-000000000001","squawk_id":"remote-squawk"}"#)
            try? FileManager.default.removeItem(at: offline.squawkPhotoURL("remote-photo.jpg"))
        }
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [OwnerWorkspaceFixtureProtocol.self]
        recs = Recs(offline: offline, api: RecordsAPI(apiURL: base, token: { mode == "form337-stale" ? "ui-fixture-stale" : "ui-fixture" }, http: URLSession(configuration: config)),
                    aircraft: AircraftAccess(id: "00000000-0000-4000-8000-000000000001", tailNumber: "N123AB", isDemo: false, role: mode.hasSuffix("viewer") ? .viewer : .owner), status: nil)
        let tabModel = TabModel()
        tabModel.canSearch = true
        _tabs = State(initialValue: tabModel)
    }

    private var route: RecRoute {
        switch selectedMode {
        case "squawk-photo": .squawk("remote-squawk")
        case "annual": .annualPacket
        case "engine": .engineHistory
        case "expenses", "viewer": .expenses
        default: .documentInbox
        }
    }

    var body: some View {
        GeometryReader { window in
            let tablet = window.size.width >= 700 && window.size.height >= 500
            VStack(spacing: 0) {
                Text("Sample records · UI test").dFont(.caption).foregroundStyle(Tokens.Colors.ink3).padding(8).frame(maxWidth: .infinity).background(Tokens.Colors.leaf)
                if mode == "home", selectedMode != nil {
                    Button("Test home") { selectedMode = nil }
                }
                if mode == "header-safe-area" {
                    PhoneHeader()
                        .environment(\.duoCoverTrailingInset, 74)
                        .frame(width: 466)
                        .overlay(alignment: .topTrailing) {
                            Color.clear.frame(width: 74, height: 60)
                                .accessibilityElement().accessibilityLabel("Reserved system corner")
                                .allowsHitTesting(false)
                        }
                } else if selectedMode?.hasPrefix("form337") == true {
                    DocumentAnalysisSheet(recs: recs, document: Rec(row: ["id": .string("form337-source"), "title": .string("Vacuum system alteration")]))
                } else if selectedMode != nil {
                    RecordScreen(recs: recs, route: route)
                        .id(selectedMode)
                        .environment(\.recNav, RecNav(tablet: tablet))
                        .padding(tablet ? Tokens.Space.s4 : 0)
                } else {
                    ForEach(["annual", "inbox", "engine", "expenses"], id: \.self) { screen in
                        Button("Open \(screen)") { selectedMode = screen }
                    }
                }
            }
            .background(Section.aircraft.board)
        }
        .environment(tabs)
        .environment(recs as Recs?)
        .environment(\.aircraftLine, AircraftLine(tail: "N123AB", lastSync: .now))
    }
}

final class OwnerWorkspaceFixtureProtocol: URLProtocol {
    private static let formLock = NSLock()
    nonisolated(unsafe) private static var formAccepted = false
    nonisolated(unsafe) private static var formReads = 0
    static func resetForm337() { formLock.withLock { formAccepted = false; formReads = 0 } }
    override class func canInit(with request: URLRequest) -> Bool { request.url?.host == "owner-workspace.test" }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        let path = request.url?.path ?? ""
        if path.hasSuffix("/squawk-photos/remote-photo") {
            let authorized = request.value(forHTTPHeaderField: "Authorization") == "Bearer ui-fixture"
            let response = HTTPURLResponse(url: request.url!, statusCode: authorized ? 200 : 401, httpVersion: nil, headerFields: ["Content-Type": "image/png"])!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            if authorized { client?.urlProtocol(self, didLoad: Data(base64Encoded: "iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAUElEQVR4nO3PMQ0AAAgDsElHIo5AAhdfkxpoUvNqOq8iICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIHBZinVxhxrvnGcAAAAASUVORK5CYII=")!) }
            client?.urlProtocolDidFinishLoading(self)
            return
        }
        let body: String
        var status = 200
        let stale = request.value(forHTTPHeaderField: "Authorization")?.contains("ui-fixture-stale") == true
        if path.hasSuffix("analysis/review") && stale {
            var data = request.httpBody ?? Data()
            if data.isEmpty, let stream = request.httpBodyStream {
                stream.open(); defer { stream.close() }
                var buffer = [UInt8](repeating: 0, count: 1024)
                while stream.hasBytesAvailable { let count = stream.read(&buffer, maxLength: buffer.count); if count <= 0 { break }; data.append(buffer, count: count) }
            }
            let sent = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
            let revision = sent?["revision"] as? Int ?? -1
            body = "{\"error\":\"Review changed; reload it (revision \(revision))\"}"
            status = 409
        } else if path.hasSuffix("analysis/review") {
            Self.formLock.withLock { Self.formAccepted = true }
            body = "{}"
        } else if path.hasSuffix("analysis") {
            let revision = Self.formLock.withLock { Self.formReads += 1; return stale && Self.formReads > 1 ? 5 : 4 }
            let reviewed = Self.formLock.withLock { Self.formAccepted }
            let reviews = reviewed ? #""finding-1":{"decision":"accept"}"# : ""
            let events = reviewed ? #"{"id":"event-1","kind":"equipment_install","title":"Vacuum pump installation","event_date":"2008-11-28"}"# : ""
            body = """
                {"canEdit":true,"analysis":{"id":"analysis-1","revision":\(revision),"state":"ready","source_document_ids":["form337-source"],"reviewed_findings":{\(reviews)},"result":{"forms":[{"id":"form-1","pages":[1,2],"tail_number":"N123AB","aircraft_serial":"1234","unit":"Airframe","work_type":"alteration","completion_date":"2008-11-28","approval_date":"2008-11-29","approval_status":"approved","summary":"Vacuum system alteration with replacement pump.","findings":[{"id":"finding-1","kind":"installation","name":"Vacuum pump installation","make":"Rapco","model":"211CC","part_number":"211CC","serial_number":"26142","date":"2008-11-28","evidence":[{"page":2,"quote":"Installed vacuum pump."}],"references":["STC reference — verify against original"],"confidence":0.9}],"warnings":["Historical installation does not establish current equipment."]}],"warnings":[]}},"events":[\(events)]}
                """
        } else if path.hasSuffix("annual-packet") {
            body = #"{"tail":"N123AB","generatedAt":"2026-11-25T12:00:00Z","cutoff":"2026-11-25","summary":{},"warnings":["Two extracted entries still need verification."],"evidence":[{"id":"00000000-0000-4000-8000-000000000002","kind":"page","label":"Airframe p. 53 — annual inspection","available":true},{"id":"00000000-0000-4000-8000-000000000003","kind":"document","label":"Equipment list — missing original","available":false}]}"#
        } else if path.hasSuffix("engine-history") {
            body = #"{"components":[{"id":"engine-1","name":"Lycoming O-360","category":"engine","position":"single","updated_at":"2026-11-25T12:00:00Z"}],"events":[{"id":"overhaul-1","component_id":"engine-1","event_date":"2024-02-12","kind":"overhaul","notes":"Overhaul documented in engine book","updated_at":"2026-11-25T12:00:00Z"}],"groups":[{"componentId":"engine-1","name":"Lycoming O-360","position":"single","start":"2024-02-12","end":null,"segmentId":"engine-1:2024-02-12","compression":[{"entryId":"entry-1","pageId":null,"date":"2025-03-18","confirmed":true,"readings":[{"cylinder":1,"psi":76,"reference":80},{"cylinder":2,"psi":74,"reference":80},{"cylinder":3,"psi":77,"reference":80},{"cylinder":4,"psi":75,"reference":80}],"source":"Annual compression test"},{"entryId":"entry-2","pageId":null,"date":"2026-03-18","confirmed":true,"readings":[{"cylinder":1,"psi":75,"reference":80},{"cylinder":2,"psi":76,"reference":80}],"source":"Annual compression test"}],"oilChanges":[{"entryId":"entry-3","date":"2026-09-29","confirmed":true}],"oilIntervals":[],"samples":[{"id":"sample-1","sample_date":"2026-09-29","lab":"Blackstone","elements_ppm":{"Fe":12,"Cu":3,"Al":4},"lab_comments":"Compare with the prior sample from this engine."}],"additions":[{"id":"oil-1","added_date":"2026-10-08","quarts":1,"notes":"Phillips XC 20W-50"}]}],"unassigned":{"compression":[],"oilChanges":[],"samples":[],"additions":[]},"needsReview":[],"canEdit":true}"#
        } else if path.hasSuffix("expenses") {
            body = #"{"expenses":[{"id":"cost-1","date":"2026-09-29","currency":"USD","amount_minor":23545,"category":"maintenance","cost_type":"variable","basis":"actual","vendor":"Airport maintenance","payer":"Owner","notes":"Oil and filter service","updated_at":"2026-11-25T12:00:00Z"},{"id":"cost-2","date":"2026-11-01","currency":"USD","amount_minor":7500,"category":"maintenance","cost_type":"variable","basis":"reserve","notes":"Engine reserve","updated_at":"2026-11-25T12:00:00Z"}],"totals":[{"currency":"USD","actual_minor":23545,"reserve_minor":7500}],"canManage":true}"#
        } else if path.hasSuffix("inbox") {
            body = #"{"items":[{"id":"inbox-1","file_name":"Oil and filter invoice.pdf","mime_type":"application/pdf","kind":"invoice","state":"review","size_bytes":12000,"updated_at":"2026-11-25T12:00:00Z","proposal":{"date":"2026-09-29","currency":"USD","amount_minor":23545,"category":"maintenance","vendor":"Airport maintenance","notes":"Oil and filter service"},"rendered_pages":[]},{"id":"inbox-2","file_name":"Engine annual pages.pdf","mime_type":"application/pdf","kind":"logbook","state":"uploaded","size_bytes":24000,"updated_at":"2026-11-25T12:00:00Z","proposal":{},"rendered_pages":[]}],"logbooks":[{"id":"book-1","type":"engine"}],"canEdit":true}"#
        } else { body = "{}" }
        let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}
#endif
