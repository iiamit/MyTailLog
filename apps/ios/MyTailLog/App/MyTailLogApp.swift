import CoreSpotlight
import SwiftUI

@main
struct MyTailLogApp: App {
    /// Background uploads and BGTasks (05 §9).
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
    @State private var store: SessionStore
    private let statusAPI = StatusAPI.fromBundle()
    /// Settings › Appearance (M6.5): Match system, Light or Dark.
    @AppStorage(Appearance.key) private var appearance = Appearance.system.rawValue

    init() {
        #if DEBUG
        // The real app against an in-app stub backend (REL-01); before SessionStore.shared reads the Keychain.
        if let scenario = ProcessInfo.processInfo.environment["MTL_UI_TEST_ROOT"] {
            HermeticRoot.install(scenario: scenario, reset: ProcessInfo.processInfo.environment["MTL_UI_TEST_ROOT_RESET"] != nil)
        } else {
            // A later ordinary launch on the same simulator never inherits the stub's session or device copy.
            HermeticRoot.clearLeftovers()
        }
        #endif
        _store = State(initialValue: SessionStore.shared)
    }

    var body: some Scene {
        WindowGroup {
            // Light and dark follow the system (14-decisions C8) unless Settings › Appearance says otherwise (M6.5).
            Group {
                #if DEBUG
                if let mode = ProcessInfo.processInfo.environment["MTL_UI_TEST_IDENTITY"] {
                    IdentityUITestScreen(viewer: mode == "viewer")
                } else if let mode = ProcessInfo.processInfo.environment["MTL_UI_TEST_OWNER"] {
                    OwnerWorkspaceUITestScreen(mode: mode)
                } else if let mode = ProcessInfo.processInfo.environment["MTL_UI_TEST_ADD"] {
                    AddUITestScreen(viewer: mode == "viewer")
                } else if let mode = ProcessInfo.processInfo.environment["MTL_UI_TEST_STATUS"] {
                    StatusItemUITestScreen(mode: mode)
                } else if let mode = ProcessInfo.processInfo.environment["MTL_UI_TEST_SETTINGS"] {
                    SettingsUITestScreen(mode: mode)
                } else if ProcessInfo.processInfo.environment["MTL_UI_TEST_UPDATE_GATE"] != nil {
                    UpdateGateView {}
                } else if let mode = ProcessInfo.processInfo.environment["MTL_UI_TEST_HANGAR"] {
                    if mode.hasPrefix("fleet") { HangarFleetUITestScreen(stale: mode == "fleet-offline") } else { HangarUITestScreen(online: mode != "offline") }
                } else if let mode = ProcessInfo.processInfo.environment["MTL_UI_TEST_SEED"] {
                    SeedUITestScreen(viewer: mode == "viewer")
                } else if let mode = ProcessInfo.processInfo.environment["MTL_UI_TEST_SEARCH"] {
                    SearchUITestScreen(online: mode == "online")
                } else if let mode = ProcessInfo.processInfo.environment["MTL_UI_TEST_PRIMER"] {
                    PrimerUITestScreen(hasItem: mode == "item")
                } else {
                    RootView(statusAPI: statusAPI)
                }
                #else
                RootView(statusAPI: statusAPI)
                #endif
            }
                .environment(store)
                .preferredColorScheme(appearance == Appearance.light.rawValue ? .light : appearance == Appearance.dark.rawValue ? .dark : nil)
                // App links (05 §5.5: widgets, the Live Activity, Universal Links) go to the shell; email links and OAuth
                // returns (05 §8.4) to sign-in.
                .onOpenURL { url in
                    if let link = AppLinks.parse(url.absoluteString) { LinkInbox.shared.pending = link } else { Task { await store.open(url) } }
                }
                // A Spotlight result (05 §14): its identifier is the item's app link.
                .onContinueUserActivity(CSSearchableItemActionType) { activity in
                    LinkInbox.shared.pending = AppLinks.parse(activity.userInfo?[CSSearchableItemActivityIdentifier] as? String)
                }
                #if DEBUG
                .task {
                    if let v = ProcessInfo.processInfo.environment["MTL_DEMO_READING"] { ReadingLive.shared.demo(done: v == "done") }
                }
                #endif
        }
    }
}

