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
    private func launch(_ scenario: String = "ok", reset: Bool, offline: Bool = false, largeDark: Bool = false) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchEnvironment["MTL_UI_TEST_ROOT"] = scenario
        if reset { app.launchEnvironment["MTL_UI_TEST_ROOT_RESET"] = "1" }
        // The debug transport switch (OfflineStore.forcedOffline): the airplane-mode stand-in for the outbox flows.
        app.launchArguments += ["-MTLForceOffline", offline ? "YES" : "NO",
                                "-appearance", largeDark ? "dark" : "light",
                                "-AppleInterfaceStyle", largeDark ? "Dark" : "Light",
                                "-UIPreferredContentSizeCategoryName", largeDark ? "UICTContentSizeCategoryXXXL" : "UICTContentSizeCategoryM"]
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
    private func enterSignInCode(_ app: XCUIApplication) {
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
    }

    @MainActor
    private func signIn(_ app: XCUIApplication) {
        enterSignInCode(app)
        XCTAssertTrue(element(app, containing: "One item is due soon.").waitForExistence(timeout: 30), "Status shows the aircraft's Verdict")
    }

    @MainActor
    private func rotate(_ orientation: UIDeviceOrientation, in app: XCUIApplication) {
        XCUIDevice.shared.orientation = orientation
        let settled = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            let frame = app.frame
            let pixels = XCUIScreen.main.screenshot().image.size
            return orientation.isLandscape
                ? frame.width > frame.height && pixels.width > pixels.height
                : frame.height > frame.width && pixels.height > pixels.width
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [settled], timeout: 10), .completed, "The app must finish rotating before the next action")
    }

    @MainActor
    private func openSettings(_ app: XCUIApplication) {
        let account = app.buttons["Account"].firstMatch
        if account.exists { account.tap() }
        else { app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "N734DM")).firstMatch.tap() }
        // Native menus can expose an offscreen duplicate before the visible Settings item.
        let candidates = app.buttons.matching(identifier: "Settings")
        let ready = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            candidates.allElementsBoundByIndex.contains { $0.isHittable }
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: 5), .completed, "Account menu must expose a reachable Settings item")
        guard let settings = candidates.allElementsBoundByIndex.first(where: { $0.isHittable }) else { return }
        settings.tap()
    }

    @MainActor
    func testNewAccountMustAgreeBeforeOpeningThePlatform() {
        XCUIDevice.shared.orientation = .portrait
        let app = launch("ai-consent", reset: true)
        defer { app.terminate() }
        enterSignInCode(app)
        let agree = app.buttons["I agree — continue"]
        XCTAssertTrue(agree.waitForExistence(timeout: 30))
        XCTAssertTrue(app.links["Anthropic privacy policy"].exists)
        XCTAssertTrue(app.links["OpenAI privacy policy"].exists)
        XCTAssertFalse(element(app, containing: "One item is due soon.").exists)
        app.buttons["Sign out"].firstMatch.tap()
        XCTAssertTrue(element(app, containing: "Signing out removes this device copy").waitForExistence(timeout: 5))
        if app.buttons["Cancel"].waitForExistence(timeout: 2) { app.buttons["Cancel"].tap() }
        else { app.coordinate(withNormalizedOffset: CGVector(dx: 0.05, dy: 0.1)).tap() }
        XCTAssertTrue(agree.exists)
        XCTAssertTrue(app.links["Request account deletion"].exists)
        if !agree.isHittable { app.swipeUp() }
        agree.tap()
        XCTAssertTrue(element(app, containing: "One item is due soon.").waitForExistence(timeout: 30))
        openSettings(app)
        let withdraw = app.buttons["Withdraw AI permission"]
        XCTAssertTrue(withdraw.waitForExistence(timeout: 15))
        for _ in 0..<12 { if withdraw.isHittable { break }; app.swipeUp() }
        withdraw.tap()
        if app.buttons["Cancel"].waitForExistence(timeout: 2) { app.buttons["Cancel"].tap() }
        else { app.coordinate(withNormalizedOffset: CGVector(dx: 0.05, dy: 0.1)).tap() }
        withdraw.tap()
        app.buttons["Withdraw permission"].tap()
        XCTAssertTrue(app.staticTexts["AI processing permission"].waitForExistence(timeout: 15))
        XCTAssertFalse(element(app, containing: "One item is due soon.").exists)
        app.launchEnvironment.removeValue(forKey: "MTL_UI_TEST_ROOT_RESET")
        app.terminate(); app.launch()
        XCTAssertTrue(app.links["Request account deletion"].waitForExistence(timeout: 30))
        XCTAssertFalse(element(app, containing: "One item is due soon.").exists, "A failed check after withdrawal must not reuse an old cached approval")
    }

    /// Appearance stress has its own launch state; it must not carry XXXL traits or a rotating menu into sign-in tests.
    @MainActor
    func testPermissionAppearanceAcrossOrientationsAndLargerText() {
        XCUIDevice.shared.orientation = .portrait
        var app = launch("ai-consent", reset: true)
        defer {
            app.terminate()
            XCUIDevice.shared.orientation = .portrait
        }
        enterSignInCode(app)
        for (orientation, name) in [(UIDeviceOrientation.portrait, "portrait"), (.landscapeLeft, "landscape-left"), (.landscapeRight, "landscape-right")] {
            // A direct 180° turn has the same frame aspect ratio; settle through portrait first.
            if orientation == .landscapeRight { rotate(.portrait, in: app) }
            rotate(orientation, in: app)
            let agree = app.buttons["I agree — continue"]
            XCTAssertTrue(agree.waitForExistence(timeout: 10))
            if !agree.isHittable { app.swipeUp() }
            XCTAssertTrue(agree.isHittable, "Consent must remain reachable after rotation")
            XCTAssertTrue(app.links["Request account deletion"].exists)
            let capture = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
            capture.name = "AI permission — \(name)"; capture.lifetime = .keepAlways; add(capture)
        }
        // Stop the app before restoring orientation, so UIKit never tears it down during an active rotation.
        app.terminate()
        XCUIDevice.shared.orientation = .portrait
        app = launch("ai-consent", reset: false, largeDark: true)
        let agree = app.buttons["I agree — continue"]
        XCTAssertTrue(agree.waitForExistence(timeout: 30))
        if !agree.isHittable { app.swipeUp() }
        XCTAssertTrue(agree.isHittable, "Consent must remain reachable with larger text")
        let capture = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        capture.name = "AI permission — dark and larger text"; capture.lifetime = .keepAlways; add(capture)
        // Exercise the account menu at the same larger size instead of hiding a possible native-menu layout bug.
        agree.tap()
        XCTAssertTrue(element(app, containing: "One item is due soon.").waitForExistence(timeout: 30))
        openSettings(app)
        XCTAssertTrue(app.buttons["Withdraw AI permission"].waitForExistence(timeout: 15))
        let settingsCapture = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        settingsCapture.name = "Settings — dark and larger text"; settingsCapture.lifetime = .keepAlways; add(settingsCapture)
    }

    @MainActor
    func testEmailSignupRequiresAnAffirmativePermissionChoice() {
        XCUIDevice.shared.orientation = .portrait
        let app = launch("ai-consent", reset: true)
        defer { app.terminate() }
        let password = app.buttons["Use a password instead"]
        XCTAssertTrue(password.waitForExistence(timeout: 15))
        if !password.isHittable { app.swipeUp() }
        password.tap()
        app.buttons["Create an account"].tap()
        let name = app.textFields["Your name"]
        XCTAssertTrue(name.waitForExistence(timeout: 10))
        name.tap(); name.typeText("New pilot")
        app.textFields["Email"].tap(); app.textFields["Email"].typeText("new@example.test")
        let secret = app.secureTextFields["Password"]
        secret.tap(); secret.typeText("x")
        // Use the native suggestion when offered; dismissing and refocusing can reopen it over typing.
        let generated = app.buttons["GenerateStrongPasswordButton"]
        if generated.waitForExistence(timeout: 5) { generated.tap() }
        else { secret.typeText("long-enough-password") }
        XCTAssertGreaterThanOrEqual((secret.value as? String)?.count ?? 0, 8, "A valid password must reach the field before testing consent")
        let agree = app.switches["signup.ai-consent"]
        let create = app.buttons["Create an account"]
        func controlsAreVisible() -> Bool {
            guard agree.exists && create.exists else { return false }
            let frame = app.frame
            let keyboard = app.keyboards.firstMatch
            let bottom = keyboard.exists ? min(frame.maxY, keyboard.frame.minY) : frame.maxY
            let viewport = CGRect(x: frame.minX, y: frame.minY, width: frame.width, height: max(0, bottom - frame.minY))
            return agree.isHittable && viewport.contains(agree.frame) && viewport.contains(create.frame)
        }
        for _ in 0..<10 {
            if controlsAreVisible() { break }
            app.swipeUp()
        }
        XCTAssertTrue(controlsAreVisible(), "Consent and the disabled signup button must be above the keyboard")
        func expectConsent(_ accepted: Bool) {
            let value = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == %@", accepted ? "1" : "0"), object: agree)
            XCTAssertEqual(XCTWaiter.wait(for: [value], timeout: 5), .completed, "Consent switch must be \(accepted ? "on" : "off")")
            let enabled = XCTNSPredicateExpectation(predicate: NSPredicate(format: "enabled == %@", NSNumber(value: accepted)), object: create)
            XCTAssertEqual(XCTWaiter.wait(for: [enabled], timeout: 5), .completed, "Signup availability must be \(accepted ? "enabled" : "disabled")")
        }
        expectConsent(false)
        agree.tap()
        expectConsent(true)
        let capture = XCTAttachment(screenshot: XCUIScreen.main.screenshot()); capture.name = "Email signup permission"; capture.lifetime = .keepAlways; add(capture)
        agree.tap()
        expectConsent(false)
    }

    @MainActor
    func testAuthoritativeDenialClearsApprovalBeforeALaterOfflineRetry() {
        let app = launch(reset: true)
        signIn(app)
        app.terminate()
        app.launchEnvironment.removeValue(forKey: "MTL_UI_TEST_ROOT_RESET")
        app.launchEnvironment["MTL_UI_TEST_AI_STATUS"] = "403"
        app.launch()
        XCTAssertTrue(app.buttons["Try again"].waitForExistence(timeout: 30))
        XCTAssertFalse(element(app, containing: "One item is due soon.").exists)
        app.terminate()
        app.launchEnvironment["MTL_UI_TEST_AI_STATUS"] = "503"
        app.launch()
        XCTAssertTrue(app.buttons["Try again"].waitForExistence(timeout: 30))
        XCTAssertFalse(element(app, containing: "One item is due soon.").exists, "A later offline check must not restore approval invalidated by the server")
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
