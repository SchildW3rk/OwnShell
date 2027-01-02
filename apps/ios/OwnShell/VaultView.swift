import OwnShellKit
import SwiftUI
import UniformTypeIdentifiers

enum VaultGroup: CaseIterable {
    case personalKeys, credentials, snippets, sharedKeys

    var title: LocalizedStringResource {
        switch self {
        case .personalKeys, .sharedKeys: "kind.keys"
        case .credentials: "kind.credentials"
        case .snippets: "kind.snippets"
        }
    }

    var symbol: String {
        switch self {
        case .personalKeys, .sharedKeys: "key"
        case .credentials: "key.horizontal"
        case .snippets: "chevron.left.forwardslash.chevron.right"
        }
    }

    func contains(_ item: TeamProtocol.Item) -> Bool {
        switch self {
        case .personalKeys: item.kind == "key" && item.isPersonal
        case .sharedKeys: item.kind == "key" && !item.isPersonal
        case .credentials: item.kind == "credential"
        case .snippets: item.kind == "snippet"
        }
    }
}

struct VaultView: View {
    @Environment(AppModel.self) private var model
    @Binding var sheet: WorkspaceSheet?
    let show: (WorkspaceRoute) -> Void
    @State private var search = ""

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                ShellHeader(title: "tab.vault") {
                    Button { sheet = .newKey } label: { Image(systemName: "plus").shellIcon() }.accessibilityLabel("main.addKey")
                }
                ShellSearch(title: "vault.search", text: $search)
                TeamNotice()
                let items = model.items.filter { $0.kind != "host" && $0.matches(search) }
                if !search.isEmpty && items.isEmpty { ContentUnavailableView.search(text: search) }
                let keys = items.filter(VaultGroup.personalKeys.contains)
                if search.isEmpty || !keys.isEmpty {
                    Text("vault.device").shellSection()
                    if keys.isEmpty {
                        Button("main.addKey", systemImage: "plus") { sheet = .newKey }.shellRow()
                    } else {
                        group(.personalKeys, items: keys)
                    }
                }
                if let team = model.snapshot {
                    let shared = items.filter { !$0.isPersonal }
                    if !shared.isEmpty {
                        Text(verbatim: String(localized: "section.team") + " · " + team.teamName).shellSection()
                        ForEach([VaultGroup.credentials, .snippets, .sharedKeys], id: \.self) { kind in
                            group(kind, items: shared.filter(kind.contains))
                        }
                    } else if search.isEmpty {
                        Text("vault.emptyHint").foregroundStyle(Shell.muted).padding(.vertical, 16)
                    }
                }
            }.padding(.horizontal, 21)
        }
        .refreshable { await model.refresh() }
        .scrollDismissesKeyboard(.interactively)
        .safeAreaInset(edge: .bottom) {
            if model.hasSecrets {
                Button("vault.lock", systemImage: "lock") { model.lockManually() }
                    .foregroundStyle(Shell.muted).frame(maxWidth: .infinity, minHeight: 54).background(Shell.canvas)
            }
        }
    }

    @ViewBuilder private func group(_ group: VaultGroup, items: [TeamProtocol.Item]) -> some View {
        if search.isEmpty && !items.isEmpty {
            Button { show(.group(group)) } label: {
                HStack(spacing: 12) {
                    Image(systemName: group.symbol).frame(width: 24).foregroundStyle(Shell.accent)
                    VStack(alignment: .leading, spacing: 4) {
                        Text(group.title).font(.body.weight(.medium))
                        if group == .personalKeys {
                            Text(verbatim: items.map(\.title).sorted().prefix(2).joined(separator: ", ")).lineLimit(1).font(.footnote).foregroundStyle(Shell.muted)
                        } else {
                            Text(group == .snippets ? "vault.commands" : group == .credentials ? "vault.logins" : "vault.sharedKeys")
                                .font(.footnote).foregroundStyle(Shell.muted)
                        }
                    }
                    Spacer()
                    Text(items.count, format: .number).foregroundStyle(Shell.muted)
                    Image(systemName: "chevron.right").font(.caption).foregroundStyle(Shell.muted)
                }.shellRow(height: 76)
            }.buttonStyle(.plain)
        } else {
            ForEach(items.sorted { $0.title.localizedStandardCompare($1.title) == .orderedAscending }) { item in
                Button { show(.detail(item.key)) } label: { VaultRow(item: item, icon: group.symbol) }.buttonStyle(.plain)
            }
        }
    }
}

struct VaultRow: View {
    let item: TeamProtocol.Item
    let icon: String
    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: icon).foregroundStyle(Shell.accent).frame(width: 24)
            VStack(alignment: .leading, spacing: 4) {
                Text(verbatim: item.title).font(.headline)
                if !item.subtitle.isEmpty { Text(verbatim: item.subtitle).font(.caption).foregroundStyle(Shell.muted) }
            }
            Spacer()
            Image(systemName: "chevron.right").font(.caption).foregroundStyle(Shell.muted)
        }.shellRow(height: 70)
    }
}

