import PDFKit
import SwiftUI
import UniformTypeIdentifiers

// 06 §8 Documents (M-DOCS-01..03): the vault with the carry-aboard four first. Adding works offline (a file job of kind
// document, uploaded by the sync run); metadata edits go through the outbox. Port of Android's DocsScreens.kt.

func documentAnalysisSources(primary: String, selected: [String], available: Set<String>) -> [String] {
    [primary] + selected.filter { $0 != primary && available.contains($0) }.reduce(into: [String]()) { if !$0.contains($1) { $0.append($1) } }
}

let maxDocBytes = 25 * 1024 * 1024

/// A document waiting on this phone (not uploaded yet).
struct HeldDoc: Identifiable {
    let id: String
    let type: String
    let title: String
    let failed: String?
}

@MainActor func heldDocs(_ recs: Recs) -> [HeldDoc] {
    recs.offline.recordFiles.filter { $0.kind == OfflineStore.document && $0.aircraftId == recs.id }
        .map { HeldDoc(id: $0.id, type: $0.meta.type ?? "other", title: $0.meta.title ?? $0.meta.fileName ?? "Document", failed: $0.status == "failed" ? $0.error : nil) }
}

/// The offline copy of a document, when this phone has it.
@MainActor func localDoc(_ recs: Recs, _ d: Rec) -> URL? {
    let url = recs.offline.docURL(d.id, fileName: d.s("file_name"))
    return FileManager.default.fileExists(atPath: url.path(percentEncoded: false)) ? url : nil
}

@MainActor func fetchDoc(_ recs: Recs, _ d: Rec) async throws -> URL {
    let data = try await recs.api.documentFile(d.id)
    let url = recs.offline.docURL(d.id, fileName: d.s("file_name"))
    try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    try data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    return url
}

/// M-DOCS-01 Documents and carry-aboard.
struct DocumentsScreen: View {
    let recs: Recs
    /// The phone pushes Documents from Aircraft; the tablet shows it as its own tab.
    var pushed = true
    @Environment(\.recNav) private var nav
    @State private var query = ""
    @State private var adding: AddStart?
    @State private var removing: Rec?
    @State private var reading = false
    @State private var readError: String?

    struct AddStart: Identifiable { let type: String?; var id: String { type ?? "" } }

    var body: some View {
        let docs = recs.records("document")
        let held = heldDocs(recs)
        Group {
            if pushed {
                RecScreen(section: .docs, title: "Documents", back: "Aircraft") { list(docs, held) } footer: { addButton }
            } else {
                RecLeaf { list(docs, held) } footer: { addButton }
            }
        }
        .sheet(item: $adding) { AddDocSheet(recs: recs, startType: $0.type) }
        .modifier(RemoveDoc(recs: recs, doc: $removing))
        .task(id: "\(recs.online)\(docs.count)") {
            // The carry-aboard four open offline once added (C-DOCS-02): fetch their files while there is signal.
            guard recs.online else { return }
            for d in docs where carryAboard.contains(d.s("type") ?? "") && !d.pending && localDoc(recs, d) == nil { _ = try? await fetchDoc(recs, d) }
        }
    }

    @ViewBuilder private var addButton: some View {
        if recs.canEdit {
            Button { adding = AddStart(type: nil) } label: { Label { Text("Add a document") } icon: { Icon("file-plus-2", size: 18) } }.buttonStyle(.primary)
        }
    }

    @ViewBuilder private func list(_ docs: [Rec], _ held: [HeldDoc]) -> some View {
        if docs.isEmpty && held.isEmpty {
            EmptyLine(text: "Nothing in Documents yet. Add the registration and airworthiness certificate and they travel with you.")
        }
        RecRow("Document inbox", lines: ["Review uploaded logs, invoices and oil reports"], action: { nav.open(.documentInbox) })
        if recs.canEdit && docs.contains(where: { ["form_337", "other"].contains($0.s("type") ?? "") }) {
            Button(reading ? "Queuing documents" : "Read existing Form 337s") { readExisting() }.buttonStyle(.secondary).disabled(reading || !recs.online)
            Note("Looks for Form 337s in Form 337 and Other documents. Uses your AI reading allowance; originals are retained.")
            if let readError { Note(readError, alarm: true) }
        }
        TextBox(label: "Search", text: $query)
        if !held.isEmpty {
            Well {
                Lede(held.count == 1 ? "1 document on this phone. It uploads when you have signal." : "\(held.count) documents on this phone. They upload when you have signal.")
                ForEach(held) { h in Note("\(docTypeName(h.type)) · \(h.title)" + (h.failed.map { " · \($0)" } ?? ""), alarm: h.failed != nil) }
            }
        }
        let latest: (String) -> Rec? = { t in docs.filter { $0.s("type") == t }.max { ($0.s("document_date") ?? $0.s("created_at") ?? "") < ($1.s("document_date") ?? $1.s("created_at") ?? "") } }
        let missing = carryAboard.filter { latest($0) == nil }.count
        GroupHeader(title: "Carry aboard", count: missing == 0 ? "All 4 here" : "\(missing) missing")
        ForEach(carryAboard, id: \.self) { t in
            if let d = latest(t) {
                if matches(d) { DocRow(recs: recs, d: d, remove: { removing = d }) }
            } else {
                RecRow(title: docTypeName(t), lines: ["Not in Documents yet"]) {
                    EmptyView()
                } below: {
                    if recs.canEdit { Button("Add it") { adding = AddStart(type: t) }.buttonStyle(.secondary) }
                }
            }
        }
        let shown = Set(carryAboard.compactMap { latest($0)?.id })
        let rest = docs.filter { !shown.contains($0.id) && matches($0) }.sorted { ($0.s("created_at") ?? "") > ($1.s("created_at") ?? "") }
        GroupHeader(title: "Everything else", count: "\(rest.count)")
        ForEach(rest) { d in DocRow(recs: recs, d: d, remove: { removing = d }) }
        ViewerLine(recs: recs)
    }

