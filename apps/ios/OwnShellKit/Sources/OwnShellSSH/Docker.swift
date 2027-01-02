import Citadel
import Foundation
import NIOCore

public struct Container: Identifiable, Hashable, Sendable {
    public let id: String
    public let name: String
    public let image: String
    public let state: String // running, exited, paused, …
    public let status: String // "Up 3 hours", "Exited (0) 2 days ago"
    public let project: String
    public let ports: String
    public var running: Bool { state == "running" }
}

public enum DockerFailure: Error, Equatable {
    /// Docker is missing or this user may not use it; carries the server's message.
    case unavailable(String)
    case shellUnavailable
}

/// Docker on a server, through the same commands the desktop app runs over SSH.
public enum Docker {
    // The marker is emitted inside /bin/sh, not by the host shell echoing the command.
    static let shellReady = Data("\u{1e}OWN_SHELL\u{1f}".utf8)

    static func shellCommand(_ container: Container) throws -> String {
        guard container.running, container.id.count == 12, container.id.allSatisfy(\.isHexDigit) else {
            throw DockerFailure.shellUnavailable
        }
        return "exec docker exec -it \(container.id) /bin/sh -c 'printf \"\\036OWN_SHELL\\037\"; exec /bin/sh -i' || exit\n"
    }

    public enum Action: String, CaseIterable, Sendable { case start, stop, restart }

    public static func containers(_ client: SSHClient) async throws -> [Container] {
        let format = #"{"ID":{{json .ID}},"Names":{{json .Names}},"Image":{{json .Image}},"State":{{json .State}},"Status":{{json .Status}},"Ports":{{json .Ports}},"Project":{{json (.Label "com.docker.compose.project")}}}"#
        let output = try await SSH.run(client, "docker ps -a --format '\(format)' 2>&1; echo \"exit:$?\"")
        let (body, ok) = splitExit(output)
        guard ok else { throw DockerFailure.unavailable(body.trimmingCharacters(in: .whitespacesAndNewlines)) }
        return parse(body)
    }

    public struct Metrics: Sendable {
        public fileprivate(set) var cpu: String?
        public fileprivate(set) var memory: String?
        public fileprivate(set) var restarts: Int?
        public fileprivate(set) var health: String?
    }

    /// Two batched calls, never a full inspect (its output includes environment secrets).
    public static func metrics(_ containers: [Container], on client: SSHClient) async throws -> [String: Metrics] {
        let ids = containers.map(\.id).filter { $0.count == 12 && $0.allSatisfy(\.isHexDigit) }
        guard !ids.isEmpty else { return [:] }
        let command = """
        docker inspect --type container --format '{{.Id}} {{.RestartCount}} {{if .State.Health}}{{.State.Health.Status}}{{else}}-{{end}}' \(ids.joined(separator: " ")) 2>/dev/null
        docker stats --no-stream --format '{{.ID}} {{.CPUPerc}} {{.MemUsage}}' 2>/dev/null || :
        """
        return parseMetrics(try await SSH.run(client, command))
    }

    static func parseMetrics(_ output: String) -> [String: Metrics] {
        var result: [String: Metrics] = [:]
        for line in output.split(separator: "\n") {
            let parts = line.split(separator: " ")
            guard parts.count >= 3, parts[0].allSatisfy(\.isHexDigit) else { continue }
            let id = String(parts[0].prefix(12))
            if parts[0].count == 64, let count = Int(parts[1]) {
                result[id, default: Metrics()].restarts = count
                result[id]?.health = String(parts[2])
            } else if parts[0].count == 12, parts[1].hasSuffix("%") {
                result[id, default: Metrics()].cpu = String(parts[1])
                result[id]?.memory = String(parts[2])
            }
        }
        return result
    }

    public static func run(_ action: Action, _ container: Container, on client: SSHClient) async throws {
        let output = try await SSH.run(client, "docker \(action.rawValue) \(SSH.quote(container.id)) 2>&1; echo \"exit:$?\"")
        let (body, ok) = splitExit(output)
        guard ok else { throw DockerFailure.unavailable(body.trimmingCharacters(in: .whitespacesAndNewlines)) }
    }

    static func logCommand(_ container: Container, lines: Int) -> String {
        // Avoid Docker's --tail scanner. Pass the history exit code separately from
        // the log bytes, even on shells without pipefail. SSH EOF ends a quiet follow.
        let script = """
        cutoff=$(date +%s) || exit 1
        history_logs() {
          if command -v timeout >/dev/null 2>&1; then
            timeout 20 docker logs --since 24h --until "$cutoff" -- "$1"
          else
            docker logs --since 24h --until "$cutoff" -- "$1"
          fi
        }
        exec 3>&1
        status=$({ { history_logs "$1" 2>&1; echo $? >&4; } | tail -n "$2" >&3; } 4>&1) || exit 1
        [ "$status" = 0 ] || exit 1
        exec 3<&0
        docker logs -f --since "$cutoff" -- "$1" </dev/null 2>&1 &
        logs=$!
        trap 'kill "$logs" 2>/dev/null; exit 1' HUP INT TERM
        (read -r _ <&3; kill "$logs" 2>/dev/null) &
        watcher=$!
        wait "$logs"
        status=$?
        kill "$watcher" 2>/dev/null
        exit "$status"
        """
        return "exec sh -c \(SSH.quote(script)) sh \(SSH.quote(container.id)) \(max(0, lines))"
    }

    /// Start with the last lines from the past day, then follow new output on the same SSH channel.
    public static func followLogs(_ container: Container, lines: Int = 300, on client: SSHClient, receive: @escaping @MainActor (String) -> Void) async throws {
        let command = logCommand(container, lines: lines)
        var receivedEOF = false
        do {
            try await client.withExec(command) { inbound, _ in
                for try await chunk in inbound {
                    try Task.checkCancellation()
                    // shortcut: a UTF-8 character split across two chunks shows as "�"; buffer the tail if that shows up in practice.
                    switch chunk {
                    case .stdout(let buffer), .stderr(let buffer): await receive(String(decoding: buffer.readableBytesView, as: UTF8.self))
                    }
                }
                receivedEOF = true
            }
        } catch ChannelError.alreadyClosed where receivedEOF {
            // A stopped container can end the exec channel before Citadel closes it.
            return
        }
    }

    static func parse(_ output: String) -> [Container] {
        output.split(separator: "\n").compactMap { line in
            guard let data = line.data(using: .utf8), let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let id = json["ID"] as? String else { return nil }
            return Container(
                id: id, name: json["Names"] as? String ?? id, image: json["Image"] as? String ?? "",
                state: (json["State"] as? String ?? "").lowercased(), status: json["Status"] as? String ?? "",
                project: json["Project"] as? String ?? "", ports: json["Ports"] as? String ?? ""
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
}
