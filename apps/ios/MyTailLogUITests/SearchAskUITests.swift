import XCTest

/// NAT-08: Search finds an entry on the phone with no signal; Ask (a stub server) cites its entry and spends one of
/// the 30 questions.
final class SearchAskUITests: XCTestCase {
    @MainActor func testOfflineSearchFindsAnEntryByAWord() {
        let app = XCUIApplication()
        app.launchEnvironment["MTL_UI_TEST_SEARCH"] = "offline"
        app.launch()
        defer { app.terminate() }
        let field = app.textFields["search-field"]
        XCTAssertTrue(field.waitForExistence(timeout: 15))
        XCTAssertTrue(app.staticTexts["Asking needs signal. Search still works on this phone."].exists)
        // Search focuses itself while its full-screen cover is presented. Wait for
        // that keyboard transition rather than tapping during presentation.
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
        field.typeText("overhauled")
        XCTAssertTrue(app.staticTexts["1 match on this phone"].waitForExistence(timeout: 5))
        let hit = app.buttons["hit-e1"]
        XCTAssertTrue(hit.waitForExistence(timeout: 5))
        hit.tap()
        XCTAssertTrue(app.staticTexts["Opened entry e1"].waitForExistence(timeout: 5))
        XCTAssertTrue(field.waitForNonExistence(timeout: 5))
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 5))
    }

    @MainActor func testAskShowsCitationsAndTheAllowanceGoesDown() {
        let app = XCUIApplication()
        app.launchEnvironment["MTL_UI_TEST_SEARCH"] = "online"
        app.launch()
        defer { app.terminate() }
        let field = app.textFields["search-field"]
        XCTAssertTrue(field.waitForExistence(timeout: 15))
        XCTAssertTrue(app.staticTexts["12 of 30 questions left today."].waitForExistence(timeout: 5))
        // Search focuses itself while its full-screen cover is presented. Wait for
        // that keyboard transition rather than tapping during presentation.
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
        field.typeText("When was the engine overhauled?")
        app.buttons["ask-row"].tap()
        XCTAssertTrue(app.staticTexts["Answer from 1 confirmed entry"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["11 of 30 questions left today."].exists)
        let cite = app.buttons["cite-e1"]
        XCTAssertTrue(cite.exists)
        cite.tap()
        XCTAssertTrue(app.staticTexts["Opened entry e1"].waitForExistence(timeout: 5))
        XCTAssertTrue(field.waitForNonExistence(timeout: 5))
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 5))
    }
}