    private func readExisting() {
        guard !reading else { return }; reading = true; readError = nil
        Task {
            defer { reading = false }
            do {
                let data = try await recs.api.ownerWrite(aircraftId: recs.id, path: "documents/analyze", fields: [:])
                let answer = try JSONDecoder().decode(Row.self, from: data)
                recs.say("\(Int(answer["queued"]?.number ?? 0)) documents queued · \(Int(answer["remaining"]?.number ?? 0)) remaining. Open a document to review.")
            } catch { readError = error.localizedDescription }
        }
    }

    private func matches(_ d: Rec) -> Bool {
        query.isEmpty || [d.s("title"), docTypeName(d.s("type")), d.s("reference"), d.s("file_name")].compactMap { $0 }.contains { $0.localizedCaseInsensitiveContains(query) }
    }
}

private struct DocRow: View {
    let recs: Recs
    let d: Rec
    let remove: () -> Void
    @Environment(\.recNav) private var nav

    var body: some View {
        let local = localDoc(recs, d)
        let type = docTypeName(d.s("type"))
        let expiry = d.s("expires_on").map { "Expires \(longDate($0))" } ?? (expiringTypes.contains(d.s("type") ?? "") || d.b("track_expiry") ? "No expiry date" : nil)
        let meta = [type != d.s("title") ? type : nil, docMeta(mime: d.s("mime_type"), createdAt: d.s("created_at"))].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
        var menu: [RowAction] = []
        if recs.canEdit { menu.append(RowAction(title: "Remove from Documents", role: .destructive, run: remove)) }
        return RecRow(d.s("title") ?? type,
                      lines: [meta.isEmpty ? nil : meta, d.s("log_entry_id").flatMap { recs.entryLine($0) }.map { "linked to \($0)" }, expiry,
                              local == nil && !recs.online ? "Not on this phone yet" : nil].compactMap { $0 },
                      rec: d, action: { nav.open(.doc(d.id)) }, menu: menu)
    }
}

private struct RemoveDoc: ViewModifier {
    let recs: Recs
    @Binding var doc: Rec?
    var then: () -> Void = {}

    func body(content: Content) -> some View {
        content.confirmationDialog("Remove \(doc?.s("title") ?? docTypeName(doc?.s("type")))?", isPresented: Binding { doc != nil } set: { if !$0 { doc = nil } },
                                   titleVisibility: .visible, presenting: doc) { d in
            Button("Remove from Documents", role: .destructive) {
                recs.delete("document.delete", "document", d.id, "Remove \(d.s("title") ?? "document")", ["documentId": d.id])
                try? FileManager.default.removeItem(at: recs.offline.docURL(d.id, fileName: d.s("file_name")))
                then()
            }
        } message: { _ in Text("The file and its details leave Documents. Linked logbook entries stay.") }
    }
}

// MARK: Viewer (M-DOCS-02)

struct DocViewer: View {
    let recs: Recs
    let id: String
    @State private var file: URL?
    @State private var failed = false
    @State private var details = false
    @State private var analysis = false

