import OwnShellKit
import SwiftUI

@main
struct OwnShellApp: App {
    @UIApplicationDelegateAdaptor(Notifications.self) private var notifications
    @State private var model = AppModel()
    @State private var tips = SupportTips()
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(model)
                .environment(tips)
                .task { await tips.listen() }
                .environmentObject(notifications)
                .onReceive(NotificationCenter.default.publisher(for: UIApplication.protectedDataWillBecomeUnavailableNotification)) { _ in
                    model.lock()
                }
                .task(id: model.locked) {
                    if !model.locked && !notifications.registered { await notifications.register() }
                }
                .onReceive(notifications.$opened.receive(on: RunLoop.main)) { opened in
                    guard opened else { return }
                    notifications.opened = false
                    model.shortcut = "alerts"
                }
                .tint(Shell.accent)
                .foregroundStyle(Shell.text)
                .preferredColorScheme(model.appearance.scheme)
                .onOpenURL { url in
                    if url.scheme == "ownshell-tools", url.host == "open",
                       ["hosts", "tools", "database", "api", "s3"].contains(url.lastPathComponent) {
                        model.shortcut = url.lastPathComponent
                        return
                    }
                    // ownshell-team://… from a link or the camera app
                    if model.config == nil, let invite = Invite(url.absoluteString) { model.pendingInvite = invite }
                }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .background { model.lock(enteringBackground: true) }
        }
    }
}

struct RootView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        Group {
            if model.locked {
                LockView()
            } else {
                MainView()
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Shell.canvas.ignoresSafeArea())
    }
}

/// Covers the team's secrets until Face ID or the device code confirms the person.
struct LockView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.scenePhase) private var phase

    var body: some View {
        VStack(spacing: 20) {
            Image("Badge").resizable().frame(width: 100, height: 100).background(ShellGrid(centered: true).frame(width: 420, height: 288))
            Text("lock.title").font(.title2.bold())
            Button("lock.unlock") { Task { await model.unlock() } }.buttonStyle(ShellAction()).frame(maxWidth: 300)
        }
        .padding(24)
        .task(id: phase == .background) {
            if phase != .background && !model.manualLock { await model.unlock() }
        }
    }
}

struct RemovedView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        ContentUnavailableView {
            Label("removed.title", systemImage: "person.crop.circle.badge.xmark")
        } description: {
            Text("removed.message")
        } actions: {
            Button("removed.done") { model.leave() }.buttonStyle(ShellAction()).frame(maxWidth: 300)
        }.background(Shell.canvas.ignoresSafeArea())
    }
}
