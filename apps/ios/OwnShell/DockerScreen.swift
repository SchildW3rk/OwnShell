import OwnShellKit
import OwnShellSSH
import SwiftUI

struct DockerScreen: View {
    private struct Pending: Identifiable {
        let container: Container
        let action: Docker.Action
        var id: String { container.id }
    }

    @Environment(AppModel.self) private var model
    @Environment(\.scenePhase) private var phase
    let item: TeamProtocol.Item
    var initialLog = ""
    @State private var missingLog = false
    @State private var open = OpenConnection<SSHConnection> { await $0.close() }
    @State private var containers: [Container]?
    @State private var error: Error?
    @State private var busy: String?
    @State private var pending: Pending?
    @State private var selected: [Container]?
    @State private var shell: Container?
    @State private var details: Container?
    @State private var choosingLogs = false
    @State private var metrics: [String: Docker.Metrics] = [:]
    @State private var metricsFailed = false
    @State private var search = ""

    var body: some View {
        Group {
            if let containers, let connection = open.value {
                let matches = containers.filter { search.isEmpty || $0.name.localizedCaseInsensitiveContains(search) || $0.image.localizedCaseInsensitiveContains(search) || $0.project.localizedCaseInsensitiveContains(search) }
                let projects = Dictionary(grouping: matches, by: \.project)
                let standalone = projects[""] ?? []
                VStack(spacing: 0) {
                    ShellSearch(title: "docker.search", text: $search).padding(.horizontal, 21).padding(.top, 14)
                    if error != nil { Text("docker.failed").foregroundStyle(Shell.danger).padding(.top, 12) }
                    if missingLog { Text("alerts.missing").font(.footnote).foregroundStyle(Shell.warning) }
                    if metricsFailed { Text("docker.noMetrics").font(.footnote).foregroundStyle(Shell.muted).padding(.top, 8) }
                    List {
                        ForEach(projects.keys.filter { !$0.isEmpty }.sorted(), id: \.self) { project in
                            group(project, projects[project] ?? [], compose: true)
                        }
                        group(String(localized: "docker.active"), standalone.filter(\.running))
                        group(String(localized: "docker.inactive"), standalone.filter { !$0.running })
                    }
                    .listStyle(.plain).scrollContentBackground(.hidden).scrollDismissesKeyboard(.interactively)
                    .overlay {
                        if containers.isEmpty { Text("docker.none").foregroundStyle(Shell.muted) }
                        else if matches.isEmpty { ContentUnavailableView.search(text: search) }
                    }
                    .refreshable { await load() }
                }
                .navigationDestination(item: $selected) { sources in
                    ContainerLogs(containers: sources, host: item.title, connection: connection)
                }
                .navigationDestination(item: $shell) { container in
                    TerminalScreen(item: item, container: container)
                }
                .sheet(item: $details) { container in
                    ContainerDetails(container: containers.first { $0.id == container.id } ?? container, metrics: metrics[container.id])
                }
                .sheet(isPresented: $choosingLogs) {
                    LogPicker(containers: containers) { selected = $0 }
                }
                .task(id: phase == .active && busy == nil) {
                    guard phase == .active, busy == nil else { return }
                    await refreshMetrics(connection)
                }
            } else if error != nil {
                ConnectionErrorView(error: error, item: item, retry: { Task { await connect() } })
            } else {
                ProgressView("terminal.connecting")
            }
        }
        .shellPage().shellTitle(String(localized: "docker.title"), subtitle: item.title)
        .toolbar {
            if let containers {
                if containers.count > 1 {
                    Button("docker.combine", systemImage: "square.stack.3d.up") { choosingLogs = true }
                        .accessibilityIdentifier("combineLogs")
                }
                Button("docker.refresh", systemImage: "arrow.clockwise") { Task { await load() } }.disabled(busy != nil)
            }
        }
        .sheet(item: $pending) { request in
            let stop = request.action == .stop
            ActionSheetView(title: stop ? "docker.stopTitle" : "docker.restartTitle", icon: stop ? "stop.circle" : "arrow.clockwise",
                            confirm: stop ? "docker.stop" : "docker.restart", destructive: stop,
                            perform: { Task { await run(request.action, request.container) } }) {
                LabeledContent("field.hostname", value: item.title)
                Divider()
                LabeledContent("docker.container", value: request.container.name)
                Text(stop ? "docker.stopHint" : "docker.restartHint").font(.subheadline).foregroundStyle(Shell.muted)
            }
        }
        .task { if open.value == nil { await connect() } }
    }

