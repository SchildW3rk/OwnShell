import Foundation
import Network

/// Local TCP listeners and Docker host bindings, never container-only ports.
public struct ServerService: Identifiable, Equatable, Sendable {
    public let host: String
    public let port: Int
    public let container: String?
    public let containerPort: Int?
    public var id: String { "\(host):\(port)" }
    public var loopback: Bool { host == "127.0.0.1" || host == "::1" }

    public static func list(on connection: SSHConnection) async throws -> [ServerService] {
        let command = """
        (ss -H -ltn || netstat -ltn || netstat -an -p tcp) </dev/null 2>/dev/null
        printf '\\nexit:%s' "$?"
        """
        let (output, listed) = Docker.splitExit(try await SSH.run(connection.client, command, maxBytes: 512_000))
        try Task.checkCancellation()
        var containers: [Container] = []
        do {
            containers = try await Docker.containers(connection.client)
        } catch DockerFailure.unavailable where listed {
            // A plain SSH server can list listeners without access to Docker.
        }
        let services = parse(listeners: listed ? output : "", containers: containers)
        if !listed && services.isEmpty { throw CocoaError(.fileReadUnknown) }
        return services
    }

    static func parse(listeners: String, containers: [Container]) -> [ServerService] {
        var result: [String: ServerService] = [:]
        func add(_ address: Substring, name: String? = nil, target: Int? = nil) {
            guard let separator = address.lastIndex(of: ":") ?? address.lastIndex(of: "."),
                  let port = UInt16(address[address.index(after: separator)...]), port > 0 else { return }
            var host = String(address[..<separator]).trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
            switch host {
            case "*", "0.0.0.0", "": host = "127.0.0.1"
            case "::": host = "::1"
            default: guard IPv4Address(host) != nil || IPv6Address(host) != nil else { return }
            }
            if name == nil && [22, 53, 111, 631].contains(port) { return }
            let service = ServerService(host: host, port: Int(port), container: name, containerPort: target)
            result[service.id] = service
        }
        for line in listeners.split(separator: "\n") {
            let fields = line.split(whereSeparator: \.isWhitespace)
            guard fields.count >= 4, fields[0] == "LISTEN" || (fields[0].hasPrefix("tcp") && fields.contains("LISTEN")) else { continue }
            add(fields[3])
        }
        for container in containers where container.running {
            for mapping in container.ports.split(separator: ",") {
                let spec = mapping.trimmingCharacters(in: .whitespaces)
                guard spec.hasSuffix("/tcp"), let arrow = spec.range(of: "->"),
                      let target = UInt16(spec[arrow.upperBound...].dropLast(4)), target > 0 else { continue }
                let binding = spec[..<arrow.lowerBound]
                let address = binding.contains(":") ? binding : "127.0.0.1:" + binding
                add(address, name: container.name, target: Int(target))
            }
        }
        return result.values.sorted {
            if ($0.container != nil) != ($1.container != nil) { return $0.container != nil }
            if $0.port != $1.port { return $0.port < $1.port }
            return $0.host < $1.host
        }
    }
}
