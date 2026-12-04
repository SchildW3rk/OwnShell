import OwnShellKit
import SwiftUI
import VisionKit

/// Join a team: scan the QR code from Members on a Mac, or paste the invite link.
struct WelcomeView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var link = ""
    @State private var scanning = false

    var body: some View {
        @Bindable var model = model
        NavigationStack {
            Form {
                Section {
                    VStack(alignment: .leading, spacing: 8) {
                        Image(systemName: "person.3").font(.largeTitle).foregroundStyle(.tint)
                        Text("welcome.title").font(.title2.bold())
                        Text("welcome.hint").foregroundStyle(.secondary)
                    }
                    .padding(.vertical, 8)
                }
                Section {
                    Button {
                        scanning = true
                    } label: {
                        Label("welcome.scan", systemImage: "qrcode.viewfinder")
                    }
                    .disabled(!(DataScannerViewController.isSupported && DataScannerViewController.isAvailable))
                } footer: {
                    if !DataScannerViewController.isSupported { Text("welcome.noCamera") }
                }
                Section("welcome.linkSection") {
                    TextField("welcome.linkPlaceholder", text: $link, axis: .vertical)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .font(.footnote.monospaced())
                        .accessibilityIdentifier("inviteLink")
                    Button("welcome.continue") {
                        if let invite = Invite(link) { model.pendingInvite = invite } else { model.message = "error.badLink" }
                    }
                    .disabled(link.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
                if let message = model.message {
                    Section { Text(message).foregroundStyle(.red) }
                }
            }
            .navigationTitle("main.joinTeam")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("common.cancel") { model.pendingInvite = nil; dismiss() } }
            }
            .sheet(isPresented: $scanning) {
                QRScanner { text in
                    scanning = false
                    if let invite = Invite(text) { model.pendingInvite = invite } else { model.message = "error.badLink" }
                }
                .ignoresSafeArea()
            }
            .sheet(item: $model.pendingInvite) { invite in
                JoinSheet(invite: invite)
            }
        }
    }
}

extension Invite: @retroactive Identifiable {
    public var id: String { fingerprint + urls.map(\.absoluteString).joined() }
}

/// Shows which server the link points to before anything is sent.
struct JoinSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let invite: Invite

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Text("join.hint").foregroundStyle(.secondary)
                    LabeledContent("join.server", value: invite.urls.first?.host() ?? "")
                    LabeledContent("join.certificate") { Text(invite.fingerprint.prefix(16) + "…").font(.footnote.monospaced()) }
                }
                if let message = model.message {
                    Section { Text(message).foregroundStyle(.red) }
                }
            }
            .navigationTitle("join.title")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("common.cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    if model.busy { ProgressView() } else { Button("join.send") { Task { await model.join(invite) } } }
                }
            }
        }
        .presentationDetents([.medium])
    }
}

/// Waits for the admin; shows the code to compare.
struct PendingView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let config: TeamConfig

    var body: some View {
        NavigationStack {
            VStack(spacing: 24) {
                Spacer()
                Image(systemName: "hourglass").font(.system(size: 48)).foregroundStyle(.tint)
                Text("pending.title").font(.title2.bold())
                Text("pending.hint \(config.teamName)").multilineTextAlignment(.center).foregroundStyle(.secondary)
                Text(config.joinCode)
                    .font(.system(size: 40, weight: .semibold, design: .monospaced))
                    .accessibilityIdentifier("approvalCode")
                    .textSelection(.enabled)
                if let message = model.message { Text(message).foregroundStyle(.red).font(.footnote) }
                Spacer()
                Button("pending.cancel", role: .destructive) { model.leave() }
            }
            .padding()
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("pending.later") { dismiss() } }
            }
        }
    }
}

struct QRScanner: UIViewControllerRepresentable {
    let found: (String) -> Void

    func makeUIViewController(context: Context) -> DataScannerViewController {
        let scanner = DataScannerViewController(recognizedDataTypes: [.barcode(symbologies: [.qr])], isHighlightingEnabled: true)
        scanner.delegate = context.coordinator
        try? scanner.startScanning()
        return scanner
    }

    func updateUIViewController(_ controller: DataScannerViewController, context: Context) {}

    func makeCoordinator() -> Coordinator { Coordinator(found: found) }

    final class Coordinator: NSObject, DataScannerViewControllerDelegate {
        let found: (String) -> Void
        private var done = false
        init(found: @escaping (String) -> Void) { self.found = found }

        func dataScanner(_ scanner: DataScannerViewController, didAdd items: [RecognizedItem], allItems: [RecognizedItem]) {
            for case .barcode(let code) in items {
                guard !done, let text = code.payloadStringValue else { continue }
                done = true
                found(text)
            }
        }
    }
}
