import SwiftUI
import WidgetKit

private struct Shortcuts: TimelineEntry {
    let date = Date()
}

private struct ShortcutProvider: TimelineProvider {
    func placeholder(in context: Context) -> Shortcuts { Shortcuts() }
    func getSnapshot(in context: Context, completion: @escaping (Shortcuts) -> Void) { completion(Shortcuts()) }
    func getTimeline(in context: Context, completion: @escaping (Timeline<Shortcuts>) -> Void) {
        completion(Timeline(entries: [Shortcuts()], policy: .never))
    }
}

private struct ShortcutPad: View {
    @Environment(\.widgetFamily) private var family
    private let orange = Color(red: 1, green: 0.35, blue: 0.16)

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 5) {
                Image(systemName: "chevron.right").foregroundStyle(orange)
                Text(verbatim: "OwnShell").font(.headline)
                Text(verbatim: "_").foregroundStyle(orange)
                Spacer(minLength: 0)
            }
            if family == .systemSmall {
                Spacer()
                Image(systemName: "wrench.and.screwdriver").font(.title2).foregroundStyle(orange)
                Text("tools").font(.subheadline.bold())
            } else {
                HStack(spacing: 7) {
                    shortcut("hosts", "server.rack", "hosts")
                    shortcut("db", "cylinder", "database")
                    shortcut("api", "globe", "api")
                    shortcut("s3", "cloud", "s3")
                }
            }
        }
        .foregroundStyle(.white)
        .widgetURL(URL(string: "ownshell-tools://open/tools"))
        .containerBackground(for: .widget) {
            ZStack {
                Color(white: 0.04)
                Canvas { context, size in
                    var grid = Path()
                    for x in stride(from: CGFloat(0), through: size.width, by: 24) {
                        grid.move(to: CGPoint(x: x, y: 0))
                        grid.addLine(to: CGPoint(x: x, y: size.height))
                    }
                    for y in stride(from: CGFloat(0), through: size.height, by: 24) {
                        grid.move(to: CGPoint(x: 0, y: y))
                        grid.addLine(to: CGPoint(x: size.width, y: y))
                    }
                    context.stroke(grid, with: .color(orange.opacity(0.13)), lineWidth: 0.6)
                    var trace = Path()
                    trace.move(to: CGPoint(x: size.width - 80, y: 48))
                    trace.addLine(to: CGPoint(x: size.width - 32, y: 48))
                    trace.addLine(to: CGPoint(x: size.width, y: 16))
                    context.stroke(trace, with: .color(orange), lineWidth: 1.3)
                }
            }
        }
    }

    @ViewBuilder private func shortcut(_ label: LocalizedStringKey, _ symbol: String, _ path: String) -> some View {
        if let url = URL(string: "ownshell-tools://open/" + path) {
            Link(destination: url) {
                VStack(spacing: 8) {
                    Image(systemName: symbol).font(.title3).foregroundStyle(orange)
                    Text(label).font(.caption.bold()).lineLimit(1).minimumScaleFactor(0.75)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(Color(white: 0.12), in: .rect(cornerRadius: 12))
            }
        }
    }
}

@main
struct OwnShellWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "OwnShellShortcuts", provider: ShortcutProvider()) { _ in ShortcutPad() }
            .configurationDisplayName("OwnShell")
            .description("description")
            .supportedFamilies([.systemSmall, .systemMedium])
    }
}
