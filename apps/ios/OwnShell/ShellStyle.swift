import SwiftUI

enum Shell {
    private static func color(_ light: Int, _ dark: Int) -> Color {
        Color(uiColor: UIColor { traits in
            let rgb = traits.userInterfaceStyle == .dark ? dark : light
            return UIColor(red: CGFloat(rgb >> 16) / 255, green: CGFloat(rgb >> 8 & 255) / 255,
                           blue: CGFloat(rgb & 255) / 255, alpha: 1)
        })
    }

    static let canvas = color(0xfaf9f6, 0x080808)
    static let panel = color(0xf1f0eb, 0x101010)
    static let control = color(0xe6e4df, 0x202020)
    static let line = color(0xd8d6cf, 0x2b2b2b)
    static let text = color(0x171715, 0xf6f5f2)
    static let muted = color(0x585754, 0xa6a5a3)
    static let accent = color(0xae3009, 0xff8059)
    static let orange = Color(red: 1, green: 89/255, blue: 41/255)
    static let danger = color(0xad2134, 0xff7785)
    static let success = color(0x147249, 0x33ce82)
    static let warning = color(0x965906, 0xf5b554)
    static let terminalText = color(0x171715, 0xf9f4ed)
}

struct ShellGrid: View {
    var centered = false

    var body: some View {
        Canvas { context, size in
            let mid = size.width / 2
            let step: CGFloat = 32
            var grid = Path()
            for x in stride(from: mid.truncatingRemainder(dividingBy: step), through: size.width, by: step) {
                grid.move(to: CGPoint(x: x, y: 0))
                grid.addLine(to: CGPoint(x: x, y: size.height))
                for y in stride(from: CGFloat.zero, to: size.height, by: step) {
                    context.fill(Path(ellipseIn: CGRect(x: x-1, y: y-1, width: 2, height: 2)), with: .color(Shell.orange.opacity(0.27)))
                }
            }
            for y in stride(from: CGFloat.zero, through: size.height, by: step) {
                grid.move(to: CGPoint(x: 0, y: y))
                grid.addLine(to: CGPoint(x: size.width, y: y))
            }
            context.stroke(grid, with: .color(Shell.text.opacity(0.075)), lineWidth: 0.55)

            func trace(_ points: [CGPoint]) {
                var path = Path()
                path.addLines(points)
                context.drawLayer { layer in
                    layer.addFilter(.blur(radius: 4))
                    layer.stroke(path, with: .color(Shell.orange.opacity(0.62)), lineWidth: 2)
                }
                context.stroke(path, with: .color(Shell.orange), lineWidth: 1.2)
                if let p = points.last {
                    context.fill(Path(ellipseIn: CGRect(x: p.x-2.6, y: p.y-2.6, width: 5.2, height: 5.2)), with: .color(Shell.accent))
                }
            }
            if centered {
                trace([.init(x: 0,y: 192), .init(x: mid-144,y: 192), .init(x: mid-112,y: 160), .init(x: mid-64,y: 160)])
                trace([.init(x: size.width,y: 96), .init(x: mid+144,y: 96), .init(x: mid+112,y: 128), .init(x: mid+64,y: 128)])
            } else {
                trace([.init(x: size.width,y: 64), .init(x: mid+128,y: 64), .init(x: mid+96,y: 96), .init(x: mid+32,y: 96)])
            }
        }
        .background(RadialGradient(colors: [Shell.orange.opacity(0.1), .clear], center: centered ? .center : .trailing, startRadius: 0, endRadius: 208))
        .mask(LinearGradient(stops: [.init(color: .clear, location: 0), .init(color: .white, location: 0.27), .init(color: .white, location: 0.7), .init(color: .clear, location: 1)], startPoint: .top, endPoint: .bottom))
        .accessibilityHidden(true)
        .allowsHitTesting(false)
    }
}

struct MakerLink: View {
    var body: some View {
        if let url = URL(string: "https://zeile30.at/") {
            Link(destination: url) {
                HStack(spacing: 7) {
                    Text(verbatim: "by").font(.caption.monospaced()).foregroundStyle(Shell.muted)
                    Image("Maker").resizable().aspectRatio(contentMode: .fit).frame(width: 66)
                }
                .frame(minHeight: 44)
                .contentShape(Rectangle())
            }
            .accessibilityLabel("brand.visit")
        }
    }
}

struct ShellHeader<Tools: View>: View {
    let title: LocalizedStringResource
    @ViewBuilder let tools: () -> Tools
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack(spacing: 7) {
                Image("Badge").resizable().frame(width: 31, height: 31).accessibilityHidden(true)
                Text(verbatim: "OwnShell").font(.title3.bold()).tracking(-0.65)
                if !typeSize.isAccessibilitySize { MakerLink() }
                Spacer(minLength: 4)
                tools()
            }
            HStack(spacing: 0) {
                Text(title)
                Text(verbatim: "_").foregroundStyle(Shell.orange).accessibilityHidden(true)
            }
            .font(.largeTitle.bold()).tracking(-1).accessibilityAddTraits(.isHeader)
        }
        .padding(.top, UIDevice.current.model == "iPad" ? 44 : 5)
        .padding(.bottom, 14)
        .background(alignment: .top) {
            ShellGrid().padding(.horizontal, -21).frame(height: 188)
                .offset(x: String(localized: title).count > 9 ? 86 : 0)
        }
    }
}

