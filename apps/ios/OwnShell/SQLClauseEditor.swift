import OwnShellSSH
import SwiftUI

struct SQLClauseEditor: View {
    @Environment(\.dismiss) private var dismiss
    let source: QuerySource
    let clause: SQLQuery.Clause
    @State var draft: SQLQuery
    let apply: (SQLQuery) -> Void
    @State private var selected: SQLQuery.Clause?
    @State private var limit = ""
    @State private var offset = ""
    @State private var keyboardVisible = false

    private var tables: [String] { draft.joins.map(\.foreign.table).filter { !$0.isEmpty } }

    var body: some View {
        let preview = Result { try draft.lines(engine: source.database.engine, table: source.database.table) }
        NavigationStack {
            Form {
                controls
                Section("mq.code") {
                    switch preview {
                    case .success(let lines):
                        SQLPreview(lines: lines, hasMetrics: !draft.metrics.isEmpty,
                                   selected: Binding(get: { selected ?? clause }, set: { selected = $0 }))
                    case .failure(let error):
                        Text(message(error)).font(.subheadline).foregroundStyle(Shell.warning)
                    }
                    if (try? preview.get())?.contains(where: { $0.clause == clause }) != true {
                        Text(clause.explanation).font(.subheadline).foregroundStyle(Shell.muted)
                    }
                }.listRowBackground(Shell.panel)
            }.shellForm().autocorrectionDisabled().textInputAutocapitalization(.never)
            .shellTitle(String(localized: clause.title), subtitle: source.database.table)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("common.cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("mq.apply") { apply(draft); dismiss() }.disabled((try? preview.get()) == nil)
                        .accessibilityIdentifier("sqlApply")
                }
            }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if keyboardVisible {
                HStack {
                    ScrollView(.horizontal, showsIndicators: false) {
                        if let lines = try? preview.get() {
                            let key: SQLQuery.Clause = clause == .group ? .select : clause
                            if let line = lines.last(where: { $0.clause == key }) {
                                QuerySyntax(text: line.text.replacingOccurrences(of: "\n", with: " "), sql: true)
                                    .fixedSize()
                            }
                        } else if case .failure(let issue) = preview {
                            Text(message(issue)).font(.caption).foregroundStyle(Shell.warning)
                        }
                    }.frame(maxWidth: .infinity, alignment: .leading)
                    Button("sql.hideKeyboard", systemImage: "keyboard.chevron.compact.down") {
                        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
                    }.labelStyle(.iconOnly).frame(width: 44, height: 44).accessibilityIdentifier("sqlKeyboardDone")
                }.padding(.leading, 14).background(Shell.panel)
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in keyboardVisible = true }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in keyboardVisible = false }
        .tint(Shell.accent)
    }

    private func message(_ error: Error) -> LocalizedStringResource {
        guard let issue = error as? SQLQuery.Issue else { return "db.invalid" }
        return switch issue {
        case .column: "sql.invalid.column"
        case .value: "sql.invalid.value"
        case .join: "sql.invalid.join"
        case .group: "sql.invalid.group"
        case .order: "sql.invalid.order"
        case .limit: "sql.invalid.limit"
        case .size: "sql.invalid.size"
        }
    }

    @ViewBuilder private var controls: some View {
        switch clause {
        case .select, .from:
            Section {
                ForEach($draft.columns) { $column in
                    SQLColumnInput(source: source, tables: tables, column: $column)
                }.onDelete { draft.columns.remove(atOffsets: $0) }
                Button("sql.addColumn", systemImage: "plus") { draft.columns.append(.init()) }
                    .accessibilityIdentifier("sqlAddColumn")
            } footer: {
                Text(draft.metrics.isEmpty ? "sql.defaultColumns" : "sql.groupColumns")
            }.listRowBackground(Shell.panel)
        case .join:
            Section {
                ForEach($draft.joins) { $join in
                    let i = draft.joins.firstIndex { $0.id == join.id } ?? 0
                    SQLJoinInput(source: source, preceding: draft.joins.prefix(i).map(\.foreign.table), join: $join)
                }.onDelete { draft.joins.remove(atOffsets: $0) }
                Button("sql.addJoin", systemImage: "plus") { draft.joins.append(.init()) }
                    .disabled(draft.joins.count >= 12).accessibilityIdentifier("sqlAddJoin")
            }.listRowBackground(Shell.panel)
        case .filter:
            Section {
                if draft.filters.count > 1 {
                    Picker("sql.combine", selection: $draft.matchAll) {
                        Text("sql.and").tag(true)
                        Text("sql.or").tag(false)
                    }.pickerStyle(.segmented)
                }
                SQLFilters(source: source, joins: draft.joins, filters: $draft.filters, depth: 0)
            }.listRowBackground(Shell.panel)
        case .group:
            Section {
                ForEach($draft.metrics) { $metric in
                    VStack(alignment: .leading, spacing: 8) {
                        Picker("mq.metric", selection: $metric.function) {
                            ForEach(SQLQuery.Function.allCases, id: \.self) { fn in
                                Text(LocalizedStringKey("mq.metric." + fn.rawValue.lowercased())).tag(fn)
                            }
                        }.accessibilityIdentifier("sqlFunction")
                        SQLColumnInput(source: source, tables: tables, column: $metric.column,
                                       label: metric.function == .count ? "sql.countColumn" : "sql.column")
                    }
                }.onDelete { indexes in
                    let ids = indexes.map { draft.metrics[$0].id }
                    draft.metrics.remove(atOffsets: indexes)
                    draft.sorts.removeAll { sort in ids.contains(where: { $0 == sort.metricID }) }
                }
                Button("sql.addMetric", systemImage: "plus") { draft.metrics.append(.init()) }
                    .accessibilityIdentifier("sqlAddMetric")
            } footer: { Text("sql.groupColumns") }.listRowBackground(Shell.panel)
        case .order:
            Section {
                ForEach($draft.sorts) { $sort in
                    VStack(alignment: .leading, spacing: 10) {
                        if !draft.metrics.isEmpty {
                            Picker("sql.orderBy", selection: $sort.metricID) {
                                Text("sql.column").tag(nil as UUID?)
                                ForEach(draft.metrics) { metric in
                                    Text(verbatim: metric.label).tag(Optional(metric.id))
                                }
                            }.accessibilityIdentifier("sqlOrderBy")
                        }
                        if sort.metricID == nil { SQLColumnInput(source: source, tables: tables, column: $sort.column) }
                        Picker("mq.order", selection: $sort.descending) {
                            Text("mq.asc").tag(false)
                            Text("mq.desc").tag(true)
                        }.pickerStyle(.segmented)
                    }
                }.onDelete { draft.sorts.remove(atOffsets: $0) }
                Button("sql.addSort", systemImage: "plus") { draft.sorts.append(.init()) }
                    .accessibilityIdentifier("sqlAddSort")
            }.listRowBackground(Shell.panel)
        case .limit:
            Section {
                LabeledContent("sql.rows") {
                    TextField("sql.rows", text: $limit).accessibilityIdentifier("sqlLimit")
                        .onChange(of: limit) { draft.limit = Int(limit) ?? -1 }
                }
                LabeledContent("mq.kind.skip") {
                    TextField("mq.kind.skip", text: $offset).accessibilityIdentifier("sqlOffset")
                        .onChange(of: offset) { draft.offset = Int(offset) ?? -1 }
                }
            }.listRowBackground(Shell.panel).keyboardType(.numberPad).multilineTextAlignment(.trailing)
                .onAppear { limit = String(draft.limit); offset = String(draft.offset) }
        }
    }
}

