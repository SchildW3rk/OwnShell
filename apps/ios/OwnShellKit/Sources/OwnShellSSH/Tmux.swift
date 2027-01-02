import Foundation

public enum Tmux: Error {
    case unavailable
    case missing

    public enum Request: Equatable {
        case automatic
        case named(String)
        case resume(String)

        public var name: String? {
            switch self {
            case .automatic: nil
            case .named(let name), .resume(let name): name
            }
        }
    }

    static let ready = Data("\u{1e}OWN_TMUX\u{1f}".utf8)
    static let missingSession = Data("\u{1e}OWN_MISSING\u{1f}".utf8)
    static let probe = "command -v tmux >/dev/null 2>&1 && printf OWN_TMUX"

    static func automaticName(probeOutput: String) -> String? {
        guard probeOutput.trimmingCharacters(in: .whitespacesAndNewlines) == "OWN_TMUX" else { return nil }
        return "own-" + UUID().uuidString.prefix(8).lowercased()
    }

    public static func valid(_ name: String) -> Bool {
        (1...64).contains(name.utf8.count) && name.first != "-" &&
        name.utf8.allSatisfy { (48...57).contains($0) || (65...90).contains($0) || (97...122).contains($0) || $0 == 45 || $0 == 95 }
    }

    static func command(_ name: String, resume: Bool = false, automatic: Bool = false) throws -> String {
        guard valid(name) else { throw Tmux.unavailable }
        let target = SSH.quote("=" + name)
        var check = "command -v tmux >/dev/null || exit 1; "
        let action: String
        if resume {
            check += "tmux has-session -t \(target) || { printf '\\036OWN_MISSING\\037'; exit 1; }; "
            action = "attach-session -t \(target)"
        } else {
            // Only a manually entered name may attach to an existing session.
            action = (automatic ? "new-session -s " : "new-session -A -s ") + SSH.quote(name)
        }
        return check + "printf '\\036OWN_TMUX\\037'; exec tmux \(action) || exit\n"
    }
}
