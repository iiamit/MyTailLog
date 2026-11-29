import Foundation
import ImageIO
import Testing
import UniformTypeIdentifiers
@testable import MyTailLog

/// Records the requests the account API sends and answers with `status`.
final class AccountStubProtocol: URLProtocol {
    nonisolated(unsafe) static var status = 200
    nonisolated(unsafe) static var fail = false
    nonisolated(unsafe) static var requests: [(request: URLRequest, body: String)] = []

    override class func canInit(with request: URLRequest) -> Bool { request.url?.host == "account.test" }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        var body = request.httpBody ?? Data()
        if body.isEmpty, let stream = request.httpBodyStream {
            stream.open()
            var buffer = [UInt8](repeating: 0, count: 1024)
            while stream.hasBytesAvailable { let n = stream.read(&buffer, maxLength: buffer.count); if n <= 0 { break }; body.append(buffer, count: n) }
            stream.close()
        }
        Self.requests.append((request, String(decoding: body, as: UTF8.self)))
        if Self.fail { client?.urlProtocol(self, didFailWithError: URLError(.notConnectedToInternet)); return }
        let response = HTTPURLResponse(url: request.url!, statusCode: Self.status, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data("{}".utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

@Suite(.serialized)
struct AccountDeletionTests {
    private func api() -> AccountAPI {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [AccountStubProtocol.self]
        return AccountAPI(apiURL: URL(string: "https://account.test/")!, token: { "token-1" }, http: URLSession(configuration: config))
    }

    @Test func deletionPostsTheConfirmationWithTheCallersToken() async throws {
        AccountStubProtocol.requests = []; AccountStubProtocol.status = 200; AccountStubProtocol.fail = false
        #expect(await api().deleteAccount() == .deleted)
        let sent = try #require(AccountStubProtocol.requests.first)
        #expect(sent.request.httpMethod == "POST")
        #expect(sent.request.url?.absoluteString == "https://account.test/api/account/delete")
        #expect(sent.request.value(forHTTPHeaderField: "Authorization") == "Bearer token-1")
        #expect(sent.request.value(forHTTPHeaderField: "Content-Type") == "application/json")
        #expect(sent.body == #"{"confirm":"delete"}"#)
    }

    @Test func failuresAreNamedNotShown() async {
        AccountStubProtocol.fail = false
        for (status, outcome) in [(401, DeletionOutcome.signedOut), (400, .refused), (409, .needsSupport), (500, .serverError), (408, .noSignal)] {
            AccountStubProtocol.status = status
            #expect(await api().deleteAccount() == outcome)
        }
        AccountStubProtocol.fail = true
        #expect(await api().deleteAccount() == .noSignal)
        AccountStubProtocol.fail = false
        let signedOut = AccountAPI(apiURL: URL(string: "https://account.test")!, token: { throw URLError(.userAuthenticationRequired) })
        #expect(await signedOut.deleteAccount() == .signedOut)
    }

    @Test func onlyTheWordDeleteConfirms() {
        #expect(AccountAPI.confirms("delete"))
        #expect(AccountAPI.confirms("  DELETE "))
        #expect(!AccountAPI.confirms("delet"))
        #expect(!AccountAPI.confirms("delete it"))
        #expect(!AccountAPI.confirms(""))
    }
}

@MainActor
@Suite(.serialized)
struct SettingsStoreTests {
    private func tempRoot() -> URL {
        FileManager.default.temporaryDirectory.appending(path: "settings-\(UUID().uuidString)", directoryHint: .isDirectory)
    }

    @Test func clearingTheCacheFreesDiskButKeepsHeldWork() throws {
        let root = tempRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let s = OfflineStore(userId: "u1", apiURL: URL(string: "https://example.invalid")!, root: root)
        defer { s.close() }
        try Data(count: 120_000).write(to: s.dir.appending(path: "Cache/status-a1.json"))
        try Data(count: 30_000).write(to: s.dir.appending(path: "Cache/map-a1.json"))
        try FileManager.default.createDirectory(at: s.dir.appending(path: "PageCache"), withIntermediateDirectories: true)
        try Data(count: 500_000).write(to: s.dir.appending(path: "PageCache/p9.jpg"))
        let held = s.pagesDir.appending(path: "held.jpg")
        try Data(count: 40_000).write(to: held)
        let doc = s.dir.appending(path: "docs/d1.pdf")
        try FileManager.default.createDirectory(at: doc.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data(count: 70_000).write(to: doc)

        let before = s.storage()
        #expect(before.cached == 500_000, "page images only")
        #expect(s.cache.clear() == 500_000)
        let after = s.storage()
        #expect(after.cached == 0)
        #expect(before.total - after.total >= 500_000)
        #expect(FileManager.default.fileExists(atPath: held.path()), "pages waiting to upload are not cache")
        #expect(FileManager.default.fileExists(atPath: doc.path()), "document copies are not cache")
        #expect(FileManager.default.fileExists(atPath: s.dir.appending(path: "Cache/status-a1.json").path()), "offline Status reads its last snapshot")
        #expect(FileManager.default.fileExists(atPath: s.dir.appending(path: "Cache/map-a1.json").path()), "offline Logbooks reads its map")
    }

    @Test func theCacheTrimNeverReachesStatusSnapshots() throws {
        let root = tempRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let s = OfflineStore(userId: "u1", apiURL: URL(string: "https://example.invalid")!, root: root)
        defer { s.close() }
        let fm = FileManager.default
        let snapshot = s.dir.appending(path: "Cache/status-a1.json")
        try Data(count: 400).write(to: snapshot)
        try fm.setAttributes([.modificationDate: Date(timeIntervalSince1970: 1)], ofItemAtPath: snapshot.path())
        try fm.createDirectory(at: s.dir.appending(path: "PageCache"), withIntermediateDirectories: true)
        let page = s.dir.appending(path: "PageCache/p1.jpg")
        try Data(count: 400).write(to: page)
        #expect(s.cache.trim(to: 0) == 400)
        #expect(!fm.fileExists(atPath: page.path()))
        #expect(fm.fileExists(atPath: snapshot.path()))
    }

    @Test func theCacheLimitDropsTheOldestFirst() throws {
        let root = tempRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        let fm = FileManager.default
        var urls: [URL] = []
        for (i, name) in ["old", "mid", "new"].enumerated() {
            let u = root.appending(path: "\(name).jpg")
            try Data(count: 400).write(to: u)
            let when = Date(timeIntervalSince1970: Double(1_000 * (i + 1)))
            try fm.setAttributes([.modificationDate: when], ofItemAtPath: u.path())
            urls.append(u)
        }
        let cache = DiskCache(roots: [root])
        #expect(cache.trim(to: 900) == 400)
        #expect(!fm.fileExists(atPath: urls[0].path()))
        #expect(fm.fileExists(atPath: urls[1].path()) && fm.fileExists(atPath: urls[2].path()))
    }
}

/// Owner decision #5: every photo leaves the phone under the server's 40 MP and byte caps, upright, with no GPS.
@Suite(.serialized)
struct PhotoDownscaleTests {
    /// A synthetic camera JPEG (8-bit grey keeps a 50 MP test near 50 MB), with an EXIF orientation and GPS.
    private func cameraJPEG(width: Int, height: Int, orientation: Int = 1) throws -> Data {
        let ctx = try #require(CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
                                         space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue))
        ctx.setFillColor(gray: 0.8, alpha: 1)
        ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
        ctx.setFillColor(gray: 0.1, alpha: 1)
        ctx.fill(CGRect(x: 0, y: height * 3 / 4, width: width, height: height / 8))
        let image = try #require(ctx.makeImage())
        let data = NSMutableData()
        let dest = try #require(CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil))
        let props: [CFString: Any] = [
            kCGImageDestinationLossyCompressionQuality: 0.6,
            kCGImagePropertyOrientation: orientation,
            kCGImagePropertyGPSDictionary: [kCGImagePropertyGPSLatitude: 39.7392, kCGImagePropertyGPSLatitudeRef: "N",
                                            kCGImagePropertyGPSLongitude: 104.9903, kCGImagePropertyGPSLongitudeRef: "W"],
            kCGImagePropertyTIFFDictionary: [kCGImagePropertyTIFFMake: "Phone"],
        ]
        CGImageDestinationAddImage(dest, image, props as CFDictionary)
        #expect(CGImageDestinationFinalize(dest))
        return data as Data
    }

    private func properties(_ data: Data) throws -> [CFString: Any] {
        let source = try #require(CGImageSourceCreateWithData(data as CFData, nil))
        return try #require(CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any])
    }

    @Test func aFortyEightMegapixelPhotoComesOutUnderTheCaps() throws {
        let input = try cameraJPEG(width: 8000, height: 6000)
        #expect(try properties(input)[kCGImagePropertyGPSDictionary] != nil, "the fixture carries GPS")
        let out = try #require(PhotoDownscale.prepare(input))
        let p = try properties(out)
        let w = try #require(p[kCGImagePropertyPixelWidth] as? Int), h = try #require(p[kCGImagePropertyPixelHeight] as? Int)
        #expect(max(w, h) <= 4096)
        #expect(w * h <= 40_000_000)
        #expect(w >= 4000, "kept the detail: \(w)")
        #expect(out.count <= PhotoDownscale.maxBytes)
        #expect(p[kCGImagePropertyGPSDictionary] == nil)
        #expect((p[kCGImagePropertyTIFFDictionary] as? [CFString: Any])?[kCGImagePropertyTIFFMake] == nil)
    }

    @Test func aFiftyMegapixelPhotoTakenSidewaysIsTurnedUpright() throws {
        // Stored landscape with orientation 6 (rotate 90): the photo is portrait.
        let out = try #require(PhotoDownscale.prepare(try cameraJPEG(width: 8165, height: 6124, orientation: 6)))
        let p = try properties(out)
        let w = try #require(p[kCGImagePropertyPixelWidth] as? Int), h = try #require(p[kCGImagePropertyPixelHeight] as? Int)
        #expect(h > w, "portrait after rotation: \(w) x \(h)")
        #expect(max(w, h) <= 4096 && w * h <= 40_000_000)
        #expect((p[kCGImagePropertyOrientation] as? Int ?? 1) == 1)
        #expect(p[kCGImagePropertyGPSDictionary] == nil)
    }

    @Test func pickedPhotosDecodeUprightAtTheLimitNotFullSize() throws {
        // What a PhotosPicker squawk or scan photo goes through before PageProcessor or squawkJPEG.
        let image = try #require(PhotoDownscale.upright(try cameraJPEG(width: 8165, height: 6124, orientation: 6)))
        #expect(image.height > image.width, "turned upright: \(image.width) x \(image.height)")
        #expect(max(image.width, image.height) <= 4096)
    }

    @Test func aPickedFileOverTheLimitIsRefusedBeforeItIsRead() throws {
        let url = FileManager.default.temporaryDirectory.appending(path: "big-\(UUID().uuidString).jpg")
        try Data(count: 2_000).write(to: url)
        defer { try? FileManager.default.removeItem(at: url) }
        #expect(throws: RecordsAPI.Failure.self) { try PhotoDownscale.read(url, limit: 1_000) }
        #expect(try PhotoDownscale.read(url, limit: 2_000).count == 2_000)
    }

    @Test func smallPhotosAreNotScaledUpAndOtherFilesPassThrough() throws {
        let out = try #require(PhotoDownscale.prepare(try cameraJPEG(width: 1200, height: 900)))
        #expect(try properties(out)[kCGImagePropertyPixelWidth] as? Int == 1200)
        #expect(PhotoDownscale.isPhoto(mime: "image/HEIC"))
        #expect(!PhotoDownscale.isPhoto(mime: "application/pdf"))
        let pdf = PickedDoc.forUpload(name: "a.pdf", mime: "application/pdf", bytes: Data("%PDF".utf8))
        #expect(pdf.mime == "application/pdf" && pdf.name == "a.pdf")
        let photo = PickedDoc.forUpload(name: "IMG_1.HEIC", mime: "image/heic", bytes: try cameraJPEG(width: 600, height: 400))
        #expect(photo.mime == "image/jpeg" && photo.name == "IMG_1.jpg")
    }

    @Test func pagesAndSquawkPhotosUseTheSameRules() throws {
        let ctx = try #require(CGContext(data: nil, width: 6000, height: 4000, bitsPerComponent: 8, bytesPerRow: 0,
                                         space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue))
        ctx.setFillColor(red: 1, green: 1, blue: 1, alpha: 1)
        ctx.fill(CGRect(x: 0, y: 0, width: 6000, height: 4000))
        let image = try #require(ctx.makeImage())
        let squawk = try properties(try #require(squawkJPEG(image)))
        #expect(squawk[kCGImagePropertyPixelWidth] as? Int == 2048)
        let page = try properties(try #require(PhotoDownscale.encode(image, longEdge: 2000)))
        #expect(page[kCGImagePropertyPixelWidth] as? Int == 2000)
    }
}

/// Settings is reachable from a link and ⌘, (06 M-SYS-02, M-SYS-08); the account menu's Settings sets the same sheet.
@MainActor
struct SettingsReachTests {
    @Test func aSettingsLinkOpensSettingsNotReminders() {
        #expect(landing(AppLink(aircraftId: nil, target: .settings), tablet: false) == Landing(section: nil, then: .sheet(.settings)))
        #expect(landing(AppLink(aircraftId: nil, target: .settings), tablet: true) == Landing(section: nil, then: .sheet(.settings)))
        #expect(landing(AppLink(aircraftId: nil, target: .reminders), tablet: false) == Landing(section: nil, then: .sheet(.reminders)))
        let tabs = TabModel()
        tabs.go(landing(AppLink(aircraftId: nil, target: .settings), tablet: false))
        #expect(tabs.sheet == .settings)
    }

    @Test func theUpdateGateCoversTheShellUntilTheOwnerWorksOffline() {
        #expect(RootView.showsUpdateGate(signedIn: true, updateRequired: "2.1.0", keptOffline: false))
        #expect(!RootView.showsUpdateGate(signedIn: true, updateRequired: "2.1.0", keptOffline: true))
        #expect(!RootView.showsUpdateGate(signedIn: true, updateRequired: nil, keptOffline: false))
        #expect(!RootView.showsUpdateGate(signedIn: false, updateRequired: "2.1.0", keptOffline: false))
    }
}
