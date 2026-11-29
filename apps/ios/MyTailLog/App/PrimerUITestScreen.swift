#if DEBUG
import SwiftUI

/// M-SYS-04 for the UI tests (NAT-12): a signed-in session whose system permission has not been asked, with or without
/// a tracked item, behind the same gate and primer RootView uses. "Turn on reminders" is a stub here, so the test sees
/// the primer come before any ask and never the system prompt itself.
struct PrimerUITestScreen: View {
    let hasItem: Bool
    @State private var seen = false
    @State private var asked = 0
    @State private var itemAdded = false

    var body: some View {
        VStack(spacing: Tokens.Space.s4) {
            Text("Session started")
            Text("Asked \(asked)")
            if !hasItem && !itemAdded {
                Button("Add the first item") { itemAdded = true }
            }
        }
        .fullScreenCover(isPresented: Binding(
            get: { PermissionPrimer.shows(signedIn: true, phoneOn: true, authorization: .notDetermined, seen: seen, hasItem: hasItem || itemAdded) },
            set: { if !$0 { seen = true } })) {
            PermissionPrimerView(allow: { seen = true; asked += 1 }, notNow: { seen = true })
        }
    }
}
#endif
