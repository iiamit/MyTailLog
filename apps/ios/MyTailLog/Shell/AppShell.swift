import Combine
import SwiftUI
import WidgetKit

/// Signed out: M-AUTH-01. Signed in: tabs, a compact side rail, or the binder as the window grows.
enum ShellLayout: Equatable {
    case tabs, rail, duo, binder

    static func forWindow(width: CGFloat, height: CGFloat, sizeClass: UserInterfaceSizeClass?) -> Self {
        if sizeClass == .regular && width >= 900 { return .binder }
        if width >= 800 && height >= 500 { return .duo }
        return width >= 600 ? .rail : .tabs
    }
}

struct RootView: View {
    let statusAPI: StatusAPI
    @Environment(SessionStore.self) private var store
    @Environment(\.horizontalSizeClass) private var sizeClass
    @Environment(\.scenePhase) private var scenePhase
    @State private var tabs = TabModel()
    @State private var permissionReadyUser: String?
    @State private var windowLayout: ShellLayout = .tabs
    /// One Status model per signed-in user, so another account never sees the last one's aircraft.
    @State private var status: StatusModel?
    /// The open aircraft's logbooks; a new one when the aircraft changes.
    @State private var books: BooksModel?
    /// The signed-in user's offline store (05 §6): mirror, outbox, held pages.
    @State private var offline: OfflineStore?
    /// The open aircraft's records (phase 4): Maintenance, Aircraft, Documents.
    @State private var recs: Recs?
    /// "Keep working offline" on the update gate, for this launch.
    @State private var keepWorkingOffline = false
    /// The notification primer was answered on this phone (06 M-SYS-04); it never comes back on its own.
    @AppStorage(PermissionPrimer.seenKey) private var primerSeen = false
    @AppStorage(Push.onKey) private var pushOn = true

    /// Whether the minAppVersion gate covers the shell: signed in, the store says this build is too old, and the owner
    /// hasn't chosen "Keep working offline" this launch.
    nonisolated static func showsUpdateGate(signedIn: Bool, updateRequired: String?, keptOffline: Bool) -> Bool {
        signedIn && updateRequired != nil && !keptOffline
    }

    /// Search and Ask (06 M-ASK-01): one per signed-in user, kept for the session, cleared when the aircraft changes.
    @State private var searchAsk: SearchAskModel?