private struct SQLJoinInput: View {
    let source: QuerySource
    let preceding: [String]
    @Binding var join: SQLQuery.Join
    @State private var pickTable = false

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Picker("sql.title.join", selection: $join.left) {
                Text(verbatim: "INNER JOIN").tag(false)
                Text(verbatim: "LEFT JOIN").tag(true)
            }.pickerStyle(.segmented)
            Text(join.left ? "sql.left" : "sql.inner").font(.caption).foregroundStyle(Shell.muted)
            HStack {
                QueryInput(label: "sql.otherTable", text: $join.foreign.table, identifier: "sqlOtherTable")
                Button("db.pickTable", systemImage: "list.bullet") { pickTable = true }
                    .labelStyle(.iconOnly).buttonStyle(.borderless).accessibilityIdentifier("sqlPickTable")
            }
            SQLColumnInput(source: source, tables: preceding, column: $join.local, label: "sql.localColumn")
            SQLColumnInput(source: source, tables: [], column: $join.foreign, label: "sql.foreignColumn", foreign: true)
        }.sheet(isPresented: $pickTable) {
            ServerPicker(host: source.host, title: "db.table", icon: "tablecells", load: { connection in
                var request = source.request
                request.table = ""
                let names = try await source.login.read(request, target: source.target, on: connection)
                return names.filter { $0 != source.database.table && !preceding.contains($0) }
            }, name: { $0 }) { join.foreign.table = $0; join.foreign.name = "" }
        }
    }
}

private struct SQLColumnInput: View {
    let source: QuerySource
    let tables: [String]
    @Binding var column: SQLQuery.Column
    var label: LocalizedStringResource = "sql.column"
    var foreign = false
    @State private var pick = false

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            if !tables.isEmpty {
                Picker("db.table", selection: $column.table) {
                    Text(verbatim: source.database.table).tag("")
                    ForEach(tables, id: \.self) { table in Text(verbatim: table).tag(table) }
                }.pickerStyle(.menu).onChange(of: column.table) { column.name = "" }.accessibilityIdentifier("sqlTable")
            }
            HStack {
                QueryInput(label: label, text: $column.name, identifier: foreign ? "sqlForeign" : "sqlColumn")
                Button { pick = true } label: { Image(systemName: "list.bullet").frame(width: 44, height: 44) }
                    .accessibilityLabel("sql.pickColumn").buttonStyle(.borderless)
                    .disabled(foreign && column.table.isEmpty).accessibilityIdentifier(foreign ? "sqlPickForeign" : "sqlPickColumn")
            }
        }
        .sheet(isPresented: $pick) {
            ServerPicker(host: source.host, title: "sql.pickColumn", icon: "text.alignleft", load: { connection in
                var request = source.request
                if !column.table.isEmpty { request.table = column.table }
                request.listColumns = true
                return try await source.login.read(request, target: source.target, on: connection)
            }, name: { $0 }) { column.name = $0 }
        }
    }
}