    var body: some View {
        if let d = recs.rec("document", id) {
            let isPDF = d.s("mime_type")?.contains("pdf") == true
            RecScreen(section: .docs, title: d.s("title") ?? docTypeName(d.s("type")), back: "Documents") {
                if let file {
                    if isPDF { PDFPages(url: file).frame(minHeight: 520) }
                    else if let image = UIImage(contentsOfFile: file.path(percentEncoded: false)) { Image(uiImage: image).resizable().scaledToFit().accessibilityLabel(d.s("title") ?? "Document") }
                    else { EmptyLine(text: "This file couldn't be opened. Share it to another app to read it.") }
                } else if failed {
                    EmptyLine(text: "This file couldn't be opened. Share it to another app to read it.")
                } else {
                    EmptyLine(text: "This document isn't on this phone yet. It downloads when you have signal.")
                }
            } footer: {
                VStack(spacing: Tokens.Space.s2) {
                Button("Read or review Form 337") { analysis = true }.buttonStyle(.secondary).disabled(d.pending)
                HStack(spacing: Tokens.Space.s2) {
                    if let file { ShareLink(item: file) { Text("Share") }.buttonStyle(.secondary) }
                    else { Button("Share") {}.buttonStyle(.secondary).disabled(true) }
                    Button { if let file { print(file, d.s("title") ?? "Document") } } label: { Label { Text("Print") } icon: { Icon("printer", size: 18) } }
                        .buttonStyle(.secondary).disabled(file == nil || !isPDF)
                    if recs.canEdit { Button("Details") { details = true }.buttonStyle(.secondary) }
                }
                }
            }
            .task(id: "\(id)\(recs.online)") {
                file = localDoc(recs, d)
                guard file == nil, recs.online, !d.pending else { return }
                do { file = try await fetchDoc(recs, d) } catch { failed = true }
            }
            .sheet(isPresented: $details) { DocDetailsSheet(recs: recs, d: d) }
            .sheet(isPresented: $analysis) { DocumentAnalysisSheet(recs: recs, document: d) }
        } else {
            RecScreen(section: .docs, title: "Documents", back: "Documents") { EmptyLine(text: "This record is no longer on this phone.") }
        }
    }

    /// Print a PDF through the system print sheet (M-DOCS-02).
    private func print(_ url: URL, _ name: String) {
        let c = UIPrintInteractionController.shared
        let info = UIPrintInfo(dictionary: nil)
        info.jobName = name
        info.outputType = .general
        c.printInfo = info
        c.printingItem = url
        c.present(animated: true)
    }
}

/// A PDF, paged and pinch-zoomable (PDFKit; 06 §1.7).
struct PDFPages: UIViewRepresentable {
    let url: URL
    var initialPage = 1
    func makeUIView(context: Context) -> PDFView {
        let v = PDFView()
        v.autoScales = true
        v.displayMode = .singlePageContinuous
        v.minScaleFactor = v.scaleFactorForSizeToFit
        v.maxScaleFactor = 5
        v.backgroundColor = UIColor(Tokens.Colors.leaf2)
        v.document = PDFDocument(url: url)
        if let page = v.document?.page(at: max(0, initialPage - 1)) { v.go(to: page) }
        return v
    }
    func updateUIView(_ v: PDFView, context: Context) {
        if v.document?.documentURL != url { v.document = PDFDocument(url: url) }
        let location = "\(url.path())#\(initialPage)"
        if context.coordinator.location != location {
            context.coordinator.location = location
            // PDFKit needs its final viewport before navigating to a cited page.
            DispatchQueue.main.async {
                v.autoScales = true
                if let page = v.document?.page(at: max(0, initialPage - 1)) { v.go(to: page) }
            }
        }
    }
    func makeCoordinator() -> Coordinator { Coordinator() }
    final class Coordinator { var location: String? }
}

/// Details (M-DOCS-02): title, type, date, expiry, reference, linked entry, notes; remove. Works offline.
private struct DocDetailsSheet: View {
    let recs: Recs
    let d: Rec
    @Environment(\.dismiss) private var dismiss
    @Environment(\.recNav) private var nav
    @State private var loaded = false
    @State private var title = ""
    @State private var type = "other"
    @State private var date: String?
    @State private var track = false
    @State private var expires: String?
    @State private var reference = ""
    @State private var entry: String?
    @State private var notes = ""
    @State private var removing: Rec?

    var body: some View {
        RecSheet(title: "Details") {
            TextBox(label: "Title", text: $title)
            ChoiceRow(label: "What is it?", options: docTypes, selection: $type)
            DateRow(label: "Date", date: $date, clearable: true)
            SwitchRow(label: "Track its expiry", on: $track)
            if track { DateRow(label: "Expires", date: $expires, pastOnly: false, clearable: true) }
            TextBox(label: "Reference", text: $reference)
            EntryChoice(recs: recs, label: "Linked entry", selected: $entry, allowNone: "Not linked")
            TextBox(label: "Notes", text: $notes, lines: 2)
            Button("Save", action: save).buttonStyle(.primary).padding(.top, Tokens.Space.s2)
            Button("Remove from Documents") { removing = d }.buttonStyle(.quiet)
        }
        .onAppear {
            guard !loaded else { return }
            loaded = true
            title = d.s("title") ?? ""; type = d.s("type") ?? "other"; date = d.s("document_date"); track = d.b("track_expiry")
            expires = d.s("expires_on"); reference = d.s("reference") ?? ""; entry = d.s("log_entry_id"); notes = d.s("notes") ?? ""
        }
        .modifier(RemoveDoc(recs: recs, doc: $removing, then: { dismiss(); nav.back() }))
    }

