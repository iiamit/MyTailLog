import SwiftUI

/// One in-app search result from the mirror's index (06 M-ASK-01): `kind` is entry · item · ad · document · squawk ·
/// equipment; `trust` an entry's TrustMark value; `status` a squawk's or AD's.
struct SearchHitRow: Decodable, Equatable, Identifiable, Sendable {
    let kind: String
    let id: String
    let aircraftId: String
    let title: String
    let date: String?
    let pageId: String?
    let logbookId: String?
    let trust: String?
    let status: String?

    struct KindGroup: Sendable { let kind: String; let title: String }

    /// The M-ASK-01 order.
    static let groups: [KindGroup] = [
        KindGroup(kind: "entry", title: "Entries"), KindGroup(kind: "item", title: "Tracked items"), KindGroup(kind: "ad", title: "ADs"),
        KindGroup(kind: "document", title: "Documents"), KindGroup(kind: "squawk", title: "Squawks"), KindGroup(kind: "equipment", title: "Equipment"),
    ]
}

/// Ask's allowance (14 D8): the server's count against the published cap of 30.
struct AskAllowance: Codable, Equatable, Sendable {
    let used: Int
    let cap: Int
    let left: Int
    var nextFreeAt: String? = nil
}

/// A confirmed entry the answer relied on; it opens the entry with its page.
struct AskCitation: Codable, Equatable, Identifiable, Sendable {
    let id: String
    let date: String?
    let label: String
    let snippet: String
    let pageId: String?
}

struct AskAnswer: Codable, Equatable, Sendable {
    let answer: String
    var citations: [AskCitation] = []
    var allowance: AskAllowance? = nil
}

/// Ask refused, in words, with the allowance when the server sent it (429 is the cap).
struct AskRefusal: Error, Equatable {
    let status: Int
    let message: String
    let allowance: AskAllowance?
}

/// Ask through the web's Ask route, the one the desk uses (`/api/aircraft/{id}/ask`, Bearer). Online only; free with a
/// published cap (M8), counted and enforced by the server, which returns the allowance with every reply.
struct AskClient: Sendable {
    let apiURL: URL
    var http: URLSession = .shared
    let token: @Sendable () async throws -> String

    private struct ErrorBody: Decodable { let error: String?; let allowance: AskAllowance? }
    private struct AllowanceBody: Decodable { let allowance: AskAllowance? }

    private func url(_ aircraftId: String) -> URL { apiURL.appending(path: "api/aircraft/\(aircraftId)/ask") }

    func allowance(_ aircraftId: String) async throws -> AskAllowance? {
        var request = URLRequest(url: url(aircraftId), timeoutInterval: 20)
        request.setValue("Bearer \(try await token())", forHTTPHeaderField: "Authorization")
        let data = try await send(request)
        return try JSONDecoder().decode(AllowanceBody.self, from: data).allowance
    }

    func ask(_ aircraftId: String, question: String) async throws -> AskAnswer {
        var request = URLRequest(url: url(aircraftId), timeoutInterval: 60)
        request.httpMethod = "POST"
        request.setValue("Bearer \(try await token())", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(["question": question.trimmingCharacters(in: .whitespacesAndNewlines)])
        return try JSONDecoder().decode(AskAnswer.self, from: try await send(request))
    }

    private func send(_ request: URLRequest) async throws -> Data {
        let (data, response) = try await http.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
            let body = try? JSONDecoder().decode(ErrorBody.self, from: data)
            throw AskRefusal(status: status, message: body?.error ?? SearchAskModel.askFailed, allowance: body?.allowance)
        }
        return data
    }
}

/// Search over the phone's mirror (offline OK) and Ask through the server. The answer is kept per aircraft for the
/// session and cleared on aircraft change (M-ASK-01).
@MainActor @Observable
final class SearchAskModel {
    nonisolated static let askFailed = "Asking didn't work. Try again."

    private(set) var aircraftId: String?
    private(set) var query = ""
    private(set) var hits: [SearchHitRow] = []
    private(set) var allowance: AskAllowance?
    private(set) var asking = false
    private(set) var asked: String?
    private(set) var answer: AskAnswer?
    private(set) var error: String?
    private(set) var recent: [String] = []

