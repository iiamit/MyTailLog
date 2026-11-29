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
        XCTAssertTrue(first.waitForExistence(timeout: 5))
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
    static let known: [KnownAuditIssue] = []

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
