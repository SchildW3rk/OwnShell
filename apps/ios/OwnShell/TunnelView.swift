import OwnShellKit
import OwnShellSSH
import SwiftUI

struct TunnelView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let item: TeamProtocol.Item
    @State private var saved: [TunnelProfile] = []
    @State private var loaded = false
    @State private var storageError = false
    @State private var editing: TunnelProfile?
    @State private var deleting: TunnelProfile?
    @State private var browsing: ActiveTunnel?
    @State private var opening: Task<Void, Never>?
    @State private var failed: TunnelProfile?
    @State private var error: Error?

    private var active: [ActiveTunnel] { model.tunnels.filter { $0.item == item } }
    private var interrupted: [TunnelProfile] {
        model.interruptedTunnels.filter { $0.host == item.key }.map(\.profile)
    }
    private var idle: [TunnelProfile] {
        saved.filter { profile in
            !active.contains { $0.profile.id == profile.id } && !interrupted.contains { $0.id == profile.id }
        }
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                NavigationLink { ServeView(host: item) } label: {
                    HStack(spacing: 12) {
                        Image(systemName: "network").font(.title3).foregroundStyle(Shell.accent)
                        VStack(alignment: .leading, spacing: 4) {
                            Text("serve.link").font(.headline)
                            Text("serve.subtitle").font(.footnote).foregroundStyle(Shell.muted)
                        }
                        Spacer()
                        Image(systemName: "chevron.right").font(.caption).foregroundStyle(Shell.muted)
                    }.padding(.vertical, 16).shellRow()
                }.buttonStyle(.plain).accessibilityIdentifier("openServe").disabled(opening != nil)
                if let error, let failed {
                    if error is HostKeyProblem {
                        ConnectionErrorView(error: error, item: item) { start(failed) }
                    } else {
                        Text("tunnel.error").font(.footnote).foregroundStyle(Shell.warning).padding(.top, 16)
                    }
                }
                if opening != nil {
                    ProgressView("tunnel.connecting").frame(maxWidth: .infinity).padding(.vertical, 16)
                }
                if !active.isEmpty {
                    Text("tunnel.active").shellSection()
                    ForEach(active) { entry in activeRow(entry) }
                }
                if !interrupted.isEmpty {
                    Text("tunnel.interrupted").shellSection()
                    ForEach(interrupted) { row($0, paused: true) }
                }
                if !idle.isEmpty {
                    Text("tunnel.saved").shellSection()
                    ForEach(idle) { row($0, paused: false) }
                }
                if !loaded {
                    Button("quick.retry", action: load).buttonStyle(ShellAction(primary: false))
                }
                if active.isEmpty && interrupted.isEmpty && saved.isEmpty {
                    Text("tunnel.new").shellSection()
                    TunnelForm(item: item, draft: TunnelProfile(), canSave: loaded, save: save, start: start)
                        .disabled(opening != nil)
                } else {
                    Button("tunnel.add", systemImage: "plus") { editing = TunnelProfile() }
                        .buttonStyle(ShellAction(primary: false)).disabled(opening != nil).padding(.top, 22)
                }
                Text("tunnel.hint").font(.footnote).foregroundStyle(Shell.muted).padding(.top, 16)
            }.padding(.horizontal, 21).padding(.bottom, 24)
        }
        .scrollDismissesKeyboard(.interactively)
        .shellPage().shellTitle(String(localized: "tunnel.title"), subtitle: item.title)
        .onAppear(perform: load)
        .onDisappear { opening?.cancel() }
        .onChange(of: model.items.contains(item)) { if !model.items.contains(item) { dismiss() } }
        .onChange(of: active.map(\.id)) {
            if let browsing, !active.contains(where: { $0.id == browsing.id }) { self.browsing = nil }
        }
        .alert("record.error", isPresented: $storageError) { Button("common.cancel") {} }
        .sheet(item: $editing) { profile in
            NavigationStack {
                ScrollView {
                    TunnelForm(item: item, draft: profile, canSave: loaded,
                               active: active.contains { $0.profile.id == profile.id },
                               save: save, start: saved.contains { $0.id == profile.id } ? nil : { editing = nil; start($0) })
                        .padding(21)
                }
                .scrollDismissesKeyboard(.interactively)
                .shellPage().shellTitle(String(localized: "tunnel.title"), subtitle: item.title)
                .toolbar { Button("common.cancel") { editing = nil } }
            }
        }
        .sheet(item: $deleting) { profile in
            ActionSheetView(title: "tunnel.delete", icon: "trash", confirm: "detail.delete", destructive: true, height: 245, perform: {
                let next = saved.filter { $0.id != profile.id }
                do {
                    try TunnelProfile.record(item).save(next.isEmpty ? nil : next)
                    saved = next
                    forget(profile)
                } catch { storageError = true }
            }) { Text(verbatim: profile.title).font(.headline) }
        }
        .sheet(item: $browsing) { entry in TunnelWebView(entry: entry) }
    }

    private func activeRow(_ entry: ActiveTunnel) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Circle().fill(Shell.success).frame(width: 8, height: 8)
                Text(verbatim: entry.profile.title).font(.headline)
                Spacer()
                if loaded && !saved.contains(where: { $0.id == entry.profile.id }) {
                    Button("files.save", systemImage: "bookmark") { editing = entry.profile }
                        .labelStyle(.iconOnly).foregroundStyle(Shell.accent).frame(minWidth: 44, minHeight: 44)
                }
            }
            Text(verbatim: entry.address).font(.body.monospaced()).foregroundStyle(Shell.accent).textSelection(.enabled)
            Text(verbatim: "→ " + entry.profile.destination).font(.footnote.monospaced()).foregroundStyle(Shell.muted)
            HStack {
                Button("tunnel.web", systemImage: "safari") { browsing = entry }
                    .buttonStyle(ShellAction(primary: false)).accessibilityIdentifier("tunnelWeb")
                Button("tunnel.stop") { model.stopTunnel(entry.id) }
                    .foregroundStyle(Shell.danger).frame(minHeight: 44).padding(.horizontal, 8)
                    .accessibilityIdentifier("stopTunnel")
            }
        }.padding(.vertical, 12).shellRow()
    }

    private func row(_ profile: TunnelProfile, paused: Bool) -> some View {
        let stored = saved.first { $0.id == profile.id }
        return HStack {
            Button { start(profile) } label: {
                VStack(alignment: .leading, spacing: 6) {
                    Text(verbatim: profile.title).font(.headline)
                    Text(verbatim: (profile.local.isEmpty ? String(localized: "tunnel.auto") : profile.local) + " → " + profile.destination)
                        .font(.caption.monospaced()).foregroundStyle(Shell.muted)
                    Label(paused ? "terminal.reconnect" : "tunnel.start", systemImage: paused ? "arrow.clockwise" : "play.fill")
                        .font(.subheadline.weight(.medium)).foregroundStyle(Shell.accent)
                }.frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
            }.buttonStyle(.plain).accessibilityIdentifier(paused ? "reconnectTunnel" : "openSavedTunnel")
            Menu {
                if loaded {
                    Button(stored == nil ? "files.save" : "detail.edit", systemImage: "pencil") { editing = stored ?? profile }
                }
                if paused { Button("tunnel.forget", systemImage: "xmark") { forget(profile) } }
                if let stored {
                    Button("detail.delete", systemImage: "trash", role: .destructive) { deleting = stored }
                }
            } label: { Image(systemName: "ellipsis").shellIcon() }
            .accessibilityLabel("detail.actions").accessibilityIdentifier("tunnelActions")
        }.padding(.vertical, 13).shellRow().disabled(opening != nil)
    }

    private func forget(_ profile: TunnelProfile) {
        model.interruptedTunnels.removeAll { $0.id == profile.id }
        if failed?.id == profile.id { failed = nil; error = nil }
    }

    private func load() {
        do { saved = try TunnelProfile.record(item).load() ?? []; loaded = true }
        catch { loaded = false; storageError = true }
    }

    private func save(_ profile: TunnelProfile) throws {
        guard loaded, !model.locked, model.items.contains(item) else { throw CancellationError() }
        var next = saved
        if let index = next.firstIndex(where: { $0.id == profile.id }) { next[index] = profile }
        else { next.append(profile) }
        try TunnelProfile.record(item).save(next)
        saved = next
        forget(profile)
        if let index = model.tunnels.firstIndex(where: { $0.profile.id == profile.id }) {
            model.tunnels[index].profile.name = profile.name
        }
        editing = nil
    }

    private func start(_ profile: TunnelProfile) {
        guard opening == nil, !item.filesOnly, !model.locked, model.items.contains(item),
              !active.contains(where: { $0.profile.id == profile.id }), profile.valid, let remote = Int(profile.port) else { return }
        error = nil
        failed = nil
        opening = Task {
            defer { opening = nil }
            do {
                let connection = try await HostConnection.open(item, items: model.items)
                do {
                    try Task.checkCancellation()
                    guard !model.locked, model.items.contains(item) else { await connection.close(); return }
                    let tunnel = try await LocalTunnel.open(connection, localPort: Int(profile.local) ?? 0, host: profile.host, port: remote)
                    guard !Task.isCancelled, !model.locked, model.items.contains(item) else { tunnel.stop(); return }
                    model.register(ActiveTunnel(item: item, profile: profile, tunnel: tunnel))
                } catch {
                    await connection.close()
                    throw error
                }
            } catch {
                if !Task.isCancelled { failed = profile; self.error = error }
            }
        }
    }
}