    var body: some View {
        GeometryReader { window in
            let layout = ShellLayout.forWindow(width: window.size.width, height: window.size.height, sizeClass: sizeClass)
            Group {
                if store.session == nil || store.needsSignIn {
                    SignInView()
                } else {
                    // M-HANGAR-01/02/03: the hangar while the account has no aircraft of its own, Add an aircraft, setup.
                    // One path whether or not Status has loaded, so the shell keeps its identity (and its state) when it does.
                    let model = status
                    let signedInUserId = store.session?.userId ?? ""
                    AIConsentGate(userId: signedInUserId, email: store.session?.email, client: AIConsentClient(apiURL: statusAPI.apiURL, token: {
                        let session = try await store.currentSession()
                        guard session.userId == signedInUserId else { throw AuthError.rejected }
                        return session.accessToken
                    }), signOut: { await store.signOut() }, onAccess: { allowed in
                        guard store.session?.userId == signedInUserId else { return }
                        permissionReadyUser = allowed ? signedInUserId : nil
                        if !allowed { tabs.sheet = nil; tabs.searchOpen = false; tabs.addRequest = nil }
                    }) {
                        HangarGate(aircraft: model?.aircraft ?? [], currentTail: model?.current?.tailNumber,
                                   loaded: model.map { $0.noAircraft || !$0.aircraft.isEmpty } ?? false,
                                   online: !(offline?.isOffline ?? false),
                                   service: hangarAPI, loadStatus: setupStatus, select: { model?.select($0) },
                                   refresh: { Task { await model?.refresh() } }, loadSummary: hangarSummary) {
                            LayoutShell(layout: layout, size: window.size, insets: window.safeAreaInsets)
                        }
                    }.id(store.session?.userId)
                }
            }
            .background { if permissionReady && !store.needsSignIn { KeyCommands(tablet: layout == .binder || layout == .duo) } }
            .onChange(of: layout, initial: true) { _, newValue in windowLayout = newValue }
            // The minAppVersion gate (05 §6.8): blocking until "Keep working offline", which holds until the next launch.
            .fullScreenCover(isPresented: Binding(
                get: { Self.showsUpdateGate(signedIn: store.session != nil && !store.needsSignIn, updateRequired: offline?.updateRequired,
                                            keptOffline: keepWorkingOffline) },
                set: { if !$0 { keepWorkingOffline = true } })) {
                UpdateGateView { keepWorkingOffline = true }
            }
            // M-SYS-04: the notification primer once the first tracked item exists, never at session start; the system
            // prompt only from its "Turn on reminders".
            .fullScreenCover(isPresented: Binding(get: { showsPrimer }, set: { if !$0 { primerSeen = true } })) {
                PermissionPrimerView(allow: {
                    primerSeen = true
                    Task { await Push.shared.requestPermission() }
                }, notNow: { primerSeen = true })
            }
        }
        // Settings (06 M-SYS-02), Notifications and Reminders (M-SYS-05) over either shell.
        .sheet(item: Binding(get: { permissionReady ? tabs.sheet : nil }, set: { tabs.sheet = $0 })) { s in
            AccountSheetView(sheet: s, api: notifyAPI, tails: tails, settings: settingsLinks) { LinkInbox.shared.pending = $0 }
        }
        // Search and Ask: the search square on every top-level header, and ⌘K (06 M-ASK-01, M-SYS-08).
        .fullScreenCover(isPresented: Binding(get: { permissionReady && tabs.searchOpen }, set: { tabs.searchOpen = $0 })) {
            if let searchAsk {
                SearchAskView(model: searchAsk, tail: status?.current?.tailNumber, online: !(offline?.isOffline ?? false),
                              onOpen: { tabs.go($0) }, tablet: windowLayout == .binder || windowLayout == .duo)
            }
        }
        // Log a flight and Report a squawk asked for by a link, an intent or ⇧⌘F.
        .fullScreenCover(item: Binding(get: { permissionReady ? tabs.addRequest : nil }, set: { tabs.addRequest = $0 })) { a in
            if let recs { if a == .flight { LogFlightFlow(recs: recs) } else { NewSquawk(recs: recs) } }
        }
        .environment(tabs)
        .environment(status)
        .environment(books)
        .environment(offline)
        .environment(recs)
        .environment(\.aircraftLine, line)
        // One route table (05 §5.5): links from notifications, widgets, intents, Spotlight and Universal Links.
        .task(id: "\(String(describing: links.pending))|\(status?.aircraft.count ?? -1)") { follow() }
        .onChange(of: status?.currentId) { _, id in
            SharedSnapshots.lastOpened = id
            WidgetCenter.shared.reloadAllTimelines()
        }
        // System search (05 §14): this aircraft's confirmed entries and tracked items, after each pull.
        .task(id: "\(books?.aircraft.id ?? "")|\(books?.entries.count ?? -1)|\(status?.snapshot?.computedAt ?? "")") {
            guard let books, let snap = status?.snapshot, snap.aircraftId == books.aircraft.id else { return }
            await Spotlight.index(aircraftId: books.aircraft.id, Spotlight.records(
                aircraftId: books.aircraft.id, tail: books.aircraft.tailNumber, entries: books.entries, logbooks: books.logbooks,
                pages: books.pages, items: snap.items))
        }
        .task(id: scenePhase) {
            switch scenePhase {
            case .active:
                await store.refreshIfNeeded()
                if permissionReady, let userId = store.session?.userId { Task { await syncTimeZone(userId) } }
                // Foreground: push, then pull, when the last sync is over a minute old (05 §6.7).
                if permissionReady, let offline, (offline.lastSyncAt?.timeIntervalSinceNow ?? -.infinity) < -60 { offline.schedule(after: 0) }
            case .background:
                if permissionReady { AppDelegate.schedule() }
            default: break
            }
        }
        // The system zone changed while the app is open (travel, or Settings): send the new one at once (K4).
        .onReceive(NotificationCenter.default.publisher(for: .NSSystemTimeZoneDidChange)) { _ in
            NSTimeZone.resetSystemTimeZone()
            if let userId = store.session?.userId { Task { await syncTimeZone(userId) } }
        }
        .onChange(of: store.needsSignIn) { _, required in
            if !required && permissionReady { offline?.schedule(after: 0) }
        }
        .task(id: "\(store.session?.userId ?? "")|\(permissionReadyUser ?? "")") {
            if let userId = store.session?.userId {
                if let previous = offline, previous.userId != userId {
                    previous.close()
                    status = nil; books = nil; recs = nil
                    searchAsk = nil; tabs.searchOpen = false
                    await DeviceCopy.forgetShared()
                    guard !Task.isCancelled, store.session?.userId == userId else { return }
                }
                guard permissionReadyUser == userId else { return }
                let o = OfflineStore.open(userId: userId, apiURL: statusAPI.apiURL)
                let store = store
                o.token = {
                    let session = try await store.currentSession()
                    guard session.userId == userId else { throw AuthError.rejected }
                    return session.accessToken
                }
                offline = o
                status = makeStatus(userId: userId, offline: o)
                o.schedule(after: 0) // launch: push, then pull
                // Sign-in and launch: the account's time zone is this phone's (K4). Not awaited, so push isn't held up.
                Task { await syncTimeZone(userId) }
                Push.shared.api = notifyAPI
                await Push.shared.start()
            } else {
                // Signed out (05 §8.6): this user's device copy goes.
                await TimeZoneSync.shared.forget() // the next sign-in sends the zone again
                offline?.wipe()
                offline = nil
                status = nil
                searchAsk = nil; tabs.searchOpen = false
                await DeviceCopy.forgetShared()
            }
        }
        .task(id: "\(status?.current?.id ?? "")|\(offline?.userId ?? "")") {
            books = status?.current.map(makeBooks)
            tabs.canSearch = status?.current != nil && offline != nil
            if let offline { searchAsk = SearchAskModel.forUser(offline.userId, existing: searchAsk) { makeSearchAsk(offline) } }
            searchAsk?.show(status?.current?.id)
        }
        .task(id: "\(status?.current?.id ?? "")|\(status?.current?.role == .viewer)|\(offline?.userId ?? "")") {
            recs = status?.current.flatMap { a in offline.map { makeRecs(a, $0) } }
        }
        .onChange(of: offline?.revision) {
            if let offline { books?.readMirror(offline) }
            status?.outboxChanged()
        }
    }

