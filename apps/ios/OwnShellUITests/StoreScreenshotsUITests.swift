import XCTest

/// App Store screenshots against the App Review demo (apps/ios/AppStore/review-demo), which
/// approves the join by itself. Run through apps/ios/AppStore/screenshots.sh.
final class StoreScreenshotsUITests: XCTestCase {
    func testStoreScreenshots() throws {
        let env = ProcessInfo.processInfo.environment
        let invite = try XCTUnwrap(env["OWNSHELL_INVITE"], "set TEST_RUNNER_OWNSHELL_INVITE")
        let password = try XCTUnwrap(env["OWNSHELL_DEMO_PASSWORD"], "set TEST_RUNNER_OWNSHELL_DEMO_PASSWORD")
        XCTAssertTrue(invite.hasPrefix("ownshell-team://") && !password.isEmpty)
        let app = XCUIApplication()
        app.launchArguments = ["-reset"]
        app.launch()

        app.buttons["joinTeamRow"].tap()
        let field = app.textFields["inviteLink"].exists ? app.textFields["inviteLink"] : app.textViews["inviteLink"]
        field.tap()
        field.typeText(invite)
        app.buttons["Continue"].tap()
        XCTAssertTrue(app.buttons["Join"].waitForExistence(timeout: 10))
        shot("6-join")
        app.buttons["Join"].tap()
        XCTAssertTrue(app.staticTexts["approvalCode"].waitForExistence(timeout: 15))

        // The demo bot approves within about 10 s; the app syncs when it starts.
        sleep(15)
        app.terminate()
        app.launchArguments = ["-uitest-unlocked"]
        app.launch()
        XCTAssertTrue(app.staticTexts["demo-server"].waitForExistence(timeout: 30))
        // Own hosts only for the list; the screenshots connect to the demo server alone.
        addHost(app, label: "web-01", user: "deploy", hostname: "web-01.example.com", password: password)
        addHost(app, label: "db-primary", user: "admin", hostname: "10.0.1.20", password: password)
        addHost(app, label: "staging", user: "deploy", hostname: "staging.example.com", password: password)
        XCTAssertTrue(app.staticTexts["staging"].waitForExistence(timeout: 5))
        shot("2-vault")

        app.staticTexts["demo-server"].tap()
        app.buttons["Open terminal"].tap()
        trustIfAsked(app)
        XCTAssertTrue(app.staticTexts["Connecting…"].waitForNonExistence(timeout: 20))
        XCTAssertFalse(app.staticTexts["Could not connect"].exists)
        app.typeText("clear; ls -l; cat docker-compose.yml\n")
        sleep(2)
        shot("1-terminal")
        app.navigationBars.buttons.element(boundBy: 0).tap()

        app.buttons["Files"].tap()
        XCTAssertTrue(app.staticTexts["README.txt"].waitForExistence(timeout: 20))
        shot("3-files")
        app.navigationBars.buttons.element(boundBy: 0).tap()

        app.buttons["Docker"].tap()
        XCTAssertTrue(app.staticTexts["api"].waitForExistence(timeout: 20))
        shot("4-docker")
        app.staticTexts["api"].tap()
        XCTAssertTrue(app.staticTexts["logText"].waitForExistence(timeout: 10))
        sleep(5)
        shot("5-logs")
    }

    private func addHost(_ app: XCUIApplication, label: String, user: String, hostname: String, password: String) {
        // With no own hosts yet the list has its own "New host" row next to the + menu.
        if app.buttons["addHostRow"].exists {
            app.buttons["addHostRow"].tap()
        } else {
            app.buttons["addMenu"].tap()
            // The first tap sometimes only ends the password prompt.
            if !app.buttons["New host"].waitForExistence(timeout: 3) { app.buttons["addMenu"].tap() }
            app.buttons["New host"].tap()
        }
        for (field, text) in [("hostLabel", label), ("hostHostname", hostname), ("hostUsername", user)] {
            app.textFields[field].tap()
            app.textFields[field].typeText(text)
        }
        app.secureTextFields["hostPassword"].tap()
        app.secureTextFields["hostPassword"].typeText(password)
        app.buttons["hostSave"].tap()
        // iOS offers to save the typed password to the Passwords app.
        let notNow = app.buttons["Not Now"]
        if notNow.waitForExistence(timeout: 8) { notNow.tap() }
    }

    /// First connection: the app asks to confirm the server's key, then once more in a sheet.
    private func trustIfAsked(_ app: XCUIApplication) {
        let trust = app.buttons["Trust host key"]
        guard trust.waitForExistence(timeout: 20) else { return }
        trust.firstMatch.tap()
        let confirm = app.sheets.buttons["Trust host key"].exists ? app.sheets.buttons["Trust host key"] : app.buttons.matching(identifier: "Trust host key").element(boundBy: 1)
        if confirm.waitForExistence(timeout: 3) { confirm.tap() }
    }

    private func shot(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
