import SwiftUI

struct AIConsentStatus: Codable, Equatable, Sendable {
    struct Provider: Codable, Equatable, Sendable { let id: String; let name: String; let privacyUrl: String }
    let userId: String
    let version: String
    let providers: [Provider]
    let consented: Bool
    let exempt: Bool
    var allowsAccess: Bool { exempt || consented }
    func permitsAccess(for accountId: String) -> Bool { userId == accountId && allowsAccess }
    var disclosure: String {
        "MyTailLog sends the pages, documents, logbook text or questions you ask it to read to \(providers.map(\.name).joined(separator: " and ")) for AI processing. This may include names, aircraft details and other personal information in those records. Results need your review. You can withdraw permission in Settings. Permission is required for new accounts to use MyTailLog."
    }
}

struct AIConsentClient: Sendable {
    let apiURL: URL
    let token: @Sendable () async throws -> String
    var http: URLSession = .shared

    static func permitsOfflineFallback(_ error: Error) -> Bool {
        if let failure = error as? RecordsAPI.Failure { return failure.status >= 500 }
        guard let error = error as? URLError else { return false }
        return [.notConnectedToInternet, .timedOut, .networkConnectionLost, .cannotFindHost, .cannotConnectToHost, .dnsLookupFailed].contains(error.code)
    }

    func status() async throws -> AIConsentStatus { try await send(method: "GET") }
    func set(_ status: AIConsentStatus, granted: Bool) async throws -> AIConsentStatus {
        try await send(method: "PUT", body: ["userId": status.userId, "version": status.version, "providers": status.providers.map(\.id), "granted": granted])
    }
    private func send(method: String, body: [String: Any]? = nil) async throws -> AIConsentStatus {
        var request = URLRequest(url: apiURL.appending(path: "api/settings/ai-consent"), cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 20)
        request.httpMethod = method
        request.setValue("Bearer \(try await token())", forHTTPHeaderField: "Authorization")
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        let (data, response) = try await http.data(for: request)
        guard let response = response as? HTTPURLResponse, (200..<300).contains(response.statusCode) else {
            throw RecordsAPI.Failure(status: (response as? HTTPURLResponse)?.statusCode ?? 0, message: "Could not update AI permission. Connect and try again.")
        }
        return try JSONDecoder().decode(AIConsentStatus.self, from: data)
    }

}

extension Notification.Name { static let aiConsentChanged = Notification.Name("aiConsentChanged") }