struct VaultItems: View {
    @Environment(AppModel.self) private var model
    let group: VaultGroup
    var body: some View {
        ScrollView {
            LazyVStack(spacing: 0) {
                let items = model.items.filter(group.contains).sorted { $0.title.localizedStandardCompare($1.title) == .orderedAscending }
                ForEach(items) { item in
                    NavigationLink {
                        if let current = model.items.first(where: { $0.key == item.key }) {
                            ItemDetailView(item: current)
                        } else {
                            ContentUnavailableView("item.missing", systemImage: "questionmark.folder")
                        }
                    } label: { VaultRow(item: item, icon: group.symbol) }.buttonStyle(.plain)
                }
                if items.isEmpty { Text("vault.empty").padding() }
            }.padding(.horizontal, 21)
        }
        .navigationTitle(Text(group.title)).shellPage()
    }
}

extension TeamProtocol.Item {
    func field(_ name: String) -> String { fields[name]?.string ?? fields[name]?.int.map(String.init) ?? "" }
    var title: String { kind == "credential" ? field("title") : field("label") }
    var filesOnly: Bool { field("connection_type") == "sftp_only" }

    var address: String {
        let host = field("hostname")
        let name = host.contains(":") && !host.hasPrefix("[") ? "[\(host)]" : host
        return "\(field("username"))@\(name)"
    }

    var subtitle: String {
        switch kind {
        case "host": return "\(address):\(field("port"))"
        case "credential": return field("username")
        case "snippet": return field("category")
        case "key": return field("type").uppercased()
        default: return ""
        }
    }

    func matches(_ search: String) -> Bool {
        search.isEmpty || title.localizedCaseInsensitiveContains(search) || subtitle.localizedCaseInsensitiveContains(search)
    }
}