    private var permissionReady: Bool {
        guard let userId = store.session?.userId else { return false }
        return permissionReadyUser == userId
    }

    private var links: LinkInbox { LinkInbox.shared }

    private var showsPrimer: Bool {
        let signedIn = store.session != nil && !store.needsSignIn
        let gated = Self.showsUpdateGate(signedIn: signedIn, updateRequired: offline?.updateRequired, keptOffline: keepWorkingOffline)
        let hasItem = status?.current?.isDemo == false && !(status?.snapshot?.items.isEmpty ?? true)
        return permissionReady && !gated && !tabs.searchOpen && PermissionPrimer.shows(signedIn: signedIn, phoneOn: pushOn, authorization: Push.shared.authorization,
                                                                   seen: primerSeen, hasItem: hasItem)
    }

    /// Settings for the signed-in user: deletion through the app API, the wipe through SessionStore (05 §8.6).
    private var settingsLinks: SettingsLinks {
        let store = store
        return SettingsLinks(
            email: store.session?.email, offline: offline,
            account: AccountAPI(apiURL: statusAPI.apiURL, token: { try await store.currentSession().accessToken }),
            signInMethods: { await store.signInMethods() },
            onDeleted: { await store.accountDeleted() },
            onSignOut: { await store.signOut() })
    }

    /// Add an aircraft and first setup (online only, 05 §6.5).
    private var hangarAPI: HangarAPI {
        let store = store
        return HangarAPI(apiURL: statusAPI.apiURL, token: { try await store.currentSession().accessToken })
    }

