import OwnShellSSH
import SwiftUI

struct ContainerDetails: View {
    @Environment(\.dismiss) private var dismiss
    let container: Container
    let metrics: Docker.Metrics?

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    Text(verbatim: container.name).font(.title2.bold())
                    Text(verbatim: container.image).font(.footnote.monospaced()).foregroundStyle(Shell.muted).padding(.top, 6)
                    if !container.project.isEmpty { row("docker.project", container.project) }
                    row("docker.state", container.status)
                    row("docker.health", health)
                    row("docker.restarts", metrics?.restarts.map(String.init))
                    if container.running {
                        row("server.cpu", metrics?.cpu)
                        row("server.ram", metrics?.memory)
                    }
                    Text("docker.ports").shellSection()
                    if container.ports.isEmpty {
                        Text("docker.noPorts").font(.footnote).foregroundStyle(Shell.muted)
                    } else {
                        Text(verbatim: container.ports.replacingOccurrences(of: ", ", with: "\n"))
                            .font(.footnote.monospaced()).textSelection(.enabled).lineSpacing(6)
                    }
                }.padding(21).frame(maxWidth: .infinity, alignment: .leading)
            }
            .shellPage().navigationTitle("docker.details")
            .toolbar { Button("quick.close", systemImage: "xmark") { dismiss() } }
        }
        .presentationDetents([.large])
    }

    private var health: String? {
        switch metrics?.health {
        case "healthy": String(localized: "docker.healthy")
        case "unhealthy": String(localized: "docker.unhealthy")
        case "starting": String(localized: "docker.starting")
        case "-": String(localized: "docker.noHealth")
        default: nil
        }
    }

    private func row(_ title: LocalizedStringKey, _ value: String?) -> some View {
        LabeledContent(title) { Text(verbatim: value ?? "—").multilineTextAlignment(.trailing).foregroundStyle(Shell.muted) }
            .shellRow(height: 50)
    }
}

struct LogPicker: View {
    @Environment(\.dismiss) private var dismiss
    let containers: [Container]
    let show: ([Container]) -> Void
    @State private var selected: Set<String> = []
    @State private var search = ""

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                ShellSearch(title: "docker.search", text: $search).padding(.horizontal, 21).padding(.vertical, 12)
                List(containers.filter { search.isEmpty || $0.name.localizedCaseInsensitiveContains(search) || $0.project.localizedCaseInsensitiveContains(search) }) { row in
                    Button {
                        if !selected.insert(row.id).inserted { selected.remove(row.id) }
                    } label: {
                        HStack(spacing: 12) {
                            Image(systemName: selected.contains(row.id) ? "checkmark.circle.fill" : "circle")
                                .foregroundStyle(selected.contains(row.id) ? Shell.accent : Shell.muted)
                            VStack(alignment: .leading, spacing: 4) {
                                Text(verbatim: row.name).foregroundStyle(Shell.text)
                                Text(verbatim: row.project.isEmpty ? row.image : row.project).font(.caption.monospaced()).foregroundStyle(Shell.muted)
                            }
                        }.frame(minHeight: 48)
                    }.accessibilityLabel(Text(verbatim: row.name))
                    .accessibilityValue(Text(verbatim: row.project.isEmpty ? row.image : row.project))
                    .accessibilityAddTraits(selected.contains(row.id) ? .isSelected : [])
                    .listRowBackground(Shell.canvas).listRowSeparatorTint(Shell.line)
                }.listStyle(.plain).scrollContentBackground(.hidden)
                Button {
                    dismiss()
                    show(containers.filter { selected.contains($0.id) })
                } label: {
                    HStack { Text("docker.showLogs"); Text(verbatim: "· \(selected.count)") }
                }.disabled(selected.count < 2).buttonStyle(ShellAction()).padding(18).accessibilityIdentifier("showLogs")
            }
            .shellPage().navigationTitle("docker.combine")
            .toolbar { Button("common.cancel") { dismiss() } }
        }
    }
}
