import OwnShellKit
import OwnShellSSH
import SwiftUI

struct QuickAction: Codable, Identifiable {
    var id = UUID()
    var name = ""
    var command = ""

    static func load(for host: TeamProtocol.Item) throws -> [Self] {
        try LocalRecord<[Self]>("actions", host: host).load() ?? []
    }

    static func save(_ actions: [Self], for host: TeamProtocol.Item) throws {
        try LocalRecord<[Self]>("actions", host: host).save(actions.isEmpty ? nil : actions)
    }
}

struct QuickActions: View {
    let item: TeamProtocol.Item
    @State private var actions: [QuickAction] = []
    @State private var editing: QuickAction?
    @State private var selected: QuickAction?
    @State private var deleting: QuickAction?
    @State private var failed = false
    @State private var loaded = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                Text(verbatim: item.subtitle).font(.footnote.monospaced()).foregroundStyle(Shell.muted)
                if !loaded {
                    Button("quick.retry", action: load).buttonStyle(ShellAction(primary: false))
                } else if actions.isEmpty {
                    ContentUnavailableView("quick.empty", systemImage: "bolt", description: Text("quick.hint"))
                        .padding(.top, 38)
                    Button("quick.add", systemImage: "plus") { editing = QuickAction() }.buttonStyle(ShellAction())
                } else {
                    ForEach(actions) { action in
                        HStack(spacing: 12) {
                            Button { selected = action } label: {
                                Label { Text(verbatim: action.name).font(.headline) } icon: {
                                    Image(systemName: "play.fill").foregroundStyle(Shell.accent)
                                }.frame(maxWidth: .infinity, minHeight: 56, alignment: .leading).contentShape(Rectangle())
                            }.buttonStyle(.plain)
                            Menu {
                                Button("detail.edit", systemImage: "pencil") { editing = action }
                                Button("detail.delete", systemImage: "trash", role: .destructive) { deleting = action }
                            } label: { Image(systemName: "ellipsis").shellIcon() }
                                .accessibilityLabel(Text("detail.actions") + Text(verbatim: " · " + action.name))
                        }.shellRow(height: 74)
                    }
                }
                Text("quick.local").font(.footnote).foregroundStyle(Shell.muted).padding(.top, 18)
            }.padding(21).frame(maxWidth: .infinity, alignment: .leading)
        }
        .shellPage().shellTitle(String(localized: "quick.title"), subtitle: item.title)
        .toolbar {
            Button("quick.add", systemImage: "plus") { editing = QuickAction() }
                .disabled(!loaded).accessibilityIdentifier("addQuick")
        }
        .onAppear(perform: load)
        .alert("quick.storageError", isPresented: $failed) { Button("common.cancel", role: .cancel) {} }
        .sheet(item: $editing) { action in
            QuickEditor(item: item, draft: action) { changed in
                var next = actions
                if let index = next.firstIndex(where: { $0.id == changed.id }) { next[index] = changed }
                else { next.append(changed) }
                try QuickAction.save(next, for: item)
                actions = next
            }
        }
        .sheet(item: $selected) { action in QuickRun(item: item, action: action) }
        .sheet(item: $deleting) { action in
            ActionSheetView(title: "quick.delete", icon: "trash", confirm: "detail.delete", destructive: true, height: 240, perform: {
                let next = actions.filter { $0.id != action.id }
                do { try QuickAction.save(next, for: item); actions = next }
                catch { failed = true }
            }) { Text(verbatim: action.name).font(.headline) }
        }
    }

    private func load() {
        do { actions = try QuickAction.load(for: item); loaded = true }
        catch { loaded = false; failed = true }
    }
}

private struct QuickEditor: View {
    @Environment(\.dismiss) private var dismiss
    let item: TeamProtocol.Item
    @State var draft: QuickAction
    let save: (QuickAction) throws -> Void
    @State private var failed = false

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: 12) {
                TextField("field.label", text: $draft.name)
                    .padding(14).background(Shell.control, in: .rect(cornerRadius: 10)).accessibilityIdentifier("quickName")
                Text("field.command").shellSection()
                FileTextEditor(path: "action.sh", text: $draft.command)
                    .padding(8).background(Shell.panel, in: .rect(cornerRadius: 10)).accessibilityIdentifier("quickCommand")
                Text(failed ? "quick.storageError" : "quick.editorHint").font(.footnote).foregroundStyle(failed ? Shell.danger : Shell.muted)
            }
            .padding(21).shellPage().shellTitle(String(localized: "quick.title"), subtitle: item.title)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("common.cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("files.save") {
                        draft.name = draft.name.trimmingCharacters(in: .whitespacesAndNewlines)
                        do { try save(draft); dismiss() } catch { failed = true }
                    }
                    .disabled(draft.name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ||
                              draft.command.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || draft.command.contains("\0"))
                    .accessibilityIdentifier("saveQuick")
                }
            }
        }
    }
}

