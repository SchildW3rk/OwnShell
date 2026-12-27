import StoreKit
import SwiftUI

@MainActor @Observable
final class SupportTips {
    static let ids = ["com.ownshell.ios.tip.small", "com.ownshell.ios.tip.medium", "com.ownshell.ios.tip.large"]

    enum Status { case ready, purchasing, pending, received, failed, unverified }
    private(set) var status = Status.ready

    // Approval may arrive after the sheet was closed or the app was relaunched.
    func listen() async {
        for await update in StoreKit.Transaction.updates {
            await complete(update)
        }
    }

    func buy(_ product: Product, using purchase: PurchaseAction) async {
        guard status == .ready || status == .failed,
              Self.ids.contains(product.id), product.type == .consumable else { return }
        status = .purchasing
        do {
            switch try await purchase(product) {
            case .success(let result): await complete(result, expectedID: product.id)
            case .pending: status = .pending
            case .userCancelled: status = .ready
            @unknown default: status = .failed
            }
        } catch StoreKitError.userCancelled { status = .ready }
        catch { status = .failed }
    }

    private func complete(_ result: VerificationResult<StoreKit.Transaction>, expectedID: String? = nil) async {
        guard case .verified(let transaction) = result,
              Self.ids.contains(transaction.productID), transaction.productType == .consumable,
              expectedID == nil || expectedID == transaction.productID else {
            if expectedID != nil || status == .pending { status = .unverified }
            return
        }
        if expectedID != nil {
            status = transaction.revocationDate == nil ? .received : .unverified
        } else if status != .purchasing && transaction.revocationDate == nil {
            status = .received
        }
        await transaction.finish()
    }

    func dismissResult() {
        if status != .purchasing { status = .ready }
    }
}

struct SupportSheet: View {
    @Environment(SupportTips.self) private var tips
    @Environment(\.purchase) private var purchase
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var products: [Product]?
    @State private var selected: Product?
    @State private var reload = 0

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                HStack(spacing: 8) {
                    Image("Badge").resizable().frame(width: 30, height: 30).accessibilityHidden(true)
                    Text(verbatim: "OwnShell").font(.title3.bold()).tracking(-0.65)
                    Spacer()
                    Button { dismiss() } label: { Image(systemName: "xmark").shellIcon() }
                        .disabled(tips.status == .purchasing)
                        .buttonStyle(.plain).accessibilityLabel("quick.close")
                        .accessibilityIdentifier("closeSupport")
                }
                .padding(.bottom, 28)
                .background(alignment: .top) {
                    ShellGrid().frame(height: 170).padding(.horizontal, -22).offset(y: -56)
                }
                if tips.status == .received {
                    message("support.thanks", "support.thanksDetail", "heart.fill", Shell.accent)
                } else if tips.status == .pending {
                    message("support.pending", "support.pendingDetail", "clock", Shell.accent)
                } else if tips.status == .unverified {
                    message("support.unverified", "support.unverifiedDetail", "exclamationmark.triangle", Shell.warning)
                } else {
                    Text("support.heading").font(.title.bold()).tracking(-0.7).accessibilityAddTraits(.isHeader)
                    Text("support.detail").foregroundStyle(Shell.muted).padding(.top, 9)
                    if !AppStore.canMakePayments {
                        Text("support.disabled").foregroundStyle(Shell.warning).padding(.top, 24)
                    } else if let products {
                        if products.isEmpty {
                            Text("support.unavailable").foregroundStyle(Shell.muted).padding(.vertical, 24)
                            Button("quick.retry") { reload += 1 }.buttonStyle(ShellAction(primary: false))
                        } else {
                            choices(products)
                        }
                    } else {
                        ProgressView("support.loading").frame(maxWidth: .infinity).padding(.top, 36)
                    }
                }
            }
            .padding(.horizontal, 22).padding(.vertical, 28)
        }
        .foregroundStyle(Shell.text)
        .presentationBackground(Shell.canvas)
        .presentationDetents(typeSize.isAccessibilitySize ? [.large] : [.height(436), .large])
        .presentationDragIndicator(.visible)
        .interactiveDismissDisabled(tips.status == .purchasing)
        .task(id: reload) {
            guard AppStore.canMakePayments, tips.status == .ready || tips.status == .failed else { return }
            products = nil
            selected = nil
            do {
                let available = try await Product.products(for: SupportTips.ids)
                products = SupportTips.ids.compactMap { id in
                    available.first { $0.id == id && $0.type == .consumable }
                }
            } catch {
                if !Task.isCancelled { products = [] }
            }
        }
        .onDisappear { tips.dismissResult() }
    }

    private func choices(_ products: [Product]) -> some View {
        let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(spacing: 10)) : AnyLayout(HStackLayout(spacing: 10))
        return VStack(alignment: .leading, spacing: 13) {
            Text("support.amount").shellSection()
            layout {
                ForEach(products) { product in
                    let active = product.id == selected?.id
                    Button {
                        tips.dismissResult()
                        selected = product
                    } label: {
                        Text(verbatim: product.displayPrice)
                            .font(.headline.monospacedDigit()).lineLimit(1).minimumScaleFactor(0.7)
                            .foregroundStyle(active ? Shell.accent : Shell.text)
                            .padding(.horizontal, 4)
                            .frame(maxWidth: .infinity, minHeight: 58)
                            .background(active ? Shell.orange.opacity(0.1) : Shell.panel, in: .rect(cornerRadius: 12))
                            .overlay(RoundedRectangle(cornerRadius: 12).stroke(active ? Shell.accent : Shell.line, lineWidth: active ? 2 : 1))
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(active ? .isSelected : [])
                    .accessibilityIdentifier(product.id)
                }
            }
            if tips.status == .failed {
                Text("support.failed").font(.footnote).foregroundStyle(Shell.warning)
            }
            Button {
                guard let selected else { return }
                Task { await tips.buy(selected, using: purchase) }
            } label: {
                if tips.status == .purchasing { ProgressView() }
                else if let selected { Text("support.give \(selected.displayPrice)") }
                else { Text("support.action") }
            }
            .buttonStyle(ShellAction(primary: selected != nil))
            .disabled(selected == nil).accessibilityIdentifier("confirmSupport")
            Text("support.once").font(.footnote).foregroundStyle(Shell.muted)
                .multilineTextAlignment(.center).frame(maxWidth: .infinity)
        }
        .disabled(tips.status == .purchasing)
    }

    private func message(_ title: LocalizedStringResource, _ detail: LocalizedStringResource,
                         _ symbol: String, _ color: Color) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            Image(systemName: symbol).font(.largeTitle).foregroundStyle(color).accessibilityHidden(true)
            Text(title).font(.title.bold()).accessibilityAddTraits(.isHeader)
            Text(detail).foregroundStyle(Shell.muted)
            Button("quick.close") { dismiss() }.buttonStyle(ShellAction()).padding(.top, 16)
        }.padding(.top, 18)
    }
}