struct ItemDetailView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let item: TeamProtocol.Item
    var deleted: (() -> Void)? = nil
    @State private var editing = false
    @State private var confirmDelete = false
    @State private var storageFailed = false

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
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                if item.kind == "host" {
                    hostActions
                    connectionInfo
                    DisclosureGroup("detail.addresses") { fields }
                        .padding(.vertical, 16).accessibilityIdentifier("hostFields")
                } else {
                    fields
                }
            }.padding(.horizontal, 21).padding(.vertical, 18)
        }
        .navigationTitle(item.kind == "host" ? String(localized: "field.hostname") : item.title)
        .shellPage()
        .toolbar {
            if item.isPersonal {
                ToolbarItem(placement: .topBarTrailing) {
                    Menu {
                        if !item.isDeviceKey { Button("detail.edit", systemImage: "pencil") { editing = true } }
                        Button("detail.delete", systemImage: "trash", role: .destructive) { confirmDelete = true }
                    } label: { Image(systemName: "ellipsis") }.accessibilityLabel("detail.actions")
                }
            }
        }
        .sheet(isPresented: $editing) {
            if item.kind == "host" { HostForm(existing: item) } else { KeyForm(existing: item) }
        }
        .sheet(isPresented: $confirmDelete) {
            ActionSheetView(title: "detail.deleteTitle", icon: "trash", confirm: "detail.delete", destructive: true, height: item.kind == "host" ? 300 : 222, perform: {
                do { try model.deletePersonal(item) } catch { storageFailed = true; return }
                if let deleted { deleted() } else { dismiss() }
            }) {
                Text(verbatim: item.title).font(.headline)
                if item.kind == "host" {
                    if ServeShare.record(item).exists {
                        Text("serve.removal").font(.footnote).foregroundStyle(Shell.warning)
                    }
                    Text("detail.deleteLocalData").font(.footnote).foregroundStyle(Shell.muted)
                }
                if item.isDeviceKey { Text("enclave.delete").font(.footnote).foregroundStyle(Shell.warning) }
            }
        }
        .alert("record.error", isPresented: $storageFailed) { Button("common.cancel", role: .cancel) {} }
    }

    private var fields: some View {
        ForEach(rows.filter { !item.field($0.field).isEmpty }, id: \.field) { row in
            FieldRow(label: row.label, value: item.field(row.field), secret: row.secret, mono: row.mono)
                .padding(.vertical, 9).shellRow()
        }
    }

    private var hostActions: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(verbatim: item.title).font(.largeTitle.bold()).tracking(-1)
                Spacer()
                FavoriteButton(item: item).labelStyle(.iconOnly).frame(minWidth: 44, minHeight: 44)
            }
            Text(verbatim: item.subtitle).font(.subheadline.monospaced()).foregroundStyle(Shell.muted).padding(.top, 5)
            if !item.filesOnly {
                ServerDashboard(item: item).id(item.updatedAt).padding(.top, 16)
                NavigationLink { TerminalScreen(item: item) } label: { Label("detail.connect", systemImage: "terminal") }
                    .buttonStyle(ShellAction()).padding(.top, 14)
            }
            Text("detail.tools").shellSection()
            NavigationLink { FilesScreen(item: item) } label: { tool("detail.files", "folder", "SFTP") }.buttonStyle(.plain)
            if !item.filesOnly {
                NavigationLink { DockerScreen(item: item) } label: { tool("detail.docker", "shippingbox", String(localized: "docker.pro")) }.buttonStyle(.plain)
                NavigationLink { QuickActions(item: item) } label: { tool("quick.title", "bolt", "SSH") }.buttonStyle(.plain)
                NavigationLink { DatabaseScreen(hostKey: item.key) } label: {
                    tool("tools.database", WorkspaceTool.database.symbol, "SSH")
                }.buttonStyle(.plain).accessibilityIdentifier("hostDatabase")
                NavigationLink { APIClientView(hostKey: item.key) } label: {
                    tool("tools.api", WorkspaceTool.api.symbol, "SSH")
                }.buttonStyle(.plain).accessibilityIdentifier("hostAPI")
                let count = model.tunnels.filter { $0.item == item }.count
                NavigationLink { TunnelView(item: item) } label: {
                    tool("tunnel.title", "point.3.connected.trianglepath.dotted", count == 0 ? "TCP" : String(localized: "tunnel.count \(count)"))
                }.buttonStyle(.plain).accessibilityIdentifier("openTunnels")
            }
            NavigationLink { HostNotes(item: item) } label: { tool("notes.title", "note.text", String(localized: "notes.device")) }.buttonStyle(.plain)
            Text("detail.connection").shellSection()
        }
        .background(alignment: .top) { ShellGrid().frame(height: 180).offset(x: 80, y: -22) }
    }

    private func tool(_ name: LocalizedStringResource, _ icon: String, _ detail: String) -> some View {
        HStack(spacing: 12) {
            Image(systemName: icon).font(.title3).foregroundStyle(Shell.accent).frame(width: 24)
            Text(name).font(.body.weight(.medium))
            Spacer()
            Text(verbatim: detail).font(.subheadline).foregroundStyle(Shell.muted)
            Image(systemName: "chevron.right").font(.caption).foregroundStyle(Shell.muted)
        }.shellRow(height: 66).accessibilityElement(children: .ignore).accessibilityLabel(Text(name)).accessibilityHint(Text(verbatim: detail))
    }

    @ViewBuilder private var connectionInfo: some View {
        let byKey = item.field("auth_type") == "key"
        LabeledContent("form.auth") {
            Text(byKey ? "form.authKey" : "form.authPassword").font(.subheadline.monospaced()).foregroundStyle(Shell.muted)
        }.shellRow(height: 52)
        if byKey {
            let key = model.items.first { $0.kind == "key" && $0.id == item.field("key_id") }
            LabeledContent("form.key") {
                Text(verbatim: key?.title ?? String(localized: "terminal.missingKey")).font(.subheadline.monospaced()).foregroundStyle(Shell.muted)
            }.shellRow(height: 52)
        }
        if let id = item.fields["jump_host_id"]?.string {
            let jump = model.items.first { $0.kind == "host" && $0.id == id }
            LabeledContent("form.jumpHost") {
                Text(verbatim: jump?.title ?? String(localized: "terminal.jumpHost")).font(.subheadline.monospaced()).foregroundStyle(Shell.muted)
            }.shellRow(height: 52)
        } else {
            LabeledContent("detail.route") {
                Text("detail.direct").font(.subheadline.monospaced()).foregroundStyle(Shell.muted)
            }.shellRow(height: 52)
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
            HStack {
                Group {
                    if secret && !revealed { Text(String(repeating: "•", count: 10)) } else { Text(value) }
                }
                .font(mono ? .body.monospaced() : .body)
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
                if secret {
                    Button { revealed.toggle() } label: { Image(systemName: revealed ? "eye.slash" : "eye").frame(width: 44, height: 44) }
                        .buttonStyle(.borderless).foregroundStyle(Shell.accent)
                        .accessibilityLabel(Text(revealed ? "detail.hide" : "detail.show"))
                }
                Button {
                    // Local only and gone after a minute, so secrets do not linger or sync.
                    UIPasteboard.general.setItems([[UTType.plainText.identifier: value]], options: [.localOnly: true, .expirationDate: Date().addingTimeInterval(60)])
                    copied = true
                    Task { try? await Task.sleep(for: .seconds(1.5)); copied = false }
                } label: { Image(systemName: copied ? "checkmark" : "doc.on.doc").frame(width: 44, height: 44) }
                    .buttonStyle(.borderless).foregroundStyle(Shell.accent)
                    .accessibilityLabel(Text("detail.copy"))
            }
        }
        .padding(.vertical, 2)
    }
}
