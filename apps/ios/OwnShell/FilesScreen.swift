import OwnShellKit
import OwnShellSSH
import SwiftUI
import UniformTypeIdentifiers

/// Files on a host over SFTP: browse folders, open and edit text files.
struct FilesScreen: View {
    @Environment(AppModel.self) private var model
    let item: TeamProtocol.Item
    @State private var open = OpenConnection<RemoteFiles> { await $0.close() }
    @State private var home: String?
    @State private var favorites: FileFavorites?
    @State private var error: Error?

    var body: some View {
        Group {
            if let files = open.value, let home, let favorites {
                FolderView(files: files, favorites: favorites, host: item.title, path: home)
            } else if error != nil {
                ConnectionErrorView(error: error, item: item, retry: { Task { await connect() } })
            } else {
                ProgressView("terminal.connecting")
            }
        }
        .shellPage()
        .task { if open.value == nil { await connect() } }
    }

    private func connect() async {
        error = nil
        do {
            let opened = try await RemoteFiles.open(HostConnection.open(item, items: model.items))
            home = try await opened.home()
            favorites = FileFavorites(item)
            open.value = opened
        } catch {
            self.error = error
        }
    }
}

struct FolderView: View {
    enum NewKind: String, Identifiable {
        case folder, file
        var id: String { rawValue }
    }

    let files: RemoteFiles
    @Bindable var favorites: FileFavorites
    let host: String
    let path: String
    @State private var entries: [RemoteEntry]?
    @State private var error: String?
    @State private var target: FileFavorite?
    @State private var showHidden = false
    @State private var creating: NewKind?
    @State private var newName = ""
    @State private var pendingDelete: RemoteEntry?
    @State private var importing = false
    @State private var pendingUpload: [URL] = []
    @State private var uploading: (name: String, sent: UInt64, total: UInt64)?

    private var visible: [RemoteEntry] { (entries ?? []).filter { showHidden || !$0.name.hasPrefix(".") } }