    private func save() {
        func t(_ s: String) -> String? { let v = s.trimmingCharacters(in: .whitespacesAndNewlines); return v.isEmpty ? nil : v }
        recs.change("document.update", "document", d.id, "Document details", ["documentId": d.id, "fields": payload([
            "title": t(title), "type": type, "document_date": date, "reference": t(reference), "notes": t(notes),
        ])])
        if track != d.b("track_expiry") || expires != d.s("expires_on") {
            recs.change("document.setExpiry", "document", d.id, "Document expiry", payload(["documentId": d.id, "trackExpiry": track, "expiresOn": expires]))
        }
        if entry != d.s("log_entry_id") {
            recs.change("document.setEntry", "document", d.id, "Attach document", payload(["documentId": d.id, "entryId": entry]))
        }
        dismiss()
    }
}

// MARK: Add a document (M-DOCS-03)

/// A file chosen in the add sheet, read into memory (25 MB each at most).
struct PickedDoc: Identifiable {
    let id = UUID()
    let name: String
    let mime: String
    let bytes: Data
    var tooBig: Bool { bytes.count > maxDocBytes }
    var mb: String { ByteCountFormatter.string(fromByteCount: Int64(bytes.count), countStyle: .file) }
}

/// Pages from the document camera as one PDF.
func pdfData(_ pages: [CGImage]) -> Data? {
    let doc = PDFDocument()
    for (i, cg) in pages.enumerated() { if let p = PDFPage(image: UIImage(cgImage: cg)) { doc.insert(p, at: i) } }
    return doc.pageCount > 0 ? doc.dataRepresentation() : nil
}

struct AddDocSheet: View {
    let recs: Recs
    let startType: String?
    /// From the Add sheet: the document inbox as this sheet's second mode (M6.4), several files to read.
    var inbox: (() -> Void)?
    @Environment(\.dismiss) private var dismiss
    @State private var ready: [PickedDoc] = []
    @State private var type: String = ""
    @State private var name = ""
    @State private var expires: String?
    @State private var error: String?
    @State private var scanning = false
    @State private var importing = false

    var body: some View {
        let ok = ready.filter { !$0.tooBig && !$0.bytes.isEmpty }
        RecSheet(title: "Add a document", dirty: !ready.isEmpty, discardWhat: "document") {
            HStack(spacing: Tokens.Space.s2) {
                SourceTile(icon: "camera", title: "Use the camera", sub: "Finds the page edges") {
                    if SystemScanner.isSupported { scanning = true } else { error = "The document camera isn't available on this device. Choose a file instead." }
                }
                SourceTile(icon: "file-text", title: "Choose a file", sub: "Files or photos") { importing = true }
            }
            .padding(.top, Tokens.Space.s3)
            if !ready.isEmpty {
                GroupHeader(title: "Ready to add")
                ForEach(ready) { p in
                    RecRow(p.name, lines: [p.mb + (p.tooBig ? " · over 25 MB, can't be added" : "")]) {
                        Button { ready.removeAll { $0.id == p.id } } label: { Icon("x").frame(width: 44, height: 44) }
                            .foregroundStyle(Tokens.Colors.ink).accessibilityLabel("Remove \(p.name)")
                    }
                }
            }
            if let inbox { Button("Several to read? Upload them to the document inbox", action: inbox).buttonStyle(.quiet).padding(.top, Tokens.Space.s2) }
            ChoiceRow(label: "What is it?", options: [("", "Choose")] + docTypes, selection: $type)
            TextBox(label: "Name it (optional)", text: $name)
            if expiringTypes.contains(type) { DateRow(label: "Expires", date: $expires, pastOnly: false, clearable: true) }
            if let error { Note(error, alarm: true) }
            Note("PDF or a photo, up to 25 MB each.").padding(.top, Tokens.Space.s2)
            Button("Add to Documents") { add(ok) }.buttonStyle(.primary).padding(.top, Tokens.Space.s3).disabled(ok.isEmpty || type.isEmpty)
        }
        .onAppear { if type.isEmpty { type = startType ?? "" } }
        .fullScreenCover(isPresented: $scanning) {
            SystemScanner { pages in
                scanning = false
                if let pdf = pdfData(pages) { ready.append(PickedDoc(name: "Scan \(todayISO()).pdf", mime: "application/pdf", bytes: pdf)) }
            }
            .ignoresSafeArea()
        }
        .fileImporter(isPresented: $importing, allowedContentTypes: [.pdf, .image], allowsMultipleSelection: true) { result in
            guard case .success(let urls) = result else { return }
            for url in urls {
                let scoped = url.startAccessingSecurityScopedResource()
                defer { if scoped { url.stopAccessingSecurityScopedResource() } }
                let mime = UTType(filenameExtension: url.pathExtension)?.preferredMIMEType ?? (url.pathExtension.lowercased() == "pdf" ? "application/pdf" : "image/jpeg")
                guard let data = try? PhotoDownscale.read(url, limit: PhotoDownscale.maxSourceBytes) else { continue }
                // A photo is shrunk on the phone to the server's caps (owner decision #5).
                ready.append(PickedDoc.forUpload(name: url.lastPathComponent, mime: mime, bytes: data))
            }
        }
    }

