import SwiftUI

// 06 M-HANGAR-01 Hangar, M-HANGAR-02 Add an aircraft, M-HANGAR-03 First setup, on the setup board. All online.

/// Where first setup is running: the aircraft just enrolled.
struct SetupTarget: Identifiable, Equatable {
    let id: String
    let tail: String
    /// The account's first aircraft: setup asks the optional "How did you hear" (a new owner, as on the web).
    let first: Bool
}

/// Wraps the signed-in shell: the hangar while there is no aircraft of the owner's (or when the switcher's "All
/// aircraft" sets `tabs.hangarOpen`), Add an aircraft over it, and first setup after an enrolment.
struct HangarGate<Content: View>: View {
    let aircraft: [AircraftAccess]
    let currentTail: String?
    /// The aircraft list has arrived (an empty one included).
    let loaded: Bool
    let online: Bool
    let service: HangarService
    let loadStatus: @Sendable (String) async throws -> StatusSnapshot
    let select: (String) -> Void
    let refresh: () -> Void
    var today: String = todayISO()
    var newId: () -> String = { UUID().uuidString.lowercased() }
    /// Owner decision 8: the server's worst status per aircraft (the last copy kept, marked stale, without signal).
    var loadSummary: @Sendable () async -> HangarSummary? = { nil }
    @ViewBuilder var content: Content
    @Environment(TabModel.self) private var tabs
    /// Nil until it arrives: the hangar keeps its role order and shows no marks meanwhile.
    @State private var summary: HangarSummary?
    @State private var lookingAround = false
    @State private var adding = false
    @State private var setup: SetupTarget?

    private var showingHangar: Bool {
        setup == nil && (tabs.hangarOpen || (HangarRules.needsHangar(aircraft: aircraft, loaded: loaded) && !lookingAround))
    }

    var body: some View {
        Group {
            if let setup {
                FirstSetupScreen(service: service, target: setup, loadStatus: loadStatus, today: today, startPage: {
                    self.setup = nil
                    tabs.hangarOpen = false
                    tabs.selected = .books
                    tabs.requestScan()
                    refresh()
                }) {
                    self.setup = nil
                    tabs.hangarOpen = false
                    refresh()
                }
            } else if HangarRules.needsHangar(aircraft: aircraft, loaded: loaded) && !lookingAround {
                // On launch with no aircraft of the owner's, the hangar is the whole screen (there is no shell yet).
                HangarScreen(aircraft: HangarRules.statusOrder(aircraft, summary: summary), online: online, summary: summary,
                             close: tabs.hangarOpen && currentTail != nil ? { tabs.hangarOpen = false } : nil,
                             open: { id in tabs.hangarOpen = false; lookingAround = true; select(id) },
                             add: { adding = true })
            } else {
                // The switcher's "All aircraft" covers the shell instead of replacing it, so each tab keeps its stack and
                // scroll (06 M-HANGAR-01). Under the cover the shell is hidden from VoiceOver and takes no touches.
                ZStack {
                    content
                        .accessibilityHidden(tabs.hangarOpen)
                        .allowsHitTesting(!tabs.hangarOpen)
                    if tabs.hangarOpen {
                        HangarScreen(aircraft: HangarRules.statusOrder(aircraft, summary: summary), online: online, summary: summary,
                                     close: currentTail != nil ? { tabs.hangarOpen = false } : nil,
                                     open: { id in tabs.hangarOpen = false; lookingAround = true; select(id) },
                                     add: { adding = true })
                            .accessibilityAddTraits(.isModal)
                    }
                }
            }
        }
        // Read each time the hangar shows, again when the aircraft list changes under it, and when signal comes or goes
        // (so the "Last known statuses" note leaves once the server answers).
        .task(id: "\(showingHangar)|\(online)|\(aircraft.map(\.id).joined(separator: ","))") {
            guard showingHangar, let s = await loadSummary() else { return }
            summary = s
        }
        .sheet(isPresented: $adding) {
            AddAircraftSheet(service: service, known: aircraft, online: online, newId: newId,
                             open: { id in adding = false; tabs.hangarOpen = false; lookingAround = true; select(id) },
                             added: { a in
                                 let first = !aircraft.contains { $0.role == .owner && !$0.isDemo }
                                 adding = false
                                 setup = SetupTarget(id: a.id, tail: a.tailNumber, first: first)
                                 select(a.id) // Status starts loading the new aircraft while setup runs
                             })
        }
    }
}

