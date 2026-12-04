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

    private func shot(_ app: XCUIApplication, _ name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
