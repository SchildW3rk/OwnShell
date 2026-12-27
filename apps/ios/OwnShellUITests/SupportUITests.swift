#if targetEnvironment(simulator)
import StoreKitTest
import XCTest

final class SupportUITests: XCTestCase {
    func testVoluntaryTip() throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-uitest-unlocked", "-AppleLanguages", "(de)", "-AppleLocale", "de_DE"]
        // On a fresh simulator the app needs to be registered before StoreKit starts the session.
        app.launch()
        app.terminate()

        let config = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "Support", withExtension: "storekit"))
        let store = try SKTestSession(contentsOf: config)
        store.resetToDefaultState()
        store.clearTransactions()
        store.disableDialogs = true
        store.askToBuyEnabled = true
        defer { store.resetToDefaultState() }

        app.launch()
        XCTAssertTrue(app.buttons["Einstellungen"].waitForExistence(timeout: 8))
        app.buttons["Einstellungen"].tap()
        app.buttons["supportOwnShell"].tap()
        let confirm = app.buttons["confirmSupport"]
        let medium = app.buttons["com.ownshell.ios.tip.medium"]
        XCTAssertTrue(medium.waitForExistence(timeout: 6))
        XCTAssertFalse(confirm.isEnabled)
        app.buttons["com.ownshell.ios.tip.small"].tap()
        app.buttons["com.ownshell.ios.tip.large"].tap()
        medium.tap()
        XCTAssertTrue(confirm.label.contains(medium.label))
        XCTAssertTrue(store.allTransactions().isEmpty)

        confirm.tap()
        XCTAssertTrue(app.staticTexts["Freigabe ausstehend"].waitForExistence(timeout: 6))
        let transactions = store.allTransactions()
        XCTAssertEqual(transactions.map(\.productIdentifier), ["com.ownshell.ios.tip.medium"])
        let pending = try XCTUnwrap(transactions.first)
        XCTAssertTrue(pending.pendingAskToBuyConfirmation)
        try store.approveAskToBuyTransaction(identifier: pending.identifier)
        XCTAssertTrue(app.staticTexts["Vielen Dank!"].waitForExistence(timeout: 6))
    }
}
#endif
