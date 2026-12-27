import OwnShellKit
import SwiftUI

struct SettingsView: View {
    @Environment(AppModel.self) private var model
    @Binding var sheet: WorkspaceSheet?
    @Environment(\.locale) private var locale

    var body: some View {
        @Bindable var model = model
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                ShellHeader(title: "tab.settings") {
                    Button { model.lockManually() } label: { Image(systemName: "lock").shellIcon() }.accessibilityLabel("vault.lock")
                }
                Text("settings.appearance").shellSection()
                row("circle.lefthalf.filled", "settings.design") {
                    Picker("settings.design", selection: $model.appearance) {
                        Text("settings.dark").tag(Appearance.dark)
                        Text("settings.light").tag(Appearance.light)
                        Text("settings.system").tag(Appearance.system)
                    }.labelsHidden().tint(Shell.muted).accessibilityIdentifier("themeMode")
                }
                row("textformat.size", "settings.font") {
                    Picker("settings.font", selection: $model.terminalSize) {
                        ForEach(AppModel.terminalSizes, id: \.self) { size in Text(verbatim: "\(size) pt").tag(size) }
                    }.labelsHidden().tint(Shell.muted).accessibilityIdentifier("terminalFontSize")
                }
                Text("section.team").shellSection()
                TeamNotice()
                switch model.config?.status {
                case nil:
                    Button("main.joinTeam", systemImage: "person.2") { sheet = .join }.shellRow().accessibilityIdentifier("joinTeamRow")
                case .pending?:
                    Button("main.pending", systemImage: "hourglass") { sheet = .pending }.shellRow()
                case .removed?:
                    Button("main.removed", systemImage: "person.crop.circle.badge.xmark") { sheet = .removed }.shellRow()
                case .member?:
                    team
                }
                Text("settings.about").shellSection()
                Button { sheet = .support } label: {
                    row("heart", "support.title") {
                        Image(systemName: "chevron.right").font(.caption).foregroundStyle(Shell.muted)
                    }
                }.buttonStyle(.plain).accessibilityIdentifier("supportOwnShell")
                external("book", "settings.guide", locale.language.languageCode == "de" ? "https://ownshell.app/docs/de/" : "https://ownshell.app/docs/")
                external("globe", "brand.name", "https://zeile30.at/")
            }.padding(.horizontal, 21).padding(.bottom, 24)
        }
        .refreshable { await model.refresh() }
    }

    @ViewBuilder private var team: some View {
        HStack(spacing: 12) {
            Image(systemName: "person.2").foregroundStyle(Shell.accent).frame(width: 24)
            VStack(alignment: .leading, spacing: 4) {
                Text(verbatim: model.config?.teamName ?? "").font(.headline)
                if let date = model.lastSync {
                    Text("vault.lastSync \(date.formatted(date: .omitted, time: .shortened))").font(.footnote).foregroundStyle(Shell.muted)
                }
            }
            Spacer()
            Button { Task { await model.refresh() } } label: { Image(systemName: "arrow.clockwise") }
                .accessibilityLabel("team.refresh").frame(minWidth: 44, minHeight: 44)
        }.shellRow(height: 76)
        if let permission = model.snapshot?.permission {
            row("lock.shield", "team.permission") {
                Text(LocalizedStringResource(stringLiteral: "permission.\(permission)")).foregroundStyle(Shell.muted)
            }
        }
        Button("vault.leave", systemImage: "rectangle.portrait.and.arrow.right", role: .destructive) { sheet = .leave }
            .foregroundStyle(Shell.danger).shellRow()
    }

    private func row(_ icon: String, _ title: LocalizedStringResource, @ViewBuilder trailing: () -> some View) -> some View {
        HStack(spacing: 12) {
            Image(systemName: icon).foregroundStyle(Shell.accent).frame(width: 24)
            Text(title).font(.body.weight(.medium))
            Spacer(minLength: 0)
            trailing()
        }.shellRow()
    }

    @ViewBuilder private func external(_ icon: String, _ title: LocalizedStringResource, _ address: String) -> some View {
        if let url = URL(string: address) {
            Link(destination: url) {
                row(icon, title) {
                    if icon == "globe" { Text(verbatim: url.host() ?? "").font(.subheadline.monospaced()).foregroundStyle(Shell.muted) }
                    Image(systemName: "arrow.up.right").font(.caption).foregroundStyle(Shell.muted)
                }
            }.buttonStyle(.plain)
        }
    }
}
