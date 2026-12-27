import SwiftUI
import UserNotifications
import OwnShellKit

struct AlertProfile: Codable, Equatable {
    static let record = LocalRecord<AlertProfile>("server-alerts")
    var id = UUID()
    var endpoint = ""
    var secret = ""
    var host = ""
    var container = ""

    func request(_ token: String?) throws -> URLRequest {
        let url = try HTTPClient.endpoint(endpoint)
        guard url.query == nil, secret.wholeMatch(of: #/[a-zA-Z0-9_-]{32,128}/#) != nil else { throw HTTPClient.Failure.invalid }
        var request = URLRequest(url: url.appending(path: "v1/device"))
        request.httpMethod = token == nil ? "DELETE" : "PUT"
        request.setValue("Bearer " + secret, forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        var data = ["id": id.uuidString]
        data["token"] = token
        request.httpBody = try JSONEncoder().encode(data)
        return request
    }
}

@MainActor
final class Notifications: NSObject, UIApplicationDelegate, ObservableObject, UNUserNotificationCenterDelegate {
    @Published var opened = false
    @Published private(set) var busy = false
    @Published private(set) var problem: LocalizedStringResource?
    @Published private(set) var registered = false
    private var waiting: Task<Void, Never>?

    func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        return true
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        if response.notification.request.content.userInfo["ownshell"] as? String == "health" {
            await MainActor.run { opened = true }
        }
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        [.banner, .sound]
    }

    func register() async {
        guard !busy, AlertProfile.record.exists else { return }
        busy = true
        registered = false
        problem = nil
        let settings = await UNUserNotificationCenter.current().notificationSettings()
        guard settings.authorizationStatus == .authorized || settings.authorizationStatus == .provisional else {
            problem = "alerts.denied"
            busy = false
            return
        }
        waiting = Task {
            do { try await Task.sleep(for: .seconds(20)) } catch { return }
            self.waiting = nil
            self.problem = "alerts.apns"
            self.busy = false
        }
        UIApplication.shared.registerForRemoteNotifications()
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        guard let waiting else { return }
        waiting.cancel()
        self.waiting = nil
        problem = "alerts.apns"
        busy = false
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        guard waiting != nil || !busy else { return }
        waiting?.cancel()
        waiting = nil
        guard AlertProfile.record.exists else { busy = false; return }
        let token = deviceToken.map { String(format: "%02x", $0) }.joined()
        Task { await update(token: token) }
    }

    func forget() throws {
        try AlertProfile.record.save(nil)
        UIApplication.shared.unregisterForRemoteNotifications()
        registered = false
        problem = nil
    }

    func update(token: String?) async {
        busy = true
        problem = nil
        defer { busy = false }
        do {
            guard let profile = try AlertProfile.record.load() else { return }
            let (_, response) = try await HTTPClient.send(profile.request(token), limit: 4096)
            guard response.statusCode == 204 else { problem = "alerts.failed"; return }
            if token == nil {
                try forget()
            }
            registered = token != nil
        } catch { problem = "alerts.failed" }
    }
}

struct ServerAlerts: View {
    @Environment(AppModel.self) private var model
    @EnvironmentObject private var notifications: Notifications
    @State private var draft = AlertProfile()
    @State private var enabled = false
    @State private var problem: LocalizedStringResource?
    @State private var pending = false
    @State private var confirming = false
    @State private var localOnly = false
    @State private var removalFailed = false
    @State private var loaded = false

    private var hosts: [TeamProtocol.Item] { model.items.filter { $0.kind == "host" && !$0.filesOnly } }

    var body: some View {
        Form {
            Section {
                Label(enabled && notifications.registered ? "alerts.active" : enabled ? "alerts.pending" : "alerts.off",
                      systemImage: enabled ? "bell" : "bell.slash")
                    .foregroundStyle(notifications.registered ? Shell.success : Shell.muted)
                TextField("alerts.endpoint", text: $draft.endpoint).keyboardType(.URL).disabled(enabled)
                if !enabled { SecureField("alerts.key", text: $draft.secret) }
            } header: { Text("alerts.service") } footer: { Text("alerts.hint") }
            .listRowBackground(Shell.panel)
            Section {
                Picker("field.hostname", selection: $draft.host) {
                    Text("alerts.none").tag("")
                    ForEach(hosts, id: \.key) { host in Text(verbatim: host.title).tag(host.key) }
                }.disabled(enabled)
                if !draft.host.isEmpty {
                    TextField("alerts.container", text: $draft.container).disabled(enabled)
                }
                if enabled, let host = hosts.first(where: { $0.key == draft.host }) {
                    NavigationLink {
                        DockerScreen(item: host, initialLog: draft.container)
                    } label: { Label("alerts.logs", systemImage: "text.alignleft") }
                }
            } header: { Text("alerts.destination") } footer: { Text("alerts.local") }
            .listRowBackground(Shell.panel)
            if let message = problem ?? notifications.problem {
                Text(message).foregroundStyle(Shell.warning).listRowBackground(Shell.panel)
            }
            if notifications.busy || pending {
                ProgressView().listRowBackground(Shell.panel)
            } else if enabled {
                Button("quick.retry") { Task { await notifications.register() } }.listRowBackground(Shell.panel)
                Button("alerts.disable", role: .destructive) { localOnly = false; confirming = true }.listRowBackground(Shell.panel)
                if removalFailed {
                    Button("alerts.forget", role: .destructive) { localOnly = true; confirming = true }.listRowBackground(Shell.panel)
                }
            } else {
                Button("alerts.enable") { Task { await enable() } }.disabled(!loaded || draft.endpoint.isEmpty || draft.secret.isEmpty)
                    .buttonStyle(ShellAction()).listRowBackground(Color.clear)
            }
        }
        .textInputAutocapitalization(.never).autocorrectionDisabled().shellForm().navigationTitle("tools.alerts")
        .onAppear {
            do {
                if let profile = try AlertProfile.record.load() { draft = profile; enabled = true }
                loaded = true
            } catch { problem = "record.error" }
        }
        .sheet(isPresented: $confirming) {
            ActionSheetView(title: localOnly ? "alerts.forget" : "alerts.disable", icon: "bell.slash",
                            confirm: localOnly ? "alerts.forget" : "alerts.disable", destructive: true, height: 310,
                            perform: { Task { await disable() } }) {
                Text(localOnly ? "alerts.forgetHint" : "alerts.removeHint")
            }
        }
    }

    private func disable() async {
        guard !notifications.busy else { return }
        problem = nil
        if localOnly {
            do { try notifications.forget() }
            catch { problem = "record.error"; return }
        } else {
            await notifications.update(token: nil)
        }
        removalFailed = AlertProfile.record.exists
        if !removalFailed {
            enabled = false
            draft = AlertProfile()
            model.updateLocalTools()
        }
    }

    private func enable() async {
        pending = true
        defer { pending = false }
        do {
            _ = try draft.request(nil)
            guard try await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) else {
                problem = "alerts.denied"; return
            }
            guard !model.locked else { return }
            try AlertProfile.record.save(draft)
            model.updateLocalTools()
            problem = nil
            enabled = true
            await notifications.register()
        } catch HTTPClient.Failure.invalid { problem = "alerts.invalid" }
        catch { problem = "alerts.failed" }
    }
}