    /// The Hangar's status summary (owner decision 8), the kept copy when the server can't be reached.
    private var hangarSummary: @Sendable () async -> HangarSummary? {
        let api = hangarAPI, offline = offline
        // Without the offline store (still opening) the server is still asked; there is just no copy to keep or show.
        return {
            await HangarAPI.keptSummary(fetch: { try await api.summary() },
                                        load: { guard let offline else { return nil }; return await offline.cachedHangarSummaryData() },
                                        save: { data in if let offline { await offline.saveHangarSummary(data) } })
        }
    }

    /// First setup's Verdict: the server's snapshot for the aircraft just set up.
    private var setupStatus: @Sendable (String) async throws -> StatusSnapshot {
        let api = statusAPI, store = store
        return { id in try await api.status(token: store.currentSession().accessToken, aircraftId: id) }
    }

    private var notifyAPI: NotifyAPI {
        let store = store
        return NotifyAPI(apiURL: statusAPI.apiURL, token: { try await store.currentSession().accessToken })
    }

    /// profile.time_zone follows this phone's zone (14-decisions.md K4); TimeZoneSync skips a zone already sent.
    private func syncTimeZone(_ userId: String) async {
        let store = store
        let api = ProfileAPI(supabaseURL: statusAPI.supabaseURL, apiKey: statusAPI.apiKey, token: { try await store.currentSession().accessToken })
        await TimeZoneSync.shared.sync(userId: userId, deviceZone: TimeZone.current.identifier) { try await api.saveTimeZone(userId: $0, zone: $1) }
    }

    private var tails: [String: String] {
        Dictionary((status?.aircraft ?? []).map { ($0.id, $0.tailNumber) }, uniquingKeysWith: { a, _ in a })
    }

    /// Opens a pending link once the aircraft list is known, switching aircraft first when the link names another.
    private func follow() {
        guard let link = links.pending, store.session != nil, !store.needsSignIn, let status, !status.loading || !status.aircraft.isEmpty else { return }
        links.pending = nil
        if let id = link.aircraftId, id != status.currentId, status.aircraft.contains(where: { $0.id == id }) { status.select(id) }
        if link.target == .review { ReadingLive.shared.endAll() }
        tabs.go(landing(link, tablet: windowLayout == .binder || windowLayout == .duo))
    }

    /// The tail line with the sync state (06 §1.3).
    private var line: AircraftLine {
        var l = status?.line ?? AircraftLine()
        if let offline {
            l.lastSync = offline.lastSyncAt ?? l.lastSync
            l.syncing = offline.syncing
            l.offline = offline.isOffline
            l.failed = offline.failed
            l.waiting = offline.waiting.count + offline.heldPages.count + offline.heldDocuments.count
            l.conflicts = offline.conflicts.count
        }
        return l
    }

    private func makeSearchAsk(_ offline: OfflineStore) -> SearchAskModel {
        let store = store
        let client = AskClient(apiURL: statusAPI.apiURL, token: { try await store.currentSession().accessToken })
        return SearchAskModel.live(offline, client: client)
    }

    private func makeRecs(_ aircraft: AircraftAccess, _ offline: OfflineStore) -> Recs {
        let store = store
        let api = RecordsAPI(apiURL: statusAPI.apiURL, token: { try await store.currentSession().accessToken },
                             supabase: (statusAPI.supabaseURL, statusAPI.apiKey))
        return Recs(offline: offline, api: api, aircraft: aircraft, status: status)
    }

    private func makeBooks(_ aircraft: AircraftAccess) -> BooksModel {
        let store = store
        return BooksModel(aircraft: aircraft, api: statusAPI, offline: offline, token: { try await store.currentSession().accessToken })
    }

