import Foundation
import MoshBootstrap
import MoshCore

public enum MoshFailure: Error {
    case unavailable, unreachable
}

enum Mosh {
    enum Input: Sendable {
        case send(MoshClientOp)
        case path(available: Bool)
    }

    // Keep resize, typing and UDP handoffs in order. Never save a transport snapshot.
    static func send(_ input: AsyncStream<Input>, to client: MoshClientSession) async throws {
        var online: Bool?
        var pending: [MoshClientOp] = []
        for await event in input {
            try Task.checkCancellation()
            switch event {
            case .path(let available):
                let previous = online
                online = available
                if previous == nil && available { continue }
                if previous != false { _ = try await client.prepareForApplicationBackground() }
                guard available else { continue }
                try Task.checkCancellation()
                try await client.resumeFromApplicationBackground()
                for op in pending {
                    try Task.checkCancellation()
                    try await client.enqueue(op)
                }
                pending.removeAll()
            case .send(let op):
                if online == false {
                    guard pending.count < 4096 else { throw MoshFailure.unreachable }
                    pending.append(op)
                } else { try await client.enqueue(op) }
            }
        }
    }

    // Bootstrap over the pinned SSH connection. Never persist or display the connect line.
    static func launch(on connection: SSHConnection, host: String) async throws -> MoshClientSession {
        guard connection.via.isEmpty, !host.isEmpty else { throw MoshFailure.unavailable }
        do {
            let output = try await SSH.run(connection.client,
                "MOSH_SERVER_NETWORK_TMOUT=120 mosh-server new -c 256 -l LANG=C.UTF-8", maxBytes: 8192)
            let info = try MoshServerOutputParser.parse(output)
            guard (60000...61000).contains(info.port) else { throw MoshFailure.unavailable }
            let endpoint = MoshEndpoint(host: host, port: info.port, keyBase64_22: info.key)
            return MoshClientSession(endpoint: endpoint)
        } catch {
            throw MoshFailure.unavailable
        }
    }
}
