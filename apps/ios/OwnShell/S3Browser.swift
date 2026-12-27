import SwiftUI
import UniformTypeIdentifiers

struct S3Browser: View {
    @Environment(AppModel.self) private var model
    @State private var profile = S3Profile()
    @State private var saved = false
    @State private var loaded = false
    @State private var problem: LocalizedStringResource?
    @State private var firstPage: S3Listing?
    @State private var connecting: Task<Void, Never>?
    @State private var forgetting = false

    var body: some View {
        Form {
            Section {
                TextField("s3.endpoint", text: $profile.endpoint).keyboardType(.URL).accessibilityIdentifier("s3Endpoint")
                TextField("s3.region", text: $profile.region)
                TextField("s3.bucket", text: $profile.bucket).accessibilityIdentifier("s3Bucket")
                Toggle("s3.virtual", isOn: $profile.virtualHost)
            } header: { Text("s3.target") } footer: { Text("s3.hint") }
            .listRowBackground(Shell.panel)
            Section {
                TextField("s3.key", text: $profile.access).accessibilityIdentifier("s3Key")
                SecureField("s3.secret", text: $profile.secret).accessibilityIdentifier("s3Secret")
                SecureField("s3.token", text: $profile.token)
            } footer: { Text("notes.local") }
            .listRowBackground(Shell.panel)
            if let problem { Text(problem).foregroundStyle(Shell.warning).listRowBackground(Shell.panel) }
            if connecting == nil {
                Button("s3.connect", systemImage: "externaldrive.connected.to.line.below", action: connect)
                    .disabled(!loaded).buttonStyle(ShellAction()).listRowBackground(Color.clear).accessibilityIdentifier("s3Connect")
            } else { ProgressView().listRowBackground(Shell.panel) }
            if saved { Button("s3.forget", role: .destructive) { forgetting = true }.listRowBackground(Shell.panel) }
        }
        .textInputAutocapitalization(.never).autocorrectionDisabled().shellForm().navigationTitle("tools.s3")
        .onAppear {
            guard !loaded else { return }
            do {
                if let existing = try S3Profile.record.load() { profile = existing; saved = true }
                loaded = true
            } catch { problem = "record.error" }
        }
        .disabled(connecting != nil)
        .onDisappear { connecting?.cancel() }
        .navigationDestination(item: $firstPage) { page in BucketFolder(profile: profile, prefix: "", initial: page) }
        .sheet(isPresented: $forgetting) {
            ActionSheetView(title: "s3.forget", icon: "key", confirm: "s3.forget", destructive: true, height: 245, perform: {
                do {
                    try S3Profile.record.save(nil)
                    profile = S3Profile()
                    saved = false
                    model.updateLocalTools()
                } catch { problem = "record.error" }
            }) { Text("s3.forgetHint") }
        }
    }

    private func connect() {
        guard connecting == nil else { return }
        problem = nil
        connecting = Task {
            defer { connecting = nil }
            do {
                let page = try await profile.list("", next: nil)
                try Task.checkCancellation()
                do { try S3Profile.record.save(profile) }
                catch { problem = "record.error"; return }
                model.updateLocalTools()
                saved = true
                firstPage = page
            } catch HTTPClient.Failure.invalid { problem = "s3.invalid" }
            catch { if !Task.isCancelled { problem = "s3.failed" } }
        }
    }
}

private struct ObjectDocument: FileDocument {
    static let readableContentTypes = [UTType.data]
    var data: Data
    init(_ data: Data) { self.data = data }
    init(configuration: ReadConfiguration) throws {
        guard let data = configuration.file.regularFileContents else { throw CocoaError(.fileReadUnknown) }
        self.data = data
    }
    func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper { FileWrapper(regularFileWithContents: data) }
}

private struct BucketFolder: View {
    let profile: S3Profile
    let prefix: String
    @State private var rows: [S3Object]
    @State private var next: String?
    @State private var problem: LocalizedStringResource?
    @State private var task: Task<Void, Never>?
    @State private var search = ""
    @State private var importing = false
    @State private var upload: URL?
    @State private var document: ObjectDocument?
    @State private var filename = ""
    @State private var exporting = false
    private let limit = 20_000_000

    init(profile: S3Profile, prefix: String, initial: S3Listing? = nil) {
        self.profile = profile
        self.prefix = prefix
        _rows = State(initialValue: initial?.rows ?? [])
        _next = State(initialValue: initial?.next)
    }

