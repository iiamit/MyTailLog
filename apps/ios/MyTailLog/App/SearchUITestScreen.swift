#if DEBUG
import SwiftUI

/// Search and Ask over the real core with a seeded mirror and no network (NAT-08 UI test). Search reads the phone's
/// index; Ask is a stub standing in for the server: it cites a confirmed entry and spends one of 30 questions.
struct SearchUITestScreen: View {
    let online: Bool
    @State private var model: SearchAskModel
    @State private var open = true
    @State private var opened: String?

    init(online: Bool) {
        self.online = online
        let root = FileManager.default.temporaryDirectory.appending(path: "search-ui-\(UUID().uuidString)", directoryHint: .isDirectory)
        let offline = OfflineStore(userId: "ui-test", apiURL: URL(string: "https://search-fixture.test")!, root: root)
        offline.forcedOffline = true
        offline.applyServerRow("log_entry", json: """
            {"id":"e1","aircraft_id":"a1","logbook_id":"lb","page_id":"p13","entry_date":"2005-09-14",
             "description":"Engine overhauled to new limits. 0 SMOH.","owner_confirmed":true,"trust":"confirmed"}
            """)
        offline.applyServerRow("log_entry", json: """
            {"id":"e2","aircraft_id":"a1","logbook_id":"lb","page_id":"p20","entry_date":"2024-03-02",
             "description":"Annual inspection completed.","owner_confirmed":true,"trust":"confirmed"}
            """)
        let left = Counter(value: 12)
        let m = SearchAskModel(
            search: { id, text in offline.search(aircraftId: id, text: text) },
            isQuestion: { offline.looksLikeQuestion($0) },
            ask: { _, _ in
                left.value -= 1
                return AskAnswer(answer: "On Sep 14, 2005, at tach 2803.0.",
                                 citations: [AskCitation(id: "e1", date: "2005-09-14", label: "Engine", snippet: "Engine overhauled to new limits.", pageId: "p13")],
                                 allowance: AskAllowance(used: 30 - left.value, cap: 30, left: left.value))
            },
            allowance: { _ in AskAllowance(used: 30 - left.value, cap: 30, left: left.value) })
        m.show("a1")
        _model = State(initialValue: m)
    }

    var body: some View {
        VStack {
            Button("Open search") { open = true }
            if let opened { Text("Opened \(opened)") }
        }
        .fullScreenCover(isPresented: $open) {
            SearchAskView(model: model, tail: "N734DM", online: online, onOpen: { landing in
                if case .push(let route) = landing.then, let r = route.base as? BooksRoute, case .entry(let id) = r { opened = "entry \(id)" }
            })
        }
    }
}

@MainActor private final class Counter {
    var value: Int
    init(value: Int) { self.value = value }
}
#endif
