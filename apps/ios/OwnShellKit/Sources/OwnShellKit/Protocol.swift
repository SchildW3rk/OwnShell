import CryptoKit
import Foundation

/// OwnShell team server protocol, version 2. Mirrors packages/sync-protocol/src/index.ts;
/// any change there must be made here too (the vectors test catches mismatches).
public enum TeamProtocol {
    public static let version = 2
    public static let versionHeader = "x-ownshell-protocol"
    public static let defaultPort = 7464

    public enum Failure: Error, Equatable {
        case badPolicy, badItem, badKey
    }

    // MARK: Encoding

    public static func b64u(_ data: Data) -> String {
        data.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }

    public static func fromB64u(_ text: String) -> Data? {
        var base64 = text.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        base64 += String(repeating: "=", count: (4 - base64.count % 4) % 4)
        return Data(base64Encoded: base64)
    }

    public static func sha256(_ data: Data) -> String { b64u(Data(SHA256.hash(data: data))) }
    public static func sha256(_ text: String) -> String { sha256(Data(text.utf8)) }

    // MARK: Keys and signatures

    public struct DeviceKeys: Codable, Equatable, Sendable {
        public let sign: Data // Ed25519 private key (32-byte seed)
        public let box: Data // X25519 private key

        public static func generate() -> DeviceKeys {
            DeviceKeys(sign: Curve25519.Signing.PrivateKey().rawRepresentation, box: Curve25519.KeyAgreement.PrivateKey().rawRepresentation)
        }

        public var signPub: String { b64u(try! Curve25519.Signing.PrivateKey(rawRepresentation: sign).publicKey.rawRepresentation) }
        public var boxPub: String { b64u(try! Curve25519.KeyAgreement.PrivateKey(rawRepresentation: box).publicKey.rawRepresentation) }

        public func signText(_ text: String) -> String {
            b64u(try! Curve25519.Signing.PrivateKey(rawRepresentation: sign).signature(for: Data(text.utf8)))
        }
    }

    public static func verifyText(pub: String, text: String, signature: String) -> Bool {
        guard let raw = fromB64u(pub), let sig = fromB64u(signature), let key = try? Curve25519.Signing.PublicKey(rawRepresentation: raw) else { return false }
        return key.isValidSignature(sig, for: Data(text.utf8))
    }

    // MARK: Sealing: iv (12) | ciphertext | tag (16), base64url

    static func unseal(key: SymmetricKey, sealed: String, aad: String) throws -> Data {
        guard let bytes = fromB64u(sealed), bytes.count >= 28 else { throw Failure.badItem }
        let box = try AES.GCM.SealedBox(combined: bytes)
        return try AES.GCM.open(box, using: key, authenticating: Data(aad.utf8))
    }

    /// The team key, wrapped for this device in the policy (ephemeral X25519 + HKDF + AES-GCM).
    public static func unwrapKey(_ wrapped: JSONValue, box: Data, org: String, epoch: Int64, device: String) throws -> SymmetricKey {
        guard let eph = wrapped["eph"]?.string, let data = wrapped["data"]?.string, let ephRaw = fromB64u(eph) else { throw Failure.badPolicy }
        let mine = try Curve25519.KeyAgreement.PrivateKey(rawRepresentation: box)
        let shared = try mine.sharedSecretFromKeyAgreement(with: Curve25519.KeyAgreement.PublicKey(rawRepresentation: ephRaw))
        let wrapKey = shared.hkdfDerivedSymmetricKey(using: SHA256.self, salt: ephRaw + mine.publicKey.rawRepresentation, sharedInfo: Data("ownshell-wrap".utf8), outputByteCount: 32)
        let key = try unseal(key: wrapKey, sealed: data, aad: "ownshell-wrap:\(version):\(org):\(epoch):\(device)")
        guard key.count == 32 else { throw Failure.badPolicy }
        return SymmetricKey(data: key)
    }

    // MARK: Policy

    public struct Member: Sendable {
        public let device: String
        public let name: String
        public let sign: String
        public let permission: String
        public let key: JSONValue
        public let recovery: Bool
    }

    public struct Policy: Sendable {
        public let org: String
        public let name: String
        public let version: Int64
        public let epoch: Int64
        public let root: String
        public let members: [Member]

        public func member(_ device: String) -> Member? { members.first { $0.device == device } }
    }

    static let ranks = ["read": 0, "write": 1, "delete": 2, "admin": 3]
    public static func allows(_ has: String, _ need: String) -> Bool { (ranks[has] ?? -1) >= (ranks[need] ?? 99) }

