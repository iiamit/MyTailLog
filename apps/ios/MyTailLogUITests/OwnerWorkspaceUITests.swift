import XCTest
import UIKit

final class OwnerWorkspaceUITests: XCTestCase {
    @MainActor private func launch(_ mode: String) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchEnvironment["MTL_UI_TEST_OWNER"] = mode
        app.launch()
        XCTAssertTrue(app.staticTexts["Sample records · UI test"].waitForExistence(timeout: 10))
        return app
    }

    @MainActor func testRemoteSquawkPhotoRendersWithoutALocalCaptureAndOpensFullScreen() {
        let app = launch("squawk-photo")
        defer { app.terminate(); XCUIDevice.shared.orientation = .portrait }
        let photo = app.buttons["Open squawk photo"]
        XCTAssertTrue(photo.waitForExistence(timeout: 10), "A server-only photo must download and render, not remain a placeholder")
        guard photo.exists else { return }
        recordScreen("squawk-remote-photo-loaded")
        photo.tap()
        XCTAssertTrue(app.buttons["Close"].waitForExistence(timeout: 5))
        let fullPhoto = app.images["Squawk photo"]
        for orientation in [UIDeviceOrientation.portrait, .landscapeLeft, .landscapeRight] {
            rotate(orientation, in: app)
            XCTAssertTrue(fullPhoto.waitForExistence(timeout: 5), "Full screen must contain the image, not only a Close button")
            let screenshot = app.screenshot()
            // The fixture is blue and yellow; a blank dark cover must never pass this regression.
            var pixels = [UInt8](repeating: 0, count: 64 * 64 * 4)
            let colored = pixels.withUnsafeMutableBytes { bytes -> Int in
                guard let cgImage = screenshot.image.cgImage,
                      let context = CGContext(data: bytes.baseAddress, width: 64, height: 64, bitsPerComponent: 8, bytesPerRow: 64 * 4,
                                              space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return 0 }
                context.draw(cgImage, in: CGRect(x: 0, y: 0, width: 64, height: 64))
                let rgba = bytes.bindMemory(to: UInt8.self)
                return stride(from: 0, to: rgba.count, by: 4).filter { i in
                    (rgba[i + 2] > 150 && rgba[i] < 100) || (rgba[i] > 180 && rgba[i + 1] > 150 && rgba[i + 2] < 100)
                }.count
            }
            XCTAssertGreaterThan(colored, 200, "Full-screen photo pixels must be visible")
            recordScreen("squawk-remote-photo-full-screen-\(orientation.rawValue)")
        }
        app.buttons["Close"].tap()
        XCTAssertTrue(photo.waitForExistence(timeout: 5))
    }

    @MainActor func testHeaderKeepsSearchOutsideReservedSystemCorner() {
        let app = launch("header-safe-area")
        defer { app.terminate() }
        let search = app.buttons["search-square"]
        let corner = app.otherElements["Reserved system corner"]
        XCTAssertTrue(search.waitForExistence(timeout: 5))
        XCTAssertTrue(corner.exists)
        XCTAssertLessThanOrEqual(search.frame.maxX, corner.frame.minX, "Search must not extend beneath the system clock and Wi-Fi capsule")
        XCTAssertTrue(search.isHittable)
    }

    @MainActor func testOwnerWorkspacesAcrossOrientations() {
        let app = launch("home")
        defer { app.terminate(); XCUIDevice.shared.orientation = .portrait }
        let screens = [("annual", "Make PDF summary"), ("inbox", "Upload documents"), ("engine", "Record compression or engine event"), ("expenses", "Add expense")]
        for (mode, action) in screens {
            open(mode, in: app)
            for orientation in [UIDeviceOrientation.portrait, .landscapeLeft, .landscapeRight] {
                rotate(orientation, in: app)
                let landscape = orientation != .portrait
                let button = app.buttons[action]
                XCTAssertTrue(button.waitForExistence(timeout: 10), "\(mode): missing \(action)")
                if !button.isHittable { app.swipeUp() }
                XCTAssertTrue(button.isHittable, "\(mode): action obstructed in \(orientation.rawValue)")
                // The application's cached capture rect can lag a rotation; capture the entire simulator display.
                var screenshot = XCUIScreen.main.screenshot()
                // Multi-display devices can report the cover as the main screen while the app is on the inner display.
                if (screenshot.image.size.width > screenshot.image.size.height) != landscape { screenshot = app.screenshot() }
                XCTAssertEqual(screenshot.image.size.width > screenshot.image.size.height, landscape, "Screenshot orientation differs from the app window")
                let capture = XCTAttachment(screenshot: screenshot)
                capture.name = "owner-\(mode)-\(orientation.rawValue)"
                capture.lifetime = .keepAlways
                add(capture)
            }
            rotate(.portrait, in: app)
            returnHome(app)
        }
    }

    @MainActor func testInboxReviewAndExpenseFormsAreNativeAndReachable() {
        let app = launch("home")
        defer { app.terminate() }
        open("inbox", in: app)
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Oil and filter invoice.pdf")).firstMatch.tap()
        XCTAssertTrue(app.staticTexts["Review document"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["Open original"].exists)
        app.swipeUp()
        XCTAssertTrue(app.textFields["Vendor"].waitForExistence(timeout: 5))
        recordScreen("owner-inbox-review")
        app.buttons["Cancel"].tap()
        XCTAssertTrue(app.buttons["Discard"].waitForExistence(timeout: 5))
        app.buttons["Discard"].tap()
        XCTAssertTrue(app.textFields["Vendor"].waitForNonExistence(timeout: 5))
        returnHome(app)
        open("expenses", in: app)
        app.buttons["Add expense"].tap()
        XCTAssertTrue(app.textFields["Amount (negative for refund)"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["Currency"].exists)
        recordScreen("owner-expense-form")
        app.buttons["Cancel"].tap()
        XCTAssertTrue(app.textFields["Amount (negative for refund)"].waitForNonExistence(timeout: 5))
        returnHome(app)
        open("engine", in: app)
        app.buttons["Record compression or engine event"].tap()
        XCTAssertTrue(app.textFields["Cylinder 1 pressure (psi)"].waitForExistence(timeout: 5))
        recordScreen("owner-compression-form")
        app.buttons["Cancel"].tap()
        XCTAssertTrue(app.textFields["Cylinder 1 pressure (psi)"].waitForNonExistence(timeout: 5))
        returnHome(app)
    }

    @MainActor private func open(_ mode: String, in app: XCUIApplication) {
        let button = app.buttons["Open \(mode)"]
        XCTAssertTrue(button.waitForExistence(timeout: 5))
        button.tap()
        XCTAssertTrue(app.buttons["Test home"].waitForExistence(timeout: 5))
    }

    @MainActor private func returnHome(_ app: XCUIApplication) {
        XCTAssertTrue(app.buttons["Test home"].isHittable)
        app.buttons["Test home"].tap()
        XCTAssertTrue(app.buttons["Test home"].waitForNonExistence(timeout: 5))
        for mode in ["annual", "inbox", "engine", "expenses"] {
            XCTAssertTrue(app.buttons["Open \(mode)"].isHittable, "Did not return to the workspace chooser")
        }
    }

    @MainActor private func rotate(_ orientation: UIDeviceOrientation, in app: XCUIApplication) {
        XCUIDevice.shared.orientation = orientation
        let landscape = orientation != .portrait
        let settled = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            landscape ? app.frame.width > app.frame.height : app.frame.height > app.frame.width
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [settled], timeout: 10), .completed, "The application did not adopt the requested orientation")
    }

    @MainActor private func recordScreen(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    @MainActor func testViewerCannotOpenFinancialData() {
        let app = launch("viewer")
        XCTAssertTrue(app.staticTexts["Financial records are visible only to the aircraft owner. Maintenance access does not include financial access."].waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["Add expense"].exists)
        XCTAssertFalse(app.buttons["Export selected period as CSV"].exists)
    }
}

