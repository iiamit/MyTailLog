import Foundation

// 06 M-HANGAR-02/03: the online-only hangar calls (05 §6.5: never queued) and the rules both apps share. Mirrors
// apps/core api/HangarApi.kt and domain/hangar/Hangar.kt; the server re-checks everything (lib/writes/aircraft.ts,
// lib/writes/setup.ts).

/// An FAA registry match (GET /api/registry?tail=…).
struct RegistryRecord: Decodable, Equatable, Sendable {
    let tailNumber: String
    var make: String?
    var model: String?
    var serialNumber: String?
    var year: Int?
    var engineMake: String?
    var engineModel: String?
    var registrantName: String?

    /// "1978 Cessna 172N", or nil when the registry gave none of it.
    var aircraftLine: String? { Self.join([year.map(String.init), make, model]) }
    var engineLine: String? { Self.join([engineMake, engineModel]) }
    private static func join(_ parts: [String?]) -> String? {
        let s = parts.compactMap { $0 }.joined(separator: " ").trimmingCharacters(in: .whitespaces)
        return s.isEmpty ? nil : s
    }
}

/// What the owner typed when the registry had no match ("Add N12345 anyway").
struct ManualDetails: Equatable, Sendable {
    var make: String?
    var model: String?
    var year: Int?
    var serialNumber: String?
}

struct EnrolledAircraft: Decodable, Equatable, Sendable {
    let id: String
    let tailNumber: String
    enum CodingKeys: String, CodingKey { case id, tailNumber = "tail_number" }
}

/// The hangar calls, a protocol so the UI test runs the whole flow against a stub.
protocol HangarService: Sendable {
    /// The registry's record, or nil when it has none (404).
    func lookup(_ tail: String) async throws -> RegistryRecord?
    /// `aircraft.enroll`; `id` is the client's idempotency key, so a retry finds the same row.
    func enroll(id: String, tail: String, record: RegistryRecord?, manual: ManualDetails?) async throws -> EnrolledAircraft
    func saveMeters(aircraftId: String, tach: Double?, hobbs: Double?) async throws
    /// A seeded Part 91 item's last date; the server refuses future dates.
    func saveItemDate(aircraftId: String, kind: String, date: String) async throws
    func reminders() async throws -> Bool
    func setReminders(_ on: Bool) async throws
    /// "How did you hear about MyTailLog?": the same profile field the web writes.
    func heardAbout(_ answer: String) async throws
    /// Every visible aircraft's worst status and Verdict (GET /api/hangar/summary, owner decision 8).
    func summary() async throws -> HangarSummary?
}

extension HangarService {
    /// A stub without statuses: the hangar keeps its role order and shows no marks.
    func summary() async throws -> HangarSummary? { nil }
}

/// The worst status on an aircraft, in Hangar order (06 M-HANGAR-01, owner decision 8). Mirrors core's HangarLevel.
enum HangarLevel: Int, Comparable, Sendable {
    case overdue, dueSoon, ok, unknown

    /// A level the server adds later reads as unknown: never claimed as fine.
    init(wire: String?) {
        switch wire {
        case "overdue": self = .overdue
        case "due_soon": self = .dueSoon
        case "ok": self = .ok
        default: self = .unknown
        }
    }

    static func < (a: HangarLevel, b: HangarLevel) -> Bool { a.rawValue < b.rawValue }

    /// The word that always goes with the mark (02 §5.2: never colour alone).
    var word: String {
        switch self {
        case .overdue: "Overdue"
        case .dueSoon: "Due soon"
        case .ok: "Current"
        case .unknown: "No status yet"
        }
    }

    var mark: MarkKind {
        switch self {
        case .overdue: .overdue
        case .dueSoon: .dueSoon
        case .ok: .current
        case .unknown: .noRecord
        }
    }
}

/// One aircraft's line in GET /api/hangar/summary: the Verdict sentence, the worst status, the item overdue longest.
struct HangarStatusRow: Codable, Equatable, Sendable {
    let id: String
    var level: String = "unknown"
    var verdict: String?
    var oldestOverdue: String?