    typealias Search = @MainActor (String, String) -> [SearchHitRow]
    typealias IsQuestion = @MainActor (String) -> Bool
    typealias Ask = @MainActor (String, String) async throws -> AskAnswer
    typealias Allowance = @MainActor (String) async throws -> AskAllowance?

    /// The signed-in user whose store this model searches; nil for previews and stubs.
    let userId: String?
    private let search: Search
    private let isQuestion: IsQuestion
    private let askServer: Ask
    private let fetchAllowance: Allowance

    init(userId: String? = nil, search: @escaping Search, isQuestion: @escaping IsQuestion, ask: @escaping Ask, allowance: @escaping Allowance) {
        self.userId = userId
        self.search = search
        self.isQuestion = isQuestion
        self.askServer = ask
        self.fetchAllowance = allowance
    }

    /// Search over `offline`'s mirror and Ask through `client`, for the store's user.
    static func live(_ offline: OfflineStore, client: AskClient) -> SearchAskModel {
        live(offline, ask: { id, q in try await client.ask(id, question: q) }, allowance: { id in try await client.allowance(id) })
    }

    static func live(_ offline: OfflineStore, ask: @escaping Ask, allowance: @escaping Allowance) -> SearchAskModel {
        SearchAskModel(
            userId: offline.userId,
            search: { [weak offline] id, text in offline?.search(aircraftId: id, text: text) ?? [] },
            isQuestion: { [weak offline] text in offline?.looksLikeQuestion(text) ?? false },
            ask: ask,
            allowance: allowance)
    }

    /// The model for `userId`: `existing` when it is theirs, otherwise a new one, so the next account on this phone
    /// never sees the last one's recent questions and never searches a store that was closed at sign-out.
    static func forUser(_ userId: String, existing: SearchAskModel?, make: () -> SearchAskModel) -> SearchAskModel {
        if let existing, existing.userId == userId { return existing }
        return make()
    }

    var readsAsQuestion: Bool { isQuestion(query) }

    func show(_ id: String?) {
        guard id != aircraftId else { return }
        aircraftId = id
        query = ""; hits = []; allowance = nil; asking = false; asked = nil; answer = nil; error = nil
    }

    func opened(online: Bool) async {
        guard online, let id = aircraftId, let a = try? await fetchAllowance(id), aircraftId == id else { return }
        allowance = a
    }

    func type(_ text: String) {
        query = text
        error = nil
        guard let id = aircraftId, !text.trimmingCharacters(in: .whitespaces).isEmpty else { hits = []; return }
        hits = search(id, text)
    }

    func ask(_ question: String? = nil) async {
        guard let id = aircraftId, !asking else { return }
        let q = (question ?? query).trimmingCharacters(in: .whitespacesAndNewlines)
        guard !q.isEmpty else { return }
        asking = true; asked = q; answer = nil; error = nil
        recent = Array(([q] + recent.filter { $0 != q }).prefix(5))
        do {
            let a = try await askServer(id, q)
            guard aircraftId == id else { return }
            answer = a
            if let left = a.allowance { allowance = left }
        } catch let refusal as AskRefusal {
            guard aircraftId == id else { return }
            error = refusal.message
            if let left = refusal.allowance { allowance = left }
        } catch {
            guard aircraftId == id else { return }
            self.error = Self.askFailed
        }
        asking = false
    }

    func clear() { query = ""; hits = []; asked = nil; answer = nil; error = nil }
}

/// Where a result or citation goes (05 §5.5).
func searchLanding(kind: String, id: String, tablet: Bool) -> Landing {
    switch kind {
    case "entry": return Landing(section: .books, then: .push(BooksRoute.entry(id)))
    case "item": return Landing(section: .maint, then: .push(RecRoute.item(id)))
    case "ad": return Landing(section: .maint, then: .push(RecRoute.ad(id)))
    case "squawk": return Landing(section: .maint, then: .push(RecRoute.squawk(id)))
    case "document": return landing(AppLink(aircraftId: nil, target: .doc, arg: id), tablet: tablet)
    default: return Landing(section: .aircraft, then: .push(RecRoute.component(id)))
    }
}

