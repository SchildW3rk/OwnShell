import OwnShellKit
import OwnShellSSH
import SwiftUI

struct SavedQuery<Draft: Codable>: Codable, Identifiable {
    struct Location: Codable, Equatable {
        let address: String
        let container: String?
        let database: String
        let collection: String

        init(_ source: QuerySource) {
            address = HostKeys.id(source.host)
            container = source.database.container?.id
            database = source.database.database
            collection = source.database.table
        }
    }

    let id: UUID
    let location: Location
    let name: String
    let query: Draft

    static func record(_ host: TeamProtocol.Item, engine: DatabaseCLI.Engine) -> LocalRecord<[Self]> {
        LocalRecord(engine == .mongo ? "mongo-queries" : "sql-queries." + engine.rawValue, host: host)
    }
}

struct QueryLibrary<Draft: Codable & Equatable>: View {
    typealias Entry = SavedQuery<Draft>
    @Environment(\.dismiss) private var dismiss
    @Environment(AppModel.self) private var model
    let source: QuerySource
    let draft: Draft
    let dirty: Bool
    @Binding var entry: Entry?
    let open: (Draft) -> Void
    @State private var records: [Entry] = []
    @State private var name = ""
    @State private var loaded = false
    @State private var failed = false
    @State private var deleting: Entry?
    @State private var replacing: Entry?

    private var location: Entry.Location { .init(source) }
    private var local: [Entry] { records.filter { $0.location == location } }
    private var trimmed: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var duplicate: Bool {
        local.contains { $0.id != entry?.id && $0.name.localizedCaseInsensitiveCompare(trimmed) == .orderedSame }
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("mq.name", text: $name).autocorrectionDisabled().accessibilityIdentifier("mqName")
                    if duplicate { Text("mq.duplicate").foregroundStyle(Shell.warning) }
                    Group {
                        Button(entry == nil ? "files.save" : "mq.update") { save(id: entry?.id ?? UUID()) }
                            .buttonStyle(ShellAction()).accessibilityIdentifier("mqSave")
                        if let entry, trimmed.localizedCaseInsensitiveCompare(entry.name) != .orderedSame {
                            Button("mq.copy") { save(id: UUID()) }.buttonStyle(ShellAction(primary: false))
                        }
                    }.disabled(duplicate || trimmed.isEmpty || trimmed.count > 100)
                } footer: {
                    Text(source.database.engine == .mongo ? "mq.private" : "sql.private")
                }.listRowBackground(Shell.panel)
                    .disabled(!loaded || model.locked)
                Section("mq.saved") {
                    if local.isEmpty && loaded { Text(source.database.engine == .mongo ? "mq.empty" : "sql.empty").foregroundStyle(Shell.muted) }
                    ForEach(local) { saved in
                        HStack {
                            Button {
                                if dirty && saved.query != draft { replacing = saved }
                                else { load(saved) }
                            } label: {
                                Label {
                                    Text(verbatim: saved.name).frame(maxWidth: .infinity, alignment: .leading)
                                } icon: {
                                    Image(systemName: entry?.id == saved.id ? "bookmark.fill" : "bookmark")
                                        .foregroundStyle(Shell.accent)
                                }
                            }.buttonStyle(.plain)
                            Button("detail.delete", systemImage: "trash", role: .destructive) { deleting = saved }
                                .buttonStyle(.borderless).labelStyle(.iconOnly)
                        }.frame(minHeight: 44)
                    }
                }.listRowBackground(Shell.panel)
            }.shellForm().shellTitle(String(localized: "mq.library"), subtitle: location.database + " / " + location.collection)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("common.cancel") { dismiss() } } }
            .onAppear {
                do {
                    records = try Entry.record(source.host, engine: source.database.engine).load() ?? []
                    name = entry?.name ?? ""
                    loaded = true
                } catch { failed = true }
            }
            .alert("record.error", isPresented: $failed) { Button("common.cancel", role: .cancel) {} }
            .sheet(item: $deleting) { saved in
                ActionSheetView(title: "mq.delete", icon: "trash", confirm: "detail.delete", destructive: true, height: 245, perform: {
                    if persist(records.filter { $0.id != saved.id }), entry?.id == saved.id { entry = nil; name = "" }
                }) { Text(verbatim: saved.name).font(.headline) }
            }
            .sheet(item: $replacing) { saved in
                ActionSheetView(title: "mq.replace", icon: "bookmark", confirm: "mq.open", height: 260, perform: {
                    load(saved)
                }) { Text(verbatim: saved.name).font(.headline) }
            }
        }.tint(Shell.accent)
    }

    private func load(_ saved: Entry) {
        guard saved.location == location, !model.locked, model.items.contains(source.host) else { return }
        entry = saved
        open(saved.query)
        dismiss()
    }

    private func save(id: UUID) {
        guard !duplicate, !trimmed.isEmpty, trimmed.count <= 100 else { return }
        let saved = Entry(id: id, location: location, name: trimmed, query: draft)
        if persist([saved] + records.filter { $0.id != id }) { entry = saved; dismiss() }
    }

    private func persist(_ items: [Entry]) -> Bool {
        guard loaded, !model.locked, model.items.contains(source.host) else { return false }
        do {
            try Entry.record(source.host, engine: source.database.engine).save(items.isEmpty ? nil : items)
            records = items
            return true
        } catch { failed = true; return false }
    }
}
