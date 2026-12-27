import Foundation

/// A draft contains only structured inputs. Generated mongosh code is never deserialized.
public struct MongoQuery: Codable, Equatable, Sendable {
    public enum Kind: String, Codable, CaseIterable, Sendable {
        case match, sort, lookup, unwind, group, project, skip, count, limit
    }

    public enum Metric: String, Codable, CaseIterable, Sendable {
        case count, sum, avg, min, max, first, last, push, addToSet
    }

    public enum Comparison: String, Codable, CaseIterable, Sendable {
        case eq, ne, gt, gte, lt, lte, contains, startsWith, exists, size
        case oneOf = "in", nin, all, and, or, nor, elemMatch

        public var isGroup: Bool { [.and, .or, .nor, .elemMatch].contains(self) }
        public var isList: Bool { [.oneOf, .nin, .all].contains(self) }
    }

    public enum Format: String, Codable, CaseIterable, Sendable {
        case string, number, boolean, date, objectID, null
    }

    public struct Filter: Codable, Equatable, Identifiable, Sendable {
        public let id: UUID
        public var field: String
        public var op: Comparison
        public var format: Format
        public var value: String
        public var children: [Filter] = []

        public init(field: String = "", op: Comparison = .eq, format: Format = .string, value: String = "") {
            id = UUID()
            self.field = field
            self.op = op
            self.format = format
            self.value = value
        }

        public var valueFormat: Format {
            switch op {
            case .exists: .boolean
            case .size: .number
            case .contains, .startsWith: .string
            default: format
            }
        }

        public func expression() throws -> String { try expression(depth: 0) }

        private func expression(depth: Int) throws -> String {
            guard depth <= 8, value.utf8.count <= 4096 else { throw invalid }
            if op.isGroup {
                guard !children.isEmpty else { throw invalid }
                let parts = try children.map { try $0.expression(depth: depth + 1) }
                let indent = String(repeating: "  ", count: depth + 1)
                let items = parts.joined(separator: ",\n" + indent + "  ")
                let group = "[\n" + indent + "  " + items + "\n" + indent + "]"
                if op == .elemMatch {
                    let inner = parts.count == 1 ? parts[0] : "{ $and: \(group) }"
                    return try "{ \(key(field)): { $elemMatch: \(inner) } }"
                }
                return "{ $\(op.rawValue): \(group) }"
            }
            guard children.isEmpty else { throw invalid }
            let name = try key(field)
            let operand: String
            if op == .contains || op == .startsWith {
                guard !value.isEmpty else { throw invalid }
                let pattern = (op == .startsWith ? "^" : "") + NSRegularExpression.escapedPattern(for: value)
                operand = try "$regex: " + quoted(pattern)
            } else if op == .size {
                guard let count = Int32(value), count >= 0 else { throw invalid }
                operand = "$size: \(count)"
            } else if op.isList {
                let values = value.components(separatedBy: ",").map { $0.trimmingCharacters(in: .whitespaces) }
                guard !values.contains(""), values.count <= 100, format != .null else { throw invalid }
                operand = try "$\(op.rawValue): [" + values.map(literal).joined(separator: ", ") + "]"
            } else {
                operand = try "$\(op.rawValue): " + literal(value)
            }
            return "{ \(name): { \(operand) } }"
        }

        private func literal(_ input: String) throws -> String {
            switch valueFormat {
            case .string: return try quoted(input)
            case .null: return "null"
            case .boolean:
                guard input == "true" || input == "false" else { throw invalid }
                return input
            case .number:
                guard let number = try? JSONDecoder().decode(Double.self, from: Data(input.utf8)),
                      number.isFinite, abs(number) <= 9_007_199_254_740_991 else { throw invalid }
                return number.rounded() == number ? String(Int64(number)) : String(number)
            case .objectID:
                guard input.utf8.count == 24, input.allSatisfy(\.isHexDigit) else { throw invalid }
                return try "ObjectId(\(quoted(input)))"
            case .date:
                let parser = ISO8601DateFormatter()
                parser.formatOptions.insert(.withFractionalSeconds)
                guard let date = parser.date(from: input) ?? ISO8601DateFormatter().date(from: input) else { throw invalid }
                return "ISODate('\(parser.string(from: date))')"
            }
        }
    }

