import OwnShellKit
import OwnShellSSH
import SwiftUI

struct TmuxBookmark: Codable, Hashable {
    let host: String
    let revision: Int64
    let name: String
    let saved: Date

    static func record(personal: Bool) -> LocalRecord<Self> {
        LocalRecord("lastTmux", service: personal ? PersonalItems.service : Store.service)
    }

    func matches(_ item: TeamProtocol.Item) -> Bool {
        item.kind == "host" && !item.filesOnly && item.key == host && revision == item.updatedAt && Tmux.valid(name)
    }

    static func latest(in items: [TeamProtocol.Item]) throws -> Self? {
        try [true, false].compactMap { personal -> Self? in
            guard let saved = try record(personal: personal).load(),
                  items.contains(where: { $0.isPersonal == personal && saved.matches($0) }) else { return nil }
            return saved
        }.max { $0.saved < $1.saved }
    }
}

@MainActor
struct ShellTab: Identifiable {
    let id = UUID()
    let host: String
    let revision: Int64
    let number: Int
    let tmux: String?
    let resume: Bool
    let mosh: Bool
    let session = TerminalSession()

    var label: String { tmux.map { "tmux · " + $0 } ?? (mosh ? "Mosh \(number)" : "SSH \(number)") }
}

struct TerminalScreen: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let item: TeamProtocol.Item
    var container: Container? = nil
    var bookmark: TmuxBookmark?
    @State private var active: UUID?
    @State private var adding = false
    @State private var closing: ShellTab?
    @State private var dockerTerminal = TerminalSession()

    var body: some View {
        if let container {
            TerminalPane(item: item, container: container, session: dockerTerminal)
                .onDisappear { dockerTerminal.stop() }
        } else {
            VStack(spacing: 0) {
                if let tab = model.terminals.first(where: { $0.id == active }),
                   let host = model.items.first(where: { $0.key == tab.host && $0.updatedAt == tab.revision }) {
                    tabBar
                    TerminalPane(item: host, tmux: tab.tmux, resume: tab.resume, mosh: tab.mosh, session: tab.session).id(tab.id)
                        .sheet(isPresented: $adding) {
                            NewTerminal(host: host, session: tab.session) { name, resume, mosh in
                                open(host, tmux: name, resume: resume, mosh: mosh)
                            }
                        }
                }
            }
            .background(Shell.canvas)
            .onAppear {
                if active == nil {
                    if let bookmark, bookmark.matches(item) {
                        open(item, tmux: bookmark.name, resume: true)
                    } else if let last = model.terminals.first(where: { $0.id == model.lastTabID && $0.host == item.key }) {
                        active = last.id
                    } else if let tab = model.terminals.last(where: { $0.host == item.key }) { active = tab.id }
                    else { open(item) }
                }
            }
            .onChange(of: active) { _, id in model.lastTabID = id }
            .onChange(of: model.terminals.map(\.id)) { _, ids in
                if let active, !ids.contains(active) {
                    if let last = ids.last { self.active = last } else { dismiss() }
                }
            }
            .sheet(item: $closing) { tab in
                ActionSheetView(title: "tabs.close", icon: "terminal", confirm: "quick.close", destructive: true, height: 260, perform: {
                    tab.session.stop()
                    model.terminals.removeAll { $0.id == tab.id }
                }) {
                    Text(verbatim: title(tab)).font(.headline)
                    Text(tab.tmux == nil ? "tabs.endHint" : "tabs.detachHint").foregroundStyle(Shell.muted)
                }
            }
        }
    }

    private func title(_ tab: ShellTab) -> String {
        (model.items.first { $0.key == tab.host }?.title ?? "") + " · " + tab.label
    }

    private var tabBar: some View {
        HStack(spacing: 0) {
            ScrollViewReader { reader in
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        ForEach(model.terminals) { tab in
                            let selected = active == tab.id
                            HStack(spacing: 0) {
                                Button {
                                    active = tab.id
                                } label: {
                                    HStack(spacing: 7) {
                                        Circle().fill(tab.session.state == .connected ? Shell.success : Shell.muted).frame(width: 6, height: 6)
                                        Text(verbatim: Set(model.terminals.map(\.host)).count == 1 ? tab.label : title(tab))
                                            .lineLimit(1).truncationMode(.middle).frame(maxWidth: 200)
                                    }.padding(.leading, 12).frame(minHeight: 44)
                                }
                                .accessibilityLabel(Text(verbatim: title(tab)))
                                .accessibilityAddTraits(selected ? .isSelected : [])
                                Button { closing = tab } label: { Image(systemName: "xmark").frame(width: 44, height: 44) }
                                    .accessibilityLabel(Text("quick.close") + Text(verbatim: " " + title(tab)))
                            }
                            .font(.caption.monospaced()).foregroundStyle(selected ? Shell.accent : Shell.muted)
                            .background(selected ? Shell.orange.opacity(0.1) : Shell.panel, in: .rect(cornerRadius: 9))
                            .id(tab.id)
                        }
                    }
                }
                .onChange(of: active, initial: true) { _, id in if let id { reader.scrollTo(id) } }
            }
            Button { adding = true } label: { Image(systemName: "plus").shellIcon() }
                .accessibilityLabel("tabs.add").accessibilityIdentifier("newTerminal")
        }.padding(.horizontal, 12).padding(.bottom, 6)
    }

    private func open(_ host: TeamProtocol.Item, tmux: String? = nil, resume: Bool = false, mosh: Bool = false) {
        guard !host.filesOnly, model.items.contains(host), !model.locked else { return }
        if let tmux, let existing = model.terminals.first(where: { $0.host == host.key && $0.tmux == tmux }) {
            if existing.session.state == .connected || existing.session.state == .connecting {
                active = existing.id
                return
            }
            model.terminals.removeAll { $0.id == existing.id }
        }
        let number = (model.terminals.map(\.number).max() ?? 0) + 1
        let tab = ShellTab(host: host.key, revision: host.updatedAt, number: number, tmux: tmux, resume: resume, mosh: mosh)
        model.terminals.append(tab)
        active = tab.id
    }
}

