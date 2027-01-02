@testable import OwnShellSSH
import XCTest

/// Needs a test sshd, skipped otherwise. Start one with Tests/ssh-server.sh, then:
///   OWNSHELL_SSH_TEST=Tests/.ssh-test swift test --filter OwnShellSSHTests
final class SSHTests: XCTestCase {
    private func approved(_ target: SSHTarget, via jump: SSHConnection? = nil) async throws -> SSHConnection {
        do {
            return try await SSH.connect(target, knownHostKey: nil, via: jump)
        } catch SSHFailure.hostKeyUnknown(let seen) {
            return try await SSH.connect(target, knownHostKey: seen, via: jump)
        }
    }

    func testLoginRunAndHostKey() async throws {
        guard let dir = ProcessInfo.processInfo.environment["OWNSHELL_SSH_TEST"] else { throw XCTSkip("no test sshd") }
        let key = try String(contentsOfFile: "\(dir)/id_ed25519", encoding: .utf8)

        let byPassword = try await approved(SSHTarget(host: "127.0.0.1", port: 2222, username: "tester", auth: .password("test-password")))
        XCTAssertTrue(byPassword.hostKey.hasPrefix("SHA256:"))
        let output = try await SSH.run(byPassword.client, "echo hello-$((40+2))")
        XCTAssertEqual(output.trimmingCharacters(in: .whitespacesAndNewlines), "hello-42")
        try await byPassword.client.close()

        // Key with passphrase, and the stored host key matches.
        let byKey = try await SSH.connect(SSHTarget(host: "127.0.0.1", port: 2222, username: "tester", auth: .key(privateKey: key, passphrase: "key-pass")), knownHostKey: byPassword.hostKey)
        let whoami = try await SSH.run(byKey.client, "whoami")
        XCTAssertEqual(whoami.trimmingCharacters(in: .whitespacesAndNewlines), "tester")
        try await byKey.client.close()

        do {
            _ = try await SSH.connect(SSHTarget(host: "127.0.0.1", port: 2222, username: "tester", auth: .key(privateKey: key, passphrase: "wrong")), knownHostKey: nil)
            XCTFail("wrong passphrase accepted")
        } catch SSHFailure.unsupportedKey {}

        do {
            _ = try await SSH.connect(SSHTarget(host: "127.0.0.1", port: 2222, username: "tester", auth: .password("wrong")), knownHostKey: nil)
            XCTFail("first host key was not presented for approval")
        } catch SSHFailure.hostKeyUnknown(let seen) {
            XCTAssertEqual(seen, byPassword.hostKey)
        }

        do {
            _ = try await SSH.connect(SSHTarget(host: "127.0.0.1", port: 2222, username: "tester", auth: .password("wrong")), knownHostKey: byPassword.hostKey)
            XCTFail("wrong password accepted")
        } catch SSHFailure.loginFailed {}

        do {
            _ = try await SSH.connect(SSHTarget(host: "127.0.0.1", port: 2222, username: "tester", auth: .password("test-password")), knownHostKey: "SHA256:someOtherKey")
            XCTFail("changed host key accepted")
        } catch SSHFailure.hostKeyChanged(let expected, let seen) {
            XCTAssertEqual(expected, "SHA256:someOtherKey")
            XCTAssertEqual(seen, byPassword.hostKey)
        }
    }

