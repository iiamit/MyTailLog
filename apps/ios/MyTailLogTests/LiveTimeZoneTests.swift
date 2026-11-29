import Foundation
import XCTest
@testable import MyTailLog

/// COR-09 against the TEST backend: after a native sign-in, profile.time_zone is the device zone. Skipped unless
/// MTL_QA_USER_JSON is set; puts the QA profile's previous value back.
final class LiveTimeZoneTests: XCTestCase {
    func testSignInStoresTheDeviceZone() async throws {
        guard let raw = ProcessInfo.processInfo.environment["MTL_QA_USER_JSON"], !raw.isEmpty else {
            if ProcessInfo.processInfo.environment["MTL_QA_REQUIRED"] == "1" { XCTFail("MTL_QA_USER_JSON is required for live tests"); return }
            throw XCTSkip("Set MTL_QA_USER_JSON to run against the test backend")
        }
        let creds = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: String])
        let auth = AuthClient.fromBundle()
        let session = try await auth.signIn(email: XCTUnwrap(creds["email"]), password: XCTUnwrap(creds["password"]))
        let userId = try XCTUnwrap(session.userId)
        let row = auth.baseURL.appending(path: "rest/v1/profile").appending(queryItems: [URLQueryItem(name: "id", value: "eq.\(userId)")])

        func stored() async throws -> String? {
            var r = URLRequest(url: row.appending(queryItems: [URLQueryItem(name: "select", value: "time_zone")]))
            r.setValue(auth.apiKey, forHTTPHeaderField: "apikey")
            r.setValue("Bearer \(session.accessToken)", forHTTPHeaderField: "Authorization")
            let (data, _) = try await URLSession.shared.data(for: r)
            let rows = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [[String: Any]])
            return rows.first?["time_zone"] as? String
        }

        let before = try await stored()
        // A zone other than the stored one, so the assertion can't pass on what was already there.
        let device = profileTimeZone(TimeZone.current.identifier).flatMap { $0 == before ? nil : $0 }
            ?? (before == "Pacific/Auckland" ? "Europe/Oslo" : "Pacific/Auckland")
        let api = ProfileAPI(supabaseURL: auth.baseURL, apiKey: auth.apiKey, token: { session.accessToken })
        let sent = await TimeZoneSync().sync(userId: userId, deviceZone: device) { try await api.saveTimeZone(userId: $0, zone: $1) }
        let after = try await stored()

        var restore = URLRequest(url: row)
        restore.httpMethod = "PATCH"
        restore.setValue(auth.apiKey, forHTTPHeaderField: "apikey")
        restore.setValue("Bearer \(session.accessToken)", forHTTPHeaderField: "Authorization")
        restore.setValue("return=minimal", forHTTPHeaderField: "Prefer")
        restore.setValue("application/json", forHTTPHeaderField: "Content-Type")
        restore.httpBody = try JSONSerialization.data(withJSONObject: ["time_zone": before.map { $0 as Any } ?? NSNull()])
        _ = try? await URLSession.shared.data(for: restore)

        XCTAssertTrue(sent)
        XCTAssertEqual(after, device)
    }
}