    public struct Stage: Codable, Equatable, Identifiable, Sendable {
        public let id: UUID
        public let kind: Kind
        public var filter = Filter()
        public var field = ""
        public var descending = false
        public var amount = 50
        public var from = ""
        public var foreignField = "_id"
        public var alias = ""
        public var metric = Metric.count
        public var metricField = ""

        public init(_ kind: Kind) {
            self.id = UUID()
            self.kind = kind
            if kind == .count || kind == .group { alias = "total" }
            if kind == .skip { amount = 0 }
        }

        public func argument() throws -> String {
            switch kind {
            case .match: return try filter.expression()
            case .sort: return try "{ \(key(field)): \(descending ? -1 : 1) }"
            case .limit, .skip:
                guard (kind == .limit ? 1...500 : 0...5_000_000).contains(amount) else { throw invalid }
                return String(amount)
            case .lookup:
                guard DatabaseCLI.identifier(from, extra: ".") else { throw invalid }
                return try "{ from: \(quoted(from)), localField: \(quoted(path(field))), foreignField: \(quoted(path(foreignField))), as: \(quoted(path(alias))) }"
            case .unwind: return try quoted("$" + path(field))
            case .project:
                let fields = field.components(separatedBy: ",").map { $0.trimmingCharacters(in: .whitespaces) }
                guard Set(fields).count == fields.count else { throw invalid }
                return try "{ " + fields.map { try key($0) + ": 1" }.joined(separator: ", ") + " }"
            case .group:
                guard alias != "_id", !alias.contains(".") else { throw invalid }
                let by = try field.isEmpty ? "null" : quoted("$" + path(field))
                let accumulator = try metric == .count ? "$sum: 1" : "$\(metric.rawValue): " + quoted("$" + path(metricField))
                return try "{ _id: \(by), \(key(alias)): { \(accumulator) } }"
            case .count:
                guard !alias.contains(".") else { throw invalid }
                return try quoted(path(alias))
            }
        }
    }

    public var stages: [Stage] = [Stage(.limit)]
    public init() {}

    // Keep an explicit final bound even if a join or unwind multiplies rows.
    public func lines(database: String, collection: String) throws -> [String] {
        guard DatabaseCLI.identifier(database), DatabaseCLI.identifier(collection, extra: "."),
              stages.last?.kind == .limit, stages.count <= 100 else { throw invalid }
        let source = "db.getSiblingDB('\(database)')\n  .getCollection('\(collection)')"
        let order: [Kind] = [.match, .sort, .skip, .limit]
        let find = order.filter { kind in stages.contains { $0.kind == kind } } == stages.map(\.kind)
        var lines = [source + (find ? (stages.first?.kind == .match ? "" : ".find({})") : ".aggregate([")]
        var size = source.utf8.count
        for (index, stage) in stages.enumerated() {
            let argument = try stage.argument()
            let line: String
            if find {
                let method = stage.kind == .match ? "find" : stage.kind.rawValue
                line = "  .\(method)(\(argument))"
            } else {
                line = "  { $\(stage.kind.rawValue): \(argument) }" + (index + 1 == stages.count ? "" : ",")
            }
            size += line.utf8.count
            guard size <= 48_000 else { throw invalid }
            lines.append(line)
        }
        lines.append(find ? "  .maxTimeMS(10000)" : "], { maxTimeMS: 10000 })")
        return lines
    }
}

private let invalid = DatabaseCLI.Failure.invalidInput

private func path(_ field: String) throws -> String {
    guard DatabaseCLI.identifier(field, extra: "."), field.components(separatedBy: ".").allSatisfy({
        !$0.isEmpty && $0 != "__proto__"
    }) else { throw invalid }
    return field
}

private func key(_ field: String) throws -> String {
    try quoted(path(field))
}

private func quoted(_ value: String) throws -> String {
    String(decoding: try JSONEncoder().encode(value), as: UTF8.self)
}