    @ViewBuilder private func group(_ title: String, _ rows: [Container], compose: Bool = false) -> some View {
        if !rows.isEmpty {
            HStack(spacing: 7) {
                if compose { Image(systemName: "square.stack.3d.up").foregroundStyle(Shell.accent) }
                Text(verbatim: title + "  ·  \(rows.count)").lineLimit(2)
                Spacer()
                if compose, rows.count > 1 {
                    Button("docker.logs", systemImage: "text.alignleft") { selected = rows }
                        .buttonStyle(.borderless).foregroundStyle(Shell.accent).frame(minHeight: 44)
                }
            }
            .font(.caption.weight(.semibold)).foregroundStyle(Shell.muted).padding(.top, 10)
            .listRowBackground(Shell.canvas).listRowSeparator(.hidden)
            ForEach(rows) { container in
                HStack(spacing: 12) {
                    Button { selected = [container] } label: {
                        HStack(spacing: 12) {
                            Image(systemName: "shippingbox").font(.title3).foregroundStyle(Shell.muted)
                            VStack(alignment: .leading, spacing: 5) {
                                Text(verbatim: container.name).font(.headline).lineLimit(2).truncationMode(.middle)
                                Text(verbatim: container.image).font(.caption.monospaced()).foregroundStyle(Shell.muted)
                                    .lineLimit(1).truncationMode(.middle)
                                HStack(spacing: 5) {
                                    Circle().frame(width: 7, height: 7)
                                    Text(verbatim: container.status.isEmpty ? container.state : container.status).font(.footnote)
                                }.foregroundStyle(metrics[container.id]?.health == "unhealthy" ? Shell.danger : container.running ? Shell.success : Shell.muted)
                                if container.running {
                                    let data = metrics[container.id]
                                    Text(verbatim: "CPU \(data?.cpu ?? "—")  ·  RAM \(data?.memory ?? "—")")
                                        .font(.caption.monospaced()).foregroundStyle(Shell.muted)
                                }
                            }
                        }
                        .frame(maxWidth: .infinity, minHeight: 55, alignment: .leading).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .contextMenu { actions(container) }
                    if busy == container.id {
                        ProgressView().frame(width: 44, height: 44)
                    } else {
                        Menu {
                            Button("docker.details", systemImage: "info.circle") { details = container }
                            if container.running {
                                Button("docker.shell", systemImage: "terminal") { shell = container }
                            }
                            Divider()
                            actions(container)
                        } label: {
                            Image(systemName: "ellipsis").font(.headline).frame(width: 44, height: 44)
                                .background(Shell.orange.opacity(0.09), in: .rect(cornerRadius: 10))
                        }
                        .buttonStyle(.borderless).tint(Shell.accent).disabled(busy != nil)
                        .accessibilityLabel(Text("detail.actions") + Text(verbatim: " · " + container.name))
                    }
                }
                .listRowBackground(Shell.canvas).listRowSeparatorTint(Shell.line)
                .swipeActions(edge: .trailing, allowsFullSwipe: false) { actions(container) }
            }
        }
    }

    private func refreshMetrics(_ connection: SSHConnection) async {
        var refreshList = false
        while !Task.isCancelled {
            do {
                if refreshList {
                    let updated = try await Docker.containers(connection.client)
                    try Task.checkCancellation()
                    containers = updated
                }
                guard let rows = containers else { return }
                let readings = try await Docker.metrics(rows, on: connection.client)
                try Task.checkCancellation()
                metrics = readings
                metricsFailed = !rows.isEmpty && readings.isEmpty
            } catch {
                guard !Task.isCancelled else { return }
                metrics = [:]
                metricsFailed = true
            }
            refreshList = true
            do { try await Task.sleep(for: .seconds(5)) } catch { return }
        }
    }

    @ViewBuilder private func actions(_ container: Container) -> some View {
        if container.running {
            // A destructive swipe tells SwiftUI to remove the row before the confirmation sheet.
            Button("docker.stop", systemImage: "stop.fill") {
                pending = Pending(container: container, action: .stop)
            }.tint(Shell.danger).disabled(busy != nil)
            Button("docker.restart", systemImage: "arrow.clockwise") {
                pending = Pending(container: container, action: .restart)
            }.tint(Shell.orange).disabled(busy != nil)
        } else {
            Button("docker.start", systemImage: "play.fill") { Task { await run(.start, container) } }
                .tint(Shell.success).disabled(busy != nil)
        }
    }

    private func connect() async {
        error = nil
        do {
            open.value = try await HostConnection.open(item, items: model.items)
            await load()
            if !initialLog.isEmpty, let containers {
                if let row = containers.first(where: { $0.name == initialLog }) {
                    selected = [row]
                } else { missingLog = true }
            }
        } catch {
            self.error = error
        }
    }

    private func load() async {
        guard let connection = open.value else { return }
        do {
            containers = try await Docker.containers(connection.client)
            error = nil
        } catch {
            self.error = error
            containers = nil
        }
    }

    private func run(_ action: Docker.Action, _ container: Container) async {
        guard let connection = open.value, busy == nil else { return }
        busy = container.id
        defer { busy = nil }
        do {
            try await Docker.run(action, container, on: connection.client)
            await load()
        } catch {
            self.error = error
        }
    }
}

struct ContainerLogs: View {
    enum Filter: CaseIterable {
        case all, warning, error