#if DEBUG
/// An isolated simulator fixture for UI tests; it uses the real AddHost and never signs in or calls the server.
private struct AddUITestScreen: View {
    @State private var tabs = TabModel()
    @State private var presented = false
    private let recs: Recs

    init(viewer: Bool) {
        let base = URL(string: "https://mfb-test.mytaillog.com")!
        let offline = OfflineStore(userId: "ui-test", apiURL: base, root: FileManager.default.temporaryDirectory)
        recs = Recs(offline: offline, api: RecordsAPI(apiURL: base, token: { throw URLError(.userAuthenticationRequired) }),
                    aircraft: AircraftAccess(id: "ui-test", tailNumber: "N123AB", isDemo: false, role: viewer ? .viewer : .owner), status: nil)
    }

    var body: some View {
        VStack {
            Button("Add") { presented = true }
            if tabs.scanPending {
                Text("Scan requested")
                Button("Reset scan request") { tabs.scanPending = false }
            }
        }
        .modifier(AddHost(recs: recs, showButton: false, presented: $presented))
        .environment(tabs)
    }
}

/// A stub of the hangar calls for the UI tests: answers like the server, records nothing, never touches the network.
private struct StubHangar: HangarService {
    /// GET /api/hangar/summary's reply; nil is a server without statuses.
    var statuses: HangarSummary?
    func summary() async throws -> HangarSummary? { statuses }
    func lookup(_ tail: String) async throws -> RegistryRecord? {
        tail == "N734DM" ? RegistryRecord(tailNumber: "N734DM", make: "CESSNA", model: "172N", serialNumber: "17269841", year: 1978,
                                          engineMake: "LYCOMING", engineModel: "O-320-H2AD", registrantName: "DANA MORGAN") : nil
    }
    func enroll(id: String, tail: String, record: RegistryRecord?, manual: ManualDetails?) async throws -> EnrolledAircraft {
        EnrolledAircraft(id: id, tailNumber: tail)
    }
    func saveMeters(aircraftId: String, tach: Double?, hobbs: Double?) async throws {}
    func saveItemDate(aircraftId: String, kind: String, date: String) async throws {
        guard date <= todayISO() else { throw URLError(.badServerResponse) }
    }
    func reminders() async throws -> Bool { true }
    func setReminders(_ on: Bool) async throws {}
    func heardAbout(_ answer: String) async throws {}
}

/// A status body with nothing tracked yet (or, for setup, the stub's first verdict).
private func stubStatus(_ aircraftId: String, verdict: String) -> StatusSnapshot {
    let json = """
    {"aircraftId":"\(aircraftId)","today":"\(todayISO())","situation":"attention",
     "verdict":{"text":"\(verdict)","emphasis":[],"lines":[]},"meters":{},
     "rate":{"hoursPerWeek":0,"basis":"none","meter":"tach"},"items":[],
     "lineAhead":{"from":"\(todayISO())","to":"\(todayISO())","rings":[],"undated":[]},
     "counts":{"overdue":0,"dueSoon":0,"noRecord":0,"pagesToReview":0},"computedAt":null}
    """
    return try! JSONDecoder().decode(StatusSnapshot.self, from: Data(json.utf8))
}

/// M-HANGAR-01/02/03 against the stub: a fresh account (the demo only) adds an aircraft and reaches a Verdict.
private struct HangarUITestScreen: View {
    let online: Bool
    @State private var tabs = TabModel()
    @State private var aircraft = [AircraftAccess(id: "demo", tailNumber: "N734DX", isDemo: true, role: .viewer)]
    @State private var current: String?
    @State private var refreshed = 0

