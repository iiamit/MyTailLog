import SwiftUI
import UIKit

/// "3 changes and 2 pages" not yet on the server, or nil (the 05 §8.6 guard's words).
@MainActor func unsentSummary(_ offline: OfflineStore?) -> String? {
    guard let offline else { return nil }
    let c = offline.items.count + offline.heldDocuments.count, p = offline.heldPages.count
    guard c + p > 0 else { return nil }
    return [c > 0 ? SyncBars.plural(c, "change") : nil, p > 0 ? SyncBars.plural(p, "page") : nil].compactMap { $0 }.joined(separator: " and ")
}

/// What the shell hands the Settings sheet for the signed-in user.
struct SettingsLinks {
    let email: String?
    let offline: OfflineStore?
    let account: AccountAPI
    let signInMethods: @MainActor () async -> [String]
    let onDeleted: @MainActor () async -> Void
    let onSignOut: @MainActor () async -> Void
}

/// M-SYS-02 Settings (06), the rows this build supports: Account and its sign-in methods (read-only; connecting another
/// is done on the website), Appearance, Notifications and Reminders, On this phone (storage, clear the cache, the cache
/// limit), Sync (Sync now, Rebuild from the server), Help, About and diagnostics, then Sign out and Delete my account.
struct SettingsScreen: View {
    let email: String?
    let offline: OfflineStore?
    let account: AccountAPI
    var appVersion = SettingsScreen.versionText
    var signInMethods: @MainActor () async -> [String] = { [] }
    var openNotifications: (() -> Void)?
    var openReminders: (() -> Void)?
    /// The account is gone on the server: forget the session; RootView wipes the phone as sign-out does.
    var onDeleted: @MainActor () async -> Void
    var onSignOut: @MainActor () async -> Void

    @AppStorage(Appearance.key) private var appearance = Appearance.system.rawValue
    @AppStorage(CacheCeiling.key) private var ceiling = CacheCeiling.default.rawValue
    @Environment(\.openURL) private var openURL
    @State private var methods: [String] = []
    @State private var storage: (total: Int, cached: Int)?
    @State private var storageNote: String?
    @State private var syncNote: String?
    @State private var rebuilding = false
    @State private var askRebuild = false
    @State private var showLicences = false
    @State private var copied = false
    @State private var signingOut = false
    @State private var deleting = false

    nonisolated static var versionText: String {
        let v = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "?"
        let b = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "?"
        return "\(v) (\(b))"
    }

    private var online: Bool { !(offline?.isOffline ?? false) }

