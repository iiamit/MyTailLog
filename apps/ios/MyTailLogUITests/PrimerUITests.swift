import XCTest

/// NAT-12 (06 M-SYS-04): notification permission is never asked at session start (the real Push.start() runs). The primer appears only once the
/// first tracked item exists, comes before any ask, and "Not now" is final.
final class PrimerUITests: XCTestCase {
    private let title = "Reminders that carry the whole answer"
    // A cold simulator can finish booting before its notification-settings service is ready.
    // Keep the real permission checks; allow only session bootstrap its separate readiness budget.
    private let bootstrapTimeout: TimeInterval = 120

    @MainActor private func launch(_ mode: String) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchEnvironment["MTL_UI_TEST_PRIMER"] = mode
        app.launch()
        return app
    }

    @MainActor func testNothingAsksAtSessionStart() {
        let app = launch("empty")
        defer { app.terminate() }
        XCTAssertTrue(app.staticTexts["Session started"].waitForExistence(timeout: bootstrapTimeout))
        XCTAssertFalse(app.staticTexts[title].waitForExistence(timeout: 2))
        // The real Push.start() has run: had it asked, the system's permission alert would be up by now.
        XCTAssertFalse(XCUIApplication(bundleIdentifier: "com.apple.springboard").alerts.firstMatch.waitForExistence(timeout: 3))
        XCTAssertTrue(app.staticTexts["Asked 0"].exists)

        // The first item exists: now the primer comes, before any ask.
        app.buttons["Add the first item"].tap()
        XCTAssertTrue(app.staticTexts[title].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["primer.allow"].isHittable)
        app.buttons["primer.allow"].tap()
        XCTAssertTrue(app.staticTexts["Asked 1"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.staticTexts[title].exists)
    }

    @MainActor func testNotNowIsFinal() {
        let app = launch("item")
        defer { app.terminate() }
        XCTAssertTrue(app.staticTexts[title].waitForExistence(timeout: bootstrapTimeout))
        app.buttons["primer.notNow"].tap()
        XCTAssertTrue(app.staticTexts["Session started"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.staticTexts[title].waitForExistence(timeout: 2))
        XCTAssertTrue(app.staticTexts["Asked 0"].exists)
    }
}
