import SwiftUI
import UIKit

// M-STATUS-06 Mark done and M-STATUS-07 the VOR check log (NAT-03): the date (past only), the meter prefilled from the
// latest reading, the new due as Status will show it, one Save; then what was saved, with Undo while it is still on
// this phone. The change goes through the outbox (`mx.complete`), so it works offline and Status moves after sync.
// The core builds the change and the preview (core:domain markdone/MarkDone.kt); port of Android's MarkDone.kt.
// "Link the logbook entry" points the completion at an entry already on the aircraft (SQL checks it, 0165); a VOR
// check writes its own entry instead.

/// The JSON the core's MarkDoneRequest reads (apps/core/domain markdone/MarkDone.kt).
struct MarkDoneInput: Encodable, Equatable {
    struct Vor: Encodable, Equatable {
        let place: String
        let bearingError: String
        let logbookId: String
        let signature: String
        let notes: String?
    }
    let itemId: String
    let itemLabel: String
    let date: String
    let hours: Double?
    let meter: String
    let vor: Vor?
    var linkEntryId: String? = nil

    var json: String { (try? JSONEncoder().encode(self)).map { String(decoding: $0, as: UTF8.self) } ?? "{}" }
}

/// Today on this phone's calendar (14-decisions K4: the account's time zone follows the phone's).
func localTodayISO(_ now: Date = Date()) -> String {
    let c = Calendar.current.dateComponents([.year, .month, .day], from: now)
    return String(format: "%04d-%02d-%02d", c.year ?? 1970, c.month ?? 1, c.day ?? 1)
}

/// The meter an item counts on: its hours limit's, else the item's own choice, else the engine's default (09 §3.2).
func markDoneMeter(_ item: DueItem, row: Rec?) -> String {
    item.hours?.meter ?? row?.s("meter") ?? ((item.kind ?? row?.s("kind")) == "oil_change" ? "hobbs" : "tach")
}

/// A logbook the VOR check can be written in.
struct LogbookChoice: Equatable {
    let id: String
    let name: String
    let type: String?
}

struct MarkDoneSheet: View {
    let recs: Recs
    let item: DueItem
    /// This phone's logbooks (the mirror's, else Logbooks'), for the VOR entry.
    let logbooks: [LogbookChoice]
    @Environment(\.dismiss) private var dismiss
    @State private var date: String? = localTodayISO()
    @State private var hours = ""
    @State private var place = ""
    @State private var bearing = ""
    @State private var signature = ""
    @State private var notes = ""
    @State private var logbookId = ""
    @State private var linkEntryId: String?
    @State private var problem: String?
    @State private var saved = false
    @State private var mutationId = newId()
    @State private var loaded = false

    private var itemId: String { String(item.key.dropFirst(3)) }
    private var row: Rec? { recs.rec("maintenance_item", itemId) }
    private var isVor: Bool { (item.kind ?? row?.s("kind")) == "vor" }
    private var meter: String { markDoneMeter(item, row: row) }
    private var latest: Double? { recs.meterReading(meter).value }

    private var request: MarkDoneInput {
        let v = hours.trimmingCharacters(in: .whitespaces)
        return MarkDoneInput(
            itemId: itemId, itemLabel: item.label, date: date ?? "", hours: v.isEmpty ? nil : (num(v) ?? -1), meter: meter,
            vor: isVor ? MarkDoneInput.Vor(place: place, bearingError: bearing, logbookId: logbookId, signature: signature,
                               notes: notes.isEmpty ? nil : notes) : nil,
            linkEntryId: isVor ? nil : linkEntryId)
    }

    private var dirty: Bool { date != localTodayISO() || !place.isEmpty || !bearing.isEmpty || !signature.isEmpty || !notes.isEmpty || linkEntryId != nil }

    var body: some View {
        Group {
            if saved {
                MarkDoneSaved(recs: recs, item: item, mutationId: mutationId, vor: isVor, date: date ?? "") { dismiss() }
            } else {
                RecSheet(title: isVor ? "VOR check" : "Mark done", dirty: dirty) { form }
            }
        }
        .onAppear(perform: prefill)
    }

    @ViewBuilder private var form: some View {
        Text(item.label).dFont(.heading).foregroundStyle(Tokens.Colors.ink).accessibilityAddTraits(.isHeader)
            .padding(.top, Tokens.Space.s3)
        if let done = item.lastDoneText { Note("Last done \(done)") } else { Note("Never recorded") }
        DateRow(label: "Done on", date: $date)
        TextBox(label: meterName(meter), text: $hours, number: true, placeholder: "Meter reading")
        if let latest { Note("Latest reading \(fmt1(latest)). Leave it as is if the aircraft hasn't flown since.") }
        if let warning { Note(warning) }
        if isVor {
            vorFields
        } else {
            EntryChoice(recs: recs, label: "Logbook entry", selected: $linkEntryId, allowNone: "None linked")
            Note("Link the entry that records this work, if it's already in your logbooks.")
        }
        preview
        if let problem { Note(problem, alarm: true).padding(.top, Tokens.Space.s2).accessibilityAddTraits(.isStaticText) }
        Button(isVor ? "Save the VOR check" : "Save", action: save)
            .buttonStyle(.primary)
            .padding(.top, Tokens.Space.s4)
        Note(recs.online ? "Status moves once this reaches the server." : "Saved on this phone. Status moves once it uploads.")
            .padding(.top, Tokens.Space.s2)
    }

