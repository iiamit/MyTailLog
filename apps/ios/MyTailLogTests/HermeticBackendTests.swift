import Foundation
import Testing
@testable import MyTailLog

/// REL-01: the hermetic launch's stub backend answers in the shapes the shipping clients decode, so a RootFlowUITests
/// failure points at the app, not at the stub.
@Suite(.serialized)
struct HermeticBackendTests {
    private func body(_ method: String, _ path: String, _ request: Any? = nil) throws -> (Int, Data) {
        let data = try request.map { try JSONSerialization.data(withJSONObject: $0) } ?? Data()
        return HermeticBackend.answer(method: method, path: path, body: data)
    }

    @Test func verifiedCodeIsASessionForTheFixtureUser() throws {
        let (status, data) = try body("POST", "/auth/v1/verify", ["email": "pilot@example.test", "token": "123456"])
        #expect(status == 200)
        let session = try AuthClient.session(from: data)
        #expect(session.userId == HermeticBackend.userId)
        #expect(session.expiresAt > Date().addingTimeInterval(600))
    }

    @Test func statusDecodesWithOneItemDueSoon() throws {
        let (_, data) = try body("GET", "/api/aircraft/\(HermeticBackend.aircraftId)/status")
        let snap = try JSONDecoder().decode(StatusSnapshot.self, from: data)
        #expect(snap.aircraftId == HermeticBackend.aircraftId)
        #expect(snap.items.map(\.status) == ["due_soon"])
        #expect(snap.verdict.text == "One item is due soon.")
    }

    @Test func aircraftListIsTheOwnedFixtureAircraft() throws {
        let (_, data) = try body("GET", "/rest/v1/aircraft")
        let rows = try JSONDecoder().decode([StatusAPI.AircraftRow].self, from: data)
        let access = StatusAPI.access(rows, shares: [], userId: HermeticBackend.userId)
        #expect(access.map(\.tailNumber) == ["N734DM"])
        #expect(access.first?.role == .owner)
    }

    @Test func pushAcceptsEveryChangeOrReturnsConflicts() throws {
        let push = ["mutations": [["id": "m1", "type": "x"], ["id": "m2", "type": "x"]]]
        HermeticBackend.scenario = "ok"
        let ok = HermeticBackend.pushResults(try JSONSerialization.data(withJSONObject: push))
        #expect(ok.map { $0["status"] as? String } == ["ok", "ok"])
        HermeticBackend.scenario = "conflict"
        defer { HermeticBackend.scenario = "ok" }
        let conflict = HermeticBackend.pushResults(try JSONSerialization.data(withJSONObject: push))
        #expect(conflict.map { $0["id"] as? String } == ["m1", "m2"])
        #expect(conflict.allSatisfy { $0["status"] as? String == "conflict" })
    }

    @Test func pullAndAccessAnswerTheSyncShapes() throws {
        let (_, pull) = try body("GET", "/api/sync/v2/pull")
        let page = try #require(JSONSerialization.jsonObject(with: pull) as? [String: Any])
        #expect((page["changes"] as? [Any])?.isEmpty == true)
        #expect(page["hasMore"] as? Bool == false)
        let (_, access) = try body("GET", "/api/sync/v2/access")
        let roles = try #require((JSONSerialization.jsonObject(with: access) as? [String: Any])?["roles"] as? [[String: String]])
        #expect(roles == [["aircraftId": HermeticBackend.aircraftId, "role": "owner"]])
    }

    @Test func unknownRoutesAnswerEmptyAndImagesAreMissing() throws {
        #expect(try body("GET", "/rest/v1/logbook").1 == Data("[]".utf8))
        #expect(try body("GET", "/api/page/x/image").0 == 404)
    }

    /// A hermetic launch's fixture session must not sign in the next ordinary launch on the same simulator.
    @MainActor @Test func ordinaryLaunchClearsWhatAHermeticLaunchLeft() throws {
        let defaults = try #require(UserDefaults(suiteName: "HermeticBackendTests"))
        defer { defaults.removePersistentDomain(forName: "HermeticBackendTests") }
        let lastSync = "lastSync." + HermeticBackend.userId
        defaults.set(Date(), forKey: lastSync)
        #expect(HermeticRoot.clearLeftovers(defaults: defaults) == false, "nothing to clear without a hermetic launch")
        #expect(defaults.object(forKey: lastSync) != nil)

        defaults.set(true, forKey: HermeticRoot.usedKey)
        #expect(HermeticRoot.clearLeftovers(defaults: defaults))
        #expect(defaults.object(forKey: lastSync) == nil)
        #expect(defaults.bool(forKey: HermeticRoot.usedKey) == false)
        #expect(HermeticRoot.clearLeftovers(defaults: defaults) == false, "cleared once")
    }

    /// Hermetic launches turn reminders off; the next ordinary launch (the primer's UI test) gets them back as they were.
    @MainActor @Test func ordinaryLaunchPutsRemindersBackAsTheyWere() throws {
        let defaults = try #require(UserDefaults(suiteName: "HermeticBackendTests.push"))
        defer { defaults.removePersistentDomain(forName: "HermeticBackendTests.push") }
        for before in [nil, true, false] as [Bool?] {
            if let before { defaults.set(before, forKey: Push.onKey) } else { defaults.removeObject(forKey: Push.onKey) }
            // Two hermetic launches in a row: the second must not record the first's "off" as the owner's choice.
            defaults.set(true, forKey: HermeticRoot.usedKey)
            HermeticRoot.turnOffReminders(defaults: defaults)
            HermeticRoot.turnOffReminders(defaults: defaults)
            #expect(defaults.object(forKey: Push.onKey) as? Bool == false)
            #expect(HermeticRoot.clearLeftovers(defaults: defaults))
            #expect(defaults.object(forKey: Push.onKey) as? Bool == before)
            #expect(defaults.object(forKey: HermeticRoot.pushOnKey) == nil)
        }
    }
}
