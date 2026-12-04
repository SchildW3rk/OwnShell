import OwnShellKit
import OwnShellSSH
import SwiftUI
import UniformTypeIdentifiers

/// Files on a team host over SFTP: browse folders, open and edit text files.
struct FilesScreen: View {
    @Environment(AppModel.self) private var model
    let item: TeamProtocol.Item
    @State private var open = OpenConnection<RemoteFiles> { await $0.close() }
    @State private var home: String?
    @State private var error: Error?

    var body: some View {
        Group {
            if let files = open.value, let home {
                FolderView(files: files, path: home)
            } else if error != nil {
                ConnectionErrorView(error: error, item: item, retry: { Task { await connect() } })
            } else {
                ProgressView("terminal.connecting")
            }
        }
        .task { if open.value == nil { await connect() } }
    }

    private func connect() async {
        error = nil
        do {
            let opened = try await RemoteFiles.open(HostConnection.open(item, items: model.items))
            home = try await opened.home()
            open.value = opened
        } catch {
            self.error = error
        }
    }
}

struct FolderView: View {
    enum NewKind { case folder, file }

    let files: RemoteFiles
    let path: String
    @State private var entries: [RemoteEntry]?
    @State private var error: String?
    @State private var showHidden = false
    @State private var creating: NewKind?
    @State private var newName = ""
    @State private var pendingDelete: RemoteEntry?
    @State private var importing = false
    @State private var pendingUpload: [URL] = []
    @State private var uploading: (name: String, sent: UInt64, total: UInt64)?

    private var visible: [RemoteEntry] { (entries ?? []).filter { showHidden || !$0.name.hasPrefix(".") } }

