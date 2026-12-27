import Citadel
import Crypto
import Foundation
import NIOCore
import NIOSSH

/// A server to log in to, built by the app from a team host item.
public struct SSHTarget: Sendable {
    public enum Auth: Sendable {
        case password(String)
        case secureEnclave(handle: Data, publicKey: String)
        /// Private key text: OpenSSH (Ed25519, RSA) or PEM (PKCS#1, PKCS#8, EC, also with passphrase).
        case key(privateKey: String, passphrase: String?)
    }

    public var host: String
    public var port: Int
    public var username: String
    public var auth: Auth

    public init(host: String, port: Int, username: String, auth: Auth) {
        self.host = host
        self.port = port
        self.username = username
        self.auth = auth
    }
}

public enum SSHFailure: Error, Equatable {
    case deviceKey
    /// The server key must be approved before authentication is attempted.
    case hostKeyUnknown(seen: String)
    /// The server shows a different host key than the one stored at the first connection.
    case hostKeyChanged(expected: String, seen: String)
    /// A key format the app cannot read, or the passphrase is wrong.
    case unsupportedKey
    /// The server refused the user name, password or key.
    case loginFailed
}

public struct SSHConnection {
    public let client: SSHClient
    /// Host key fingerprint to store for the next connection ("SHA256:…", as OpenSSH shows it).
    public let hostKey: String
    /// Jump hosts this connection runs through, closed with it.
    var via: [SSHClient] = []

    public func close() async {
        try? await client.close()
        for jump in via.reversed() { try? await jump.close() }
    }
}

public enum SSH {
    /// OpenSSH-style fingerprint of the host key, the same as the desktop app stores.
    public static func fingerprint(_ key: NIOSSHPublicKey) -> String {
        let blob = String(openSSHPublicKey: key).split(separator: " ")[1]
        let digest = SHA256.hash(data: Data(base64Encoded: String(blob)) ?? Data())
        return "SHA256:" + Data(digest).base64EncodedString().replacingOccurrences(of: "=", with: "")
    }

    /// Connects and logs in. Without a known key, the observed fingerprint is returned as an error
    /// before authentication so the caller can ask for approval and retry with that exact key.
    /// With `jump` the connection is tunneled through that open connection (like `ssh -J`).
    public static func connect(_ target: SSHTarget, knownHostKey: String?, via jump: SSHConnection? = nil) async throws -> SSHConnection {
        let check = HostKeyCheck(expected: knownHostKey)
        do {
            let auth = try authentication(target)
            let client: SSHClient
            if let jump {
                client = try await jump.client.jump(to: SSHClientSettings(host: target.host, port: target.port, authenticationMethod: { auth }, hostKeyValidator: .custom(check)))
            } else {
                client = try await SSHClient.connect(
                    host: target.host, port: target.port,
                    authenticationMethod: auth,
                    hostKeyValidator: .custom(check),
                    reconnect: .never,
                    connectTimeout: .seconds(15)
                )
            }
            guard let seen = check.seen else { throw SSHFailure.unsupportedKey }
            return SSHConnection(client: client, hostKey: seen, via: jump.map { $0.via + [$0.client] } ?? [])
        } catch {
            if knownHostKey == nil, let seen = check.seen {
                throw SSHFailure.hostKeyUnknown(seen: seen)
            }
            if let expected = knownHostKey, let seen = check.seen, seen != expected {
                throw SSHFailure.hostKeyChanged(expected: expected, seen: seen)
            }
            if error is SSHClientError { throw SSHFailure.loginFailed }
            throw error
        }
    }

    static func authentication(_ target: SSHTarget) throws -> SSHAuthenticationMethod {
        switch target.auth {
        case .password(let password):
            return .passwordBased(username: target.username, password: password)
        case .secureEnclave(let handle, let publicKey):
            do {
                let key = try DeviceSSHKey.signingKey(handle: handle, publicKey: publicKey)
                return .custom(KeyOffer(username: target.username, key: key))
            } catch { throw SSHFailure.deviceKey }
        case .key(let pem, let passphrase):
            let decryptionKey = passphrase.flatMap { $0.isEmpty ? nil : Data($0.utf8) }
            do {
                if !pem.contains("BEGIN OPENSSH PRIVATE KEY") { return try PEMKey.authentication(pem, passphrase: passphrase, username: target.username) }
                switch try SSHKeyDetection.detectPrivateKeyType(from: pem) {
                case .ed25519:
                    return .ed25519(username: target.username, privateKey: try Curve25519.Signing.PrivateKey(sshEd25519: pem, decryptionKey: decryptionKey))
                case .rsa:
                    let key = try RSASHA512Key(Insecure.RSA.PrivateKey(sshRsa: pem, decryptionKey: decryptionKey))
                    return .custom(KeyOffer(username: target.username, key: NIOSSHPrivateKey(custom: key)))
                default:
                    throw SSHFailure.unsupportedKey
                }
            } catch {
                throw SSHFailure.unsupportedKey
            }
        }
    }

    /// Runs one command without a terminal and returns its output (stdout and stderr merged).
    public static func run(_ client: SSHClient, _ command: String, maxBytes: Int = 4_000_000) async throws -> String {
        let buffer = try await client.executeCommand(command, maxResponseSize: maxBytes, mergeStreams: true)
        return String(buffer: buffer)
    }

    static func quote(_ text: String) -> String {
        // Shell quotes must also be escaped when followed by a Unicode combining mark.
        "'" + text.replacingOccurrences(of: "'", with: "'\\''", options: .literal) + "'"
    }

    public struct CommandResult: Sendable {
        public let status: Int
        public let output: String
    }

    /// Only for a locally saved action explicitly confirmed by the user. No input or automatic retries.
    public static func runAction(_ command: String, on connection: SSHConnection) async throws -> CommandResult {
        let script = "sh -c \(quote(command)) </dev/null 2>&1; printf '\\nexit:%s' \"$?\""
        let output = try await run(connection.client, script, maxBytes: 256_000)
        guard let marker = output.range(of: "\nexit:", options: .backwards),
              let status = Int(output[marker.upperBound...]) else { throw CocoaError(.fileReadCorruptFile) }
        return CommandResult(status: status, output: String(output[..<marker.lowerBound]))
    }
}

/// Records the key the server presents and refuses one that differs from the stored key.
final class HostKeyCheck: NIOSSHClientServerAuthenticationDelegate, @unchecked Sendable {
    let expected: String?
    private let lock = NSLock()
    private var _seen: String?
    var seen: String? { lock.withLock { _seen } }

    init(expected: String?) { self.expected = expected }

    func validateHostKey(hostKey: NIOSSHPublicKey, validationCompletePromise: EventLoopPromise<Void>) {
        let fingerprint = SSH.fingerprint(hostKey)
        lock.withLock { _seen = fingerprint }
        if let expected, expected == fingerprint {
            validationCompletePromise.succeed(())
        } else if let expected {
            validationCompletePromise.fail(SSHFailure.hostKeyChanged(expected: expected, seen: fingerprint))
        } else {
            validationCompletePromise.fail(SSHFailure.hostKeyUnknown(seen: fingerprint))
        }
    }
}