extension OwnerWorkspaceUITests {
    @MainActor func testForm337ReviewAndSourceAcrossOrientations() {
        let app = launch("form337")
        defer { app.terminate(); XCUIDevice.shared.orientation = .portrait }
        let finding = app.buttons["Review finding"]
        XCTAssertTrue(finding.waitForExistence(timeout: 10))
        for orientation in [UIDeviceOrientation.portrait, .landscapeLeft, .landscapeRight] {
            rotate(orientation, in: app)
            for _ in 0..<6 where !finding.isHittable { app.scrollViews.firstMatch.swipeUp() }
            XCTAssertTrue(finding.isHittable, "Form 337 review action must remain reachable")
            recordScreen("form337-findings-\(orientation.rawValue)")
        }
        rotate(.portrait, in: app)
        if !finding.isHittable { app.swipeUp() }
        finding.tap()
        let title = app.textFields["Title"]
        XCTAssertTrue(title.waitForExistence(timeout: 10))
        let equipment = app.switches["Also update equipment"]
        for _ in 0..<5 where !equipment.isHittable { app.scrollViews.firstMatch.swipeUp() }
        XCTAssertTrue(equipment.isHittable)
        equipment.tap()
        let kind = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "What happened?")).firstMatch
        for _ in 0..<5 where !kind.isHittable { app.scrollViews.firstMatch.swipeDown() }
        kind.tap()
        app.buttons["Reference"].tap()
        XCTAssertFalse(equipment.exists)
        kind.tap()
        app.buttons["Equipment installation / replacement"].tap()
        XCTAssertEqual(equipment.value as? String, "0", "Changing kind must clear equipment opt-in")
        recordScreen("form337-review-editor")
        let source = app.buttons["Open source · page 2"].firstMatch
        for _ in 0..<4 where !source.isHittable { app.swipeUp() }
        XCTAssertTrue(source.isHittable)
        source.tap()
        XCTAssertTrue(app.navigationBars["Source · page 2"].waitForExistence(timeout: 10))
        recordScreen("form337-source-page2")
        app.navigationBars["Source · page 2"].buttons["Cancel"].tap()
        XCTAssertTrue(app.navigationBars["Source · page 2"].waitForNonExistence(timeout: 5))
        let accept = app.buttons["Accept historical finding"]
        for _ in 0..<6 where !accept.isHittable { app.scrollViews.firstMatch.swipeUp() }
        XCTAssertTrue(accept.isHittable)
        accept.tap()
        XCTAssertTrue(app.staticTexts["Accepted history"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["Review finding"].exists)
        recordScreen("form337-accepted-history")
    }

    @MainActor func testForm337RefreshKeepsDraftRevision() {
        let app = launch("form337-stale")
        defer { app.terminate() }
        let finding = app.buttons["Review finding"]
        XCTAssertTrue(finding.waitForExistence(timeout: 10))
        for _ in 0..<6 where !finding.isHittable { app.scrollViews.firstMatch.swipeUp() }
        finding.tap()
        let refresh = app.buttons["Refresh reading status"]
        for _ in 0..<6 where !refresh.isHittable { app.scrollViews.firstMatch.swipeUp() }
        refresh.tap()
        let accept = app.buttons["Accept historical finding"]
        for _ in 0..<4 where !accept.isHittable { app.scrollViews.firstMatch.swipeDown() }
        accept.tap()
        XCTAssertTrue(app.staticTexts["Review changed; reload it (revision 4)"].waitForExistence(timeout: 10), "Refreshing may not rebase old evidence onto the new revision")
        XCTAssertTrue(app.textFields["Title"].exists, "A refused draft remains available")
    }

    @MainActor func testForm337ViewerCannotReadOrAccept() {
        let app = launch("form337-viewer")
        defer { app.terminate() }
        XCTAssertTrue(app.staticTexts["Vacuum pump installation"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["Review finding"].exists)
        XCTAssertFalse(app.buttons["Read again"].exists)
        XCTAssertTrue(app.buttons["Open source · page 2"].exists)
    }
}
