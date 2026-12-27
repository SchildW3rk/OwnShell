import OwnShellKit
import OwnShellSSH
import SwiftUI

struct ServerDashboard: View {
    @Environment(AppModel.self) private var model
    @Environment(\.scenePhase) private var phase
    let item: TeamProtocol.Item
    @State private var history: [ServerSnapshot] = []
    @State private var attempt = 0
    @State private var error: Error?
    @State private var reviewKey = false
    @State private var connecting = false
    @State private var expanded = false

    private var current: ServerSnapshot? { history.last }

    var body: some View {
        VStack(spacing: 12) {
            HStack(spacing: 7) {
                Circle().fill(current != nil ? Shell.success : Shell.muted).frame(width: 7, height: 7)
                if let current {
                    Text("docker.live").foregroundStyle(Shell.success)
                    if let uptime = current.uptime {
                        Text(verbatim: "·").foregroundStyle(Shell.muted)
                        Text("server.uptime")
                        Text(verbatim: Duration.seconds(uptime).formatted(.units(allowed: [.days, .hours, .minutes], width: .narrow, maximumUnitCount: 2)))
                    }
                    Spacer()
                    if let load = current.load {
                        Text("server.load")
                        Text(load, format: .number.precision(.fractionLength(2))).monospacedDigit()
                    }
                } else if connecting {
                    Text("terminal.connecting")
                    Spacer()
                } else if let problem = error as? HostKeyProblem {
                    switch problem {
                    case .unknown: Text("terminal.hostKeyUnknown")
                    case .changed: Text("terminal.hostKeyChanged").foregroundStyle(Shell.warning)
                    }
                    Spacer()
                    Button("server.review") { reviewKey = true }
                        .foregroundStyle(Shell.accent).frame(minHeight: 44).accessibilityIdentifier("serverConnect")
                } else {
                    Text(error == nil ? "server.title" : "server.offline")
                    Spacer()
                    Button("server.connect") { attempt += 1 }
                        .foregroundStyle(Shell.accent).frame(minHeight: 44).accessibilityIdentifier("serverConnect")
                }
            }.font(.caption.weight(.medium))
            if connecting || current != nil {
                HStack(spacing: 14) {
                    meter("server.cpu", \.cpu)
                    meter("server.ram", \.ram)
                    meter("server.disk", \.disk)
                }
                Divider().overlay(Shell.line)
                HStack {
                    if let up = current?.running, let down = current?.inactive {
                        Label("Docker", systemImage: "shippingbox")
                        Text(verbatim: "↑ \(up)").foregroundStyle(Shell.success)
                        Text(verbatim: "↓ \(down)").foregroundStyle(Shell.muted)
                    }
                    Spacer()
                    Button {
                        expanded.toggle()
                    } label: {
                        Label("server.processes", systemImage: expanded ? "chevron.up" : "chevron.down")
                            .frame(minHeight: 36)
                    }.foregroundStyle(Shell.accent).disabled(connecting).accessibilityIdentifier("serverProcesses")
                }.font(.footnote.weight(.medium))
                if expanded {
                    if let rows = current?.processes, !rows.isEmpty {
                        Grid(alignment: .leading, horizontalSpacing: 12, verticalSpacing: 8) {
                            GridRow { Text("server.name"); Text("server.cpu"); Text("server.ram") }.foregroundStyle(Shell.muted)
                            ForEach(rows) { row in
                                GridRow {
                                    Text(verbatim: row.name).lineLimit(1).frame(maxWidth: .infinity, alignment: .leading)
                                    Text(verbatim: percentage(row.cpu))
                                    Text(verbatim: percentage(row.memory))
                                }
                            }
                        }.font(.caption.monospaced())
                    } else {
                        Text("server.noProcesses").font(.footnote).foregroundStyle(Shell.muted)
                    }
                }
            }
        }
        .padding(.horizontal, 15).padding(.vertical, current == nil && !connecting ? 6 : 14)
        .background(Shell.panel, in: .rect(cornerRadius: 14))
        .overlay(RoundedRectangle(cornerRadius: 14).stroke(Shell.line))
        .sheet(isPresented: $reviewKey) {
            ConnectionErrorView(error: error, item: item, retry: { reviewKey = false; attempt += 1 })
                .presentationDetents([.medium, .large])
        }
        // Face ID temporarily makes the scene inactive during a device-key login.
        .task(id: phase == .background ? nil : attempt) {
            guard phase != .background, !item.filesOnly, !model.locked, model.items.contains(item) else { return }
            guard attempt > 0 || HostKeys.get(HostKeys.id(item)) != nil else { return }
            await monitor()
        }
    }

