import XCTest

/// TST-05 / 11 §13: Apple's accessibility audit (contrast, Dynamic Type, hit regions, element descriptions,
/// clipped text, traits) on every screen the UI-test launch modes reach. An issue fails the test unless
/// `AccessibilityAuditBaseline.known` lists it with a reason; the baseline only shrinks. Every issue, known or
/// not, is printed as an `A11Y-AUDIT` line in the test log so the baseline can be reviewed against a CI run.
final class AccessibilityAuditUITests: XCTestCase {
    @MainActor func testSignedOutScreenPassesTheAudit() throws {
        let app = XCUIApplication()
        app.launch()
        defer { app.terminate() }
        XCTAssertTrue(app.staticTexts["MyTailLog"].waitForExistence(timeout: 10))
        try audit(app, screen: "login")
    }

    @MainActor func testAddSheetPassesTheAudit() throws {
        let app = XCUIApplication()
        app.launchEnvironment["MTL_UI_TEST_ADD"] = "owner"
        app.launch()
        defer { app.terminate() }
        XCTAssertTrue(app.buttons["Add"].waitForExistence(timeout: 10))
        try audit(app, screen: "start")
        app.buttons["Add"].tap()
        let first = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Log a flight")).firstMatch
        // The audit above can leave the runner busy enough that the first tap lands before the app is idle again.
        if !first.waitForExistence(timeout: 10) { app.buttons["Add"].tap() }
        XCTAssertTrue(first.waitForExistence(timeout: 10))
        try audit(app, screen: "add-sheet")
    }

    @MainActor func testOwnerWorkspacesPassTheAudit() throws {
        let app = XCUIApplication()
        app.launchEnvironment["MTL_UI_TEST_OWNER"] = "home"
        app.launch()
        defer { app.terminate() }
        XCTAssertTrue(app.staticTexts["Sample records · UI test"].waitForExistence(timeout: 10))
        try audit(app, screen: "owner-home")
        for mode in ["annual", "inbox", "engine", "expenses"] {
            let open = app.buttons["Open \(mode)"]
            XCTAssertTrue(open.waitForExistence(timeout: 5))
            open.tap()
            XCTAssertTrue(app.buttons["Test home"].waitForExistence(timeout: 5))
            try audit(app, screen: "owner-\(mode)")
            app.buttons["Test home"].tap()
            XCTAssertTrue(app.buttons["Test home"].waitForNonExistence(timeout: 5))
        }
    }

    @MainActor func testIdentityReviewPassesTheAudit() throws {
        let app = XCUIApplication()
        app.launchEnvironment["MTL_UI_TEST_IDENTITY"] = "owner"
        app.launch()
        defer { app.terminate() }
        XCTAssertTrue(app.buttons["Accept details"].waitForExistence(timeout: 15))
        try audit(app, screen: "identity-review")
    }

    /// REL-01: the real shell after sign-in (RootView against the in-app stub backend, RootFlowUITests), on the CI
    /// iPhone and iPad: Status with the tail line, the tab bar or binder Rail, and an item row.
    @MainActor func testSignedInStatusPassesTheAudit() throws {
        let app = XCUIApplication()
        app.launchEnvironment["MTL_UI_TEST_ROOT"] = "ok"
        app.launchEnvironment["MTL_UI_TEST_ROOT_RESET"] = "1"
        app.launch()
        defer { app.terminate() }
        let email = app.textFields["Email"]
        XCTAssertTrue(email.waitForExistence(timeout: 30))
        email.tap()
        email.typeText("pilot@example.test")
        app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "sign-in link")).firstMatch.tap()
        let code = app.textFields["6-digit code"]
        XCTAssertTrue(code.waitForExistence(timeout: 15))
        code.tap()
        code.typeText("123456")
        app.buttons["Sign in"].firstMatch.tap()
        let synced = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "N734DM, synced")).firstMatch
        XCTAssertTrue(synced.waitForExistence(timeout: 30))
        try audit(app, screen: "status-home")
    }

    /// The gate's own rule, checked without a simulator screen: an issue the baseline does not name is never
    /// ignored, and every baseline entry carries a reason.
    func testTheBaselineNeverHidesANewIssue() {
        XCTAssertFalse(AccessibilityAuditBaseline.isKnown(screen: "add-sheet", type: "contrast", label: "A seeded new button"))
        for entry in AccessibilityAuditBaseline.known {
            XCTAssertGreaterThanOrEqual(entry.reason.count, 10, "Baseline entry \(entry) needs a reason")
            XCTAssertTrue(AccessibilityAuditBaseline.typeNames.contains(entry.type), "Unknown audit type in \(entry)")
        }
    }

    @MainActor private func audit(_ app: XCUIApplication, screen: String) throws {
        try app.performAccessibilityAudit(for: .all) { issue in
            let type = AccessibilityAuditBaseline.name(of: issue.auditType)
            let label = issue.element?.label ?? ""
            let known = AccessibilityAuditBaseline.isKnown(screen: screen, type: type, label: label)
            print("A11Y-AUDIT \(known ? "baselined" : "NEW") screen=\(screen) type=\(type) label=\"\(label)\" \(issue.compactDescription)")
            return known
        }
    }
}