private struct TunnelForm: View {
    let item: TeamProtocol.Item
    @State var draft: TunnelProfile
    let canSave: Bool
    var active = false
    let save: (TunnelProfile) throws -> Void
    let start: ((TunnelProfile) -> Void)?
    @State private var choosing = false
    @State private var failed = false
    @FocusState private var focused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if !active {
                Button("services.choose", systemImage: "square.stack.3d.up") {
                    focused = false
                    choosing = true
                }.buttonStyle(ShellAction(primary: false)).accessibilityIdentifier("chooseService")
                Text("services.hint").font(.footnote).foregroundStyle(Shell.muted)
            }
            Text("tunnel.name").font(.subheadline)
            TextField("field.label", text: $draft.name).accessibilityIdentifier("tunnelName")
            Group {
                Text("tunnel.destination").font(.subheadline)
                TextField("field.hostname", text: $draft.host).accessibilityIdentifier("tunnelHost")
                Text("tunnel.remotePort").font(.subheadline)
                TextField(text: $draft.port) { Text(verbatim: "8080") }.keyboardType(.numberPad).accessibilityIdentifier("tunnelPort")
                Text("tunnel.local").font(.subheadline)
                TextField("tunnel.auto", text: $draft.local).keyboardType(.numberPad).accessibilityIdentifier("tunnelLocal")
            }.disabled(active)
            let name = draft.name.trimmingCharacters(in: .whitespacesAndNewlines)
            if canSave {
                Button("tunnel.save", systemImage: "bookmark") {
                    draft.name = name
                    do { try save(draft) } catch { failed = true }
                }.buttonStyle(ShellAction()).disabled(name.isEmpty || !draft.valid).accessibilityIdentifier("saveTunnel")
            }
            if !active, let start {
                Button("tunnel.once", systemImage: "link") {
                    focused = false
                    var once = draft
                    once.id = UUID()
                    start(once)
                }.buttonStyle(ShellAction(primary: !canSave)).disabled(!draft.valid).accessibilityIdentifier("startTunnel")
            }
        }
        .textFieldStyle(TunnelField()).focused($focused)
        .toolbar {
            ToolbarItem(placement: .keyboard) {
                Button("tunnel.done") { focused = false }
            }
        }
        .alert("record.error", isPresented: $failed) { Button("common.cancel") {} }
        .sheet(isPresented: $choosing) {
            ServicePicker(host: item) { service in
                draft.host = service.host
                draft.port = String(service.port)
                if draft.name.isEmpty { draft.name = service.container ?? "" }
            }
        }
    }
}

struct TunnelField: TextFieldStyle {
    func _body(configuration: TextField<Self._Label>) -> some View {
        configuration.font(.body.monospaced()).textInputAutocapitalization(.never).autocorrectionDisabled()
            .padding(14).background(Shell.panel, in: .rect(cornerRadius: 10))
            .overlay(RoundedRectangle(cornerRadius: 10).stroke(Shell.line))
    }
}