    /// Online first, the phone's copy when the server can't be reached (05 §6.1; the snapshot stays the authority).
    private func makeStatus(userId: String, offline: OfflineStore) -> StatusModel {
        let api = statusAPI, store = store
        return StatusModel(
            loadAircraft: {
                do {
                    let session = try await store.currentSession()
                    let list = try await api.aircraft(token: session.accessToken, userId: userId, email: session.email)
                    await offline.saveAircraft(list)
                    SharedSnapshots.saveAircraft(list.map { .init(id: $0.id, tail: $0.tailNumber) })
                    return list
                } catch {
                    let cached = await offline.cachedAircraft()
                    if cached.isEmpty { throw error }
                    return cached
                }
            },
            loadStatus: { id in
                let server: Data
                do {
                    let data = try await api.statusData(token: store.currentSession().accessToken, aircraftId: id)
                    _ = try JSONDecoder().decode(StatusSnapshot.self, from: data)
                    await offline.saveStatus(data, aircraftId: id)
                    server = data
                } catch {
                    guard let cached = await offline.cachedStatusData(id) else { throw error }
                    server = cached
                }
                return try await Self.shownStatus(server, aircraftId: id, offline: offline)
            },
            local: { id in
                guard let kept = await offline.cachedStatusData(id) else { return nil }
                return try? await Self.shownStatus(kept, aircraftId: id, offline: offline)
            })
    }

    /// The server's snapshot with this phone's waiting changes laid over it (NAT-07, 09 §3.12). The widgets' copy
    /// (05 §11.2) is the same result; the widgets reload only when it changed, not on every pull or write.
    @MainActor
    private static func shownStatus(_ server: Data, aircraftId: String, offline: OfflineStore) throws -> StatusSnapshot {
        let shown = try offline.shownStatus(server)
        if SharedSnapshots.saveStatusIfChanged(shown.data, aircraftId: aircraftId) { WidgetCenter.shared.reloadAllTimelines() }
        return shown.snapshot
    }
}

/// The signed-in shell for the window's layout (05 §5.2–5.4).
private struct LayoutShell: View {
    let layout: ShellLayout
    let size: CGSize
    let insets: EdgeInsets

    var body: some View {
        if layout == .binder {
            TabletShell()
                .environment(\.horizontalSizeClass, .regular)
        } else if layout == .duo {
            DuoShell(fullWidth: size.width + insets.trailing,
                     fullHeight: size.height + insets.bottom,
                     leftLeafWidth: (size.width + insets.trailing) / 2
                         - 82 - Tokens.Size.boardPad - Tokens.Space.s4 / 2,
                     trailingInset: insets.trailing)
                .environment(\.horizontalSizeClass, .regular)
                .ignoresSafeArea(edges: [.trailing, .bottom])
        } else {
            PhoneShell(verticalTabs: layout == .rail, bottomInset: insets.bottom,
                       rightInset: layout == .tabs ? insets.trailing : 0,
                       safeWidth: size.width)
        }
    }
}

/// 05 §5.2: a TabView keeps each tab's stack and state; its system bar is hidden and D's PhoneTabBar is drawn instead.
struct PhoneShell: View {
    var verticalTabs = false
    var bottomInset: CGFloat = 0
    var rightInset: CGFloat = 0
    var safeWidth: CGFloat = 0
    @Environment(TabModel.self) private var tabs
    @Environment(Recs.self) private var recs: Recs?
    @State private var adding = false

