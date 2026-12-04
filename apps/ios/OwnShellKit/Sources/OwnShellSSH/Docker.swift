import Citadel
import Foundation

public struct Container: Identifiable, Hashable, Sendable {
    public let id: String
    public let name: String
    public let image: String
    public let state: String // running, exited, paused, …
    public let status: String // "Up 3 hours", "Exited (0) 2 days ago"
    public var running: Bool { state == "running" }
}

public enum DockerFailure: Error, Equatable {
    /// Docker is missing or this user may not use it; carries the server's message.
    case unavailable(String)
}

/// Docker on a server, through the same commands the desktop app runs over SSH.
public enum Docker {
    public enum Action: String, CaseIterable, Sendable { case start, stop, restart }

    public static func containers(_ client: SSHClient) async throws -> [Container] {
        let output = try await SSH.run(client, "docker ps -a --format '{{json .}}' 2>&1; echo \"exit:$?\"")
        let (body, ok) = splitExit(output)
        guard ok else { throw DockerFailure.unavailable(body.trimmingCharacters(in: .whitespacesAndNewlines)) }
        return parse(body)
    }

    public static func run(_ action: Action, _ container: Container, on client: SSHClient) async throws {
        let output = try await SSH.run(client, "docker \(action.rawValue) \(quote(container.id)) 2>&1; echo \"exit:$?\"")
        let (body, ok) = splitExit(output)
        guard ok else { throw DockerFailure.unavailable(body.trimmingCharacters(in: .whitespacesAndNewlines)) }
    }

    /// Follows the log like `docker logs -f` and hands over each new piece until the task is cancelled
    /// (the command on the server is stopped then).
    public static func followLogs(_ container: Container, lines: Int = 300, on client: SSHClient, receive: @escaping @MainActor (String) -> Void) async throws {
        try await client.withExec("docker logs -f --tail \(lines) \(quote(container.id)) 2>&1") { inbound, _ in
            for try await chunk in inbound {
                // shortcut: a UTF-8 character split across two chunks shows as "�"; buffer the tail if that shows up in practice.
                switch chunk {
                case .stdout(let buffer), .stderr(let buffer): await receive(String(decoding: buffer.readableBytesView, as: UTF8.self))
                }
            }
        }
    }

    static func parse(_ output: String) -> [Container] {
        output.split(separator: "\n").compactMap { line in
            guard let data = line.data(using: .utf8), let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let id = json["ID"] as? String else { return nil }
            return Container(
                id: id, name: json["Names"] as? String ?? id, image: json["Image"] as? String ?? "",
                state: (json["State"] as? String ?? "").lowercased(), status: json["Status"] as? String ?? ""
            )
        }
        .sorted { a, b in a.running != b.running ? a.running : a.name.localizedStandardCompare(b.name) == .orderedAscending }
    }

    /// The commands end with `echo "exit:$?"` so a failure can be told apart from output.
    static func splitExit(_ output: String) -> (String, Bool) {
        guard let range = output.range(of: "exit:", options: .backwards) else { return (output, false) }
        let code = output[range.upperBound...].trimmingCharacters(in: .whitespacesAndNewlines)
        return (String(output[..<range.lowerBound]), code == "0")
    }

    static func quote(_ text: String) -> String { "'" + text.replacingOccurrences(of: "'", with: "'\\''") + "'" }
}