    var body: some View {
        HangarGate(aircraft: aircraft, currentTail: aircraft.first { $0.id == current }?.tailNumber, loaded: true, online: online,
                   service: StubHangar(), loadStatus: { id in stubStatus(id, verdict: "Your annual is due Mar 31, 2027.") },
                   select: { id in
                       current = id
                       if !aircraft.contains(where: { $0.id == id }) {
                           aircraft.append(AircraftAccess(id: id, tailNumber: "N734DM", isDemo: false, role: .owner))
                       }
                   },
                   refresh: { refreshed += 1 }) {
            VStack {
                Text("Status for \(aircraft.first { $0.id == current }?.tailNumber ?? "none")")
                Text("Refreshed \(refreshed)")
                if tabs.scanPending { Text("One-page scan requested") }
                if tabs.selected == .books { Text("Logbooks selected") }
                ShellStateProbe()
                Button("All aircraft") { tabs.hangarOpen = true }
            }
        }
        .environment(tabs)
    }
}

/// Owner decision 8 against the stub: five aircraft, the summary's worst statuses, the Hangar sorted with a mark per row.
/// `stale` is the copy kept from the last time there was signal.
private struct HangarFleetUITestScreen: View {
    let stale: Bool
    @State private var tabs = TabModel()
    private let aircraft = [
        AircraftAccess(id: "ok", tailNumber: "N100OK", isDemo: false, role: .owner),
        AircraftAccess(id: "soon", tailNumber: "N300DS", isDemo: false, role: .viewer),
        AircraftAccess(id: "od", tailNumber: "N900OD", isDemo: false, role: .editor),
        AircraftAccess(id: "none", tailNumber: "N050NA", isDemo: false, role: .owner),
        AircraftAccess(id: "demo", tailNumber: "N734DX", isDemo: true, role: .viewer),
    ]

    private var statuses: HangarSummary {
        HangarSummary(asOf: "2026-11-29T15:00:00Z", aircraft: [
            HangarStatusRow(id: "ok", level: "ok", verdict: "Everything tracked is current."),
            HangarStatusRow(id: "soon", level: "due_soon", verdict: "The annual is due Dec 31, 2026."),
            HangarStatusRow(id: "od", level: "overdue", verdict: "2 items are overdue.", oldestOverdue: "Transponder check"),
            HangarStatusRow(id: "demo", level: "ok", verdict: "Everything tracked is current."),
        ], stale: stale)
    }

    var body: some View {
        let reply = statuses
        HangarGate(aircraft: aircraft, currentTail: "N100OK", loaded: true, online: !stale,
                   service: StubHangar(statuses: reply), loadStatus: { id in stubStatus(id, verdict: "Ready.") },
                   select: { _ in }, refresh: {}, loadSummary: { reply }) {
            Button("All aircraft") { tabs.hangarOpen = true }
        }
        .environment(tabs)
    }
}

/// Stands in for a tab's stack and scroll: state that survives only while the shell stays in the hierarchy.
private struct ShellStateProbe: View {
    @State private var taps = 0
    var body: some View { Button("Tapped \(taps)") { taps += 1 } }
}

/// NAT-14: an empty Status with the real StatusContent and Recs; the seed is queued on a throwaway offline store.
private struct SeedUITestScreen: View {
    @State private var tabs = TabModel()
    private let offline: OfflineStore
    private let recs: Recs
    private let model: StatusModel

    init(viewer: Bool) {
        let base = URL(string: "https://mfb-test.mytaillog.com")!
        let root = FileManager.default.temporaryDirectory.appending(path: "seed-ui-\(UUID().uuidString)")
        let offline = OfflineStore(userId: "ui-seed", apiURL: base, root: root)
        let a = AircraftAccess(id: "ui-seed", tailNumber: "N123AB", isDemo: false, role: viewer ? .viewer : .owner)
        self.offline = offline
        model = StatusModel(loadAircraft: { [a] }, loadStatus: { id in stubStatus(id, verdict: "Nothing is tracked yet.") })
        recs = Recs(offline: offline, api: RecordsAPI(apiURL: base, token: { throw URLError(.userAuthenticationRequired) }),
                    aircraft: a, status: nil)
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading) {
                StatusContent(model: model, mode: .home, open: { _ in })
                Text("Queued \(offline.items.filter { $0.type == "mx.seedStandard" }.count)")
            }
            .padding()
        }
        .environment(tabs)
        .environment(recs)
    }
}
#endif