/// The setup board's header: the title at board size, and Close when there is somewhere to go back to.
private struct BoardTop: View {
    let title: String
    var close: (() -> Void)?

    var body: some View {
        VStack(alignment: .leading, spacing: Tokens.Space.s1) {
            if let close {
                Button("Close", action: close).buttonStyle(.quiet).foregroundStyle(Section.setup.onBoard)
            }
            Text(title).dFont(.boardTitle).foregroundStyle(Section.setup.onBoard).lineLimit(2).accessibilityAddTraits(.isHeader)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.top, Tokens.Space.s2)
        .padding(.horizontal, Tokens.Space.s4)
        .padding(.bottom, Tokens.Space.s4)
    }
}

/// M-HANGAR-01: every aircraft the owner can open, and **Add an aircraft** pinned at the foot.
struct HangarScreen: View {
    let aircraft: [AircraftAccess]
    let online: Bool
    /// With a summary each row carries its worst StatusMark and Verdict line; `aircraft` arrives in hangar order.
    var summary: HangarSummary?
    var close: (() -> Void)?
    let open: (String) -> Void
    let add: () -> Void

    var body: some View {
        VStack(spacing: 0) {
            BoardTop(title: "Hangar", close: close)
            PhoneLeaf {
                let own = aircraft.filter { !$0.isDemo }
                if own.isEmpty {
                    Text("No aircraft yet.").dFont(.heading, weight: 800).foregroundStyle(Tokens.Colors.ink).accessibilityAddTraits(.isHeader)
                    Lede("Add your aircraft, photograph one maintenance page, then review your first entry. Start with your last annual; the rest of the logbooks can wait.")
                    if let demo = aircraft.first(where: \.isDemo) {
                        Note("The demo aircraft \(demo.tailNumber) is here to look around.")
                        Button("Look around the demo") { open(demo.id) }.buttonStyle(.quiet)
                    }
                } else {
                    if let summary, summary.stale {
                        Note("Last known statuses, from \(HangarRules.asOfText(summary.asOf)). This phone couldn't reach MyTailLog to update them.")
                    }
                    VStack(spacing: 0) {
                        ForEach(Array(aircraft.enumerated()), id: \.element.id) { i, a in
                            if i > 0 { Rectangle().fill(Tokens.Colors.ink).frame(height: 2) }
                            HangarRow(aircraft: a, status: summary?.status(a.id)) { open(a.id) }
                        }
                    }
                }
            }
            VStack(alignment: .leading, spacing: Tokens.Space.s1) {
                Button { add() } label: { Label { Text("Add an aircraft") } icon: { Icon("plus", size: 18) } }
                    .buttonStyle(.primary).disabled(!online)
                if !online { Text("Adding an aircraft needs signal.").dFont(.small).foregroundStyle(Section.setup.onBoard) }
            }
            .padding(Tokens.Space.s4)
        }
        .background(Section.setup.board.ignoresSafeArea())
        .environment(\.section, .setup)
    }
}

private struct HangarRow: View {
    let aircraft: AircraftAccess
    /// Nil when there is no summary at all (no mark); unknown when the summary doesn't name this aircraft.
    let status: HangarStatusRow?
    let action: () -> Void

    private var verdict: String? {
        guard let v = status?.verdict?.trimmingCharacters(in: .whitespacesAndNewlines), !v.isEmpty else { return nil }
        return v
    }

    private var oldest: String? { status?.oldestOverdue.map { "Overdue longest: \($0)" } }

    /// "N900OD, Overdue. 2 items are overdue. Overdue longest: Transponder check. Shared with you as an editor".
    var spoken: String {
        guard let status else { return "\(aircraft.tailNumber), \(line)" }
        let said = [status.worst.word, verdict.map { $0.hasSuffix(".") ? String($0.dropLast()) : $0 }, oldest].compactMap { $0 }
        return "\(aircraft.tailNumber), \(said.joined(separator: ". ")). \(line)"
    }

    private var line: String {
        if aircraft.isDemo { return "Demo aircraft, read only" }
        switch aircraft.role {
        case .owner: return "Yours"
        case .editor: return "Shared with you as an editor"
        case .viewer: return "Shared with you as a viewer"
        }
    }

