import OwnShellSSH
import SwiftUI

struct DatabaseResultRow: View {
    let text: String
    let engine: DatabaseCLI.Engine
    let index: Int
    var offset = 0
    @State private var expanded: Bool?
    @State private var original = false

    private var fields: [ResultField] {
        if engine == .mysql {
            // DatabaseCLI returns one column per line. Keep spaces inside the value.
            let lines = text.components(separatedBy: "\n")
            var columns: [ResultField] = []
            for line in lines {
                guard let separator = line.range(of: "  ") else { return [] }
                columns.append((String(line[..<separator.lowerBound]), String(line[separator.upperBound...])))
            }
            return columns
        }
        guard let object = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any] else { return [] }
        return sortedFields(object)
    }

    var body: some View {
        let fields = fields
        let open = expanded ?? (index == 0)
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Button { expanded = !open } label: {
                    HStack(spacing: 10) {
                        Image(systemName: open ? "chevron.down" : "chevron.right")
                            .font(.caption.bold()).foregroundStyle(Shell.accent).frame(width: 12)
                        Text("db.record \(offset + index + 1)").font(.subheadline.weight(.semibold)).layoutPriority(1)
                        if !open, let preview = summary(fields) {
                            Text(verbatim: preview).font(.caption.monospaced()).foregroundStyle(Shell.muted)
                                .lineLimit(1).truncationMode(.middle)
                        }
                    }
                    .frame(maxWidth: .infinity, minHeight: 40, alignment: .leading).contentShape(Rectangle())
                }
                if open && !fields.isEmpty {
                    Button { original.toggle() } label: {
                        Text(original ? "db.fields" : engine == .mysql ? "db.original" : "db.json")
                            .font(.caption.monospaced().weight(.medium)).foregroundStyle(Shell.accent)
                            .padding(.horizontal, 10).padding(.vertical, 5)
                            .background(Shell.control, in: .rect(cornerRadius: 7))
                            .frame(minHeight: 40).contentShape(Rectangle())
                    }
                }
            }.buttonStyle(.plain)
            if open {
                if original || fields.isEmpty {
                    Text(verbatim: text).font(.footnote.monospaced()).textSelection(.enabled)
                } else {
                    ResultFields(fields: fields).id(text)
                }
            }
        }
        .onChange(of: text) { expanded = nil; original = false }
    }

    private func summary(_ fields: [ResultField]) -> String? {
        guard let field = fields.first(where: { $0.name == "id" || $0.name == "_id" }) ?? fields.first else { return nil }
        if let object = field.value as? [String: Any], let id = object["$oid"] as? String { return id }
        if let string = field.value as? String { return String(string.prefix(72)) }
        if let number = field.value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() { return number.stringValue }
        return field.name
    }
}

private typealias ResultField = (name: String, value: Any)

private func sortedFields(_ object: [String: Any]) -> [ResultField] {
    object.sorted { $0.key < $1.key }.map { ($0.key, $0.value) }
}

private struct ResultFields: View {
    let depth: Int
    let count: Int
    let fieldAt: (Int) -> ResultField
    @State private var visible = 16

    init(fields: [ResultField], depth: Int = 0) {
        self.depth = depth
        count = fields.count
        fieldAt = { fields[$0] }
    }

    init(array: [Any], depth: Int) {
        self.depth = depth
        count = array.count
        fieldAt = { ("[\($0)]", array[$0]) }
    }

    var body: some View {
        let indent = (1...6).contains(depth)
        VStack(alignment: .leading, spacing: 0) {
            ForEach(0..<min(visible, count), id: \.self) { i in
                let field = fieldAt(i)
                Divider().overlay(Shell.line)
                if let object = field.value as? [String: Any], !object.isEmpty {
                    DisclosureGroup {
                        ResultFields(fields: sortedFields(object), depth: depth + 1)
                    } label: { label(field.name, "{ \(object.count) }") }
                } else if let array = field.value as? [Any], !array.isEmpty {
                    DisclosureGroup {
                        ResultFields(array: array, depth: depth + 1)
                    } label: { label(field.name, "[ \(array.count) ]") }
                } else {
                    ResultValue(field: field)
                }
            }
            if count > visible {
                Button("db.more") { visible += 16 }.buttonStyle(.borderless).foregroundStyle(Shell.accent).frame(minHeight: 44)
            }
        }
        .font(.footnote.monospaced())
        .disclosureGroupStyle(ResultBranch())
        .padding(.leading, indent ? 14 : 0)
        .overlay(alignment: .leading) {
            if indent { Rectangle().fill(Shell.accent.opacity(0.35)).frame(width: 1) }
        }
    }

    private func label(_ name: String, _ count: String) -> some View {
        HStack {
            Text(verbatim: name).foregroundStyle(Shell.accent)
            Spacer()
            Text(verbatim: count).foregroundStyle(Shell.muted).font(.caption.monospaced())
        }.frame(minHeight: 44)
    }
}

// A Form's default row action otherwise toggles every disclosure in the record.
private struct ResultBranch: DisclosureGroupStyle {
    func makeBody(configuration: Configuration) -> some View {
        Button { configuration.isExpanded.toggle() } label: {
            HStack {
                configuration.label
                Image(systemName: configuration.isExpanded ? "chevron.down" : "chevron.right")
                    .font(.caption.bold()).foregroundStyle(Shell.accent).frame(width: 12)
            }.contentShape(Rectangle())
        }.buttonStyle(.plain)
        if configuration.isExpanded { configuration.content }
    }
}

private struct ResultValue: View {
    let field: ResultField
    @State private var full = false

    var body: some View {
        let (value, color) = display
        let long = value.prefix(121).count > 120 || value.contains(where: \.isNewline)
        let key = Text(verbatim: field.name).foregroundStyle(Shell.muted)
        let content = Text(verbatim: value).foregroundStyle(color).textSelection(.enabled)
        VStack(alignment: .leading, spacing: 4) {
            if long {
                key
                if full { content }
                else { Text(verbatim: String(value.prefix(120))).foregroundStyle(color).lineLimit(3) }
                Button(full ? "db.less" : "db.more") { full.toggle() }
                    .font(.caption.weight(.medium)).buttonStyle(.borderless).foregroundStyle(Shell.accent).frame(minHeight: 40)
            } else {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 12) { key.fixedSize(); Spacer(minLength: 0); content.fixedSize() }
                    VStack(alignment: .leading, spacing: 4) { key; content }
                }
            }
        }
        .frame(maxWidth: .infinity, minHeight: 26, alignment: .leading)
        .padding(.vertical, 7)
    }

    private var display: (String, Color) {
        if let string = field.value as? String { return (string.isEmpty ? "\"\"" : string, Shell.text) }
        if field.value is [Any] { return ("[]", Shell.muted) }
        if field.value is [String: Any] { return ("{}", Shell.muted) }
        if let number = field.value as? NSNumber {
            if CFGetTypeID(number) == CFBooleanGetTypeID() {
                return (number.boolValue ? "true" : "false", Shell.success)
            }
            return (number.stringValue, Shell.warning)
        }
        return ("null", Shell.muted)
    }
}