private struct SQLFilters: View {
    let source: QuerySource
    let joins: [SQLQuery.Join]
    @Binding var filters: [SQLQuery.Filter]
    let depth: Int

    var body: some View {
        ForEach($filters) { $filter in
            if filter.op.group {
                NavigationLink {
                    Form {
                        Section {
                            Picker("sql.combine", selection: $filter.op) {
                                Text("sql.and").tag(SQLQuery.Comparison.and)
                                Text("sql.or").tag(SQLQuery.Comparison.or)
                            }.pickerStyle(.segmented)
                            SQLFilters(source: source, joins: joins, filters: $filter.children, depth: depth + 1)
                        }.listRowBackground(Shell.panel)
                        Section("mq.code") {
                            if let text = predicate(filter) { QuerySyntax(text: text, sql: true) }
                            else { Text("sql.invalid.group").foregroundStyle(Shell.warning) }
                            Text(filter.op == .and ? "sql.help.and" : "sql.help.or").font(.subheadline)
                        }.listRowBackground(Shell.panel)
                    }.shellForm().navigationTitle("sql.filterGroup")
                        .autocorrectionDisabled().textInputAutocapitalization(.never)
                } label: {
                    Label { Text(verbatim: filter.label) } icon: { Image(systemName: "square.stack") }
                }
            } else {
                SQLCondition(source: source, tables: joins.map(\.foreign.table), filter: $filter)
            }
        }.onDelete { filters.remove(atOffsets: $0) }
        Button("mq.addCondition", systemImage: "plus") { filters.append(.init()) }
            .accessibilityIdentifier("sqlAddCondition")
        if depth < 8 {
            Button("mq.addGroup", systemImage: "square.stack") {
                var group = SQLQuery.Filter(.or)
                group.children = [.init()]
                filters.append(group)
            }.accessibilityIdentifier("sqlAddGroup")
        }
    }

    private func predicate(_ filter: SQLQuery.Filter) -> String? {
        var query = SQLQuery()
        query.joins = joins
        query.filters = [filter]
        return try? query.lines(engine: source.database.engine, table: source.database.table)
            .first { $0.clause == .filter }?.text
    }
}

private struct SQLCondition: View {
    let source: QuerySource
    let tables: [String]
    @Binding var filter: SQLQuery.Filter

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            SQLColumnInput(source: source, tables: tables, column: $filter.column)
            Picker("mq.operator", selection: $filter.op) {
                ForEach(SQLQuery.Comparison.allCases.filter { !$0.group }, id: \.self) { op in
                    Text(title(op)).tag(op)
                }
            }.accessibilityIdentifier("sqlCompare")
            if !filter.op.unary {
                if filter.op != .contains && filter.op != .startsWith {
                    Picker("mq.format", selection: $filter.format) {
                        Text("mq.type.string").tag(SQLQuery.Format.text)
                        Text("mq.type.number").tag(SQLQuery.Format.number)
                        Text("mq.type.boolean").tag(SQLQuery.Format.boolean)
                    }.accessibilityIdentifier("sqlFormat")
                }
                if filter.format == .boolean && ![.oneOf, .between, .contains, .startsWith].contains(filter.op) {
                    Picker("mq.value", selection: $filter.value) {
                        Text(verbatim: "true").tag("true")
                        Text(verbatim: "false").tag("false")
                    }.pickerStyle(.segmented)
                } else {
                    QueryInput(label: filter.op == .oneOf ? "mq.values" : "mq.value", text: $filter.value, identifier: "sqlValue")
                    if filter.op == .between {
                        QueryInput(label: "sql.upper", text: $filter.upper, identifier: "sqlUpper")
                    }
                }
            }
        }.onChange(of: filter.format) { if filter.format == .boolean { filter.value = "true" } }
    }

    private func title(_ op: SQLQuery.Comparison) -> LocalizedStringResource {
        switch op {
        case .eq: "mq.op.eq"
        case .ne: "mq.op.ne"
        case .gt: "mq.op.gt"
        case .gte: "mq.op.gte"
        case .lt: "mq.op.lt"
        case .lte: "mq.op.lte"
        case .contains: "mq.op.contains"
        case .startsWith: "mq.op.startsWith"
        case .oneOf: "mq.op.in"
        case .between: "sql.between"
        case .isNull: "sql.null"
        case .notNull: "sql.notNull"
        case .and: "sql.and"
        case .or: "sql.or"
        }
    }
}
