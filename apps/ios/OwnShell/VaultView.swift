import OwnShellKit
import SwiftUI
import UniformTypeIdentifiers

/// Own hosts and the team's shared items in a sidebar; the chosen item in the detail column
/// (side by side on iPad, one after the other on iPhone).
struct MainView: View {
    enum Sheet: String, Identifiable {
        case join, pending, removed, newHost, newKey
        var id: String { rawValue }
    }

    @Environment(AppModel.self) private var model
    @State private var search = ""
    @State private var selection: String?
    @State private var sheet: Sheet?
    @State private var confirmLeave = false

    private static let teamKinds: [(kind: String, title: LocalizedStringResource, icon: String)] = [
        ("host", "kind.hosts", "server.rack"),
        ("credential", "kind.credentials", "key.horizontal"),
        ("snippet", "kind.snippets", "chevron.left.forwardslash.chevron.right"),
        ("key", "kind.keys", "key"),
    ]

    private func matches(_ item: TeamProtocol.Item) -> Bool {
        search.isEmpty || item.title.localizedCaseInsensitiveContains(search) || item.subtitle.localizedCaseInsensitiveContains(search)
    }

    private func sorted(_ items: [TeamProtocol.Item], _ kind: String) -> [TeamProtocol.Item] {
        items.filter { $0.kind == kind && matches($0) }.sorted { $0.title.localizedStandardCompare($1.title) == .orderedAscending }
    }

    var body: some View {
        NavigationSplitView {
            sidebar
        } detail: {
            NavigationStack {
                if let selection, let item = model.items.first(where: { $0.id == selection }) {
                    ItemDetailView(item: item) { self.selection = nil }
                        .id(selection) // fresh state per item; the stack itself stays (iPhone needs that)
                } else {
                    ContentUnavailableView("detail.choose", systemImage: "server.rack")
                }
            }
        }
        .sheet(item: $sheet) { sheet in
            switch sheet {
            case .join: WelcomeView()
            case .pending: if let config = model.config { PendingView(config: config) }
            case .removed: RemovedView()
            case .newHost: HostForm(existing: nil)
            case .newKey: KeyForm(existing: nil)
            }
        }
        .onChange(of: model.config?.status, initial: true) { _, status in
            switch status {
            case .pending?: sheet = .pending
            case .removed?: sheet = .removed
            default: if sheet == .join || sheet == .pending || sheet == .removed { sheet = nil }
            }
        }
        .onChange(of: model.pendingInvite?.id, initial: true) { _, invite in
            // An invite link or QR code opened from outside the app
            if invite != nil && model.config == nil { sheet = .join }
        }
        .task(id: model.config?.status) {
            // Sync on open, then every minute (every few seconds while waiting for approval).
            while !Task.isCancelled, let status = model.config?.status, status != .removed {
                await model.refresh()
                try? await Task.sleep(for: .seconds(status == .pending ? 5 : 60))
            }
        }
    }

