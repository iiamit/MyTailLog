import Foundation
import Testing
import UserNotifications
@testable import MyTailLog

/// Answers POST /api/push for the installation tests with `status` and `body`, recording each request's body.
final class PushRouteStub: URLProtocol {
    nonisolated(unsafe) static var status = 200
    nonisolated(unsafe) static var body = #"{"ok":true}"#
    nonisolated(unsafe) static var requests: [(request: URLRequest, body: [String: Any])] = []

    override class func canInit(with request: URLRequest) -> Bool { request.url?.host == "push.test" }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        var data = request.httpBody ?? Data()
        if data.isEmpty, let stream = request.httpBodyStream {
            stream.open()
            var buffer = [UInt8](repeating: 0, count: 1024)
            while stream.hasBytesAvailable { let n = stream.read(&buffer, maxLength: buffer.count); if n <= 0 { break }; data.append(buffer, count: n) }
            stream.close()
        }
        Self.requests.append((request, (try? JSONSerialization.jsonObject(with: data) as? [String: Any]) ?? [:]))
        let response = HTTPURLResponse(url: request.url!, statusCode: Self.status, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(Self.body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

/// An in-memory InstallationIDStore that counts what is stored.
final class MemoryInstallationStore: InstallationIDStore, @unchecked Sendable {
    private let lock = NSLock()
    private var value: String?
    private let unreadable: Bool
    private(set) var saves = 0
    init(_ value: String? = nil, unreadable: Bool = false) { self.value = value; self.unreadable = unreadable }
    struct Locked: Error {}
    func load() throws -> String? {
        lock.lock(); defer { lock.unlock() }
        if unreadable { throw Locked() }
        return value
    }
    func save(_ id: String) -> Bool {
        lock.lock(); defer { lock.unlock() }
        saves += 1; value = id
        return true
    }
}

/// NAT-12 / NAT-20 on iOS: the categories the server names, what each action does, "Remind me" queued in the outbox
/// with no signal, the silent-push pull, the device record, and the permission never asked at session start.
@MainActor
@Suite(.serialized)
struct PushTests {
    private var ny: Calendar {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "America/New_York")!
        return c
    }

    private func at(_ iso: String) -> Date { ISO8601DateFormatter().date(from: iso)! }

    @Test func everyCategoryTheServerSendsIsRegisteredWithItsActions() {
        let byId = Dictionary(uniqueKeysWithValues: PushCategory.all.map { ($0.identifier, $0) })
        #expect(Set(byId.keys) == ["DUE", "DUE_MANY", "VISIT", "PAGES_READ"])
        #expect(byId["DUE"]?.actions.map(\.title) == ["Mark done", "Remind me in a week", "Open the page"])
        #expect(byId["DUE_MANY"]?.actions.map(\.title) == ["Remind me in a week", "Review"])
        #expect(byId["VISIT"]?.actions.map(\.title) == ["Plan the visit", "Remind me Friday"])
        // M-SCAN-04 (NAT-20): pages read offers Review and Later.
        #expect(byId["PAGES_READ"]?.actions.map(\.title) == ["Review", "Later"])
        // Opening actions bring the app forward; Remind me and Later stay in the background.
        // Remind me in a week is in two categories: one entry per action.
        let options = Dictionary(PushCategory.all.flatMap(\.actions).map { ($0.identifier, $0.options) }, uniquingKeysWith: { a, _ in a })
        #expect(options[PushCategory.Action.markDone]?.contains(.foreground) == true)
        #expect(options[PushCategory.Action.review]?.contains(.foreground) == true)
        #expect(options[PushCategory.Action.openPage]?.contains(.foreground) == true)
        #expect(options[PushCategory.Action.planVisit]?.contains(.foreground) == true)
        #expect(options[PushCategory.Action.remindWeek]?.contains(.foreground) == false)
        #expect(options[PushCategory.Action.remindFriday]?.contains(.foreground) == false)
        #expect(options[PushCategory.Action.later]?.contains(.foreground) == false)
    }

    @Test func actionsMapToWhatTheAppDoes() {
        #expect(PushActions.response(UNNotificationDefaultActionIdentifier) == .open)
        #expect(PushActions.response(PushCategory.Action.markDone) == .open)
        #expect(PushActions.response(PushCategory.Action.review) == .open)
        #expect(PushActions.response(PushCategory.Action.openPage) == .open)
        #expect(PushActions.response(PushCategory.Action.remindWeek) == .snooze(.week))
        #expect(PushActions.response(PushCategory.Action.remindFriday) == .snooze(.friday))
        #expect(PushActions.response(PushCategory.Action.later) == .dismiss)
    }

    @Test func snoozeEndsAt0900AWeekOutOrTheComingFriday() {
        let wednesday = at("2026-11-18T15:00:00Z") // 10:00 in New York
        #expect(PushActions.snoozeUntil(.week, now: wednesday, calendar: ny) == at("2026-11-25T14:00:00Z"))
        #expect(PushActions.snoozeUntil(.friday, now: wednesday, calendar: ny) == at("2026-11-20T14:00:00Z"))
        // On a Friday it is next week's, as the server's "Remind me Friday".
        #expect(PushActions.snoozeUntil(.friday, now: at("2026-11-20T13:00:00Z"), calendar: ny) == at("2026-11-27T14:00:00Z"))
        // Across the end of daylight time (Nov 1): 09:00 local stays 09:00.
        #expect(PushActions.snoozeUntil(.week, now: at("2026-10-28T16:00:00Z"), calendar: ny) == at("2026-11-04T14:00:00Z"))
        #expect(PushActions.snoozedText(at("2026-11-25T14:00:00Z"), count: 1, zone: ny.timeZone) == "Reminder moved to Nov 25.")
        #expect(PushActions.snoozedText(at("2026-11-25T14:00:00Z"), count: 3, zone: ny.timeZone) == "3 reminders moved to Nov 25.")
    }

    @Test func itemsAndThePullAreReadFromThePush() {
        let info: [AnyHashable: Any] = ["items": #"[{"itemKey":"mx:annual","dueSignature":"2026-12-31"},{"itemKey":"x"}]"#]
        #expect(PushActions.items(info) == [PushItem(itemKey: "mx:annual", dueSignature: "2026-12-31")])
        #expect(PushActions.items(["items": "not json"]).isEmpty)
        #expect(PushActions.shouldPull(["kind": "sync"]))
        #expect(PushActions.shouldPull(["aps": ["content-available": 1]]))
        // A plain alert with no change behind it (the test push) pulls nothing. Bound first: Swift Testing's
        // expansion of a negated call over nested literals doesn't evaluate the call.
        let plainAlert: [AnyHashable: Any] = ["kind": "test", "aps": ["alert": ["title": "t"]]]
        let pullsOnPlainAlert = PushActions.shouldPull(plainAlert)
        #expect(pullsOnPlainAlert == false)
        let unknownKind: [AnyHashable: Any] = ["kind": "test"]
        let pullsOnUnknownKind = PushActions.shouldPull(unknownKind)
        #expect(pullsOnUnknownKind == false)
    }

    @Test(arguments: [false, true]) func remindMeQueuesTheSnoozeWithNoSignal(deliveryFails: Bool) async throws {
        let root = FileManager.default.temporaryDirectory.appending(path: "push-\(UUID().uuidString)", directoryHint: .isDirectory)
        defer { UserDefaults.standard.removeObject(forKey: "MTLForceOffline"); try? FileManager.default.removeItem(at: root) }
        let store = OfflineStore(userId: "push-u1", apiURL: URL(string: "https://example.invalid")!, root: root)
        // Closed before the folder goes (defers run last first): enqueue schedules a sync, and a sync that outlives
        // the test would read a deleted database.
        defer { store.close() }
        store.forcedOffline = true
        let requestId = "push-test-\(UUID().uuidString)"
        var posted: [UNNotificationRequest] = []
        let queued = await PushActions.snooze(.week, aircraftId: "ac1", items: [PushItem(itemKey: "mx:annual", dueSignature: "2026-12-31")],
                                              requestId: requestId, thread: "aircraft-ac1", store: store,
                                              now: at("2026-11-18T15:00:00Z"), calendar: ny, postNotification: { request in
            posted.append(request)
            if deliveryFails { throw CocoaError(.featureUnsupported) }
        })
        #expect(posted.count == 1)
        #expect(posted.first?.identifier == requestId)
        #expect(posted.first?.content.title == "Reminder moved to Nov 25.")
        #expect(posted.first?.content.threadIdentifier == "aircraft-ac1")
        #expect(posted.first?.trigger == nil)
        #expect(queued)
        let change = try #require(store.items.first { $0.type == "reminder.snooze" })
        #expect(change.aircraftId == "ac1")
        #expect(change.payload["itemKey"] == .string("mx:annual"))
        #expect(change.payload["dueSignature"] == .string("2026-12-31"))
        #expect(change.payload["until"] == .string("2026-11-25T14:00:00Z"))
        #expect(change.status == "pending")
    }

    @Test func remindMeWithNothingToSnoozeQueuesNothing() async {
        #expect(await PushActions.snooze(.friday, aircraftId: "ac1", items: [], requestId: "r", thread: "t", store: nil) == false)
    }

    @Test func remindMeIntoAStoreThatRefusesReportsNothingQueued() async {
        let root = FileManager.default.temporaryDirectory.appending(path: "push-\(UUID().uuidString)", directoryHint: .isDirectory)
        defer { try? FileManager.default.removeItem(at: root) }
        let store = OfflineStore(userId: "push-u2", apiURL: URL(string: "https://example.invalid")!, root: root)
        store.close()
        let queued = await PushActions.snooze(.week, aircraftId: "ac1", items: [PushItem(itemKey: "mx:annual", dueSignature: "2026-12-31")],
                                              requestId: "push-test-\(UUID().uuidString)", thread: "aircraft-ac1", store: store)
        // Nothing went into the outbox, so the reminder stays as it was rather than claiming it moved.
        #expect(!queued)
    }

    @Test func theDeviceRecordCarriesVersionLocaleAndZone() {
        let body = NotifyAPI.deviceRecord(token: "apns", appVersion: "2.0.0", locale: Locale(identifier: "en_US"),
                                          zone: TimeZone(identifier: "America/New_York")!)
        #expect(body["token"] as? String == "apns")
        #expect(body["platform"] as? String == "ios")
        #expect(body["appVersion"] as? String == "2.0.0")
        #expect(body["locale"] as? String == "en-US")
        #expect(body["timeZone"] as? String == "America/New_York")
        // An older build or a missing version: no appVersion key, the server stores null.
        let offset = NotifyAPI.deviceRecord(token: "apns", appVersion: nil, locale: .current, zone: TimeZone(secondsFromGMT: 19800)!)
        #expect(offset["appVersion"] == nil)
    }

    /// Records what Push asks of the system.
    @MainActor final class RecordingAuthorizer: PushAuthorizer {
        var current: UNAuthorizationStatus
        let answer: UNAuthorizationStatus
        private(set) var requests = 0
        private(set) var registrations = 0
        private(set) var unregistrations = 0

        init(_ current: UNAuthorizationStatus, answer: UNAuthorizationStatus = .authorized) {
            self.current = current
            self.answer = answer
        }

        func status() async -> UNAuthorizationStatus { current }
        func request() async { requests += 1; current = answer }
        func registerRemote() { registrations += 1 }
        func unregisterRemote() { unregistrations += 1 }
    }

    @Test func sessionStartNeverShowsTheSystemPrompt() async {
        let defaults = UserDefaults.standard
        let savedOn = defaults.object(forKey: Push.onKey)
        defer { defaults.set(savedOn, forKey: Push.onKey) }
        defaults.removeObject(forKey: Push.onKey)

        // Not asked yet: start() neither asks nor registers.
        let fresh = RecordingAuthorizer(.notDetermined)
        let push = Push(authorizer: fresh)
        await push.start()
        await push.start()
        #expect(fresh.requests == 0)
        #expect(fresh.registrations == 0)
        #expect(push.authorization == .notDetermined)

        // Answered before (either way): start() registers, still without asking.
        for answered in [UNAuthorizationStatus.authorized, .denied, .provisional] {
            let a = RecordingAuthorizer(answered)
            await Push(authorizer: a).start()
            #expect(a.requests == 0)
            #expect(a.registrations == 1)
        }
    }

    @Test func thePrimerAsksOnceThenRegisters() async {
        let defaults = UserDefaults.standard
        let savedOn = defaults.object(forKey: Push.onKey)
        let savedSeen = defaults.object(forKey: PermissionPrimer.seenKey)
        defer {
            defaults.set(savedOn, forKey: Push.onKey)
            defaults.set(savedSeen, forKey: PermissionPrimer.seenKey)
        }
        defaults.removeObject(forKey: Push.onKey)
        defaults.removeObject(forKey: PermissionPrimer.seenKey)

        let a = RecordingAuthorizer(.notDetermined, answer: .authorized)
        let push = Push(authorizer: a)
        await push.requestPermission()
        #expect(a.requests == 1)
        #expect(a.registrations == 1)
        #expect(push.authorization == .authorized)
        #expect(defaults.bool(forKey: PermissionPrimer.seenKey))
    }

    @Test func remindersOffOnThisPhoneAsksAndRegistersNothing() async {
        let defaults = UserDefaults.standard
        let savedOn = defaults.object(forKey: Push.onKey)
        defer { defaults.set(savedOn, forKey: Push.onKey) }
        defaults.set(false, forKey: Push.onKey)
        let a = RecordingAuthorizer(.authorized)
        let push = Push(authorizer: a)
        await push.start()
        #expect(a.requests == 0)
        #expect(a.registrations == 0)
        #expect(push.state == .off)
    }

    @Test func permissionIsNeverAskedAtSessionStart() {
        // Session start registers only once the system has answered; until then nothing asks.
        #expect(!Push.registers(.notDetermined))
        #expect(Push.registers(.authorized))
        #expect(Push.registers(.denied))
        // The primer, and only after the first tracked item exists.
        #expect(!PermissionPrimer.shows(signedIn: true, phoneOn: true, authorization: .notDetermined, seen: false, hasItem: false))
        #expect(PermissionPrimer.shows(signedIn: true, phoneOn: true, authorization: .notDetermined, seen: false, hasItem: true))
        #expect(!PermissionPrimer.shows(signedIn: true, phoneOn: true, authorization: .notDetermined, seen: true, hasItem: true))
        #expect(!PermissionPrimer.shows(signedIn: true, phoneOn: true, authorization: .authorized, seen: false, hasItem: true))
        #expect(!PermissionPrimer.shows(signedIn: true, phoneOn: false, authorization: .notDetermined, seen: false, hasItem: true))
        #expect(!PermissionPrimer.shows(signedIn: true, phoneOn: true, authorization: nil, seen: false, hasItem: true))
    }

    // MARK: installation id (migration 0228, docs/mobile-and-sync.md)

    @Test func theInstallationIdIsMadeOnceAndStaysTheSame() throws {
        let store = MemoryInstallationStore()
        let first = try #require(InstallationID.current(store))
        #expect(UUID(uuidString: first) != nil)
        #expect(first == first.lowercased())
        #expect(InstallationID.current(store) == first)
        #expect(InstallationID.current(store) == first)
        #expect(store.saves == 1)
        // A stored id is used as it is, in the server's lower case.
        #expect(InstallationID.current(MemoryInstallationStore("6F9619FF-8B86-D011-B42D-00CF4FC964FF")) == "6f9619ff-8b86-d011-b42d-00cf4fc964ff")
        // A value that isn't a UUID is replaced once, then kept.
        let bad = MemoryInstallationStore("not-a-uuid")
        let replaced = try #require(InstallationID.current(bad))
        #expect(UUID(uuidString: replaced) != nil)
        #expect(InstallationID.current(bad) == replaced)
        #expect(bad.saves == 1)
        // The Keychain locked (before first unlock): no id this time, and nothing new is stored over the real one.
        let locked = MemoryInstallationStore(unreadable: true)
        #expect(InstallationID.current(locked) == nil)
        #expect(locked.saves == 0)
    }

    @Test func theKeychainKeepsTheIdForTheNextLaunch() throws {
        let store = KeychainInstallationIDStore(service: "com.mytaillog.app.tests.installation")
        store.remove()
        defer { store.remove() }
        let id = try #require(InstallationID.current(store))
        #expect(InstallationID.current(store) == id)
        let stored = try store.load()
        #expect(stored == id)
        // A second reader (the next launch) finds the same id; sign-out deletes only SessionKeychain's own service.
        #expect(InstallationID.current(KeychainInstallationIDStore(service: "com.mytaillog.app.tests.installation")) == id)
    }

    @Test func theDeviceRecordCarriesTheInstallationId() {
        let body = NotifyAPI.deviceRecord(token: "apns", installation: "6f9619ff-8b86-d011-b42d-00cf4fc964ff", appVersion: "2.0.0",
                                          locale: Locale(identifier: "en_US"), zone: TimeZone(identifier: "America/New_York")!)
        #expect(body["installation_id"] as? String == "6f9619ff-8b86-d011-b42d-00cf4fc964ff")
        let without = NotifyAPI.deviceRecord(token: "apns", installation: nil, appVersion: nil, locale: .current, zone: .current)
        #expect(without["installation_id"] == nil)
    }

    private func pushAPI() -> NotifyAPI {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [PushRouteStub.self]
        return NotifyAPI(apiURL: URL(string: "https://push.test/")!, token: { "session" }, http: URLSession(configuration: config))
    }

    @Test func everyRegistrationSendsTheSameInstallationId() async {
        let defaults = UserDefaults.standard
        let savedOn = defaults.object(forKey: Push.onKey)
        defer { defaults.set(savedOn, forKey: Push.onKey) }
        defaults.removeObject(forKey: Push.onKey)
        PushRouteStub.requests = []; PushRouteStub.status = 200; PushRouteStub.body = #"{"ok":true}"#
        let store = MemoryInstallationStore()
        let push = Push(authorizer: RecordingAuthorizer(.authorized), installation: { InstallationID.current(store) })
        push.api = pushAPI()
        await push.didRegister(Data([0xab, 0xcd]))
        await push.didRegister(Data([0x01, 0x02]))
        #expect(push.state == .registered)
        #expect(PushRouteStub.requests.count == 2)
        let ids = PushRouteStub.requests.map { $0.body["installation_id"] as? String }
        #expect(ids.count == 2 && ids[0] != nil && ids[0] == ids[1])
        #expect(PushRouteStub.requests.map { $0.body["token"] as? String } == ["abcd", "0102"])
        #expect(PushRouteStub.requests.allSatisfy { $0.request.httpMethod == "POST" && $0.request.url?.path == "/api/push" })
        await push.stop()
    }

    @Test func tokenInUseIsNotRetriedAndIsNotAFailure() async {
        let defaults = UserDefaults.standard
        let savedOn = defaults.object(forKey: Push.onKey)
        defer { defaults.set(savedOn, forKey: Push.onKey); PushRouteStub.status = 200; PushRouteStub.body = #"{"ok":true}"# }
        defaults.removeObject(forKey: Push.onKey)
        PushRouteStub.requests = []
        PushRouteStub.status = 409
        PushRouteStub.body = #"{"error":"This device is registered for notifications by another installation.","code":"token_in_use"}"#
        let authorizer = RecordingAuthorizer(.authorized)
        let push = Push(authorizer: authorizer, installation: { "6f9619ff-8b86-d011-b42d-00cf4fc964ff" })
        push.api = pushAPI()
        await push.didRegister(Data([0xab]))
        // One request, no retry, and the phone shows where its notifications are rather than an error.
        #expect(PushRouteStub.requests.count == 1)
        #expect(push.state == .elsewhere)
        #expect(authorizer.registrations == 0)
        // Sign-out doesn't try to unregister a token this install doesn't hold.
        PushRouteStub.requests = []
        await push.stop()
        #expect(PushRouteStub.requests.isEmpty)
        // A 409 that isn't token_in_use is still a failure.
        PushRouteStub.body = #"{"error":"Conflict."}"#
        await push.didRegister(Data([0xab]))
        #expect(push.state == .failed("Conflict."))
    }
}