    var body: some View {
        Button(action: action) {
            HStack(spacing: Tokens.Space.s3) {
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: Tokens.Space.s2) {
                        Text(aircraft.tailNumber).dFont(.heading, weight: 800).foregroundStyle(Tokens.Colors.ink)
                        if aircraft.isDemo {
                            Text("Demo").dFont(.caption, weight: 700).foregroundStyle(Tokens.Colors.ink)
                                .padding(.horizontal, 6).padding(.vertical, 2)
                                .overlay(RoundedRectangle(cornerRadius: Tokens.Radius.s).strokeBorder(Tokens.Colors.controlBorder, lineWidth: 1))
                        }
                    }
                    if let status {
                        StatusMark(kind: status.worst.mark, label: status.worst.word, compact: true).padding(.top, Tokens.Space.s1)
                        if let verdict { Text(verdict).dFont(.small).foregroundStyle(Tokens.Colors.ink).lineLimit(2) }
                        if let oldest { Text(oldest).dFont(.caption).foregroundStyle(Tokens.Colors.ink2).lineLimit(1) }
                    }
                    Text(line).dFont(.small).foregroundStyle(Tokens.Colors.ink3)
                }
                Spacer(minLength: 0)
                Icon("chevron-right").foregroundStyle(Tokens.Colors.ink3)
            }
            .frame(minHeight: 72)
            .contentShape(Rectangle())
        }
        .buttonStyle(RowButtonStyle())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(spoken)
        .accessibilityIdentifier("hangar-row-\(aircraft.tailNumber)")
        .accessibilityHint("Opens its Status")
        .accessibilityAddTraits(.isButton)
    }
}

/// M-HANGAR-02: tail → the FAA registry → confirm → enrol. Nothing is created until **That's my aircraft** (or **Add N…
/// anyway** on a registry miss). The client id is kept across retries, so a lost reply never makes a second aircraft.
struct AddAircraftSheet: View {
    let service: HangarService
    let known: [AircraftAccess]
    let online: Bool
    var newId: () -> String = { UUID().uuidString.lowercased() }
    let open: (String) -> Void
    let added: (EnrolledAircraft) -> Void

    private enum Lookup: Equatable { case enter, looking, found(RegistryRecord), missing, already(id: String, tail: String) }

    @State private var typed = ""
    @State private var lookup: Lookup = .enter
    @State private var error: String?
    @State private var adding = false
    @State private var make = ""
    @State private var model = ""
    @State private var year = ""
    @State private var serial = ""
    /// The enrol idempotency key and the tail it was made for. A new tail gets a new key, so a lost reply for one tail
    /// never makes a later, different tail's enrol replay the first one.
    @State private var enrolId: String?
    @State private var enrolTail: String?
    @FocusState private var tailFocused: Bool

    private var tail: String { HangarRules.normalizeTail(typed) }

    var body: some View {
        RecSheet(title: "Add an aircraft", dirty: adding, discardWhat: "aircraft") {
            VStack(alignment: .leading, spacing: 4) {
                Text("Tail number").dFont(.small, weight: 700).foregroundStyle(Tokens.Colors.ink2)
                TextField("Tail number", text: $typed)
                    .labelsHidden()
                    .font(.system(size: 22, weight: .bold))
                    .textInputAutocapitalization(.characters)
                    .autocorrectionDisabled()
                    .keyboardType(.asciiCapable)
                    .submitLabel(.search)
                    .onSubmit { if online { lookUp() } }
                    .focused($tailFocused)
                    .disabled(adding)
                    .foregroundStyle(Tokens.Colors.ink)
                    .padding(.horizontal, Tokens.Space.s3)
                    .frame(minHeight: 52)
                    .overlay(RoundedRectangle(cornerRadius: Tokens.Radius.m).strokeBorder(Tokens.Colors.controlBorder, lineWidth: 1))
                    .accessibilityLabel("Tail number")
                    .onChange(of: typed) { if lookup != .looking { lookup = .enter } }
            }
            .padding(.vertical, Tokens.Space.s3)

            if lookup == .enter || lookup == .looking {
                Button { lookUp() } label: {
                    HStack(spacing: Tokens.Space.s2) {
                        if lookup == .looking { ProgressView().tint(Tokens.Colors.ink) }
                        Text(lookup == .looking ? "Looking it up" : "Look it up")
                    }
                }
                .buttonStyle(.secondary)
                .disabled(!online || tail.isEmpty || lookup == .looking)
            }
            if !online { Note("Adding an aircraft needs signal.").padding(.top, Tokens.Space.s1) }
            if let error { Note(error, alarm: true).padding(.top, Tokens.Space.s2).accessibilityAddTraits(.updatesFrequently) }

            switch lookup {
            case .found(let record):
                Well {
                    HStack(spacing: Tokens.Space.s2) {
                        Icon("circle-check", size: 18).foregroundStyle(Tokens.Colors.ink)
                        Text("Found in the FAA registry").dFont(.small, weight: 700).foregroundStyle(Tokens.Colors.ink)
                    }
                    if let v = record.aircraftLine { keyValue("Aircraft", v) }
                    if let v = record.serialNumber { keyValue("Serial", v) }
                    if let v = record.engineLine { keyValue("Engine", v) }
                    if let v = record.registrantName { keyValue("Registered to", v) }
                }
                .padding(.top, Tokens.Space.s3)
                logbooksNote
                confirmButton("That's my aircraft") { enrol(record, nil) }
                Button("Try another tail number") { typed = ""; lookup = .enter; tailFocused = true }.buttonStyle(.quiet).disabled(adding)
            case .missing:
                Note("The FAA registry has no match for \(tail) right now. You can add it anyway and fill in the details.").padding(.vertical, Tokens.Space.s2)
                TextBox(label: "Make", text: $make)
                TextBox(label: "Model", text: $model)
                TextBox(label: "Year", text: $year, number: true)
                TextBox(label: "Serial number", text: $serial)
                logbooksNote
                confirmButton("Add \(tail) anyway") {
                    enrol(nil, ManualDetails(make: make.isEmpty ? nil : make, model: model.isEmpty ? nil : model,
                                             year: Int(year.filter(\.isNumber)), serialNumber: serial.isEmpty ? nil : serial))
                }
                Button("Try another tail number") { typed = ""; lookup = .enter; tailFocused = true }.buttonStyle(.quiet).disabled(adding)
            case .already(let id, let t):
                Note("\(t) is already in your hangar.").padding(.vertical, Tokens.Space.s2)
                Button("Open it") { open(id) }.buttonStyle(.primary)
            default:
                EmptyView()
            }
        }
        .onAppear { tailFocused = true }
    }

