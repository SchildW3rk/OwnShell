import CryptoKit
import Foundation
import LocalAuthentication
import NIOSSH
import Security

public struct DeviceSSHKey {
    public let publicKey: String
    /// Device-bound representation, never the private key bytes.
    public let handle: Data

    public static var available: Bool {
        #if targetEnvironment(simulator)
        return false
        #else
        return SecureEnclave.isAvailable && LAContext().canEvaluatePolicy(.deviceOwnerAuthentication, error: nil)
        #endif
    }

    public init() throws {
        guard Self.available, let access = SecAccessControlCreateWithFlags(nil,
            kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly, [.privateKeyUsage, .userPresence], nil)
        else { throw SSHFailure.deviceKey }
        let signer = try SecureEnclave.P256.Signing.PrivateKey(accessControl: access)
        handle = signer.dataRepresentation
        publicKey = String(openSSHPublicKey: NIOSSHPrivateKey(secureEnclaveP256Key: signer).publicKey)
    }

    static func signingKey(handle: Data, publicKey: String) throws -> NIOSSHPrivateKey {
        guard available else { throw SSHFailure.deviceKey }
        // Each SSH authentication uses a fresh context. The ACL gates signing after host verification.
        let signer = try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: handle, authenticationContext: LAContext())
        let key = NIOSSHPrivateKey(secureEnclaveP256Key: signer)
        guard String(openSSHPublicKey: key.publicKey) == publicKey else { throw SSHFailure.deviceKey }
        return key
    }
}