    func testFiles() async throws {
        guard ProcessInfo.processInfo.environment["OWNSHELL_SSH_TEST"] != nil else { throw XCTSkip("no test sshd") }
        let connection = try await approved(SSHTarget(host: "127.0.0.1", port: 2222, username: "tester", auth: .password("test-password")))
        let files = try await RemoteFiles.open(connection)
        let home = try await files.home()
        let path = RemoteFiles.join(home, "ownshell-test.txt")
        _ = try await SSH.run(connection.client, "mkdir -p ~/ownshell-dir && printf 'line one\\n' > ~/ownshell-test.txt && printf '\\0\\1' > ~/ownshell-binary")

        let list = try await files.list(home)
        XCTAssertEqual(list.first(where: { $0.name == "ownshell-dir" })?.isDirectory, true)
        XCTAssertEqual(list.first(where: { $0.name == "ownshell-test.txt" })?.isDirectory, false)
        XCTAssertLessThan(list.firstIndex { $0.name == "ownshell-dir" }!, list.firstIndex { $0.name == "ownshell-test.txt" }!)

        let original = try await files.readText(path)
        XCTAssertEqual(original.text, "line one\n")
        let saved = try await files.writeText("changed ✓\n", over: original)
        let reread = try await files.readText(path)
        XCTAssertEqual(reread.text, "changed ✓\n")

        // Someone else edits the file: saving over the old copy is refused.
        try await Task.sleep(for: .seconds(1.1))
        _ = try await SSH.run(connection.client, "echo other >> ~/ownshell-test.txt")
        do {
            _ = try await files.writeText("mine\n", over: saved)
            XCTFail("overwrote a change made on the server")
        } catch FilesFailure.changedOnServer {}

        do {
            _ = try await files.readText(RemoteFiles.join(home, "ownshell-binary"))
            XCTFail("binary file opened as text")
        } catch FilesFailure.notText {}

        // New folder and file, upload, and delete a folder with a link in it (the link target stays).
        let dir = RemoteFiles.join(home, "ownshell-new")
        _ = try await SSH.run(connection.client, "rm -rf ~/ownshell-new ~/ownshell-keep; mkdir ~/ownshell-keep && touch ~/ownshell-keep/stay")
        try await files.createFolder(dir)
        try await files.createFile(RemoteFiles.join(dir, "empty.txt"))
        do {
            try await files.createFile(RemoteFiles.join(dir, "empty.txt"))
            XCTFail("created a file over an existing one")
        } catch {}
        let local = FileManager.default.temporaryDirectory.appendingPathComponent("ownshell-upload.bin")
        let payload = Data((0..<100_000).map { UInt8($0 % 251) })
        try payload.write(to: local)
        try await files.upload(local, to: RemoteFiles.join(dir, "upload.bin"))
        let got = try await SSH.run(connection.client, "wc -c < ~/ownshell-new/upload.bin").trimmingCharacters(in: .whitespacesAndNewlines)
        XCTAssertEqual(got, "100000")
        _ = try await SSH.run(connection.client, "mkdir ~/ownshell-new/sub && ln -s ~/ownshell-keep ~/ownshell-new/sub/link")
        let entry = try await files.list(home).first { $0.name == "ownshell-new" }!
        try await files.delete(entry)
        let left = try await SSH.run(connection.client, "test -e ~/ownshell-new || echo gone; test -e ~/ownshell-keep/stay && echo kept")
        XCTAssertEqual(left, "gone\nkept\n")
        await files.close()
        XCTAssertEqual(RemoteFiles.parent("/home/tester/x"), "/home/tester")
        XCTAssertEqual(RemoteFiles.parent("/x"), "/")
    }

    func testPEMKeysAndJumpHost() async throws {
        guard let dir = ProcessInfo.processInfo.environment["OWNSHELL_SSH_TEST"] else { throw XCTSkip("no test sshd") }
        for (file, passphrase) in [("rsa_openssh", nil), ("rsa_pem", "key-pass"), ("rsa_pkcs8", nil), ("rsa_pkcs8_enc", "key-pass"), ("ec_pem", nil), ("ed25519_pkcs8", nil)] {
            let key = try String(contentsOfFile: "\(dir)/\(file)", encoding: .utf8)
            let connection = try await approved(SSHTarget(host: "127.0.0.1", port: 2222, username: "tester", auth: .key(privateKey: key, passphrase: passphrase)))
            let got = try await SSH.run(connection.client, "whoami")
            XCTAssertEqual(got, "tester\n", file)
            await connection.close()
        }
        let encrypted = try String(contentsOfFile: "\(dir)/rsa_pem", encoding: .utf8)
        do {
            _ = try await SSH.connect(SSHTarget(host: "127.0.0.1", port: 2222, username: "tester", auth: .key(privateKey: encrypted, passphrase: "wrong")), knownHostKey: nil)
            XCTFail("wrong passphrase accepted")
        } catch SSHFailure.unsupportedKey {}

        // Through a jump host (the same server, reaching itself from inside the container).
        let jump = try await approved(SSHTarget(host: "127.0.0.1", port: 2222, username: "tester", auth: .password("test-password")))
        let inner = try await SSH.connect(SSHTarget(host: "127.0.0.1", port: 2222, username: "tester", auth: .password("test-password")), knownHostKey: jump.hostKey, via: jump)
        XCTAssertEqual(inner.via.count, 1)
        let got = try await SSH.run(inner.client, "echo $SSH_CONNECTION | cut -d' ' -f1")
        XCTAssertEqual(got, "127.0.0.1\n")
        do {
            _ = try await SSH.connect(SSHTarget(host: "127.0.0.1", port: 2222, username: "tester", auth: .password("test-password")), knownHostKey: "SHA256:other", via: jump)
            XCTFail("changed host key behind the jump host accepted")
        } catch SSHFailure.hostKeyChanged {}
        await inner.close()
    }