    private func add(_ ok: [PickedDoc]) {
        let typed = name.trimmingCharacters(in: .whitespaces)
        for (i, p) in ok.enumerated() {
            let title = typed.isEmpty ? (p.name as NSString).deletingPathExtension : ok.count > 1 ? "\(typed) \(i + 1)" : typed
            let meta = FileMeta(type: type, title: title, fileName: p.name, mimeType: p.mime, trackExpiry: expiringTypes.contains(type), expiresOn: expires)
            do {
                try recs.offline.addRecordFile(kind: OfflineStore.document, aircraftId: recs.id,
                                               url: recs.offline.dir.appending(path: "Outbox/docs/\(newId())"), bytes: p.bytes, meta: meta)
            } catch {
                self.error = "Not saved: that file didn't save on this phone."
                return
            }
        }
        recs.offline.schedule(after: 0)
        recs.say(recs.online ? "Added to Documents." : "Saved on this phone. It uploads when you have signal.")
        dismiss()
    }
}

private struct SourceTile: View {
    let icon: String
    let title: String
    let sub: String
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            VStack(alignment: .leading, spacing: 4) {
                Icon(icon, size: 22)
                Text(title).dFont(.bodyStrong)
                Note(sub)
            }
            .foregroundStyle(Tokens.Colors.ink)
            .frame(maxWidth: .infinity, minHeight: 96, alignment: .topLeading)
            .padding(Tokens.Space.s3)
            .overlay(RoundedRectangle(cornerRadius: Tokens.Radius.m).strokeBorder(Tokens.Colors.controlBorder, lineWidth: 1))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

struct DocumentAnalysisAnswer: Decodable {
    let analysis: Row?
    let canEdit: Bool
    let events: [Row]?
    let entries: [Row]?
    let components: [Row]?
}

let documentEventKinds = [("alteration", "Major alteration"), ("repair", "Major repair"), ("equipment_install", "Equipment installation / replacement"), ("equipment_remove", "Equipment removal"), ("reference", "Reference")]

func documentFindingEvent(_ finding: Row, result: Row, documentId: String) -> Row {
    let id = finding["id"]?.text ?? ""
    if let canonical = result.ownerRows("findings").first(where: { $0["id"]?.text == id }) { return canonical }
    let kind = ["installation": "equipment_install", "replacement": "equipment_install", "removal": "equipment_remove", "major_repair": "repair", "major_alteration": "alteration"][finding["kind"]?.text ?? ""] ?? "reference"
    let sources = result.ownerRows("source_pages")
    let citations: [AnyJSON] = finding.ownerRows("evidence").compactMap { evidence in
        guard let number = evidence["page"]?.number, number >= 1, number < Double(Int.max) else { return nil }
        let index = Int(number) - 1
        let source = sources.indices.contains(index) ? sources[index] : [:]
        return .object(["document_id": source["document_id"] ?? .string(documentId), "page": source["page"] ?? .number(number), "quote": evidence["quote"] ?? .string("")])
    }
    return ["id": .string(id), "kind": .string(kind), "event_date": finding["date"] ?? .null,
            "title": finding["name"] ?? .string("Document finding"), "description": finding["name"] ?? .string("Document finding"), "citations": .array(citations)]
}

struct DocumentAnalysisSheet: View {
    let recs: Recs
    let document: Rec
    @Environment(\.recNav) private var nav
    @Environment(\.dismiss) private var dismiss
    @State private var answer: DocumentAnalysisAnswer?
    @State private var busy = false
    @State private var error: String?
    @State private var selected: Row?
    @State private var event: Row = [:]
    @State private var extra: Set<String> = []
    @State private var sourcesLoaded = false
    @State private var source: DocumentSource?
    @State private var updateEquipment = false
    @State private var componentId = ""
    @State private var componentAction = ""
    @State private var componentFields: Row = [:]
    @State private var draftRevision: Int?
    @State private var draftComponents: [Row] = []

    private var analysis: Row { answer?.analysis ?? [:] }
    private var result: Row { analysis.ownerObject("result") }
    private var state: String { analysis["state"]?.text ?? "unread" }
    private var canEdit: Bool { recs.canEdit && answer?.canEdit == true }
    private var working: Bool { ["queued", "reading", "running", "processing"].contains(state) }
    private var revision: Int? { analysis["revision"]?.number.flatMap(Int.init(exactly:)) }

