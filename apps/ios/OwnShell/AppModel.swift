import Foundation
import LocalAuthentication
import Observation
import OwnShellKit
import OwnShellSSH
import UIKit

@Observable
@MainActor
final class AppModel {
    private enum Preference {
        static let appearance = "appearance"
        static let terminalSize = "terminalFontSize"
        static let favorites = "favoriteHostIDs"
    }

    static let terminalSizes = 10...22

    var appearance: Appearance {
        didSet { UserDefaults.standard.set(appearance.rawValue, forKey: Preference.appearance) }
    }
    var terminalSize: Int {
        didSet { UserDefaults.standard.set(terminalSize, forKey: Preference.terminalSize) }
    }
    var favorites: Set<String> {
        didSet { UserDefaults.standard.set(favorites.sorted(), forKey: Preference.favorites) }
    }
    var terminals: [ShellTab] = []
    var lastTabID: UUID?
    var tunnels: [ActiveTunnel] = []
    var interruptedTunnels: [InterruptedTunnel] = []
    @ObservationIgnored var browserTunnel: UUID?
    @ObservationIgnored var browserTask = UIBackgroundTaskIdentifier.invalid
    @ObservationIgnored var browserTimeout: Task<Void, Never>?
    var config: TeamConfig?
    var snapshot: TeamSnapshot?
    var message: LocalizedStringResource?
    var busy = false
    var locked = true
    var lastSync: Date?
    /// Invite from a scanned QR code or an opened link, waiting for the person to confirm.
    var pendingInvite: Invite?
    var shortcut: String?
    /// The person's own hosts and keys on this phone.
    private(set) var personal: [TeamProtocol.Item] = []
    private var skipLock = false
    private var refreshing = false

    /// Own and team items together, so a host can use a key or jump host from either.
    var items: [TeamProtocol.Item] { personal + (snapshot?.items ?? []) }

    init() {
        let defaults = UserDefaults.standard
        if ProcessInfo.processInfo.arguments.contains("-reset") {
            Store.clear()
            PersonalItems.clear()
            defaults.removeObject(forKey: Preference.appearance)
            defaults.removeObject(forKey: Preference.terminalSize)
            defaults.removeObject(forKey: Preference.favorites)
        }
        appearance = defaults.string(forKey: Preference.appearance).flatMap(Appearance.init(rawValue:)) ?? .dark
        let size = defaults.integer(forKey: Preference.terminalSize)
        terminalSize = Self.terminalSizes.contains(size) ? size : 13
        favorites = Set(defaults.stringArray(forKey: Preference.favorites) ?? [])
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
                pruneFavorites()
            }
        }
        updateLocalTools()
        if !hasSecrets { locked = false }
        #if DEBUG
        // UI tests: the simulator's device code cannot be entered from a test.
        if ProcessInfo.processInfo.arguments.contains("-uitest-unlocked") { locked = false; skipLock = true }
        #endif
    }

    // MARK: Lock

    var hasLocalTools = false
    func updateLocalTools() { hasLocalTools = S3Profile.record.exists || AlertProfile.record.exists }
    var hasSecrets: Bool { config != nil || !personal.isEmpty || hasLocalTools }

    var manualLock = false

    func lockManually() {
        manualLock = true
        lock()
    }

    func lock(enteringBackground: Bool = false) {
        if hasSecrets && !skipLock {
            locked = true
            terminals.forEach { $0.session.stop() }
            terminals.removeAll()
            lastTabID = nil
            if !enteringBackground { endBrowserAccess() }
            for entry in tunnels where entry.id != browserTunnel {
                stopTunnel(entry.id, interrupted: true)
            }
        }
    }

    func unlock() async {
        guard UIApplication.shared.applicationState != .background else { return }
        manualLock = false
        let context = LAContext()
        var error: NSError?
        // Without a passcode on the device there is nothing to check against.
        if context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error) {
            guard (try? await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: String(localized: "lock.reason"))) == true else { return }
        }
        guard !Task.isCancelled, !manualLock, UIApplication.shared.applicationState != .background else { return }
        endBrowserAccess()
        locked = false
    }

    // MARK: Team

    func join(_ invite: Invite) async {
        guard !busy else { return }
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
                pruneFavorites()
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
            lastSync = nil
            pruneFavorites()
        } catch {
            guard config?.device == cfg.device else { return }
            message = describe(error)
        }
    }

    func leave() {
        Store.clear()
        config = nil
        snapshot = nil
        pruneFavorites()
        lastSync = nil
        message = nil
    }

    // MARK: Own hosts and keys

    private func pruneFavorites() {
        pruneTerminals()
        let remaining = favorites.intersection(items.filter { $0.kind == "host" }.map(\.id))
        if remaining != favorites { favorites = remaining }
    }

    private func pruneTerminals() {
        let current = items
        for entry in tunnels where !current.contains(entry.item) { stopTunnel(entry.id) }
        interruptedTunnels.removeAll { entry in
            !current.contains { $0.key == entry.host && $0.updatedAt == entry.revision && !$0.filesOnly }
        }
        terminals.removeAll { tab in
            if current.contains(where: { $0.key == tab.host && $0.updatedAt == tab.revision && !$0.filesOnly }) { return false }
            tab.session.stop()
            return true
        }
    }

    func savePersonal(kind: String, id: String?, fields: [String: JSONValue]) throws {
        let item = TeamProtocol.Item(kind: kind, id: id ?? PersonalItems.prefix + UUID().uuidString.lowercased(),
                                     updatedAt: Int64(Date().timeIntervalSince1970 * 1000), fields: .object(fields))
        let next = personal.filter { $0.id != item.id } + [item]
        try PersonalItems.save(next)
        personal = next
        pruneTerminals()
    }

    func deletePersonal(_ item: TeamProtocol.Item) throws {
        if item.kind == "host" {
            try TmuxBookmark.forget(on: item)
            try LocalRecord<String>("notes", host: item).save(nil)
            try LocalRecord<[FileFavorite]>("paths", host: item).save(nil)
            try ContainerLogin.record(item).save(nil)
            try SavedQuery<MongoQuery>.record(item, engine: .mongo).save(nil)
            for engine in [DatabaseCLI.Engine.postgres, .mysql] {
                try SavedQuery<SQLQuery>.record(item, engine: engine).save(nil)
            }
            try QuickAction.save([], for: item)
            try TunnelProfile.record(item).save(nil)
            try ServeShare.record(item).save(nil)
        }
        let next = personal.filter { $0.id != item.id }
        try PersonalItems.save(next)
        favorites.remove(item.id)
        personal = next
        pruneTerminals()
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