    private var logbooksNote: some View {
        Note("It starts with five logbooks: Airframe, Engine, Propeller, Avionics and Other. You can rename or add volumes later.")
            .padding(.vertical, Tokens.Space.s2)
    }

    private func keyValue(_ key: String, _ value: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: Tokens.Space.s3) {
            Text(key).dFont(.small).foregroundStyle(Tokens.Colors.ink3).frame(minWidth: 96, alignment: .leading)
            Text(value).dFont(.small, weight: 600).foregroundStyle(Tokens.Colors.ink)
        }
        .accessibilityElement(children: .combine)
    }

    private func confirmButton(_ title: String, _ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: Tokens.Space.s2) {
                if adding { ProgressView().tint(Tokens.Colors.leaf) }
                Text(adding ? "Adding \(tail)" : title)
            }
        }
        .buttonStyle(.primary)
        .disabled(!online || adding)
    }

    private func lookUp() {
        error = nil
        let t = tail
        guard HangarRules.isLookupTail(t) else { error = "Enter a tail number, like N734DM."; return }
        if let mine = known.first(where: { !$0.isDemo && $0.tailNumber.caseInsensitiveCompare(t) == .orderedSame }) {
            lookup = .already(id: mine.id, tail: mine.tailNumber)
            return
        }
        lookup = .looking
        Task {
            do {
                let record = try await service.lookup(t)
                lookup = record.map { .found($0) } ?? .missing
            } catch {
                self.error = "Couldn't reach the FAA registry. Check your signal and try again."
                lookup = .enter
            }
        }
    }

    private func enrol(_ record: RegistryRecord?, _ manual: ManualDetails?) {
        error = nil
        adding = true
        let id = (enrolTail == tail ? enrolId : nil) ?? newId()
        enrolId = id
        enrolTail = tail
        let t = tail
        Task {
            do {
                let a = try await service.enroll(id: id, tail: t, record: record, manual: manual)
                adding = false
                added(a)
            } catch {
                adding = false
                self.error = HangarAPI.refusalMessage(error) ?? "Couldn't add it. Check your signal and try again."
            }
        }
    }
}

/// M-HANGAR-03, the phone version of W-SETUP-01: today's meters, the last annual, then the first Verdict with the
/// reminders switch (on by default from enrolment) and the optional "How did you hear". Each answer saves through
/// POST /api/aircraft/{id}/setup, the same writes as the web; each step can be skipped.
struct FirstSetupScreen: View {
    let service: HangarService
    let target: SetupTarget
    let loadStatus: @Sendable (String) async throws -> StatusSnapshot
    var today: String = todayISO()
    var startPage: (() -> Void)? = nil
    let done: () -> Void