    var body: some View {
        VStack(alignment: .leading, spacing: Tokens.Space.s2) {
            GroupHeader(title: "Account")
            if let email { Lede("Signed in as \(email)") }
            if !methods.isEmpty { Note("Sign in with: \(methods.map(Self.methodName).joined(separator: ", "))") }
            Note("To connect Apple or Google, sign in on mytaillog.com and open Settings.")

            AIConsentSettings(client: AIConsentClient(apiURL: account.apiURL, token: account.token, http: account.http))

            GroupHeader(title: "Appearance")
            Segments(label: "Appearance", options: Appearance.allCases.map(\.label), selection: Binding(
                get: { Appearance.allCases.firstIndex { $0.rawValue == appearance } ?? 0 },
                set: { appearance = Appearance.allCases[$0].rawValue }))
            Note("Match system follows your phone. Light reads best outdoors. Text follows your phone's size setting.")

            if openNotifications != nil || openReminders != nil {
                GroupHeader(title: "Notifications")
                if let openNotifications { PhoneRow(title: "Notifications", action: openNotifications) }
                if let openReminders { PhoneRow(title: "Reminders", action: openReminders) }
            }

            if let offline {
                GroupHeader(title: "On this phone")
                if let storage { Lede("\(storageText(storage.total)) on this phone · \(storageText(storage.cached)) cached") }
                Button("Clear cached pages") {
                    Task {
                        let freed = await offline.clearCachedPages()
                        storage = offline.storage()
                        storageNote = "Cleared \(storageText(freed)). Pages download again when you open them."
                    }
                }
                .buttonStyle(.secondary)
                if let storageNote { Note(storageNote) }
                Picker("Page cache limit", selection: $ceiling) {
                    ForEach(CacheCeiling.allCases) { Text($0.label).tag($0.rawValue) }
                }
                .pickerStyle(.menu)
                .tint(Tokens.Colors.ink)
                .frame(minHeight: Tokens.Size.phoneTouchMin)
                .onChange(of: ceiling) { offline.trimCache(); storage = offline.storage() }

                GroupHeader(title: "Sync")
                Lede(syncLine(offline))
                if offline.updateRequired != nil {
                    Note("Update MyTailLog to keep syncing. Changes stay on this phone until then.", alarm: true)
                }
                Button("Sync now") { Task { await offline.sync() } }
                    .buttonStyle(.secondary)
                    .disabled(!online || offline.syncing)
                Button(rebuilding ? "Rebuilding" : "Rebuild from the server") { askRebuild = true }
                    .buttonStyle(.secondary)
                    .disabled(!online || rebuilding || offline.updateRequired != nil)
                    .accessibilityIdentifier("settings.rebuild")
                Note(offline.updateRequired != nil ? Self.rebuildGated
                     : online ? "Downloads every record again. Changes on this phone are kept." : "Rebuilding needs signal.")
                if let syncNote { Note(syncNote) }
            }

            GroupHeader(title: "Help")
            PhoneRow(title: "Help and docs") { open("/help") }
            PhoneRow(title: "What's new") { open("/whats-new") }
            PhoneRow(title: "Privacy policy") { open("/privacy") }
            PhoneRow(title: "Licences") { showLicences.toggle() }
            if showLicences {
                ForEach(Self.licences, id: \.self) { Note($0) }
            }

            GroupHeader(title: "About this app")
            Lede("MyTailLog \(appVersion)")
            Note("iOS \(UIDevice.current.systemVersion)")
            Button("Copy diagnostics") {
                copyPlain(diagnostics())
                copied = true
            }
            .buttonStyle(.secondary)
            if copied { Note("Copied. Paste it into your email to MyTailLog support. It holds no records or email address.") }

            alarmRow("Sign out") { signingOut = true }
                .padding(.top, Tokens.Space.s4)
            alarmRow("Delete my account") { deleting = true }
                .accessibilityIdentifier("settings.delete")
        }
        .task {
            methods = await signInMethods()
            storage = offline?.storage()
        }
        .onChange(of: offline?.revision) { storage = offline?.storage() }
        .confirmationDialog("Rebuild this phone's copy?", isPresented: $askRebuild, titleVisibility: .visible) {
            Button("Rebuild") { rebuild() }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Downloads every record again. Changes on this phone are kept.")
        }
        .confirmationDialog(signOutQuestion, isPresented: $signingOut, titleVisibility: .visible) {
            if unsentSummary(offline) == nil {
                Button("Sign out") { Task { await onSignOut() } }
            } else {
                // 05 §8.6: unsent work is never deleted without saying so.
                Button("Sync now") { Task { await offline?.sync() } }
                Button("Delete them and sign out", role: .destructive) { Task { await onSignOut() } }
            }
            Button(unsentSummary(offline) == nil ? "Cancel" : "Keep working", role: .cancel) {}
        }
        .sheet(isPresented: $deleting) {
            DeleteAccountSheet(offline: offline, account: account, onDeleted: onDeleted)
        }
    }

