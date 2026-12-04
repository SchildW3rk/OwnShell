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
    private var skipLock = false

    init() {
        if ProcessInfo.processInfo.arguments.contains("-reset") { Store.clear() }
        config = Store.loadConfig()
        if var cfg = config, cfg.status == .member, let raw = Store.loadCache() {
            snapshot = try? Team.open(raw, &cfg)
        }
        if config == nil { locked = false }
        #if DEBUG
        // UI tests: the simulator's device code cannot be entered from a test.
        if ProcessInfo.processInfo.arguments.contains("-uitest-unlocked") { locked = false; skipLock = true }
        #endif
    }

    // MARK: Lock

    func lock() {
        if config != nil && !skipLock { locked = true }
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
            Store.saveConfig(cfg)
            config = cfg
            pendingInvite = nil
            message = nil
        } catch {
            message = describe(error)
        }
    }

    func refresh() async {
        guard var cfg = config else { return }
        do {
            if let raw = try await Team.fetch(&cfg) {
                let opened = try Team.open(raw, &cfg)
                Store.saveCache(raw)
                snapshot = opened
                lastSync = Date()
            }
            message = nil
        } catch TeamError.removed {
            // Access was taken away (shown by a member list signed by the team): drop the copies.
            Store.clear()
            cfg.status = .removed
            snapshot = nil
        } catch {
            message = describe(error)
        }
        config = cfg
        if cfg.status != .removed { Store.saveConfig(cfg) }
    }

    func leave() {
        Store.clear()
        config = nil
        snapshot = nil
        message = nil
        locked = false
    }

    private func describe(_ error: Error) -> LocalizedStringResource {
        switch error {
        case HubClient.Failure.unreachable: return "error.unreachable"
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