    private var name: String { newName.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var validName: Bool { !name.isEmpty && !name.contains("/") && name != "." && name != ".." }
    private var canUpload: Bool { uploading == nil && entries != nil && error == nil }

    var body: some View {
        VStack(spacing: 0) {
            breadcrumbs
            if let error {
                Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(Shell.warning).padding(10)
            }
            listing
        }
        .shellPage().shellTitle(String(localized: "detail.files"), subtitle: host + " · SFTP")
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    star(path, folder: true)
                    Divider()
                    ForEach(favorites.entries, id: \.path) { entry in
                        Menu {
                            Button("paths.open", systemImage: "arrow.right") { target = entry }
                            star(entry.path, folder: entry.folder)
                        } label: { Label(entry.path, systemImage: entry.folder ? "folder" : "doc.text") }
                    }
                } label: { Image(systemName: favorites.entries.isEmpty ? "star" : "star.fill") }
                    .accessibilityLabel("paths.title").accessibilityIdentifier("pathMenu")
            }
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    Button("files.newFolder", systemImage: "folder.badge.plus") { newName = ""; creating = .folder }
                    Button("files.newFile", systemImage: "doc.badge.plus") { newName = ""; creating = .file }
                    Button("files.upload", systemImage: "square.and.arrow.up") { importing = true }.disabled(!canUpload)
                    Divider()
                    Toggle("files.showHidden", isOn: $showHidden)
                    Text(verbatim: path)
                } label: { Image(systemName: "ellipsis") }
                    .accessibilityLabel("detail.actions").accessibilityIdentifier("folderMenu").disabled(uploading != nil)
            }
        }
        .safeAreaInset(edge: .bottom) {
            if let uploading {
                VStack(alignment: .leading, spacing: 10) {
                    HStack {
                        Image(systemName: "arrow.up.circle").foregroundStyle(Shell.accent)
                        Text(verbatim: uploading.name).lineLimit(1).truncationMode(.middle)
                        Spacer()
                        Text(verbatim: size(uploading.sent) + " / " + size(uploading.total)).font(.caption.monospaced()).foregroundStyle(Shell.muted)
                    }
                    ProgressView(value: Double(uploading.sent), total: Double(max(uploading.total, 1)))
                        .accessibilityLabel(Text("files.uploading \(uploading.name)"))
                }
                .padding().background(Shell.panel)
            }
        }
        .navigationDestination(item: $target) { entry in
            if entry.folder { FolderView(files: files, favorites: favorites, host: host, path: entry.path) }
            else { FileEditor(files: files, favorites: favorites, host: host, path: entry.path) }
        }
        .alert("record.error", isPresented: $favorites.failed) { Button("common.cancel", role: .cancel) {} }
        .sheet(item: $creating) { kind in
            ActionSheetView(title: kind == .folder ? "files.newFolder" : "files.newFile",
                            icon: kind == .folder ? "folder.badge.plus" : "doc.badge.plus", confirm: "files.create",
                            enabled: validName, perform: { let target = name; Task { await create(kind, target) } }) {
                Text(verbatim: host + " · " + path).font(.footnote.monospaced()).foregroundStyle(Shell.muted)
                TextField("files.name", text: $newName).textInputAutocapitalization(.never).autocorrectionDisabled()
                    .padding(14).background(Shell.control, in: .rect(cornerRadius: 10))
                if !name.isEmpty && !validName { Text("files.badName").foregroundStyle(Shell.danger) }
            }
        }
        .sheet(item: $pendingDelete) { entry in
            ActionSheetView(title: "files.deleteTitle", icon: "trash", confirm: "files.delete", destructive: true,
                            perform: { Task { await delete(entry) } }) {
                Text(verbatim: host + " · " + path).font(.footnote.monospaced()).foregroundStyle(Shell.muted)
                Text(entry.isDirectory && !entry.isLink ? "files.deleteFolderMessage \(entry.name)" : "files.deleteMessage \(entry.name)")
            }
        }
        .fileImporter(isPresented: $importing, allowedContentTypes: [.item], allowsMultipleSelection: true) { result in
            guard case .success(let urls) = result, !urls.isEmpty, canUpload, let entries else { return }
            let existing = Set(entries.map(\.name))
            let names = urls.map(\.lastPathComponent)
            if !existing.isDisjoint(with: names) || Set(names).count != names.count {
                pendingUpload = urls
            } else {
                Task { await upload(urls) }
            }
        }
        .sheet(isPresented: Binding(get: { !pendingUpload.isEmpty }, set: { if !$0 { pendingUpload = [] } })) {
            let urls = pendingUpload
            ActionSheetView(title: "files.replaceTitle", icon: "doc.on.doc", confirm: "files.replace", destructive: true,
                            perform: { Task { await upload(urls) } }) {
                Text(verbatim: host + " · " + path).font(.footnote.monospaced()).foregroundStyle(Shell.muted)
                Text("files.replaceMessage")
                Text(verbatim: urls.map(\.lastPathComponent).joined(separator: "\n")).font(.footnote.monospaced())
            }
        }
        .task { if entries == nil { await load() } }
    }

    private var breadcrumbs: some View {
        HStack {
            GeometryReader { bounds in
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 10) {
                        let parts = path.split(separator: "/")
                        if parts.isEmpty {
                            Image(systemName: "internaldrive").foregroundStyle(Shell.accent).accessibilityLabel("files.root")
                        } else {
                            NavigationLink { FolderView(files: files, favorites: favorites, host: host, path: "/") } label: {
                                Image(systemName: "internaldrive").frame(minHeight: 44).foregroundStyle(Shell.accent)
                            }.accessibilityLabel("files.root")
                        }
                        ForEach(parts.indices, id: \.self) { i in
                            Image(systemName: "chevron.right").font(.caption).foregroundStyle(Shell.muted)
                            if i == parts.indices.last {
                                Text(verbatim: String(parts[i])).fontWeight(.semibold)
                            } else {
                                NavigationLink {
                                    FolderView(files: files, favorites: favorites, host: host, path: "/" + parts[...i].joined(separator: "/"))
                                } label: { Text(verbatim: String(parts[i])).foregroundStyle(Shell.muted).frame(minHeight: 44) }
                            }
                        }
                    }.frame(minWidth: bounds.size.width, alignment: .leading)
                }.defaultScrollAnchor(.trailing)
            }.frame(height: 44)
            Button { importing = true } label: { Image(systemName: "square.and.arrow.up").frame(width: 44, height: 44) }
                .foregroundStyle(Shell.accent).accessibilityLabel("files.upload").disabled(!canUpload)
        }
        .shellRow().padding(.horizontal, 21)
    }

    private func star(_ path: String, folder: Bool) -> some View {
        let pinned = favorites.entries.contains { $0.path == path }
        return Button(pinned ? "paths.remove" : "paths.add", systemImage: pinned ? "star.slash" : "star") {
            favorites.toggle(path, folder: folder)
        }
    }

    private var listing: some View {
        List {
            HStack {
                Text("files.name")
                Image(systemName: "arrow.up")
                Spacer()
                Text("files.size")
            }
            .font(.caption.weight(.semibold)).tracking(1).textCase(.uppercase).foregroundStyle(Shell.muted)
            .listRowBackground(Shell.canvas).listRowSeparator(.hidden)
            ForEach(visible) { entry in
                NavigationLink {
                    if entry.isDirectory { FolderView(files: files, favorites: favorites, host: host, path: entry.path) }
                    else { FileEditor(files: files, favorites: favorites, host: host, path: entry.path) }
                } label: {
                    HStack(spacing: 12) {
                        Image(systemName: entry.isDirectory ? "folder" : (entry.name.hasSuffix(".sh") ? "terminal" : "doc.text"))
                            .font(.title3).foregroundStyle(entry.isDirectory ? Shell.accent : Shell.muted).frame(width: 24)
                        VStack(alignment: .leading, spacing: 4) {
                            Text(verbatim: entry.name).lineLimit(2).truncationMode(.middle)
                            if let date = entry.modified {
                                Text(date, format: Calendar.current.isDateInToday(date) ? .dateTime.hour().minute() : .dateTime.day().month().year())
                                    .font(.caption).foregroundStyle(Shell.muted)
                            }
                        }
                        Spacer(minLength: 0)
                        if favorites.entries.contains(where: { $0.path == entry.path }) {
                            Image(systemName: "star.fill").foregroundStyle(Shell.accent)
                        }
                        if !entry.isDirectory, let bytes = entry.size {
                            Text(verbatim: size(bytes)).font(.caption.monospaced()).foregroundStyle(Shell.muted)
                        }
                    }.frame(minHeight: 52)
                }
                .listRowBackground(Shell.canvas).listRowSeparatorTint(Shell.line)
                .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                    // The sheet confirms deletion. Keep the row until SFTP reloads the directory.
                    Button("files.delete") { pendingDelete = entry }.tint(Shell.danger)
                }
                .swipeActions(edge: .leading) { star(entry.path, folder: entry.isDirectory).tint(Shell.orange) }
                .contextMenu {
                    star(entry.path, folder: entry.isDirectory)
                    Button("files.delete", systemImage: "trash", role: .destructive) { pendingDelete = entry }
                }
            }
        }
        .listStyle(.plain).scrollContentBackground(.hidden)
        .overlay {
            if entries == nil && error == nil { ProgressView() }
            else if error == nil && visible.isEmpty { Text("files.empty").foregroundStyle(Shell.muted) }
        }
        .refreshable { await load() }
    }

    private func size(_ bytes: UInt64) -> String {
        ByteCountFormatter.string(fromByteCount: Int64(clamping: bytes), countStyle: .file)
    }

    private func create(_ kind: NewKind, _ name: String) async {
        do {
            let target = RemoteFiles.join(path, name)
            if kind == .folder { try await files.createFolder(target) } else { try await files.createFile(target) }
            await load()
        } catch {
            self.error = String(localized: "files.createFailed")
        }
    }

    private func delete(_ entry: RemoteEntry) async {
        do {
            try await files.delete(entry)
            if favorites.entries.contains(where: { $0.path == entry.path }) { favorites.toggle(entry.path, folder: entry.isDirectory) }
            await load()
        } catch {
            self.error = String(localized: "files.deleteFailed")
        }
    }

    private func upload(_ urls: [URL]) async {
        var failure: String?
        for url in urls {
            let scoped = url.startAccessingSecurityScopedResource()
            defer { if scoped { url.stopAccessingSecurityScopedResource() } }
            let total = UInt64((try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0)
            uploading = (url.lastPathComponent, 0, total)
            do {
                try await files.upload(url, to: RemoteFiles.join(path, url.lastPathComponent)) { sent in
                    Task { @MainActor in uploading?.sent = sent }
                }
            } catch {
                failure = String(localized: "files.uploadFailed \(url.lastPathComponent)")
            }
        }
        await load()
        uploading = nil
        if let failure { error = failure }
    }

    private func load() async {
        do {
            entries = try await files.list(path)
            error = nil
        } catch {
            self.error = String(localized: "files.cannotOpen")
        }
    }
}

