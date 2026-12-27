import OwnShellSSH
import SwiftUI

struct MongoStageEditor: View {
    @Environment(\.dismiss) private var dismiss
    let source: QuerySource
    @Binding var fields: [String]
    @State var stage: MongoQuery.Stage
    let apply: (MongoQuery.Stage) -> Void
    @State private var showCollections = false
    @State private var amount = ""

    var body: some View {
        let argument = try? stage.argument()
        NavigationStack {
            Form {
                Section {
                    controls
                }.listRowBackground(Shell.panel)
                Section("mq.code") {
                    if let argument {
                        QuerySyntax(text: "{ $\(stage.kind.rawValue): \(argument) }")
                    } else { Text("mq.check").font(.subheadline).foregroundStyle(Shell.muted) }
                    Label { Text(stage.explanation).font(.subheadline) } icon: {
                        Image(systemName: "lightbulb").foregroundStyle(Shell.accent)
                    }
                }.listRowBackground(Shell.panel)
            }
            .autocorrectionDisabled().textInputAutocapitalization(.never).shellForm()
            .onAppear { amount = String(stage.amount) }
            .shellTitle(String(localized: stage.kind.title), subtitle: source.database.table)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("common.cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("mq.apply") { apply(stage); dismiss() }.disabled(argument == nil)
                        .accessibilityIdentifier("mqApply")
                }
            }
            .sheet(isPresented: $showCollections) {
                ServerPicker(host: source.host, title: "db.collection", icon: "tablecells", load: {
                    try await source.read(nil, on: $0)
                }, name: { $0 }) { name in
                    stage.from = name
                    if stage.alias.isEmpty { stage.alias = name.replacingOccurrences(of: ".", with: "_") }
                }
            }
        }.tint(Shell.accent)
    }

    @ViewBuilder private var controls: some View {
        switch stage.kind {
        case .match:
            MongoFilterEditor(source: source, fields: $fields, filter: $stage.filter, depth: 0)
        case .sort:
            MongoField(source: source, fields: $fields, value: $stage.field)
            Picker("mq.order", selection: $stage.descending) {
                Text("mq.asc").tag(false)
                Text("mq.desc").tag(true)
            }.pickerStyle(.segmented)
        case .limit, .skip:
            LabeledContent("mq.documents") {
                TextField("mq.documents", text: $amount)
                    .keyboardType(.numberPad).multilineTextAlignment(.trailing).accessibilityIdentifier("mqAmount")
                    .onChange(of: amount) { stage.amount = Int(amount) ?? -1 }
            }
            Stepper(value: Binding(get: { stage.amount }, set: { amount = String($0) }), in: stage.stepRange) {
                Text(verbatim: "\(stage.stepRange.lowerBound) – \(stage.stepRange.upperBound)").foregroundStyle(Shell.muted)
            }
        case .lookup:
            HStack {
                QueryInput(label: "mq.from", text: $stage.from, identifier: "mqFrom")
                Button("db.pickCollection", systemImage: "list.bullet") { showCollections = true }
                    .labelStyle(.iconOnly).buttonStyle(.borderless)
            }
            MongoField(source: source, fields: $fields, value: $stage.field, label: "mq.localField")
            QueryInput(label: "mq.foreignField", text: $stage.foreignField, identifier: "mqForeign")
            QueryInput(label: "mq.alias", text: $stage.alias, identifier: "mqAlias")
        case .unwind:
            MongoField(source: source, fields: $fields, value: $stage.field)
        case .group:
            MongoField(source: source, fields: $fields, value: $stage.field, label: "mq.groupBy")
            Picker("mq.metric", selection: $stage.metric) {
                ForEach(MongoQuery.Metric.allCases, id: \.self) { metric in
                    Text(LocalizedStringKey("mq.metric." + metric.rawValue)).tag(metric)
                }
            }
            if stage.metric != .count {
                MongoField(source: source, fields: $fields, value: $stage.metricField, label: "mq.metricField")
            }
            QueryInput(label: "mq.alias", text: $stage.alias, identifier: "mqAlias")
        case .count:
            QueryInput(label: "mq.alias", text: $stage.alias, identifier: "mqAlias")
        case .project:
            MongoField(source: source, fields: $fields, value: $stage.field, label: "mq.projectFields", multiple: true)
        }
    }
}

private struct MongoField: View {
    let source: QuerySource
    @Binding var fields: [String]
    @Binding var value: String
    var label: LocalizedStringResource = "db.field"
    var multiple = false
    @State private var load = false

