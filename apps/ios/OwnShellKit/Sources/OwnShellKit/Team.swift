import CryptoKit
import Foundation

/// This phone's membership in one team server team. Stored by the app in the Keychain.
public struct TeamConfig: Codable, Equatable, Sendable {
    public enum Status: String, Codable, Sendable { case pending, member, removed }

    public var urls: [URL]
    public var fingerprint: String
    public var org: String
    public var root: String // team root key, pinned when joining
    public var teamName: String
    public var device: String
    public var deviceName: String
    public var keys: TeamProtocol.DeviceKeys
    public var policyVersion: Int64 // newest verified policy: an older one means the server rolled back
    public var status: Status
    public var permission: String?
    public var joinCode: String
    // Optional so existing Keychain entries can be decoded and seeded from the verified cache.
    var itemRevisions: [String: String]? = nil
}

public struct HubInfo: Sendable {
    public let name: String
    public let claimed: Bool
    public let org: String?
    public let root: String?
    public let teamName: String?
}

/// What the phone shows: the verified, decrypted team items.
public struct TeamSnapshot: Sendable {
    public let teamName: String
    public let permission: String
    public let items: [TeamProtocol.Item]
    public let invalid: Int // items that failed the checks and are not shown
}

public enum TeamError: Error, Equatable {
    case notClaimed, rollback, notMember, removed
}

public enum Team {
    static func client(_ cfg: TeamConfig) -> HubClient { HubClient(urls: cfg.urls, fingerprint: cfg.fingerprint) }

    public static func probe(_ invite: Invite) async throws -> HubInfo {
        let json = try await HubClient(urls: invite.urls, fingerprint: invite.fingerprint).request("GET", "/v1/info")
        guard json["ownshellHub"]?.int == Int64(TeamProtocol.version), let name = json["name"]?.string, let claimed = json["claimed"]?.bool else { throw HubClient.Failure.badResponse }
        return HubInfo(name: name, claimed: claimed, org: json["org"]?.string, root: json["root"]?.string, teamName: json["teamName"]?.string)
    }

    /// Sends the join request. The admin approves it on a Mac after comparing `joinCode`.
    public static func join(_ invite: Invite, deviceName: String) async throws -> TeamConfig {
        let info = try await probe(invite)
        guard info.claimed, let org = info.org, let root = info.root else { throw TeamError.notClaimed }
        let keys = TeamProtocol.DeviceKeys.generate()
        let device = UUID().uuidString.lowercased()
        let name = String(deviceName.trimmingCharacters(in: .whitespaces).prefix(100))
        let body: JSONValue = .object(["device": .string(device), "name": .string(name.isEmpty ? "iPhone" : name), "sign": .string(keys.signPub), "box": .string(keys.boxPub)])
        _ = try await HubClient(urls: invite.urls, fingerprint: invite.fingerprint).request("POST", "/v1/join", body: body)
        return TeamConfig(
            urls: invite.urls, fingerprint: invite.fingerprint, org: org, root: root, teamName: info.teamName ?? info.name,
            device: device, deviceName: name, keys: keys, policyVersion: 0, status: .pending, permission: nil,
            joinCode: TeamProtocol.joinCode(sign: keys.signPub, box: keys.boxPub, fingerprint: invite.fingerprint, root: root, org: org)
        )
    }

    /// Asks the server for the current state. Returns the raw sync response for `open` (the app
    /// may cache it: it is encrypted and signed) or nil while the request still waits.
    public static func fetch(_ cfg: inout TeamConfig) async throws -> JSONValue? {
        let hub = client(cfg)
        if cfg.status == .removed { throw TeamError.removed }
        if cfg.status == .pending {
            let status: String
            do {
                status = try await hub.request("GET", "/v1/status", device: cfg.device, keys: cfg.keys)["status"]?.string ?? ""
            } catch HubClient.Failure.server("unknown-device") {
                status = "unknown"
            }
            if status == "pending" { return nil }
            if status != "member" {
                cfg.status = .removed
                throw TeamError.removed
            }
            cfg.status = .member
        }
        do {
            let raw = try await hub.request("GET", "/v1/sync-history", device: cfg.device, keys: cfg.keys)
            cfg.urls = hub.urls
            return raw
        } catch HubClient.Failure.server(let code) where code == "unknown-device" || code == "not-member" {
            // The server's word alone is not enough: only a newer member list signed by the
            // team that leaves this phone out counts as removal.
            let signed = try? await hub.request("GET", "/v1/policy", device: cfg.device, keys: cfg.keys)
            guard let signed = signed?["policy"], let latest = try? TeamProtocol.verifyPolicy(signed, root: cfg.root),
                  latest.org == cfg.org, latest.version > cfg.policyVersion, latest.member(cfg.device) == nil else { throw TeamError.notMember }
            cfg.status = .removed
            throw TeamError.removed
        }
    }

