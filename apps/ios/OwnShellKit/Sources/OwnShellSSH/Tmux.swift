import Foundation

public enum Tmux: Error {
    case unavailable
    static let ready = Data("\u{1e}OWN_TMUX\u{1f}".utf8)

    public static func valid(_ name: String) -> Bool {
        (1...64).contains(name.utf8.count) && name.first != "-" &&
        name.utf8.allSatisfy { (48...57).contains($0) || (65...90).contains($0) || (97...122).contains($0) || $0 == 45 || $0 == 95 }
    }

    static func command(_ name: String, resume: Bool = false) throws -> String {
        guard valid(name) else { throw Tmux.unavailable }
        let target = SSH.quote("=" + name)
        let check = resume ? "tmux has-session -t \(target)" : "command -v tmux >/dev/null"
        let action = resume ? "attach-session -t \(target)" : "new-session -A -s \(SSH.quote(name))"
        return "\(check) || exit 1; printf '\\036OWN_TMUX\\037'; exec tmux \(action) || exit\n"
    }
}
