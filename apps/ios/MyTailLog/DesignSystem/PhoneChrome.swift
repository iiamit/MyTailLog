import SwiftUI

/// The tail line's aircraft and sync state (06 §1.3), from the core.
struct AircraftLine: Equatable {
    var tail: String?
    var lastSync: Date?
    var syncing = false
    var offline = false
    var failed = false
    var waiting = 0
    var conflicts = 0

    var tailText: String { tail ?? "No aircraft yet" }

    /// An alarm slip state: a conflict to decide or a failed sync.
    var alarm: Bool { conflicts > 0 || failed }

    var syncText: String {
        if conflicts > 0 { return "\(conflicts) to decide" }
        if failed { return "sync failed" }
        if syncing { return "syncing" }
        if waiting > 0 { return "\(waiting) waiting" }
        if offline { return "offline" }
        guard let lastSync else { return "not synced yet" }
        let calendar = Calendar.current
        if calendar.isDateInToday(lastSync) { return "synced \(lastSync.formatted(date: .omitted, time: .shortened))" }
        if calendar.isDateInYesterday(lastSync) { return "synced yesterday \(lastSync.formatted(date: .omitted, time: .shortened))" }
        return "synced \(lastSync.formatted(.dateTime.month(.abbreviated).day()))"
    }
}

extension EnvironmentValues {
    @Entry var aircraftLine = AircraftLine()
}

/// The "·" between words in a line of details, drawn rather than typed: it carries no meaning, so it is no
/// accessibility element. A Text("·") inside a Menu label stays one even with accessibilityHidden (the Menu flattens
/// its label's modifiers), and the audit's contrast check then measures a two-pixel glyph.
/// Sized with the small type (`.subheadline`) and as tall as its line, so it stays centred in top-aligned layouts.
struct SeparatorDot: View {
    @ScaledMetric(relativeTo: .subheadline) private var size: CGFloat = 3
    @ScaledMetric(relativeTo: .subheadline) private var line: CGFloat = 18

    var body: some View {
        Circle().frame(width: size, height: size).frame(height: line).accessibilityHidden(true)
    }
}

/// PhoneHeader (02 §9.1) on the board colour. Top-level: the tail line, then the board title. Pushed (`back` set):
/// the back control above the screen's title. Does not collapse on scroll (02 §9.1 Decision: the colour is the place marker).
struct PhoneHeader: View {
    var title: String?
    var back: String?
    @Environment(\.section) private var section
    @Environment(\.aircraftLine) private var line
    @Environment(\.dismiss) private var dismiss
    @Environment(\.duoCoverTrailingInset) private var trailingInset
    @Environment(TabModel.self) private var tabs: TabModel?