        var title: LocalizedStringResource {
            switch self {
            case .all: "logs.all"
            case .warning: "logs.warn"
            case .error: "logs.error"
            }
        }

        static func level(_ line: Substring) -> Filter {
            if line.contains(#/(?i)\b(error|fatal|panic)\b/#) { return .error }
            if line.contains(#/(?i)\bwarn(ing)?\b/#) { return .warning }
            // Only treat three-digit numbers as status codes in HTTP logs.
            if line.contains(#/(?i)\b(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|HTTP|status)\b/#) {
                if line.contains(#/\b5[0-9]{2}\b/#) { return .error }
                if line.contains(#/\b4[0-9]{2}\b/#) { return .warning }
            }
            return .all
        }
    }

    let containers: [Container]
    let host: String
    let connection: SSHConnection
    @State private var logs = ""
    @State private var live = true
    @State private var following = true
    @State private var failed = false
    @State private var unavailable: [String] = []
    @State private var filter = Filter.all
    @State private var searching = false
    @State private var search = ""
    private static let maxCharacters = 200_000

    var body: some View {
        VStack(spacing: 12) {
            HStack {
                HStack(spacing: 6) {
                    Circle().frame(width: 8, height: 8)
                    if failed { Text("logs.disconnected") }
                    else if !live { Text("logs.paused") }
                    else if logs.isEmpty { Text("logs.waiting") }
                    else { Text("docker.live") }
                }.foregroundStyle(live && !logs.isEmpty ? Shell.success : Shell.muted)
                Spacer()
                Button("logs.search", systemImage: "magnifyingglass") {
                    searching.toggle()
                    if !searching { search = "" }
                }.foregroundStyle(Shell.muted).frame(minHeight: 44)
            }.font(.subheadline)
            if searching { ShellSearch(title: "logs.search", text: $search) }
            HStack(spacing: 0) {
                ForEach(Filter.allCases, id: \.self) { option in
                    Button { filter = option } label: {
                        Text(option.title).font(.subheadline.weight(.medium))
                            .frame(maxWidth: .infinity, minHeight: 44)
                            .foregroundStyle(filter == option ? Shell.text : Shell.muted)
                            .overlay(alignment: .bottom) {
                                Rectangle().fill(filter == option ? Shell.accent : Shell.line).frame(height: filter == option ? 2 : 1)
                            }
                    }.accessibilityAddTraits(filter == option ? .isSelected : [])
                }
            }
            output
            if failed { Text("docker.logsFailed").font(.footnote).foregroundStyle(Shell.danger) }
            if !unavailable.isEmpty {
                Text("docker.partial \(unavailable.joined(separator: ", "))").font(.footnote).foregroundStyle(Shell.warning)
            }
        }
        .padding(.horizontal, 18)
        .shellPage().shellTitle(containers.count == 1 ? containers[0].name : String(localized: "docker.combine"), subtitle: host + " · Docker")
        .toolbar {
            Button {
                following = true
                live.toggle()
            } label: {
                Label(live ? "logs.pause" : "docker.live", systemImage: live ? "pause.fill" : "play.fill")
            }.accessibilityIdentifier("liveToggle")
        }
        .task(id: live) {
            guard live else { return }
            logs = ""
            failed = false
            unavailable = []
            await withTaskGroup(of: Void.self) { group in
                for container in containers {
                    group.addTask { await follow(container) }
                }
            }
            if !Task.isCancelled { live = false }
        }
    }

    @MainActor private func follow(_ container: Container) async {
        var partial = ""
        let prefix = "[\(container.name)] "
        do {
            try await Docker.followLogs(container, on: connection.client) { piece in
                guard live, !Task.isCancelled else { return }
                if containers.count == 1 {
                    append(piece)
                    return
                }
                // SSH packets can end halfway through a line. Keep each source's tail separate.
                partial.append(piece)
                if let newline = partial.lastIndex(where: \.isNewline) {
                    let lines = partial[...newline].split(whereSeparator: \.isNewline).map { prefix + $0 + "\n" }
                    append(lines.joined())
                    partial.removeSubrange(...newline)
                }
                if partial.utf8.count > 16_384 {
                    append(prefix + partial + "\n")
                    partial = ""
                }
            }
        } catch {
            guard !Task.isCancelled else { return }
            if containers.count == 1 { failed = true } else { unavailable.append(container.name) }
        }
        if !Task.isCancelled && !partial.isEmpty { append(prefix + partial + "\n") }
    }

    private func append(_ piece: String) {
        logs.append(piece)
        if logs.utf8.count > Self.maxCharacters { logs = String(logs.suffix(Self.maxCharacters)) }
    }

    private var output: some View {
        ScrollViewReader { proxy in
            let text = formattedLogs()
            ScrollView {
                Text(text)
                    .font(.system(.footnote, design: .monospaced)).lineSpacing(6)
                    .textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityIdentifier("logText")
                Color.clear.frame(height: 1).id("end")
            }
            .scrollDismissesKeyboard(.interactively)
            .overlay {
                if logs.isEmpty && !failed {
                    Text(live ? "logs.waitingHint" : "logs.noOutput")
                        .foregroundStyle(Shell.muted).multilineTextAlignment(.center)
                } else if !logs.isEmpty && text.characters.isEmpty {
                    Text("logs.empty").foregroundStyle(Shell.muted)
                }
            }
            .simultaneousGesture(DragGesture(minimumDistance: 12).onChanged {
                if $0.translation.height > 0 { following = false }
            })
            .onChange(of: logs) { if live && following { proxy.scrollTo("end", anchor: .bottom) } }
            .safeAreaInset(edge: .bottom) {
                if live && !following {
                    Button("logs.resume", systemImage: "arrow.down") {
                        following = true
                        proxy.scrollTo("end", anchor: .bottom)
                    }.buttonStyle(ShellAction(primary: false))
                }
            }
        }
    }

    private func formattedLogs() -> AttributedString {
        var result = AttributedString()
        guard !logs.isEmpty else { return result }
        for line in logs.split(separator: "\n", omittingEmptySubsequences: false) {
            guard search.isEmpty || line.localizedCaseInsensitiveContains(search) else { continue }
            let body = containers.count > 1 ? line.drop(while: { $0 != "]" }).dropFirst() : line
            let level = Filter.level(body)
            guard filter == .all || filter == level else { continue }
            var piece = AttributedString(String(line) + "\n")
            if level != .all {
                let color = level == .warning ? Shell.warning : Shell.danger
                piece.foregroundColor = color
                piece.backgroundColor = color.opacity(0.1)
            } else if containers.count > 1, let end = piece.characters.firstIndex(of: "]") {
                piece[...end].foregroundColor = Shell.accent
            }
            result.append(piece)
        }
        return result
    }
}
