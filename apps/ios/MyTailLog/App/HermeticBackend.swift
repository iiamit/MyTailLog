#if DEBUG
import Foundation

/// The hermetic launch of the real app for UI flows (REL-01, 05 §28 "URLProtocol stub"): `MTL_UI_TEST_ROOT=<scenario>`
/// runs the shipping RootView, SessionStore, OfflineStore and core sync engine, but every request (URLSession.shared
/// and the core's own session) is answered by `HermeticBackend` inside the app. Nothing reaches a server, a TEST
/// account is never needed, and Debug builds only: Release compiles none of this.
///
/// - `MTL_UI_TEST_ROOT_RESET=1` starts signed out with no device copy (Keychain session and the users folder go).
/// - Scenarios: `ok` (every push is accepted) and `conflict` (every push comes back changed in two places).
/// - Any later launch without `MTL_UI_TEST_ROOT` clears what a hermetic launch left (`clearLeftovers`): the fixture
///   session would otherwise sign the next UI test in, and its unsigned token would be sent to a real server.
@MainActor
enum HermeticRoot {
    /// Set while the simulator holds a session or device copy made against the stub.
    static let usedKey = "hermetic.root.used"
    /// "Reminders on this phone" as it was before the first hermetic launch turned it off; absent means unset.
    static let pushOnKey = "hermetic.root.push.on"

    static func install(scenario: String, reset: Bool) {
        HermeticBackend.scenario = scenario
        if reset { clear() }
        UserDefaults.standard.set(true, forKey: usedKey)
        turnOffReminders()
        URLProtocol.registerClass(HermeticBackend.self)
        OfflineStore.stubProtocols = [HermeticBackend.self]
    }

    /// No APNs here, so no permission prompt over the flows: reminders stay off while hermetic launches run
    /// (Push.onKey). The value before the first of them is kept so `clearLeftovers` can put it back.
    static func turnOffReminders(defaults: UserDefaults = .standard) {
        if !defaults.bool(forKey: usedKey + ".push") {
            if let on = defaults.object(forKey: Push.onKey) as? Bool { defaults.set(on, forKey: pushOnKey) } else { defaults.removeObject(forKey: pushOnKey) }
            defaults.set(true, forKey: usedKey + ".push")
        }
        defaults.set(false, forKey: Push.onKey)
    }

    /// An ordinary launch after a hermetic one starts signed out with no device copy, and with "Reminders on this
    /// phone" as it was before: left off, the next launch's Push.start() would stop before reading the permission and
    /// the primer (06 M-SYS-04) would never show. Returns whether it cleared.
    @discardableResult
    static func clearLeftovers(defaults: UserDefaults = .standard) -> Bool {
        guard defaults.bool(forKey: usedKey) else { return false }
        clear(defaults: defaults)
        if defaults.bool(forKey: usedKey + ".push") {
            if let on = defaults.object(forKey: pushOnKey) as? Bool { defaults.set(on, forKey: Push.onKey) } else { defaults.removeObject(forKey: Push.onKey) }
            defaults.removeObject(forKey: pushOnKey)
            defaults.removeObject(forKey: usedKey + ".push")
        }
        defaults.removeObject(forKey: usedKey)
        return true
    }

    private static func clear(defaults: UserDefaults = .standard) {
        SessionKeychain.delete()
        SessionKeychain.emailVerifier = nil
        let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        try? FileManager.default.removeItem(at: support.appending(path: "users", directoryHint: .isDirectory))
        defaults.removeObject(forKey: "lastSync.\(HermeticBackend.userId)")
        defaults.removeObject(forKey: "hermetic.ai.consented")
        defaults.removeObject(forKey: "hermetic.ai.revoked")
    }
}

/// A small, stateless stand-in for Supabase Auth, PostgREST, the app API and sync v2, enough for the 05 §28 flows:
/// sign in by code, Status for one owned aircraft (N734DM, one item due soon), pull, push and conflict reports.
final class HermeticBackend: URLProtocol {
    nonisolated(unsafe) static var scenario = "ok"
    static let userId = "11110000-0000-4000-a000-000000000001"
    static let email = "pilot@example.test"
    static let aircraftId = "73400000-0000-4000-a000-000000000001"