    var body: some View {
        RecSheet(title: "Read Form 337", dirty: selected != nil, discardWhat: "review") {
            Text(document.s("title") ?? "Document").dFont(.heading).padding(.top, Tokens.Space.s3)
            Note("Original retained. Accepted findings become historical evidence, not a maintenance sign-off or proof of current equipment.")
            if !recs.online { Note("Connect to read or review. Your open review stays here until you save or close it.") }
            if let error { Note(error, alarm: true) }
            if let failure = analysis["error"]?.text { Note(failure, alarm: true) }
            Note("Reading: \(state.replacingOccurrences(of: "_", with: " "))")
            if busy || working { ProgressView("Reading document").padding(.vertical, Tokens.Space.s3) }
            if let finding = selected {
                editor(finding)
            } else {
                controls
                forms
                if canEdit && !result.ownerRows("forms").isEmpty {
                    Button("Open Equipment to review current installation") { dismiss(); nav.open(.equipment) }.buttonStyle(.quiet).disabled(busy)
                }
                if let events = answer?.events, !events.isEmpty {
                    GroupHeader(title: "Accepted history", count: "\(events.count)")
                    ForEach(Array(events.enumerated()), id: \.offset) { _, item in
                        RecRow(item["title"]?.text ?? "Historical finding", lines: [item["event_date"]?.text.map(longDate) ?? "Date unknown", "Historical evidence"])
                    }
                }
            }
            Button("Refresh reading status") { Task { await load() } }.buttonStyle(.quiet).disabled(!recs.online || busy)
        }
        .task(id: recs.online) {
            guard recs.online else { return }
            await load()
        }
        .task(id: state) {
            guard recs.online, working else { return }
            // Poll only this visible review, with a bounded lifetime; the server job survives closing it.
            for _ in 0..<40 {
                guard working, !Task.isCancelled else { return }
                do { try await Task.sleep(for: .seconds(3)) } catch { return }
                await load()
            }
        }
        .sheet(item: $source) { DocumentSourceSheet(recs: recs, source: $0) }
    }

    @ViewBuilder private var controls: some View {
        if canEdit {
            if !working {
                DisclosureGroup("Include continuation files") {
                    ForEach(recs.records("document").filter { $0.id != document.id && !$0.pending }) { item in
                        Toggle(item.s("title") ?? item.s("file_name") ?? "Document", isOn: Binding(get: { extra.contains(item.id) }, set: { if $0 { extra.insert(item.id) } else { extra.remove(item.id) } }))
                            .padding(.vertical, Tokens.Space.s2)
                    }
                }.padding(.vertical, Tokens.Space.s3)
                Button(state == "unread" ? "Read document" : state == "failed" ? "Retry reading" : "Read again") {
                    Task { await start(state == "unread" ? "start" : state == "failed" ? "retry" : "reread") }
                }.buttonStyle(.secondary).disabled(!recs.online || busy)
                Note("Uses your AI reading allowance. Review each finding against its source before accepting it.")
            } else {
                Button("Cancel reading") { Task { await start("cancel") } }.buttonStyle(.quiet).disabled(!recs.online || busy)
            }
        }
    }

    @ViewBuilder private var forms: some View {
        ForEach(Array(result.ownerRows("forms").enumerated()), id: \.offset) { index, form in
            GroupHeader(title: "Form 337 · \(index + 1)")
            Text(form["summary"]?.text ?? "Review against original").dFont(.body).foregroundStyle(Tokens.Colors.ink)
            Note([form["tail_number"]?.text, form["aircraft_serial"]?.text.map { "Serial \($0)" }, form["unit"]?.text].compactMap { $0 }.joined(separator: " · "))
            if case .array(let pages)? = form["pages"] { Note("Source pages: " + pages.compactMap(\.text).joined(separator: ", ")) }
            Note("Return-to-service decision: \(form["approval_status"]?.text ?? "unknown")", alarm: form["approval_status"]?.text == "rejected")
            if form["amended"]?.flag == true { Note("Amended form" + (form["amends_date"]?.text.map { " · replaces form dated \(longDate($0))" } ?? ""), alarm: true) }
            Note("Work completed: \(form["completion_date"]?.text.map(longDate) ?? "unknown") · Return to service: \(form["approval_date"]?.text.map(longDate) ?? "unknown")")
            ForEach(Array(form.ownerRows("findings").enumerated()), id: \.offset) { _, finding in
                let findingId = finding["id"]?.text ?? ""
                let review = analysis.ownerObject("reviewed_findings").ownerObject(findingId)
                let event = documentFindingEvent(finding, result: result, documentId: document.id)
                Note([finding["make"]?.text, finding["model"]?.text, finding["part_number"]?.text.map { "P/N \($0)" }, finding["serial_number"]?.text.map { "S/N \($0)" }].compactMap { $0 }.joined(separator: " · "))
                if case .array(let refs)? = finding["references"] { Note(refs.compactMap(\.text).joined(separator: " · ")) }
                RecRow(event["title"]?.text ?? "Finding", lines: [event["kind"]?.text?.replacingOccurrences(of: "_", with: " ") ?? "Reference", review["decision"]?.text ?? "Needs review"]) {
                    if canEdit && review.isEmpty {
                        Button("Review finding") { begin(finding, event: event) }.buttonStyle(.secondary).disabled(busy)
                    }
                }
                ForEach(Array(event.ownerRows("citations").enumerated()), id: \.offset) { _, citation in
                    Button("Open source · page \(Int(citation["page"]?.number ?? 1))") { source = DocumentSource(id: citation["document_id"]?.text ?? document.id, page: Int(citation["page"]?.number ?? 1)) }.buttonStyle(.quiet)
                    if let quote = citation["quote"]?.text { Note(quote) }
                }
            }
            warnings(form)
        }
        warnings(result)
        if state == "ready" && result.ownerRows("forms").isEmpty { EmptyLine(text: "No Form 337 was identified. Your original remains in Documents.") }
    }