    /// Sign out and Delete my account: alarm text, a full 44pt row (06 M-SYS-02).
    private func alarmRow(_ title: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title).dFont(.bodyStrong).foregroundStyle(Tokens.Colors.alarmText)
                .frame(maxWidth: .infinity, minHeight: Tokens.Size.phoneTouchMin, alignment: .leading)
                .contentShape(Rectangle())
        }
        .buttonStyle(RowButtonStyle())
    }

    private var signOutQuestion: String {
        unsentSummary(offline).map { "\($0) \($0.hasPrefix("1 ") && !$0.contains(" and ") ? "hasn't" : "haven't") reached the server. Signing out deletes them from this phone." }
            ?? "Sign out of MyTailLog on this phone? The records stay on the server."
    }

    private func open(_ path: String) {
        if let url = URL(string: "https://mytaillog.com\(path)") { openURL(url) }
    }

    private func rebuild() {
        guard let offline else { return }
        rebuilding = true
        Task {
            do {
                try await offline.rebuild()
                // The server's first page can raise the gate: nothing on this phone was dropped.
                syncNote = offline.updateRequired != nil ? Self.rebuildGated : "Rebuilt from the server."
            } catch {
                syncNote = "The rebuild didn't finish. Your records are still on the server. Try again when you have signal."
            }
            rebuilding = false
        }
    }

    private func syncLine(_ o: OfflineStore) -> String {
        let last = o.lastSyncAt.map { "Last synced \($0.formatted(date: .abbreviated, time: .shortened))" } ?? "Not synced yet"
        let n = o.items.count + o.heldPages.count + o.heldDocuments.count
        return "\(last) · \(n == 0 ? "nothing waiting" : n == 1 ? "1 change waiting" : "\(n) changes waiting")"
    }

    /// What "Copy diagnostics" puts on the clipboard: the build, the phone and the sync state. No email, ids or records.
    func diagnostics() -> String {
        var lines = ["MyTailLog \(appVersion)", "iOS \(UIDevice.current.systemVersion), \(UIDevice.current.model)"]
        if let o = offline {
            lines.append("Last synced: \(o.lastSyncAt.map { $0.formatted(.iso8601) } ?? "never")")
            lines.append("Online: \(o.isOffline ? "no" : "yes"); syncing: \(o.syncing ? "yes" : "no"); last sync failed: \(o.failed ? "yes" : "no")")
            lines.append("Waiting: \(o.waiting.count); to decide: \(o.conflicts.count); not saved: \(o.refused.count); pages: \(o.heldPages.count)")
            lines.append("Update required: \(o.updateRequired ?? "no")")
        }
        if let storage { lines.append("Storage: \(storageText(storage.total)), cache \(storageText(storage.cached))") }
        return lines.joined(separator: "\n")
    }

    static let rebuildGated = "Update MyTailLog to rebuild this phone's copy. Everything on this phone is kept until then."

    static func methodName(_ m: String) -> String {
        switch m {
        case "email": "Email"
        case "apple": "Apple"
        case "google": "Google"
        default: m.capitalized
        }
    }

    static let licences = [
        "Libre Franklin and Literata fonts: SIL Open Font License 1.1",
        "Lucide icons: ISC License",
        "Kotlin, kotlinx.coroutines, kotlinx.serialization, Ktor: Apache License 2.0",
        "SQLDelight: Apache License 2.0",
    ]
}

/// Settings › Delete my account (05 §8.6, App Store 5.1.1(v)): what goes, the unsent-work guard (sync first, or accept
/// that it goes too), online only, type "delete", then POST /api/account/delete. Only a 2xx wipes the phone; every
/// failure says nothing was deleted.
struct DeleteAccountSheet: View {
    let offline: OfflineStore?
    let account: AccountAPI
    let onDeleted: @MainActor () async -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var typed = ""
    @State private var acceptLoss = false
    @State private var busy = false
    @State private var error: String?
    @State private var needsSupport = false
    @Environment(\.openURL) private var openURL

    private var online: Bool { !(offline?.isOffline ?? false) }
    private var unsent: String? { unsentSummary(offline) }
    private var guarded: Bool { unsent != nil && !acceptLoss }