    var worst: HangarLevel { HangarLevel(wire: level) }

    init(id: String, level: String = "unknown", verdict: String? = nil, oldestOverdue: String? = nil) {
        self.id = id
        self.level = level
        self.verdict = verdict
        self.oldestOverdue = oldestOverdue
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        level = try c.decodeIfPresent(String.self, forKey: .level) ?? "unknown"
        verdict = try c.decodeIfPresent(String.self, forKey: .verdict)
        oldestOverdue = try c.decodeIfPresent(String.self, forKey: .oldestOverdue)
    }

    private enum CodingKeys: String, CodingKey { case id, level, verdict, oldestOverdue }
}

/// GET /api/hangar/summary. `asOf` is when the server computed it; `stale` is set on the phone when this is the last
/// copy kept, shown because the server couldn't be reached (never written to the kept copy).
struct HangarSummary: Codable, Equatable, Sendable {
    let asOf: String
    var aircraft: [HangarStatusRow] = []
    var stale = false

    init(asOf: String, aircraft: [HangarStatusRow] = [], stale: Bool = false) {
        self.asOf = asOf
        self.aircraft = aircraft
        self.stale = stale
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        asOf = try c.decode(String.self, forKey: .asOf)
        aircraft = try c.decodeIfPresent([HangarStatusRow].self, forKey: .aircraft) ?? []
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(asOf, forKey: .asOf)
        try c.encode(aircraft, forKey: .aircraft)
    }

    private enum CodingKeys: String, CodingKey { case asOf, aircraft }

    func row(_ aircraftId: String) -> HangarStatusRow? { aircraft.first { $0.id == aircraftId } }

    /// A row's status: the summary's, or unknown when it doesn't name the aircraft (never shown as fine).
    func status(_ aircraftId: String) -> HangarStatusRow { row(aircraftId) ?? HangarStatusRow(id: aircraftId) }
}

struct HangarAPI: HangarService {
    let apiURL: URL
    let token: @Sendable () async throws -> String
    var http: URLSession = .shared

    /// A failed call. `message` is the server's own `{"error": "..."}` text when it tells the owner what to change
    /// (a refused date, an unknown item, a tail already enrolled); nil keeps the app's "check your signal" message.
    struct HTTPError: Error {
        let status: Int
        var message: String? = nil

        static let refusals: Set<Int> = [400, 404, 409, 422]

