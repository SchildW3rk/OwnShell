import OwnShellKit
import SwiftUI
import UniformTypeIdentifiers

/// The shared items of the team, read-only in this version.
struct VaultView: View {
    @Environment(AppModel.self) private var model
    @State private var search = ""
    @State private var confirmLeave = false

    private static let kinds: [(kind: String, title: LocalizedStringResource, icon: String)] = [
        ("host", "kind.hosts", "server.rack"),
        ("credential", "kind.credentials", "key.horizontal"),
        ("snippet", "kind.snippets", "chevron.left.forwardslash.chevron.right"),
        ("key", "kind.keys", "key"),
    ]

    private func items(_ kind: String) -> [TeamProtocol.Item] {
        (model.snapshot?.items ?? [])
            .filter { $0.kind == kind && (search.isEmpty || $0.title.localizedCaseInsensitiveContains(search) || $0.subtitle.localizedCaseInsensitiveContains(search)) }
            .sorted { $0.title.localizedStandardCompare($1.title) == .orderedAscending }
    }

    var body: some View {
        NavigationStack {
            List {
                if let message = model.message {
                    Section { Label { Text(message) } icon: { Image(systemName: "exclamationmark.triangle") }.foregroundStyle(.orange) }
                }
                if let snapshot = model.snapshot {
                    ForEach(Self.kinds, id: \.kind) { entry in
                        let list = items(entry.kind)
                        if !list.isEmpty {
                            Section(String(localized: entry.title)) {
                                ForEach(list) { item in
                                    NavigationLink(value: item) {
                                        Label {
                                            VStack(alignment: .leading) {
                                                Text(item.title)
                                                if !item.subtitle.isEmpty { Text(item.subtitle).font(.caption).foregroundStyle(.secondary) }
                                            }
                                        } icon: { Image(systemName: entry.icon) }
                                    }
                                }
                            }
                        }
                    }
                    if snapshot.items.isEmpty {
                        ContentUnavailableView("vault.empty", systemImage: "tray", description: Text("vault.emptyHint"))
                    }
                    if snapshot.invalid > 0 {
                        Section { Text("vault.invalid \(snapshot.invalid)").font(.footnote).foregroundStyle(.secondary) }
                    }
                } else {
                    ProgressView().frame(maxWidth: .infinity)
                }
            }
            .searchable(text: $search)
            .refreshable { await model.refresh() }
            .navigationTitle(model.snapshot?.teamName ?? model.config?.teamName ?? "OwnShell")
            .navigationDestination(for: TeamProtocol.Item.self) { ItemDetailView(item: $0) }
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Menu {
                        if let permission = model.snapshot?.permission {
                            Text("vault.permission \(String(localized: LocalizedStringResource(stringLiteral: "permission.\(permission)")))")
                        }
                        if let date = model.lastSync { Text("vault.lastSync \(date.formatted(date: .omitted, time: .shortened))") }
                        Button("vault.leave", systemImage: "rectangle.portrait.and.arrow.right", role: .destructive) { confirmLeave = true }
                    } label: { Image(systemName: "ellipsis.circle") }
                }
            }
            .confirmationDialog("vault.leaveTitle", isPresented: $confirmLeave, titleVisibility: .visible) {
                Button("vault.leave", role: .destructive) { model.leave() }
            } message: {
                Text("vault.leaveMessage")
            }
            .task {
                // Sync on open and every minute while the list is visible.
                while !Task.isCancelled {
                    await model.refresh()
                    try? await Task.sleep(for: .seconds(60))
                }
            }
        }
    }
}

extension TeamProtocol.Item: @retroactive Hashable {
    public func hash(into hasher: inout Hasher) { hasher.combine(key) }

    func field(_ name: String) -> String { fields[name]?.string ?? fields[name]?.int.map(String.init) ?? "" }

    var title: String { kind == "credential" ? field("title") : field("label") }

    var subtitle: String {
        switch kind {
        case "host": return "\(field("username"))@\(field("hostname")):\(field("port"))"
        case "credential": return field("username")
        case "snippet": return field("category")
        case "key": return field("type").uppercased()
        default: return ""
        }
    }
}

struct ItemDetailView: View {
    let item: TeamProtocol.Item

    private var rows: [(label: LocalizedStringResource, field: String, secret: Bool, mono: Bool)] {
        switch item.kind {
        case "host": return [("field.hostname", "hostname", false, true), ("field.port", "port", false, true), ("field.username", "username", false, false), ("field.password", "password", true, false)]
        case "credential": return [("field.username", "username", false, false), ("field.password", "password", true, false), ("field.url", "url", false, false), ("field.notes", "notes", false, false)]
        case "snippet": return [("field.command", "command", false, true)]
        case "key": return [("field.type", "type", false, false), ("field.publicKey", "public_key", false, true)]
        default: return []
        }
    }

    var body: some View {
        List {
            ForEach(rows.filter { !item.field($0.field).isEmpty }, id: \.field) { row in
                FieldRow(label: row.label, value: item.field(row.field), secret: row.secret, mono: row.mono)
            }
            if item.kind == "host" {
                Section {
                    if item.field("connection_type") != "sftp_only" {
                        NavigationLink { TerminalScreen(item: item) } label: { Label("detail.connect", systemImage: "terminal") }
                    }
                    NavigationLink { FilesScreen(item: item) } label: { Label("detail.files", systemImage: "folder") }
                    if item.field("connection_type") != "sftp_only" {
                        NavigationLink { DockerScreen(item: item) } label: { Label("detail.docker", systemImage: "shippingbox") }
                    }
                }
            }
            if item.kind == "host" && item.field("auth_type") == "key" {
                Section { Text("detail.usesKey").font(.footnote).foregroundStyle(.secondary) }
            }
        }
        .navigationTitle(item.title)
        .navigationBarTitleDisplayMode(.inline)
    }
}

struct FieldRow: View {
    let label: LocalizedStringResource
    let value: String
    let secret: Bool
    let mono: Bool
    @State private var revealed = false
    @State private var copied = false

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(label).font(.caption).foregroundStyle(.secondary)
            HStack(alignment: .top) {
                Group {
                    if secret && !revealed { Text(String(repeating: "•", count: 10)) } else { Text(value) }
                }
                .font(mono ? .body.monospaced() : .body)
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
                if secret {
                    Button { revealed.toggle() } label: { Image(systemName: revealed ? "eye.slash" : "eye") }
                        .buttonStyle(.borderless)
                        .accessibilityLabel(Text(revealed ? "detail.hide" : "detail.show"))
                }
                Button {
                    // Local only and gone after a minute, so secrets do not linger or sync.
                    UIPasteboard.general.setItems([[UTType.plainText.identifier: value]], options: [.localOnly: true, .expirationDate: Date().addingTimeInterval(60)])
                    copied = true
                    Task { try? await Task.sleep(for: .seconds(1.5)); copied = false }
                } label: { Image(systemName: copied ? "checkmark" : "doc.on.doc") }
                    .buttonStyle(.borderless)
                    .accessibilityLabel(Text("detail.copy"))
            }
        }
        .padding(.vertical, 2)
    }
}
