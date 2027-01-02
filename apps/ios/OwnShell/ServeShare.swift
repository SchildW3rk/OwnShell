import Foundation
import OwnShellKit
import OwnShellSSH

/// A device-local association. The server is the source of truth for whether it is running.
struct ServeShare: Codable, Equatable, Identifiable {
    struct Node: Codable, Equatable {
        let id: String
        let dns: String
        let fingerprint: String
    }

    let node: Node
    let port: UInt16
    let target: UInt16
    let secure: Bool

    var id: String { "\(node.id):\(port)" }
    var endpoint: String { "\(node.dns):\(port)" }
    var address: String { "https://\(endpoint)/" }
    var proxy: String { (secure ? "https" : "http") + "://127.0.0.1:\(target)" }

    static func record(_ host: TeamProtocol.Item) -> LocalRecord<[Self]> {
        LocalRecord("tailscale-serve", host: host)
    }
}

struct ServeStatus {
    enum Failure: Error { case unavailable, offline, changed, unconfirmed, storage }
    enum State { case free, active, conflict }

    let node: ServeShare.Node
    let httpsEnabled: Bool
    private let config: [String: JSONValue]

    init(status: JSONValue, configuration: JSONValue, fingerprint: String) throws {
        guard status["BackendState"]?.string == "Running", let device = status["Self"],
              let id = device["ID"]?.string, !id.isEmpty,
              var dns = device["DNSName"]?.string else { throw Failure.offline }
        if dns.last == "." { dns.removeLast() }
        // Only a validated Tailscale DNS name can be handed to the system browser.
        guard dns.hasSuffix(".ts.net"), dns.utf8.count <= 253,
              dns.split(separator: ".", omittingEmptySubsequences: false).allSatisfy({ part in
                  (1...63).contains(part.count) && part.first != "-" && part.last != "-" &&
                  part.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-") }
              }) else { throw Failure.offline }
        node = ServeShare.Node(id: id, dns: dns, fingerprint: fingerprint)
        httpsEnabled = status["CertDomains"]?.array?.contains(.string(dns)) == true
        guard case .object(let root) = configuration,
              root.keys.allSatisfy(["TCP", "Web", "Foreground", "AllowFunnel", "Services"].contains)
        else { throw Failure.unavailable }
        config = root
    }

    func state(of share: ServeShare) -> State {
        guard share.node == node, share.port > 0, share.target > 0 else { return .conflict }
        let port = String(share.port)
        func entries(_ section: String, in source: [String: JSONValue]) -> [String: JSONValue]? {
            guard case .object(let fields) = source[section] ?? .object([:]) else { return nil }
            return fields.filter { $0.key == port || $0.key.hasSuffix(":" + port) }
        }
        // A foreground session, Funnel or even a second path makes this port ineligible.
        guard case .object(let foreground) = config["Foreground"] ?? .object([:]),
              foreground.values.allSatisfy({ session in
                  guard case .object(let fields) = session else { return false }
                  return ["TCP", "Web", "AllowFunnel"].allSatisfy { entries($0, in: fields)?.isEmpty == true }
              }),
              entries("AllowFunnel", in: config)?.isEmpty == true,
              let tcp = entries("TCP", in: config), let web = entries("Web", in: config)
        else { return .conflict }
        if tcp.isEmpty && web.isEmpty { return .free }
        let handler = JSONValue.object(["Proxy": .string(share.proxy)])
        let site = JSONValue.object(["Handlers": .object(["/": handler])])
        guard tcp == [port: .object(["HTTPS": .bool(true)])], web == [share.endpoint: site]
        else { return .conflict }
        return .active
    }

    static func read(on connection: SSHConnection) async throws -> Self {
        func json(_ command: String) async throws -> JSONValue {
            try Task.checkCancellation()
            let output = try await SSH.run(connection.client, command + " </dev/null 2>/dev/null", maxBytes: 512_000)
            guard let json = try? JSONValue.parse(Data(output.utf8)) else { throw Failure.unavailable }
            return json
        }
        let status = try await json("tailscale status --peers=false --json")
        let config = try await json("tailscale serve status --json")
        return try Self(status: status, configuration: config, fingerprint: connection.hostKey)
    }

    // Only numeric ports and a fixed loopback URL enter a command. Never reset a node's configuration.
    func command(for share: ServeShare, starting: Bool) throws -> String {
        if starting {
            guard httpsEnabled, state(of: share) == .free else { throw Failure.changed }
            return "tailscale serve --bg --https=\(share.port) --set-path=/ \(share.proxy)"
        }
        guard state(of: share) == .active else { throw Failure.changed }
        return "tailscale serve --https=\(share.port) --set-path=/ off"
    }
}