    /// Also needs the sshd started with --docker.
    @MainActor func testFollowLogs() async throws {
        guard ProcessInfo.processInfo.environment["OWNSHELL_SSH_TEST"] != nil else { throw XCTSkip("no test sshd") }
        let connection = try await approved(SSHTarget(host: "127.0.0.1", port: 2222, username: "tester", auth: .password("test-password")))
        addTeardownBlock { await connection.close() }
        // Stay silent after the marker. Another write would hide a leaked follower by causing SIGPIPE.
        let started = try await SSH.run(connection.client, "docker run --rm --network none -d --name ownshell-log-test alpine sh -c 'sleep 2; echo live-marker; sleep 60' >/dev/null && echo ok")
        guard started.hasSuffix("ok\n") else { throw XCTSkip("docker not usable: \(started)") }
        addTeardownBlock { _ = try await SSH.run(connection.client, "docker rm -f ownshell-log-test") }
        let container = Container(id: "ownshell-log-test", name: "ownshell-log-test", image: "alpine", state: "running", status: "", project: "", ports: "")
        let seen = Seen()
        let follow = Task { try await Docker.followLogs(container, on: connection.client) { seen.text += $0 } }
        for _ in 0..<50 where !seen.text.contains("live-marker") { try await Task.sleep(for: .milliseconds(200)) }
        XCTAssertTrue(seen.text.contains("live-marker"))
        follow.cancel()
        try await Task.sleep(for: .seconds(1))
        // Leaving the screen ends `docker logs -f` on the server.
        let got = try await SSH.run(connection.client, "pgrep -f 'docker logs -[f].*ownshell-log-test' || echo none")
        XCTAssertEqual(got, "none\n")
    }

    func testDockerParsing() {
        let output = """
        {"ID":"a1","Names":"web","Image":"nginx:1","State":"exited","Status":"Exited (0) 2 days ago"}
        {"ID":"b2","Names":"api","Image":"node:22","State":"running","Status":"Up 3 hours"}
        exit:0
        """
        let (body, ok) = Docker.splitExit(output)
        XCTAssertTrue(ok)
        XCTAssertEqual(Docker.parse(body).map(\.name), ["api", "web"])
        XCTAssertFalse(Docker.splitExit("permission denied while trying to connect\nexit:1").1)
        XCTAssertEqual(SSH.quote("a'b"), "'a'\\''b'")
    }

    func testServerSamples() {
        let first = ServerSnapshot("ticks 400 150\nram 42.5\nuptime 90000\ndocker 2 1\nproc 120 18.5 3.2 web")
        XCTAssertNil(first.cpu)
        XCTAssertEqual(first.ram, 42.5)
        XCTAssertEqual(first.uptime, 90000)
        XCTAssertEqual(first.running, 2)
        XCTAssertEqual(first.inactive, 1)
        XCTAssertEqual(first.processes.first?.name, "web")
        let second = ServerSnapshot("ticks 500 225\nload 0.41\ndisk 60\nram NaN", previous: first)
        XCTAssertEqual(second.cpu, 25)
        XCTAssertEqual(second.load, 0.41)
        XCTAssertNil(second.ram)
        XCTAssertNil(second.running)
        XCTAssertNil(ServerSnapshot("ticks 12 4", previous: second).cpu)
    }