    var body: some View {
        VStack(alignment: .leading, spacing: Tokens.Space.s1) {
            if let back {
                Button { dismiss() } label: {
                    HStack(spacing: 2) {
                        Icon("chevron-left")
                        Text(back).dFont(.bodyStrong, weight: 600)
                    }
                    .foregroundStyle(section.onBoard)
                    .frame(minHeight: Tokens.Size.phoneTouchMin)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Back to \(back)")
            } else {
                HStack(spacing: Tokens.Space.s2) {
                    AccountButton(switchesAircraft: true) {
                        HStack(spacing: Tokens.Space.s1) {
                            Text(line.tailText).dFont(.small).fontWeight(.semibold).lineLimit(1).layoutPriority(1)
                            Icon("chevron-down", size: 16)
                            SeparatorDot()
                            if line.syncing { ProgressView().controlSize(.mini).tint(section.onBoard2) }
                            if line.offline && !line.alarm && line.waiting == 0 { Icon("wifi-off", size: 14) }
                            if line.waiting > 0 && !line.alarm { Icon("cloud-upload", size: 14) }
                            Text(line.syncText).dFont(.small).lineLimit(1)
                                .foregroundStyle(line.alarm ? Tokens.Colors.onAlarm : section.onBoard2)
                                .padding(.horizontal, line.alarm ? 4 : 0)
                                .background(line.alarm ? Tokens.Colors.alarm : .clear, in: RoundedRectangle(cornerRadius: 3))
                        }
                        .foregroundStyle(section.onBoard2)
                        .frame(minHeight: Tokens.Size.phoneTouchMin)
                        .contentShape(Rectangle())
                    }
                    .accessibilityLabel("\(line.tailText), \(line.syncText)")
                    Spacer(minLength: 0)
                    searchSquare
                }
            }
            Text(title ?? section.title)
                .dFont(.boardTitle)
                .foregroundStyle(section.onBoard)
                .lineLimit(2)
                .accessibilityAddTraits(.isHeader)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.top, Tokens.Space.s2)
        .padding(.horizontal, Tokens.Space.s4)
        // Content uses the full cover display; header controls stay outside its system-status corner.
        .padding(.trailing, trailingInset)
        .padding(.bottom, back == nil ? Tokens.Space.s4 : Tokens.Space.s3)
    }
}

extension PhoneHeader {
    /// The search square (06 §1.1): 44×44, white at 20% over the board, radius.m, icon search 20; opens M-ASK-01.
    @ViewBuilder var searchSquare: some View {
        if let tabs, tabs.canSearch {
            Button { tabs.searchOpen = true } label: {
                Icon("search")
                    .foregroundStyle(section.onBoard)
                    .frame(width: Tokens.Size.phoneTouchMin, height: Tokens.Size.phoneTouchMin)
                    .background(Color.white.opacity(0.2), in: RoundedRectangle(cornerRadius: Tokens.Radius.m))
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Search or ask")
            .accessibilityIdentifier("search-square")
        }
    }
}

/// D hides the system bar on binder screens and draws PhoneHeader instead; this keeps the edge-swipe back (02 §9.1).
extension UINavigationController: @retroactive UIGestureRecognizerDelegate {
    override open func viewDidLoad() {
        super.viewDidLoad()
        interactivePopGestureRecognizer?.delegate = self
    }

    public func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
        viewControllers.count > 1
    }
}

/// PhoneLeaf (02 §9.5): the white work surface inset 8 from the edges, top corners radius.s; its content scrolls.
struct PhoneLeaf<Content: View>: View {
    @Environment(\.section) private var section
    @Environment(TabModel.self) private var tabs
    @ViewBuilder var content: Content

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: Tokens.Space.s4) { content }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.top, Tokens.Space.s5)
                    .padding(.horizontal, Tokens.Space.s4)
                    .padding(.bottom, Tokens.Space.s8)
                    .id("top")
            }
            .onChange(of: tabs.scrollToTop[section]) { proxy.scrollTo("top", anchor: .top) }
        }
        .background(Tokens.Colors.leaf)
        .clipShape(UnevenRoundedRectangle(topLeadingRadius: Tokens.Radius.s, topTrailingRadius: Tokens.Radius.s))
        .padding(.horizontal, Tokens.Space.s2)
    }
}

extension EnvironmentValues {
    @Entry var phoneBarAtBottom = true
    @Entry var duoCover = false
    @Entry var duoCoverTrailingInset: CGFloat = 0
    @Entry var duoLeftLeafWidth: CGFloat?
}

/// PhoneTabBar (02 §9.4): five coloured tabs on the bottom or a side rail when the window is wide.
struct PhoneTabBar: View {
    var vertical = false
    @Environment(TabModel.self) private var tabs
    @Environment(StatusModel.self) private var status: StatusModel?
    @Environment(\.dynamicTypeSize) private var typeSize

    /// Labels hide at accessibility sizes; long-press shows the Large Content Viewer (05 §19).
    static let height: CGFloat = 60

