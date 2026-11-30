import XCTest

/// NAT-02 (M-HANGAR-01/02/03) and NAT-14 against stubs: no sign-in, no network.
final class HangarUITests: XCTestCase {
    @MainActor
    private func launch(_ key: String, _ mode: String) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchEnvironment[key] = mode
        app.launch()
        return app
    }

    @MainActor
    private func button(_ app: XCUIApplication, _ label: String) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", label)).firstMatch
    }

    @MainActor func testAFreshSignUpAddsAnAircraftAndReachesAVerdict() {
        let app = launch("MTL_UI_TEST_HANGAR", "online")
        defer { app.terminate() }
        // M-HANGAR-01, empty: only the demo.
        XCTAssertTrue(app.staticTexts["No aircraft yet."].waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["The demo aircraft N734DX is here to look around."].exists)
        button(app, "Add an aircraft").tap()

        // M-HANGAR-02: tail → registry → confirm.
        let tail = app.textFields["Tail number"]
        XCTAssertTrue(tail.waitForExistence(timeout: 5))
        tail.tap()
        tail.typeText("734dm")
        button(app, "Look it up").tap()
        XCTAssertTrue(app.staticTexts["Found in the FAA registry"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["1978 CESSNA 172N"].exists)
        button(app, "That's my aircraft").tap()

        // M-HANGAR-03 step 1: meters.
        XCTAssertTrue(app.staticTexts["Set up N734DM"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.otherElements["Step 1 of 3"].exists || app.staticTexts["Step 1 of 3"].exists)
        let tach = app.textFields["Tach"]
        tach.tap()
        tach.typeText("4214.8")
        button(app, "Next").tap()

        // Step 2: the last annual, month only (this year's January: never in the future).
        XCTAssertTrue(app.staticTexts["When was the last annual?"].waitForExistence(timeout: 5))
        app.buttons["January"].tap()
        button(app, "Next").tap()

        // Step 3: the first Verdict, reminders on, how did you hear.
        XCTAssertTrue(app.staticTexts["Your annual is due Mar 31, 2027."].waitForExistence(timeout: 5))
        XCTAssertTrue(app.switches.firstMatch.waitForExistence(timeout: 5))
        XCTAssertEqual(app.switches.firstMatch.value as? String, "1")
        let heard = button(app, "App Store / Play")
        if !heard.isHittable { app.swipeUp() }
        heard.tap()
        XCTAssertTrue(app.staticTexts["Thanks."].waitForExistence(timeout: 5))
        let open = button(app, "Open Status")
        if !open.isHittable { app.swipeUp() }
        open.tap()
        XCTAssertTrue(app.staticTexts["Status for N734DM"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["Refreshed 1"].exists)
    }

    @MainActor func testOfflineTheHangarSaysAddingNeedsSignal() {
        let app = launch("MTL_UI_TEST_HANGAR", "offline")
        defer { app.terminate() }
        XCTAssertTrue(app.staticTexts["Adding an aircraft needs signal."].waitForExistence(timeout: 10))
        XCTAssertFalse(button(app, "Add an aircraft").isEnabled)
    }

    @MainActor func testTheDemoIsAChoiceNotATrap() {
        let app = launch("MTL_UI_TEST_HANGAR", "online")
        defer { app.terminate() }
        XCTAssertTrue(button(app, "Look around the demo").waitForExistence(timeout: 10))
        button(app, "Look around the demo").tap()
        XCTAssertTrue(app.staticTexts["Status for N734DX"].waitForExistence(timeout: 5))
    }

    @MainActor func testTheSwitchersHangarCoversTheShellAndKeepsItsState() {
        let app = launch("MTL_UI_TEST_HANGAR", "online")
        defer { app.terminate() }
        XCTAssertTrue(button(app, "Look around the demo").waitForExistence(timeout: 10))
        button(app, "Look around the demo").tap()
        XCTAssertTrue(button(app, "Tapped 0").waitForExistence(timeout: 5))
        button(app, "Tapped 0").tap()
        XCTAssertTrue(button(app, "Tapped 1").waitForExistence(timeout: 5))
        button(app, "All aircraft").tap()
        XCTAssertTrue(app.staticTexts["Hangar"].waitForExistence(timeout: 5))
        // Under the cover the shell can't be reached.
        let covered = button(app, "Tapped 1")
        XCTAssertFalse(covered.exists && covered.isHittable)
        button(app, "Close").tap()
        XCTAssertTrue(button(app, "Tapped 1").waitForExistence(timeout: 5))
    }

    @MainActor func testTheEmptyStatusButtonSeedsTheItems() {
        let app = launch("MTL_UI_TEST_SEED", "owner")
        defer { app.terminate() }
        let seed = button(app, "Add the standard inspections")
        XCTAssertTrue(seed.waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["Queued 0"].exists)
        seed.tap()
        XCTAssertTrue(app.staticTexts["Queued 1"].waitForExistence(timeout: 5))
        let busy = button(app, "Adding the standard inspections")
        XCTAssertTrue(busy.waitForExistence(timeout: 5))
        XCTAssertFalse(busy.isEnabled)
    }

    @MainActor func testAViewerGetsNoSeedButton() {
        let app = launch("MTL_UI_TEST_SEED", "viewer")
        defer { app.terminate() }
        XCTAssertTrue(app.staticTexts["Queued 0"].waitForExistence(timeout: 10))
        XCTAssertFalse(button(app, "Add the standard inspections").exists)
    }
}
