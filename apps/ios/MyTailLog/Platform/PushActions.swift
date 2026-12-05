import Foundation
import SwiftUI
import UIKit
import UserNotifications

// Push depth (05 §10.2, 06 M-SCAN-04 and M-SYS-04; NAT-12, NAT-20): the notification categories the server's pushes
// name (apps/web lib/pushPayload.ts), what each action does, the background "Remind me" that queues `reminder.snooze`
// in the outbox (so it works offline), the silent-push pull, and the permission primer. Port of Android's PushActions.kt.

enum PushCategory {
    static let due = "DUE"
    static let dueMany = "DUE_MANY"
    static let visit = "VISIT"
    static let pagesRead = "PAGES_READ"

    enum Action {
        static let markDone = "MARK_DONE"
        static let remindWeek = "REMIND_WEEK"
        static let remindFriday = "REMIND_FRIDAY"
        static let review = "REVIEW"
        static let openPage = "OPEN_PAGE"
        static let planVisit = "PLAN_VISIT"
        static let later = "LATER"
    }

    /// Foreground actions open the app at the push's link; Remind me runs in the background within the system's time.
    /// Mark done opens the item: a completion needs the date, the meter and the entry, so nothing completes from the
    /// lock screen.
    static var all: Set<UNNotificationCategory> {
        let markDone = UNNotificationAction(identifier: Action.markDone, title: "Mark done", options: [.foreground])
        let week = UNNotificationAction(identifier: Action.remindWeek, title: "Remind me in a week", options: [])
        let friday = UNNotificationAction(identifier: Action.remindFriday, title: "Remind me Friday", options: [])
        let review = UNNotificationAction(identifier: Action.review, title: "Review", options: [.foreground])
        let openPage = UNNotificationAction(identifier: Action.openPage, title: "Open the page", options: [.foreground])
        let plan = UNNotificationAction(identifier: Action.planVisit, title: "Plan the visit", options: [.foreground])
        let later = UNNotificationAction(identifier: Action.later, title: "Later", options: [])
        return [
            UNNotificationCategory(identifier: due, actions: [markDone, week, openPage], intentIdentifiers: []),
            UNNotificationCategory(identifier: dueMany, actions: [week, review], intentIdentifiers: []),
            UNNotificationCategory(identifier: visit, actions: [plan, friday], intentIdentifiers: []),
            UNNotificationCategory(identifier: pagesRead, actions: [review, later], intentIdentifiers: []),
        ]
    }
}

/// One item a reminder lists: what "Remind me" snoozes (apps/web lib/writes/reminders.ts).
struct PushItem: Equatable, Sendable {
    let itemKey: String
    let dueSignature: String
}

/// "Remind me in a week" and "Remind me Friday".
enum SnoozeFor: Equatable, Sendable { case week, friday }

/// What a notification response does.
enum PushResponse: Equatable, Sendable {
    case open
    case snooze(SnoozeFor)
    case dismiss
}

enum PushActions {
    /// The action the owner chose, as what the app does with it.
    static func response(_ actionIdentifier: String) -> PushResponse {
        switch actionIdentifier {
        case PushCategory.Action.remindWeek: .snooze(.week)
        case PushCategory.Action.remindFriday: .snooze(.friday)
        case PushCategory.Action.later, UNNotificationDismissActionIdentifier: .dismiss
        default: .open // the notification itself, Mark done, Open the page, Review, Plan the visit
        }
    }

    /// The items JSON a reminder carries (`[{itemKey, dueSignature}]`); anything unreadable is left out.
    static func items(_ userInfo: [AnyHashable: Any]) -> [PushItem] {
        guard let raw = userInfo["items"] as? String,
              let array = (try? JSONSerialization.jsonObject(with: Data(raw.utf8))) as? [[String: Any]] else { return [] }
        return array.compactMap { o in
            guard let key = o["itemKey"] as? String, let sig = o["dueSignature"] as? String else { return nil }
            return PushItem(itemKey: key, dueSignature: sig)
        }
    }

    /// Whether a push has a change behind it for the phone to pull (05 §6.7): the silent `sync`, and the alerts that
    /// come with `content-available`.
    static func shouldPull(_ userInfo: [AnyHashable: Any]) -> Bool {
        if let kind = userInfo["kind"] as? String, ["sync", "due", "visit", "reading_done"].contains(kind) { return true }
        guard let aps = userInfo["aps"] as? [AnyHashable: Any], let flag = aps["content-available"] else { return false }
        return (flag as? NSNumber)?.intValue == 1
    }

