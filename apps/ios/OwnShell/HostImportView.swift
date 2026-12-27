import SwiftUI
import VisionKit

/// Matches the Mac's single-host export. No URL parameter can select credentials or connect.
struct HostAddress {
    let host: String
    let port: Int
    let user: String

    init?(_ text: String) {
        let input = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let address = #/ssh://(?<user>[^@]+)@(?<host>\[[^\]]+\]|[^:]+)(?::(?<port>[0-9]{1,5}))?/#
        guard input.utf8.count <= 1024, let match = input.wholeMatch(of: address),
              match.user.wholeMatch(of: #/[A-Za-z0-9._](?:[A-Za-z0-9._-]|%40){0,63}/#) != nil,
              let port = Int(match.port ?? "22"), (1...65535).contains(port) else { return nil }

        if match.host.hasPrefix("[") && match.host.hasSuffix("]") {
            let bare = match.host.dropFirst().dropLast()
            let parts = bare.split(separator: "%", omittingEmptySubsequences: false)
            var ip = in6_addr()
            guard parts.count <= 2, inet_pton(AF_INET6, String(parts[0]), &ip) == 1,
                  parts.count == 1 || parts[1].wholeMatch(of: #/[a-zA-Z0-9]+/#) != nil else { return nil }
            host = String(bare)
        } else {
            guard match.host.wholeMatch(of: #/[A-Za-z0-9](?:[A-Za-z0-9._-]{0,252}[A-Za-z0-9.])?/#) != nil else { return nil }
            host = String(match.host)
        }
        user = match.user.replacingOccurrences(of: "%40", with: "@")
        self.port = port
    }
}

struct HostImportView: View {
    @Environment(\.dismiss) private var dismiss
    @State private var input = ""
    @State private var address: HostAddress?
    @State private var invalid = false
    @State private var scanning = false

    var body: some View {
        if let address {
            HostForm(existing: nil, imported: address)
        } else {
            NavigationStack {
                Form {
                    Section {
                        Label {
                            Text("start.import").font(.title2.bold())
                        } icon: {
                            Image(systemName: "desktopcomputer").foregroundStyle(Shell.accent)
                        }
                        Text("import.hint").foregroundStyle(Shell.muted)
                        Button("welcome.scan", systemImage: "qrcode.viewfinder") { scanning = true }
                            .disabled(!DataScannerViewController.isSupported || !DataScannerViewController.isAvailable)
                    }.listRowBackground(Shell.panel)
                    Section {
                        TextField("import.placeholder", text: $input)
                            .textInputAutocapitalization(.never).autocorrectionDisabled().font(.footnote.monospaced())
                            .accessibilityIdentifier("sshAddress")
                        Button("welcome.continue") { parse(input) }.foregroundStyle(Shell.accent).disabled(input.isEmpty)
                        if invalid { Text("import.invalid").foregroundStyle(Shell.danger) }
                    } header: { Text("import.address") } footer: { Text("import.review") }
                    .listRowBackground(Shell.panel)
                }
                .shellForm()
                .navigationTitle("import.title")
                .toolbar { ToolbarItem(placement: .cancellationAction) { Button("common.cancel", systemImage: "xmark") { dismiss() }.labelStyle(.iconOnly) } }
                .sheet(isPresented: $scanning) {
                    ScannerSheet { value in
                        scanning = false
                        parse(value)
                    }
                }
            }
        }
    }

    private func parse(_ value: String) {
        address = HostAddress(value)
        invalid = address == nil
    }
}
