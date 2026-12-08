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
        defer { Task { _ = try? await SSH.run(connection.client, "docker rm -f ownshell-log-test"); await connection.close() } }
        let started = try await SSH.run(connection.client, "docker rm -f ownshell-log-test >/dev/null 2>&1; docker run -d --name ownshell-log-test alpine sh -c 'i=0; while true; do echo tick $i; i=$((i+1)); sleep 0.2; done' >/dev/null && echo ok")
        guard started.hasSuffix("ok\n") else { throw XCTSkip("docker not usable: \(started)") }
        let container = Container(id: "ownshell-log-test", name: "ownshell-log-test", image: "alpine", state: "running", status: "")
        let seen = Seen()
        let follow = Task { try await Docker.followLogs(container, on: connection.client) { seen.text += $0 } }
        for _ in 0..<50 where !(await seen.text.contains("tick 5")) { try await Task.sleep(for: .milliseconds(200)) }
        let text = await seen.text
        XCTAssertTrue(text.contains("tick 5"))
        follow.cancel()
        try await Task.sleep(for: .seconds(1))
        // Leaving the screen ends `docker logs -f` on the server.
        let got = try await SSH.run(connection.client, "pgrep -f 'docker logs -[f]' || echo none")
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
        XCTAssertEqual(Docker.quote("a'b"), "'a'\\''b'")
    }
}

@MainActor final class Seen { var text = "" }