    @ViewBuilder private func warnings(_ row: Row) -> some View {
        if case .array(let values)? = row["warnings"] {
            ForEach(Array(values.enumerated()), id: \.offset) { _, value in if let text = value.text { Note(text, alarm: true) } }
        }
    }

    @ViewBuilder private func editor(_ finding: Row) -> some View {
        GroupHeader(title: "Review historical finding")
        ChoiceRow(label: "What happened?", options: documentEventKinds, selection: text("kind"))
        TextBox(label: "Title", text: text("title"))
        TextBox(label: "Work date (YYYY-MM-DD, blank if unknown)", text: text("event_date"))
        TextBox(label: "Description", text: text("description"), lines: 4)
        ChoiceRow(label: "Matching logbook entry", options: [("", "Not linked")] + (answer?.entries ?? []).map { ($0["id"]?.text ?? "", [$0["entry_date"]?.text, $0["title"]?.text].compactMap { $0 }.joined(separator: " · ")) }, selection: text("log_entry_id"))
        if canEdit && event["kind"]?.text != "reference" {
            SwitchRow(label: "Also update equipment", on: $updateEquipment)
            if updateEquipment {
                Note("Only choose this if the event should change the equipment record today. Older work can conflict with newer installations; leave this off to save history alone.")
                ChoiceRow(label: "Equipment action", options: [("", "Choose"), ("install", "Install / reinstall"), ("remove", "Remove")], selection: $componentAction)
                ChoiceRow(label: "Equipment", options: [("", "Choose")] + (componentAction == "install" ? [("new", "New component")] : []) + draftComponents.map { ($0["id"]?.text ?? "", documentComponentLabel($0)) }, selection: $componentId)
                if componentId == "new" {
                    ChoiceRow(label: "Component kind", options: [("", "Choose"), ("engine", "Complete engine"), ("propeller", "Propeller"), ("accessory", "Accessory (pump, magneto, etc.)"), ("equipment", "Equipment")], selection: componentText("component_kind"))
                    ChoiceRow(label: "Aircraft system", options: [("", "Choose"), ("airframe", "Airframe"), ("engine", "Engine"), ("prop", "Propeller"), ("avionics", "Avionics"), ("other", "Other")], selection: componentText("category"))
                    TextBox(label: "Equipment name", text: componentText("name"))
                    TextBox(label: "Manufacturer", text: componentText("make"))
                    TextBox(label: "Model", text: componentText("model"))
                    TextBox(label: "Part number", text: componentText("part_number"))
                    TextBox(label: "Serial number", text: componentText("serial_number"))
                }
                if event["event_date"]?.text == nil { Note("An equipment update needs a known work date.", alarm: true) }
            }
        }
        ForEach(Array(event.ownerRows("citations").enumerated()), id: \.offset) { _, citation in
            Button("Open source · page \(Int(citation["page"]?.number ?? 1))") { source = DocumentSource(id: citation["document_id"]?.text ?? document.id, page: Int(citation["page"]?.number ?? 1)) }.buttonStyle(.quiet)
            if let quote = citation["quote"]?.text { Note(quote) }
        }
        Note(updateEquipment && event["kind"]?.text != "reference"
             ? "Accepting also updates the selected equipment. Removal retires its linked AD tracking. Check the work date and current installation carefully."
             : "Accepting records this historical event only. Current equipment and maintenance compliance stay unchanged.")
        Button("Accept historical finding") { Task { await review(finding, decision: "accept") } }.buttonStyle(.primary).disabled(!recs.online || busy || event["title"]?.text == nil || (updateEquipment && event["kind"]?.text != "reference" && componentEffect == nil))
        Button("Dismiss finding") { Task { await review(finding, decision: "dismiss") } }.buttonStyle(.secondary).disabled(!recs.online || busy)
        Button("Back to findings") { selected = nil }.buttonStyle(.quiet).disabled(busy)
    }

