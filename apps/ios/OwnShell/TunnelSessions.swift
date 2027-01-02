import OwnShellKit
import OwnShellSSH
import UIKit

struct TunnelProfile: Codable, Identifiable {
    var id = UUID()
    var name = ""
    var host = "127.0.0.1"
    var port = ""
    var local = ""

    var destination: String { host.contains(":") ? "[\(host)]:\(port)" : "\(host):\(port)" }
    var title: String { name.isEmpty ? String(localized: "tunnel.temporary") : name }
    var valid: Bool {
        !host.isEmpty && host.utf8.count <= 253 &&
        host.utf8.allSatisfy { (33...126).contains($0) && ![47, 64, 92].contains($0) } &&
        UInt16(port).map { $0 > 0 } == true && (local.isEmpty || UInt16(local).map { $0 > 0 } == true)
    }

    static func record(_ item: TeamProtocol.Item) -> LocalRecord<[Self]> {
        LocalRecord("ssh-tunnels", host: item)
    }
}

struct ActiveTunnel: Identifiable {
    let id = UUID()
    let item: TeamProtocol.Item
    var profile: TunnelProfile
    let tunnel: LocalTunnel
    var address: String { "127.0.0.1:\(tunnel.port)" }
}

struct InterruptedTunnel: Identifiable {
    let host: String
    let revision: Int64
    let profile: TunnelProfile
    var id: UUID { profile.id }
}

extension AppModel {
    func register(_ entry: ActiveTunnel) {
        interruptedTunnels.removeAll { $0.id == entry.profile.id }
        tunnels.append(entry)
        Task { [weak self] in
            do { try await entry.tunnel.waitForClose() }
            catch { entry.tunnel.stop() }
            self?.stopTunnel(entry.id, interrupted: true)
        }
    }

    func stopTunnel(_ id: UUID, interrupted: Bool = false) {
        guard let index = tunnels.firstIndex(where: { $0.id == id }) else { return }
        let entry = tunnels.remove(at: index)
        entry.tunnel.stop()
        if interrupted, items.contains(entry.item) {
            // Reuse the port the browser actually has, even for an automatic assignment.
            var profile = entry.profile
            profile.local = String(entry.tunnel.port)
            interruptedTunnels.append(InterruptedTunnel(host: entry.item.key, revision: entry.item.updatedAt, profile: profile))
        }
        if browserTunnel == id { endBrowserAccess() }
    }

    func openInBrowser(_ url: URL, tunnel id: UUID) async -> Bool {
        let app = UIApplication.shared
        guard !locked, app.applicationState == .active, app.isProtectedDataAvailable,
              browserTunnel == nil, let entry = tunnels.first(where: { $0.id == id }),
              ["http", "https"].contains(url.scheme), url.host == "127.0.0.1", url.port == entry.tunnel.port
        else { return false }

        // Only the explicit browser handoff gets a short lease. iOS can expire it sooner.
        let task = app.beginBackgroundTask(withName: "Open local SSH service") { [weak self] in
            self?.expireBrowserAccess(id)
        }
        guard task != .invalid else { return false }
        browserTask = task
        browserTunnel = id
        browserTimeout = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(20)) } catch { return }
            self?.expireBrowserAccess(id)
        }
        let opened = await app.open(url)
        if !opened, browserTunnel == id { expireBrowserAccess(id) }
        return opened
    }

    private func expireBrowserAccess(_ id: UUID) {
        guard browserTunnel == id else { return }
        if locked || UIApplication.shared.applicationState == .background {
            stopTunnel(id, interrupted: true)
        } else {
            endBrowserAccess()
        }
    }

    func endBrowserAccess() {
        browserTimeout?.cancel()
        browserTimeout = nil
        browserTunnel = nil
        if browserTask != .invalid {
            UIApplication.shared.endBackgroundTask(browserTask)
            browserTask = .invalid
        }
    }
}
