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
    func sshTarget(items: [TeamProtocol.Item]) -> Result<SSHTarget, TerminalProblem> {
        let auth: SSHTarget.Auth
        if field("auth_type") == "key" {
            guard let key = items.first(where: { $0.kind == "key" && $0.id == field("key_id") }) else { return .failure(.missingKey) }
            auth = .key(privateKey: key.field("private_key"), passphrase: key.field("passphrase"))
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
    static func open(_ item: TeamProtocol.Item, items: [TeamProtocol.Item], depth: Int = 0) async throws -> SSHConnection {
        var jump: SSHConnection?
        if let jumpID = item.fields["jump_host_id"]?.string {
            // Missing (not shared with this device) or a loop of jump hosts.
            guard depth < 4, let jumpItem = items.first(where: { $0.kind == "host" && $0.id == jumpID }) else { throw TerminalProblem.jumpHost }
            jump = try await open(jumpItem, items: items, depth: depth + 1)
        }
        do {
            let target = try item.sshTarget(items: items).get()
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
                    Button("terminal.trustHostKey") { confirmNewKey = true }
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
                    Button("terminal.trustNewKey", role: .destructive) { confirmNewKey = true }
                }
            } else if let problem = error as? TerminalProblem {
                ContentUnavailableView("terminal.failed", systemImage: "exclamationmark.triangle", description: Text(problem.message))
            } else {
                ContentUnavailableView {
                    Label("terminal.failed", systemImage: "exclamationmark.triangle")
                } description: {
                    Text(message)
                } actions: {
                    Button("terminal.reconnect", action: retry).buttonStyle(.borderedProminent)
                }
            }
        }
        .confirmationDialog(trustTitle, isPresented: $confirmNewKey, titleVisibility: .visible) {
            Button(trustButton, role: isChangedKey ? .destructive : nil) {
                guard let approval = hostKeyApproval else { return }
                HostKeys.set(approval.id, approval.fingerprint)
                retry()
            }
        } message: {
            Text(trustMessage)
        }
    }

    private var hostKeyApproval: (id: String, fingerprint: String)? {
        switch error {
        case HostKeyProblem.unknown(let id, _, let seen)?: (id, seen)
        case HostKeyProblem.changed(let id, _, _, let seen)?: (id, seen)
        default: nil
        }
    }

    private var isChangedKey: Bool {
        if case HostKeyProblem.changed? = error { return true }
        return false
    }

    private var trustButton: LocalizedStringResource {
        isChangedKey ? "terminal.trustNewKey" : "terminal.trustHostKey"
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
        case SSHFailure.loginFailed?: "terminal.loginFailed"
        case DockerFailure.unavailable(let output)?: "docker.unavailable \(output)"
        default: "terminal.unreachable \(item.field("hostname"))"
        }
    }
}

struct TerminalScreen: View {
    @Environment(AppModel.self) private var model
    let item: TeamProtocol.Item
    @State private var session = TerminalSession()

    private var snippets: [TeamProtocol.Item] {
        model.items.filter { $0.kind == "snippet" }.sorted { $0.title.localizedStandardCompare($1.title) == .orderedAscending }
    }

    var body: some View {
        TerminalRepresentable(session: session)
            .ignoresSafeArea(.container, edges: .bottom)
            .overlay { overlay }
            .navigationTitle(session.title.isEmpty ? item.title : session.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItemGroup(placement: .topBarTrailing) {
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
            .onChange(of: session.state) { _, state in
                if state == .connected { _ = session.view.becomeFirstResponder() }
                else if state != .connecting { session.view.resignFirstResponder() }
            }
            .onAppear { connect() }
            .onDisappear { session.stop() }
    }

    @ViewBuilder private var overlay: some View {
        switch session.state {
        case .connecting:
            ProgressView("terminal.connecting").padding().background(.regularMaterial, in: .rect(cornerRadius: 12))
        case .connected:
            EmptyView()
        case .closed:
            ContentUnavailableView {
                Label("terminal.closed", systemImage: "powerplug")
            } actions: {
                Button("terminal.reconnect") { connect() }.buttonStyle(.borderedProminent)
            }
            .background(.regularMaterial)
        case .failed:
            ConnectionErrorView(error: session.error, item: item, retry: connect).background(.regularMaterial)
        }
    }

    private func connect() {
        let items = model.items
        session.start { [item] in try await HostConnection.open(item, items: items) }
    }
}

private struct TerminalRepresentable: UIViewRepresentable {
    let session: TerminalSession

    func makeUIView(context: Context) -> UIView {
        let view = session.view
        view.backgroundColor = .systemBackground
        view.nativeBackgroundColor = .systemBackground
        view.nativeForegroundColor = .label
        DispatchQueue.main.async { _ = view.becomeFirstResponder() }
        return view
    }

    func updateUIView(_ view: UIView, context: Context) {}
}