    override class func canInit(with request: URLRequest) -> Bool {
        guard let scheme = request.url?.scheme?.lowercased() else { return false }
        return scheme == "https" || scheme == "http"
    }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}

    override func startLoading() {
        let (status, body) = Self.answer(method: request.httpMethod ?? "GET", path: request.url?.path ?? "/", body: bodyData())
        let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: "HTTP/1.1",
                                       headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: body)
        client?.urlProtocolDidFinishLoading(self)
    }

    private func bodyData() -> Data {
        if let body = request.httpBody { return body }
        guard let stream = request.httpBodyStream else { return Data() }
        var data = Data()
        stream.open()
        defer { stream.close() }
        var buffer = [UInt8](repeating: 0, count: 4096)
        while stream.hasBytesAvailable {
            let n = stream.read(&buffer, maxLength: buffer.count)
            if n <= 0 { break }
            data.append(buffer, count: n)
        }
        return data
    }

    /// The route table. Pure, so the unit tests check it without a simulator screen.
    static func answer(method: String, path: String, body: Data) -> (Int, Data) {
        func json(_ value: Any, _ status: Int = 200) -> (Int, Data) {
            (status, (try? JSONSerialization.data(withJSONObject: value)) ?? Data("{}".utf8))
        }
        switch (method, path) {
        case ("GET", "/api/settings/ai-consent"), ("PUT", "/api/settings/ai-consent"):
            if method == "GET", let forcedStatus = ProcessInfo.processInfo.environment["MTL_UI_TEST_AI_STATUS"].flatMap(Int.init), forcedStatus != 200 { return json(["error": "Fixture permission check failed"], forcedStatus) }
            if method == "GET", scenario == "ai-consent", UserDefaults.standard.bool(forKey: "hermetic.ai.revoked") { return json(["error": "Fixture connection interrupted"], 503) }
            if method == "PUT", let fields = try? JSONSerialization.jsonObject(with: body) as? [String: Any] {
                let granted = fields["granted"] as? Bool ?? false
                UserDefaults.standard.set(granted, forKey: "hermetic.ai.consented")
                UserDefaults.standard.set(!granted, forKey: "hermetic.ai.revoked")
            }
            return json(["userId": userId, "version": "2026-12-04", "providers": [["id": "anthropic", "name": "Anthropic", "privacyUrl": "https://www.anthropic.com/legal/privacy"], ["id": "openai", "name": "OpenAI", "privacyUrl": "https://openai.com/policies/privacy-policy/"]], "consented": UserDefaults.standard.bool(forKey: "hermetic.ai.consented"), "exempt": scenario != "ai-consent"])
        case ("POST", "/auth/v1/otp"), ("POST", "/auth/v1/recover"), ("POST", "/auth/v1/logout"):
            return json([String: Any]())
        case ("POST", "/auth/v1/verify"), ("POST", "/auth/v1/token"):
            return json(session())
        case ("GET", "/auth/v1/user"):
            return json(["id": userId, "email": email, "identities": [["provider": "email"]]])
        case ("GET", "/rest/v1/aircraft"):
            return json([["id": aircraftId, "tail_number": "N734DM", "owner_id": userId, "is_demo": false]])
        case ("GET", "/api/aircraft/\(aircraftId)/status"):
            return (200, Data(statusSnapshot().utf8))
        case ("GET", "/api/aircraft/\(aircraftId)/map"):
            return json(["today": todayISO(), "range": ["from": "2000-01-01", "to": "2030-01-01"], "lines": [], "stops": [],
                         "interchanges": [], "gaps": [], "eras": [], "squawks": [], "rings": [], "visits": [], "undatedEntries": 0])
        case ("GET", "/api/sync/v2/access"):
            return json(["roles": [["aircraftId": aircraftId, "role": "owner"]]])
        case ("GET", "/api/sync/v2/pull"):
            return json(["changes": [], "nextCursor": 1, "hasMore": false, "serverTime": ISO8601DateFormatter().string(from: Date())])
        case ("POST", "/api/sync/v2/push"):
            return json(["results": pushResults(body)])
        default:
            if method == "POST", path.hasPrefix("/api/sync/v2/conflicts/") { return json(["ok": true]) }
            // Lists read through PostgREST are empty; everything else answers an empty object.
            if path.hasPrefix("/rest/v1/") { return method == "GET" ? json([Any]()) : json([String: Any]()) }
            if path.hasSuffix("/image") { return json(["error": "No page image in the hermetic backend."], 404) }
            return json([String: Any]())
        }
    }

    /// One result per pushed mutation: accepted, or (scenario `conflict`) changed in two places.
    static func pushResults(_ body: Data) -> [[String: Any]] {
        let request = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any]
        let mutations = request?["mutations"] as? [[String: Any]] ?? []
        return mutations.compactMap { (m: [String: Any]) -> [String: Any]? in
            guard let id = m["id"] as? String else { return nil }
            return scenario == "conflict" ? ["id": id, "status": "conflict", "code": "conflict"] : ["id": id, "status": "ok"]
        }
    }

    /// A Supabase-shaped session whose access token is an unsigned JWT carrying the fixture user's id.
    static func session() -> [String: Any] {
        func b64(_ object: [String: Any]) -> String {
            ((try? JSONSerialization.data(withJSONObject: object)) ?? Data()).base64EncodedString()
                .replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
        }
        let exp = Int(Date().timeIntervalSince1970) + 3600
        let token = [b64(["alg": "none", "typ": "JWT"]), b64(["sub": userId, "email": email, "exp": exp]), "hermetic"].joined(separator: ".")
        return ["access_token": token, "refresh_token": "hermetic-refresh", "expires_in": 3600, "token_type": "bearer",
                "user": ["id": userId, "email": email]]
    }

    /// The annual due in 43 days, last done a year ago, so Mark done has something to complete.
    static func statusSnapshot(now: Date = Date()) -> String {
        let today = todayISO(now)
        let due = todayISO(now.addingTimeInterval(43 * 86_400))
        let last = todayISO(now.addingTimeInterval(-322 * 86_400))
        return #"{"aircraftId":"\#(aircraftId)","today":"\#(today)","situation":"attention","verdict":{"text":"One item is due soon.","emphasis":[],"lines":[]},"meters":{"tach":{"face":2165.3,"stitched":2165.3,"asOf":"\#(today)"}},"rate":{"hoursPerWeek":3,"basis":"trailing_90","meter":"tach"},"items":[{"key":"mx:73400000-0000-4000-a000-0000000000a1","source":"maintenance","kind":"annual","label":"Annual inspection","rule":"91.409 · every 12 months","line":"airframe","advisory":false,"ifrOnly":false,"status":"due_soon","calendar":{"dueDate":"\#(due)","daysLeft":43,"calendarMonthRule":false},"hours":null,"first":"calendar","lastDone":{"date":"\#(last)","hours":2050.0,"pageLabel":null,"trust":"confirmed","signer":"J. Torres A&P"},"waitingEntryId":null}],"lineAhead":{"from":"\#(today)","to":"\#(due)","rings":[],"undated":[]},"counts":{"overdue":0,"dueSoon":1,"noRecord":0,"pagesToReview":0},"computedAt":"\#(ISO8601DateFormatter().string(from: now))"}"#
    }
}
#endif