    @State private var step = 1
    @State private var optionalSetup = false
    @State private var tach = ""
    @State private var hobbs = ""
    @State private var month: Int?
    @State private var year = ""
    @State private var day = ""
    @State private var saving = false
    @State private var error: String?

    var body: some View {
        VStack(spacing: 0) {
            BoardTop(title: "Set up \(target.tail)")
            PhoneLeaf {
                if !optionalSetup, let startPage {
                    Text("Start with one page").dFont(.heading, weight: 800).foregroundStyle(Tokens.Colors.ink).accessibilityAddTraits(.isHeader)
                    Note("Photograph your last annual or a recent maintenance sign-off. Read it, then check your first entry beside the original. You can add the rest later.")
                    Button("Photograph one page", action: startPage).buttonStyle(.primary)
                    Button("Add optional readings and dates") { optionalSetup = true }.buttonStyle(.quiet)
                    Button("Explore on my own", action: done).buttonStyle(.quiet)
                } else {
                    StepDots(step: step, of: 3)
                    switch step {
                    case 1: meters
                    case 2: annual
                    default: FirstVerdict(service: service, target: target, loadStatus: loadStatus, done: done)
                    }
                }
            }
        }
        .background(Section.setup.board.ignoresSafeArea())
        .environment(\.section, .setup)
        .onAppear { if year.isEmpty { year = String(today.prefix(4)) } }
    }

    @ViewBuilder private var meters: some View {
        Text("What do the meters read today?").dFont(.heading, weight: 800).foregroundStyle(Tokens.Colors.ink).accessibilityAddTraits(.isHeader)
        VStack(alignment: .leading, spacing: 0) {
            TextBox(label: "Tach", text: $tach, number: true)
            TextBox(label: "Hobbs", text: $hobbs, number: true)
            Note("Hour items count down from these. Leave Hobbs empty if there isn't one.")
        }
        if let error { Note(error, alarm: true) }
        VStack(spacing: Tokens.Space.s1) {
            saveButton("Next") {
                let t = Double(tach.replacingOccurrences(of: ",", with: ".")), h = Double(hobbs.replacingOccurrences(of: ",", with: "."))
                let service = service, id = target.id
                // A retry after a lost reply records a second manual reading of the same values; accepted for 2.0.
                if t == nil && h == nil { step += 1 } else { save { try await service.saveMeters(aircraftId: id, tach: t, hobbs: h) } }
            }
            Button("Skip for now") { error = nil; step += 1 }.buttonStyle(.quiet).disabled(saving)
        }
    }

    @ViewBuilder private var annual: some View {
        Text("When was the last annual?").dFont(.heading, weight: 800).foregroundStyle(Tokens.Colors.ink).accessibilityAddTraits(.isHeader)
        Note("Usually the last inspection entry in the airframe logbook, signed by an IA.")
        Text("Month").dFont(.small, weight: 700).foregroundStyle(Tokens.Colors.ink2)
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 72), spacing: Tokens.Space.s1)], spacing: Tokens.Space.s1) {
            ForEach(1...12, id: \.self) { m in
                let on = month == m
                Button { month = m } label: {
                    Text(Calendar.current.shortMonthSymbols[m - 1])
                        .dFont(.small, weight: on ? 800 : 600)
                        .foregroundStyle(on ? Tokens.Colors.leaf : Tokens.Colors.ink)
                        .frame(maxWidth: .infinity, minHeight: 44)
                        .background(on ? Tokens.Colors.ink : Tokens.Colors.leaf, in: RoundedRectangle(cornerRadius: Tokens.Radius.m))
                        .overlay(RoundedRectangle(cornerRadius: Tokens.Radius.m).strokeBorder(on ? Tokens.Colors.ink : Tokens.Colors.controlBorder, lineWidth: 1))
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(Calendar.current.monthSymbols[m - 1])
                .accessibilityAddTraits(on ? .isSelected : [])
            }
        }
        HStack(spacing: Tokens.Space.s2) {
            TextBox(label: "Year", text: $year, number: true)
            TextBox(label: "Day (optional)", text: $day, number: true)
        }
        Note("Without a day, the end of the month is used.")
        Note("To read the date from a photo of the sign-off page, scan the airframe logbook after setup.")
        if let error { Note(error, alarm: true) }
        VStack(spacing: Tokens.Space.s1) {
            saveButton("Next") {
                let d = day.trimmingCharacters(in: .whitespaces)
                guard let m = month, let y = Int(year), d.isEmpty || Int(d) != nil,
                      let date = HangarRules.annualDate(year: y, month: m, day: d.isEmpty ? nil : Int(d), today: today) else {
                    error = "Pick a real date on or before today."
                    return
                }
                let service = service, id = target.id
                save { try await service.saveItemDate(aircraftId: id, kind: "annual", date: date) }
            }
            .disabled(month == nil || saving)
            Button("Skip for now") { error = nil; step += 1 }.buttonStyle(.quiet).disabled(saving)
        }
    }

    private func saveButton(_ title: String, _ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: Tokens.Space.s2) {
                if saving { ProgressView().tint(Tokens.Colors.leaf) }
                Text(saving ? "Saving" : title)
            }
        }
        .buttonStyle(.primary)
        .disabled(saving)
    }

    private func save(_ write: @escaping @Sendable () async throws -> Void) {
        error = nil
        saving = true
        Task {
            do {
                try await write()
                saving = false
                step += 1
            } catch {
                saving = false
                self.error = HangarAPI.refusalMessage(error) ?? "That didn't save. Check your signal and try again."
            }
        }
    }
}

