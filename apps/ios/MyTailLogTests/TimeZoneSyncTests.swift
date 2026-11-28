import Foundation
import Testing
@testable import MyTailLog

/// COR-09 (14-decisions.md K4): the phone's IANA zone reaches profile.time_zone at sign-in and when it changes.
struct TimeZoneSyncTests {
    private let user = "33333333-3333-4333-a333-333333333333"

    @Test func patchesOnlyTheTimeZoneColumnOnTheCallersOwnProfileRow() throws {
        let r = try ProfileAPI.timeZoneRequest(supabaseURL: URL(string: "https://test.supabase.co")!, apiKey: "anon-key",
                                               token: "user-token", userId: user, zone: "America/Denver")
        #expect(r.httpMethod == "PATCH")
        #expect(r.url?.absoluteString == "https://test.supabase.co/rest/v1/profile?id=eq.\(user)")
        #expect(r.value(forHTTPHeaderField: "apikey") == "anon-key")
        #expect(r.value(forHTTPHeaderField: "Authorization") == "Bearer user-token")
        #expect(r.value(forHTTPHeaderField: "Prefer") == "return=minimal")
        #expect(r.value(forHTTPHeaderField: "Content-Type") == "application/json")
        #expect(String(decoding: try #require(r.httpBody), as: UTF8.self) == #"{"time_zone":"America/Denver"}"#)
    }

    @Test func onlyIanaNamesAreSent() {
        #expect(profileTimeZone("America/Argentina/Buenos_Aires") == "America/Argentina/Buenos_Aires")
        #expect(profileTimeZone("Etc/GMT+5") == "Etc/GMT+5")
        #expect(profileTimeZone(" UTC ") == "UTC")
        #expect(profileTimeZone("GMT+05:30") == nil) // a custom offset, not a zone name
        #expect(profileTimeZone("") == nil)
        #expect(profileTimeZone(nil) == nil)
        #expect(profileTimeZone("A/" + String(repeating: "b", count: 63)) == nil) // over the column's 64 characters
        #expect(profileTimeZone(TimeZone(identifier: "Europe/Paris")?.identifier) == "Europe/Paris")
    }

    @Test func sendsAtSignInThenOnlyWhenTheZoneChanges() async {
        let sync = TimeZoneSync()
        let sent = Sent()
        let save: @Sendable (String, String) async throws -> Void = { u, z in await sent.add("\(u) \(z)") }

        #expect(await sync.sync(userId: user, deviceZone: "America/New_York", save: save)) // sign-in / launch
        #expect(!(await sync.sync(userId: user, deviceZone: "America/New_York", save: save))) // foreground, same zone
        #expect(await sync.sync(userId: user, deviceZone: "America/Los_Angeles", save: save)) // the phone moved
        #expect(!(await sync.sync(userId: user, deviceZone: "GMT+05:30", save: save))) // not a name: nothing sent
        #expect(await sent.all == ["\(user) America/New_York", "\(user) America/Los_Angeles"])
    }

    @Test func aFailedSendIsTriedAgainAndSignOutSendsAgainAtTheNextSignIn() async {
        struct Offline: Error {}
        let sync = TimeZoneSync()
        let sent = Sent()
        let failing: @Sendable (String, String) async throws -> Void = { _, _ in throw Offline() }
        let save: @Sendable (String, String) async throws -> Void = { _, z in await sent.add(z) }

        #expect(!(await sync.sync(userId: user, deviceZone: "Asia/Tokyo", save: failing)))
        #expect(await sync.sync(userId: user, deviceZone: "Asia/Tokyo", save: save))
        await sync.forget()
        #expect(await sync.sync(userId: user, deviceZone: "Asia/Tokyo", save: save))
        #expect(await sync.sync(userId: "44444444-4444-4444-a444-444444444444", deviceZone: "Asia/Tokyo", save: save)) // another account
        #expect(await sent.all == ["Asia/Tokyo", "Asia/Tokyo", "Asia/Tokyo"])
    }
}

private actor Sent {
    private(set) var all: [String] = []
    func add(_ s: String) { all.append(s) }
}
