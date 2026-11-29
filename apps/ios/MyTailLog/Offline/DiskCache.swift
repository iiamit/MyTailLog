import Foundation

/// What M-SYS-02 calls "cached pages" on this phone (06 › On this phone: "pages 1.2 GB", Clear cached pages): page
/// images the app can fetch again. Never the databases, held uploads, document copies, or the aircraft list, Status
/// snapshots and Logbooks maps under `Cache/` that offline Hangar and Status read (M1, M2). The page-image cache
/// (NAT-09) keeps its files under `PageCache`; its own LRU may replace `trim`.
struct DiskCache: Sendable {
    let roots: [URL]

    private func files() -> [(url: URL, bytes: Int, used: Date)] {
        let fm = FileManager.default
        let keys: [URLResourceKey] = [.isRegularFileKey, .totalFileAllocatedSizeKey, .fileSizeKey, .contentModificationDateKey]
        return roots.flatMap { root -> [(url: URL, bytes: Int, used: Date)] in
            guard let e = fm.enumerator(at: root, includingPropertiesForKeys: keys) else { return [] }
            return e.compactMap { item in
                guard let url = item as? URL, let v = try? url.resourceValues(forKeys: Set(keys)), v.isRegularFile == true else { return nil }
                return (url, v.fileSize ?? v.totalFileAllocatedSize ?? 0, v.contentModificationDate ?? .distantPast)
            }
        }
    }

    /// Bytes the cache holds now.
    func bytes() -> Int { files().reduce(0) { $0 + $1.bytes } }

    /// Deletes every cached file; returns the bytes freed.
    @discardableResult
    func clear() -> Int {
        files().reduce(0) { freed, f in (try? FileManager.default.removeItem(at: f.url)) != nil ? freed + f.bytes : freed }
    }

    /// Oldest first (by modification date: a reader that wants true LRU touches a file when it opens it) until the
    /// cache is at most `ceiling` bytes; returns the bytes freed.
    @discardableResult
    func trim(to ceiling: Int) -> Int {
        let all = files().sorted { $0.used < $1.used }
        var total = all.reduce(0) { $0 + $1.bytes }
        var freed = 0
        for f in all where total > ceiling {
            if (try? FileManager.default.removeItem(at: f.url)) != nil { total -= f.bytes; freed += f.bytes }
        }
        return freed
    }

    /// Every file under `dir`, in bytes.
    static func folderBytes(_ dir: URL) -> Int { DiskCache(roots: [dir]).bytes() }
}

/// The page cache limit (06 M-SYS-02): 500 MB, 1 GB, 2 GB or no limit, kept per phone.
enum CacheCeiling: String, CaseIterable, Identifiable, Sendable {
    case mb500, gb1, gb2, none
    var id: Self { self }
    static let key = "cacheCeiling"
    static let `default` = CacheCeiling.mb500

    var bytes: Int? {
        switch self {
        case .mb500: 500_000_000
        case .gb1: 1_000_000_000
        case .gb2: 2_000_000_000
        case .none: nil
        }
    }

    var label: String {
        switch self {
        case .mb500: "500 MB"
        case .gb1: "1 GB"
        case .gb2: "2 GB"
        case .none: "No limit"
        }
    }

    static var current: CacheCeiling { UserDefaults.standard.string(forKey: key).flatMap(CacheCeiling.init(rawValue:)) ?? .default }
}

/// Appearance (14-decisions C8, M6.5): follow the phone, always light (reads best outdoors), or always dark.
enum Appearance: String, CaseIterable, Identifiable, Sendable {
    case system, light, dark
    var id: Self { self }
    static let key = "appearance"

    var label: String {
        switch self {
        case .system: "Match system"
        case .light: "Light"
        case .dark: "Dark"
        }
    }
}

extension OfflineStore {
    /// Settings' "Clear cached pages" and the cache limit work on page images only. `Cache/` (aircraft.json,
    /// status-*.json, map-*.json) is what offline Hangar, Status and Logbooks read, so it is never cleared or trimmed.
    var cache: DiskCache { DiskCache(roots: [dir.appending(path: "PageCache")]) }

    /// Everything this user keeps on the phone, and the part `cache` may clear.
    func storage() -> (total: Int, cached: Int) { (DiskCache.folderBytes(dir), cache.bytes()) }

    /// After a sync: the cache is held to the limit from Settings.
    func trimCache() {
        if let ceiling = CacheCeiling.current.bytes { cache.trim(to: ceiling) }
    }
}

/// "12.4 MB", "1.3 GB", "640 KB" (decimal units, as the phone's own storage screen shows them).
func storageText(_ bytes: Int) -> String {
    ByteCountFormatter.string(fromByteCount: Int64(bytes), countStyle: .decimal)
}