    var body: some View {
        RecSheet(title: "Delete your account?") {
            VStack(alignment: .leading, spacing: Tokens.Space.s3) {
                Lede("This deletes your account, every aircraft you own with its pages, entries and documents, and your phone sign-ins. Aircraft shared with you are not touched. It can't be undone. Download a backup first on mytaillog.com.")
                if guarded, let unsent {
                    let one = unsent.hasPrefix("1 ") && !unsent.contains(" and ")
                    Note("\(unsent) \(one ? "hasn't" : "haven't") reached the server. Sync first, or \(one ? "it is" : "they are") deleted with your account.", alarm: true)
                    Button("Sync now") { Task { await offline?.sync() } }.buttonStyle(.secondary).disabled(!online)
                    Button("Delete them with my account") { acceptLoss = true }.buttonStyle(.secondary)
                }
                if !online { Note("Deleting your account needs signal.", alarm: true) }
                TextField("Type delete to confirm", text: $typed)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .dFont(.body)
                    .padding(Tokens.Space.s3)
                    .frame(minHeight: Tokens.Size.phoneTouchMin)
                    .overlay { RoundedRectangle(cornerRadius: Tokens.Radius.m).strokeBorder(Tokens.Colors.controlBorder, lineWidth: 1) }
                    .accessibilityLabel("Type delete to confirm")
                    .onChange(of: typed) { error = nil }
                if let error { Note(error, alarm: true) }
                if needsSupport {
                    Button("Email support") { openURL(AccountAPI.supportMail) }
                        .buttonStyle(.secondary)
                        .accessibilityIdentifier("delete.support")
                }
                Button(busy ? "Deleting" : "Delete my account") { delete() }
                    .buttonStyle(.primary)
                    .disabled(busy || !online || guarded || !AccountAPI.confirms(typed))
                    .accessibilityIdentifier("delete.confirm")
                Button("Keep my account") { dismiss() }.buttonStyle(.quiet).disabled(busy)
            }
            .padding(.top, Tokens.Space.s3)
        }
        .interactiveDismissDisabled(busy)
    }

    static let needsSupportCopy = "Your account has logbook entries signed in MyTailLog, so it can't be deleted from the app. Email \(AccountAPI.supportEmail) and we'll remove it. Nothing was deleted."

    private func delete() {
        busy = true
        error = nil
        needsSupport = false
        Task {
            let outcome = await account.deleteAccount()
            busy = false
            switch outcome {
            case .deleted:
                dismiss()
                await onDeleted()
            case .noSignal: error = "Couldn't reach MyTailLog. Nothing was deleted."
            case .signedOut: error = "Sign in again, then delete your account. Nothing was deleted."
            case .needsSupport:
                error = Self.needsSupportCopy
                needsSupport = true
            case .refused, .serverError: error = "Your account wasn't deleted. Try again in a minute."
            }
        }
    }
}

/// The minAppVersion gate (05 §6.8, NAT-06): a blocking screen while this build is older than the server allows. Sync
/// waits; "Keep working offline" lets the owner read and write, and their changes stay queued.
struct UpdateGateView: View {
    let keepOffline: () -> Void
    @Environment(\.openURL) private var openURL
    /// The App Store page (the same listing as apps/web/src/lib/appStore.ts); the store app opens it.
    static let storeURL = URL(string: "https://apps.apple.com/us/app/mytaillog/id6795396758")!

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Tokens.Space.s4) {
                Text("Update MyTailLog to keep syncing").dFont(.boardTitle).foregroundStyle(Tokens.Colors.ink)
                    .accessibilityAddTraits(.isHeader)
                Lede("This version can no longer sync. Your records are safe. Until you update, you can keep working: changes stay on this phone and upload after the update.")
                Button("Update MyTailLog") { openURL(Self.storeURL) }.buttonStyle(.primary)
                Button("Keep working offline", action: keepOffline).buttonStyle(.secondary)
            }
            .padding(Tokens.Space.s6)
            .frame(maxWidth: 520, alignment: .leading)
            .frame(maxWidth: .infinity)
        }
        .background(Tokens.Colors.leaf.ignoresSafeArea())
        .interactiveDismissDisabled()
    }
}