    private func begin(_ finding: Row, event: Row) {
        self.event = event; selected = finding; draftRevision = revision; draftComponents = answer?.components ?? []; updateEquipment = false; componentId = ""
        componentAction = event["kind"]?.text == "equipment_install" ? "install" : event["kind"]?.text == "equipment_remove" ? "remove" : ""
        componentFields = finding.filter { ["name", "make", "model", "part_number", "serial_number"].contains($0.key) }
    }
    private var componentEffect: Row? {
        guard event["kind"]?.text != "reference", event["event_date"]?.text != nil, ["install", "remove"].contains(componentAction) else { return nil }
        return documentComponentEffect(componentId: componentId, action: componentAction, fields: componentFields, components: draftComponents)
    }
    private func componentText(_ key: String) -> Binding<String> {
        Binding(get: { componentFields[key]?.text ?? "" }, set: { componentFields[key] = $0.isEmpty ? .null : .string($0) })
    }
    private func text(_ key: String) -> Binding<String> {
        Binding(get: { event[key]?.text ?? "" }, set: { value in
            if key == "kind", event[key]?.text != value {
                updateEquipment = false; componentId = ""
                componentAction = value == "equipment_install" ? "install" : value == "equipment_remove" ? "remove" : ""
            }
            event[key] = value.isEmpty ? .null : .string(value)
        })
    }
    private var availableSources: Set<String> { Set(recs.records("document").filter { !$0.pending }.map(\.id)) }
    private func load() async {
        do {
            let loaded = try await recs.api.documentAnalysis(document.id)
            if !sourcesLoaded {
                if case .array(let ids)? = loaded.analysis?["source_document_ids"] { extra = Set(ids.compactMap(\.text).filter { $0 != document.id && availableSources.contains($0) }) }
                sourcesLoaded = true
            }
            answer = loaded
        }
        catch is CancellationError { return }
        catch { self.error = error.localizedDescription }
    }
    private func start(_ action: String) async {
        guard !busy else { return }; busy = true; error = nil
        defer { busy = false }
        do { try await recs.api.readDocument(document.id, action: action, revision: revision, documents: documentAnalysisSources(primary: document.id, selected: extra.sorted(), available: availableSources)); await load() }
        catch { self.error = error.localizedDescription }
    }
    private func review(_ finding: Row, decision: String) async {
        guard !busy, let revision = draftRevision else { return }; busy = true; error = nil
        defer { busy = false }
        do {
            var review: Row = ["finding_id": finding["id"] ?? .string(""), "decision": .string(decision), "event": .object(event.filter { ["kind", "event_date", "title", "description", "citations", "log_entry_id"].contains($0.key) })]
            if decision == "accept", updateEquipment, let effect = componentEffect { review["component_effect"] = .object(effect) }
            try await recs.api.reviewDocument(document.id, revision: revision, review: review)
            selected = nil
            await load()
            await recs.offline.sync()
        } catch { self.error = error.localizedDescription }
    }
}

func documentComponentLabel(_ component: Row) -> String {
    let identifiers = [component["part_number"]?.text.map { "P/N \($0)" }, component["serial_number"]?.text.map { "S/N \($0)" }].compactMap { $0 }
    return ([component["name"]?.text ?? "Component"] + (identifiers.isEmpty ? [component["install_date"]?.text.map(longDate)].compactMap { $0 } : identifiers)).joined(separator: " · ")
}

func documentComponentEffect(componentId: String, action: String, fields: Row, components: [Row]) -> Row? {
    guard ["install", "remove"].contains(action) else { return nil }
    if componentId == "new" {
        guard action == "install", fields["name"]?.text != nil, ["engine", "propeller", "accessory", "equipment"].contains(fields["component_kind"]?.text ?? ""), ["airframe", "engine", "prop", "avionics", "other"].contains(fields["category"]?.text ?? "") else { return nil }
        return fields.merging(["action": .string(action)]) { _, value in value }
    }
    guard let component = components.first(where: { $0["id"]?.text == componentId }), let version = component["updated_at"]?.text else { return nil }
    return ["action": .string(action), "component_id": .string(componentId), "expected_updated_at": .string(version)]
}

func documentEventSource(_ event: Row) -> String? {
    event["source_document_id"]?.text ?? event.ownerRows("citations").compactMap { $0["document_id"]?.text }.first
}

private struct DocumentSource: Identifiable { let id: String; let page: Int }

private struct DocumentSourceSheet: View {
    let recs: Recs
    let source: DocumentSource
    @State private var file: URL?
    @State private var error: String?
    var body: some View {
        RecSheet(title: "Source · page \(source.page)") {
            if let file {
                if file.pathExtension.lowercased() == "pdf" { PDFPages(url: file, initialPage: source.page).frame(height: 560) }
                else if let image = UIImage(contentsOfFile: file.path(percentEncoded: false)) { Image(uiImage: image).resizable().scaledToFit().accessibilityLabel("Source document") }
            } else if let error { Note(error, alarm: true) } else { ProgressView("Opening original") }
        }.task {
            guard let document = recs.rec("document", source.id) else { error = "This source document is no longer available."; return }
            do { if let local = localDoc(recs, document) { file = local } else { file = try await fetchDoc(recs, document) } }
            catch { self.error = error.localizedDescription }
        }
    }
}
