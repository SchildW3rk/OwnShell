import OwnShellKit
import OwnShellSSH
import SwiftUI

struct ServeView: View {
    private struct Change: Identifiable {
        let share: ServeShare
        let starting: Bool
        var id: String { share.id }
    }

    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let host: TeamProtocol.Item
    @State private var status: ServeStatus?
    @State private var records: [ServeShare] = []
    @State private var port = "8443"
    @State private var target = ""
    @State private var secure = false
    @State private var choosing = false
    @State private var confirmation: Change?
    @State private var error: Error?
    @State private var work: Task<Void, Never>?
    @FocusState private var focused: Bool

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                if work != nil {
                    ProgressView("serve.checking").frame(maxWidth: .infinity).padding(.top, 40)
                } else if let error {
                    if error is HostKeyProblem || error is SSHFailure || error is TerminalProblem {
                        ConnectionErrorView(error: error, item: host) { refresh() }
                    } else {
                        Label("serve.failed", systemImage: "exclamationmark.triangle").font(.headline)
                            .foregroundStyle(Shell.warning)
                        Text(message(error)).foregroundStyle(Shell.muted)
                        Button("server.retry") { refresh() }.buttonStyle(ShellAction(primary: false))
                    }
                } else if let status {
                    ForEach(records) { share in
                        shareRow(share, active: status.state(of: share) == .active)
                    }
                    if status.httpsEnabled {
                        form(status)
                    } else {
                        Text("serve.certificates").foregroundStyle(Shell.warning)
                    }
                    Text("serve.hint").font(.footnote).foregroundStyle(Shell.muted)
                }
            }.padding(21).frame(maxWidth: .infinity, alignment: .leading)
        }
        .scrollDismissesKeyboard(.interactively)
        .shellPage().shellTitle("Tailscale Serve", subtitle: host.title)
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button("server.retry", systemImage: "arrow.clockwise") { refresh() }
                    .disabled(work != nil).accessibilityIdentifier("serveRefresh")
            }
            ToolbarItem(placement: .keyboard) { Button("tunnel.done") { focused = false } }
        }
        .onAppear { refresh() }
        .onDisappear { work?.cancel() }
        .onChange(of: model.items.contains(host)) { if !model.items.contains(host) { dismiss() } }
        .sheet(isPresented: $choosing) {
            ServerPicker(host: host, title: "services.title", icon: "network", load: { connection in
                try await ServerService.list(on: connection).filter { $0.host == "127.0.0.1" }
            }, name: { service in
                service.container ?? String(localized: "services.hostPort \(service.port)")
            }, detail: { "127.0.0.1:\($0.port)" }) { service in
                target = String(service.port)
                secure = [443, 8443, 9443].contains(service.port)
            }
        }
        .sheet(item: $confirmation) { change in
            ActionSheetView(title: change.starting ? "serve.review" : "serve.endTitle",
                            icon: "network", confirm: change.starting ? "serve.start" : "serve.stop",
                            destructive: !change.starting, height: change.starting ? 470 : 330,
                            perform: { refresh(change) }) {
                Text(verbatim: host.title).font(.headline)
                route(change.share)
                if change.starting {
                    Text("serve.notice").foregroundStyle(Shell.warning)
                    Text("serve.disclosure").font(.footnote).foregroundStyle(Shell.muted)
                } else {
                    Text("serve.endHint")
                }
            }
        }
    }

    private func route(_ share: ServeShare) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(verbatim: share.address).foregroundStyle(Shell.accent)
            Text(verbatim: "→ " + share.proxy).foregroundStyle(Shell.muted)
        }.font(.footnote.monospaced()).textSelection(.enabled)
    }

    private func shareRow(_ share: ServeShare, active: Bool) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            if active, let url = URL(string: share.address) {
                Label("serve.active", systemImage: "checkmark.circle").font(.headline).foregroundStyle(Shell.success)
                route(share)
                HStack {
                    Link(destination: url) { Label("tunnel.browser", systemImage: "safari") }
                        .buttonStyle(ShellAction(primary: false)).accessibilityIdentifier("serveBrowser")
                    Button("serve.stop") { focused = false; confirmation = Change(share: share, starting: false) }
                        .foregroundStyle(Shell.danger).frame(minHeight: 44).accessibilityIdentifier("serveStop")
                }
            } else {
                Text("serve.mismatch").font(.footnote).foregroundStyle(Shell.warning)
                route(share)
            }
        }.padding(.bottom, 16).shellRow()
    }

    @ViewBuilder private func form(_ status: ServeStatus) -> some View {
        Text("serve.new").font(.headline)
        Button("services.choose", systemImage: "square.stack.3d.up") { focused = false; choosing = true }
            .buttonStyle(ShellAction(primary: false)).accessibilityIdentifier("serveService")
        Picker("tunnel.scheme", selection: $secure) {
            Text(verbatim: "HTTP").tag(false)
            Text(verbatim: "HTTPS").tag(true)
        }.pickerStyle(.segmented)
        Group {
            Text("serve.target").font(.subheadline)
            TextField(text: $target) { Text(verbatim: "8080") }.accessibilityIdentifier("serveTarget")
            Text("serve.port").font(.subheadline)
            TextField(text: $port) { Text(verbatim: "8443") }.accessibilityIdentifier("servePort")
        }.textFieldStyle(TunnelField()).keyboardType(.numberPad).focused($focused)
        let share = draft(status)
        let available = share.map { status.state(of: $0) == .free } == true
        if let share {
            if available {
                route(share)
            } else {
                Text("serve.busy").foregroundStyle(Shell.warning).font(.footnote)
            }
        }
        Button("serve.preview", systemImage: "network") {
            focused = false
            if let share { confirmation = Change(share: share, starting: true) }
        }.buttonStyle(ShellAction()).disabled(!available).accessibilityIdentifier("servePreview")
    }

    private func draft(_ status: ServeStatus) -> ServeShare? {
        guard let port = UInt16(port), port > 0, let target = UInt16(target), target > 0 else { return nil }
        return ServeShare(node: status.node, port: port, target: target, secure: secure)
    }

    private func refresh(_ change: Change? = nil) {
        guard work == nil, !model.locked, model.items.contains(host) else { return }
        error = nil
        work = Task {
            defer { work = nil }
            do {
                try await HostConnection.withConnection(to: host, items: model.items) { connection in
                    try await synchronize(change, on: connection)
                }
            } catch { if !Task.isCancelled { self.error = error } }
        }
    }

    private func synchronize(_ change: Change?, on connection: SSHConnection) async throws {
        let timeout = Task {
            try await Task.sleep(for: .seconds(20))
            await connection.close()
        }
        defer { timeout.cancel() }

        let store = ServeShare.record(host)
        var saved: [ServeShare]
        do { saved = try store.load() ?? [] } catch { throw ServeStatus.Failure.storage }
        var result = try await ServeStatus.read(on: connection)
        try ensureCurrent()
        if let change {
            let share = change.share
            let command = try result.command(for: share, starting: change.starting)
            if change.starting {
                // Persist before sending. If SSH drops, the next visit can verify the exact route.
                saved.removeAll { $0.node == share.node && $0.port == share.port }
                saved.append(share)
                do { try store.save(saved) } catch { throw ServeStatus.Failure.storage }
            } else if !saved.contains(share) {
                throw ServeStatus.Failure.changed
            }
            try ensureCurrent()
            result = try await apply(command, on: connection)
            guard result.state(of: share) == (change.starting ? .active : .free)
            else { throw ServeStatus.Failure.unconfirmed }
            try ensureCurrent()
            target = ""
            secure = false
        }
        let remaining = saved.filter { result.state(of: $0) != .free }
        if remaining != saved {
            do { try store.save(remaining.isEmpty ? nil : remaining) } catch { throw ServeStatus.Failure.storage }
        }
        records = remaining.filter { $0.node == result.node }
        status = result
    }

    private func apply(_ command: String, on connection: SSHConnection) async throws -> ServeStatus {
        do {
            let ack = try await SSH.run(connection.client, command + " </dev/null >/dev/null 2>&1 && printf ok", maxBytes: 1024)
            guard ack == "ok" else { throw ServeStatus.Failure.unconfirmed }
            return try await ServeStatus.read(on: connection)
        } catch { throw ServeStatus.Failure.unconfirmed }
    }

    private func ensureCurrent() throws {
        guard !Task.isCancelled, !model.locked, model.items.contains(host) else { throw CancellationError() }
    }

    private func message(_ error: Error) -> LocalizedStringResource {
        switch error as? ServeStatus.Failure {
        case .offline: "serve.offline"
        case .storage: "record.error"
        case .changed: "serve.changed"
        case .unconfirmed: "serve.unknown"
        default: "serve.unavailable"
        }
    }
}