    var body: some View {
        HStack {
            QueryInput(label: label, text: $value, identifier: "mqField")
            Menu {
                Button("mq.fetchFields", systemImage: "arrow.clockwise") { load = true }
                ForEach(fields, id: \.self) { name in
                    Button { pick(name) } label: { Text(verbatim: name) }
                }
            } label: {
                Image(systemName: "list.bullet").frame(width: 44, height: 34)
            }.accessibilityLabel("mq.fields").accessibilityIdentifier("mqFields")
        }
        .sheet(isPresented: $load) {
            ServerPicker(host: source.host, title: "mq.fields", icon: "textformat", load: { connection in
                var sample = MongoQuery()
                sample.stages[0].amount = 5
                let names = QuerySource.fields(try await source.read(sample, on: connection))
                try Task.checkCancellation()
                fields = names
                return names
            }, name: { $0 }, select: pick)
        }
    }

    private func pick(_ name: String) {
        if multiple && !value.isEmpty { value += ", " + name }
        else { value = name }
    }
}

private struct MongoFilterEditor: View {
    let source: QuerySource
    @Binding var fields: [String]
    @Binding var filter: MongoQuery.Filter
    let depth: Int

    var body: some View {
        Picker("mq.operator", selection: $filter.op) {
            ForEach(MongoQuery.Comparison.allCases.filter { depth < 8 || !$0.isGroup }, id: \.self) { op in
                Text(LocalizedStringKey("mq.op." + op.rawValue)).tag(op)
            }
        }
        .accessibilityIdentifier("mqOperator")
        .onChange(of: filter.op) { _, op in
            if !op.isGroup { filter.children = [] }
            if op.isGroup && filter.children.isEmpty { filter.children = [.init()] }
            if op == .exists { filter.value = "true" }
            if op.isList && filter.format == .null { filter.format = .string }
        }
        if !filter.op.isGroup || filter.op == .elemMatch {
            MongoField(source: source, fields: $fields, value: $filter.field)
        }
        if filter.op.isGroup {
            ForEach($filter.children) { $child in
                NavigationLink {
                    Form {
                        Section {
                            MongoFilterEditor(source: source, fields: $fields, filter: $child, depth: depth + 1)
                        }.listRowBackground(Shell.panel)
                        Section("mq.code") {
                            if let text = try? child.expression() { QuerySyntax(text: text) }
                            else { Text("mq.check").foregroundStyle(Shell.warning) }
                            Text(child.explanation).font(.subheadline)
                        }.listRowBackground(Shell.panel)
                    }.shellForm().navigationTitle("mq.condition")
                        .autocorrectionDisabled().textInputAutocapitalization(.never)
                } label: {
                    Label {
                        if child.field.isEmpty && !child.op.isGroup { Text("mq.condition") }
                        else { Text(verbatim: child.summary).lineLimit(2) }
                    } icon: { Image(systemName: child.op.isGroup ? "square.stack" : "line.3.horizontal.decrease") }
                }
            }.onDelete { filter.children.remove(atOffsets: $0) }
            Button("mq.addCondition", systemImage: "plus") { filter.children.append(.init()) }
            Button("mq.addGroup", systemImage: "square.stack") {
                var subgroup = MongoQuery.Filter(op: .or)
                subgroup.children = [.init()]
                filter.children.append(subgroup)
            }.disabled(depth >= 7)
        } else {
            valueControls
        }
    }

    @ViewBuilder private var valueControls: some View {
        if ![.exists, .size, .contains, .startsWith].contains(filter.op) {
            Picker("mq.format", selection: $filter.format) {
                ForEach(MongoQuery.Format.allCases.filter { !filter.op.isList || $0 != .null }, id: \.self) { format in
                    Text(LocalizedStringKey("mq.type." + format.rawValue)).tag(format)
                }
            }
            .accessibilityIdentifier("mqFormat")
            .onChange(of: filter.format) { if filter.format == .boolean { filter.value = "true" } }
        }
        if filter.valueFormat == .boolean && !filter.op.isList {
            Picker("mq.value", selection: $filter.value) {
                Text(verbatim: "true").tag("true")
                Text(verbatim: "false").tag("false")
            }.pickerStyle(.segmented)
        } else if filter.valueFormat != .null {
            QueryInput(label: filter.op.isList ? "mq.values" : "mq.value", text: $filter.value, identifier: "mqValue")
            if filter.valueFormat == .date {
                Text(verbatim: "2026-01-01T00:00:00Z").font(.caption.monospaced()).foregroundStyle(Shell.muted)
            }
        }
    }
}
