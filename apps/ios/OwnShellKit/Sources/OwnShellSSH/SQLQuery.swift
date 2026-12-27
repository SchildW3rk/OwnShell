import Foundation

/// The saved draft contains selections and typed values, never executable SQL.
public struct SQLQuery: Codable, Equatable, Sendable {
    public struct Column: Codable, Equatable, Identifiable, Sendable {
        public private(set) var id = UUID()
        public var table: String
        public var name: String
        public init(_ name: String = "", table: String = "") {
            self.table = table
            self.name = name
        }
    }

    public struct Join: Codable, Equatable, Identifiable, Sendable {
        public private(set) var id = UUID()
        public var left = false
        public var local = Column()
        public var foreign = Column()
        public init() {}
    }

    public enum Comparison: String, CaseIterable, Codable, Sendable {
        case eq = "=", ne = "<>", gt = ">", gte = ">=", lt = "<", lte = "<="
        case contains, startsWith, oneOf, between, isNull, notNull, and, or
        public var group: Bool { self == .and || self == .or }
        public var unary: Bool { self == .isNull || self == .notNull }
    }

    public enum Format: String, CaseIterable, Codable, Sendable { case text, number, boolean }

    public struct Filter: Codable, Equatable, Identifiable, Sendable {
        public private(set) var id = UUID()
        public var column = Column()
        public var op: Comparison
        public var format = Format.text
        public var value = ""
        public var upper = ""
        public var children: [Filter] = []

        public init(_ op: Comparison = .eq) { self.op = op }
    }

    public enum Function: String, CaseIterable, Codable, Sendable {
        case count = "COUNT", sum = "SUM", avg = "AVG", min = "MIN", max = "MAX"
    }

    public struct Metric: Codable, Equatable, Identifiable, Sendable {
        public private(set) var id = UUID()
        public var function: Function
        public var column = Column()
        public init(_ function: Function = .count) { self.function = function }
    }

    public struct Sort: Codable, Equatable, Identifiable, Sendable {
        public private(set) var id = UUID()
        public var column = Column()
        public var metricID: UUID?
        public var descending = false
        public init() {}
    }

    public enum Clause: String, CaseIterable, Sendable, Identifiable {
        case select, from, join, filter, group, order, limit
        public var id: String { rawValue }
    }

    public enum Issue: Error { case column, join, value, group, order, limit, size }

    public var columns: [Column] = []
    public var joins: [Join] = []
    public var filters: [Filter] = []
    public var matchAll = true
    public var metrics: [Metric] = []
    public var sorts: [Sort] = []
    public var limit = 50
    public var offset = 0

    public init() {}