struct AIConsentGate<Content: View>: View {
    let userId: String
    let email: String?
    let client: AIConsentClient
    let signOut: () async -> Void
    var onAccess: (Bool) -> Void = { _ in }
    @ViewBuilder let content: () -> Content
    @Environment(\.scenePhase) private var scenePhase
    @State private var status: AIConsentStatus?
    @State private var note: String?
    @State private var busy = false
    @State private var offlineAllowed = false
    @State private var generation = 0
    @State private var confirmSignOut = false
    private var cacheKey: String { "ai.access.\(client.apiURL.absoluteString).\(userId)" }
    var body: some View {
        Group {
            if status?.permitsAccess(for: userId) == true || offlineAllowed { content() }
            else {
                ScrollView {
                    VStack(alignment: .leading, spacing: Tokens.Space.s4) {
                        Text(status == nil ? "Opening your account" : "AI processing permission").dFont(.heading).accessibilityAddTraits(.isHeader)
                        if status != nil { Text("MyTailLog uses AI to read and organize aircraft records. Permission is required to finish setting up your account.").dFont(.body) }
                        if let status {
                            Note(status.disclosure)
                            ForEach(status.providers, id: \.id) { provider in
                                if let url = URL(string: provider.privacyUrl), url.scheme == "https" { Link("\(provider.name) privacy policy", destination: url) }
                            }
                            Button("I agree — continue") {
                                generation += 1
                                busy = true
                                Task {
                                    defer { busy = false }
                                    do {
                                        let updated = try await client.set(status, granted: true)
                                        guard updated.userId == userId else { throw RecordsAPI.Failure(status: 403, message: "Your account changed. Sign in again.") }
                                        self.status = updated
                                        UserDefaults.standard.set(updated.allowsAccess, forKey: cacheKey)
                                        note = nil
                                    } catch { note = error.localizedDescription }
                                }
                            }.buttonStyle(.primary).disabled(busy)
                        } else if note == nil { ProgressView("Checking account permission") }
                        if let note { Note(note, alarm: true); Button("Try again") { Task { await load() } }.buttonStyle(.secondary) }
                        Link("Request account deletion", destination: URL(string: "https://mytaillog.com/account-deletion")!)
                        Button("Sign out") { confirmSignOut = true }.buttonStyle(.secondary).disabled(busy)
                    }.padding(Tokens.Space.s5).frame(maxWidth: 680, alignment: .leading).frame(maxWidth: .infinity)
                }.background(Tokens.Colors.leaf)
            }
        }
        .confirmationDialog("Sign out of MyTailLog?", isPresented: $confirmSignOut, titleVisibility: .visible) {
            Button("Sign out", role: .destructive) { Task { await signOut() } }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Signing out removes this device copy, including any changes that have not synced. To keep unsynced work, allow access again and finish syncing first. Your server records are kept.")
        }
        .task { await load() }
        .onChange(of: scenePhase) { _, phase in if phase == .active { Task { await load() } } }
        .onReceive(NotificationCenter.default.publisher(for: .aiConsentChanged)) { notification in
            if let updated = notification.object as? AIConsentStatus, updated.userId == userId {
                generation += 1
                status = updated; offlineAllowed = false
                UserDefaults.standard.set(updated.allowsAccess, forKey: cacheKey)
                onAccess(updated.allowsAccess)
            }
        }
        .onChange(of: status?.allowsAccess) { _, value in onAccess(value == true) }
        .onChange(of: offlineAllowed) { _, value in if value { onAccess(true) } }
    }
    private func load() async {
        guard !busy else { return }
        generation += 1
        let started = generation
        do {
            var current = try await client.status()
            guard current.userId == userId else { throw RecordsAPI.Failure(status: 403, message: "Your account changed. Sign in again.") }
            guard started == generation else { return }
            let pendingKey = "ai.signup.email.2026-12-04"
            if !current.allowsAccess, current.version == "2026-12-04", let email, UserDefaults.standard.string(forKey: pendingKey)?.lowercased() == email.lowercased() {
                current = try await client.set(current, granted: true)
                guard current.userId == userId else { throw RecordsAPI.Failure(status: 403, message: "Your account changed. Sign in again.") }
                guard started == generation else { return }
                UserDefaults.standard.removeObject(forKey: pendingKey)
            }
            if current.allowsAccess, let email, UserDefaults.standard.string(forKey: pendingKey)?.lowercased() == email.lowercased() { UserDefaults.standard.removeObject(forKey: pendingKey) }
            status = current; offlineAllowed = false
            UserDefaults.standard.set(current.allowsAccess, forKey: cacheKey)
            note = nil
        }
        catch { guard started == generation else { return }; offlineAllowed = AIConsentClient.permitsOfflineFallback(error) && UserDefaults.standard.bool(forKey: cacheKey); if !AIConsentClient.permitsOfflineFallback(error) { status = nil; UserDefaults.standard.set(false, forKey: cacheKey) }; note = "Connect to finish checking your account. Your saved records stay on this device." }
    }
}

struct AIConsentSettings: View {
    let client: AIConsentClient
    @State private var status: AIConsentStatus?
    @State private var busy = false
    @State private var note: String?
    @State private var confirmWithdrawal = false
    var body: some View {
        GroupHeader(title: "AI data sharing")
        Note(status.map { $0.exempt ? "AI reading is available for your existing account." : $0.consented ? "Allowed for \($0.providers.map(\.name).joined(separator: " and "))." : "AI reading is off." } ?? "Review who processes your pages, documents and questions.")
        if let status {
            Note(status.disclosure)
            ForEach(status.providers, id: \.id) { provider in
                if let url = URL(string: provider.privacyUrl), url.scheme == "https" { Link("\(provider.name) privacy policy", destination: url) }
            }
        }
        Button(status?.allowsAccess == true ? "Withdraw AI permission" : "Allow AI processing") {
            if status?.allowsAccess == true { confirmWithdrawal = true } else { update(granted: true) }
        }.buttonStyle(.secondary).disabled(busy || status == nil)
        .confirmationDialog("Withdraw AI permission?", isPresented: $confirmWithdrawal, titleVisibility: .visible) {
            Button("Withdraw permission", role: .destructive) { update(granted: false) }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Platform access stops until you agree again. Your account and original files are kept. You can request account deletion instead.")
        }
        if let note { Note(note, alarm: true) }
        EmptyView().task { status = try? await client.status() }
    }
    private func update(granted: Bool) {
        guard let status else { return }
        busy = true
        Task {
            defer { busy = false }
            do {
                let updated = try await client.set(status, granted: granted)
                self.status = updated
                NotificationCenter.default.post(name: .aiConsentChanged, object: updated)
                note = nil
            } catch { note = error.localizedDescription }
        }
    }
}
