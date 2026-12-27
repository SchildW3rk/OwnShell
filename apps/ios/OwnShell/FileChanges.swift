import SwiftUI

struct FileChanges: View {
    let path: String
    let before: String
    let after: String
    @Environment(\.dismiss) private var dismiss
    @State private var lines: [Change]?

    struct Change: Sendable {
        let marker: String
        let line: Int
        let text: String
    }

    var body: some View {
        NavigationStack {
            Group {
                if let lines {
                    ScrollView {
                        LazyVStack(alignment: .leading, spacing: 0) {
                            ForEach(lines.indices, id: \.self) { i in
                                let change = lines[i]
                                let color = change.marker == "+" ? Shell.success : change.marker == "-" ? Shell.danger : Shell.muted
                                HStack(alignment: .firstTextBaseline, spacing: 8) {
                                    Text(verbatim: String(change.line)).frame(width: 56, alignment: .trailing)
                                    Text(verbatim: change.marker)
                                    Text(verbatim: change.text).frame(maxWidth: .infinity, alignment: .leading)
                                }
                                .font(.footnote.monospaced()).foregroundStyle(color).padding(.vertical, 4)
                                .background(change.marker == " " ? Color.clear : color.opacity(0.1))
                            }
                        }
                    }
                } else { ProgressView() }
            }.shellPage().shellTitle(String(localized: "changes.title"), subtitle: path)
            .toolbar { Button("quick.close", systemImage: "xmark") { dismiss() } }
        }
        .task {
            let comparison = Task.detached { [before, after] in Self.compare(before, after) }
            lines = await comparison.value
        }
    }

    // Bound the quadratic case: show a full replacement for very large edited blocks.
    nonisolated static func compare(_ before: String, _ after: String) -> [Change] {
        let old = (before as NSString).components(separatedBy: "\n")
        let new = (after as NSString).components(separatedBy: "\n")
        var start = 0, end = old.count, stop = new.count
        while start < min(end, stop), old[start] == new[start] { start += 1 }
        while start < min(end, stop), old[end-1] == new[stop-1] { end -= 1; stop -= 1 }
        let a = old[start..<end], b = new[start..<stop]
        var removed = Set<Int>(), inserted = Set<Int>()
        if a.count + b.count <= 2000 {
            for change in b.difference(from: a) {
                switch change {
                case let .remove(offset, _, _): removed.insert(offset + start)
                case let .insert(offset, _, _): inserted.insert(offset + start)
                }
            }
        } else {
            func chunks(_ lines: ArraySlice<String>, marker: String) -> [Change] {
                stride(from: lines.startIndex, to: lines.endIndex, by: 100).map { first in
                    let block = lines[first..<min(first + 100, lines.endIndex)]
                    return Change(marker: marker, line: first + 1, text: block.joined(separator: "\n"))
                }
            }
            return chunks(a, marker: "-") + chunks(b, marker: "+")
        }
        var result: [Change] = []
        var i = max(0, start - 3), j = i
        while i < min(old.count, end + 3) || j < min(new.count, stop + 3) {
            if removed.contains(i) {
                result.append(Change(marker: "-", line: i + 1, text: old[i]))
                i += 1
            } else if inserted.contains(j) {
                result.append(Change(marker: "+", line: j + 1, text: new[j]))
                j += 1
            } else {
                result.append(Change(marker: " ", line: j + 1, text: new[j]))
                i += 1
                j += 1
            }
        }
        return result
    }
}