    /// Verifies a signed policy ({policy, sig}) against the team root key pinned when joining.
    public static func verifyPolicy(_ signed: JSONValue, root: String) throws -> Policy {
        guard let raw = signed["policy"], let sig = signed["sig"]?.string, raw["root"]?.string == root, raw["protocol"]?.int == Int64(version),
              verifyText(pub: root, text: "ownshell-policy:" + canonical(raw), signature: sig) else { throw Failure.badPolicy }
        guard let org = raw["org"]?.string, let name = raw["name"]?.string, let policyVersion = raw["version"]?.int, let epoch = raw["epoch"]?.int,
              let list = raw["members"]?.array else { throw Failure.badPolicy }
        let members = try list.map { m -> Member in
            guard let device = m["device"]?.string, let name = m["name"]?.string, let sign = m["sign"]?.string, let permission = m["permission"]?.string,
                  let key = m["key"] else { throw Failure.badPolicy }
            return Member(device: device, name: name, sign: sign, permission: permission, key: key, recovery: m["recovery"]?.bool ?? false)
        }
        return Policy(org: org, name: name, version: policyVersion, epoch: epoch, root: root, members: members)
    }

    // MARK: Items

    static func itemRevisionNumber(_ revision: String) -> Int64? {
        let pattern = #"\A[1-9][0-9]{0,14}:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\z"#
        guard revision.range(of: pattern, options: .regularExpression) != nil else { return nil }
        return Int64(revision.prefix(while: { $0 != ":" }))
    }

    public struct Item: Sendable, Identifiable, Equatable {
        public let kind: String
        public let id: String
        public let updatedAt: Int64
        public let fields: JSONValue
        public var key: String { "\(kind):\(id)" }

        public init(kind: String, id: String, updatedAt: Int64, fields: JSONValue) {
            self.kind = kind
            self.id = id
            self.updatedAt = updatedAt
            self.fields = fields
        }
    }

    /// Checks one item from the server like the desktop does (team, epoch, author permission,
    /// hash, signature) and decrypts it. Returns nil for a deletion.
    public static func openItem(_ item: JSONValue, policy: Policy, teamKey: SymmetricKey) throws -> Item? {
        guard let envelope = item["envelope"], let sig = item["sig"]?.string, let org = envelope["org"]?.string, let kind = envelope["kind"]?.string,
              let id = envelope["id"]?.string, let epoch = envelope["epoch"]?.int, let device = envelope["device"]?.string,
              let deleted = envelope["deleted"]?.bool, let hash = envelope["hash"]?.string,
              let revision = envelope["rev"]?.string, let number = itemRevisionNumber(revision) else { throw Failure.badItem }
        let parent = envelope["parent"]?.string
        guard number == (parent.flatMap(itemRevisionNumber) ?? 0) + 1 else { throw Failure.badItem }
        guard org == policy.org, epoch == policy.epoch, let author = policy.member(device),
              allows(author.permission, deleted ? "delete" : "write") else { throw Failure.badItem }
        let data = item["data"]?.string
        if deleted { guard data == nil, hash.isEmpty else { throw Failure.badItem } }
        else { guard let data, sha256(data) == hash else { throw Failure.badItem } }
        guard verifyText(pub: author.sign, text: "ownshell-item:" + canonical(envelope), signature: sig) else { throw Failure.badItem }
        guard let data else { return nil }
        let plain = try unseal(key: teamKey, sealed: data, aad: "ownshell-item:\(version):\(org):\(kind):\(id):\(epoch)")
        let content = try JSONValue.parse(plain)
        guard content["kind"]?.string == kind, content["id"]?.string == id, let fields = content["fields"] else { throw Failure.badItem }
        return Item(kind: kind, id: id, updatedAt: content["updatedAt"]?.int ?? 0, fields: fields)
    }

    // MARK: Requests and codes

    public static func requestText(method: String, path: String, time: String, body: Data) -> String {
        "ownshell-request:\(method.uppercased()) \(path)\n\(time)\n\(sha256(body))"
    }

    static let alphabet = Array("0123456789ABCDEFGHJKMNPQRSTVWXYZ") // Crockford: no I, L, O, U

    static func base32(_ bytes: Data, length: Int) -> String {
        var bits = 0
        var value: UInt32 = 0
        var out = ""
        for byte in bytes {
            value = (value << 8) | UInt32(byte)
            bits += 8
            while bits >= 5 && out.count < length {
                out.append(alphabet[Int((value >> UInt32(bits - 5)) & 31)])
                bits -= 5
            }
            value &= 0xff
        }
        return out
    }

    static func group(_ code: String) -> String {
        stride(from: 0, to: code.count, by: 4).map { start in
            let from = code.index(code.startIndex, offsetBy: start)
            return String(code[from..<code.index(from, offsetBy: min(4, code.count - start))])
        }.joined(separator: "-")
    }

    /// Code the admin compares before approving this device.
    public static func joinCode(sign: String, box: String, fingerprint: String, root: String, org: String) -> String {
        let digest = Data(SHA256.hash(data: Data("ownshell-join:\(org):\(root):\(fingerprint):\(sign):\(box)".utf8)))
        return group(base32(digest, length: 8))
    }
}