    var body: some View {
        @Bindable var tabs = tabs
        HStack(spacing: 0) {
            if verticalTabs { PhoneTabBar(vertical: true) }
            TabView(selection: $tabs.selected) {
                ForEach(Section.phoneTabs) { section in
                    Tab(section.title, image: section.icon, value: section) {
                        NavigationStack(path: tabs.path(section)) {
                            PhoneSectionScreen(section: section).modifier(SyncDestinations()).modifier(RecordDestinations())
                                .ignoresSafeArea(.container, edges: rightInset > 0 ? .trailing : [])
                        }
                    }
                }
            }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                if !verticalTabs {
                    VStack(spacing: 0) {
                        tabs.selected.board.frame(height: Tokens.Space.s1)
                        HStack(spacing: 0) {
                            PhoneTabBar().frame(width: rightInset > 0 ? safeWidth : nil)
                            if rightInset > 0, recs != nil {
                                Button { adding = true } label: {
                                    Icon("plus", size: 28)
                                        .foregroundStyle(tabs.selected.onBoard)
                                        .frame(width: rightInset, height: PhoneTabBar.height)
                                }
                                .buttonStyle(.plain)
                                .accessibilityLabel("Add")
                                .keyboardShortcut("n", modifiers: .command)
                                .background(tabs.selected.board)
                            } else if rightInset > 0 {
                                tabs.selected.board.frame(width: rightInset)
                            }
                        }
                        .padding(.bottom, rightInset > 0 ? -bottomInset : 0)
                    }
                }
            }
            .frame(width: rightInset > 0 ? safeWidth + rightInset : nil)
        }
        .modifier(AddHost(recs: recs, showButton: false, presented: $adding))
        .environment(\.duoCover, rightInset > 0)
        .environment(\.duoCoverTrailingInset, rightInset)
        .environment(\.phoneBarAtBottom, !verticalTabs)
        .ignoresSafeArea(edges: rightInset > 0 ? .trailing : [])
        // Documents is a tablet tab; on the phone it lives under Aircraft.
        .onAppear { if !Section.phoneTabs.contains(tabs.selected) { tabs.selected = .aircraft } }
    }
}

/// A top-level phone screen: Status's home, or the section's empty leaf (06 §1.1).
struct PhoneSectionScreen: View {
    let section: Section
    @Environment(StatusModel.self) private var status: StatusModel?
    @Environment(BooksModel.self) private var books: BooksModel?
    @Environment(Recs.self) private var recs: Recs?
    @Environment(\.duoCover) private var duoCover
    @State private var adding = false

    var body: some View {
        PhoneBoard(section: section) {
            if section == .status, let status {
                StatusHome(model: status)
            } else if section == .books, let books {
                BooksHome(model: books).id(books.aircraft.id)
            } else if section == .maint, let recs {
                MaintHome(recs: recs).id(recs.id)
            } else if section == .aircraft, let recs {
                AircraftHome(recs: recs).id(recs.id)
            } else if section == .share, let recs {
                ShareHome(recs: recs).id(recs.id)
            } else {
                PhoneLeaf {
                    Text(section.emptyLine).dFont(.body).foregroundStyle(Tokens.Colors.ink)
                }
            }
        }
        // The record leaves carry their own toast; Status and Logbooks show what the Add sheet saved here.
        .safeAreaInset(edge: .bottom) { if let recs, section == .status || section == .books { ToastBar(recs: recs) } }
        // 02 §9: the AddButton on the top-level screens of Status, Logbooks, Maint. and Aircraft.
        .modifier(AddHost(recs: section == .share ? nil : recs, showButton: !duoCover, presented: $adding))
    }
}

/// A phone board: PhoneHeader on the board colour, then the screen's leaf; `back` makes it a pushed screen.
struct PhoneBoard<Content: View>: View {
    let section: Section
    var title: String?
    var back: String?
    @ViewBuilder var content: Content

    var body: some View {
        VStack(spacing: 0) {
            PhoneHeader(title: title, back: back)
            if back == nil { SyncBars() }
            content
        }
        .background(section.board.ignoresSafeArea())
        .environment(\.section, section)
        .toolbar(.hidden, for: .navigationBar)
        .toolbarColorScheme(section.barColorScheme, for: .navigationBar)
        .toolbar(.hidden, for: .tabBar)
    }
}

/// iPad at regular width (05 §5.4): the binder Rail as the sidebar, the open section's board as the detail.
struct TabletShell: View {
    @Environment(TabModel.self) private var tabs

    var body: some View {
        NavigationSplitView {
            Rail()
                .navigationSplitViewColumnWidth(240)
                .toolbar(.hidden, for: .navigationBar)
        } detail: {
            NavigationStack(path: tabs.path(tabs.selected)) {
                TabletBoard(section: tabs.selected).modifier(SyncDestinations()).modifier(RecordDestinations())
            }
            .id(tabs.selected)
        }
        .navigationSplitViewStyle(.balanced)
    }
}