    func testLoopbackTunnel() async throws {
        guard let port = ProcessInfo.processInfo.environment["OWNSHELL_MOSH_TEST_PORT"].flatMap(Int.init) else {
            throw XCTSkip("No local SSH server with TCP forwarding")
        }
        let target = SSHTarget(host: "127.0.0.1", port: port, username: "tester", auth: .password("test-password"))
        let connection = try await approved(target)
        do {
            _ = try await LocalTunnel.open(connection, localPort: 0, host: "127.0.0.1", port: 65536)
            XCTFail("Out-of-range port accepted")
        } catch LocalTunnel.Failure.invalidAddress {}
        let tunnel = try await LocalTunnel.open(connection, localPort: 0, host: "127.0.0.1", port: 22)
        defer { tunnel.stop() }
        var local = target
        local.port = tunnel.port
        let forwarded = try await SSH.connect(local, knownHostKey: connection.hostKey)
        let text = try await SSH.run(forwarded.client, "echo forwarded")
        XCTAssertEqual(text, "forwarded\n")
        tunnel.stop()
        try await tunnel.waitForClose()
        XCTAssertFalse(connection.client.isConnected)
        await forwarded.close()

        let next = try await approved(target)
        let reopened = try await LocalTunnel.open(next, localPort: tunnel.port, host: "127.0.0.1", port: 22)
        XCTAssertEqual(reopened.port, tunnel.port)
        reopened.stop()
        try await reopened.waitForClose()
        XCTAssertFalse(next.client.isConnected)
    }

    func testMoshOverSSH() async throws {
        guard let port = ProcessInfo.processInfo.environment["OWNSHELL_MOSH_TEST_PORT"].flatMap(Int.init) else {
            throw XCTSkip("No local SSH server with mosh-server and forwarded UDP ports")
        }
        let target = SSHTarget(host: "127.0.0.1", port: port, username: "tester", auth: .password("test-password"))
        let connection = try await approved(target)
        let client = try await Mosh.launch(on: connection, host: target.host)
        await connection.close()
        try await client.start()
        let timeout = Task { try await Task.sleep(for: .seconds(12)); await client.stop() }
        defer { timeout.cancel(); Task { await client.stop() } }
        let stream = await client.hostOpStream()
        try await client.enqueue(.resize(cols: 80, rows: 24))
        var sent = false
        var rebound = false
        var received = Data()
        for await op in stream {
            if !sent {
                sent = true
                try await client.enqueue(.keystrokes(Data("echo mosh-$((40+2))\r".utf8)))
            }
            if case .hostBytes(let bytes) = op {
                received.append(bytes)
                if !rebound, received.range(of: Data("mosh-42".utf8)) != nil {
                    // A command typed during the network gap reaches the same remote shell.
                    let (input, sink) = AsyncStream.makeStream(of: Mosh.Input.self)
                    sink.yield(.path(available: true))
                    sink.yield(.path(available: false))
                    sink.yield(.send(.keystrokes(Data("echo roam-$((20+1))\r".utf8))))
                    sink.yield(.path(available: true))
                    sink.finish()
                    try await Mosh.send(input, to: client)
                    rebound = true
                } else if rebound, received.range(of: Data("roam-21".utf8)) != nil {
                    try await client.enqueue(.keystrokes(Data("exit\r".utf8)))
                    return
                }
            }
        }
        XCTFail(rebound ? "No Mosh response after UDP rebind" : "No Mosh response")
    }

    func testInvalidDeviceKeyNeverFallsBack() {
        let target = SSHTarget(host: "127.0.0.1", port: 22, username: "tester",
                               auth: .secureEnclave(handle: Data(), publicKey: "invalid"))
        XCTAssertThrowsError(try SSH.authentication(target)) { error in
            XCTAssertEqual(error as? SSHFailure, .deviceKey)
        }
    }

    func testTmuxSessionNames() throws {
        XCTAssertTrue(try Tmux.command("dev_1-a").contains("new-session -A -s 'dev_1-a'"))
        let resume = try Tmux.command("dev", resume: true)
        XCTAssertTrue(resume.contains("has-session -t '=dev'"))
        XCTAssertTrue(resume.contains("attach-session -t '=dev'"))
        XCTAssertTrue(resume.contains("OWN_MISSING"))
        XCTAssertFalse(resume.contains("new-session"))
        for name in ["", "-new", "a.b", "a:b", "a\nb", "';", String(repeating: "a", count: 65)] {
            XCTAssertThrowsError(try Tmux.command(name))
            XCTAssertThrowsError(try Tmux.command(name, resume: true))
        }
    }