    var body: some View {
        Group {
            if vertical {
                VStack(spacing: Tokens.Space.s1) { buttons }
                    .padding(.top, Tokens.Space.s2)
                    .padding(.horizontal, Tokens.Space.s1)
                    .frame(width: 82)
                    .frame(maxHeight: .infinity, alignment: .top)
                    .background(Tokens.Colors.cover, ignoresSafeAreaEdges: [.top, .leading, .bottom])
            } else {
                HStack(alignment: .top, spacing: Tokens.Space.s1) { buttons }
                    .frame(height: Self.height, alignment: .top)
                    .frame(maxWidth: .infinity)
                    .background {
                        HStack(spacing: Tokens.Space.s1) {
                            ForEach(Section.phoneTabs) { $0.board.frame(maxWidth: .infinity) }
                        }
                        .ignoresSafeArea(edges: .bottom)
                    }
                    .background(Tokens.Colors.cover, ignoresSafeAreaEdges: .bottom)
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityAddTraits(.isTabBar)
        .sensoryFeedback(.selection, trigger: tabs.selected)
    }

    private var buttons: some View {
        ForEach(Array(Section.phoneTabs.enumerated()), id: \.element) { index, section in
            tab(section, index: index)
        }
    }

    private func tab(_ section: Section, index: Int) -> some View {
        let selected = tabs.selected == section
        // 06 §1.3: Status carries an alarm badge with the overdue count; Logbooks an ink one with pages to review (WEB-21).
        let badge = TabBadge.forTab(section, counts: status?.snapshot?.counts, access: status?.current)
        let shape = UnevenRoundedRectangle(topLeadingRadius: selected || vertical ? Tokens.Radius.l : 0,
                                           bottomLeadingRadius: Tokens.Radius.l,
                                           bottomTrailingRadius: Tokens.Radius.l,
                                           topTrailingRadius: selected || vertical ? Tokens.Radius.l : 0)
        return Button { tabs.tap(section) } label: {
            VStack(spacing: 3) {
                Icon(section.icon, size: 21)
                    .overlay(alignment: .topTrailing) { if let badge { TabBadgeView(badge: badge).offset(x: 12, y: -6) } }
                if !typeSize.isAccessibilitySize {
                    Text(section.tabLabel).dFont(.tabLabel).lineLimit(1).minimumScaleFactor(0.8)
                }
            }
            .padding(.top, 6)
            .frame(maxWidth: .infinity)
            .frame(height: Self.height)
        }
        .buttonStyle(FillButtonStyle(fill: section.board, content: section.onBoard, shape: shape))
        .opacity(selected ? 1 : 0.92)
        .accessibilityLabel("\(section.title), tab \(index + 1) of \(Section.phoneTabs.count)" + (badge.map { ", \($0.spoken)" } ?? ""))
        .accessibilityAddTraits(selected ? [.isSelected] : [])
        .accessibilityShowsLargeContentViewer {
            Icon(section.icon, size: 21)
            Text(section.tabLabel)
        }
    }
}

/// A filled control with D's pressed layer: 14% of the content colour, no scale (02 §2.3).
struct FillButtonStyle<S: Shape>: ButtonStyle {
    let fill: Color
    let content: Color
    let shape: S

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .foregroundStyle(content)
            .background(fill)
            .overlay(content.opacity(configuration.isPressed ? 0.14 : 0))
            .clipShape(shape)
            .contentShape(shape)
    }
}

/// A phone tab's badge (02 §9.4, 06 §1.3). Alarm is kept for overdue; pages to review are ink with leaf figures, since
/// unconfirmed pages change nothing (00 §4.7, 01 §10.3: vermilion only for overdue, due soon and errors).
struct TabBadge: Equatable {
    enum Tone: Equatable { case alarm, ink }
    let count: Int
    let tone: Tone

    var fill: Color { tone == .alarm ? Tokens.Colors.alarm : Tokens.Colors.ink }
    var figures: Color { tone == .alarm ? Tokens.Colors.onAlarm : Tokens.Colors.leaf }
    var spoken: String {
        switch tone {
        case .alarm: "\(count) overdue"
        case .ink: count == 1 ? "1 page to review" : "\(count) pages to review"
        }
    }

