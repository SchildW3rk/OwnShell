import Citadel
import CCryptoBoringSSL
import Crypto
import Foundation
import NIOCore
import NIOSSH

/// PEM private keys (PKCS#1, PKCS#8, SEC1; also encrypted with a passphrase), read by BoringSSL
/// from swift-crypto. The OpenSSH format is read by Citadel.
enum PEMKey {
    static func authentication(_ pem: String, passphrase: String?, username: String) throws -> SSHAuthenticationMethod {
        guard let key = read(pem, passphrase: passphrase) else { throw SSHFailure.unsupportedKey }
        defer { CCryptoBoringSSL_EVP_PKEY_free(key) }
        switch CCryptoBoringSSL_EVP_PKEY_id(key) {
        case EVP_PKEY_RSA:
            guard let rsa = CCryptoBoringSSL_EVP_PKEY_get1_RSA(key) else { throw SSHFailure.unsupportedKey }
            return .custom(KeyOffer(username: username, key: NIOSSHPrivateKey(custom: RSASHA512Key(owning: rsa))))
        case EVP_PKEY_ED25519:
            var raw = [UInt8](repeating: 0, count: 32)
            var length = raw.count
            guard CCryptoBoringSSL_EVP_PKEY_get_raw_private_key(key, &raw, &length) == 1, length == 32 else { throw SSHFailure.unsupportedKey }
            return .ed25519(username: username, privateKey: try .init(rawRepresentation: raw))
        case EVP_PKEY_EC:
            guard let ec = CCryptoBoringSSL_EVP_PKEY_get0_EC_KEY(key), let scalar = CCryptoBoringSSL_EC_KEY_get0_private_key(ec) else { throw SSHFailure.unsupportedKey }
            let size = (Int(CCryptoBoringSSL_EC_GROUP_get_degree(CCryptoBoringSSL_EC_KEY_get0_group(ec))) + 7) / 8
            var raw = [UInt8](repeating: 0, count: size)
            guard CCryptoBoringSSL_BN_bn2bin_padded(&raw, size, scalar) == 1 else { throw SSHFailure.unsupportedKey }
            switch size {
            case 32: return .p256(username: username, privateKey: try .init(rawRepresentation: raw))
            case 48: return .p384(username: username, privateKey: try .init(rawRepresentation: raw))
            case 66: return .p521(username: username, privateKey: try .init(rawRepresentation: raw))
            default: throw SSHFailure.unsupportedKey
            }
        default:
            throw SSHFailure.unsupportedKey
        }
    }

    /// nil for an unreadable key or a wrong passphrase.
    private static func read(_ pem: String, passphrase: String?) -> OpaquePointer? {
        let bytes = Array(pem.utf8)
        return bytes.withUnsafeBytes { buffer in
            guard let bio = CCryptoBoringSSL_BIO_new_mem_buf(buffer.baseAddress, buffer.count) else { return nil }
            defer { CCryptoBoringSSL_BIO_free(bio) }
            // Without a callback BoringSSL takes the last argument as the passphrase (PEM_def_callback).
            return (passphrase ?? "").withCString { password in
                CCryptoBoringSSL_PEM_read_bio_PrivateKey(bio, nil, nil, UnsafeMutableRawPointer(mutating: password))
            }
        }
    }
}

/// Offers one private key, for key types Citadel has no ready-made method for.
final class KeyOffer: NIOSSHClientUserAuthenticationDelegate {
    let username: String
    let key: NIOSSHPrivateKey
    private var offered = false

    init(username: String, key: NIOSSHPrivateKey) {
        self.username = username
        self.key = key
    }

    func nextAuthenticationType(availableMethods: NIOSSHAvailableUserAuthenticationMethods, nextChallengePromise: EventLoopPromise<NIOSSHUserAuthenticationOffer?>) {
        guard !offered, availableMethods.contains(.publicKey) else { return nextChallengePromise.succeed(nil) }
        offered = true
        nextChallengePromise.succeed(NIOSSHUserAuthenticationOffer(username: username, serviceName: "", offer: .privateKey(.init(privateKey: key))))
    }
}
