import OwnShellKit
import OwnShellSSH

struct ContainerLogin: Codable, Equatable {
    var username = ""
    var password = ""
    var authSource = "admin"

    struct Target: Codable, Equatable {
        let address: String
        let sshUser: String
        let fingerprint: String
        let containerID: String
        let engine: String

        init?(host: TeamProtocol.Item, query: DatabaseCLI) {
            address = HostKeys.id(host)
            guard let trusted = HostKeys.get(address), let container = query.container else { return nil }
            sshUser = host.field("username")
            fingerprint = trusted
            containerID = container.id
            engine = query.engine.rawValue
        }
    }

    struct Saved: Codable {
        let target: Target
        let login: ContainerLogin
    }

    static func record(_ host: TeamProtocol.Item) -> LocalRecord<[Saved]> {
        LocalRecord("docker-db", host: host)
    }

    static func save(_ login: ContainerLogin?, for target: Target, on host: TeamProtocol.Item) throws {
        let store = record(host)
        var entries = try store.load() ?? []
        entries.removeAll { $0.target == target }
        if let login { entries.append(Saved(target: target, login: login)) }
        try store.save(entries.isEmpty ? nil : entries)
    }

    func read(_ query: DatabaseCLI, target: Target?, on connection: SSHConnection) async throws -> [String] {
        guard let container = query.container else { return try await query.read(on: connection) }
        // A newly accepted host key or a replacement container must never inherit the old password.
        guard let target, target.fingerprint == connection.hostKey, target.containerID == container.id,
              target.engine == query.engine.rawValue else { throw DatabaseCLI.Failure.containerUnavailable }
        if query.useContainerLogin { return try await query.read(on: connection) }
        var request = query
        request.username = username
        request.authenticationDatabase = authSource
        return try await request.read(on: connection, password: password)
    }
}