/// Duo's inner screen has room for two leaves but not the iPad's full text sidebar.
struct DuoShell: View {
    let fullWidth: CGFloat
    let fullHeight: CGFloat
    let leftLeafWidth: CGFloat
    let trailingInset: CGFloat
    @Environment(TabModel.self) private var tabs
    @Environment(\.aircraftLine) private var line
    @Environment(Recs.self) private var recs: Recs?
    @State private var adding = false

    var body: some View {
        HStack(spacing: 0) {
            VStack(spacing: 0) {
                AccountButton(switchesAircraft: true) {
                    Text(line.tailText).dFont(.small, weight: 700)
                        .lineLimit(1).minimumScaleFactor(0.7)
                        .foregroundStyle(Tokens.Colors.onCover)
                        .frame(width: 74, height: 48)
                }
                PhoneTabBar(vertical: true)
                if recs != nil {
                    Button { adding = true } label: {
                        Icon("plus", size: 22).foregroundStyle(Tokens.Colors.onCover)
                            .frame(width: 74, height: 48)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Add")
                    .keyboardShortcut("n", modifiers: .command)
                }
                AccountButton {
                    Icon("circle-user-round", size: 22).foregroundStyle(Tokens.Colors.onCover)
                        .frame(width: 74, height: 48)
                }
                .accessibilityLabel("Account")
            }
            .frame(width: 82)
            .background(Tokens.Colors.cover.ignoresSafeArea())
            NavigationStack(path: tabs.path(tabs.selected)) {
                TabletBoard(section: tabs.selected).modifier(SyncDestinations()).modifier(RecordDestinations())
                    .ignoresSafeArea(.container, edges: .trailing)
            }
            .id(tabs.selected)
            .frame(width: fullWidth - 82, height: fullHeight)
        }
        .frame(width: fullWidth, alignment: .leading)
        .background(Tokens.Colors.cover.ignoresSafeArea())
        .modifier(AddHost(recs: recs, showButton: false, presented: $adding))
        .environment(\.duoLeftLeafWidth, leftLeafWidth)
        .environment(\.duoCoverTrailingInset, trailingInset)
        .onAppear { if !Section.phoneTabs.contains(tabs.selected) { tabs.selected = .aircraft } }
    }
}

/// The board: BoardHead on the section colour, then one leaf. iPad keeps the system bar, tinted to the board (02 §9.1).
struct TabletBoard: View {
    let section: Section
    @Environment(StatusModel.self) private var status: StatusModel?
    @Environment(BooksModel.self) private var books: BooksModel?
    @Environment(Recs.self) private var recs: Recs?
    @Environment(\.duoLeftLeafWidth) private var duoLeftLeafWidth

    var body: some View {
        VStack(alignment: .leading, spacing: Tokens.Space.s3) {
            Text(section.title)
                .font(.custom("LibreFranklin-ExtraBold", size: 30, relativeTo: .largeTitle))
                .foregroundStyle(section.onBoard)
                .accessibilityAddTraits(.isHeader)
                .frame(minHeight: duoLeftLeafWidth == nil ? Tokens.Size.boardheadMin : 40, alignment: .bottomLeading)
            if section == .status, let status {
                StatusTablet(model: status)
            } else if section == .books, let books {
                BooksTablet(model: books).id(books.aircraft.id)
            } else if [.maint, .aircraft, .docs, .share].contains(section), let recs {
                RecordsTablet(section: section, recs: recs).id(recs.id)
            } else {
                TabletLeaf {
                    Text(section.emptyLine).dFont(.body).foregroundStyle(Tokens.Colors.ink)
                }
            }
        }
        .padding(.horizontal, Tokens.Size.boardPad)
        .padding(.bottom, duoLeftLeafWidth == nil ? Tokens.Size.boardPad : Tokens.Space.s1)
        .background(section.board.ignoresSafeArea())
        .environment(\.section, section)
        .toolbarBackground(section.board, for: .navigationBar)
        .toolbarBackgroundVisibility(.visible, for: .navigationBar)
        .toolbarColorScheme(section.barColorScheme, for: .navigationBar)
    }
}

/// The binder Rail (02 §3, 06 §9): RailPlate, six SectionTabs, RailFoot, on the cover.
struct Rail: View {
    @Environment(TabModel.self) private var tabs
    @Environment(\.aircraftLine) private var line
    @Environment(Recs.self) private var recs: Recs?
    @State private var adding = false