    /// Status: the overdue count. Logbooks: pages waiting for review, hidden for viewers and the demo.
    static func forTab(_ section: Section, counts: StatusSnapshot.Counts?, access: AircraftAccess?) -> TabBadge? {
        guard let counts else { return nil }
        switch section {
        case .status:
            return counts.overdue > 0 ? TabBadge(count: counts.overdue, tone: .alarm) : nil
        case .books:
            guard counts.pagesToReview > 0, let access, access.role != .viewer, !access.isDemo else { return nil }
            return TabBadge(count: counts.pagesToReview, tone: .ink)
        default:
            return nil
        }
    }
}

private struct TabBadgeView: View {
    let badge: TabBadge
    var body: some View {
        Text("\(badge.count)").dFont(.tabLabel)
            .foregroundStyle(badge.figures)
            .padding(.horizontal, 5)
            .frame(minWidth: 18, minHeight: 18)
            .background(badge.fill, in: RoundedRectangle(cornerRadius: Tokens.Radius.s))
            .fixedSize()
    }
}

/// The tail line, the RailPlate and the rail's Account button. With `switchesAircraft`, a menu of the aircraft the user
/// can open, then Sign out; otherwise Sign out directly (05 §8.6, nothing-unsent path).
/// shortcut: a menu of tail numbers, not the AircraftSwitcher sheet (M-SWITCH-01). Build the sheet with the hangar
/// (M-HANGAR-01), or sooner if an account holds more aircraft than the menu shows without scrolling.
struct AccountButton<Label: View>: View {
    var switchesAircraft = false
    @ViewBuilder var label: Label
    @Environment(SessionStore.self) private var store
    @Environment(StatusModel.self) private var status: StatusModel?
    @Environment(OfflineStore.self) private var offline: OfflineStore?
    @Environment(TabModel.self) private var tabs
    @State private var confirming = false

    /// "3 changes and 2 pages" not yet on the server, or nil.
    private var unsent: String? {
        guard let offline else { return nil }
        let c = offline.items.count + offline.heldDocuments.count, p = offline.heldPages.count
        guard c + p > 0 else { return nil }
        return [c > 0 ? SyncBars.plural(c, "change") : nil, p > 0 ? SyncBars.plural(p, "page") : nil].compactMap { $0 }.joined(separator: " and ")
    }

    /// Settings (06 M-SYS-02), Notifications and Reminders (M-SYS-05), then Sign out.
    @ViewBuilder private var accountItems: some View {
        Button("Settings") { tabs.sheet = .settings }
        Button("Notifications") { tabs.sheet = .inbox }
        Button("Reminders") { tabs.sheet = .reminders }
        Button("Sign out") { confirming = true }
    }

    private var signOutQuestion: String {
        unsent.map { "\($0) \($0.hasPrefix("1 ") && !$0.contains(" and ") ? "hasn't" : "haven't") reached the server. Signing out deletes them from this phone." }
            ?? "Sign out of MyTailLog on this phone? The records stay on the server."
    }

    var body: some View {
        Group {
            if switchesAircraft, let status, !status.aircraft.isEmpty {
                Menu {
                    ForEach(status.aircraft) { a in
                        Button { status.select(a.id) } label: {
                            if a.id == status.currentId { SwiftUI.Label(a.tailNumber, systemImage: "checkmark") } else { Text(a.tailNumber) }
                        }
                    }
                    Button { tabs.hangarOpen = true } label: { SwiftUI.Label("All aircraft", systemImage: "airplane") }
                    Divider()
                    accountItems
                } label: { label }
                .accessibilityHint("Switch aircraft, settings, notifications, reminders or sign out")
            } else {
                Menu { accountItems } label: { label }
                    .accessibilityHint("Settings, notifications, reminders or sign out")
            }
        }
        .buttonStyle(.plain)
        .hoverEffect()
        .confirmationDialog(signOutQuestion, isPresented: $confirming, titleVisibility: .visible) {
            if unsent == nil {
                Button("Sign out") { Task { await store.signOut() } }
            } else {
                // 05 §8.6: unsent work is never deleted without saying so.
                Button("Sync now") { Task { await offline?.sync() } }
                Button("Delete them and sign out", role: .destructive) { Task { await store.signOut() } }
            }
            Button(unsent == nil ? "Cancel" : "Keep working", role: .cancel) {}
        }
    }
}
