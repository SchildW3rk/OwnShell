import SafariServices
import SwiftUI

struct TunnelWebView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let entry: ActiveTunnel
    @State private var https = false
    @State private var inside = false
    @State private var opening = false
    @State private var failed = false

    private var url: URL? {
        URL(string: (https ? "https://" : "http://") + entry.address)
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    Picker("tunnel.scheme", selection: $https) {
                        Text(verbatim: "HTTP").tag(false)
                        Text(verbatim: "HTTPS").tag(true)
                    }.pickerStyle(.segmented)
                    if let url {
                        Text(verbatim: url.absoluteString).font(.body.monospaced())
                            .foregroundStyle(Shell.accent).textSelection(.enabled)
                        Text(verbatim: "→ " + entry.profile.destination).font(.footnote.monospaced()).foregroundStyle(Shell.muted)
                        Button("tunnel.inside", systemImage: "safari") { inside = true }
                            .buttonStyle(ShellAction()).accessibilityIdentifier("tunnelInside")
                        Text("tunnel.browserHint").font(.footnote).foregroundStyle(Shell.muted)
                        Button("tunnel.browser", systemImage: "arrow.up.forward.app") {
                            opening = true
                            Task {
                                let ok = await model.openInBrowser(url, tunnel: entry.id)
                                opening = false
                                if ok { dismiss() } else { failed = true }
                            }
                        }.buttonStyle(ShellAction(primary: false)).accessibilityIdentifier("tunnelExternal")
                        if failed { Text("tunnel.browserFailed").font(.footnote).foregroundStyle(Shell.warning) }
                    }
                }.disabled(opening).padding(21)
            }
            .shellPage().shellTitle(String(localized: "tunnel.web"), subtitle: entry.profile.title)
            .toolbar { Button("common.cancel") { dismiss() } }
        }
        .onAppear { https = ["443", "8443", "9443"].contains(entry.profile.port) }
        .presentationDetents([.height(495), .large])
        .presentationDragIndicator(.visible)
        .fullScreenCover(isPresented: $inside) {
            if let url { TunnelSafari(url: url).ignoresSafeArea() }
        }
    }
}

private struct TunnelSafari: UIViewControllerRepresentable {
    let url: URL

    func makeUIViewController(context: Context) -> SFSafariViewController {
        let browser = SFSafariViewController(url: url)
        browser.preferredControlTintColor = UIColor(Shell.accent)
        browser.preferredBarTintColor = UIColor(Shell.panel)
        return browser
    }

    func updateUIViewController(_ controller: SFSafariViewController, context: Context) {}
}