        static func from(status: Int, data: Data) -> HTTPError {
            guard refusals.contains(status),
                  let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let text = (json["error"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
                  !text.isEmpty, text.count <= 200 else { return HTTPError(status: status) }
            return HTTPError(status: status, message: text)
        }
    }

    /// The server's refusal text for `error`, or nil when the generic signal message is right.
    static func refusalMessage(_ error: Error) -> String? { (error as? HTTPError)?.message }

    func lookup(_ tail: String) async throws -> RegistryRecord? {
        let url = apiURL.appending(path: "api/registry").appending(queryItems: [URLQueryItem(name: "tail", value: tail)])
        let (data, status) = try await send(url, method: "GET", body: nil)
        if status == 404 { return nil }
        guard (200..<300).contains(status) else { throw HTTPError(status: status) }
        struct Reply: Decodable { let record: RegistryRecord? }
        return try JSONDecoder().decode(Reply.self, from: data).record
    }

    func enroll(id: String, tail: String, record: RegistryRecord?, manual: ManualDetails?) async throws -> EnrolledAircraft {
        struct Reply: Decodable { let aircraft: EnrolledAircraft }
        let data = try await post("api/aircraft/enroll", Self.enrollBody(id: id, tail: tail, record: record, manual: manual))
        return try JSONDecoder().decode(Reply.self, from: data).aircraft
    }

    func saveMeters(aircraftId: String, tach: Double?, hobbs: Double?) async throws {
        _ = try await post("api/aircraft/\(aircraftId)/setup", ["meters": ["tach": tach.map { $0 as Any } ?? NSNull(), "hobbs": hobbs.map { $0 as Any } ?? NSNull()]])
    }

    func saveItemDate(aircraftId: String, kind: String, date: String) async throws {
        _ = try await post("api/aircraft/\(aircraftId)/setup", ["item": ["kind": kind, "date": date]])
    }

    func reminders() async throws -> Bool {
        let (data, status) = try await send(apiURL.appending(path: "api/me/preferences"), method: "GET", body: nil)
        guard (200..<300).contains(status) else { throw HTTPError(status: status) }
        return ((try JSONSerialization.jsonObject(with: data) as? [String: Any])?["notify_due"] as? Bool) == true
    }

    func setReminders(_ on: Bool) async throws {
        let (_, status) = try await send(apiURL.appending(path: "api/me/preferences"), method: "PATCH",
                                         body: try JSONSerialization.data(withJSONObject: ["notify_due": on]))
        guard (200..<300).contains(status) else { throw HTTPError(status: status) }
    }

    func heardAbout(_ answer: String) async throws {
        _ = try await post("api/growth/heard-about", ["answer": answer])
    }

    func summary() async throws -> HangarSummary? {
        let (data, status) = try await send(apiURL.appending(path: "api/hangar/summary"), method: "GET", body: nil)
        guard (200..<300).contains(status) else { throw HTTPError(status: status) }
        return try JSONDecoder().decode(HangarSummary.self, from: data)
    }

    /// The Hangar's summary, online first (owner decision 8): the server's answer is kept; the kept copy, marked stale,
    /// when the server can't be reached (no signal, or an outage). A refusal (signed out, or a server without the
    /// endpoint) gives nil, so the hangar keeps its role order rather than showing an old answer as current.
    static func keptSummary(fetch: () async throws -> HangarSummary?, load: () async -> Data?,
                            save: (Data) async -> Void) async -> HangarSummary? {
        func kept() async -> HangarSummary? {
            guard let data = await load(), var s = try? JSONDecoder().decode(HangarSummary.self, from: data) else { return nil }
            s.stale = true
            return s
        }
        do {
            guard let s = try await fetch() else { return nil }
            if let data = try? JSONEncoder().encode(s) { await save(data) }
            return s
        } catch let e as HTTPError {
            return e.status >= 500 ? await kept() : nil
        } catch {
            return await kept()
        }
    }

    /// The enroll body: the web form's field names (pickEnrollFields). What the owner typed wins over the registry.
    static func enrollBody(id: String, tail: String, record: RegistryRecord?, manual: ManualDetails?) -> [String: Any] {
        var body: [String: Any] = ["id": id, "tail_number": tail]
        func text(_ key: String, _ v: String?) {
            if let t = v?.trimmingCharacters(in: .whitespaces), !t.isEmpty { body[key] = t }
        }
        text("make", manual?.make ?? record?.make)
        text("model", manual?.model ?? record?.model)
        text("serial_number", manual?.serialNumber ?? record?.serialNumber)
        if let year = manual?.year ?? record?.year { body["year"] = year }
        return body
    }

    private func post(_ path: String, _ body: [String: Any]) async throws -> Data {
        let (data, status) = try await send(apiURL.appending(path: path), method: "POST", body: try JSONSerialization.data(withJSONObject: body))
        guard (200..<300).contains(status) else { throw HTTPError.from(status: status, data: data) }
        return data
    }

    private func send(_ url: URL, method: String, body: Data?) async throws -> (Data, Int) {
        var request = URLRequest(url: url, timeoutInterval: 30)
        request.httpMethod = method
        request.setValue("Bearer \(try await token())", forHTTPHeaderField: "Authorization")
        if let body {
            request.httpBody = body
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        let (data, response) = try await http.data(for: request)
        return (data, (response as? HTTPURLResponse)?.statusCode ?? 0)
    }
}

/// The rules of Add an aircraft and first setup (core domain/hangar/Hangar.kt, held to the same cases in HangarTests).
enum HangarRules {
    /// Trimmed, upper-cased, spaces gone, and "N" added to a US mark typed without it ("734dm" → "N734DM").
    static func normalizeTail(_ input: String) -> String {
        let t = input.uppercased().filter { !$0.isWhitespace }
        return t.first?.isNumber == true ? "N" + t : t
    }

    /// 2 to 10 letters, digits or dashes, starting with a letter or digit.
    static func isLookupTail(_ tail: String) -> Bool {
        guard (2...10).contains(tail.count), let first = tail.first, first.isLetter || first.isNumber else { return false }
        return tail.allSatisfy { ("A"..."Z").contains($0) || ("0"..."9").contains($0) || $0 == "-" }
    }

    static func daysInMonth(year: Int, month: Int) -> Int {
        switch month {
        case 2: (year % 4 == 0 && year % 100 != 0) || year % 400 == 0 ? 29 : 28
        case 4, 6, 9, 11: 30
        default: 31
        }
    }

    /// The last annual from "month and year, day optional": the end of the month without a day (today when it is this
    /// month); nil when the date isn't real or is after `today` (yyyy-MM-dd).
    static func annualDate(year: Int, month: Int, day: Int?, today: String) -> String? {
        guard (1900...9999).contains(year), (1...12).contains(month) else { return nil }
        let last = daysInMonth(year: year, month: month)
        if let day, !(1...last).contains(day) { return nil }
        let date = String(format: "%04d-%02d-%02d", year, month, day ?? last)
        if date <= today { return date }
        if day == nil && date.prefix(7) == today.prefix(7) { return today }
        return nil
    }

    /// The answers the web's heard-about card accepts (apps/web/src/lib/signupSource.ts), in its order, with its labels.
    static let heardAbout: [(key: String, label: String)] = [
        ("reddit", "Reddit"), ("facebook_group", "Facebook group"), ("forum", "Pilots of America / forum"), ("type_club", "Type club"),
        ("search", "Search"), ("app_store", "App Store / Play"), ("friend_or_mechanic", "Friend or mechanic"),
        ("myflightbook", "MyFlightBook"), ("other", "Other"),
    ]

    /// Hangar order without a snapshot per aircraft: the owner's own, then shared (editor before viewer), the demo last;
    /// ties by tail number.
    static func order(_ list: [AircraftAccess]) -> [AircraftAccess] {
        func rank(_ a: AircraftAccess) -> Int {
            if a.isDemo { return 3 }
            switch a.role { case .owner: return 0; case .editor: return 1; case .viewer: return 2 }
        }
        return list.sorted { (rank($0), $0.tailNumber) < (rank($1), $1.tailNumber) }
    }

    /// The Hangar's order once the server's summary is in (owner decision 8): worst status first (overdue, due soon, ok,
    /// then unknown, which includes an aircraft the summary doesn't name), ties by tail; the demo stays last. With no
    /// summary at all it is `order`. Mirrors core's hangarStatusOrder.
    static func statusOrder(_ list: [AircraftAccess], summary: HangarSummary?) -> [AircraftAccess] {
        guard let summary else { return order(list) }
        func key(_ a: AircraftAccess) -> (Int, Int, String) {
            (a.isDemo ? 1 : 0, (summary.row(a.id)?.worst ?? .unknown).rawValue, a.tailNumber)
        }
        return list.sorted { key($0) < key($1) }
    }

    /// "Nov 29, 3:05 PM" in this phone's zone, from the summary's asOf; the raw text if it doesn't parse.
    static func asOfText(_ asOf: String, zone: TimeZone = .current) -> String {
        guard let date = Day.instant(asOf) else { return asOf }
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = zone
        f.dateFormat = "MMM d, h:mm a"
        return f.string(from: date)
    }

    /// Open the hangar on launch while the account has no aircraft of its own (only the demo, or nothing).
    static func needsHangar(aircraft: [AircraftAccess], loaded: Bool) -> Bool {
        loaded && !aircraft.contains { !$0.isDemo }
    }
}