    var body: some View {
        List {
            if let error {
                Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(.orange)
            }
            if path != "/" {
                NavigationLink { FolderView(files: files, path: RemoteFiles.parent(path)) } label: {
                    Label("files.up", systemImage: "arrow.turn.left.up")
                }
            }
            ForEach(visible) { entry in
                NavigationLink {
                    if entry.isDirectory { FolderView(files: files, path: entry.path) } else { FileEditor(files: files, path: entry.path) }
                } label: {
                    Label {
                        VStack(alignment: .leading) {
                            Text(entry.name)
                            if let detail = detail(entry) { Text(detail).font(.caption).foregroundStyle(.secondary) }
                        }
                    } icon: { Image(systemName: entry.isDirectory ? "folder" : "doc.text") }
                }
                .swipeActions(edge: .trailing) {
                    Button("files.delete", role: .destructive) { pendingDelete = entry }
                }
                .contextMenu {
                    Button("files.delete", systemImage: "trash", role: .destructive) { pendingDelete = entry }
                }
            }
            if entries != nil && visible.isEmpty { Text("files.empty").foregroundStyle(.secondary) }
        }
        .overlay { if entries == nil && error == nil { ProgressView() } }
        .navigationTitle(path == "/" ? "/" : (path as NSString).lastPathComponent)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    Button("files.newFolder", systemImage: "folder.badge.plus") { newName = ""; creating = .folder }
                    Button("files.newFile", systemImage: "doc.badge.plus") { newName = ""; creating = .file }
                    Button("files.upload", systemImage: "square.and.arrow.up") { importing = true }
                    Divider()
                    Toggle("files.showHidden", isOn: $showHidden)
                    Text(path)
                } label: { Image(systemName: "ellipsis.circle") }
                    .accessibilityIdentifier("folderMenu")
                    .disabled(uploading != nil)
            }
        }
        .safeAreaInset(edge: .bottom) {
            if let uploading {
                VStack(alignment: .leading, spacing: 4) {
                    Text("files.uploading \(uploading.name)").font(.footnote)
                    ProgressView(value: Double(uploading.sent), total: Double(max(uploading.total, 1)))
                }
                .padding(10).background(.bar)
            }
        }
        .alert(creating == .folder ? "files.newFolder" : "files.newFile", isPresented: Binding(get: { creating != nil }, set: { if !$0 { creating = nil } })) {
            TextField("files.name", text: $newName)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
            Button("common.cancel", role: .cancel) {}
            Button("files.create") { let kind = creating; Task { await create(kind) } }
        }
        .confirmationDialog("files.deleteTitle", isPresented: Binding(get: { pendingDelete != nil }, set: { if !$0 { pendingDelete = nil } }), titleVisibility: .visible, presenting: pendingDelete) { entry in
            Button("files.delete", role: .destructive) { Task { await delete(entry) } }
        } message: { entry in
            Text(entry.isDirectory && !entry.isLink ? "files.deleteFolderMessage \(entry.name)" : "files.deleteMessage \(entry.name)")
        }
        .fileImporter(isPresented: $importing, allowedContentTypes: [.item], allowsMultipleSelection: true) { result in
            guard case .success(let urls) = result, !urls.isEmpty else { return }
            let existing = Set((entries ?? []).map(\.name))
            if urls.contains(where: { existing.contains($0.lastPathComponent) }) { pendingUpload = urls } else { Task { await upload(urls) } }
        }
        .confirmationDialog("files.replaceTitle", isPresented: Binding(get: { !pendingUpload.isEmpty }, set: { if !$0 { pendingUpload = [] } }), titleVisibility: .visible) {
            Button("files.replace", role: .destructive) { let urls = pendingUpload; Task { await upload(urls) } }
        } message: {
            Text("files.replaceMessage")
        }
        .refreshable { await load() }
        .task { if entries == nil { await load() } }
    }

    private func create(_ kind: NewKind?) async {
        let name = newName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let kind, !name.isEmpty, !name.contains("/"), name != ".", name != ".." else { error = String(localized: "files.badName"); return }
        do {
            let target = RemoteFiles.join(path, name)
            if kind == .folder { try await files.createFolder(target) } else { try await files.createFile(target) }
            error = nil
        } catch {
            self.error = String(localized: "files.createFailed")
        }
        await load()
    }

    private func delete(_ entry: RemoteEntry) async {
        do {
            try await files.delete(entry)
            error = nil
        } catch {
            self.error = String(localized: "files.deleteFailed")
        }
        await load()
    }

    private func upload(_ urls: [URL]) async {
        pendingUpload = []
        for url in urls {
            // Files from the document picker are outside the app's sandbox.
            let scoped = url.startAccessingSecurityScopedResource()
            defer { if scoped { url.stopAccessingSecurityScopedResource() } }
            let total = UInt64((try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0)
            uploading = (url.lastPathComponent, 0, total)
            do {
                try await files.upload(url, to: RemoteFiles.join(path, url.lastPathComponent)) { sent in
                    Task { @MainActor in uploading?.sent = sent }
                }
                error = nil
            } catch {
                self.error = String(localized: "files.uploadFailed \(url.lastPathComponent)")
            }
        }
        uploading = nil
        await load()
    }

    private func detail(_ entry: RemoteEntry) -> String? {
        var parts: [String] = []
        if !entry.isDirectory, let size = entry.size { parts.append(ByteCountFormatter.string(fromByteCount: Int64(size), countStyle: .file)) }
        if let date = entry.modified { parts.append(date.formatted(date: .abbreviated, time: .shortened)) }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    private func load() async {
        do {
            entries = try await files.list(path)
            error = nil
        } catch {
            self.error = String(localized: "files.cannotOpen")
            if entries == nil { entries = [] }
        }
    }
}

struct FileEditor: View {
    let files: RemoteFiles
    let path: String
    @State private var original: RemoteText?
    @State private var text = ""
    @State private var problem: LocalizedStringResource?
    @State private var saving = false
    @State private var conflict = false
    @State private var saved = false
    @FocusState private var focused: Bool

    private var changed: Bool { original.map { $0.text != text } ?? false }

    var body: some View {
        Group {
            if original != nil {
                TextEditor(text: $text)
                    .font(.system(.footnote, design: .monospaced))
                    .autocorrectionDisabled()
                    .textInputAutocapitalization(.never)
                    .focused($focused)
                    .accessibilityIdentifier("fileText")
            } else if let problem {
                ContentUnavailableView("files.cannotOpen", systemImage: "doc.questionmark", description: Text(problem))
            } else {
                ProgressView()
            }
        }
        .navigationTitle((path as NSString).lastPathComponent)
        .navigationBarTitleDisplayMode(.inline)
        .navigationBarBackButtonHidden(changed)
        .toolbar {
            if changed {
                ToolbarItem(placement: .cancellationAction) {
                    Button("files.discard", role: .destructive) { text = original?.text ?? text }
                }
            }
            ToolbarItem(placement: .confirmationAction) {
                if saving { ProgressView() } else {
                    Button(saved ? "files.saved" : "files.save") { Task { await save(force: false) } }.disabled(!changed)
                }
            }
        }
        .safeAreaInset(edge: .bottom) {
            if let problem, original != nil {
                Text(problem).font(.footnote).foregroundStyle(.red).padding(8).frame(maxWidth: .infinity).background(.bar)
            }
        }
        .alert("files.conflictTitle", isPresented: $conflict) {
            Button("files.overwrite", role: .destructive) { Task { await save(force: true) } }
            Button("files.reload") { Task { await load() } }
            Button("common.cancel", role: .cancel) {}
        } message: {
            Text("files.conflictMessage")
        }
        .task { if original == nil { await load() } }
    }

    private func load() async {
        do {
            let loaded = try await files.readText(path)
            original = loaded
            text = loaded.text
            problem = nil
        } catch FilesFailure.tooLarge {
            problem = "files.tooLarge"
        } catch FilesFailure.notText {
            problem = "files.notText"
        } catch {
            problem = "files.readFailed"
        }
    }

    private func save(force: Bool) async {
        guard let original else { return }
        saving = true
        defer { saving = false }
        do {
            self.original = try await files.writeText(text, over: original, force: force)
            problem = nil
            saved = true
            Task { try? await Task.sleep(for: .seconds(2)); saved = false }
        } catch FilesFailure.changedOnServer {
            conflict = true
        } catch {
            problem = "files.saveFailed"
        }
    }
}
