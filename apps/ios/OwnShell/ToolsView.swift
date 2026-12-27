import SwiftUI

enum WorkspaceTool: String, CaseIterable {
    case database, api, s3, alerts

    var title: LocalizedStringResource {
        switch self {
        case .database: "tools.database"
        case .api: "tools.api"
        case .s3: "tools.s3"
        case .alerts: "tools.alerts"
        }
    }

    var symbol: String {
        switch self {
        case .database: "cylinder"
        case .api: "globe"
        case .s3: "externaldrive.connected.to.line.below"
        case .alerts: "bell.badge"
        }
    }

    var hint: LocalizedStringResource {
        switch self {
        case .database: "tools.databaseHint"
        case .api: "tools.apiHint"
        case .s3: "tools.s3Hint"
        case .alerts: "tools.alertsHint"
        }
    }
}

struct ToolsView: View {
    let show: (WorkspaceRoute) -> Void

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                ShellHeader(title: "tools.title") { EmptyView() }
                ForEach(WorkspaceTool.allCases, id: \.self) { tool in
                    Button { show(.tool(tool)) } label: {
                        HStack(spacing: 15) {
                            Image(systemName: tool.symbol).shellIcon()
                            VStack(alignment: .leading, spacing: 5) {
                                Text(tool.title).font(.headline)
                                Text(tool.hint).font(.footnote).foregroundStyle(Shell.muted)
                            }
                            Spacer()
                            Image(systemName: "chevron.right").font(.caption).foregroundStyle(Shell.muted)
                        }.padding(.vertical, 12).shellRow(height: 86)
                    }.buttonStyle(.plain).accessibilityIdentifier("open-" + tool.rawValue)
                }
            }.padding(.horizontal, 21)
        }
    }
}