struct FileEditor: View {
    let files: RemoteFiles
    @Bindable var favorites: FileFavorites
    let host: String
    let path: String
    @State private var original: RemoteText?
    @State private var text = ""
    @State private var problem: LocalizedStringResource?
    @State private var saving = false
    @State private var discard = false
    @State private var comparing = false
    @State private var conflict = false
    @State private var saved = false

    private var changed: Bool { original.map { $0.text != text } ?? false }

    var body: some View {
        Group {
            if original != nil {
                FileTextEditor(path: path, text: $text)
                    .padding(.horizontal, 12)
                    .accessibilityIdentifier("fileText")
            } else if let problem {
                ContentUnavailableView("files.cannotOpen", systemImage: "doc.questionmark", description: Text(problem))
            } else {
                ProgressView()
            }
        }
        .shellPage().shellTitle((path as NSString).lastPathComponent, subtitle: host + " · SFTP")
        .navigationBarBackButtonHidden(changed)
        .toolbar {
            if changed {
                ToolbarItem(placement: .cancellationAction) {
                    Button("files.discard", role: .destructive) { discard = true }.disabled(saving)
                }
            }
            ToolbarItem(placement: .topBarTrailing) {
                if changed {
                    Button("changes.title", systemImage: "plus.forwardslash.minus") { comparing = true }.accessibilityIdentifier("fileCompare")
                } else {
                    let pinned = favorites.entries.contains { $0.path == path }
                    Button(pinned ? "paths.remove" : "paths.add", systemImage: pinned ? "star.fill" : "star") {
                        favorites.toggle(path, folder: false)
                    }.accessibilityIdentifier("starFile")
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
                Text(problem).font(.footnote).foregroundStyle(Shell.danger).padding(8).frame(maxWidth: .infinity).background(Shell.panel)
            }
        }
        .alert("record.error", isPresented: $favorites.failed) { Button("common.cancel", role: .cancel) {} }
        .sheet(isPresented: $comparing) {
            if let original { FileChanges(path: path, before: original.text, after: text) }
        }
        .sheet(isPresented: $discard) {
            ActionSheetView(title: "files.discardTitle", icon: "arrow.uturn.backward", confirm: "files.discard",
                            destructive: true, height: 222, perform: { text = original?.text ?? text }) {
                Text(verbatim: host + " · " + path).font(.footnote.monospaced())
            }
        }
        .sheet(isPresented: $conflict) {
            ActionSheetView(title: "files.conflictTitle", icon: "doc.badge.clock", confirm: "files.overwrite",
                            destructive: true, height: 360, perform: { Task { await save(force: true) } }) {
                Text(verbatim: host + " · " + path).font(.footnote.monospaced())
                Text("files.conflictMessage")
                Button("files.reload") { conflict = false; Task { await load() } }.buttonStyle(ShellAction(primary: false))
            }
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

struct FileFavorite: Codable, Hashable {
    let path: String
    let folder: Bool
}

@MainActor @Observable
final class FileFavorites {
    private let record: LocalRecord<[FileFavorite]>
    private(set) var entries: [FileFavorite] = []
    var failed = false

    init(_ item: TeamProtocol.Item) {
        record = LocalRecord("paths", host: item)
        do { entries = try record.load() ?? [] } catch { failed = true }
    }

    func toggle(_ path: String, folder: Bool) {
        do {
            var next = try record.load() ?? []
            if next.contains(where: { $0.path == path }) { next.removeAll { $0.path == path } }
            else { next.append(FileFavorite(path: path, folder: folder)) }
            try record.save(next.isEmpty ? nil : next)
            entries = next
        } catch { failed = true }
    }
}