private struct QuickRun: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(AppModel.self) private var model
    let item: TeamProtocol.Item
    let action: QuickAction
    @State private var additional: [TeamProtocol.Item] = []
    @State private var selecting = false
    @State private var running = false
    @State private var results: [String: Result<SSH.CommandResult, Error>] = [:]
    @State private var task: Task<Void, Never>?
    @State private var trust: TeamProtocol.Item?

    private var targets: [TeamProtocol.Item] { [item] + additional }
    private var others: [TeamProtocol.Item] {
        model.items.filter { $0.kind == "host" && !$0.filesOnly && $0.key != item.key }
            .sorted { $0.title.localizedStandardCompare($1.title) == .orderedAscending }
    }
    private func current(_ host: TeamProtocol.Item) -> Bool {
        !model.locked && !host.filesOnly && host.kind == "host" && model.items.contains(host)
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    Text("field.command").shellSection()
                    Text(verbatim: action.command).font(.callout.monospaced()).textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading).padding(14).background(Shell.panel, in: .rect(cornerRadius: 10))
                    Text("batch.targets \(targets.count)").shellSection()
                    ForEach(targets) { host in
                        VStack(alignment: .leading, spacing: 6) {
                            target(host)
                            if let result = results[host.key] { output(result, host: host) }
                            else if running { ProgressView() }
                        }.padding(.vertical, 8).shellRow()
                    }
                    if !running && results.isEmpty && !others.isEmpty {
                        Button("batch.choose", systemImage: "server.rack") { selecting = true }
                            .buttonStyle(ShellAction(primary: false)).accessibilityIdentifier("chooseTargets")
                    }
                    if running {
                        ProgressView("quick.running")
                        Text("quick.interrupt").font(.footnote).foregroundStyle(Shell.muted)
                    } else if !targets.allSatisfy(current) {
                        Text("quick.targetChanged").foregroundStyle(Shell.warning)
                    } else if results.isEmpty {
                        Text("quick.review").font(.footnote).foregroundStyle(Shell.warning)
                        Button {
                            let reviewed = targets
                            running = true
                            task = Task { await run(reviewed) }
                        } label: {
                            if targets.count == 1 { Label("quick.run", systemImage: "play.fill") }
                            else { Label("batch.run \(targets.count)", systemImage: "play.fill") }
                        }.buttonStyle(ShellAction()).accessibilityIdentifier("runQuick")
                    }
                }.padding(.horizontal, 21).padding(.bottom, 24)
            }
            .shellPage().shellTitle(action.name, subtitle: item.title)
            .toolbar { Button("quick.close", systemImage: "xmark") { dismiss() }.accessibilityIdentifier("closeQuick") }
            .onDisappear { task?.cancel() }
            .sheet(isPresented: $selecting) {
                NavigationStack {
                    ScrollView {
                        VStack(alignment: .leading, spacing: 0) {
                            ForEach(others) { host in
                                let checked = additional.contains { $0.key == host.key }
                                Button {
                                    if checked { additional.removeAll { $0.key == host.key } }
                                    else { additional.append(host) }
                                } label: {
                                    HStack {
                                        target(host)
                                        Spacer()
                                        Image(systemName: checked ? "checkmark.circle.fill" : "circle")
                                            .foregroundStyle(checked ? Shell.accent : Shell.muted)
                                    }.shellRow(height: 74).contentShape(Rectangle())
                                }.buttonStyle(.plain).accessibilityAddTraits(checked ? .isSelected : [])
                            }
                        }.padding(.horizontal, 21)
                    }
                    .safeAreaInset(edge: .bottom) {
                        Button("batch.review") { selecting = false }.buttonStyle(ShellAction()).padding(21).accessibilityIdentifier("reviewTargets")
                    }
                    .shellPage().navigationTitle("batch.choose")
                }.presentationDetents([.medium, .large])
            }
            .sheet(item: $trust) { host in
                if case .failure(let error) = results[host.key] {
                    ConnectionErrorView(error: error, item: host) {
                        trust = nil
                        if targets.count == 1 { results.removeAll() }
                    }
                }
            }
        }
        .presentationDetents([.large])
    }

    private func target(_ host: TeamProtocol.Item) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(verbatim: host.title).font(.headline)
            Text(verbatim: host.subtitle).font(.footnote.monospaced()).foregroundStyle(Shell.muted)
        }
    }

    @ViewBuilder private func output(_ result: Result<SSH.CommandResult, Error>, host: TeamProtocol.Item) -> some View {
        switch result {
        case .success(let value):
            Label(value.status == 0 ? "quick.done" : "quick.failed", systemImage: value.status == 0 ? "checkmark.circle" : "exclamationmark.triangle")
                .foregroundStyle(value.status == 0 ? Shell.success : Shell.danger)
            Text(verbatim: "exit \(value.status)").font(.caption.monospaced()).foregroundStyle(Shell.muted)
            Text(verbatim: value.output).font(.footnote.monospaced()).textSelection(.enabled)
        case .failure(let error) where error is HostKeyProblem:
            Button("server.review", systemImage: "lock.shield") { trust = host }.disabled(running || !current(host))
        case .failure:
            Text("quick.unknown").foregroundStyle(Shell.warning)
        }
    }

    private func run(_ reviewed: [TeamProtocol.Item]) async {
        defer { running = false }
        guard reviewed.allSatisfy(current), !Task.isCancelled else { return }
        // Avoid competing device confirmation prompts, including on jump hosts.
        let parallelism = model.personal.contains(where: \.isDeviceKey) ? 1 : 3
        await withTaskGroup(of: Void.self) { group in
            for (index, host) in reviewed.enumerated() {
                if index >= parallelism { await group.next() }
                guard !Task.isCancelled else { break }
                group.addTask { @MainActor in await execute(host) }
            }
        }
    }

    private func execute(_ host: TeamProtocol.Item) async {
        guard current(host), !Task.isCancelled else { return }
        do {
            let connection = try await HostConnection.open(host, items: model.items)
            defer { Task { await connection.close() } }
            guard current(host), !Task.isCancelled else { return }
            let value = try await withTaskCancellationHandler {
                try Task.checkCancellation()
                return try await SSH.runAction(action.command, on: connection)
            } onCancel: { Task { await connection.close() } }
            if current(host) { results[host.key] = .success(value) }
        } catch { results[host.key] = .failure(error) }
    }
}
