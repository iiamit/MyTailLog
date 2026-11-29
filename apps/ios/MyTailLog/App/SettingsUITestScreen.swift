#if DEBUG
import SwiftUI

/// The real Settings screen for UI tests (NAT-01, NAT-04, NAT-06): a temporary offline store, and the account API
/// pointed at a URLProtocol stub, so deleting the account never reaches a server. Modes: "online", "offline" (no
/// signal), "unsent" (a document waiting to upload), "fail" (the server answers 500), "signed" (409 signed_entries),
/// "gated" (the store is below the server's minAppVersion) and "menu" (the shell's account menu, which opens Settings).
struct SettingsUITestScreen: View {
    let mode: String
    @State private var deleted = false
    @State private var signedOut = false
    @State private var tabs = TabModel()
    private let offline: OfflineStore
    private let account: AccountAPI

    init(mode: String) {
        self.mode = mode
        let root = FileManager.default.temporaryDirectory.appending(path: "settings-ui-\(UUID().uuidString)", directoryHint: .isDirectory)
        offline = OfflineStore(userId: "settings-ui", apiURL: URL(string: "https://settings.test")!, root: root)
        offline.forcedOffline = mode == "offline"
        // forcedOffline persists for the airplane-mode scripts; other UI test launches must not inherit it.
        UserDefaults.standard.removeObject(forKey: "MTLForceOffline")
        if mode == "unsent" {
            _ = try? offline.addRecordFile(kind: OfflineStore.document, aircraftId: "ui-test", url: offline.dir.appending(path: "Outbox/docs/held.pdf"),
                                           bytes: Data("%PDF-1.4".utf8), meta: FileMeta(type: "other", title: "Insurance", fileName: "held.pdf", mimeType: "application/pdf"))
        }
        // Something to clear: a cached page image. The status copy beside it is what offline Status reads; it stays.
        try? FileManager.default.createDirectory(at: offline.dir.appending(path: "PageCache"), withIntermediateDirectories: true)
        try? Data(count: 300_000).write(to: offline.dir.appending(path: "PageCache/page-ui.jpg"))
        try? Data(count: 90_000).write(to: offline.dir.appending(path: "Cache/status-ui.json"))
        if mode == "gated" { offline.setUpdateRequiredForUITest("9.0.0") }
        SettingsFixtureProtocol.status = mode == "fail" ? 500 : mode == "signed" ? 409 : 200
        SettingsFixtureProtocol.lastBody = nil
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [SettingsFixtureProtocol.self]
        account = AccountAPI(apiURL: URL(string: "https://settings.test")!, token: { "ui-fixture" }, http: URLSession(configuration: config))
    }

    var body: some View {
        if mode == "menu" { accountMenu } else { settings }
    }

    /// The account menu every shell shows (phone tab bar, tablet and duo rails all use AccountButton): its Settings item
    /// opens the sheet the shells present.
    private var accountMenu: some View {
        VStack {
            AccountButton {
                Text("Account").dFont(.bodyStrong).frame(minWidth: Tokens.Size.phoneTouchMin, minHeight: Tokens.Size.phoneTouchMin)
            }
            .accessibilityIdentifier("account.menu")
            Spacer()
        }
        .padding(Tokens.Space.s4)
        .environment(tabs)
        .environment(offline)
        .sheet(item: Bindable(tabs).sheet) { s in
            if s == .settings { settings } else { Text(s.rawValue) }
        }
    }

    private var settings: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    if deleted {
                        Text("Signed out after deletion").dFont(.heading)
                        Text("Request: \(SettingsFixtureProtocol.lastBody ?? "none")").dFont(.small)
                    } else if signedOut {
                        Text("Signed out").dFont(.heading)
                    } else {
                        SettingsScreen(email: "dana@example.com", offline: offline, account: account, appVersion: "2.0.0 (1)",
                                       signInMethods: { ["email", "apple"] },
                                       openNotifications: {}, openReminders: {},
                                       onDeleted: { deleted = true }, onSignOut: { signedOut = true })
                    }
                }
                .padding(.horizontal, Tokens.Space.s4)
            }
            .background(Tokens.Colors.leaf)
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
        }
    }
}

/// Answers POST /api/account/delete for the fixture and keeps the body it was sent.
final class SettingsFixtureProtocol: URLProtocol {
    nonisolated(unsafe) static var status = 200
    nonisolated(unsafe) static var lastBody: String?

    override class func canInit(with request: URLRequest) -> Bool { request.url?.host == "settings.test" }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        var body = request.httpBody
        if body == nil, let stream = request.httpBodyStream {
            stream.open()
            var data = Data()
            var buffer = [UInt8](repeating: 0, count: 1024)
            while stream.hasBytesAvailable { let n = stream.read(&buffer, maxLength: buffer.count); if n <= 0 { break }; data.append(buffer, count: n) }
            stream.close()
            body = data
        }
        let ok = request.httpMethod == "POST" && request.url?.path == "/api/account/delete"
            && request.value(forHTTPHeaderField: "Authorization") == "Bearer ui-fixture"
        Self.lastBody = body.map { String(decoding: $0, as: UTF8.self) }
        let response = HTTPURLResponse(url: request.url!, statusCode: ok ? Self.status : 404, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(#"{"ok":true}"#.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}
#endif
