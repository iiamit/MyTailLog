import Foundation
import Testing
import UIKit
@testable import MyTailLog

/// PEN-02: static checks on the shipped bundle and the sources, and the fixes from the iOS review.
struct DeviceSecurityTests {
    private var sources: URL {
        URL(fileURLWithPath: #filePath).deletingLastPathComponent().appending(path: "../MyTailLog").standardized
    }

    @Test func atsIsTheDefaultAndTheOnlyCustomSchemeIsTheSignInReturn() throws {
        let info = try #require(Bundle.main.infoDictionary)
        #expect(info["NSAppTransportSecurity"] == nil) // no ATS exceptions: TLS only, system trust
        let types = try #require(info["CFBundleURLTypes"] as? [[String: Any]])
        #expect(types.flatMap { $0["CFBundleURLSchemes"] as? [String] ?? [] } == [AuthFlow.oauthScheme])
    }

    @Test func linkArgumentsThatAreNotIdsNeverReachARoute() {
        // The path is decoded before it is split, so encoded separators and dot segments arrive as text.
        #expect(AppLinks.parse("https://mytaillog.com/app/a/A1/visit/V1%3Fdate=x") == AppLink(aircraftId: "A1", target: .status))
        #expect(AppLinks.parse("https://mytaillog.com/app/a/A1/doc/..") == AppLink(aircraftId: "A1", target: .status))
        #expect(AppLinks.parse("mytaillog://aircraft/A1/status/item/mx:9%26x=1") == AppLink(aircraftId: "A1", target: .status))
        #expect(AppLinks.parse("https://mytaillog.com/app/a/..%3F/status") == nil)
        #expect(AppLinks.parse("mytaillog://aircraft/a%20b/status") == nil)
        #expect(AppLinks.parse("https://mytaillog.com/app/a/A1/item/ad:9f2c-1") == AppLink(aircraftId: "A1", target: .item, arg: "ad:9f2c-1"))
    }

    @MainActor @Test func secretLinksStayOnThisDeviceAndExpire() throws {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let options = secretPasteboardOptions(now: now)
        #expect(options[.localOnly] as? Bool == true)
        #expect(options[.expirationDate] as? Date == now.addingTimeInterval(600))
    }

    @MainActor @Test func aSecretLinkIsCopiedAsText() throws {
        let board = UIPasteboard.withUniqueName()
        defer { UIPasteboard.remove(withName: board.name) }
        copySecretLink("https://mytaillog.com/r/abc", to: board)
        #expect(board.string == "https://mytaillog.com/r/abc")
    }

    @Test func copiesGoThroughTheRecordKitHelpers() throws {
        let files = try #require(FileManager.default.enumerator(at: sources, includingPropertiesForKeys: nil))
            .compactMap { $0 as? URL }.filter { $0.pathExtension == "swift" }
        #expect(!files.isEmpty)
        let offenders = try files.filter { $0.lastPathComponent != "RecordKit.swift" }
            .filter { try String(contentsOf: $0, encoding: .utf8).contains("UIPasteboard") }
            .map(\.lastPathComponent)
        #expect(offenders == [], "copy with copyPlain or copySecretLink (RecordKit.swift)")
    }

    @MainActor @Test func signOutForgetsTheHTTPCache() async throws {
        // Page images come back `private, max-age=604800`; URLSession keeps them until the cache is emptied.
        let cache = URLCache(memoryCapacity: 1 << 20, diskCapacity: 0)
        let request = URLRequest(url: URL(string: "https://mfb-test.mytaillog.com/api/page/p1/image?thumb=1")!)
        let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: "HTTP/1.1",
                                       headerFields: ["Cache-Control": "private, max-age=604800, immutable"])!
        cache.storeCachedResponse(CachedURLResponse(response: response, data: Data([1, 2, 3])), for: request)
        #expect(cache.cachedResponse(for: request) != nil)
        var searchCleared = false
        // The HTTP cache test must not wait for the simulator's Spotlight service.
        await DeviceCopy.forgetShared(httpCache: cache, clearSearch: {
            #expect(cache.cachedResponse(for: request) == nil)
            searchCleared = true
        })
        #expect(searchCleared)
        #expect(cache.cachedResponse(for: request) == nil)
    }
}
