import OwnShellSSH
import SwiftUI

extension MongoQuery.Kind {
    var title: LocalizedStringResource { LocalizedStringResource(String.LocalizationValue("mq.kind." + rawValue)) }

    var icon: String {
        switch self {
        case .match: "line.3.horizontal.decrease"
        case .sort: "arrow.up.arrow.down"
        case .lookup: "link"
        case .unwind: "list.bullet.indent"
        case .group: "square.stack.3d.up"
        case .project: "rectangle.split.3x1"
        case .skip: "forward.end"
        case .count: "number"
        case .limit: "list.number"
        }
    }
}

extension MongoQuery.Filter {
    var title: LocalizedStringResource { LocalizedStringResource(String.LocalizationValue("mq.op." + op.rawValue)) }
    var explanation: LocalizedStringResource { LocalizedStringResource(String.LocalizationValue("mq.help." + op.rawValue)) }
    var summary: String {
        if op.isGroup { return String(localized: title) + " · \(children.count)" }
        return [field, String(localized: title), valueFormat == .null ? "null" : value].joined(separator: " ")
    }
}

extension MongoQuery.Stage {
    var explanation: LocalizedStringResource {
        if kind == .match { return filter.explanation }
        if kind == .sort { return descending ? "mq.help.desc" : "mq.help.asc" }
        return LocalizedStringResource(String.LocalizationValue("mq.help." + kind.rawValue))
    }

    var summary: String {
        switch kind {
        case .match: stepValue == nil ? filter.summary : filter.field
        case .limit, .skip: String(localized: "mq.documents")
        case .group: (field.isEmpty ? "∗" : field) + " → " + alias
        case .count: alias
        case .lookup: from + " → " + alias
        default: field
        }
    }

    var stepRange: ClosedRange<Int> {
        switch kind {
        case .limit: 1...500
        case .skip: 0...5_000_000
        default: -9999...9999
        }
    }

    var stepValue: Int? {
        if kind == .limit || kind == .skip { return amount }
        guard kind == .match, filter.valueFormat == .number, !stepPrefix.isEmpty,
              let value = Int(filter.value), stepRange.contains(value) else { return nil }
        return value
    }

    var stepPrefix: String {
        guard kind == .match else { return "" }
        switch filter.op {
        case .eq: return "= "
        case .ne: return "≠ "
        case .gt: return "> "
        case .gte: return "≥ "
        case .lt: return "< "
        case .lte: return "≤ "
        default: return ""
        }
    }
}

struct MongoCode: View {
    let lines: [String]
    let stages: [MongoQuery.Stage]
    let selected: UUID?
    let select: (UUID) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(lines.indices, id: \.self) { i in
                if stages.indices.contains(i - 1) {
                    let stage = stages[i - 1]
                    let active = stage.id == selected
                    Button { select(stage.id) } label: {
                        QuerySyntax(text: lines[i]).padding(.vertical, 4).padding(.leading, 5)
                            .frame(maxWidth: .infinity, minHeight: 40, alignment: .leading)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .background(active ? Shell.orange.opacity(0.1) : Color.clear, in: .rect(cornerRadius: 6))
                    .overlay(alignment: .leading) { if active { Capsule().fill(Shell.orange).frame(width: 2) } }
                    .accessibilityAddTraits(active ? .isSelected : [])
                    if active {
                        Label { Text(stage.explanation).font(.subheadline).foregroundStyle(Shell.muted) } icon: {
                            Image(systemName: "lightbulb").foregroundStyle(Shell.accent)
                        }.padding(.vertical, 8)
                    }
                } else {
                    QuerySyntax(text: lines[i]).padding(.vertical, 5).padding(.leading, 5)
                }
            }
        }
        .padding(13).frame(maxWidth: .infinity, alignment: .leading)
        .background(Shell.panel, in: .rect(cornerRadius: 19))
    }
}

struct QuerySyntax: View {
    let text: String
    var sql = false
    private static let sqlTokens = try? NSRegularExpression(pattern: #""[^"]*"|`[^`]*`|'(?:''|[^'])*'|\b[A-Z_]+\b|\b[0-9]+(?:\.[0-9]+)?\b"#)
    private static let tokens = try? NSRegularExpression(pattern: #""(?:\\.|[^"\\])*"|'[^']*'|\$\w+|\b\w+(?=\()|-?\b\d+(?:\.\d+)?\b|\b(?:true|false|null)\b"#)

    var body: some View {
        Text(colored).font(.footnote.monospaced()).multilineTextAlignment(.leading)
            .fixedSize(horizontal: false, vertical: true)
    }

    private var colored: AttributedString {
        var result = AttributedString(text)
        // Code is language-neutral. A dictionary hyphen can look like part of a filter value.
        result.languageIdentifier = "zxx"
        let range = NSRange(text.startIndex..., in: text)
        for match in (sql ? Self.sqlTokens : Self.tokens)?.matches(in: text, range: range) ?? [] {
            guard let span = Range(match.range, in: text),
                  let target = Range(span, in: result) else { continue }
            let token = text[span]
            if token.hasPrefix("$") || (sql && token.first?.isUppercase == true) { result[target].foregroundColor = Shell.accent }
            else if token.first?.isNumber == true || token.first == "-" { result[target].foregroundColor = Shell.warning }
            else { result[target].foregroundColor = Shell.success }
        }
        return result
    }
}
