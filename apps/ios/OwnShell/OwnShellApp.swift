import OwnShellKit
import SwiftUI

@main
struct OwnShellApp: App {
    @State private var model = AppModel()
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(model)
                .onOpenURL { url in
                    // ownshell-team://… from a link or the camera app
                    if model.config == nil, let invite = Invite(url.absoluteString) { model.pendingInvite = invite }
                }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .background { model.lock() }
        }
    }
}

struct RootView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        Group {
            if model.locked {
                LockView()
            } else if let cfg = model.config {
                switch cfg.status {
                case .pending: PendingView(config: cfg)
                case .member: VaultView()
                case .removed: RemovedView()
                }
            } else {
                WelcomeView()
            }
        }
        .animation(.default, value: model.locked)
    }
}

/// Covers the team's secrets until Face ID or the device code confirms the person.
struct LockView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        VStack(spacing: 20) {
            Image(systemName: "lock.shield").font(.system(size: 56)).foregroundStyle(.tint)
            Text("lock.title").font(.title2.bold())
            Button("lock.unlock") { Task { await model.unlock() } }.buttonStyle(.borderedProminent)
        }
        .task { await model.unlock() }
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
            Button("removed.done") { model.leave() }.buttonStyle(.borderedProminent)
        }
    }
}