    func testAutomaticTerminalOnlyCreatesFreshSessions() throws {
        XCTAssertNil(Tmux.automaticName(probeOutput: ""))
        XCTAssertNil(Tmux.automaticName(probeOutput: "command denied"))
        let name = try XCTUnwrap(Tmux.automaticName(probeOutput: "OWN_TMUX\n"))
        XCTAssertTrue(Tmux.valid(name))
        XCTAssertNotEqual(name, Tmux.automaticName(probeOutput: "OWN_TMUX"))
        let start = try Tmux.command(name, automatic: true)
        XCTAssertTrue(start.contains("new-session -s '\(name)'"))
        XCTAssertFalse(start.contains("-A"))
        XCTAssertFalse(start.contains("attach-session"))
    }

    func testDockerDatabaseReadTargetsAndServices() throws {
        let containers = Docker.parse("""
        {"ID":"123456abcdef","Names":"web","State":"running","Ports":"0.0.0.0:8080->80/tcp, [::]:8080->80/tcp, 3000/tcp, 127.0.0.1:5321->53/udp"}
        {"ID":"deadbeefcafe","Names":"off","State":"exited","Ports":"127.0.0.1:7777->8080/tcp"}
        {"ID":"-not-an-id","Names":"bad","State":"running","Ports":"server:8765->80/tcp"}
        """)
        let listeners = """
        LISTEN 0 128 127.0.0.1:8080 0.0.0.0:*
        LISTEN 0 128 [::1]:5432 [::]:*
        tcp 0 0 0.0.0.0:3001 0.0.0.0:* LISTEN
        tcp 0 0 127.0.0.1:22 0.0.0.0:* LISTEN
        tcp4 0 0 192.0.2.3.9000 *.* LISTEN
        """
        let services = ServerService.parse(listeners: listeners, containers: containers)
        XCTAssertEqual(services.count, 5)
        XCTAssertEqual(services.filter { $0.container == "web" }.map(\.containerPort), [80,80])
        XCTAssertTrue(services.contains { $0.host == "127.0.0.1" && $0.port == 8080 && $0.container == "web" })
        XCTAssertEqual(services.filter { !$0.loopback }.map(\.port), [9000])
        var db = DatabaseCLI()
        db.container = try XCTUnwrap(containers.first { $0.name == "web" })
        db.username = "reader"
        XCTAssertTrue(try db.command().hasPrefix("docker exec -e PGCONNECT_TIMEOUT=8 123456abcdef psql -U 'reader'"))
        db.engine = .mysql
        XCTAssertTrue(try db.command().hasPrefix("docker exec 123456abcdef mysql -u 'reader'"))
        db.engine = .mongo
        XCTAssertTrue(try db.command().hasPrefix("docker exec 123456abcdef mongosh -u 'reader'"))
        db.username = "bad;name"
        XCTAssertThrowsError(try db.command())
        db.username = ""
        for bad in containers where bad.name != "web" {
            db.container = bad
            XCTAssertThrowsError(try db.command())
        }
    }

