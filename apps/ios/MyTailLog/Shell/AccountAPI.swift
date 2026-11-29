import Foundation

/// What a deletion attempt came to; Settings maps each to copy and never shows raw server text (core's DeletionOutcome).
/// `needsSupport` is the server's 409 `signed_entries`: the account has logbook entries signed in MyTailLog, which can't
/// be deleted automatically, so retrying never helps and the owner emails support instead.
enum DeletionOutcome: Equatable, Sendable { case deleted, noSignal, signedOut, needsSupport, refused, serverError }

/// Account deletion from the phone (05 §8.6, App Store 5.1.1(v)): `POST /api/account/delete` with
/// `{"confirm":"delete"}` and the caller's own bearer token. Online only; the phone is wiped only after `.deleted`.
struct AccountAPI: Sendable {
    let apiURL: URL
    let token: @Sendable () async throws -> String
    var http: URLSession = .shared

    /// The word the owner types, and what the server's `confirm` must say (any case).
    static let confirmWord = "delete"

    /// Where an owner whose account can't be deleted from the phone writes (the server's 409 copy names it too).
    static let supportEmail = "support@mytaillog.com"
    static let supportMail = URL(string: "mailto:support@mytaillog.com?subject=Delete%20my%20MyTailLog%20account")!

    /// Whether the typed confirmation unlocks Delete: "delete" in any case, spaces around it ignored.
    static func confirms(_ typed: String) -> Bool {
        typed.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == confirmWord
    }

    func deleteAccount() async -> DeletionOutcome {
        guard let bearer = try? await token() else { return .signedOut }
        var request = URLRequest(url: apiURL.appending(path: "api/account/delete"), timeoutInterval: 60)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("Bearer \(bearer)", forHTTPHeaderField: "Authorization")
        request.httpBody = Data(#"{"confirm":"delete"}"#.utf8)
        let response: URLResponse
        do {
            (_, response) = try await http.data(for: request)
        } catch {
            return .noSignal
        }
        switch (response as? HTTPURLResponse)?.statusCode ?? 0 {
        case 200..<300: return .deleted
        case 401: return .signedOut
        case 408: return .noSignal
        case 409: return .needsSupport
        case 400..<500: return .refused
        default: return .serverError
        }
    }
}