private struct StepDots: View {
    let step: Int
    let of: Int
    var body: some View {
        HStack(spacing: 6) {
            ForEach(0..<of, id: \.self) { i in
                Circle().fill(i < step ? Tokens.Colors.ink : Tokens.Colors.controlBorder).frame(width: 8, height: 8)
            }
            Text("Step \(step) of \(of)").dFont(.small).foregroundStyle(Tokens.Colors.ink3).padding(.leading, Tokens.Space.s1)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Step \(step) of \(of)")
        .accessibilityAddTraits(.isHeader)
    }
}

private struct FirstVerdict: View {
    let service: HangarService
    let target: SetupTarget
    let loadStatus: @Sendable (String) async throws -> StatusSnapshot
    let done: () -> Void
    @State private var snapshot: StatusSnapshot?
    @State private var failed = false
    @State private var reminders: Bool?
    @State private var heard: String?
    @State private var error: String?

    var body: some View {
        Text("Your first status").dFont(.heading, weight: 800).foregroundStyle(Tokens.Colors.ink).accessibilityAddTraits(.isHeader)
        if let snapshot {
            Verdict(text: snapshot.verdict.text, emphasis: snapshot.verdict.emphasis)
            ForEach(snapshot.verdict.lines, id: \.self) { Note($0) }
            Note("Your four Part 91 items are set up. Add more in Maintenance.")
        } else if failed {
            Note("Status couldn't be worked out yet. Your answers are saved; open Status to check.")
        } else {
            ProgressView().tint(Tokens.Colors.ink)
        }
        if let on = reminders {
            Toggle(isOn: Binding(get: { on }, set: { next in setReminders(next) })) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Email me before anything comes due").dFont(.bodyStrong).foregroundStyle(Tokens.Colors.ink)
                    Note("You can change the lead time for each item later.")
                }
            }
            .tint(Tokens.Colors.ink)
            .frame(minHeight: 64)
        }
        if let error { Note(error, alarm: true) }
        if target.first {
            Text("How did you hear about MyTailLog?").dFont(.bodyStrong).foregroundStyle(Tokens.Colors.ink).accessibilityAddTraits(.isHeader)
            if heard != nil {
                Note("Thanks.")
            } else {
                Note("Optional. It helps us know what works.")
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 140), spacing: Tokens.Space.s1)], alignment: .leading, spacing: Tokens.Space.s1) {
                    ForEach(HangarRules.heardAbout, id: \.key) { option in
                        Button(option.label) {
                            heard = option.key
                            // Optional and best effort, like the web's card: a lost answer is not worth an error.
                            let service = service
                            Task { try? await service.heardAbout(option.key) }
                        }
                        .buttonStyle(.secondary)
                    }
                }
            }
        }
        Button("Open Status", action: done).buttonStyle(.primary).padding(.top, Tokens.Space.s3)
            .task(id: target.id) {
                do { snapshot = try await loadStatus(target.id) } catch { failed = true }
            }
            .task(id: "reminders-\(target.id)") {
                reminders = try? await service.reminders()
            }
    }

    private func setReminders(_ next: Bool) {
        reminders = next
        error = nil
        let service = service
        Task {
            do { try await service.setReminders(next) } catch {
                reminders = !next
                self.error = "That didn't save. Check your signal and try again."
            }
        }
    }
}