    /// Verifies the policy and every item, and decrypts them. Also used for the offline cache.
    public static func open(_ raw: JSONValue, _ cfg: inout TeamConfig) throws -> TeamSnapshot {
        guard let signed = raw["policy"] else { throw TeamProtocol.Failure.badPolicy }
        let policy = try TeamProtocol.verifyPolicy(signed, root: cfg.root)
        guard policy.org == cfg.org else { throw TeamProtocol.Failure.badPolicy }
        guard policy.version >= cfg.policyVersion else { throw TeamError.rollback }
        guard let me = policy.member(cfg.device) else {
            cfg.status = .removed
            throw TeamError.removed
        }
        let teamKey = try TeamProtocol.unwrapKey(me.key, box: cfg.keys.box, org: policy.org, epoch: policy.epoch, device: cfg.device)
        var items: [TeamProtocol.Item] = []
        var invalid = 0
        var revisions = cfg.itemRevisions ?? [:]
        var seen = Set<String>()
        var history: [String: [String: JSONValue]] = [:]
        let rawHistory = raw["history"]?.array ?? []
        guard rawHistory.count <= 100_000 else { throw TeamProtocol.Failure.badItem }
        for item in rawHistory {
            do { _ = try TeamProtocol.openItem(item, policy: policy, teamKey: teamKey) }
            catch { continue }
            guard let envelope = item["envelope"], let kind = envelope["kind"]?.string, let id = envelope["id"]?.string,
                  let revision = envelope["rev"]?.string else { continue }
            let key = "\(kind):\(id)"
            guard history[key]?[revision] == nil else { throw TeamProtocol.Failure.badItem }
            history[key, default: [:]][revision] = item
        }
        guard let rawItems = raw["items"]?.array else { throw TeamProtocol.Failure.badItem }
        for item in rawItems {
            let opened: TeamProtocol.Item?
            do {
                opened = try TeamProtocol.openItem(item, policy: policy, teamKey: teamKey)
            } catch {
                invalid += 1
                continue
            }
            let envelope = item["envelope"]
            guard let kind = envelope?["kind"]?.string, let id = envelope?["id"]?.string,
                  let revision = envelope?["rev"]?.string else {
                invalid += 1
                continue
            }
            let key = "\(kind):\(id)"
            guard seen.insert(key).inserted else { throw TeamProtocol.Failure.badItem }
            if let previous = revisions[key], previous != revision {
                var cursor = item
                var parent = cursor["envelope"]?["parent"]?.string
                while parent != previous {
                    guard let next = parent.flatMap({ history[key]?[$0] }) else { throw TeamProtocol.Failure.badItem }
                    cursor = next
                    parent = cursor["envelope"]?["parent"]?.string
                }
            }
            revisions[key] = revision // Tombstones set a floor as well.
            if let opened { items.append(opened) }
        }
        // The hub retains tombstones. Only a verified item or tombstone can account for a known key.
        guard cfg.itemRevisions?.keys.allSatisfy(seen.contains) ?? true else { throw TeamProtocol.Failure.badItem }
        cfg.itemRevisions = revisions
        cfg.policyVersion = policy.version
        cfg.teamName = policy.name
        cfg.permission = me.permission
        if let addresses = raw["addresses"]?.array?.compactMap(\.string), let first = cfg.urls.first, let port = first.port {
            let valid = addresses.filter { $0.range(of: "^[A-Za-z0-9.-]{1,253}$", options: .regularExpression) != nil }
            let known = cfg.urls + valid.compactMap { URL(string: "https://\($0):\(port)") }
            cfg.urls = known.reduce(into: [URL]()) { list, url in if !list.contains(url) && list.count < 9 { list.append(url) } }
        }
        return TeamSnapshot(teamName: policy.name, permission: me.permission, items: items, invalid: invalid)
    }
}
