@testable import OwnShellSSH
import XCTest

/// Needs a test sshd, skipped otherwise. Start one with Tests/ssh-server.sh, then:
///   OWNSHELL_SSH_TEST=Tests/.ssh-test swift test --filter OwnShellSSHTests
final class SSHTests: XCTestCase {
    func testLoginRunAndHostKey() async throws {
        guard let dir = ProcessInfo.processInfo.environment["OWNSHELL_SSH_TEST"] else { throw XCTSkip("no test sshd") }
        let key = try String(contentsOfFile: "\(dir)/id_ed25519", encoding: .utf8)

        let byPassword = try await SSH.connect(SSHTarget(host: "127.0.0.1", port: 2222, username: "tester", auth: .password("test-password")), knownHostKey: nil)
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
        let connection = try await SSH.connect(SSHTarget(host: "127.0.0.1", port: 2222, username: "tester", auth: .password("test-password")), knownHostKey: nil)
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
        await files.close()
        XCTAssertEqual(RemoteFiles.parent("/home/tester/x"), "/home/tester")
        XCTAssertEqual(RemoteFiles.parent("/x"), "/")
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
