import Foundation
@preconcurrency import MyTailLogCore

/// The page cache ceiling the owner picks in Settings (05 §7.3, 14 D14): 500 MB, 1 GB (the default), 2 GB or No limit.
/// Settings (M-SYS-02) writes it; until then the default holds.
enum CacheCeiling {
    static let key = "pageCache.ceilingBytes"
    static let defaultBytes: Int64 = 1 << 30

    /// nil is No limit.
    static var bytes: Int64? {
        guard let stored = UserDefaults.standard.object(forKey: key) as? NSNumber else { return defaultBytes }
        let v = stored.int64Value
        return v < 0 ? nil : v
    }

    static func set(_ bytes: Int64?) { UserDefaults.standard.set(NSNumber(value: bytes ?? -1), forKey: key) }
}

/// Page thumbnails and page images on disk for offline (05 §7.1, §7.3): `Cache/thumbs` and `Cache/pages` in the user's
/// folder, excluded from backup, named and evicted by the core's `PageCacheIndex` (the same rules Android uses).
/// A view moves the file's modification date, so least-recently-viewed order survives a restart. `pinned` names the
/// pages never evicted: those cited by what is due.
///
/// An actor, so the disk work (2000px page images, and the first scan of what may be thousands of thumbnails) runs off
/// the main thread and never hitches scrolling in the Pages library or on the map. Creating one does no IO: the folders
/// are made and scanned on the first call.
actor PageImageCache {
    let root: URL
    private let thumbs: URL
    private let pages: URL
    private let index = PageCacheIndex(files: [])
    private var scanned = false
    private let pinned: @Sendable () async -> Set<String>
    private let ceiling: @Sendable () -> Int64?
    private let now: @Sendable () -> Date
    private var fm: FileManager { FileManager.default }

    init(root: URL, ceiling: @escaping @Sendable () -> Int64? = { CacheCeiling.bytes },
         pinned: @escaping @Sendable () async -> Set<String>, now: @escaping @Sendable () -> Date = { Date() }) {
        self.root = root
        self.thumbs = root.appending(path: PageCacheIndex.Companion.shared.THUMBS_DIR, directoryHint: .isDirectory)
        self.pages = root.appending(path: PageCacheIndex.Companion.shared.PAGES_DIR, directoryHint: .isDirectory)
        self.pinned = pinned
        self.ceiling = ceiling
        self.now = now
    }

    /// Makes the folders and reads what is on disk, once, on the actor.
    private func prepare() {
        guard !scanned else { return }
        scanned = true
        for dir in [thumbs, pages] {
            try? fm.createDirectory(at: dir, withIntermediateDirectories: true)
            var url = dir
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try? url.setResourceValues(values)
        }
        scan(thumbs, thumb: true)
        scan(pages, thumb: false)
    }

    private func scan(_ dir: URL, thumb: Bool) {
        let keys: [URLResourceKey] = [.fileSizeKey, .contentModificationDateKey]
        for url in (try? fm.contentsOfDirectory(at: dir, includingPropertiesForKeys: keys)) ?? [] {
            let name = url.lastPathComponent
            let values = try? url.resourceValues(forKeys: Set(keys))
            let bytes = Int64(values?.fileSize ?? 0)
            let used = Int64(((values?.contentModificationDate ?? .distantPast).timeIntervalSince1970 * 1000).rounded())
            guard let image = PageCacheIndex.Companion.shared.parse(name: name, thumb: thumb, bytes: bytes, lastUsed: used) else {
                if name.hasSuffix(".part") { try? fm.removeItem(at: url) } // a write the app died during
                continue
            }
            if let older = index.found(image: image) { try? fm.removeItem(at: dir.appending(path: older)) }
        }
    }

    private func dir(_ thumb: Bool) -> URL { thumb ? thumbs : pages }
    private func url(_ image: CachedImage) -> URL { dir(image.thumb).appending(path: image.fileName) }
    private var millis: Int64 { Int64((now().timeIntervalSince1970 * 1000).rounded()) }

    /// The copy on this phone when it is the current `version` (or no version is known); nil otherwise.
    func current(_ pageId: String, thumb: Bool, version: String?) -> Data? {
        prepare()
        guard let held = index.lookup(pageId: pageId, thumb: thumb) else { return nil }
        if let version, !index.isCurrent(pageId: pageId, thumb: thumb, version: version) { return nil }
        return read(held)
    }

    /// Any copy on this phone, even an older version: what shows offline.
    func any(_ pageId: String, thumb: Bool) -> Data? {
        prepare()
        guard let held = index.lookup(pageId: pageId, thumb: thumb) else { return nil }
        return read(held)
    }

    func has(_ pageId: String, thumb: Bool, version: String?) -> Bool {
        prepare()
        guard index.lookup(pageId: pageId, thumb: thumb) != nil else { return false }
        return version == nil || index.isCurrent(pageId: pageId, thumb: thumb, version: version)
    }

    private func read(_ image: CachedImage) -> Data? {
        let file = url(image)
        guard let data = try? Data(contentsOf: file) else {
            _ = index.remove(pageId: image.pageId, thumb: image.thumb)
            return nil
        }
        let at = now()
        try? fm.setAttributes([.modificationDate: at], ofItemAtPath: file.path(percentEncoded: false))
        index.touch(pageId: image.pageId, thumb: image.thumb, at: Int64((at.timeIntervalSince1970 * 1000).rounded()))
        return data
    }

    /// Keep fetched bytes (written whole, then moved into place), then trim to the ceiling. A batch (the backfill)
    /// passes `trimNow: false` and calls `trim(pinned:)` once at the end, so the pinned set is worked out once per pass.
    func store(_ pageId: String, thumb: Bool, version: String?, data: Data, trimNow: Bool = true) async {
        prepare()
        let tag = PageCacheIndex.Companion.shared.versionTag(version: version)
        let image = CachedImage(pageId: pageId, thumb: thumb, version: tag, bytes: Int64(data.count), lastUsed: millis)
        let target = url(image)
        let part = target.appendingPathExtension("part")
        do {
            try data.write(to: part, options: .atomic)
            if fm.fileExists(atPath: target.path(percentEncoded: false)) { try fm.removeItem(at: target) }
            try fm.moveItem(at: part, to: target)
        } catch {
            try? fm.removeItem(at: part)
            return
        }
        try? fm.setAttributes([.modificationDate: now()], ofItemAtPath: target.path(percentEncoded: false))
        if let replaced = index.put(image: image) { try? fm.removeItem(at: dir(thumb).appending(path: replaced)) }
        if !thumb && trimNow { await trim() }
    }

    /// Over the ceiling: the least recently viewed unpinned page images go. Returns the page ids removed.
    @discardableResult
    func trim(pinned known: Set<String>? = nil) async -> [String] {
        prepare()
        let limit = ceiling().map { KotlinLong(value: $0) }
        // Under the ceiling nothing can go: skip working out what is pinned, which reads the whole mirror.
        guard index.mayExceed(ceiling: limit) else { return [] }
        let keep: Set<String>
        if let known { keep = known } else { keep = await pinned() }
        let gone = index.evict(pinned: keep, ceiling: limit)
        for g in gone { try? fm.removeItem(at: url(g)) }
        return gone.map { $0.pageId }
    }

    /// "Clear cached pages" (M-SYS-02): unpinned page images go; thumbnails and pinned pages stay.
    @discardableResult
    func clearUnpinned() async -> Int {
        prepare()
        let keep = await pinned()
        let gone = index.clearUnpinned(pinned: keep)
        for g in gone { try? fm.removeItem(at: url(g)) }
        return gone.count
    }

    /// Thumbnails and page images of pages the mirror no longer holds go (the aircraft was removed, access ended or it
    /// was transferred), so they don't stay on the phone until sign-out. `mirrored` is every page id in the mirror
    /// after a pull. Returns how many files went.
    @discardableResult
    func dropUnmirrored(_ mirrored: Set<String>) -> Int {
        prepare()
        let gone = index.orphans(mirrored: mirrored)
        for g in gone { try? fm.removeItem(at: url(g)) }
        return gone.count
    }

    /// What the backfill after a pull fetches (05 §7.3): every missing thumbnail, then every cited page's image.
    func backfillPlan(pages rows: [MirrorPageRow], cited: Set<String>) -> [BackfillItem] {
        let missingThumbs = rows.filter { !has($0.id, thumb: true, version: $0.version) }.map { BackfillItem(page: $0, thumb: true) }
        let missingPages = rows.filter { cited.contains($0.id) && !has($0.id, thumb: false, version: $0.version) }
            .map { BackfillItem(page: $0, thumb: false) }
        return missingThumbs + missingPages
    }

    /// The Settings readout: (page images, thumbnails) in bytes.
    var usage: (pages: Int64, thumbs: Int64) {
        prepare()
        return (index.pageBytes(), index.thumbBytes())
    }
}

/// One image the backfill fetches.
struct BackfillItem: Sendable, Equatable {
    let page: MirrorPageRow
    let thumb: Bool
}

/// A page row from the mirror, as the backfill reads it.
struct MirrorPageRow: Decodable, Equatable, Sendable {
    let id: String
    let aircraftId: String
    let version: String?
}
