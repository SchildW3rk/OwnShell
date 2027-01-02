import OwnShellKit
import SwiftUI

enum WorkspaceTab: CaseIterable {
    case hosts, tools, vault, settings

    var title: LocalizedStringResource {
        switch self {
        case .hosts: "kind.hosts"
        case .tools: "tools.title"
        case .vault: "tab.vault"
        case .settings: "tab.settings"
        }
    }

    var symbol: String {
        switch self {
        case .hosts: "server.rack"
        case .tools: "wrench.and.screwdriver"
        case .vault: "lock.shield"
        case .settings: "gearshape"
        }
    }
}

enum WorkspaceSheet: String, Identifiable {
    case join, pending, removed, newHost, newKey, importHost, leave, support
    var id: String { rawValue }
}

enum WorkspaceRoute: Hashable {
    case resume(TmuxBookmark)
    case tool(WorkspaceTool)
    case detail(String), terminal(String), files(String), tunnels(String), group(VaultGroup)
}

struct MainView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.horizontalSizeClass) private var width
    @State private var tab = WorkspaceTab.hosts
    @State private var path: [WorkspaceRoute] = []
    @State private var sheet: WorkspaceSheet?

    private var firstLaunch: Bool { model.config == nil && model.personal.isEmpty }

    var body: some View {
        Group {
            if width == .regular && UIDevice.current.userInterfaceIdiom == .pad && !firstLaunch {
                NavigationSplitView {
                    home
                } detail: {
                    NavigationStack {
                        if let route = path.last {
                            destination(route)
                        } else {
                            ContentUnavailableView("detail.choose", systemImage: tab.symbol)
                        }
                    }.id(path.last)
                }
            } else {
                NavigationStack(path: $path) {
                    home.navigationDestination(for: WorkspaceRoute.self, destination: destination)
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
            case .importHost: HostImportView()
            case .support: SupportSheet()
            case .leave:
                ActionSheetView(title: "vault.leaveTitle", icon: "person.2.slash", confirm: "vault.leave", destructive: true, perform: {
                    path.removeAll()
                    model.leave()
                }) {
                    Text(verbatim: model.config?.teamName ?? "").font(.headline)
                    if model.snapshot?.items.contains(where: { $0.kind == "host" && ServeShare.record($0).exists }) == true {
                        Text("serve.removal").font(.footnote).foregroundStyle(Shell.warning)
                    }
                    Text("vault.leaveMessage").foregroundStyle(Shell.muted)
                }
            }
        }
        .onChange(of: model.config?.status, initial: true) { _, status in
            switch status {
            case .pending?: sheet = .pending
            case .removed?:
                path.removeAll()
                sheet = .removed
            default:
                if sheet == .join || sheet == .pending || sheet == .removed { sheet = nil }
            }
        }
        .onChange(of: model.pendingInvite?.id, initial: true) { _, invite in
            if invite != nil && model.config == nil { sheet = .join }
        }
        .onChange(of: model.shortcut, initial: true) { _, shortcut in
            guard let shortcut else { return }
            model.shortcut = nil
            // A shortcut must never dismiss an open editor or start a connection.
            guard path.isEmpty, sheet == nil else { return }
            tab = shortcut == "hosts" ? .hosts : .tools
            if let tool = WorkspaceTool(rawValue: shortcut) { show(.tool(tool)) }
        }
        .onChange(of: firstLaunch) { if firstLaunch { tab = .hosts } }
        .task(id: model.config?.status) {
            while !Task.isCancelled, let status = model.config?.status, status != .removed {
                await model.refresh()
                try? await Task.sleep(for: .seconds(status == .pending ? 5 : 60))
            }
        }
    }

    private var home: some View {
        Group {
            switch tab {
            case .hosts:
                if firstLaunch { FirstHostView(sheet: $sheet) }
                else { HostsView(sheet: $sheet, show: show) }
            case .tools: ToolsView(show: show)
            case .vault: VaultView(sheet: $sheet, show: show)
            case .settings: SettingsView(sheet: $sheet)
            }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) { tabs }
        .background(Shell.canvas.ignoresSafeArea())
        .toolbar(.hidden, for: .navigationBar)
    }

    private func show(_ route: WorkspaceRoute) { path = [route] }

    @ViewBuilder private func destination(_ route: WorkspaceRoute) -> some View {
        switch route {
        case .tool(.database): DatabaseScreen()
        case .tool(.api): APIClientView()
        case .tool(.s3): S3Browser()
        case .tool(.alerts): ServerAlerts()
        case .group(let group): VaultItems(group: group)
        case .resume(let bookmark):
            if let item = model.items.first(where: bookmark.matches) {
                TerminalScreen(item: item, bookmark: bookmark)
            } else {
                ContentUnavailableView("item.missing", systemImage: "questionmark.folder")
            }
        case .detail(let id), .terminal(let id), .files(let id), .tunnels(let id):
            if let item = model.items.first(where: { $0.key == id }) {
                switch route {
                case .terminal where item.kind == "host" && !item.filesOnly: TerminalScreen(item: item)
                case .files where item.kind == "host": FilesScreen(item: item)
                case .tunnels where item.kind == "host" && !item.filesOnly: TunnelView(item: item)
                default: ItemDetailView(item: item) { path.removeAll() }
                }
            } else {
                ContentUnavailableView("item.missing", systemImage: "questionmark.folder")
            }
        }
    }

    private var tabs: some View {
        HStack(spacing: 0) {
            ForEach(WorkspaceTab.allCases, id: \.self) { entry in
                Button { path.removeAll(); tab = entry } label: {
                    VStack(spacing: 5) {
                        Image(systemName: entry.symbol).font(.system(size: 21, weight: .medium))
                        Text(entry.title).font(.caption2.weight(.medium))
                    }
                    .frame(maxWidth: .infinity, minHeight: 55)
                    .foregroundStyle(tab == entry ? Shell.accent : Shell.muted)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(tab == entry ? .isSelected : [])
            }
        }
        .padding(.top, 5)
        .overlay(alignment: .top) { Rectangle().fill(Shell.line).frame(height: 0.6) }
        .background(Shell.panel.ignoresSafeArea(edges: .bottom))
    }
}

struct FirstHostView: View {
    @Binding var sheet: WorkspaceSheet?

    var body: some View {
        GeometryReader { bounds in
            ScrollView {
                VStack(spacing: 0) {
                    Spacer(minLength: 80)
                    Image("Badge").resizable().frame(width: 100, height: 100).accessibilityHidden(true)
                        .background(ShellGrid(centered: true).frame(width: bounds.size.width, height: 288))
                    Text(verbatim: "OwnShell").font(.largeTitle.bold()).tracking(-1).padding(.top, 23)
                    MakerLink()
                    Spacer(minLength: 52)
                    VStack(alignment: .leading, spacing: 0) {
                        Text("start.title").font(.title.bold()).tracking(-0.65)
                        Text("start.summary").foregroundStyle(Shell.muted).padding(.top, 8)
                        Button("start.add", systemImage: "plus") { sheet = .newHost }
                            .buttonStyle(ShellAction()).padding(.top, 24).accessibilityIdentifier("addHostRow")
                        Button("start.import", systemImage: "qrcode.viewfinder") { sheet = .importHost }
                            .buttonStyle(ShellAction(primary: false)).padding(.top, 12)
                    }.padding(.horizontal, 25)
                    Button("main.joinTeam", systemImage: "person.2") { sheet = .join }
                        .font(.subheadline.weight(.medium)).frame(minHeight: 44)
                        .accessibilityIdentifier("joinTeamRow").padding(.top, 36).padding(.bottom, 16)
                }
                .frame(maxWidth: 560, minHeight: bounds.size.height)
                .frame(maxWidth: .infinity)
            }.scrollBounceBehavior(.basedOnSize)
        }
    }
}

struct HostsView: View {
    @Environment(AppModel.self) private var model
    @Binding var sheet: WorkspaceSheet?
    let show: (WorkspaceRoute) -> Void
    @State private var search = ""
    @State private var bookmarks: [TmuxBookmark] = []
    @State private var storageError = false

    private struct RecentTerminal {
        let host: TeamProtocol.Item
        let label: String
        let route: WorkspaceRoute
    }

    private var recent: [RecentTerminal] {
        let active = model.terminals.first { $0.id == model.lastTabID && $0.session.state == .connected }
        var result: [RecentTerminal] = []
        let available = hosts
        if let active, let host = available.first(where: { $0.key == active.host }) {
            result.append(RecentTerminal(host: host, label: active.label, route: .terminal(host.key)))
        }
        for entry in bookmarks {
            if active?.host == entry.host && active?.sessionName == entry.name { continue }
            guard let host = available.first(where: entry.matches) else { continue }
            result.append(RecentTerminal(host: host, label: "tmux · " + entry.name, route: .resume(entry)))
        }
        return result
    }

    @ViewBuilder private var resumeSection: some View {
        let sessions = recent
        if let latest = sessions.first {
            VStack(spacing: 0) {
                resumeButton(latest).accessibilityIdentifier("resumeTerminal")
                if sessions.count > 1 {
                    DisclosureGroup("resume.more \(sessions.count - 1)") {
                        ForEach(sessions.dropFirst(), id: \.route) { entry in
                            resumeButton(entry)
                        }
                    }
                    .font(.subheadline).padding(.horizontal, 16).padding(.bottom, 12)
                    .accessibilityIdentifier("moreTerminals")
                }
            }.background(Shell.orange.opacity(0.09), in: .rect(cornerRadius: 12)).padding(.top, 16)
        }
    }

    private func resumeButton(_ entry: RecentTerminal) -> some View {
        Button { show(entry.route) } label: {
            HStack(spacing: 12) {
                Image(systemName: "play.fill").foregroundStyle(Shell.accent)
                VStack(alignment: .leading, spacing: 4) {
                    Text("resume.title").font(.headline)
                    Text(verbatim: entry.host.title + " · " + entry.label)
                        .font(.caption.monospaced()).foregroundStyle(Shell.muted)
                        .lineLimit(1).truncationMode(.middle)
                }
                Spacer()
                Image(systemName: "arrow.up.right").foregroundStyle(Shell.accent)
            }.padding(16).contentShape(Rectangle())
        }.buttonStyle(.plain)
        .contextMenu {
            if case .resume(let bookmark) = entry.route {
                Button("resume.hide", systemImage: "eye.slash") {
                    do {
                        try TmuxBookmark.forget(on: entry.host, name: bookmark.name)
                        bookmarks.removeAll { $0 == bookmark }
                    } catch { storageError = true }
                }
            }
        }
    }

    private var hosts: [TeamProtocol.Item] {
        model.items.filter { $0.kind == "host" && $0.matches(search) }.sorted { $0.title.localizedStandardCompare($1.title) == .orderedAscending }
    }

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                ShellHeader(title: "kind.hosts") {
                    Menu {
                        Button("main.addHost", systemImage: "server.rack") { sheet = .newHost }
                        Button("start.import", systemImage: "qrcode.viewfinder") { sheet = .importHost }
                        Button("main.addKey", systemImage: "key") { sheet = .newKey }
                    } label: { Image(systemName: "plus").shellIcon() }
                    .accessibilityLabel("main.add").accessibilityIdentifier("addMenu")
                }
                ShellSearch(title: "hosts.search", text: $search)
                TeamNotice()
                let all = hosts
                if !model.tunnels.isEmpty || !model.interruptedTunnels.isEmpty {
                    ForEach(all, id: \.key) { host in
                        let active = model.tunnels.filter { $0.item == host }.count
                        let interrupted = model.interruptedTunnels.filter { $0.host == host.key }.count
                        if active + interrupted > 0 {
                            Button { show(.tunnels(host.key)) } label: {
                                HStack(spacing: 12) {
                                    Image(systemName: "link").foregroundStyle(active > 0 ? Shell.success : Shell.warning)
                                    VStack(alignment: .leading, spacing: 4) {
                                        Text("tunnel.title").font(.headline)
                                        Text(verbatim: host.title).font(.footnote).foregroundStyle(Shell.muted)
                                    }
                                    Spacer()
                                    VStack(alignment: .trailing, spacing: 4) {
                                        if active > 0 { Text("tunnel.count \(active)").foregroundStyle(Shell.success) }
                                        if interrupted > 0 { Text("tunnel.pausedCount \(interrupted)").foregroundStyle(Shell.warning) }
                                    }.font(.caption.monospaced())
                                    Image(systemName: "chevron.right").font(.caption).foregroundStyle(Shell.muted)
                                }.padding(.vertical, 12).shellRow(height: 72)
                            }.buttonStyle(.plain).accessibilityIdentifier("hostTunnels")
                        }
                    }
                }
                if search.isEmpty { resumeSection }
                let other = all.filter { !model.favorites.contains($0.id) }
                group(String(localized: "hosts.favorites"), all.filter { model.favorites.contains($0.id) })
                group(String(localized: "section.myHosts"), other.filter(\.isPersonal))
                if let team = model.snapshot {
                    group(String(localized: "section.team") + " · " + team.teamName, other.filter { !$0.isPersonal })
                }
                if all.isEmpty {
                    if !search.isEmpty {
                        ContentUnavailableView.search(text: search)
                    } else {
                        Button("start.add", systemImage: "plus") { sheet = .newHost }
                            .buttonStyle(ShellAction()).padding(.top, 24).accessibilityIdentifier("addHostRow")
                    }
                }
            }
            .padding(.horizontal, 21).padding(.bottom, 16)
        }
        .scrollDismissesKeyboard(.interactively)
        .onAppear {
            do { bookmarks = try TmuxBookmark.all(in: model.items) }
            catch { storageError = true }
        }
        .alert("record.error", isPresented: $storageError) { Button("common.cancel", role: .cancel) {} }
        .refreshable { await model.refresh() }
    }

    @ViewBuilder private func group(_ title: String, _ items: [TeamProtocol.Item]) -> some View {
        if !items.isEmpty {
            Text(verbatim: title).shellSection()
            ForEach(items) { host in
                HStack(spacing: 12) {
                    Button { show(.detail(host.key)) } label: {
                        HStack(spacing: 13) {
                            Image(systemName: host.isPersonal ? "server.rack" : "person.2")
                                .font(.system(size: 19, weight: .medium)).frame(width: 24)
                            VStack(alignment: .leading, spacing: 5) {
                                Text(verbatim: host.title).font(.headline).lineLimit(2)
                                Text(verbatim: host.address).font(.caption.monospaced())
                                    .foregroundStyle(Shell.muted).lineLimit(1).truncationMode(.middle)
                            }
                        }
                        .frame(maxWidth: .infinity, minHeight: 60, alignment: .leading).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .contextMenu { FavoriteButton(item: host) }
                    Button {
                        show(host.filesOnly ? .files(host.key) : .terminal(host.key))
                    } label: {
                        Image(systemName: host.filesOnly ? "folder" : "terminal")
                            .font(.system(size: 18, weight: .medium))
                            .frame(width: 44, height: 44).background(Shell.orange.opacity(0.09), in: .rect(cornerRadius: 10))
                    }.foregroundStyle(Shell.accent).accessibilityLabel(Text(host.filesOnly ? "detail.files" : "detail.connect") + Text(verbatim: " · " + host.title))
                }
                .shellRow(height: 74)
            }
        }
    }
}

struct FavoriteButton: View {
    @Environment(AppModel.self) private var model
    let item: TeamProtocol.Item

    var body: some View {
        let active = model.favorites.contains(item.id)
        Button {
            if active { model.favorites.remove(item.id) } else { model.favorites.insert(item.id) }
        } label: {
            Label(active ? "hosts.unfavorite" : "hosts.favorite", systemImage: active ? "star.fill" : "star")
                .foregroundStyle(Shell.accent)
        }
    }
}

struct TeamNotice: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        if model.config?.status == .member {
            if let message = model.message {
                Label { Text(message) } icon: { Image(systemName: "exclamationmark.triangle") }
                    .foregroundStyle(Shell.warning).padding(.top, 12)
            } else if model.snapshot == nil {
                ProgressView().frame(maxWidth: .infinity).padding()
            }
            if let invalid = model.snapshot?.invalid, invalid > 0 {
                Text("vault.invalid \(invalid)").foregroundStyle(Shell.warning).padding(.top, 12)
            }
        }
    }
}