    private var sidebar: some View {
        List(selection: $selection) {
            if let message = model.message, model.config?.status == .member {
                Section { Label { Text(message) } icon: { Image(systemName: "exclamationmark.triangle") }.foregroundStyle(.orange) }
            }
            Section("section.myHosts") {
                ForEach(sorted(model.personal, "host")) { row($0, icon: "server.rack") }
                if model.personal.isEmpty && search.isEmpty {
                    Button("main.addHost", systemImage: "plus") { sheet = .newHost }.accessibilityIdentifier("addHostRow")
                }
            }
            let myKeys = sorted(model.personal, "key")
            if !myKeys.isEmpty {
                Section("section.myKeys") { ForEach(myKeys) { row($0, icon: "key") } }
            }
            teamSections
        }
        .searchable(text: $search)
        .refreshable { await model.refresh() }
        .navigationTitle("OwnShell")
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Menu {
                    Button("main.addHost", systemImage: "server.rack") { sheet = .newHost }
                    Button("main.addKey", systemImage: "key") { sheet = .newKey }
                } label: { Image(systemName: "plus") }
                    .accessibilityLabel(Text("main.add"))
                    .accessibilityIdentifier("addMenu")
            }
            if model.config != nil {
                ToolbarItem(placement: .topBarLeading) {
                    Menu {
                        if let permission = model.snapshot?.permission {
                            Text("vault.permission \(String(localized: LocalizedStringResource(stringLiteral: "permission.\(permission)")))")
                        }
                        if let date = model.lastSync { Text("vault.lastSync \(date.formatted(date: .omitted, time: .shortened))") }
                        Button("vault.leave", systemImage: "rectangle.portrait.and.arrow.right", role: .destructive) { confirmLeave = true }
                    } label: { Image(systemName: "person.3") }
                        .accessibilityLabel(Text("main.team"))
                }
            }
        }
        .confirmationDialog("vault.leaveTitle", isPresented: $confirmLeave, titleVisibility: .visible) {
            Button("vault.leave", role: .destructive) { selection = nil; model.leave() }
        } message: {
            Text("vault.leaveMessage")
        }
    }

    @ViewBuilder private var teamSections: some View {
        switch model.config?.status {
        case nil:
            Section("section.team") {
                Button("main.joinTeam", systemImage: "person.3") { sheet = .join }.accessibilityIdentifier("joinTeamRow")
            }
        case .pending?:
            Section("section.team") {
                Button("main.pending", systemImage: "hourglass") { sheet = .pending }
            }
        case .removed?:
            Section("section.team") {
                Button("main.removed", systemImage: "person.crop.circle.badge.xmark") { sheet = .removed }
            }
        case .member?:
            if let snapshot = model.snapshot {
                ForEach(Self.teamKinds, id: \.kind) { entry in
                    let list = sorted(snapshot.items, entry.kind)
                    if !list.isEmpty {
                        Section("\(snapshot.teamName) · \(String(localized: entry.title))") {
                            ForEach(list) { row($0, icon: entry.icon) }
                        }
                    }
                }
                if snapshot.items.isEmpty {
                    Section(snapshot.teamName) { Text("vault.emptyHint").font(.footnote).foregroundStyle(.secondary) }
                }
                if snapshot.invalid > 0 {
                    Section { Text("vault.invalid \(snapshot.invalid)").font(.footnote).foregroundStyle(.secondary) }
                }
            } else {
                Section { ProgressView().frame(maxWidth: .infinity) }
            }
        }
    }

    private func row(_ item: TeamProtocol.Item, icon: String) -> some View {
        // The list selects by the item's id (ForEach tags rows with it).
        NavigationLink(value: item.id) {
            Label {
                VStack(alignment: .leading) {
                    Text(item.title)
                    if !item.subtitle.isEmpty { Text(item.subtitle).font(.caption).foregroundStyle(.secondary) }
                }
            } icon: { Image(systemName: icon) }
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
    @Environment(AppModel.self) private var model
    let item: TeamProtocol.Item
    var deleted: () -> Void = {}
    @State private var editing = false
    @State private var confirmDelete = false

    private var jumpHost: String? {
        item.fields["jump_host_id"]?.string.flatMap { id in model.items.first { $0.kind == "host" && $0.id == id }?.title }
    }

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
            if let jumpHost {
                Section { LabeledContent("form.jumpHost", value: jumpHost) }
            }
            if item.kind == "host" && item.field("auth_type") == "key" {
                Section { Text("detail.usesKey").font(.footnote).foregroundStyle(.secondary) }
            }
        }
        .navigationTitle(item.title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if item.isPersonal {
                ToolbarItemGroup(placement: .topBarTrailing) {
                    Button("detail.edit") { editing = true }
                    Button("detail.delete", systemImage: "trash", role: .destructive) { confirmDelete = true }
                }
            }
        }
        .sheet(isPresented: $editing) {
            if item.kind == "host" { HostForm(existing: item) } else { KeyForm(existing: item) }
        }
        .confirmationDialog("detail.deleteTitle", isPresented: $confirmDelete, titleVisibility: .visible) {
            Button("detail.delete", role: .destructive) {
                model.deletePersonal(item)
                deleted()
            }
        } message: {
            Text(item.title)
        }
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
