import XCTest

/// NAT-03 Mark done (and the 91.171(d) VOR log) and NAT-16 the tappable PageCite, on the shipping item detail with a
/// fixture aircraft (MTL_UI_TEST_STATUS). Offline is forced, so a Save waits in the outbox where Undo can take it back.
final class StatusItemUITests: XCTestCase {
    @MainActor
    private func launch(_ mode: String) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchEnvironment["MTL_UI_TEST_STATUS"] = mode
        app.launchArguments += ["-MTLForceOffline", "YES"]
        app.launch()
        return app
    }

    @MainActor
    private func text(_ app: XCUIApplication, containing s: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", s)).firstMatch
    }

    @MainActor func testMarkDoneSavesOnThisPhoneAndUndoTakesItBack() {
        let app = launch("owner")
        defer { app.terminate() }
        let mark = app.buttons["Mark done"]
        XCTAssertTrue(mark.waitForExistence(timeout: 15))
        // Let Logbooks load the cited page first, so the screen has settled before the tap.
        XCTAssertTrue(app.buttons["Airframe logbook, page 12"].waitForExistence(timeout: 15))
        XCTAssertTrue(app.staticTexts["Waiting changes: 0"].exists)
        mark.tap()
        let save = app.buttons["Save"]
        XCTAssertTrue(save.waitForExistence(timeout: 10), "the Mark done sheet opens")
        XCTAssertTrue(text(app, containing: "Done on").exists, "the date is asked for")
        XCTAssertTrue(app.textFields["Tach"].exists, "the meter reading is asked for")
        if !save.isHittable { app.swipeUp() }
        save.tap()
        XCTAssertTrue(text(app, containing: "marked done").waitForExistence(timeout: 5))
        XCTAssertTrue(text(app, containing: "On this phone").exists)
        let undo = app.buttons["Undo"]
        XCTAssertTrue(undo.exists)
        app.buttons["Done"].tap()
        XCTAssertTrue(app.staticTexts["Waiting changes: 1"].waitForExistence(timeout: 5), "the completion waits in the outbox")

        // Save again, then Undo: the change leaves the outbox.
        mark.tap()
        XCTAssertTrue(save.waitForExistence(timeout: 10))
        if !save.isHittable { app.swipeUp() }
        save.tap()
        XCTAssertTrue(undo.waitForExistence(timeout: 5))
        undo.tap()
        XCTAssertTrue(app.staticTexts["Waiting changes: 1"].waitForExistence(timeout: 5), "Undo took back only the second one")
    }

    @MainActor func testVorCheckNeedsThePlaceTheErrorAndATypedName() {
        let app = launch("vor")
        defer { app.terminate() }
        let mark = app.buttons["Mark done"]
        XCTAssertTrue(mark.waitForExistence(timeout: 15))
        mark.tap()
        let save = app.buttons["Save the VOR check"]
        XCTAssertTrue(save.waitForExistence(timeout: 5))
        save.tap()
        XCTAssertTrue(text(app, containing: "91.171(d)").waitForExistence(timeout: 5))
        for (field, value) in [("Place", "KBED VOT"), ("Bearing error", "+2"), ("Your name", "Pat Owner")] {
            let f = app.textFields[field]
            if !f.isHittable { app.swipeUp() }
            f.tap()
            f.typeText(value)
        }
        if !save.isHittable { app.swipeUp() }
        save.tap()
        // Offline, the record is on this phone only, and the screen says so rather than claiming it is filed.
        XCTAssertTrue(text(app, containing: "saved on this phone. It becomes your 91.171(d) record").waitForExistence(timeout: 5))
        XCTAssertFalse(text(app, containing: "A log entry was saved").exists)
        app.buttons["Done"].tap()
        XCTAssertTrue(app.staticTexts["Waiting changes: 1"].waitForExistence(timeout: 5))
    }

    @MainActor func testPageCiteOpensTheSourcePage() {
        let app = launch("owner")
        defer { app.terminate() }
        let cite = app.buttons["Airframe logbook, page 12"]
        XCTAssertTrue(cite.waitForExistence(timeout: 15), "the PageCite is a button once Logbooks hold the page")
        cite.tap()
        let page = app.descendants(matching: .any)["Scanned page"]
        XCTAssertTrue(page.waitForExistence(timeout: 10), "the ScanViewer shows the cited page")
        app.buttons["Back"].tap()
        XCTAssertTrue(cite.waitForExistence(timeout: 5))
    }

    @MainActor func testViewerCannotMarkDone() {
        let app = launch("viewer")
        defer { app.terminate() }
        XCTAssertTrue(app.staticTexts["The page that says so"].waitForExistence(timeout: 15))
        XCTAssertFalse(app.buttons["Mark done"].exists)
    }
}
