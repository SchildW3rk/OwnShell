import OwnShellKit
import OwnShellSSH
import SwiftUI

/// Complete an explicit draft. Never read or record keystrokes from the terminal.
struct TerminalSuggestions: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let item: TeamProtocol.Item
    let session: TerminalSession
    @State private var draft = ""
    @State private var actions: [QuickAction] = []
    @State private var favorites: [FileFavorite] = []
    @State private var entries: [RemoteEntry] = []
    @State private var loaded: String?
    @State private var loading: Task<Void, Never>?
    @State private var failure: LocalizedStringResource?
    @FocusState private var focused: Bool

    private var fragment: String {
        guard let space = draft.lastIndex(where: \.isWhitespace) else { return draft }
        return String(draft[draft.index(after: space)...])
    }
    private var folder: String {
        guard let slash = fragment.lastIndex(of: "/") else { return "." }
        return String(fragment[...slash])
    }
    private var current: Bool { !model.locked && model.items.contains(item) && session.state == .connected }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    TextField("suggest.prompt", text: $draft, axis: .vertical)
                        .focused($focused).font(.body.monospaced()).autocorrectionDisabled().textInputAutocapitalization(.never)
                        .padding(14).background(Shell.panel, in: .rect(cornerRadius: 10)).accessibilityIdentifier("suggestDraft")
                    Text("suggest.hint").font(.footnote).foregroundStyle(Shell.muted).padding(.top, 10)
                    if let failure { Text(failure).font(.footnote).foregroundStyle(Shell.warning).padding(.top, 10) }
                    let matches = actions.filter { safe($0.command) && (draft.isEmpty || $0.command.localizedCaseInsensitiveContains(draft) || $0.name.localizedCaseInsensitiveContains(draft)) }
                    if !matches.isEmpty {
                        Text("quick.title").shellSection()
                        ForEach(matches) { action in
                            Button { draft = action.command } label: {
                                VStack(alignment: .leading, spacing: 4) {
                                    Text(verbatim: action.name).font(.headline)
                                    Text(verbatim: action.command).font(.footnote.monospaced()).foregroundStyle(Shell.muted)
                                }.padding(.vertical, 8).shellRow()
                            }.buttonStyle(.plain)
                        }
                    }
                    Text("suggest.paths").shellSection()
                    ForEach(favorites.filter { fragment.isEmpty || $0.path.localizedCaseInsensitiveContains(fragment) }, id: \.path) { favorite in
                        pathButton(favorite.path, icon: "star")
                    }
                    Button {
                        focused = false
                        loading = Task { await load(folder) }
                    } label: {
                        HStack {
                            if loading != nil { ProgressView() }
                            else { Image(systemName: "folder.badge.plus") }
                            if folder == "." { Text("suggest.home") }
                            else { Text("suggest.list \(folder)") }
                        }.frame(minHeight: 48)
                    }.disabled(!current || loading != nil || !safe(draft)).accessibilityIdentifier("loadPaths")
                    if loaded == folder {
                        let prefix = fragment.split(separator: "/", omittingEmptySubsequences: false).last ?? ""
                        let matches = entries.filter { prefix.isEmpty || $0.name.lowercased().hasPrefix(prefix.lowercased()) }
                        if matches.isEmpty { Text("suggest.empty").font(.footnote).foregroundStyle(Shell.muted) }
                        ForEach(matches.prefix(40)) { entry in
                            pathButton(entry.path, icon: entry.isDirectory ? "folder" : "doc")
                        }
                    }
                }.padding(.horizontal, 21).padding(.top, 14)
            }
            .scrollDismissesKeyboard(.interactively)
            .safeAreaInset(edge: .bottom) {
                Button("suggest.insert", systemImage: "arrow.turn.down.left") {
                    guard current, safe(draft) else { return }
                    session.type(draft)
                    dismiss()
                }
                .buttonStyle(ShellAction()).disabled(!current || draft.isEmpty || !safe(draft)).padding(16)
                .accessibilityIdentifier("insertSuggestion")
            }
            .shellPage().shellTitle(String(localized: "suggest.title"), subtitle: item.title)
            .toolbar { Button("common.cancel") { dismiss() } }
            .onAppear {
                focused = true
                do {
                    actions = try QuickAction.load(for: item)
                    favorites = try LocalRecord<[FileFavorite]>("paths", host: item).load() ?? []
                } catch { failure = "record.error" }
            }
            .onDisappear { loading?.cancel() }
        }
    }

    private func safe(_ text: String) -> Bool {
        text.rangeOfCharacter(from: .controlCharacters.union(.newlines)) == nil
    }

    @ViewBuilder private func pathButton(_ path: String, icon: String) -> some View {
        if safe(path) {
            Button {
                let quoted = "'" + path.replacingOccurrences(of: "'", with: "'\\''") + "'"
                draft = String(draft.dropLast(fragment.count)) + quoted
            } label: {
                Label { Text(verbatim: path).font(.footnote.monospaced()) }
                    icon: { Image(systemName: icon).foregroundStyle(Shell.accent) }
                    .shellRow(height: 50)
            }.buttonStyle(.plain)
        }
    }

    private func load(_ folder: String) async {
        defer { loading = nil }
        guard current, !Task.isCancelled else { return }
        failure = nil
        loaded = nil
        do {
            let connection = try await HostConnection.open(item, items: model.items)
            defer { Task { await connection.close() } }
            guard current, !Task.isCancelled else { return }
            entries = try await withTaskCancellationHandler {
                let files = try await RemoteFiles.open(connection)
                try Task.checkCancellation()
                return try await files.list(folder)
            } onCancel: { Task { await connection.close() } }
            loaded = folder
        } catch { if !Task.isCancelled { failure = "suggest.failed" } }
    }
}
