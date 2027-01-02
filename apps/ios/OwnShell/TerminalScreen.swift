import OwnShellKit
import OwnShellSSH
import SwiftUI

/// Host keys seen at the first login, per team host and address (trust on first use, like the
/// desktop app). Not secret, but kept in the app's protected container.
enum HostKeys {
    private static var url: URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("host-keys.json")
    }

    private static func all() -> [String: String] {
        (try? Data(contentsOf: url)).flatMap { try? JSONDecoder().decode([String: String].self, from: $0) } ?? [:]
    }

    static func id(_ item: TeamProtocol.Item) -> String { "\(item.id)@\(item.field("hostname")):\(item.field("port"))" }
    static func get(_ id: String) -> String? { all()[id] }

    static func set(_ id: String, _ fingerprint: String?) {
        var keys = all()
        keys[id] = fingerprint
        guard let data = try? JSONEncoder().encode(keys) else { return }
        try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? data.write(to: url, options: [.atomic, .completeFileProtection])
    }

    /// Leaving a team forgets its hosts' keys; keys of the person's own hosts stay.
    static func clearTeam() {
        save(all().filter { $0.key.hasPrefix(PersonalItems.prefix) })
    }

    private static func save(_ keys: [String: String]) {
        guard let data = try? JSONEncoder().encode(keys) else { return }
        try? data.write(to: url, options: [.atomic, .completeFileProtection])
    }
}

extension TeamProtocol.Item {
    /// Login data for a host; fails with a reason when the phone cannot connect to it.
    func sshTarget(items: [TeamProtocol.Item], allowDeviceKey: Bool) -> Result<SSHTarget, TerminalProblem> {
        let auth: SSHTarget.Auth
        if field("auth_type") == "key" {
            guard let key = items.first(where: { $0.kind == "key" && $0.id == field("key_id") }) else { return .failure(.missingKey) }
            if key.isDeviceKey {
                guard allowDeviceKey, isPersonal, key.isPersonal else { return .failure(.missingKey) }
                let personal = PersonalItems.load()
                guard personal.contains(self), personal.contains(key),
                      let handle = Data(base64Encoded: key.field("device_key")) else { return .failure(.missingKey) }
                auth = .secureEnclave(handle: handle, publicKey: key.field("public_key"))
            } else {
                auth = .key(privateKey: key.field("private_key"), passphrase: key.field("passphrase"))
            }
        } else {
            auth = .password(field("password"))
        }
        return .success(SSHTarget(host: field("hostname"), port: Int(field("port")) ?? 22, username: field("username"), auth: auth))
    }
}

enum TerminalProblem: Error {
    case jumpHost, missingKey
    var message: LocalizedStringResource {
        switch self {
        case .jumpHost: "terminal.jumpHost"
        case .missingKey: "terminal.missingKey"
        }
    }
}

enum HostKeyProblem: Error {
    case unknown(id: String, destination: String, seen: String)
    case changed(id: String, destination: String, expected: String, seen: String)
}

/// Opens an SSH connection to a host, through its jump host if it has one.
enum HostConnection {
    static func open(_ item: TeamProtocol.Item, items: [TeamProtocol.Item], depth: Int = 0, allowDeviceKey: Bool = true) async throws -> SSHConnection {
        var jump: SSHConnection?
        if let jumpID = item.fields["jump_host_id"]?.string {
            // Missing (not shared with this device) or a loop of jump hosts.
            guard depth < 4, let jumpItem = items.first(where: { $0.kind == "host" && $0.id == jumpID }) else { throw TerminalProblem.jumpHost }
            let personalRoute = allowDeviceKey && item.isPersonal && PersonalItems.load().contains(item)
            jump = try await open(jumpItem, items: items, depth: depth + 1, allowDeviceKey: personalRoute)
        }
        do {
            let target = try item.sshTarget(items: items, allowDeviceKey: allowDeviceKey).get()
            let id = HostKeys.id(item)
            let known = HostKeys.get(id)
            do {
                return try await SSH.connect(target, knownHostKey: known, via: jump)
            } catch SSHFailure.hostKeyUnknown(let seen) {
                throw HostKeyProblem.unknown(id: id, destination: "\(target.host):\(target.port)", seen: seen)
            } catch SSHFailure.hostKeyChanged(let expected, let seen) {
                throw HostKeyProblem.changed(id: id, destination: "\(target.host):\(target.port)", expected: expected, seen: seen)
            }
        } catch {
            await jump?.close()
            throw error
        }
    }
}

/// Keeps a connection open while its screen is on the navigation stack (also while subfolders or
/// logs are pushed on top) and closes it when the screen is gone.
@Observable
final class OpenConnection<Value> {
    var value: Value?
    @ObservationIgnored private let close: (Value) async -> Void
    init(close: @escaping (Value) async -> Void) { self.close = close }
    deinit {
        guard let value else { return }
        let close = self.close
        Task { await close(value) }
    }
}