struct ShellSearch: View {
    let title: LocalizedStringResource
    @Binding var text: String

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: "magnifyingglass").foregroundStyle(Shell.muted)
            TextField(String(localized: title), text: $text)
                .textInputAutocapitalization(.never).autocorrectionDisabled().submitLabel(.search)
            if !text.isEmpty {
                Button { text = "" } label: { Image(systemName: "xmark.circle.fill") }
                    .accessibilityLabel("search.clear")
            }
        }
        .padding(.horizontal, 14)
        .frame(minHeight: 46)
        .background(Shell.panel, in: .rect(cornerRadius: 11))
        .overlay(RoundedRectangle(cornerRadius: 11).stroke(Shell.line))
    }
}

struct ShellAction: ButtonStyle {
    var primary = true
    var destructive = false
    @Environment(\.isEnabled) private var enabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.body.weight(.semibold))
            .multilineTextAlignment(.center)
            .foregroundStyle(primary ? Color.black : Shell.text)
            .padding(.horizontal, 12).padding(.vertical, 11)
            .frame(maxWidth: .infinity, minHeight: 52)
            .background(primary ? (destructive ? Color(red: 1, green: 0.46, blue: 0.51) : Shell.orange) : Shell.control, in: .rect(cornerRadius: 13))
            .opacity(enabled ? (configuration.isPressed ? 0.75 : 1) : 0.46)
    }
}

extension View {
    func shellIcon() -> some View {
        font(.system(size: 19, weight: .medium)).foregroundStyle(Shell.accent)
            .frame(width: 44, height: 44).background(Shell.panel, in: Circle()).overlay(Circle().stroke(Shell.line))
    }

    func shellSection() -> some View {
        font(.caption.weight(.semibold)).tracking(1).textCase(.uppercase).foregroundStyle(Shell.muted)
            .padding(.top, 22).padding(.bottom, 5).accessibilityAddTraits(.isHeader)
    }

    func shellRow(height: CGFloat = 60) -> some View {
        frame(maxWidth: .infinity, minHeight: height, alignment: .leading)
            .contentShape(Rectangle()).overlay(alignment: .bottom) { Rectangle().fill(Shell.line).frame(height: 0.6) }
    }

    func shellPage() -> some View {
        frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Shell.canvas.ignoresSafeArea())
            .toolbarBackground(Shell.canvas, for: .navigationBar)
            .toolbarBackground(.visible, for: .navigationBar)
            .navigationBarTitleDisplayMode(.inline)
    }

    func shellForm() -> some View {
        scrollContentBackground(.hidden).scrollDismissesKeyboard(.interactively).shellPage()
    }

    func shellTitle(_ title: String, subtitle: String) -> some View {
        navigationTitle(title).navigationBarTitleDisplayMode(.inline).toolbar {
            ToolbarItem(placement: .principal) {
                VStack(spacing: 2) {
                    Text(verbatim: title).font(.headline)
                    Text(verbatim: subtitle).font(.caption.monospaced()).foregroundStyle(Shell.muted)
                }.lineLimit(1).truncationMode(.middle)
            }
        }
    }
}

enum Appearance: String {
    case dark, light, system

    var scheme: ColorScheme? {
        switch self {
        case .dark: .dark
        case .light: .light
        case .system: nil
        }
    }
}

struct ActionSheetView<Content: View>: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var typeSize
    let title: LocalizedStringResource
    let icon: String
    let confirm: LocalizedStringResource
    var destructive = false
    var enabled = true
    var height: CGFloat = 300
    let perform: () -> Void
    @ViewBuilder let content: () -> Content

    var body: some View {
        VStack(spacing: 16) {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    Label { Text(title).font(.title2.bold()) } icon: {
                        Image(systemName: icon).foregroundStyle(destructive ? Shell.danger : Shell.accent)
                    }
                    .accessibilityAddTraits(.isHeader)
                    content()
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .scrollBounceBehavior(.basedOnSize)
            let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout()) : AnyLayout(HStackLayout(spacing: 12))
            layout {
                Button("common.cancel", role: .cancel) { dismiss() }
                    .buttonStyle(ShellAction(primary: false))
                Button(confirm, role: destructive ? .destructive : nil) {
                    dismiss()
                    perform()
                }
                .disabled(!enabled)
                .buttonStyle(ShellAction(destructive: destructive))
                .accessibilityIdentifier("confirmAction")
            }
        }
        .padding(.horizontal, 22).padding(.top, 32).padding(.bottom, 18)
        .foregroundStyle(Shell.text)
        .presentationBackground(Shell.panel)
        .presentationDetents(typeSize.isAccessibilitySize ? [.large] : [.height(height), .large])
        .presentationDragIndicator(.visible)
    }
}
