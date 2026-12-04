import OwnShellSSH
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
}
