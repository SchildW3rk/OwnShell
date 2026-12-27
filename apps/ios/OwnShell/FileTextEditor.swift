import SwiftUI
import UIKit

/// Only TextKit's rendering attributes are colored. Selection, undo and SFTP use plain text.
struct FileTextEditor: UIViewRepresentable {
    let path: String
    @Binding var text: String

    func makeCoordinator() -> Coordinator { Coordinator(text: $text) }

    func makeUIView(context: Context) -> UITextView {
        let view = UITextView(usingTextLayoutManager: true)
        view.backgroundColor = .clear
        view.textColor = UIColor(Shell.text)
        view.font = UIFontMetrics(forTextStyle: .footnote).scaledFont(for: .monospacedSystemFont(ofSize: 13, weight: .regular))
        view.adjustsFontForContentSizeCategory = true
        view.autocorrectionType = .no
        view.autocapitalizationType = .none
        view.spellCheckingType = .no
        view.smartQuotesType = .no
        view.smartDashesType = .no
        view.smartInsertDeleteType = .no
        view.delegate = context.coordinator
        if let syntax = FileSyntax(path: path) {
            view.textLayoutManager?.renderingAttributesValidator = syntax.highlight
        }
        return view
    }

    func updateUIView(_ view: UITextView, context: Context) {
        // Only replace the buffer on load, discard or reload, never during composition.
        if view.markedTextRange == nil && view.text != text { view.text = text }
    }

    final class Coordinator: NSObject, UITextViewDelegate {
        @Binding var text: String

        init(text: Binding<String>) { _text = text }

        func textViewDidChange(_ textView: UITextView) { text = textView.text }
    }
}

private struct FileSyntax {
    let expression: NSRegularExpression
    let colors: [UIColor]

    init?(path: String) {
        let name = (path as NSString).lastPathComponent.lowercased()
        let ext: String
        if name == "dockerfile" || name.hasPrefix("dockerfile.") { ext = "dockerfile" }
        else if name == ".env" || name.hasPrefix(".env.") { ext = "env" }
        else if [".bashrc", ".zshrc", ".profile"].contains(name) { ext = "sh" }
        else { ext = (name as NSString).pathExtension }
        let quoted = #""(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'"#
        let number = #"\b(?:0x[\da-fA-F]+|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)\b"#
        let literals = #"\b(?:true|false|null)\b"#
        let key = #"(?:\#(quoted)|(?<![\w.-])[\w.-]+)"#
        let comment = #"(?:^|(?<=\s))#.*"#
        var rules: [(String, Color)]
        switch ext {
        case "ts", "tsx", "js", "jsx", "mjs", "cjs", "mts", "cts":
            let keyword = #"\b(?:as|async|await|break|case|catch|class|const|continue|default|delete|do|else|enum|export|extends|finally|for|from|function|if|implements|import|in|instanceof|interface|let|new|of|private|protected|public|readonly|return|static|switch|this|throw|try|type|typeof|undefined|var|void|while|yield|string|number|boolean|unknown|any)\b"#
            rules = [(#"//.*|/\*.*?(?:\*/|$)"#, Shell.muted),
                     (#"\#(quoted)|`(?:\\.|[^`\\])*`"#, Shell.success),
                     (keyword, Shell.accent), (#"\b[\w$]+(?=\h*\()"#, Shell.warning)]
        case "json", "jsonc", "json5":
            rules = [(#"//.*|/\*.*?(?:\*/|$)"#, Shell.muted), (key + #"(?=\h*:)"#, Shell.accent), (quoted, Shell.success)]
        case "yaml", "yml":
            // A colon in an image tag or URL is not a mapping separator.
            rules = [(comment, Shell.muted), (key + #"(?=\h*:(?:\s|$))"#, Shell.accent), (quoted, Shell.success)]
        case "toml", "ini", "conf", "env", "properties":
            rules = [(comment, Shell.muted), (key + #"(?=\h*=)"#, Shell.accent), (quoted, Shell.success)]
        case "dockerfile":
            rules = [(comment, Shell.muted), (#"^\h*[a-zA-Z]+"#, Shell.accent), (quoted, Shell.success)]
        case "sh", "bash", "zsh", "ksh", "bashrc", "zshrc", "profile":
            rules = [(comment, Shell.muted), (quoted, Shell.success),
                     (#"\b(?:if|then|else|elif|fi|for|do|done|while|in|case|esac|function|export|local|return|exit|echo|set|exec)\b"#, Shell.accent),
                     (#"\$(?:\{[^}]*\}|\w+|[?#@*])|\b\w+(?==)"#, Shell.warning)]
        case "css", "scss":
            rules = [(#"/\*.*?(?:\*/|$)"#, Shell.muted), (quoted, Shell.success),
                     (#"(?<![\w-])[\w-]+(?=\h*:)"#, Shell.accent), (#"#[\da-fA-F]{3,8}\b"#, Shell.warning)]
        default:
            return nil
        }
        rules += [(literals, Shell.accent), (number, Shell.warning)]
        // One capture per rule, so a comment or a quoted value consumes every token inside it.
        let pattern = rules.map { "(\($0.0))" }.joined(separator: "|")
        do {
            expression = try NSRegularExpression(pattern: pattern)
        } catch {
            assertionFailure("Invalid file syntax pattern: \(error)")
            return nil
        }
        colors = rules.map { UIColor($0.1) }
    }

    func highlight(_ layout: NSTextLayoutManager, _ fragment: NSTextLayoutFragment) {
        // After an edit a previously colored keyword may now be plain text.
        layout.removeRenderingAttribute(.foregroundColor, for: fragment.rangeInElement)
        guard let paragraph = fragment.textElement as? NSTextParagraph,
              let origin = paragraph.elementRange?.location,
              let content = layout.textContentManager else { return }
        let line = paragraph.attributedString
        // shortcut: highlight per paragraph, skipping minified lines. Use a parser if multiline syntax is needed.
        guard line.length <= 16_384 else { return }
        expression.enumerateMatches(in: line.string, range: NSRange(location: 0, length: line.length)) { match, _, _ in
            guard let match, let index = colors.indices.first(where: { match.range(at: $0 + 1).location != NSNotFound }),
                  let start = content.location(origin, offsetBy: match.range.location),
                  let end = content.location(start, offsetBy: match.range.length),
                  let range = NSTextRange(location: start, end: end) else { return }
            layout.addRenderingAttribute(.foregroundColor, value: colors[index], for: range)
        }
    }
}