    private func percentage(_ value: Double?) -> String {
        guard let value else { return "—" }
        return value.formatted(.number.precision(.fractionLength(0...1))) + "%"
    }

    private func meter(_ label: LocalizedStringKey, _ key: KeyPath<ServerSnapshot, Double?>) -> some View {
        let value = current?[keyPath: key]
        let color = (value ?? 0) >= 90 ? Shell.danger : Shell.accent
        let points = history.compactMap { $0[keyPath: key] }
        return VStack(alignment: .leading, spacing: 5) {
            Text(label).font(.caption.monospaced()).foregroundStyle(Shell.muted)
            Text(verbatim: percentage(value)).font(.title3.weight(.semibold).monospacedDigit()).minimumScaleFactor(0.65).lineLimit(1)
            Canvas { context, size in
                let plot = CGRect(origin: .zero, size: size).insetBy(dx: 2.5, dy: 2.5)
                for row in 0...2 {
                    let y = plot.minY + CGFloat(row) * plot.height / 2
                    var grid = Path()
                    grid.move(to: CGPoint(x: 0, y: y))
                    grid.addLine(to: CGPoint(x: size.width, y: y))
                    context.stroke(grid, with: .color(Shell.line), lineWidth: 0.6)
                }
                var trace = Path()
                for (i, sample) in points.enumerated() {
                    let x = points.count == 1 ? plot.maxX : plot.minX + plot.width * CGFloat(i) / CGFloat(points.count - 1)
                    let y = plot.maxY - plot.height * min(100, max(0, sample)) / 100
                    let point = CGPoint(x: x, y: y)
                    if i == 0 { trace.move(to: point) } else { trace.addLine(to: point) }
                    if i == points.count - 1 {
                        context.fill(Path(ellipseIn: CGRect(x: x-2.5, y: y-2.5, width: 5, height: 5)), with: .color(color))
                    }
                }
                context.stroke(trace, with: .color(color), lineWidth: 1.6)
                if points.count > 1 {
                    trace.addLine(to: CGPoint(x: plot.maxX, y: plot.maxY))
                    trace.addLine(to: CGPoint(x: plot.minX, y: plot.maxY))
                    trace.closeSubpath()
                    context.fill(trace, with: .color(color.opacity(0.13)))
                }
            }.frame(height: 27)
        }.frame(maxWidth: .infinity, alignment: .leading).accessibilityElement(children: .combine)
    }

    private func monitor() async {
        connecting = true
        error = nil
        history = []
        do {
            let connection = try await HostConnection.open(item, items: model.items)
            do {
                try await withTaskCancellationHandler {
                    while true {
                        try Task.checkCancellation()
                        let sample = try await ServerSnapshot.read(on: connection, previous: current)
                        try Task.checkCancellation()
                        history.append(sample)
                        if history.count > 30 { history.removeFirst() }
                        connecting = false
                        try await Task.sleep(for: .seconds(history.count == 1 ? 1 : 4))
                    }
                } onCancel: { Task { await connection.close() } }
            } catch {
                if !Task.isCancelled { await connection.close() }
                throw error
            }
        } catch {
            guard !Task.isCancelled else { return }
            connecting = false
            history = []
            self.error = error
            if error is HostKeyProblem && attempt > 0 { reviewKey = true }
        }
    }
}