/// Why a connection failed, with an explicit approval for first-seen and changed host keys.
struct ConnectionErrorView: View {
    let error: Error?
    let item: TeamProtocol.Item
    let retry: () -> Void
    @State private var confirmNewKey = false

    var body: some View {
        Group {
            if case HostKeyProblem.unknown(_, let destination, let seen)? = error {
                ContentUnavailableView {
                    Label("terminal.hostKeyUnknown", systemImage: "lock.shield")
                } description: {
                    VStack {
                        Text(verbatim: destination)
                        Text("terminal.hostKeyUnknownHint \(seen)")
                    }.font(.footnote.monospaced())
                } actions: {
                    Button("terminal.trustHostKey") { confirmNewKey = true }.buttonStyle(ShellAction()).frame(maxWidth: 310)
                }
            } else if case HostKeyProblem.changed(_, let destination, let expected, let seen)? = error {
                ContentUnavailableView {
                    Label("terminal.hostKeyChanged", systemImage: "exclamationmark.shield")
                } description: {
                    VStack {
                        Text(verbatim: destination)
                        Text("terminal.hostKeyChangedHint \(expected) \(seen)")
                    }.font(.footnote.monospaced())
                } actions: {
                    Button("terminal.trustNewKey", role: .destructive) { confirmNewKey = true }.buttonStyle(ShellAction(destructive: true)).frame(maxWidth: 310)
                }
            } else if let problem = error as? TerminalProblem {
                ContentUnavailableView("terminal.failed", systemImage: "exclamationmark.triangle", description: Text(problem.message))
            } else {
                ContentUnavailableView {
                    Label("terminal.failed", systemImage: "exclamationmark.triangle")
                } description: {
                    Text(message)
                } actions: {
                    Button("terminal.reconnect", action: retry).buttonStyle(ShellAction()).frame(maxWidth: 280)
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Shell.canvas)
        .sheet(isPresented: $confirmNewKey) {
            if let approval = hostKeyApproval {
                ActionSheetView(title: trustTitle, icon: isChangedKey ? "exclamationmark.shield" : "lock.shield",
                                confirm: trustButton, destructive: isChangedKey, height: 340, perform: {
                    guard let current = hostKeyApproval, current.id == approval.id, current.fingerprint == approval.fingerprint else { return }
                    HostKeys.set(approval.id, approval.fingerprint)
                    retry()
                }) {
                    Text(verbatim: approval.destination).font(.headline)
                    Text(verbatim: approval.fingerprint).font(.footnote.monospaced()).textSelection(.enabled)
                    Text(trustMessage).font(.subheadline).foregroundStyle(Shell.muted)
                }
            }
        }
    }

    private var hostKeyApproval: (id: String, destination: String, fingerprint: String)? {
        switch error {
        case HostKeyProblem.unknown(let id, let destination, let seen)?: (id, destination, seen)
        case HostKeyProblem.changed(let id, let destination, _, let seen)?: (id, destination, seen)
        default: nil
        }
    }

    private var isChangedKey: Bool {
        if case HostKeyProblem.changed? = error { return true }
        return false
    }

    private var trustButton: LocalizedStringResource {
        isChangedKey ? "terminal.trustNewKey" : "terminal.approve"
    }

    private var trustTitle: LocalizedStringResource {
        isChangedKey ? "terminal.trustTitle" : "terminal.trustFirstTitle"
    }

    private var trustMessage: LocalizedStringResource {
        isChangedKey ? "terminal.trustMessage" : "terminal.trustFirstMessage"
    }

    private var message: LocalizedStringResource {
        switch error {
        case SSHFailure.unsupportedKey?: "terminal.badKey"
        case SSHFailure.deviceKey?: "enclave.unavailable"
        case SSHFailure.loginFailed?: "terminal.loginFailed"
        case DockerFailure.unavailable(let output)?: "docker.unavailable \(output)"
        case Tmux.unavailable?: "tabs.unavailable"
        case Tmux.missing?: "tabs.missing"
        case MoshFailure.unavailable?: "mosh.unavailable"
        case MoshFailure.unreachable?: "mosh.unreachable"
        case DockerFailure.shellUnavailable?: "docker.shellUnavailable"
        default: "terminal.unreachable \(item.field("hostname"))"
        }
    }
}

struct TerminalPane: View {
    @Environment(AppModel.self) private var model
    let item: TeamProtocol.Item
    var container: Container? = nil
    var tmux: Tmux.Request?
    var mosh = false
    let session: TerminalSession
    @State private var bookmarkFailed = false
    @State private var suggesting = false
    @State private var showSetup = false

    private var snippets: [TeamProtocol.Item] {
        model.items.filter { $0.kind == "snippet" }.sorted { $0.title.localizedStandardCompare($1.title) == .orderedAscending }
    }

    var body: some View {
        TerminalRepresentable(session: session, fontSize: model.terminalSize)
            .padding(.horizontal, 12).padding(.top, 12)
            .ignoresSafeArea(.container, edges: .bottom)
            .overlay { overlay }
            .safeAreaInset(edge: .top, spacing: 0) {
                if session.state == .connected, tmux == .automatic, session.tmuxName == nil {
                    DisclosureGroup(isExpanded: $showSetup) {
                        Text("tabs.setup").frame(maxWidth: .infinity, alignment: .leading).padding(.vertical, 6)
                    } label: {
                        Label("tabs.temporary", systemImage: "exclamationmark.triangle")
                            .foregroundStyle(Shell.warning)
                    }
                    .font(.footnote).padding(.horizontal, 16).padding(.vertical, 8)
                    .background(Shell.panel).accessibilityIdentifier("temporarySSH")
                }
            }
            .shellPage()
            .shellTitle(container?.name ?? item.title, subtitle: subtitle)
            .alert("record.error", isPresented: $bookmarkFailed) { Button("common.cancel", role: .cancel) {} }
            .sheet(isPresented: $suggesting, onDismiss: {
                if session.state == .connected { _ = session.view.becomeFirstResponder() }
            }) {
                TerminalSuggestions(item: item, session: session)
            }
            .toolbar {
                ToolbarItemGroup(placement: .topBarTrailing) {
                    if session.state == .connected, container == nil {
                        Button("suggest.title", systemImage: "text.append") {
                            _ = session.view.resignFirstResponder()
                            suggesting = true
                        }.accessibilityIdentifier("terminalSuggestions")
                    }
                    if !snippets.isEmpty && session.state == .connected {
                        Menu {
                            ForEach(snippets) { snippet in
                                Button(snippet.title) { session.type(snippet.field("command")) }
                            }
                        } label: { Image(systemName: "chevron.left.forwardslash.chevron.right") }
                            .accessibilityLabel(Text("terminal.snippets"))
                    }
                    if session.state != .connected && session.state != .connecting {
                        Button { connect() } label: { Image(systemName: "arrow.clockwise") }
                            .accessibilityLabel(Text("terminal.reconnect"))
                    }
                }
            }
            .onChange(of: session.state, initial: true) { _, state in
                if state == .connected {
                    _ = session.view.becomeFirstResponder()
                }
                else if state != .connecting { _ = session.view.resignFirstResponder() }
            }
            .onAppear {
                if session.state == .connecting { connect() }
            }
            .onDisappear { _ = session.view.resignFirstResponder() }
    }

    @ViewBuilder private var overlay: some View {
        switch session.state {
        case .connecting:
            ProgressView("terminal.connecting").padding().background(Shell.panel, in: .rect(cornerRadius: 12))
        case .connected:
            EmptyView()
        case .closed:
            ContentUnavailableView {
                Label("terminal.closed", systemImage: "powerplug")
            } actions: {
                Button("terminal.reconnect") { connect() }.buttonStyle(ShellAction()).frame(maxWidth: 280)
            }
            .background(Shell.canvas)
        case .failed:
            ConnectionErrorView(error: session.error, item: item, retry: connect).background(Shell.canvas)
        }
    }

    private var subtitle: String {
        if container != nil { return item.title + " · Docker" }
        if session.tmuxName != nil, session.state == .connected {
            return String(localized: "tabs.persistent")
        }
        let transport = mosh ? "Mosh" : "SSH"
        return item.field("username") + " · " + transport + (session.title.isEmpty ? "" : " · " + session.title)
    }

    private func connect() {
        let items = model.items
        guard !model.locked, !item.filesOnly, items.contains(item) else { return }
        session.start(container: container, tmux: tmux, moshHost: mosh ? item.field("hostname") : nil, onAttached: { name in
            guard !model.locked, model.items.contains(item) else { return }
            do { try TmuxBookmark.remember(name, on: item) }
            catch { bookmarkFailed = true }
        }) { [item] in
            try await HostConnection.open(item, items: items)
        }
    }
}

private struct TerminalRepresentable: UIViewRepresentable {
    let session: TerminalSession

    let fontSize: Int
    @Environment(\.colorScheme) private var scheme

    func makeUIView(context: Context) -> UIView {
        session.view
    }

    func updateUIView(_ uiView: UIView, context: Context) {
        let view = session.view
        let traits = UITraitCollection(userInterfaceStyle: scheme == .dark ? .dark : .light)
        let background = UIColor(Shell.canvas).resolvedColor(with: traits)
        if view.font.pointSize != CGFloat(fontSize) {
            view.font = .monospacedSystemFont(ofSize: CGFloat(fontSize), weight: .regular)
        }
        view.backgroundColor = background
        view.nativeBackgroundColor = background
        view.nativeForegroundColor = UIColor(Shell.terminalText).resolvedColor(with: traits)
        view.caretColor = UIColor(Shell.orange)
        view.caretTextColor = background
        view.inputAccessoryView?.backgroundColor = UIColor(Shell.panel).resolvedColor(with: traits)
    }
}
