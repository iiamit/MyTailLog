import Foundation
import Security

/// Where this install's id is kept. A protocol so the tests can count what is generated and stored.
protocol InstallationIDStore: Sendable {
    /// Nil when nothing is stored; throws when the store can't be read now (the phone not unlocked since it started).
    func load() throws -> String?
    /// False when the id could not be kept (the Keychain is locked or refused it).
    func save(_ id: String) -> Bool
}

/// The Keychain, this device only and readable after first unlock, never synchronised: an iCloud Keychain sync or an
/// encrypted backup restored onto another phone must not carry the id there.
struct KeychainInstallationIDStore: InstallationIDStore {
    var service = "com.mytaillog.app.installation"
    private static let account = "installation-id"

    private var query: [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: Self.account,
            kSecAttrSynchronizable as String: kCFBooleanFalse as Any,
        ]
    }

    struct Unreadable: Error { let status: OSStatus }

    func load() throws -> String? {
        var q = query
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        let status = SecItemCopyMatching(q as CFDictionary, &item)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = item as? Data else { throw Unreadable(status: status) }
        return String(decoding: data, as: UTF8.self)
    }

    /// Replaces what is there; only reached when nothing usable is stored (InstallationID holds a lock around it).
    func save(_ id: String) -> Bool {
        SecItemDelete(query as CFDictionary)
        var q = query
        q[kSecValueData as String] = Data(id.utf8)
        q[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        return SecItemAdd(q as CFDictionary, nil) == errSecSuccess
    }

    /// Tests only.
    func remove() { SecItemDelete(query as CFDictionary) }
}

/// This install's id for POST /api/push (migration 0228, docs/mobile-and-sync.md "Auth: Bearer, not cookies"): a UUID
/// made once and sent with every registration, so a push token bound to this install moves only to a caller that sends
/// the same id.
///
/// It names the install, not the account, so sign-out, account deletion and `DeviceCopy.forgetShared` leave it alone
/// (it is not in `SessionKeychain`'s service). A new id on the same phone would make the server refuse that phone's own
/// token to the next account signed in on it (409 token_in_use) whenever the previous account's row was not removed.
enum InstallationID {
    private static let lock = NSLock()

    /// The stored id, made and stored on first use. Nil when it can't be read or stored: the registration then goes
    /// without an id (still accepted, and it leaves the token's binding as it was) rather than with a new one that would
    /// replace the id this install already has.
    static func current(_ store: any InstallationIDStore = KeychainInstallationIDStore()) -> String? {
        lock.withLock {
            let stored: String?
            do { stored = try store.load() } catch { return nil }
            if let stored, let uuid = UUID(uuidString: stored) { return uuid.uuidString.lowercased() }
            let id = UUID().uuidString.lowercased()
            return store.save(id) ? id : nil
        }
    }
}