/// "2005-09-14" → "Sep 14, 2005".
func searchDate(_ iso: String?) -> String? {
    guard let iso else { return nil }
    let f = DateFormatter()
    f.locale = Locale(identifier: "en_US_POSIX")
    f.dateFormat = "yyyy-MM-dd"
    guard let d = f.date(from: String(iso.prefix(10))) else { return iso }
    return d.formatted(.dateTime.month(.abbreviated).day().year())
}

/// M-ASK-01 Search and Ask: a full-screen cover on the leaf, the field at the top with the keyboard up.
struct SearchAskView: View {
    let model: SearchAskModel
    let tail: String?
    let online: Bool
    let onOpen: @MainActor (Landing) -> Void
    var tablet = false
    @Environment(\.dismiss) private var dismiss
    @FocusState private var focused: Bool

    private static let tries = ["When was the engine last overhauled?", "Last annual", "ELT battery", "GTN 650"]

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: Tokens.Space.s2) {
                HStack(spacing: Tokens.Space.s2) {
                    Icon("search").foregroundStyle(Tokens.Colors.ink2)
                    TextField(tail.map { "Search or ask about \($0)" } ?? "Search or ask", text: Binding(get: { model.query }, set: { model.type($0) }))
                        .dFont(.body)
                        .focused($focused)
                        .submitLabel(model.readsAsQuestion && online ? .send : .search)
                        .onSubmit { if model.readsAsQuestion && online { Task { await model.ask() } } }
                        .accessibilityIdentifier("search-field")
                }
                .padding(.horizontal, Tokens.Space.s3)
                .frame(minHeight: Tokens.Size.phoneTouchMin)
                .background(Tokens.Colors.leaf2, in: RoundedRectangle(cornerRadius: Tokens.Radius.m))
                Button("Cancel") { dismiss() }
                    .dFont(.bodyStrong, weight: 600)
                    .foregroundStyle(Tokens.Colors.ink)
                    .frame(minWidth: Tokens.Size.phoneTouchMin, minHeight: Tokens.Size.phoneTouchMin)
            }
            .padding(.horizontal, Tokens.Space.s4)
            .padding(.top, Tokens.Space.s2)
            Text(allowanceText)
                .dFont(.caption)
                .foregroundStyle(Tokens.Colors.ink3)
                .padding(.horizontal, Tokens.Space.s4)
                .padding(.vertical, Tokens.Space.s1)
                .accessibilityIdentifier("ask-allowance")
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    if model.query.isEmpty && model.asked == nil { suggestions }
                    if !model.query.isEmpty && model.readsAsQuestion { askRow }
                    if model.asking || model.answer != nil || model.error != nil { answerBlock }
                    if !model.query.isEmpty { results }
                    if !model.query.isEmpty && !model.readsAsQuestion { askRow }
                }
                .padding(.horizontal, Tokens.Space.s4)
                .padding(.bottom, Tokens.Space.s6)
            }
        }
        .background(Tokens.Colors.leaf)
        .task { focused = true }
        // Again when signal comes back, so the allowance line and Ask work without reopening.
        .task(id: online) { await model.opened(online: online) }
    }

    private var allowanceText: String {
        if !online { return "Asking needs signal. Search still works on this phone." }
        if let a = model.allowance { return "\(a.left) of \(a.cap) questions left today." }
        return "Asking needs signal. Search works on this phone."
    }

    @ViewBuilder private var suggestions: some View {
        if !model.recent.isEmpty {
            GroupTitle(text: "Recent")
            ForEach(model.recent, id: \.self) { r in
                Button { model.type(r) } label: { row(title: r, meta: nil) }.buttonStyle(.plain)
            }
        }
        GroupTitle(text: "Try")
        ForEach(Self.tries, id: \.self) { t in
            Button { model.type(t) } label: { row(title: t, meta: nil) }.buttonStyle(.plain)
        }
    }

    private var askRow: some View {
        Button { Task { await model.ask() } } label: {
            HStack(spacing: Tokens.Space.s3) {
                Icon("circle-help", size: 22).foregroundStyle(Tokens.Colors.ink)
                VStack(alignment: .leading, spacing: 2) {
                    Text("Ask: \(model.query.trimmingCharacters(in: .whitespaces))").dFont(.body).foregroundStyle(Tokens.Colors.ink).lineLimit(2)
                    if !online { Text("Asking needs signal. Search still works on this phone.").dFont(.small).foregroundStyle(Tokens.Colors.ink3) }
                }
                Spacer(minLength: 0)
            }
            .frame(minHeight: Tokens.Size.phoneRowMin)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(!online || model.asking)
        .accessibilityIdentifier("ask-row")
    }

    @ViewBuilder private var answerBlock: some View {
        VStack(alignment: .leading, spacing: Tokens.Space.s2) {
            if model.asking {
                HStack(spacing: Tokens.Space.s2) {
                    ProgressView().controlSize(.small)
                    Text("Reading the logbooks").dFont(.body).foregroundStyle(Tokens.Colors.ink2)
                }
            } else if let error = model.error {
                Text(error).dFont(.body).foregroundStyle(Tokens.Colors.alarmText)
            } else if let a = model.answer {
                let n = a.citations.count
                Text(n == 0 ? "No answer" : n == 1 ? "Answer from 1 confirmed entry" : "Answer from \(n) confirmed entries")
                    .dFont(.small, weight: 700).foregroundStyle(Tokens.Colors.ink3)
                Text(a.answer).dFont(.lede).foregroundStyle(Tokens.Colors.ink)
                    .textSelection(.enabled)
                    .accessibilityIdentifier("ask-answer")
                ForEach(a.citations) { c in
                    // The entry screen leads with the cited page (EntryScreen's page mat, crop highlighted), so this
                    // opens the page with the entry under it, the same page Android opens straight.
                    Button { onOpen(searchLanding(kind: "entry", id: c.id, tablet: tablet)); dismiss() } label: {
                        row(title: c.snippet, meta: [c.label, searchDate(c.date), c.pageId == nil ? nil : "open page"].compactMap { $0 }.joined(separator: " · "))
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("cite-\(c.id)")
                }
                Text("Answers come from confirmed entries.").dFont(.small).foregroundStyle(Tokens.Colors.ink3)
            }
            if !model.asking && (model.answer != nil || model.error != nil) {
                Button("New question") { model.clear() }
                    .dFont(.bodyStrong, weight: 600)
                    .foregroundStyle(Tokens.Colors.ink)
                    .frame(minHeight: Tokens.Size.phoneTouchMin)
            }
        }
        .padding(.top, Tokens.Space.s4)
        .accessibilityElement(children: .contain)
    }

    @ViewBuilder private var results: some View {
        let n = model.hits.count
        Text(n == 1 ? "1 match on this phone" : "\(n) matches on this phone")
            .dFont(.caption).foregroundStyle(Tokens.Colors.ink3)
            .padding(.top, Tokens.Space.s3)
            .accessibilityIdentifier("search-count")
        ForEach(SearchHitRow.groups, id: \.kind) { group in
            let rows = model.hits.filter { $0.kind == group.kind }
            if !rows.isEmpty {
                GroupTitle(text: group.title, count: rows.count)
                ForEach(rows) { h in
                    Button { onOpen(searchLanding(kind: h.kind, id: h.id, tablet: tablet)); dismiss() } label: {
                        row(title: h.title, meta: [searchDate(h.date), h.status?.replacingOccurrences(of: "_", with: " "),
                                                   h.kind == "entry" && h.trust == "ai_read" ? "Read by AI" : nil].compactMap { $0 }.joined(separator: " · "))
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("hit-\(h.id)")
                }
            }
        }
    }

    private func row(title: String, meta: String?) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title).dFont(.body).foregroundStyle(Tokens.Colors.ink).lineLimit(2)
            if let meta, !meta.isEmpty { Text(meta).dFont(.small).foregroundStyle(Tokens.Colors.ink2) }
        }
        .frame(maxWidth: .infinity, minHeight: Tokens.Size.phoneRowMin, alignment: .leading)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isButton)
    }
}

/// PhoneGroupHeader (02 §9.6): 14/700 ink-3 over a 2pt ink rule, the count after it.
private struct GroupTitle: View {
    let text: String
    var count: Int? = nil

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: Tokens.Space.s2) {
                Text(text).dFont(.small, weight: 700)
                if let count { Text("\(count)").dFont(.small) }
            }
            .foregroundStyle(Tokens.Colors.ink3)
            Rectangle().fill(Tokens.Colors.ink).frame(height: 2)
        }
        .padding(.top, Tokens.Space.s4)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }
}
