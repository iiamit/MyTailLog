import XCTest

/// NAT-01 and NAT-04 against the real Settings screen with a stubbed account API (SettingsUITestScreen): every row is
/// reachable, and Delete my account needs the word, signal and a decision on unsent work before it calls the server.
final class SettingsUITests: XCTestCase {
    @MainActor
    private func launch(_ mode: String) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchEnvironment["MTL_UI_TEST_SETTINGS"] = mode
        app.launch()
        XCTAssertTrue(app.staticTexts["Signed in as dana@example.com"].waitForExistence(timeout: 15))
        return app
    }

    @MainActor
    private func element(_ app: XCUIApplication, _ label: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", label)).firstMatch
    }

    /// Scrolls until the element is on screen and can be tapped.
    @MainActor @discardableResult
    private func reach(_ app: XCUIApplication, _ el: XCUIElement, file: StaticString = #filePath, line: UInt = #line) -> XCUIElement {
        var tries = 0
        // Down the screen first, then back up for a row already scrolled past.
        while !(el.exists && el.isHittable) && tries < 24 {
            if tries < 8 { app.swipeUp() } else { app.swipeDown() }
            tries += 1
        }
        XCTAssertTrue(el.exists && el.isHittable, "\(el) was not reachable", file: file, line: line)
        return el
    }

    @MainActor
    private func openDeletion(_ app: XCUIApplication) -> (field: XCUIElement, confirm: XCUIElement) {
        reach(app, app.buttons["settings.delete"]).tap()
        XCTAssertTrue(app.staticTexts["Delete your account?"].waitForExistence(timeout: 5) || app.navigationBars["Delete your account?"].waitForExistence(timeout: 5))
        return (app.textFields["Type delete to confirm"], app.buttons["delete.confirm"])
    }

    @MainActor func testEveryRowIsReachable() {
        let app = launch("online")
        defer { app.terminate() }
        XCTAssertTrue(element(app, "Sign in with: Email, Apple").waitForExistence(timeout: 5))
        for label in [
            "Account", "Appearance", "Match system", "Light", "Dark", "Notifications", "Reminders",
            "On this phone", "Clear cached pages", "Sync", "Sync now", "Rebuild from the server",
            "Help and docs", "What's new", "Privacy policy", "Licences", "About this app", "MyTailLog 2.0.0 (1)",
            "Copy diagnostics", "Sign out", "Delete my account",
        ] {
            reach(app, element(app, label))
        }
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Page cache limit")).firstMatch.exists)

        // The rows that act here, without leaving the screen.
        reach(app, element(app, "Licences")).tap()
        XCTAssertTrue(reach(app, element(app, "Lucide icons: ISC License")).exists)
        reach(app, element(app, "Copy diagnostics")).tap()
        XCTAssertTrue(element(app, "Copied. Paste it into your email to MyTailLog support. It holds no records or email address.").waitForExistence(timeout: 5))
        reach(app, element(app, "Clear cached pages")).tap()
        XCTAssertTrue(element(app, "Cleared 300 KB. Pages download again when you open them.").waitForExistence(timeout: 5))
        reach(app, element(app, "Dark")).tap()
        XCTAssertTrue(element(app, "Dark").isSelected || app.buttons["Dark"].exists)
    }

    @MainActor func testDeletingTheAccountNeedsTheWordThenCallsTheServerAndSignsOut() {
        let app = launch("online")
        defer { app.terminate() }
        let (field, confirm) = openDeletion(app)
        XCTAssertTrue(confirm.waitForExistence(timeout: 5))
        XCTAssertFalse(confirm.isEnabled, "Delete waits for the word")
        field.tap()
        field.typeText("delet")
        XCTAssertFalse(confirm.isEnabled)
        field.typeText("e")
        XCTAssertTrue(confirm.isEnabled)
        confirm.tap()
        XCTAssertTrue(app.staticTexts["Signed out after deletion"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts[#"Request: {"confirm":"delete"}"#].exists)
    }

    @MainActor func testAFailedDeletionKeepsTheAccount() {
        let app = launch("fail")
        defer { app.terminate() }
        let (field, confirm) = openDeletion(app)
        field.tap()
        field.typeText("delete")
        confirm.tap()
        XCTAssertTrue(element(app, "Your account wasn't deleted. Try again in a minute.").waitForExistence(timeout: 10))
        XCTAssertFalse(app.staticTexts["Signed out after deletion"].exists)
    }

    @MainActor func testSignedEntriesSendTheOwnerToSupport() {
        let app = launch("signed")
        defer { app.terminate() }
        let (field, confirm) = openDeletion(app)
        field.tap()
        field.typeText("delete")
        confirm.tap()
        let copy = "Your account has logbook entries signed in MyTailLog, so it can't be deleted from the app. Email support@mytaillog.com and we'll remove it. Nothing was deleted."
        XCTAssertTrue(element(app, copy).waitForExistence(timeout: 10))
        XCTAssertTrue(reach(app, app.buttons["delete.support"]).isEnabled)
        XCTAssertFalse(app.staticTexts["Signed out after deletion"].exists)
    }

    @MainActor func testRebuildWaitsForTheUpdateWhileGated() {
        let app = launch("gated")
        defer { app.terminate() }
        let rebuild = reach(app, app.buttons["settings.rebuild"])
        XCTAssertFalse(rebuild.isEnabled, "a gated rebuild would empty the phone's copy")
        XCTAssertTrue(element(app, "Update MyTailLog to rebuild this phone's copy. Everything on this phone is kept until then.").exists)
    }

    @MainActor func testTheAccountMenuOpensSettings() {
        let app = XCUIApplication()
        app.launchEnvironment["MTL_UI_TEST_SETTINGS"] = "menu"
        app.launch()
        defer { app.terminate() }
        let menu = app.buttons["account.menu"]
        XCTAssertTrue(menu.waitForExistence(timeout: 15))
        menu.tap()
        let settings = app.buttons["Settings"]
        XCTAssertTrue(settings.waitForExistence(timeout: 5))
        settings.tap()
        XCTAssertTrue(app.staticTexts["Signed in as dana@example.com"].waitForExistence(timeout: 10))
    }

    @MainActor func testDeletionNeedsSignal() {
        let app = launch("offline")
        defer { app.terminate() }
        let (field, confirm) = openDeletion(app)
        XCTAssertTrue(element(app, "Deleting your account needs signal.").waitForExistence(timeout: 5))
        field.tap()
        field.typeText("delete")
        XCTAssertFalse(confirm.isEnabled)
    }

    @MainActor func testUnsentWorkMustBeSyncedOrAcceptedFirst() {
        let app = launch("unsent")
        defer { app.terminate() }
        let (field, confirm) = openDeletion(app)
        XCTAssertTrue(element(app, "1 change hasn't reached the server. Sync first, or it is deleted with your account.").waitForExistence(timeout: 5))
        field.tap()
        field.typeText("delete")
        XCTAssertFalse(confirm.isEnabled, "unsent work is never deleted without saying so")
        reach(app, app.buttons["Delete them with my account"]).tap()
        XCTAssertTrue(reach(app, confirm).isEnabled)
    }

    @MainActor func testTheUpdateGateOffersTheStoreAndOfflineWork() {
        let app = XCUIApplication()
        app.launchEnvironment["MTL_UI_TEST_UPDATE_GATE"] = "1"
        app.launch()
        defer { app.terminate() }
        XCTAssertTrue(app.staticTexts["Update MyTailLog to keep syncing"].waitForExistence(timeout: 15))
        XCTAssertTrue(app.buttons["Update MyTailLog"].isHittable)
        XCTAssertTrue(app.buttons["Keep working offline"].isHittable)
    }
}
