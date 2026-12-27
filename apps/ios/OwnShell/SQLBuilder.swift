import OwnShellSSH
import SwiftUI

extension SQLQuery.Clause {
    var title: LocalizedStringResource { LocalizedStringResource(String.LocalizationValue("sql.title." + rawValue)) }
    var explanation: LocalizedStringResource { LocalizedStringResource(String.LocalizationValue("sql.help." + rawValue)) }
    var icon: String {
        switch self {
        case .select: "tablecells"
        case .from: "cylinder"
        case .join: "link"
        case .filter: "line.3.horizontal.decrease"
        case .group: "function"
        case .order: "arrow.up.arrow.down"
        case .limit: "list.number"
        }
    }
}

extension SQLQuery.Column {
    var label: String { table.isEmpty ? name : table + "." + name }
}

extension SQLQuery.Filter {
    var label: String {
        if op.group { return (op == .and ? "AND" : "OR") + " · \(children.count)" }
        let symbol: String
        switch op {
        case .contains, .startsWith: symbol = "LIKE"
        case .oneOf: symbol = "IN"
        case .between: symbol = "BETWEEN"
        case .isNull: symbol = "IS NULL"
        case .notNull: symbol = "IS NOT NULL"
        default: symbol = op.rawValue
        }
        return column.label + " " + symbol + (op.unary ? "" : " " + value) + (op == .between ? " … " + upper : "")
    }
}

extension SQLQuery.Metric {
    var label: String { function.rawValue + "(" + (column.name.isEmpty ? "*" : column.label) + ")" }
}

struct SQLBuilder: View {
    let source: QuerySource
    @State private var initial: SQLQuery
    @State private var draft: SQLQuery
    @State private var editing: SQLQuery.Clause?
    @State private var selected = SQLQuery.Clause.select
    @State private var showCode = true

    init(source: QuerySource) {
        self.source = source
        var query = SQLQuery()
        if !source.database.field.isEmpty {
            var filter = SQLQuery.Filter()
            filter.column.name = source.database.field
            filter.value = source.database.value
            query.filters = [filter]
        }
        _initial = State(initialValue: query)
        _draft = State(initialValue: query)
    }

    var body: some View {
        let lines = try? draft.lines(engine: source.database.engine, table: source.database.table)
        QueryWorkspace(source: source, initial: initial, draft: $draft, canRun: lines != nil, read: { query, connection in
            var request = source.request
            request.sqlQuery = query
            return try await source.login.read(request, target: source.target, on: connection)
        }, didLoad: { selected = .select }) {
            VStack(spacing: 0) {
                ForEach(SQLQuery.Clause.allCases.filter { $0 != .from }) { clause in
                    row(clause)
                    if clause != .limit { Divider().overlay(Shell.line) }
                }
            }.padding(.horizontal, 14).background(Shell.panel, in: .rect(cornerRadius: 19))
            DisclosureGroup(isExpanded: $showCode) {
                if let lines {
                    SQLPreview(lines: lines, hasMetrics: !draft.metrics.isEmpty, selected: $selected)
                        .padding(12).background(Shell.panel, in: .rect(cornerRadius: 19))
                } else { Text("db.invalid").foregroundStyle(Shell.warning) }
            } label: {
                HStack {
                    Label("mq.code", systemImage: "chevron.left.forwardslash.chevron.right").font(.subheadline.bold())
                    Spacer()
                    Text(verbatim: "SQL").font(.caption.monospaced()).foregroundStyle(Shell.muted)
                }.frame(minHeight: 34)
            }
        }
        .sheet(item: $editing) { clause in
            SQLClauseEditor(source: source, clause: clause, draft: draft) { updated in
                draft = updated
                selected = clause
            }
        }
    }

    private func row(_ clause: SQLQuery.Clause) -> some View {
        let active = selected == clause || (selected == .from && clause == .select)
        let detail = summary(clause)
        return HStack(spacing: 6) {
            Button {
                editing = clause
            } label: {
                HStack(spacing: 10) {
                    Image(systemName: clause.icon).frame(width: 20).foregroundStyle(active ? Shell.accent : Shell.muted)
                    Text(clause.title).font(.subheadline.weight(.medium))
                    Spacer(minLength: 0)
                    if clause != .limit {
                        Text(verbatim: detail).lineLimit(1).truncationMode(.middle).font(.caption.monospaced())
                            .foregroundStyle(Shell.muted)
                        Image(systemName: detail.isEmpty ? "plus" : "chevron.right").font(.caption)
                            .foregroundStyle(detail.isEmpty ? Shell.accent : Shell.muted).frame(width: 18)
                    } else {
                        Text(verbatim: String(draft.limit)).font(.body.monospacedDigit())
                    }
                }.frame(minHeight: 48).contentShape(Rectangle())
            }.buttonStyle(.plain).accessibilityIdentifier("sql-" + clause.rawValue)
            if clause == .limit {
                Stepper("mq.kind.limit", value: $draft.limit, in: 1...500).labelsHidden()
                    .onChange(of: draft.limit) { selected = .limit }
            }
        }
    }

    private func summary(_ clause: SQLQuery.Clause) -> String {
        switch clause {
        case .select: return draft.columns.isEmpty ? (draft.metrics.isEmpty ? "∗" : draft.metrics.map(\.label).joined(separator: ", ")) : draft.columns.map(\.label).joined(separator: ", ")
        case .from: return source.database.table
        case .join: return draft.joins.map { $0.foreign.table }.joined(separator: ", ")
        case .filter: return draft.filters.map(\.label).joined(separator: draft.matchAll ? " AND " : " OR ")
        case .group: return draft.metrics.map(\.label).joined(separator: ", ")
        case .order:
            return draft.sorts.map { sort in
                let field = draft.metrics.first { $0.id == sort.metricID }?.label ?? sort.column.label
                return field + (sort.descending ? " ↓" : " ↑")
            }.joined(separator: ", ")
        case .limit: return ""
        }
    }
}

struct SQLPreview: View {
    let lines: [(clause: SQLQuery.Clause, text: String)]
    let hasMetrics: Bool
    @Binding var selected: SQLQuery.Clause

    var body: some View {
        let overall = hasMetrics && selected == .group && !lines.contains { $0.clause == .group }
        let current = overall ? SQLQuery.Clause.select : selected
        VStack(alignment: .leading, spacing: 0) {
            ForEach(lines.indices, id: \.self) { i in
                let line = lines[i]
                let active = line.clause == current
                Button { selected = line.clause } label: {
                    QuerySyntax(text: line.text, sql: true).padding(6)
                        .frame(maxWidth: .infinity, minHeight: 38, alignment: .leading).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .background(active ? Shell.orange.opacity(0.1) : Color.clear, in: .rect(cornerRadius: 6))
                .overlay(alignment: .leading) { if active { Capsule().fill(Shell.orange).frame(width: 2) } }
                .accessibilityAddTraits(active ? .isSelected : [])
                if active && (i + 1 == lines.count || lines[i + 1].clause != current) {
                    let calculation = current == .select && hasMetrics
                    Label { Text(calculation ? "sql.calculation" : current.explanation).font(.subheadline).foregroundStyle(Shell.muted) } icon: {
                        Image(systemName: "lightbulb").foregroundStyle(Shell.accent)
                    }.padding(.vertical, 8)
                }
            }
        }
    }
}