/// Audit issues that predate the gate. `screen` and `label` take "*" for any; a label ending in "*" matches a prefix.
struct KnownAuditIssue: CustomStringConvertible {
    let screen: String
    let type: String
    let label: String
    let reason: String
    var description: String { "\(screen) \(type) \"\(label)\"" }
}

enum AccessibilityAuditBaseline {
    /// Recorded from the first CI audit run (Xcode on macos-latest); fix an issue, then delete its line.
    static let known: [KnownAuditIssue] = [
        KnownAuditIssue(screen: "start", type: "contrast", label: "Add", reason: "Predates the gate: colour contrast below the audit threshold on this control; needs a native contrast pass."),
        KnownAuditIssue(screen: "add-sheet", type: "hitRegion", label: "Close", reason: "Predates the gate: close button hit area under 44 pt; needs a larger tap target."),
        KnownAuditIssue(screen: "add-sheet", type: "contrast", label: "Each colour is the tab where it will be filed.", reason: "Predates the gate: colour contrast below the audit threshold on this control; needs a native contrast pass."),
        KnownAuditIssue(screen: "add-sheet", type: "textClipped", label: "Write a logbook entry", reason: "Took over the Upload documents row (NAT-17, same row layout): text truncates at the default size; NAT-15 (font scale) fixes layout."),
        KnownAuditIssue(screen: "add-sheet", type: "textClipped", label: "Photograph the tach, or type it", reason: "Predates the gate: text truncates at the default size; NAT-15 (font scale) fixes layout."),
        KnownAuditIssue(screen: "add-sheet", type: "textClipped", label: "Scan logbook pages", reason: "Predates the gate: text truncates at the default size; NAT-15 (font scale) fixes layout."),
        KnownAuditIssue(screen: "add-sheet", type: "textClipped", label: "Insurance, registration, a Form 337", reason: "Predates the gate: text truncates at the default size; NAT-15 (font scale) fixes layout."),
        KnownAuditIssue(screen: "add-sheet", type: "textClipped", label: "Adds to the end of a logbook", reason: "Predates the gate: text truncates at the default size; NAT-15 (font scale) fixes layout."),
        KnownAuditIssue(screen: "add-sheet", type: "textClipped", label: "Log a flight", reason: "Predates the gate: text truncates at the default size; NAT-15 (font scale) fixes layout."),
        KnownAuditIssue(screen: "add-sheet", type: "textClipped", label: "Add a document", reason: "Predates the gate: text truncates at the default size; NAT-15 (font scale) fixes layout."),
        KnownAuditIssue(screen: "add-sheet", type: "textClipped", label: "Add to N123AB", reason: "Predates the gate: text truncates at the default size; NAT-15 (font scale) fixes layout."),
        KnownAuditIssue(screen: "add-sheet", type: "textClipped", label: "Report a squawk", reason: "Predates the gate: text truncates at the default size; NAT-15 (font scale) fixes layout."),
        KnownAuditIssue(screen: "add-sheet", type: "textClipped", label: "A photo first, then a few words", reason: "Predates the gate: text truncates at the default size; NAT-15 (font scale) fixes layout."),
        KnownAuditIssue(screen: "add-sheet", type: "textClipped", label: "Quarts added at the aircraft", reason: "Predates the gate: text truncates at the default size; NAT-15 (font scale) fixes layout."),
        KnownAuditIssue(screen: "add-sheet", type: "textClipped", label: "Add oil", reason: "Predates the gate: text truncates at the default size; NAT-15 (font scale) fixes layout."),
        KnownAuditIssue(screen: "add-sheet", type: "textClipped", label: "Sign it with a code sent by email. Opens the web.", reason: "Took over the Upload documents row (NAT-17, same row layout): text truncates at the default size; NAT-15 (font scale) fixes layout."),
        KnownAuditIssue(screen: "identity-review", type: "contrast", label: "Mark page reviewed and next", reason: "Predates the gate: colour contrast below the audit threshold on this control; needs a native contrast pass."),
        KnownAuditIssue(screen: "identity-review", type: "contrast", label: "Airframe serial number: 000123", reason: "Predates the gate: colour contrast below the audit threshold on this control; needs a native contrast pass."),
        KnownAuditIssue(screen: "identity-review", type: "contrast", label: "Read by AI. Check against the scan before accepting.", reason: "Predates the gate: colour contrast below the audit threshold on this control; needs a native contrast pass."),
        KnownAuditIssue(screen: "identity-review", type: "contrast", label: "Serial number", reason: "Predates the gate: colour contrast below the audit threshold on this control; needs a native contrast pass."),
        KnownAuditIssue(screen: "identity-review", type: "textClipped", label: "Page type: identity", reason: "Predates the gate: text truncates at the default size; NAT-15 (font scale) fixes layout."),
        KnownAuditIssue(screen: "identity-review", type: "textClipped", label: "Aircraft identification", reason: "Predates the gate: text truncates at the default size; NAT-15 (font scale) fixes layout."),
        KnownAuditIssue(screen: "identity-review", type: "textClipped", label: "Page contents", reason: "Predates the gate: text truncates at the default size; NAT-15 (font scale) fixes layout."),
        KnownAuditIssue(screen: "identity-review", type: "textClipped", label: "Mark page reviewed and next", reason: "Predates the gate: text truncates at the default size; NAT-15 (font scale) fixes layout."),
        KnownAuditIssue(screen: "identity-review", type: "textClipped", label: "Identification and reference pages belong here too. No maintenance entry is required.", reason: "Predates the gate: text truncates at the default size; NAT-15 (font scale) fixes layout."),
        KnownAuditIssue(screen: "owner-home", type: "contrast", label: "Open annual", reason: "Predates the gate: colour contrast below the audit threshold on this control; needs a native contrast pass."),
        KnownAuditIssue(screen: "owner-home", type: "contrast", label: "Open inbox", reason: "Predates the gate: colour contrast below the audit threshold on this control; needs a native contrast pass."),
        KnownAuditIssue(screen: "owner-home", type: "contrast", label: "Open engine", reason: "Predates the gate: colour contrast below the audit threshold on this control; needs a native contrast pass."),
        KnownAuditIssue(screen: "owner-home", type: "contrast", label: "Open expenses", reason: "Predates the gate: colour contrast below the audit threshold on this control; needs a native contrast pass."),
        KnownAuditIssue(screen: "owner-annual", type: "contrast", label: "Test home", reason: "UI-test harness button only (OwnerWorkspaceUITestScreen), not shipped to owners."),
        KnownAuditIssue(screen: "owner-annual", type: "contrast", label: "Equipment list — missing original", reason: "Predates the gate: colour contrast below the audit threshold on this control; needs a native contrast pass."),
        KnownAuditIssue(screen: "owner-annual", type: "contrast", label: "Unavailable", reason: "Predates the gate: colour contrast below the audit threshold on this control; needs a native contrast pass."),
        KnownAuditIssue(screen: "owner-inbox", type: "contrast", label: "Test home", reason: "UI-test harness button only (OwnerWorkspaceUITestScreen), not shipped to owners."),
        KnownAuditIssue(screen: "owner-engine", type: "contrast", label: "Test home", reason: "UI-test harness button only (OwnerWorkspaceUITestScreen), not shipped to owners."),
        KnownAuditIssue(screen: "owner-engine", type: "elementDetection", label: "", reason: "Predates the gate: text drawn without an accessibility element on the engine workspace."),
        KnownAuditIssue(screen: "owner-expenses", type: "contrast", label: "Test home", reason: "UI-test harness button only (OwnerWorkspaceUITestScreen), not shipped to owners."),
        KnownAuditIssue(screen: "owner-expenses", type: "contrast", label: "2026-09-29", reason: "Predates the gate: colour contrast below the audit threshold on this control; needs a native contrast pass."),
        KnownAuditIssue(screen: "owner-expenses", type: "sufficientElementDescription", label: "$235.45", reason: "Predates the gate: amount label read as raw text; needs a spoken amount."),
        KnownAuditIssue(screen: "owner-expenses", type: "sufficientElementDescription", label: "$75.00", reason: "Predates the gate: amount label read as raw text; needs a spoken amount."),
        KnownAuditIssue(screen: "login", type: "contrast", label: "Email me a sign-in link", reason: "Predates the gate: colour contrast below the audit threshold on this control; needs a native contrast pass."),
        KnownAuditIssue(screen: "login", type: "textClipped", label: "Email", reason: "Predates the gate: text truncates at the default size; NAT-15 (font scale) fixes layout."),
        KnownAuditIssue(screen: "status-home", type: "textClipped", label: "N734DM", reason: "Predates the gate (first audited by REL-01): the account Menu's tail line reports clipped with room to spare; fixedSize did not change it, so it needs a look at the Menu label on a device."),
        KnownAuditIssue(screen: "status-home", type: "textClipped", label: "synced *", reason: "Predates the gate (first audited by REL-01): same account Menu label as the tail number; the time varies per run, hence the prefix."),
    ]

    static let typeNames: Set<String> = [
        "contrast", "elementDetection", "hitRegion", "sufficientElementDescription", "dynamicType", "textClipped", "trait",
    ]

    static func isKnown(screen: String, type: String, label: String) -> Bool {
        known.contains { entry in
            guard entry.type == type, entry.screen == "*" || entry.screen == screen else { return false }
            if entry.label == "*" || entry.label == label { return true }
            return entry.label.hasSuffix("*") && label.hasPrefix(String(entry.label.dropLast()))
        }
    }

    static func name(of type: XCUIAccessibilityAuditType) -> String {
        switch type {
        case .contrast: return "contrast"
        case .elementDetection: return "elementDetection"
        case .hitRegion: return "hitRegion"
        case .sufficientElementDescription: return "sufficientElementDescription"
        case .dynamicType: return "dynamicType"
        case .textClipped: return "textClipped"
        case .trait: return "trait"
        default: return "other(\(type.rawValue))"
        }
    }
}