    public func lines(engine: DatabaseCLI.Engine, table: String) throws -> [(clause: Clause, text: String)] {
        let pg = engine == .postgres
        guard engine != .mongo else { throw DatabaseCLI.Failure.invalidInput }
        guard (1...500).contains(limit), (0...5_000_000).contains(offset) else { throw Issue.limit }
        guard joins.count <= 12, columns.count + metrics.count <= 100, sorts.count <= 20 else { throw Issue.size }
        func identifier(_ name: String) throws -> String {
            guard DatabaseCLI.identifier(name), name.utf8.count <= (pg ? 63 : 64) else { throw Issue.column }
            return pg ? "\"\(name)\"" : "`\(name)`"
        }
        func relation(_ name: String) throws -> String {
            try (pg ? "public." : "") + identifier(name)
        }
        var tables = [table]
        func field(_ column: Column) throws -> String {
            guard let index = tables.firstIndex(of: column.table.isEmpty ? table : column.table) else { throw Issue.join }
            return try "t\(index)." + identifier(column.name)
        }

        let from = try relation(table)
        var joinLines: [String] = []
        for join in joins {
            let other = join.foreign.table
            guard !other.isEmpty, !tables.contains(other) else { throw Issue.join }
            let local = try field(join.local)
            let alias = "t\(tables.count)"
            tables.append(other)
            let kind = join.left ? "LEFT JOIN" : "INNER JOIN"
            joinLines.append(try "\(kind) \(relation(other)) AS \(alias) ON \(local) = \(field(join.foreign))")
        }

        var lines: [(Clause, String)] = []
        let keys = try columns.map(field)
        guard Set(keys).count == keys.count else { throw Issue.column }
        var selections: [String] = []
        var usedNames = Set<String>()
        for (i, key) in keys.enumerated() {
            let name = columns[i].name
            if usedNames.insert(name.lowercased()).inserted {
                selections.append(key)
            } else {
                let alias = "column_\(i + 1)"
                guard usedNames.insert(alias).inserted else { throw Issue.column }
                selections.append(try key + " AS " + identifier(alias))
            }
        }
        var aliases: [UUID: String] = [:]
        for (index, metric) in metrics.enumerated() {
            let value = try metric.function == .count && metric.column.name.isEmpty ? "*" : field(metric.column)
            let alias = metric.function.rawValue.lowercased() + "_\(index + 1)"
            guard usedNames.insert(alias).inserted else { throw Issue.column }
            let name = try identifier(alias)
            aliases[metric.id] = name
            selections.append("\(metric.function.rawValue)(\(value)) AS \(name)")
        }
        lines.append((.select, "SELECT " + (selections.isEmpty ? "t0.*" : selections.joined(separator: ",\n       "))))
        lines.append((.from, "FROM \(from) AS t0"))
        for join in joinLines { lines.append((.join, join)) }

        // Neither the SQL mode nor the CLI should interpret user backslash escapes.
        func literal(_ input: String, _ type: Format) throws -> String {
            guard input.utf8.count <= 4096, !input.utf8.contains(0) else { throw Issue.value }
            switch type {
            case .number:
                guard input.utf8.count <= 64, input.wholeMatch(of: #/-?[0-9]+(?:\.[0-9]+)?/#) != nil else { throw Issue.value }
                return input
            case .boolean:
                guard input == "true" || input == "false" else { throw Issue.value }
                return input.uppercased()
            case .text:
                if input.utf8.contains(0x5C) || input.rangeOfCharacter(from: .controlCharacters) != nil {
                    let hex = input.utf8.map { String(format: "%02x", $0) }.joined()
                    return pg ? "convert_from(decode('\(hex)','hex'),'UTF8')" : "CONVERT(X'\(hex)' USING utf8mb4)"
                }
                return "'" + input.replacingOccurrences(of: "'", with: "''", options: .literal) + "'"
            }
        }
        var remaining = 100
        func condition(_ f: Filter, depth: Int) throws -> String {
            remaining -= 1
            guard depth <= 8, remaining >= 0 else { throw Issue.size }
            if f.op.group {
                guard !f.children.isEmpty else { throw Issue.group }
                let indent = String(repeating: "  ", count: depth + 1)
                let items = try f.children.map { try condition($0, depth: depth + 1) }
                return "(" + items.joined(separator: "\n" + indent + (f.op == .and ? "AND " : "OR ")) + ")"
            }
            guard f.children.isEmpty, f.value.utf8.count <= 4096 else { throw Issue.value }
            let key = try field(f.column)
            switch f.op {
            case .and, .or: throw Issue.group
            case .isNull, .notNull: return key + (f.op == .isNull ? " IS NULL" : " IS NOT NULL")
            case .contains, .startsWith:
                guard !f.value.isEmpty else { throw Issue.value }
                let escaped = f.value.replacingOccurrences(of: "!", with: "!!", options: .literal)
                    .replacingOccurrences(of: "%", with: "!%", options: .literal)
                    .replacingOccurrences(of: "_", with: "!_", options: .literal)
                let pattern = (f.op == .contains ? "%" : "") + escaped + "%"
                return try key + " LIKE " + literal(pattern, .text) + " ESCAPE '!'"
            case .oneOf:
                let values = f.value.components(separatedBy: ",").map { $0.trimmingCharacters(in: .whitespaces) }
                guard values.count <= 100, !values.contains("") else { throw Issue.value }
                return try key + " IN (" + values.map { try literal($0, f.format) }.joined(separator: ", ") + ")"
            case .between:
                return try key + " BETWEEN " + literal(f.value, f.format) + " AND " + literal(f.upper, f.format)
            default: return try key + " " + f.op.rawValue + " " + literal(f.value, f.format)
            }
        }
        if !filters.isEmpty {
            let parts = try filters.map { try condition($0, depth: 0) }
            lines.append((.filter, "WHERE " + parts.joined(separator: matchAll ? "\n  AND " : "\n  OR ")))
        }
        if !metrics.isEmpty && !keys.isEmpty { lines.append((.group, "GROUP BY " + keys.joined(separator: ", "))) }
        if !sorts.isEmpty {
            let terms = try sorts.map { sort in
                let term: String
                if let id = sort.metricID {
                    guard let alias = aliases[id] else { throw Issue.order }
                    term = alias
                } else {
                    term = try field(sort.column)
                    guard metrics.isEmpty || keys.contains(term) else { throw Issue.order }
                }
                return term + (sort.descending ? " DESC" : " ASC")
            }
            lines.append((.order, "ORDER BY " + terms.joined(separator: ", ")))
        }
        lines.append((.limit, "LIMIT \(limit)" + (offset > 0 ? " OFFSET \(offset)" : "")))
        guard lines.reduce(0, { $0 + $1.1.utf8.count + 1 }) <= 48_000 else { throw Issue.size }
        return lines
    }
}
