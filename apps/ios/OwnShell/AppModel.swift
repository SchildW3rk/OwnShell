import Foundation
import LocalAuthentication
import Observation
import OwnShellKit
import UIKit

@Observable
@MainActor
final class AppModel {
    var config: TeamConfig?
    var snapshot: TeamSnapshot?
    var message: LocalizedStringResource?
    var busy = false
    var locked = true
    var lastSync: Date?
    /// Invite from a scanned QR code or an opened link, waiting for the person to confirm.
    var pendingInvite: Invite?
    /// The person's own hosts and keys on this phone.
    private(set) var personal: [TeamProtocol.Item] = []
    private var skipLock = false
    private var refreshing = false

    /// Own and team items together, so a host can use a key or jump host from either.
    var items: [TeamProtocol.Item] { personal + (snapshot?.items ?? []) }

    init() {
        if ProcessInfo.processInfo.arguments.contains("-reset") {
            Store.clear()
            PersonalItems.clear()
        }
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("-uitest-clear-own") { PersonalItems.clear() }
        #endif
        config = Store.loadConfig()
        personal = PersonalItems.load()
        if let saved = config, saved.status != .removed, let raw = Store.loadCache() {
            var cfg = saved
            if let opened = try? Team.open(raw, &cfg) {
                cfg.status = .member
                if cfg != saved { try? Store.saveConfig(cfg) }
                config = cfg
                snapshot = opened
            }
        }
        if !hasSecrets { locked = false }
        #if DEBUG
        // UI tests: the simulator's device code cannot be entered from a test.
        if ProcessInfo.processInfo.arguments.contains("-uitest-unlocked") { locked = false; skipLock = true }
        #endif
    }

    // MARK: Lock

    private var hasSecrets: Bool { config != nil || !personal.isEmpty }

    func lock() {
        if hasSecrets && !skipLock { locked = true }
    }

    func unlock() async {
        let context = LAContext()
        var error: NSError?
        // Without a passcode on the device there is nothing to check against.
        guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error) else {
            locked = false
            return
        }
        if (try? await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: String(localized: "lock.reason"))) == true {
            locked = false
        }
    }

    // MARK: Team

    func join(_ invite: Invite) async {
        busy = true
        defer { busy = false }
        do {
            let cfg = try await Team.join(invite, deviceName: UIDevice.current.name)
            try Store.saveConfig(cfg)
            config = cfg
            pendingInvite = nil
            message = nil
        } catch {
            message = describe(error)
        }
    }

    func refresh() async {
        guard !refreshing, var cfg = config else { return }
        refreshing = true
        defer { refreshing = false }
        do {
            let raw = try await Team.fetch(&cfg)
            guard config?.device == cfg.device else { return }
            if let raw {
                let opened = try Team.open(raw, &cfg)
                // Commit the response before advancing its floors. Offline open can catch up if interrupted here.
                try Store.saveCache(raw)
                config = cfg
                snapshot = opened
                lastSync = Date()
                try Store.saveConfig(cfg)
            }
            message = nil
        } catch TeamError.removed {
            guard config?.device == cfg.device else { return }
            // Access was taken away (shown by a member list signed by the team): drop the copies.
            Store.clear()
            cfg.status = .removed
            config = cfg
            snapshot = nil
        } catch {
            guard config?.device == cfg.device else { return }
            message = describe(error)
        }
    }

    func leave() {
        Store.clear()
        config = nil
        snapshot = nil
        message = nil
    }

    // MARK: Own hosts and keys

    func savePersonal(kind: String, id: String?, fields: [String: JSONValue]) {
        let item = TeamProtocol.Item(kind: kind, id: id ?? PersonalItems.prefix + UUID().uuidString.lowercased(),
                                     updatedAt: Int64(Date().timeIntervalSince1970 * 1000), fields: .object(fields))
        personal.removeAll { $0.id == item.id }
        personal.append(item)
        PersonalItems.save(personal)
    }

    func deletePersonal(_ item: TeamProtocol.Item) {
        personal.removeAll { $0.id == item.id }
        PersonalItems.save(personal)
        HostKeys.set(HostKeys.id(item), nil)
    }

    private func describe(_ error: Error) -> LocalizedStringResource {
        switch error {
        case HubClient.Failure.unreachable: return "error.unreachable"
        case HubClient.Failure.localNetworkDenied: return "error.localNetworkDenied"
        case HubClient.Failure.wrongServer: return "error.wrongServer"
        case HubClient.Failure.server("too-many-requests"): return "error.tooManyRequests"
        case TeamError.notClaimed: return "error.notClaimed"
        case TeamError.rollback: return "error.rollback"
        case TeamError.notMember: return "error.notMember"
        case is TeamProtocol.Failure: return "error.badData"
        default: return "error.failed"
        }
    }
}
