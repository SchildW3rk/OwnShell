import OwnShellSSH
import SwiftUI

extension QuerySource {
    static func fields(_ rows: [String]) -> [String] {
        var fields = Set<String>()
        func collect(_ value: Any, prefix: String, depth: Int) {
            guard depth < 8, fields.count < 250 else { return }
            if let object = value as? [String: Any] {
                for (key, child) in object where !key.hasPrefix("$") && fields.count < 250 {
                    fields.insert(prefix + key)
                    collect(child, prefix: prefix + key + ".", depth: depth + 1)
                }
            } else if let first = (value as? [Any])?.first {
                collect(first, prefix: prefix, depth: depth + 1)
            }
        }
        for row in rows.prefix(5) {
            if let doc = try? JSONSerialization.jsonObject(with: Data(row.utf8)) {
                collect(doc, prefix: "", depth: 0)
            }
        }
        return fields.sorted()
    }
}

struct MongoBuilder: View {
    let source: QuerySource
    @State private var initial: MongoQuery
    @State private var draft: MongoQuery
    @State private var fields: [String]
    @State private var editing: MongoQuery.Stage?
    @State private var selected: UUID?
    @State private var showCode = true

    init(source: QuerySource, existingRows: [String]) {
        self.source = source
        var query = MongoQuery()
        if !source.database.field.isEmpty {
            var match = MongoQuery.Stage(.match)
            match.filter = .init(field: source.database.field, value: source.database.value)
            query.stages.insert(match, at: 0)
        }
        _draft = State(initialValue: query)
        _initial = State(initialValue: query)
        _selected = State(initialValue: query.stages.first?.id)
        _fields = State(initialValue: QuerySource.fields(existingRows))
    }

    private var code: [String]? {
        try? draft.lines(database: source.database.database, collection: source.database.table)
    }

    var body: some View {
        let lines = code
        ScrollViewReader { reader in
            QueryWorkspace(source: source, initial: initial, draft: $draft, canRun: lines != nil,
                           read: source.read, didLoad: { selected = draft.stages.first?.id }, didRead: { rows in
                if !draft.stages.contains(where: { $0.kind == .group || $0.kind == .count }) {
                    fields = Array(Set(fields + QuerySource.fields(rows))).sorted()
                }
            }) {
                VStack(spacing: 0) {
                    ForEach(draft.stages) { stage in
                        stageRow(stage).id(stage.id)
                        if stage.id != draft.stages.last?.id { Divider().overlay(Shell.line) }
                    }
                }.padding(.horizontal, 14).background(Shell.panel, in: .rect(cornerRadius: 19))
                Menu {
                    ForEach(MongoQuery.Kind.allCases, id: \.self) { kind in
                        Button { editing = .init(kind) } label: { Label(kind.title, systemImage: kind.icon) }
                    }
                } label: {
                    Label("mq.add", systemImage: "plus").font(.body.weight(.medium))
                        .frame(maxWidth: .infinity, minHeight: 44).background(Shell.control, in: .rect(cornerRadius: 13))
                }.disabled(draft.stages.count >= 100).accessibilityIdentifier("mqAdd")
                if let lines {
                    DisclosureGroup(isExpanded: $showCode) {
                        MongoCode(lines: lines, stages: draft.stages, selected: selected) { id in
                            selected = id
                        }
                    } label: {
                        HStack {
                            Label("mq.code", systemImage: "chevron.left.forwardslash.chevron.right").font(.subheadline.bold())
                            Spacer()
                            Text(verbatim: "mongosh").font(.caption.monospaced()).foregroundStyle(Shell.muted)
                        }.frame(minHeight: 34)
                    }
                } else { Text("mq.invalid").foregroundStyle(Shell.warning) }
            }
            .onChange(of: draft.stages.count) { if let selected { reader.scrollTo(selected) } }
        }
        .sheet(item: $editing) { stage in
            MongoStageEditor(source: source, fields: $fields, stage: stage) { updated in
                if let i = draft.stages.firstIndex(where: { $0.id == updated.id }) {
                    draft.stages[i] = updated
                } else {
                    draft.stages.insert(updated, at: draft.stages.count - 1)
                }
                selected = updated.id
            }
        }
    }

    private func stageRow(_ stage: MongoQuery.Stage) -> some View {
        let last = stage.id == draft.stages.last?.id
        return HStack(spacing: 8) {
            Button {
                selected = stage.id
                editing = stage
            } label: {
                HStack(spacing: 11) {
                    Image(systemName: stage.kind.icon).frame(width: 20)
                        .foregroundStyle(selected == stage.id ? Shell.accent : Shell.muted)
                    VStack(alignment: .leading, spacing: 3) {
                        Text(stage.kind.title).font(.body.weight(.medium))
                        Text(verbatim: stage.summary).font(.caption.monospaced()).foregroundStyle(Shell.muted)
                            .lineLimit(2).truncationMode(.middle)
                    }
                    Spacer(minLength: 0)
                }.frame(minHeight: 66).contentShape(Rectangle())
            }.buttonStyle(.plain).accessibilityIdentifier("mqEdit-" + stage.kind.rawValue)
            if let index = draft.stages.firstIndex(where: { $0.id == stage.id }) {
                if stage.kind == .sort {
                    Button {
                        selected = stage.id
                        draft.stages[index].descending.toggle()
                    } label: {
                        Label(stage.descending ? "mq.desc" : "mq.asc", systemImage: stage.descending ? "arrow.down" : "arrow.up")
                            .font(.subheadline.weight(.medium)).frame(width: 136, height: 44)
                            .background(Shell.control, in: .rect(cornerRadius: 13))
                    }.accessibilityIdentifier("mqDirection")
                } else if let value = stage.stepValue {
                    HStack(spacing: 0) {
                        ForEach([-1, 0, 1], id: \.self) { delta in
                            if delta == 0 {
                                Text(verbatim: stage.stepPrefix + String(value)).font(.subheadline.monospacedDigit())
                                    .lineLimit(1).minimumScaleFactor(0.7).frame(width: 48)
                            } else {
                                Button {
                                    selected = stage.id
                                    if stage.kind == .match { draft.stages[index].filter.value = String(value + delta) }
                                    else { draft.stages[index].amount = value + delta }
                                } label: {
                                    Image(systemName: delta > 0 ? "plus" : "minus").frame(width: 44, height: 44)
                                }
                                .accessibilityLabel(delta > 0 ? Text("mq.more") : Text("mq.less"))
                                .accessibilityIdentifier("mqStep-" + stage.kind.rawValue + "-\(delta)")
                                .disabled(!stage.stepRange.contains(value + delta))
                            }
                        }
                    }.background(Shell.control, in: .rect(cornerRadius: 13))
                } else {
                    Button { editing = stage; selected = stage.id } label: {
                        Image(systemName: "chevron.right").frame(width: 44, height: 44)
                    }.accessibilityLabel("detail.edit")
                }
            }
        }
        .contextMenu {
            if !last, let i = draft.stages.firstIndex(where: { $0.id == stage.id }) {
                Button("mq.up", systemImage: "arrow.up") { draft.stages.swapAt(i, i - 1) }.disabled(i == 0)
                Button("mq.down", systemImage: "arrow.down") { draft.stages.swapAt(i, i + 1) }
                    .disabled(i >= draft.stages.count - 2)
                Button("detail.delete", systemImage: "trash", role: .destructive) {
                    draft.stages.remove(at: i)
                    selected = draft.stages[min(i, draft.stages.count - 1)].id
                }
            }
        }
    }
}
