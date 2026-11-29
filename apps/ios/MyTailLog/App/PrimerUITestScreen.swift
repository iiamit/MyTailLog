#if DEBUG
import SwiftUI

/// M-SYS-04 for the UI tests (NAT-12): a signed-in session start that runs the real `Push.shared.start()` against the
/// simulator's notification center, then the same gate and primer RootView uses, with or without a tracked item. If
/// session start asked for permission, the system alert would appear here and the test would see it. "Turn on
/// reminders" is a stub here, so the test sees the primer come before any ask without answering a system prompt.
struct PrimerUITestScreen: View {
    let hasItem: Bool
    @State private var started = false
    @State private var seen = false
    @State private var asked = 0
    @State private var itemAdded = false

    var body: some View {
        VStack(spacing: Tokens.Space.s4) {
            Text(started ? "Session started" : "Starting")
            Text("Asked \(asked)")
            if started && !hasItem && !itemAdded {
                Button("Add the first item") { itemAdded = true }
            }
        }
        .task {
            await Push.shared.start()
            started = true
        }
        .fullScreenCover(isPresented: Binding(
            get: {
                started && PermissionPrimer.shows(signedIn: true, phoneOn: Push.on, authorization: Push.shared.authorization,
                                                  seen: seen, hasItem: hasItem || itemAdded)
            },
            set: { if !$0 { seen = true } })) {
            PermissionPrimerView(allow: { seen = true; asked += 1 }, notNow: { seen = true })
        }
    }
}
#endif
