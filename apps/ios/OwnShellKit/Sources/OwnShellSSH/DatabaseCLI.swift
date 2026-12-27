import Foundation
import NIOCore

/// Only generate reads. No arbitrary SQL, shell options or JavaScript from the UI.
public struct DatabaseCLI: Sendable {
    public enum Engine: String, CaseIterable, Sendable {
        case postgres = "PostgreSQL", mysql = "MySQL", mongo = "MongoDB"
    }

    public enum Failure: Error { case invalidInput, invalidLogin, invalidOutput, missingClient, connection, containerUnavailable, missingContainerLogin }
    public var container: Container?
    // Chosen explicitly for this selection. Never persisted with a query.
    public var useContainerLogin = false
    public var username = ""
    public var authenticationDatabase = "admin"
    public var engine: Engine = .postgres
    public var database = ""
    public var table = ""
    public var field = ""
    public var value = ""
    public var page = 0
    public var mongoQuery: MongoQuery?
    public var sqlQuery: SQLQuery?
    public var listColumns = false

    public init() {}

    static func identifier(_ name: String, extra: String = "") -> Bool {
        !name.isEmpty && name.utf8.count <= 128 && name.first != "-" &&
        name.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "_" || $0 == "-" || extra.contains($0)) }
    }

    public func query() throws -> String {
        guard username.isEmpty || Self.identifier(username, extra: container == nil ? "" : ".@"),
              database.isEmpty || Self.identifier(database),
              table.isEmpty || Self.identifier(table, extra: engine == .mongo ? "." : ""),
              field.isEmpty || Self.identifier(field), !field.isEmpty || value.isEmpty,
              value.utf8.count <= 4096,
              !value.contains("\0"), (0...100_000).contains(page) else { throw Failure.invalidInput }
        if listColumns || sqlQuery != nil {
            guard engine != .mongo, mongoQuery == nil, !database.isEmpty, !table.isEmpty,
                  field.isEmpty, value.isEmpty, page == 0 else { throw Failure.invalidInput }
            if let sqlQuery {
                guard !listColumns else { throw Failure.invalidInput }
                return try sqlQuery.lines(engine: engine, table: table).map(\.text).joined(separator: "\n")
            }
            let schema = engine == .postgres ? "'public'" : "DATABASE()"
            return "SELECT column_name FROM information_schema.columns WHERE table_schema = \(schema) AND table_name = '\(table)' ORDER BY ordinal_position"
        }
        if let mongoQuery {
            guard engine == .mongo, field.isEmpty, value.isEmpty, page == 0 else { throw Failure.invalidInput }
            let lines = try mongoQuery.lines(database: database, collection: table)
            // Keep mongosh's decimal representation and one escaped document per transport line.
            return lines.joined(separator: "\n") + ".forEach(d => print(JSON.stringify(EJSON.stringify(d, null, 2))))"
        }
        let offset = page * 50
        if engine == .mongo {
            if database.isEmpty {
                return #"db.adminCommand({listDatabases: 1, nameOnly: true}).databases.forEach(d => print(d.name))"#
            }
            let db = "db.getSiblingDB('\(database)')"
            if table.isEmpty { return "\(db).getCollectionNames().sort().forEach(n => print(n))" }
            let literal = String(decoding: try JSONEncoder().encode(value), as: UTF8.self)
            let filter = field.isEmpty ? "{}" : "{'\(field)': \(literal)}"
            return "\(db).getCollection('\(table)').find(\(filter)).sort({_id: 1}).skip(\(offset)).limit(51).forEach(d => print(EJSON.stringify(d)))"
        }
        let pg = engine == .postgres
        if database.isEmpty {
            return pg ? "SELECT datname FROM pg_database WHERE datallowconn AND NOT datistemplate ORDER BY 1" : "SHOW DATABASES"
        }
        if table.isEmpty {
            let schema = pg ? "'public'" : "DATABASE()"
            return "SELECT table_name FROM information_schema.tables WHERE table_schema = \(schema) AND table_type = 'BASE TABLE' ORDER BY 1"
        }
        var filter = ""
        if !field.isEmpty {
            let hex = value.utf8.map { String(format: "%02x", $0) }.joined()
            filter = pg ? " WHERE t.\"\(field)\"::text = convert_from(decode('\(hex)','hex'),'UTF8')"
                        : " WHERE CAST(t.`\(field)` AS CHAR) = CONVERT(X'\(hex)' USING utf8mb4)"
        }
        let source = pg ? "row_to_json(t) FROM public.\"\(table)\"" : "* FROM `\(table)`"
        return "SELECT \(source) AS t\(filter) ORDER BY \(pg ? "t.ctid" : "1") LIMIT 51 OFFSET \(offset)"
    }

    func command(prompt: Bool = false) throws -> String {
        let read = try query()
        guard !prompt || (container != nil && !username.isEmpty) else { throw Failure.invalidLogin }
        if useContainerLogin {
            guard container != nil, username.isEmpty, !prompt else { throw Failure.invalidLogin }
        }
        var prefix = engine == .postgres ? "PGCONNECT_TIMEOUT=8 " : ""
        if let container {
            guard container.running, container.id.count == 12, container.id.allSatisfy(\.isHexDigit) else {
                throw Failure.invalidInput
            }
            let options = engine == .postgres ? "-e PGCONNECT_TIMEOUT=8 " : ""
            // End stdin after one line even though Citadel keeps the channel open for the result.
            prefix = (prompt ? "head -n 1 | docker exec -i " : "docker exec ") + options + container.id + " "
        }
        let user = username.isEmpty ? "" : (engine == .postgres ? " -U " : " -u ") + SSH.quote(username)
        switch engine {
        case .postgres:
            let statement = sqlQuery == nil ? read : "SELECT row_to_json(result) FROM (\n\(read)\n) AS result"
            let sql = "BEGIN READ ONLY; SET LOCAL statement_timeout = '10s'; \(statement); COMMIT;"
            let options = "-qAt -v ON_ERROR_STOP=1 -d \(SSH.quote(database.isEmpty ? "postgres" : database)) -c \(SSH.quote(sql))"
            if useContainerLogin {
                return prefix + "sh -c " + SSH.quote("""
                [ -n "$POSTGRES_PASSWORD" ] || exit 78
                printf '%s\\n' "$POSTGRES_PASSWORD" | psql -U "${POSTGRES_USER:-postgres}" -X -h 127.0.0.1 -W \(options)
                """)
            }
            let auth = prompt ? "-h 127.0.0.1 -W" : "-w"
            return prefix + "psql\(user) -X \(auth) \(options)"
        case .mysql:
            let target = database.isEmpty ? "" : " --database=" + SSH.quote(database)
            let flags = table.isEmpty || listColumns ? " --skip-column-names" : ""
            let options = "--batch --connect-timeout=8\(target)\(flags) -e " + SSH.quote("START TRANSACTION READ ONLY; \(read); COMMIT;")
            if useContainerLogin {
                // Pick one configured account. Never retry a failed application login as root.
                return prefix + "sh -c " + SSH.quote("""
                if [ -n "$MARIADB_USER" ]; then
                    user=$MARIADB_USER; secret=$MARIADB_PASSWORD
                elif [ -n "$MYSQL_USER" ]; then
                    user=$MYSQL_USER; secret=$MYSQL_PASSWORD
                else
                    user=root; secret=${MARIADB_ROOT_PASSWORD:-$MYSQL_ROOT_PASSWORD}
                fi
                [ -n "$secret" ] || exit 78
                client=mysql
                command -v mysql >/dev/null || client=mariadb
                printf '%s\\n' "$secret" | "$client" --no-defaults --user="$user" -h 127.0.0.1 -p \(options)
                """)
            }
            let auth = prompt ? " -h 127.0.0.1 -p" : ""
            return prefix + "mysql\(user)\(auth) \(options)"
        case .mongo:
            if useContainerLogin {
                let login = """
                const { MONGO_INITDB_ROOT_USERNAME: user, MONGO_INITDB_ROOT_PASSWORD: secret } = process.env;
                if (!user || !secret) quit(78);
                if (!db.getSiblingDB('admin').auth(user, secret).ok) quit(1);
                """
                return prefix + "mongosh --quiet --norc --host 127.0.0.1 --eval " + SSH.quote(login + "\n" + read)
            }
            if prompt {
                guard Self.identifier(authenticationDatabase) else { throw Failure.invalidLogin }
                let login = """
                const secret = require('fs').readFileSync(0, 'utf8').replace(/\\n$/, '');
                if (!db.getSiblingDB('\(authenticationDatabase)').auth('\(username)', secret).ok) quit(1);
                """
                return prefix + "mongosh --quiet --norc --eval " + SSH.quote(login + "\n" + read)
            }
            return prefix + "mongosh\(user) --quiet --norc --eval " + SSH.quote(read)
        }
    }

    static func passwordInput(_ password: String) throws -> ByteBuffer {
        guard password.utf8.count <= 4096, !password.utf8.contains(where: { $0 == 0 || $0 == 10 || $0 == 13 })
        else { throw Failure.invalidLogin }
        return ByteBuffer(string: password + "\n")
    }

    public func read(on connection: SSHConnection, password: String = "") async throws -> [String] {
        // Return only an exit code on failure. Client diagnostics may contain connection details.
        let script = try command(prompt: !password.isEmpty) + (password.isEmpty ? " </dev/null" : "") +
            " 2>/dev/null; printf '\\nexit:%s' \"$?\""
        let raw: String
        if password.isEmpty {
            raw = try await SSH.run(connection.client, script, maxBytes: 1_000_000)
        } else {
            let input = try Self.passwordInput(password)
            var data = Data()
            var finished = false
            do {
                try await connection.client.withExec(script) { inbound, stdin in
                    try Task.checkCancellation()
                    try await stdin.write(input)
                    for try await chunk in inbound {
                        try Task.checkCancellation()
                        if case .stdout(let buffer) = chunk {
                            guard data.count + buffer.readableBytes <= 1_000_000 else { throw Failure.invalidOutput }
                            data.append(contentsOf: buffer.readableBytesView)
                        }
                    }
                    finished = true
                }
            } catch ChannelError.alreadyClosed where finished {
                // The server can close the channel immediately after the exit marker.
            }
            raw = String(decoding: data, as: UTF8.self)
        }
        guard let marker = raw.range(of: "\nexit:", options: .backwards) else { throw Failure.invalidOutput }
        switch raw[marker.upperBound...] {
        case "0": break
        case "78" where useContainerLogin: throw Failure.missingContainerLogin
        case "127": throw Failure.missingClient
        case "125", "126": throw Failure.containerUnavailable
        default: throw Failure.connection
        }
        let output = raw[..<marker.lowerBound]
        // A single projected MySQL column can produce a valid empty row.
        let keepEmpty = engine == .mysql && sqlQuery != nil
        var lines = output.split(separator: "\n", omittingEmptySubsequences: !keepEmpty).map(String.init)
        if keepEmpty && lines.last == "" { lines.removeLast() }
        if table.isEmpty || listColumns { return lines }
        if mongoQuery != nil {
            return try lines.map { line in
                let document = try JSONDecoder().decode(String.self, from: Data(line.utf8))
                guard try JSONSerialization.jsonObject(with: Data(document.utf8)) is [String: Any] else {
                    throw Failure.invalidOutput
                }
                return document
            }
        }
        if engine == .mysql, !lines.isEmpty {
            let names = lines.removeFirst().components(separatedBy: "\t")
            return try lines.map { line in
                let values = line.components(separatedBy: "\t")
                guard names.count == values.count else { throw Failure.invalidOutput }
                return zip(names, values).map { $0 + "  " + $1 }.joined(separator: "\n")
            }
        }
        return try lines.map { line in
            let json = try JSONSerialization.jsonObject(with: Data(line.utf8))
            guard json is [String: Any] else { throw Failure.invalidOutput }
            return String(decoding: try JSONSerialization.data(withJSONObject: json, options: [.prettyPrinted, .sortedKeys]), as: UTF8.self)
        }
    }
}