    /// When a snooze ends, 09:00 on this phone's clock: a week from today, or the coming Friday (next week's when today
    /// is Friday), as the server's comingFriday0900 (apps/web lib/reminders.ts) works it out for the inbox.
    static func snoozeUntil(_ f: SnoozeFor, now: Date, calendar: Calendar) -> Date {
        let today = calendar.startOfDay(for: now)
        let day: Date
        switch f {
        case .week:
            day = calendar.date(byAdding: .day, value: 7, to: today) ?? today
        case .friday:
            // The next midnight that starts a Friday after now: tomorrow on a Thursday, next week's on a Friday.
            day = calendar.nextDate(after: now, matching: DateComponents(weekday: 6), matchingPolicy: .nextTime) ?? today
        }
        return calendar.date(bySettingHour: 9, minute: 0, second: 0, of: day) ?? day
    }

    /// "Reminder moved to Nov 25." (05 §10.2).
    static func snoozedText(_ until: Date, count: Int, zone: TimeZone) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = zone
        f.dateFormat = "MMM d"
        let day = f.string(from: until)
        return count == 1 ? "Reminder moved to \(day)." : "\(count) reminders moved to \(day)."
    }

    /// The `reminder.snooze` payloads for [items] (apps/web lib/writes/reminders.ts).
    static func snoozePayloads(_ items: [PushItem], until: Date) -> [[String: Any]] {
        let iso = ISO8601DateFormatter()
        iso.formatOptions = [.withInternetDateTime]
        let at = iso.string(from: until)
        return items.map { ["itemKey": $0.itemKey, "dueSignature": $0.dueSignature, "until": at] }
    }

    /// Remind me: queues one `reminder.snooze` per item in the signed-in user's outbox (it pushes when there is
    /// signal) and replaces the notification with where the reminder went. If the store refuses an item partway, the
    /// note counts only the items actually queued. Returns whether anything was queued.
    @MainActor
    static func snooze(_ f: SnoozeFor, aircraftId: String?, items: [PushItem], requestId: String, thread: String,
                       store: OfflineStore?, now: Date = .now, calendar: Calendar = .current,
                       postNotification: (UNNotificationRequest) async throws -> Void = { try await UNUserNotificationCenter.current().add($0) }) async -> Bool {
        guard let store, let aircraftId, !items.isEmpty else { return false }
        let until = snoozeUntil(f, now: now, calendar: calendar)
        var queued = 0
        for payload in snoozePayloads(items, until: until) {
            do {
                try store.enqueue(type: "reminder.snooze", aircraftId: aircraftId, payload: payload, label: "Reminder moved")
                queued += 1
            } catch {
                break
            }
        }
        guard queued > 0 else { return false }
        let content = UNMutableNotificationContent()
        content.title = snoozedText(until, count: queued, zone: calendar.timeZone)
        content.threadIdentifier = thread
        // Same identifier: the delivered reminder is replaced, not joined by a second one.
        try? await postNotification(UNNotificationRequest(identifier: requestId, content: content, trigger: nil))
        // Within the action's background time; offline it stays in the outbox for the next sync.
        _ = await store.sync()
        return true
    }
}

// MARK: Permission primer (06 M-SYS-04)

enum PermissionPrimer {
    /// Set once the primer has been answered, either way: the app never asks again on its own (M-SYS-04 "no repeat").
    static let seenKey = "push.primerSeen"

    /// The primer shows only when the system would actually ask, the owner hasn't answered it, reminders are on for this
    /// phone and there is something to be reminded of: the first tracked item exists. Never at session start for its own
    /// sake, and never without the primer before the system prompt.
    nonisolated static func shows(signedIn: Bool, phoneOn: Bool, authorization: UNAuthorizationStatus?, seen: Bool,
                                  hasItem: Bool) -> Bool {
        signedIn && phoneOn && authorization == .notDetermined && !seen && hasItem
    }
}

/// "Reminders that carry the whole answer" (M-SYS-04): the primer, then the system prompt.
struct PermissionPrimerView: View {
    let allow: () -> Void
    let notNow: () -> Void

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Tokens.Space.s4) {
                Text("Reminders that carry the whole answer").dFont(.boardTitle).foregroundStyle(Tokens.Colors.ink)
                    .accessibilityAddTraits(.isHeader)
                Lede("We'll tell you before something comes due, with the date, who did it last and the page. One reminder per item per due cycle. You can change this any time.")
                Button("Turn on reminders", action: allow).buttonStyle(.primary)
                    .accessibilityIdentifier("primer.allow")
                Button("Not now", action: notNow).buttonStyle(.secondary)
                    .accessibilityIdentifier("primer.notNow")
            }
            .padding(Tokens.Space.s6)
            .frame(maxWidth: 520, alignment: .leading)
            .frame(maxWidth: .infinity)
        }
        .background(Tokens.Colors.leaf.ignoresSafeArea())
        .interactiveDismissDisabled()
    }
}