    var body: some View {
        VStack(alignment: .leading, spacing: Tokens.Space.s1) {
            AccountButton(switchesAircraft: true) {
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: Tokens.Space.s1) {
                        Text(line.tailText).dFont(.heading).foregroundStyle(Tokens.Colors.onCover)
                        Icon("chevrons-up-down", size: 16).foregroundStyle(Tokens.Colors.onCover2)
                    }
                    Text(line.syncText.prefix(1).uppercased() + line.syncText.dropFirst())
                        .dFont(.small).foregroundStyle(Tokens.Colors.onCover2)
                }
                .contentShape(Rectangle())
            }
            .accessibilityLabel("\(line.tailText), \(line.syncText)")
            .padding(.bottom, Tokens.Space.s4)

            ForEach(Section.tabletTabs) { section in
                sectionTab(section)
            }

            Spacer(minLength: Tokens.Space.s4)
            if recs != nil {
                // RailFoot's Add (06 §9: M-FLIGHT-01 from the rail; ⌘N).
                Button { adding = true } label: {
                    Label { Text("Add") } icon: { Icon("plus", size: 20) }
                        .dFont(.bodyStrong).foregroundStyle(Tokens.Colors.onCover)
                        .frame(minHeight: Tokens.Size.phoneTouchMin)
                }
                .buttonStyle(.plain)
                .keyboardShortcut("n", modifiers: .command)
            }
            AccountButton {
                Label { Text("Account") } icon: { Icon("circle-user-round", size: 20) }
                    .dFont(.bodyStrong)
                    .foregroundStyle(Tokens.Colors.onCover)
                    .frame(minHeight: Tokens.Size.phoneTouchMin)
            }
        }
        .padding(.top, 18)
        .padding(.leading, 14)
        .padding(.bottom, Tokens.Space.s4)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(Tokens.Colors.cover.ignoresSafeArea())
        .modifier(AddHost(recs: recs, showButton: false, presented: $adding))
    }

    /// SectionTab: min 50 tall (heights by content arrive with the data); the open tab runs flush into the board.
    private func sectionTab(_ section: Section) -> some View {
        let selected = tabs.selected == section
        let shape = UnevenRoundedRectangle(topLeadingRadius: Tokens.Radius.l, bottomLeadingRadius: Tokens.Radius.l)
        return Button { tabs.tap(section) } label: {
            Text(section.title)
                .dFont(.bodyStrong)
                .padding(.horizontal, Tokens.Space.s3)
                .frame(maxWidth: .infinity, minHeight: Tokens.Size.tabMin, alignment: .leading)
        }
        .buttonStyle(FillButtonStyle(fill: section.board, content: section.onBoard, shape: shape))
        .hoverEffect(.highlight)
        .padding(.trailing, selected ? 0 : Tokens.Space.s3)
        .accessibilityAddTraits(selected ? [.isSelected] : [])
    }
}

/// What a signed-out (or replaced) user leaves outside their OfflineStore directory, forgotten with it (05 §8.6, §26).
enum DeviceCopy {
    /// The widgets, Spotlight and the Live Activity forget the user, and so does the HTTP cache: page images are served
    /// `private, max-age=604800` and URLSession keeps them, with other GET responses, in Library/Caches.
    /// Only the shared cache is cleared: neither the app nor the KMP Darwin engine sets its own
    /// `URLSessionConfiguration.urlCache` today. Any session given its own cache must be emptied here too.
    /// This also runs on a launch that starts signed out, which is harmless.
    @MainActor static func forgetShared(httpCache: URLCache = .shared,
                                       clearSearch: @MainActor () async -> Void = { await Spotlight.clear() }) async {
        SharedSnapshots.clear()
        WidgetCenter.shared.reloadAllTimelines()
        ReadingLive.shared.endAll()
        httpCache.removeAllCachedResponses()
        await clearSearch()
    }
}
