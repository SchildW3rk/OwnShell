import XCTest

/// Drives the real app against a running team server, in two runs with the approval in between:
///   1. TEST_RUNNER_OWNSHELL_INVITE='ownshell-team://…' xcodebuild test -only-testing:OwnShellUITests/JoinTeamUITests/test1Join …
///      (the approval code is attached as "approval-code"; approve it on a Mac)
///   2. xcodebuild test -only-testing:OwnShellUITests/JoinTeamUITests/test2Vault …
final class JoinTeamUITests: XCTestCase {
    func test1Join() throws {
        let invite = try XCTUnwrap(ProcessInfo.processInfo.environment["OWNSHELL_INVITE"], "set TEST_RUNNER_OWNSHELL_INVITE")
        let app = XCUIApplication()
        app.launchArguments = ["-reset"]
        app.launch()
        shot(app, "1-welcome")

        let field = app.textFields["inviteLink"].exists ? app.textFields["inviteLink"] : app.textViews["inviteLink"]
        field.tap()
        field.typeText(invite)
        app.buttons["Continue"].tap()
        XCTAssertTrue(app.buttons["Join"].waitForExistence(timeout: 5))
        shot(app, "2-join")
        app.buttons["Join"].tap()

        let code = app.staticTexts["approvalCode"]
        XCTAssertTrue(code.waitForExistence(timeout: 15))
        let attachment = XCTAttachment(string: code.label)
        attachment.name = "approval-code"
        attachment.lifetime = .keepAlways
        add(attachment)
        shot(app, "3-pending")
    }

    func test2Vault() {
        let app = XCUIApplication()
        app.launchArguments = ["-uitest-unlocked"]
        app.launch()
        XCTAssertTrue(app.staticTexts["Hosts"].waitForExistence(timeout: 30))
        shot(app, "4-vault")
        app.staticTexts["team-web-1"].tap()
        XCTAssertTrue(app.staticTexts["web-1.team.example"].waitForExistence(timeout: 5))
        app.buttons["Show"].tap()
        shot(app, "5-host")
    }

    /// Needs the test sshd shared with the team (OwnShellKit/Tests/ssh-server.sh, then
    /// apps/desktop/scripts/team-server-e2e.cjs sshd <profile> <keyDir>).
    func test3Terminal() {
        let app = XCUIApplication()
        app.launchArguments = ["-uitest-unlocked"]
        app.launch()
        for (host, command) in [("sshd-password", "echo password-login-$((6*7))\n"), ("sshd-key", "whoami; uname -s\n")] {
            XCTAssertTrue(app.staticTexts[host].waitForExistence(timeout: 30))
            app.staticTexts[host].tap()
            app.buttons["Open terminal"].tap()
            XCTAssertTrue(app.staticTexts["Connecting…"].waitForNonExistence(timeout: 20))
            XCTAssertFalse(app.staticTexts["Could not connect"].exists)
            app.typeText(command)
            sleep(2)
            shot(app, "6-terminal-\(host)")
            app.navigationBars.buttons.element(boundBy: 0).tap()
            app.navigationBars.buttons.element(boundBy: 0).tap()
        }
    }

    /// After the test sshd was recreated (new host key).
    func test4HostKeyAndFiles() {
        let app = XCUIApplication()
        app.launchArguments = ["-uitest-unlocked"]
        app.launch()
        XCTAssertTrue(app.staticTexts["sshd-password"].waitForExistence(timeout: 30))
        app.staticTexts["sshd-password"].tap()

        // The stored host key no longer matches: refused until the person trusts the new one.
        app.buttons["Open terminal"].tap()
        XCTAssertTrue(app.staticTexts["Host key changed"].waitForExistence(timeout: 20))
        shot(app, "7-hostkey-changed")
        app.buttons["Trust new key"].firstMatch.tap()
        let confirm = app.sheets.buttons["Trust new key"].exists ? app.sheets.buttons["Trust new key"] : app.buttons.matching(identifier: "Trust new key").element(boundBy: 1)
        confirm.tap()
        XCTAssertTrue(app.staticTexts["Connecting…"].waitForNonExistence(timeout: 20))
        app.typeText("echo 'hello from the iPhone' > notes.txt; mkdir -p projects\n")
        sleep(1)
        app.navigationBars.buttons.element(boundBy: 0).tap()

        app.buttons["Files"].tap()
        XCTAssertTrue(app.staticTexts["notes.txt"].waitForExistence(timeout: 20))
        shot(app, "8-files")
        app.staticTexts["notes.txt"].tap()
        let editor = app.textViews["fileText"]
        XCTAssertTrue(editor.waitForExistence(timeout: 10))
        editor.tap()
        editor.typeText("edited on the iPhone\n")
        app.buttons["Save"].tap()
        XCTAssertTrue(app.buttons["Saved"].waitForExistence(timeout: 10))
        shot(app, "9-editor")
    }

    /// Docker on the test sshd (`ssh-server.sh --docker`), with a container named ownshell-demo-web.
    func test5Docker() {
        let app = XCUIApplication()
        app.launchArguments = ["-uitest-unlocked"]
        app.launch()
        XCTAssertTrue(app.staticTexts["sshd-password"].waitForExistence(timeout: 30))
        app.staticTexts["sshd-password"].tap()
        app.buttons["Docker"].tap()
        XCTAssertTrue(app.staticTexts["ownshell-demo-web"].waitForExistence(timeout: 20))
        shot(app, "10-docker")
        app.staticTexts["ownshell-demo-web"].swipeLeft()
        XCTAssertTrue(app.buttons["Restart"].waitForExistence(timeout: 5))
        shot(app, "11-docker-actions")
        app.buttons["Restart"].tap()
        sleep(3)
        app.staticTexts["ownshell-demo-web"].tap()
        sleep(2)
        shot(app, "12-logs")
    }

    private func shot(_ app: XCUIApplication, _ name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
