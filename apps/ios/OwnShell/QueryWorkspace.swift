import OwnShellKit
import OwnShellSSH
import SwiftUI

struct QuerySource {
    let host: TeamProtocol.Item
    let database: DatabaseCLI
    let login: ContainerLogin
    let target: ContainerLogin.Target?

    var request: DatabaseCLI {
        var request = database
        request.field = ""
        request.value = ""
        request.page = 0
        return request
    }

    func read(_ query: MongoQuery?, on connection: SSHConnection) async throws -> [String] {
        var request = self.request
        request.mongoQuery = query
        if query == nil { request.table = "" }
        return try await login.read(request, target: target, on: connection)
    }
}

struct QueryWorkspace<Draft: Codable & Equatable, Content: View>: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let source: QuerySource
    let initial: Draft
    @Binding var draft: Draft
    let canRun: Bool
    let read: (Draft, SSHConnection) async throws -> [String]
    var didLoad: () -> Void = {}
    var didRead: ([String]) -> Void = { _ in }
    @ViewBuilder let content: () -> Content
    @State private var library = false
    @State private var entry: SavedQuery<Draft>?
    @State private var showResults = false
    @State private var results: [String] = []
    @State private var task: Task<Void, Never>?
    @State private var error: Error?

    var body: some View {
        Group {
            if let error, error is HostKeyProblem || error is TerminalProblem || error is SSHFailure {
                ConnectionErrorView(error: error, item: source.host, retry: run)
            } else {
                editor
            }
        }
        .shellPage().shellTitle(String(localized: "mq.title"), subtitle: source.host.title + " · " + source.database.engine.rawValue)
        .toolbar {
            if task != nil {
                Button("common.cancel") { task?.cancel() }
            } else {
                Button("mq.library", systemImage: entry == nil ? "bookmark" : "bookmark.fill") {
                    library = true
                }.accessibilityIdentifier("mqLibrary")
            }
        }
        .sheet(isPresented: $library) {
            QueryLibrary(source: source, draft: draft, dirty: draft != (entry?.query ?? initial), entry: $entry) { loaded in
                draft = loaded
                didLoad()
            }
        }
        .navigationDestination(isPresented: $showResults) {
            List {
                if results.isEmpty { Text("db.empty").foregroundStyle(Shell.muted) }
                ForEach(results.indices, id: \.self) { i in
                    DatabaseResultRow(text: results[i], engine: source.database.engine, index: i)
                        .listRowBackground(Shell.panel)
                }
            }.shellForm().shellTitle(String(localized: "mq.results") + " · \(results.count)", subtitle: source.database.table)
        }
        .onChange(of: draft) { error = nil; results = [] }
        .onChange(of: model.items.contains(source.host)) { if !model.items.contains(source.host) { dismiss() } }
        .onDisappear { task?.cancel() }
    }

    private var editor: some View {
        ScrollViewReader { reader in
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    HStack {
                        Image(systemName: "cylinder").foregroundStyle(Shell.accent)
                        Text(verbatim: source.database.database + " / " + source.database.table)
                            .font(.subheadline.monospaced()).lineLimit(2).truncationMode(.middle)
                        Spacer()
                        Label("mq.read", systemImage: "lock").font(.caption).foregroundStyle(Shell.muted)
                            .fixedSize(horizontal: true, vertical: false)
                    }
                    if let entry {
                        Text(verbatim: entry.name + (entry.query == draft ? "" : " •"))
                            .font(.headline).lineLimit(2)
                    }
                    content()
                    if let error {
                        Text((error as? DatabaseCLI.Failure)?.message ?? "db.failed").foregroundStyle(Shell.warning).id("builderError")
                    }
                }.padding(18).disabled(task != nil)
            }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                Button(action: run) {
                    if task != nil { ProgressView() } else { Label("mq.run", systemImage: "play.fill") }
                }.buttonStyle(ShellAction()).disabled(!canRun || task != nil).accessibilityIdentifier("mqRun")
                    .padding(.horizontal, 18).padding(.vertical, 8).background(Shell.canvas)
            }
            .onChange(of: error != nil) { if error != nil { reader.scrollTo("builderError") } }
        }
    }

    private func run() {
        guard task == nil, !model.locked, model.items.contains(source.host), canRun else { return }
        error = nil
        task = Task { [draft] in
            defer { task = nil }
            do {
                let rows = try await HostConnection.withConnection(to: source.host, items: model.items) { connection in
                    try await read(draft, connection)
                }
                guard !Task.isCancelled, !model.locked, self.draft == draft, model.items.contains(source.host) else { return }
                didRead(rows)
                results = rows
                showResults = true
            } catch { if !Task.isCancelled { self.error = error } }
        }
    }
}

struct QueryInput: View {
    let label: LocalizedStringResource
    @Binding var text: String
    let identifier: String

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(label).font(.caption).foregroundStyle(Shell.muted)
            TextField(String(localized: label), text: $text, prompt: Text(verbatim: "–"))
                .font(.body.monospaced()).accessibilityIdentifier(identifier)
        }
    }
}