private struct NewTerminal: View {
    @Environment(\.dismiss) private var dismiss
    let host: TeamProtocol.Item
    let session: TerminalSession
    let open: (String?, Bool, Bool) -> Void
    @State private var name = ""
    @State private var existing: [String] = []
    @State private var failed = false

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    Text(verbatim: host.subtitle).font(.footnote.monospaced()).foregroundStyle(Shell.muted)
                    Button("tabs.plain", systemImage: "terminal") { dismiss(); open(nil, false, false) }
                        .buttonStyle(ShellAction(primary: false)).accessibilityIdentifier("plainTerminal")
                    let direct = host.fields["jump_host_id"]?.string == nil
                    Button("mosh.open", systemImage: "antenna.radiowaves.left.and.right") { dismiss(); open(nil, false, true) }
                        .buttonStyle(ShellAction(primary: false)).disabled(!direct).accessibilityIdentifier("moshTerminal")
                    Text(direct ? "mosh.hint" : "mosh.direct").font(.footnote).foregroundStyle(Shell.muted)
                    Text(verbatim: "tmux").shellSection()
                    Text(failed ? "tabs.unavailable" : "tabs.hint").font(.footnote).foregroundStyle(failed ? Shell.warning : Shell.muted)
                    TextField("tabs.name", text: $name).font(.body.monospaced())
                        .textInputAutocapitalization(.never).autocorrectionDisabled().accessibilityIdentifier("tmuxName")
                        .padding(14).background(Shell.control, in: .rect(cornerRadius: 10))
                    if !name.isEmpty && !Tmux.valid(name) { Text("tabs.invalid").font(.caption).foregroundStyle(Shell.warning) }
                    Button("tabs.attach", systemImage: "rectangle.on.rectangle") { dismiss(); open(name, false, false) }
                        .disabled(!Tmux.valid(name)).buttonStyle(ShellAction()).accessibilityIdentifier("tmuxAttach")
                    ForEach(existing, id: \.self) { value in
                        Button { dismiss(); open(value, true, false) } label: {
                            Label(value, systemImage: "arrow.turn.down.right").frame(maxWidth: .infinity, alignment: .leading)
                        }.shellRow()
                    }
                }.padding(21)
            }
            .shellPage().navigationTitle("tabs.add")
            .toolbar { Button("common.cancel") { dismiss() } }
            .task {
                guard session.state == .connected, !session.isMosh else { return }
                do { existing = try await session.tmuxNames() }
                catch { if !Task.isCancelled { failed = true } }
            }
        }.presentationDetents([.large])
    }
}
