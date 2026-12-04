import Citadel
import CCryptoBoringSSL
import Crypto
import Foundation
import NIOCore
import NIOSSH

/// RSA login signed with SHA-512 ("rsa-sha2-512", RFC 8332). Citadel signs RSA only with SHA-1
/// ("ssh-rsa"), which OpenSSH refuses since 8.8. NIOSSH names the login algorithm after the
/// public key's prefix, so the key is announced as "rsa-sha2-512"; OpenSSH reads that name as an
/// RSA key and checks the signature with SHA-512.
/// shortcut: servers without rsa-sha2-512 (OpenSSH before 7.2) cannot use RSA keys from the app.
final class RSASHA512Key: NIOSSHPrivateKeyProtocol {
    static let keyPrefix = "rsa-sha2-512"
    private let rsa: OpaquePointer

    /// Takes ownership of a BoringSSL RSA key.
    init(owning rsa: OpaquePointer) { self.rsa = rsa }

    /// From a key Citadel read from the OpenSSH format. Citadel keeps the numbers internal, so they
    /// are read through reflection (the Citadel version is pinned and the SSH tests log in with an
    /// OpenSSH RSA key, so a change there shows up).
    convenience init(_ key: Insecure.RSA.PrivateKey) throws {
        func fields(_ value: Any) -> [String: Any] {
            Dictionary(Mirror(reflecting: value).children.compactMap { child in child.label.map { ($0, child.value) } }) { a, _ in a }
        }
        let privateFields = fields(key)
        guard let d = privateFields["privateExponent"] as? UnsafeMutablePointer<BIGNUM>, let publicKey = privateFields["_publicKey"],
              let n = fields(publicKey)["modulus"] as? UnsafeMutablePointer<BIGNUM>, let e = fields(publicKey)["publicExponent"] as? UnsafeMutablePointer<BIGNUM>,
              let rsa = CCryptoBoringSSL_RSA_new() else { throw SSHFailure.unsupportedKey }
        // RSA_set0_key takes ownership, so it gets copies.
        guard CCryptoBoringSSL_RSA_set0_key(rsa, CCryptoBoringSSL_BN_dup(n), CCryptoBoringSSL_BN_dup(e), CCryptoBoringSSL_BN_dup(d)) == 1 else {
            CCryptoBoringSSL_RSA_free(rsa)
            throw SSHFailure.unsupportedKey
        }
        self.init(owning: rsa)
    }

    deinit { CCryptoBoringSSL_RSA_free(rsa) }

    var publicKey: NIOSSHPublicKeyProtocol {
        var n: UnsafePointer<BIGNUM>?, e: UnsafePointer<BIGNUM>?
        CCryptoBoringSSL_RSA_get0_key(rsa, &n, &e, nil)
        return RSASHA512PublicKey(e: bytes(e), n: bytes(n))
    }

    func signature<D: DataProtocol>(for data: D) throws -> NIOSSHSignatureProtocol {
        let digest = Array(SHA512.hash(data: data))
        var signature = [UInt8](repeating: 0, count: Int(CCryptoBoringSSL_RSA_size(rsa)))
        var length: UInt32 = 0
        guard CCryptoBoringSSL_RSA_sign(NID_sha512, digest, digest.count, &signature, &length, rsa) == 1 else { throw SSHFailure.unsupportedKey }
        return RSASHA512Signature(rawRepresentation: Data(signature.prefix(Int(length))))
    }

    private func bytes(_ number: UnsafePointer<BIGNUM>?) -> [UInt8] {
        guard let number else { return [] }
        var out = [UInt8](repeating: 0, count: Int(CCryptoBoringSSL_BN_num_bytes(number)))
        CCryptoBoringSSL_BN_bn2bin(number, &out)
        return out
    }
}

/// The RSA public key as in an "ssh-rsa" blob (e, then n), announced under the SHA-512 name.
struct RSASHA512PublicKey: NIOSSHPublicKeyProtocol {
    static let publicKeyPrefix = "rsa-sha2-512"
    let e: [UInt8], n: [UInt8]

    var rawRepresentation: Data {
        var buffer = ByteBuffer()
        _ = write(to: &buffer)
        return Data(buffer.readableBytesView)
    }
    func write(to buffer: inout ByteBuffer) -> Int { buffer.writeMPInt(e) + buffer.writeMPInt(n) }
    // Only used to log in, never to check a server's signature.
    func isValidSignature<D: DataProtocol>(_ signature: NIOSSHSignatureProtocol, for data: D) -> Bool { false }
    static func read(from buffer: inout ByteBuffer) throws -> RSASHA512PublicKey { throw SSHFailure.unsupportedKey }
}

struct RSASHA512Signature: NIOSSHSignatureProtocol {
    static let signaturePrefix = "rsa-sha2-512"
    let rawRepresentation: Data
    func write(to buffer: inout ByteBuffer) -> Int { buffer.writeSSHString(rawRepresentation) }
    static func read(from buffer: inout ByteBuffer) throws -> RSASHA512Signature { throw SSHFailure.unsupportedKey }
}

private extension ByteBuffer {
    mutating func writeSSHString(_ data: Data) -> Int {
        writeInteger(UInt32(data.count)) + writeBytes(data)
    }

    /// SSH mpint of a positive number: a leading zero byte when the top bit is set.
    mutating func writeMPInt(_ bytes: [UInt8]) -> Int {
        let body = bytes.drop { $0 == 0 }
        let padded = (body.first ?? 0) & 0x80 != 0 ? [0] + body : Array(body)
        return writeInteger(UInt32(padded.count)) + writeBytes(padded)
    }
}