    func testContainerLoginIsExplicitAndBoundToOneContainer() throws {
        var db = DatabaseCLI()
        db.useContainerLogin = true
        XCTAssertThrowsError(try db.command())
        db.container = try XCTUnwrap(Docker.parse(#"{"ID":"123456789abc","Names":"db","State":"running"}"#).first)
        for engine in DatabaseCLI.Engine.allCases {
            db.engine = engine
            let command = try db.command()
            XCTAssertTrue(command.hasPrefix("docker exec "))
            XCTAssertTrue(command.contains("123456789abc "))
            XCTAssertTrue(command.contains("127.0.0.1"))
            XCTAssertFalse(command.contains("docker inspect"))
            XCTAssertFalse(command.contains("--password="))
            XCTAssertThrowsError(try db.command(prompt: true))
            db.username = "manual"
            XCTAssertThrowsError(try db.command())
            db.username = ""
            db.useContainerLogin = false
            XCTAssertFalse(try db.command().contains("PASSWORD"))
            db.useContainerLogin = true
        }
    }

    func testDockerDatabasePasswordInput() throws {
        var db = DatabaseCLI()
        db.username = "reader"
        XCTAssertThrowsError(try db.command(prompt: true))
        db.container = try XCTUnwrap(Docker.parse(#"{"ID":"123456789abc","Names":"db","State":"running"}"#).first)
        db.username = ""
        XCTAssertThrowsError(try db.command(prompt: true))
        db.username = "app.reader"
        for engine in DatabaseCLI.Engine.allCases {
            db.engine = engine
            let command = try db.command(prompt: true)
            XCTAssertTrue(command.hasPrefix("head -n 1 | docker exec -i "))
            XCTAssertFalse(command.contains("PASSWORD="))
            XCTAssertFalse(command.contains("--password="))
            XCTAssertTrue(command.contains(engine == .postgres ? "-W " : engine == .mysql ? "-p " : "readFileSync(0"))
            XCTAssertFalse(try db.query().contains("app.reader"))
        }
        db.engine = .mongo
        db.authenticationDatabase = "inventory-app"
        XCTAssertTrue(try db.command(prompt: true).contains("inventory-app"))
        db.authenticationDatabase = "bad'input"
        XCTAssertThrowsError(try db.command(prompt: true))
        for bad in ["a\nb", "a\rb", "a\0b", String(repeating: "a", count: 4097)] {
            XCTAssertThrowsError(try DatabaseCLI.passwordInput(bad))
        }
        let line = " '\"$\\ %ü "
        XCTAssertEqual(Array(try DatabaseCLI.passwordInput(line).readableBytesView), Array((line + "\n").utf8))
    }

    func testDotsInMongoCollectionNames() throws {
        var db = DatabaseCLI()
        db.database = "inventory"
        db.table = "attachments.files"
        for engine in [DatabaseCLI.Engine.postgres, .mysql] {
            db.engine = engine
            XCTAssertThrowsError(try db.command())
        }
        db.engine = .mongo
        for name in ["attachments.files", "archive.v2.chunks"] {
            db.table = name
            XCTAssertTrue(try db.query().contains(".getCollection('\(name)').find({})"))
            XCTAssertTrue(try db.command().contains(name))
        }
        db.field = "a.b"
        XCTAssertThrowsError(try db.query())
        db.field = ""
        for name in ["bad.name'", "bad.$name", "a.b\n", String(repeating: "a", count: 127) + ".b"] {
            db.table = name
            XCTAssertThrowsError(try db.command())
        }
        db.table = ""
        db.database = "inventory.dev"
        XCTAssertThrowsError(try db.query())
    }

    func testMongoBuilderPreviewMatchesRead() throws {
        var db = DatabaseCLI()
        db.database = "shop"
        db.table = "drinks.v2"
        var draft = MongoQuery()
        var match = MongoQuery.Stage(.match)
        match.filter = .init(field: "stats.rating", op: .gte, format: .number, value: "4")
        var sort = MongoQuery.Stage(.sort)
        sort.field = "price"
        draft.stages.insert(contentsOf: [match, sort], at: 0)
        draft.stages[2].amount = 3
        db.mongoQuery = draft
        XCTAssertThrowsError(try db.command())
        db.engine = .mongo
        let preview = try draft.lines(database: db.database, collection: db.table).joined(separator: "\n")
        XCTAssertEqual(try db.query(), preview + ".forEach(d => print(JSON.stringify(EJSON.stringify(d, null, 2))))")
        XCTAssertTrue(preview.contains(#".find({ "stats.rating": { $gte: 4 } })"#))
        XCTAssertTrue(preview.contains(#".sort({ "price": 1 })"#))
        XCTAssertTrue(preview.contains(".limit(3)"))
        var lookup = MongoQuery.Stage(.lookup)
        lookup.from = "category.data"
        lookup.field = "categoryId"
        lookup.alias = "category"
        var group = MongoQuery.Stage(.group)
        group.field = "category.name"
        match.filter = .init(op: .or)
        match.filter.children = [.init(field: "name", value: "O'Reilly"), .init(field: "active", format: .boolean, value: "true")]
        draft.stages = [match, lookup, group, .init(.limit)]
        let reopened = try JSONDecoder().decode(MongoQuery.self, from: JSONEncoder().encode(draft))
        XCTAssertEqual(draft, reopened)
        db.mongoQuery = reopened
        let read = try db.query()
        for token in [".aggregate([", "$or", "$lookup", "$group", "$sum: 1", "$limit: 50", "maxTimeMS"] {
            XCTAssertTrue(read.contains(token))
        }
        XCTAssertTrue(try db.command().contains(#"O'\''Reilly"#))
    }

    func testMongoBuilderRejectsInvalidInputs() throws {
        var draft = MongoQuery()
        var match = MongoQuery.Stage(.match)
        func checkInvalid() {
            draft.stages[0] = match
            XCTAssertThrowsError(try draft.lines(database: "shop", collection: "drinks"))
        }
        draft.stages.insert(match, at: 0)
        for field in ["$where", "a..b", "a.$merge", "__proto__", "x'"] {
            match.filter = .init(field: field)
            checkInvalid()
        }
        for value in ["1);quit()", "NaN", "1e999", "true", #"{"$out":"x"}"#] {
            match.filter = .init(field: "price", format: .number, value: value)
            checkInvalid()
        }
        match.filter = .init(op: .and)
        checkInvalid()
        match.filter = .init(field: "name", value: #"a"); db.dropDatabase(); //"#)
        XCTAssertTrue(try match.argument().contains(#"a\"); db.dropDatabase()"#))
        draft.stages = [match]
        XCTAssertThrowsError(try draft.lines(database: "shop", collection: "drinks"))
        for value in [-1, 0, 501] {
            var limit = MongoQuery.Stage(.limit)
            limit.amount = value
            XCTAssertThrowsError(try limit.argument())
        }
    }

    func testSQLBuilderDialectAndGrouping() throws {
        var sql = SQLQuery()
        var join = SQLQuery.Join()
        join.local.name = "category_id"
        join.foreign = .init("id", table: "categories")
        join.left = true
        sql.joins = [join]
        sql.columns = [.init("title", table: "categories")]
        var high = SQLQuery.Filter(.gte)
        high.column.name = "rating"
        high.format = .number
        high.value = "4"
        var either = SQLQuery.Filter(.or)
        var cheap = SQLQuery.Filter(.lt)
        cheap.column.name = "price"
        cheap.format = .number
        cheap.value = "3"
        var title = SQLQuery.Filter(.startsWith)
        title.column.name = "name"
        title.value = "Ging"
        either.children = [cheap, title]
        sql.filters = [high, either]
        var total = SQLQuery.Metric(.sum)
        total.column.name = "price"
        sql.metrics = [total, .init()]
        var sort = SQLQuery.Sort()
        sort.metricID = total.id
        sort.descending = true
        sql.sorts = [sort]
        sql.limit = 3
        let restored = try JSONDecoder().decode(SQLQuery.self, from: JSONEncoder().encode(sql))
        XCTAssertEqual(sql, restored)
        for engine in [DatabaseCLI.Engine.postgres, .mysql] {
            var db = DatabaseCLI()
            db.engine = engine
            db.database = "shop"
            db.table = "drinks"
            db.sqlQuery = restored
            let preview = try sql.lines(engine: engine, table: db.table).map(\.text).joined(separator: "\n")
            XCTAssertEqual(try db.query(), preview)
            XCTAssertTrue(preview.contains(engine == .postgres ? "public.\"drinks\"" : "`drinks`"))
            for keyword in ["LEFT JOIN", "WHERE", "AND (", "OR ", "SUM(", "COUNT(*)", "GROUP BY", "ORDER BY", "DESC", "LIMIT 3"] {
                XCTAssertTrue(preview.contains(keyword))
            }
            XCTAssertTrue(try db.command().contains("READ ONLY"))
        }
    }

    func testSQLBuilderValidatesReadBoundary() throws {
        var db = DatabaseCLI()
        db.database = "shop"
        db.table = "drinks"
        db.listColumns = true
        XCTAssertTrue(try db.query().contains("information_schema.columns"))
        db.sqlQuery = SQLQuery()
        XCTAssertThrowsError(try db.command())
        db.listColumns = false
        db.engine = .mongo
        XCTAssertThrowsError(try db.command())
        for engine in [DatabaseCLI.Engine.postgres, .mysql] {
            db.engine = engine
            var f = SQLQuery.Filter()
            f.column.name = "note"
            f.value = "O'Reilly"
            db.sqlQuery?.filters = [f]
            XCTAssertTrue(try db.query().contains("'O''Reilly'"))
            db.sqlQuery?.filters[0].value = "A'\u{301}B"
            XCTAssertTrue(try db.query().contains("'A''\u{301}B'"))
            XCTAssertTrue(try db.command().contains("A'\\'''\\''\u{301}B"))
            db.sqlQuery?.filters[0].value = "a\\b\nc"
            XCTAssertFalse(try db.query().contains("a\\b"))
            db.sqlQuery?.filters[0].op = .contains
            db.sqlQuery?.filters[0].value = "100%_!"
            XCTAssertTrue(try db.query().contains("LIKE '%100!%!_!!%' ESCAPE '!'"))
            f.format = .number
            for value in ["1; SELECT 1", "3 4", "1.5\n", "NaN", "1/*x*/"] {
                f.value = value
                db.sqlQuery?.filters = [f]
                XCTAssertThrowsError(try db.command())
            }
            db.sqlQuery?.filters = []
            for name in ["t.id", "name\"", "a`b", "id;SELECT", "count(*)"] {
                db.sqlQuery?.columns = [.init(name)]
                XCTAssertThrowsError(try db.command())
            }
            db.sqlQuery?.columns = []
            for limit in [0, 501] {
                db.sqlQuery?.limit = limit
                XCTAssertThrowsError(try db.query())
            }
            db.sqlQuery = SQLQuery()
            db.sqlQuery?.filters = [.init(.or)]
            XCTAssertThrowsError(try db.command())
            db.sqlQuery = SQLQuery()
        }
    }

    func testDatabaseReads() throws {
        for engine in DatabaseCLI.Engine.allCases {
            var db = DatabaseCLI()
            db.engine = engine
            db.database = "-invalid"
            XCTAssertThrowsError(try db.command())
            db.database = "demo-app"
            db.table = "missing;"
            XCTAssertThrowsError(try db.command())
            db.table = "people"
            db.value = "O'Reilly"
            XCTAssertThrowsError(try db.command())
            db.field = "not valid"
            XCTAssertThrowsError(try db.command())
            db.field = "name"
            db.page = 1
            let query = try db.query()
            if engine == .mongo {
                XCTAssertTrue(query.contains(#".find({'name': "O'Reilly"})"#))
                XCTAssertTrue(query.contains("skip(50).limit(51)"))
            } else {
                XCTAssertTrue(try db.command().contains("READ ONLY"))
                XCTAssertTrue(query.contains("4f275265696c6c79"))
                XCTAssertTrue(query.contains("LIMIT 51 OFFSET 50"))
            }
            db.page = -1
            XCTAssertThrowsError(try db.command())
        }
    }

    func testDockerProjectMetricsAndShell() throws {
        let row = try XCTUnwrap(Docker.parse(#"{"ID":"123456789abc","Names":"api","Project":"shop","State":"running","Ports":"8080->80/tcp"}"#).first)
        XCTAssertEqual(row.project, "shop")
        XCTAssertEqual(row.ports, "8080->80/tcp")
        let stats = Docker.parseMetrics(row.id + String(repeating: "d", count: 52) + " 3 unhealthy\n123456789abc 2.8% 120MiB / 3GiB")
        XCTAssertEqual(stats[row.id]?.restarts, 3)
        XCTAssertEqual(stats[row.id]?.health, "unhealthy")
        XCTAssertEqual(stats[row.id]?.cpu, "2.8%")
        XCTAssertEqual(stats[row.id]?.memory, "120MiB")
        XCTAssertTrue(try Docker.shellCommand(row).hasPrefix("exec docker exec -it 123456789abc "))
        for id in ["invalid name", "--privileged", "123456789abc\n"] {
            let invalid = Container(id: id, name: "x", image: "", state: "running", status: "", project: "", ports: "")
            XCTAssertThrowsError(try Docker.shellCommand(invalid))
        }
    }
}

@MainActor final class Seen { var text = "" }
