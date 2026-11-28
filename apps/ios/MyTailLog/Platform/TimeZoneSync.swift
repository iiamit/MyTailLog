import Foundation

// The account's time zone (14-decisions.md K4): profile.time_zone is the phone's IANA zone, captured automatically and
// used on the server for "today", quiet hours, "Remind me Friday" and the digest. UTC there when it is unknown.
// Port of Android's TimeZoneSync.kt.

/// The device zone as profile.time_zone stores it, or nil when it is not an IANA name the server can use: a custom
/// offset such as "GMT+05:30" is left out, so the server keeps its last value (or UTC) rather than failing on it.
/// The column allows 1-64 characters (migration 0079).
func profileTimeZone(_ id: String?) -> String? {
    guard let zone = id?.trimmingCharacters(in: .whitespaces), (1...64).contains(zone.count),
          zone.range(of: #"^[A-Za-z][A-Za-z0-9_+\-]*(/[A-Za-z0-9_+\-]+)*$"#, options: .regularExpression) != nil else { return nil }
    return zone
}

/// profile through PostgREST, as the web writes its profile columns: the column grant and own-row RLS are the guard.
struct ProfileAPI: Sendable {
    let supabaseURL: URL
    let apiKey: String
    let token: @Sendable () async throws -> String
    var http: URLSession = .shared

    struct Failed: Error, Equatable { let status: Int }

    /// PATCH rest/v1/profile?id=eq.<user> with only the time zone column, asking for the updated row back: PostgREST
    /// answers 2xx even when the filter or RLS matched nothing (no profile row, or a token for another user).
    static func timeZoneRequest(supabaseURL: URL, apiKey: String, token: String, userId: String, zone: String) throws -> URLRequest {
        let url = supabaseURL.appending(path: "rest/v1/profile").appending(queryItems: [
            URLQueryItem(name: "id", value: "eq.\(userId)"), URLQueryItem(name: "select", value: "id"),
        ])
        var r = URLRequest(url: url, timeoutInterval: 20)
        r.httpMethod = "PATCH"
        r.setValue(apiKey, forHTTPHeaderField: "apikey")
        r.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        r.setValue("return=representation", forHTTPHeaderField: "Prefer")
        r.setValue("application/json", forHTTPHeaderField: "Content-Type")
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        r.httpBody = try encoder.encode(["time_zone": zone])
        return r
    }

    func saveTimeZone(userId: String, zone: String) async throws {
        let r = try await Self.timeZoneRequest(supabaseURL: supabaseURL, apiKey: apiKey, token: token(), userId: userId, zone: zone)
        let (data, response) = try await http.data(for: r)
        try Self.checkSaved(status: (response as? HTTPURLResponse)?.statusCode ?? 0, body: data)
    }

    /// Saved only when the server says so and sent the updated row back; an empty array means nothing was written.
    static func checkSaved(status: Int, body: Data) throws {
        guard (200..<300).contains(status) else { throw Failed(status: status) }
        guard let rows = try? JSONSerialization.jsonObject(with: body) as? [Any], !rows.isEmpty else { throw Failed(status: status) }
    }
}

/// Sends the phone's zone once per launch and sign-in, then again only when it changes. A failure is not remembered
/// as sent, so the next foreground or zone change tries again.
actor TimeZoneSync {
    static let shared = TimeZoneSync()
    private var sent: (user: String, zone: String)?

    /// True when `deviceZone` was sent for `userId`.
    @discardableResult
    func sync(userId: String, deviceZone: String?, save: @Sendable (String, String) async throws -> Void) async -> Bool {
        guard let zone = profileTimeZone(deviceZone) else { return false }
        if let sent, sent.user == userId, sent.zone == zone { return false }
        // Marked before the await, so an overlapping call (foreground and a zone change together) doesn't send twice.
        let previous = sent
        sent = (userId, zone)
        do {
            try await save(userId, zone)
            return true
        } catch {
            if let now = sent, now.user == userId, now.zone == zone { sent = previous } // offline or refused: try again later
            return false
        }
    }

    /// Sign-out: the next sign-in sends again, even for the same account in the same zone.
    func forget() { sent = nil }
}