    /// 14 CFR 91.171(d): date, place, bearing error and the owner's signature, written as a logbook entry.
    @ViewBuilder private var vorFields: some View {
        GroupHeader(title: "The 91.171(d) record")
        TextBox(label: "Place", text: $place, placeholder: "KBED VOT, or a radial and fix")
        TextBox(label: "Bearing error", text: $bearing, placeholder: "+2°")
        if !logbooks.isEmpty {
            ChoiceRow(label: "Logbook", options: logbooks.map { ($0.id, $0.name) }, selection: $logbookId)
        } else {
            Note("Add a logbook on the web first: the check is written as a logbook entry.", alarm: true)
        }
        TextBox(label: "Your name", text: $signature, placeholder: "Type your name to sign")
        Note("Typing your name signs the entry, as 91.171(d) asks.")
        TextBox(label: "Notes", text: $notes, lines: 2)
    }

    /// The new due as Status will show it once this syncs (the core's preview over this phone's copy). The core reads the
    /// mirror once per sheet (keyed by the mutation id) and re-runs the engine only when the date, meter, link, logbook or
    /// typed name changes, so this stays cheap on every render.
    @ViewBuilder private var preview: some View {
        if let after = recs.offline.markDonePreview(aircraftId: recs.id, id: mutationId, request: request.json, today: localTodayISO()) {
            GroupHeader(title: "After this")
            RecRow(after.calendarDue ?? after.hoursDue ?? "No limit to count from", lines: after.calendarDue != nil ? [after.hoursDue].compactMap { $0 } : []) {
                StatusMark(kind: markKind(after.status), label: statusWord(after.status), compact: true)
            }
        }
    }

    private var warning: String? {
        if let d = date, let last = item.lastDone?.date, d < last { return "That's before the last time it was done, \(longDate(last)). Status will count this date." }
        if let h = num(hours), let latest, h < latest { return "That's lower than the last reading, \(fmt1(latest)). Check the meter." }
        return nil
    }

    private func prefill() {
        guard !loaded else { return }
        loaded = true
        if let latest { hours = fmt1(latest) }
        // A VOR check belongs in the avionics log, else the aircraft (airframe) log, else whatever exists.
        logbookId = (logbooks.first { $0.type == "avionics" } ?? logbooks.first { $0.type == "airframe" } ?? logbooks.first)?.id ?? ""
    }

    private func save() {
        problem = recs.offline.markDone(id: mutationId, aircraftId: recs.id, itemId: itemId, request: request.json, today: localTodayISO())
        if problem == nil {
            UINotificationFeedbackGenerator().notificationOccurred(.success)
            saved = true
        } else {
            UINotificationFeedbackGenerator().notificationOccurred(.error)
            UIAccessibility.post(notification: .announcement, argument: problem)
        }
    }
}

/// "Tach", "Hobbs", "Airframe".
func meterName(_ meter: String) -> String { meter.prefix(1).uppercased() + meter.dropFirst() }

/// What one Save wrote, with Undo while the change is still on this phone; Status refreshes once it has landed.
private struct MarkDoneSaved: View {
    let recs: Recs
    let item: DueItem
    let mutationId: String
    let vor: Bool
    let date: String
    let done: () -> Void
    /// Undo took the change out of the outbox here: gone, but not landed, so Status needn't refresh.
    @State private var undoneHere = false

    private var waiting: OutboxItem? { recs.offline.items.first { $0.id == mutationId } }

    /// The 91.171(d) record exists once the entry is on the server; until then it is on this phone; a refusal has none.
    private var vorLine: String? {
        guard vor, !undoneHere else { return nil }
        guard let w = waiting else { return "A log entry was saved with the place, the bearing error and your name, as 91.171(d) requires." }
        return w.status == "refused" ? nil
            : "The log entry with the place, the bearing error and your name is saved on this phone. It becomes your 91.171(d) record once it reaches the server."
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: Tokens.Space.s2) {
                    Icon("circle-check", size: 28).foregroundStyle(Tokens.Colors.ink).accessibilityHidden(true)
                    Text("\(item.label) marked done \(longDate(date)).").dFont(.lede).foregroundStyle(Tokens.Colors.ink)
                        .fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader)
                    if let vorLine { Lede(vorLine) }
                    if undoneHere {
                        Note("Mark done taken back.")
                    } else if let w = waiting {
                        Note(w.status == "refused" ? (w.error ?? "Refused by the server.") : recs.online
                             ? "Sending now. Status moves once it lands." : "On this phone. It uploads when you have signal, then Status moves.",
                             alarm: w.status == "refused")
                    } else {
                        Note("On the server. Status is up to date.")
                    }
                }
                .padding(Tokens.Space.s4)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .background(Tokens.Colors.leaf)
            .safeAreaInset(edge: .bottom) {
                HStack(spacing: Tokens.Space.s2) {
                    if let w = waiting, w.status != "sending" {
                        Button { undo() } label: { Label { Text("Undo") } icon: { Icon("undo-2", size: 18) } }.buttonStyle(.secondary)
                    }
                    Button("Done", action: done).buttonStyle(.primary)
                }
                .padding(Tokens.Space.s4).background(Tokens.Colors.leaf)
            }
            .navigationTitle("Saved")
            .navigationBarTitleDisplayMode(.inline)
        }
        .presentationBackground(Tokens.Colors.leaf)
        .onChange(of: waiting == nil) { _, gone in if gone && !undoneHere { recs.refreshStatus() } }
    }

    private func undo() {
        undoneHere = true
        recs.offline.discard(mutationId)
        recs.say("Mark done taken back.")
        done()
    }
}