    var body: some View {
        VStack {
            ShellSearch(title: "s3.search", text: $search).padding(.horizontal, 18)
            if let problem { Text(problem).font(.footnote).foregroundStyle(Shell.warning).padding(.horizontal) }
            if task != nil { ProgressView() }
            List {
                ForEach(rows.filter { search.isEmpty || $0.key.localizedCaseInsensitiveContains(search) }) { row in
                    let name = String(row.key.dropFirst(prefix.count))
                    if row.folder {
                        NavigationLink { BucketFolder(profile: profile, prefix: row.key) } label: {
                            Label(name, systemImage: "folder").frame(minHeight: 44)
                        }.listRowBackground(Shell.canvas)
                    } else {
                        Button {
                            perform {
                                let data = try await profile.send(profile.request(row.key), limit: limit)
                                filename = (row.key as NSString).lastPathComponent
                                document = ObjectDocument(data)
                                exporting = true
                            }
                        } label: {
                            HStack {
                                Label(name, systemImage: "doc").lineLimit(2).truncationMode(.middle)
                                Spacer()
                                Text(ByteCountFormatter.string(fromByteCount: Int64(row.size ?? 0), countStyle: .file))
                                    .font(.caption.monospaced()).foregroundStyle(Shell.muted)
                                Image(systemName: "arrow.down.to.line")
                            }.frame(minHeight: 44)
                        }.listRowBackground(Shell.canvas)
                    }
                }
                if next != nil { Button("s3.more") { load(more: true) }.listRowBackground(Shell.canvas) }
            }.listStyle(.plain).scrollContentBackground(.hidden).disabled(task != nil)
                .overlay { if rows.isEmpty && task == nil && problem == nil { Text("files.empty").foregroundStyle(Shell.muted) } }
        }
        .shellPage().shellTitle(profile.bucket, subtitle: "/" + prefix)
        .toolbar {
            if task != nil { Button("common.cancel") { task?.cancel() } }
            else {
                Button("docker.refresh", systemImage: "arrow.clockwise") { load() }
                Button("files.upload", systemImage: "square.and.arrow.up") { importing = true }
            }
        }
        .onAppear { if !prefix.isEmpty && rows.isEmpty { load() } }
        .onDisappear { task?.cancel() }
        .fileExporter(isPresented: $exporting, document: document, contentType: .data, defaultFilename: filename) { result in
            if case .failure = result { problem = "s3.failed" }
            document = nil
        }
        .fileImporter(isPresented: $importing, allowedContentTypes: [.item]) { result in
            do { upload = try result.get() } catch { problem = "s3.failed" }
        }
        .sheet(isPresented: Binding(get: { upload != nil }, set: { if !$0 { upload = nil } })) {
            if let url = upload {
                ActionSheetView(title: "files.upload", icon: "square.and.arrow.up", confirm: "files.upload", perform: {
                    perform {
                        let data = try await Self.read(url, limit: limit)
                        _ = try await profile.send(profile.request(prefix + url.lastPathComponent, upload: data))
                        let page = try await profile.list(prefix, next: nil)
                        rows = page.rows
                        next = page.next
                    }
                }) {
                    Text(verbatim: profile.bucket + "/" + prefix + url.lastPathComponent).font(.footnote.monospaced())
                    Text("s3.noReplace").font(.footnote)
                }
            }
        }
    }

    private nonisolated static func read(_ url: URL, limit: Int) async throws -> Data {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        let file = try FileHandle(forReadingFrom: url)
        defer { try? file.close() }
        let data = try file.read(upToCount: limit + 1) ?? Data()
        guard data.count <= limit else { throw HTTPClient.Failure.tooLarge }
        return data
    }

    private func load(more: Bool = false) {
        perform {
            let page = try await profile.list(prefix, next: more ? next : nil)
            if more {
                let seen = Set(rows.map(\.key))
                rows += page.rows.filter { !seen.contains($0.key) }
            } else { rows = page.rows }
            next = page.next
        }
    }

    private func perform(_ operation: @escaping @MainActor () async throws -> Void) {
        guard task == nil else { return }
        problem = nil
        task = Task {
            defer { task = nil }
            do { try await operation() }
            catch HTTPClient.Failure.rejected(412) { problem = "s3.exists" }
            catch HTTPClient.Failure.tooLarge { problem = "s3.large" }
            catch { if !Task.isCancelled { problem = "s3.failed" } }
        }
    }
}
