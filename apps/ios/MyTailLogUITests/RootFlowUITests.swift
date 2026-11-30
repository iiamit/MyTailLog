import XCTest

/// REL-01: 05 §28 flows on the real app — RootView, SessionStore, OfflineStore and the core's sync engine — against the
/// in-app stub backend (`MTL_UI_TEST_ROOT`, App/HermeticBackend.swift). Nothing leaves the simulator. CI runs these on
/// an iPhone and an iPad. The tail line ("N734DM, synced 10:42") is the sync state on both the phone header and the
/// binder Rail, so the assertions read it rather than a layout.
///
/// Not here: log a flight by photo and scan five pages offline need recorded camera frames, which the simulator has no
/// way to feed yet; review and confirm a page and share a record room link need stubbed Logbooks and sharing
/// routes. Those flows keep their fixture-screen tests (IdentityReviewUITests, AddUITests) until then.
final class RootFlowUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
    }

    @MainActor
    private func launch(_ scenario: String = "ok", reset: Bool, offline: Bool = false) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchEnvironment["MTL_UI_TEST_ROOT"] = scenario
        if reset { app.launchEnvironment["MTL_UI_TEST_ROOT_RESET"] = "1" }
        // The debug transport switch (OfflineStore.forcedOffline): the airplane-mode stand-in for the outbox flows.
        app.launchArguments += ["-MTLForceOffline", offline ? "YES" : "NO"]
        app.launch()
        return app
    }

    @MainActor
    private func element(_ app: XCUIApplication, containing s: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", s)).firstMatch
    }

    /// The tail line's sync words, e.g. "synced", "1 waiting", "1 to decide".
    @MainActor
    private func tailLine(_ app: XCUIApplication, _ words: String) -> XCUIElement {
        element(app, containing: "N734DM, \(words)")
    }

    /// Sign in by code (05 §8.3): email, the emailed 6-digit code, then the shell for the account's aircraft.
    @MainActor
    private func signIn(_ app: XCUIApplication) {
        let email = app.textFields["Email"]
        XCTAssertTrue(email.waitForExistence(timeout: 30), "sign-in opens signed out")
        email.tap()
        email.typeText("pilot@example.test")
        let send = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "sign-in link")).firstMatch
        XCTAssertTrue(send.waitForExistence(timeout: 5))
        send.tap()
        let code = app.textFields["6-digit code"]
        XCTAssertTrue(code.waitForExistence(timeout: 15), "the code step follows the email")
        code.tap()
        code.typeText("123456")
        app.buttons["Sign in"].firstMatch.tap()
        XCTAssertTrue(element(app, containing: "One item is due soon.").waitForExistence(timeout: 30), "Status shows the aircraft's Verdict")
    }

    /// Item detail for the annual: a row on the phone pushes it; the binder shows the first item beside the list.
    @MainActor
    private func openAnnual(_ app: XCUIApplication) -> XCUIElement {
        let mark = app.buttons["Mark done"]
        if !mark.waitForExistence(timeout: 3) {
            let row = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Annual inspection")).firstMatch
            XCTAssertTrue(row.waitForExistence(timeout: 10))
            row.tap()
        }
        XCTAssertTrue(mark.waitForExistence(timeout: 10), "item detail offers Mark done")
        return mark
    }

    /// Mark done saved on this phone (NAT-03), then back to the top-level screen where the tail line shows.
    @MainActor
    private func markAnnualDone(_ app: XCUIApplication) {
        openAnnual(app).tap()
        let save = app.buttons["Save"]
        XCTAssertTrue(save.waitForExistence(timeout: 10), "the Mark done sheet opens")
        if !save.isHittable { app.swipeUp() }
        save.tap()
        XCTAssertTrue(element(app, containing: "marked done").waitForExistence(timeout: 10))
        app.buttons["Done"].tap()
        let back = app.buttons["Back to Status"]
        if back.waitForExistence(timeout: 3) { back.tap() }
    }

    @MainActor func testSignInByCodeOpensStatusAndSyncs() {
        let app = launch(reset: true)
        defer { app.terminate() }
        signIn(app)
        // The core's pull went through the stub too: a real server would refuse the fixture token.
        XCTAssertTrue(tailLine(app, "synced").waitForExistence(timeout: 30), "the first sync finishes")
    }

    @MainActor func testChangeMadeOfflineUploadsAfterReconnect() {
        var app = launch(reset: true, offline: true)
        signIn(app)
        markAnnualDone(app)
        XCTAssertTrue(tailLine(app, "1 waiting").waitForExistence(timeout: 10), "the completion waits on this phone")
        app.terminate()

        // Signal again: the next launch pushes the outbox, then pulls.
        app = launch(reset: false)
        defer { app.terminate() }
        XCTAssertTrue(tailLine(app, "synced").waitForExistence(timeout: 30), "the waiting change uploaded")
        XCTAssertFalse(tailLine(app, "1 waiting").exists)
    }

    @MainActor func testConflictIsShownAndResolved() throws {
        var app = launch(reset: true, offline: true)
        signIn(app)
        markAnnualDone(app)
        XCTAssertTrue(tailLine(app, "1 waiting").waitForExistence(timeout: 10))
        app.terminate()

        // The server changed the same record meanwhile: the push comes back as a conflict (05 §6.6).
        app = launch("conflict", reset: false)
        defer { app.terminate() }
        XCTAssertTrue(tailLine(app, "1 to decide").waitForExistence(timeout: 30), "the tail line asks for a decision")
        let bar = element(app, containing: "needs you to decide")
        guard bar.waitForExistence(timeout: 5) else {
            // The binder opens M-SYS-01 from the Rail rather than the phone's ConflictBar; the decision is checked on iPhone.
            throw XCTSkip("No ConflictBar in this layout.")
        }
        bar.tap()
        // With no server row to compare, the card offers Take theirs, or Discard my change when theirs reads as deleted.
        let take = app.buttons["Take theirs"], discard = app.buttons["Discard my change"]
        XCTAssertTrue(take.waitForExistence(timeout: 10) || discard.exists, "M-SYS-01 shows the conflict card")
        let taking = take.exists
        (taking ? take : discard).tap()
        XCTAssertTrue(element(app, containing: taking ? "Took theirs." : "Discarded.").waitForExistence(timeout: 10), "the decision is confirmed")
        XCTAssertTrue(app.buttons["Take theirs"].waitForNonExistence(timeout: 10), "the conflict card is gone")
    }
}
