import OwnShellKit
import OwnShellSSH
import SwiftUI

struct ActiveTunnel: Identifiable {
    let id = UUID()
    let item: TeamProtocol.Item
    let destination: String
    let tunnel: LocalTunnel
    var address: String { "127.0.0.1:\(tunnel.port)" }
}

struct TunnelView: View {
    @Environment(AppModel.self) private var model
    let item: TeamProtocol.Item
    @State private var host = "127.0.0.1"
    @State private var port = ""
    @State private var choosing = false
    @State private var local = ""
    @State private var opening: Task<Void, Never>?
    @State private var error: Error?
    @FocusState private var focused: Bool

    private var valid: Bool {
        !host.isEmpty && host.utf8.count <= 253 && !host.contains(where: \.isWhitespace) &&
        UInt16(port).map { $0 > 0 } == true && (local.isEmpty || UInt16(local).map { $0 > 0 } == true)
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 10) {
                let active = model.tunnels.filter { $0.item == item }
                if !active.isEmpty {
                    Text("tunnel.active").shellSection()
                    ForEach(active) { entry in
                        HStack {
                            VStack(alignment: .leading, spacing: 5) {
                                Label(entry.address, systemImage: "link").foregroundStyle(Shell.accent)
                                    .textSelection(.enabled)
                                Text(verbatim: "→ " + entry.destination).foregroundStyle(Shell.muted)
                            }.font(.subheadline.monospaced())
                            Spacer()
                            Button("tunnel.stop") { entry.tunnel.stop() }
                                .foregroundStyle(Shell.danger).frame(minHeight: 44).accessibilityIdentifier("stopTunnel")
                        }.shellRow(height: 76)
                    }
                }
                Text("tunnel.new").shellSection()
                Button("services.choose", systemImage: "square.stack.3d.up") {
                    focused = false
                    choosing = true
                }.buttonStyle(ShellAction(primary: false)).disabled(opening != nil).accessibilityIdentifier("chooseService")
                Text("services.hint").font(.footnote).foregroundStyle(Shell.muted).padding(.bottom, 6)
                Group {
                    Text("tunnel.destination").font(.subheadline)
                    TextField("field.hostname", text: $host).accessibilityIdentifier("tunnelHost")
                    Text("tunnel.remotePort").font(.subheadline)
                    TextField(text: $port) { Text(verbatim: "8080") }.keyboardType(.numberPad).accessibilityIdentifier("tunnelPort")
                    Text("tunnel.local").font(.subheadline)
                    TextField("tunnel.auto", text: $local).keyboardType(.numberPad).accessibilityIdentifier("tunnelLocal")
                }
                .textFieldStyle(TunnelField()).focused($focused)
                .disabled(opening != nil)
                Text("tunnel.hint").font(.footnote).foregroundStyle(Shell.muted).padding(.vertical, 6)
                if let error, error is HostKeyProblem {
                    ConnectionErrorView(error: error, item: item) { self.error = nil }
                } else {
                    if error != nil { Text("tunnel.error").font(.footnote).foregroundStyle(Shell.warning) }
                    Button {
                        focused = false
                        error = nil
                        opening = Task { await start() }
                    } label: {
                        if opening != nil { ProgressView() }
                        else { Label("tunnel.start", systemImage: "link") }
                    }.buttonStyle(ShellAction()).disabled(!valid || opening != nil).accessibilityIdentifier("startTunnel")
                }
            }.padding(.horizontal, 21).padding(.bottom, 24)
        }
        .scrollDismissesKeyboard(.interactively)
        .shellPage().shellTitle(String(localized: "tunnel.title"), subtitle: item.subtitle)
        .sheet(isPresented: $choosing) {
            ServicePicker(host: item) { service in
                host = service.host
                port = String(service.port)
                error = nil
            }
        }
        .onDisappear { opening?.cancel() }
    }

    private func start() async {
        defer { opening = nil }
        guard !item.filesOnly, !model.locked, model.items.contains(item), valid, let remote = Int(port) else { return }
        do {
            let connection = try await HostConnection.open(item, items: model.items)
            do {
                try Task.checkCancellation()
                guard !model.locked, model.items.contains(item) else { await connection.close(); return }
                let tunnel = try await LocalTunnel.open(connection, localPort: Int(local) ?? 0, host: host, port: remote)
                guard !Task.isCancelled, !model.locked, model.items.contains(item) else { tunnel.stop(); return }
                let entry = ActiveTunnel(item: item, destination: "\(host):\(port)", tunnel: tunnel)
                model.tunnels.append(entry)
                Task { [weak model] in
                    do { try await tunnel.waitForClose() }
                    catch { tunnel.stop() }
                    model?.tunnels.removeAll { $0.id == entry.id }
                }
            } catch {
                await connection.close()
                throw error
            }
        } catch { if !Task.isCancelled { self.error = error } }
    }
}

private struct TunnelField: TextFieldStyle {
    func _body(configuration: TextField<Self._Label>) -> some View {
        configuration.font(.body.monospaced()).textInputAutocapitalization(.never).autocorrectionDisabled()
            .padding(14).background(Shell.panel, in: .rect(cornerRadius: 10))
            .overlay(RoundedRectangle(cornerRadius: 10).stroke(Shell.line))
    }
}
