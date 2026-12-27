import OwnShellKit
import OwnShellSSH
import SwiftUI

extension HostConnection {
    static func withConnection<T>(to host: TeamProtocol.Item, items: [TeamProtocol.Item],
                                  perform: (SSHConnection) async throws -> T) async throws -> T {
        guard host.kind == "host", !host.filesOnly, items.contains(host) else { throw CancellationError() }
        try Task.checkCancellation()
        let connection = try await open(host, items: items)
        defer { Task { await connection.close() } }
        return try await withTaskCancellationHandler {
            try Task.checkCancellation()
            return try await perform(connection)
        } onCancel: { Task { await connection.close() } }
    }
}

/// One explicit request per presentation. Dismissing the picker cancels the SSH session.
struct ServerPicker<Row>: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let host: TeamProtocol.Item
    let title: LocalizedStringResource
    let icon: String
    let load: (SSHConnection) async throws -> [Row]
    let name: (Row) -> String
    var detail: (Row) -> String = { _ in "" }
    let select: (Row) -> Void
    @State private var rows: [Row]?
    @State private var error: Error?
    @State private var search = ""
    @State private var attempt = 0

    var body: some View {
        NavigationStack {
            Group {
                if let error {
                    if error is HostKeyProblem || error is TerminalProblem || error is SSHFailure {
                        ConnectionErrorView(error: error, item: host, retry: refresh)
                    } else {
                        ContentUnavailableView {
                            Label("server.listFailed", systemImage: "exclamationmark.triangle")
                        } description: {
                            Text(message(error))
                        } actions: {
                            Button("server.retry", action: refresh).buttonStyle(ShellAction(primary: false))
                        }
                    }
                } else if let rows {
                    let filtered = rows.filter { search.isEmpty || name($0).localizedCaseInsensitiveContains(search) || detail($0).localizedCaseInsensitiveContains(search) }
                    List {
                        if filtered.isEmpty { Text("db.empty").foregroundStyle(Shell.muted) }
                        ForEach(filtered.indices, id: \.self) { i in
                            let row = filtered[i]
                            Button {
                                guard !model.locked, model.items.contains(host) else { dismiss(); return }
                                select(row)
                                dismiss()
                            } label: {
                                HStack(spacing: 12) {
                                    Image(systemName: icon).foregroundStyle(Shell.accent).frame(width: 22)
                                    VStack(alignment: .leading, spacing: 4) {
                                        Text(verbatim: name(row)).foregroundStyle(Shell.text).font(.body.weight(.medium))
                                        if !detail(row).isEmpty {
                                            Text(verbatim: detail(row)).font(.caption.monospaced()).foregroundStyle(Shell.muted)
                                        }
                                    }
                                    Spacer()
                                    Image(systemName: "chevron.right").font(.caption).foregroundStyle(Shell.muted)
                                }.frame(minHeight: 44).contentShape(Rectangle())
                            }
                        }.listRowBackground(Shell.panel)
                    }.scrollContentBackground(.hidden).searchable(text: $search)
                } else {
                    ProgressView().tint(Shell.accent)
                }
            }
            .shellPage().shellTitle(String(localized: title), subtitle: host.title)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("common.cancel") { dismiss() } }
                if rows != nil {
                    ToolbarItem(placement: .primaryAction) { Button("server.retry", systemImage: "arrow.clockwise", action: refresh) }
                }
            }
            .task(id: attempt) {
                guard !model.locked, model.items.contains(host) else { dismiss(); return }
                do {
                    let result = try await HostConnection.withConnection(to: host, items: model.items, perform: load)
                    try Task.checkCancellation()
                    rows = result
                } catch { if !Task.isCancelled { self.error = error } }
            }
            .onChange(of: model.items.contains(host)) { if !model.items.contains(host) { dismiss() } }
        }.tint(Shell.accent)
    }

    private func refresh() { error = nil; rows = nil; attempt += 1 }

    private func message(_ error: Error) -> LocalizedStringResource {
        if let db = error as? DatabaseCLI.Failure { return db.message }
        if error is DockerFailure { return "server.dockerUnavailable" }
        return "server.listHint"
    }
}

struct ServicePicker: View {
    let host: TeamProtocol.Item
    var localOnly = false
    let select: (ServerService) -> Void

    var body: some View {
        ServerPicker(host: host, title: "services.title", icon: "network", load: { connection in
            try await ServerService.list(on: connection).filter { !localOnly || $0.loopback }
        }, name: { service in
            service.container ?? String(localized: "services.hostPort \(service.port)")
        }, detail: { service in
            let address = service.host == "::1" ? "[::1]" : service.host
            return "\(address):\(service.port)" + (service.containerPort.map { " → \($0)/tcp" } ?? "")
        }, select: select)
    }
}
