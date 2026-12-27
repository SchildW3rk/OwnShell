import OwnShellKit
import SwiftUI

struct HostNotes: View {
    @Environment(\.dismiss) private var dismiss
    let item: TeamProtocol.Item
    @State private var original: String?
    @State private var text = ""
    @State private var failed = false
    @State private var discarding = false
    private var record: LocalRecord<String> { LocalRecord("notes", host: item) }
    private var changed: Bool { original != nil && original != text }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Label { Text(verbatim: item.subtitle) } icon: { Image(systemName: "server.rack") }
                .font(.footnote.monospaced()).foregroundStyle(Shell.muted)
            if let original {
                TextEditor(text: $text)
                    .scrollContentBackground(.hidden).padding(10).background(Shell.panel, in: .rect(cornerRadius: 12))
                    .accessibilityLabel("notes.title").accessibilityIdentifier("hostNotes")
                    .overlay(alignment: .topLeading) {
                        if original.isEmpty && text.isEmpty {
                            Text("notes.hint").foregroundStyle(Shell.muted).padding(17).allowsHitTesting(false)
                        }
                    }
                Label("notes.local", systemImage: "lock").font(.footnote).foregroundStyle(Shell.muted)
            } else {
                Button("quick.retry", action: load).buttonStyle(ShellAction(primary: false))
                Spacer()
            }
        }
        .padding(18).shellPage().shellTitle(String(localized: "notes.title"), subtitle: item.title)
        .navigationBarBackButtonHidden(changed)
        .toolbar {
            if changed {
                ToolbarItem(placement: .cancellationAction) { Button("files.discard") { discarding = true } }
            }
            ToolbarItem(placement: .confirmationAction) {
                Button("files.save") {
                    do { try record.save(text.isEmpty ? nil : text); original = text; dismiss() }
                    catch { failed = true }
                }.disabled(!changed).accessibilityIdentifier("saveNotes")
            }
        }.onAppear { if original == nil { load() } }
        .alert("record.error", isPresented: $failed) { Button("common.cancel", role: .cancel) {} }
        .sheet(isPresented: $discarding) {
            ActionSheetView(title: "files.discardTitle", icon: "arrow.uturn.backward", confirm: "files.discard",
                            destructive: true, height: 222, perform: { text = original ?? "" }) {
                Text(verbatim: item.title)
            }
        }
    }

    private func load() {
        do { let value = try record.load() ?? ""; original = value; text = value }
        catch { failed = true }
    }
}
