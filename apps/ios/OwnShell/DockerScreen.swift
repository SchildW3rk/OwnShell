import OwnShellKit
import OwnShellSSH
import SwiftUI

/// Containers on a team host: state, start/stop/restart and logs.
struct DockerScreen: View {
    @Environment(AppModel.self) private var model
    let item: TeamProtocol.Item
    @State private var open = OpenConnection<SSHConnection> { try? await $0.client.close() }
    private var connection: SSHConnection? { open.value }
    @State private var containers: [Container]?
    @State private var error: Error?
    @State private var busy: String?
    @State private var pendingStop: Container?

    var body: some View {
        Group {
            if let containers {
                List {
                    if containers.isEmpty { Text("docker.none").foregroundStyle(.secondary) }
                    ForEach(containers) { container in
                        NavigationLink {
                            if let connection { ContainerLogs(container: container, connection: connection) }
                        } label: { row(container) }
                            .swipeActions(edge: .trailing) {
                                if container.running {
                                    Button("docker.stop", role: .destructive) { pendingStop = container }
                                    Button("docker.restart") { Task { await run(.restart, container) } }.tint(.orange)
                                } else {
                                    Button("docker.start") { Task { await run(.start, container) } }.tint(.green)
                                }
                            }
                            .contextMenu {
                                if container.running {
                                    Button("docker.restart", systemImage: "arrow.clockwise") { Task { await run(.restart, container) } }
                                    Button("docker.stop", systemImage: "stop.fill", role: .destructive) { pendingStop = container }
                                } else {
                                    Button("docker.start", systemImage: "play.fill") { Task { await run(.start, container) } }
                                }
                            }
                    }
                }
                .refreshable { await load() }
            } else if error != nil {
                ConnectionErrorView(error: error, item: item, retry: { Task { await connect() } })
            } else {
                ProgressView("terminal.connecting")
            }
        }
        .navigationTitle("docker.title")
        .navigationBarTitleDisplayMode(.inline)
        .confirmationDialog("docker.stopTitle", isPresented: Binding(get: { pendingStop != nil }, set: { if !$0 { pendingStop = nil } }), titleVisibility: .visible, presenting: pendingStop) { container in
            Button("docker.stop", role: .destructive) { Task { await run(.stop, container) } }
        } message: { container in
            Text(container.name)
        }
        .task { if connection == nil { await connect() } }
    }

    private func row(_ container: Container) -> some View {
        HStack {
            Circle().fill(container.running ? .green : .secondary).frame(width: 10, height: 10)
                .accessibilityLabel(Text(container.running ? "docker.running" : "docker.stopped"))
            VStack(alignment: .leading) {
                Text(container.name)
                Text("\(container.image) · \(container.status)").font(.caption).foregroundStyle(.secondary)
            }
            Spacer()
            if busy == container.id { ProgressView() }
        }
    }

    private func connect() async {
        error = nil
        do {
            open.value = try await HostConnection.open(item, items: model.snapshot?.items ?? [])
            await load()
        } catch {
            self.error = error
        }
    }

    private func load() async {
        guard let connection else { return }
        do {
            containers = try await Docker.containers(connection.client)
        } catch {
            self.error = error
            containers = nil
        }
    }

    private func run(_ action: Docker.Action, _ container: Container) async {
        guard let connection else { return }
        busy = container.id
        defer { busy = nil }
        do {
            try await Docker.run(action, container, on: connection.client)
        } catch {
            self.error = error
        }
        await load()
    }
}

struct ContainerLogs: View {
    let container: Container
    let connection: SSHConnection
    @State private var logs: String?

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                Text(logs ?? "")
                    .font(.system(.caption, design: .monospaced))
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding()
                Color.clear.frame(height: 1).id("end")
            }
            .overlay { if logs == nil { ProgressView() } }
            .refreshable { await load() }
            .task {
                await load()
                proxy.scrollTo("end", anchor: .bottom)
            }
        }
        .navigationTitle(container.name)
        .navigationBarTitleDisplayMode(.inline)
    }

    private func load() async {
        logs = (try? await Docker.logs(container, on: connection.client)) ?? String(localized: "docker.logsFailed")
    }
}
