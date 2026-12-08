import CryptoKit
import XCTest
@testable import OwnShellKit

/// Checks the Swift protocol against vectors written by the desktop code (Tests/make-vectors.ts).
final class ProtocolTests: XCTestCase {
    private func vectors() throws -> JSONValue {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "vectors", withExtension: "json"))
        return try JSONValue.parse(Data(contentsOf: url))
    }

    private func phoneConfig(_ v: JSONValue) throws -> TeamConfig {
        let phone = try XCTUnwrap(v["phone"])
        let keys = TeamProtocol.DeviceKeys(sign: try XCTUnwrap(TeamProtocol.fromB64u(phone["sign"]!.string!)), box: try XCTUnwrap(TeamProtocol.fromB64u(phone["box"]!.string!)))
        XCTAssertEqual(keys.signPub, phone["signPub"]?.string)
        XCTAssertEqual(keys.boxPub, phone["boxPub"]?.string)
        let org = try XCTUnwrap(v["sync"]?["policy"]?["policy"]?["org"]?.string)
        return TeamConfig(urls: [URL(string: "https://192.168.1.36:7464")!], fingerprint: "F", org: org, root: v["root"]!.string!, teamName: "", device: phone["device"]!.string!,
                          deviceName: "iPhone", keys: keys, policyVersion: 1, status: .member, permission: nil, joinCode: "")
    }

    func testOpensWhatTheDesktopWrote() throws {
        let v = try vectors()
        var cfg = try phoneConfig(v)
        let snapshot = try Team.open(v["sync"]!, &cfg)
        XCTAssertEqual(snapshot.teamName, "Ops \"Team\" – Zürich ✓")
        XCTAssertEqual(snapshot.permission, "read")
        XCTAssertEqual(snapshot.items.count, 2, "the deletion is not shown")
        XCTAssertEqual(snapshot.invalid, 2, "read-only author and changed signature are refused")
        let host = try XCTUnwrap(snapshot.items.first { $0.kind == "host" })
        XCTAssertEqual(host.id, v["expected"]?["host"]?["id"]?.string)
        XCTAssertEqual(host.fields["password"]?.string, "pa\"ss\\w0rd")
        XCTAssertEqual(host.fields["label"]?.string, "web-1 😀")
        XCTAssertEqual(host.fields["port"]?.int, 22)
        let credential = try XCTUnwrap(snapshot.items.first { $0.kind == "credential" })
        XCTAssertEqual(credential.fields["notes"]?.string, "line 1\nline 2")
        XCTAssertEqual(cfg.policyVersion, 7)
        XCTAssertEqual(cfg.urls.map(\.absoluteString), ["https://192.168.1.36:7464", "https://10.13.13.1:7464"])
    }

    func testRefusesOtherRootRollbackAndStrangers() throws {
        let v = try vectors()
        var cfg = try phoneConfig(v)
        cfg.root = TeamProtocol.DeviceKeys.generate().signPub
        XCTAssertThrowsError(try Team.open(v["sync"]!, &cfg)) { XCTAssertEqual($0 as? TeamProtocol.Failure, .badPolicy) }

        cfg = try phoneConfig(v)
        cfg.policyVersion = 8
        XCTAssertThrowsError(try Team.open(v["sync"]!, &cfg)) { XCTAssertEqual($0 as? TeamError, .rollback) }

        cfg = try phoneConfig(v)
        cfg.device = UUID().uuidString.lowercased()
        XCTAssertThrowsError(try Team.open(v["sync"]!, &cfg)) { XCTAssertEqual($0 as? TeamError, .removed) }
    }

    func testPersistsRevisionFloorsForUpdatesAndTombstones() throws {
        let v = try vectors()
        let signed = try XCTUnwrap(v["sync"]?["policy"])
        let original = try XCTUnwrap(v["sync"]?["items"]?.array)
        let updated = try XCTUnwrap(v["revisions"]?["updatedCredential"])
        let sameNumber = try XCTUnwrap(v["revisions"]?["otherCredentialRevision"])
        let tombstone = try XCTUnwrap(v["revisions"]?["deletedHost"])
        func response(_ items: [JSONValue]) -> JSONValue { .object(["policy": signed, "items": .array(items)]) }

        let initial = try phoneConfig(v)
        var cfg = try JSONDecoder().decode(TeamConfig.self, from: JSONEncoder().encode(initial))
        XCTAssertNil(cfg.itemRevisions, "existing configurations have no item floors")
        XCTAssertEqual(try Team.open(response([original[0], original[1]]), &cfg).items.count, 2)
        let current = response([updated, tombstone])
        let latest = try Team.open(current, &cfg)
        XCTAssertEqual(latest.items.map(\.kind), ["credential"])
        XCTAssertEqual(latest.items.first?.fields["notes"]?.string, "Updated notes")

        // The app stores the configuration in the Keychain and opens the response again offline.
        cfg = try JSONDecoder().decode(TeamConfig.self, from: JSONEncoder().encode(cfg))
        XCTAssertEqual(try Team.open(current, &cfg).items, latest.items)
        let saved = cfg
        for items in [[original[1], tombstone], [sameNumber, tombstone], [updated, original[0]]] {
            XCTAssertThrowsError(try Team.open(response(items), &cfg)) { XCTAssertEqual($0 as? TeamProtocol.Failure, .badItem) }
            XCTAssertEqual(cfg, saved)
        }
    }

    func testIncompleteRefreshKeepsTheLastVerifiedSnapshot() throws {
        let v = try vectors()
        let signed = try XCTUnwrap(v["sync"]?["policy"])
        let original = try XCTUnwrap(v["sync"]?["items"]?.array)
        let updated = try XCTUnwrap(v["revisions"]?["updatedCredential"])
        let tombstone = try XCTUnwrap(v["revisions"]?["deletedHost"])
        func response(_ items: [JSONValue]) -> JSONValue { .object(["policy": signed, "items": .array(items)]) }

        var cfg = try phoneConfig(v)
        let cached = response([original[0], original[1]])
        let previous = try Team.open(cached, &cfg)
        let saved = cfg
        let badHost = try XCTUnwrap(original.last) // Same host, tampered signature.
        for items in [[updated], [updated, badHost]] {
            XCTAssertThrowsError(try Team.open(response(items), &cfg)) { XCTAssertEqual($0 as? TeamProtocol.Failure, .badItem) }
            XCTAssertEqual(cfg, saved)
            XCTAssertEqual(try Team.open(cached, &cfg).items, previous.items)
        }

        // A cache written before the Keychain update can still be opened with the old floors.
        let committed = try JSONValue.parse(JSONEncoder().encode(response([updated, tombstone])))
        let next = try Team.open(committed, &cfg)
        XCTAssertEqual(next.items.map(\.kind), ["credential"])
        XCTAssertEqual(try Team.open(committed, &cfg).items, next.items)
    }

    func testRevisionHistoryAcceptsMissedUpdatesAndRejectsForks() throws {
        let v = try vectors()
        let signed = try XCTUnwrap(v["sync"]?["policy"])
        let original = try XCTUnwrap(v["sync"]?["items"]?.array)
        let credential = try XCTUnwrap(original.first { $0["envelope"]?["kind"]?.string == "credential" })
        let updated = try XCTUnwrap(v["revisions"]?["updatedCredential"])
        let other = try XCTUnwrap(v["revisions"]?["otherCredentialRevision"])
        let next = try XCTUnwrap(v["revisions"]?["nextCredential"])
        let forked = try XCTUnwrap(v["revisions"]?["forkedCredential"])
        func response(_ item: JSONValue, history: [JSONValue] = []) -> JSONValue {
            .object(["policy": signed, "items": .array([item]), "history": .array(history)])
        }

        var missed = try phoneConfig(v)
        _ = try Team.open(response(credential), &missed)
        let latest = try Team.open(response(next, history: [updated]), &missed)
        XCTAssertEqual(latest.items.first?.fields["notes"]?.string, "Two updates later")

        var fork = try phoneConfig(v)
        _ = try Team.open(response(updated), &fork)
        let saved = fork
        XCTAssertThrowsError(try Team.open(response(forked, history: [other]), &fork)) {
            XCTAssertEqual($0 as? TeamProtocol.Failure, .badItem)
        }
        XCTAssertEqual(fork, saved)

        let deleted = try XCTUnwrap(v["revisions"]?["deletedHost"])
        let otherHost = try XCTUnwrap(v["revisions"]?["otherHostRevision"])
        let forkedDeletion = try XCTUnwrap(v["revisions"]?["forkedHostDeletion"])
        var tombstone = try phoneConfig(v)
        _ = try Team.open(response(deleted), &tombstone)
        let tombstoneSaved = tombstone
        XCTAssertThrowsError(try Team.open(response(forkedDeletion, history: [otherHost]), &tombstone)) {
            XCTAssertEqual($0 as? TeamProtocol.Failure, .badItem)
        }
        XCTAssertEqual(tombstone, tombstoneSaved)
    }

    func testCodesAndRequestText() throws {
        let v = try vectors()
        let phone = try XCTUnwrap(v["phone"])
        let org = try XCTUnwrap(v["sync"]?["policy"]?["policy"]?["org"]?.string)
        XCTAssertEqual(TeamProtocol.joinCode(sign: phone["signPub"]!.string!, box: phone["boxPub"]!.string!, fingerprint: v["expected"]!["fingerprint"]!.string!, root: v["root"]!.string!, org: org),
                       v["expected"]?["joinCode"]?.string)
        XCTAssertEqual(TeamProtocol.requestText(method: "GET", path: "/v1/sync", time: "1764850000000", body: Data()), v["expected"]?["requestText"]?.string)
    }

    func testInvite() {
        let fp = String(repeating: "A", count: 43)
        let invite = Invite("ownshell-team://192.168.1.36:7464?fp=\(fp)&alt=10.13.13.1,bad/host")
        XCTAssertEqual(invite?.urls.map(\.absoluteString), ["https://192.168.1.36:7464", "https://10.13.13.1:7464"])
        XCTAssertEqual(invite?.fingerprint, fp)
        XCTAssertNil(Invite("https://192.168.1.36?fp=\(fp)"))
        XCTAssertNil(Invite("ownshell-team://192.168.1.36"), "the certificate fingerprint is required")
        XCTAssertEqual(Invite("ownshell-team://hub.local?fp=\(fp)")?.urls.first?.absoluteString, "https://hub.local:7464")
    }

    func testCanonicalMatchesJavaScript() {
        let value: JSONValue = .object(["b": .int(1), "a": .array([.string("x\"\\\n\u{1}é😀"), .bool(true), .null]), "B": .object([:])])
        XCTAssertEqual(canonical(value), "{\"B\":{},\"a\":[\"x\\\"\\\\\\n\\u0001é😀\",true,null],\"b\":1}")
    }
}
