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
        shot(app, "1-start")
        app.buttons["joinTeamRow"].tap()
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
        XCTAssertTrue(app.staticTexts["team-web-1"].waitForExistence(timeout: 30))
        shot(app, "4-vault")
        app.staticTexts["team-web-1"].tap()
        app.buttons["hostFields"].tap()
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
            trustIfAsked(app) // the test sshd gets a new host key each time it is recreated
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
        let confirm = app.buttons["confirmAction"]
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
        app.buttons["More actions · ownshell-demo-web"].tap()
        app.buttons["Stop"].tap()
        XCTAssertTrue(app.buttons["confirmAction"].waitForExistence(timeout: 5))
        app.buttons["Cancel"].tap()
        app.cells.containing(.staticText, identifier: "ownshell-demo-web").firstMatch.swipeLeft()
        XCTAssertTrue(app.buttons["Restart"].waitForExistence(timeout: 5))
        shot(app, "11-docker-actions")
        app.buttons["Restart"].tap()
        XCTAssertTrue(app.buttons["confirmAction"].waitForExistence(timeout: 5))
        app.buttons["confirmAction"].tap()
        sleep(3)
        app.staticTexts["ownshell-demo-web"].tap()
        // Live: the log keeps growing while the screen is open.
        let log = app.staticTexts["logText"]
        XCTAssertTrue(log.waitForExistence(timeout: 10))
        let before = log.label.count
        sleep(3)
        XCTAssertGreaterThan(log.label.count, before)
        shot(app, "12-logs-live")
    }

    /// Own hosts on the phone: a PEM key pasted in (TEST_RUNNER_OWNSHELL_KEY), a host that uses it,
    /// and a host reached through it as jump host. Then folders in Files: create and delete.
    func test6OwnHostsAndJump() throws {
        let key = try XCTUnwrap(ProcessInfo.processInfo.environment["OWNSHELL_KEY"], "set TEST_RUNNER_OWNSHELL_KEY")
        let app = XCUIApplication()
        app.launchArguments = ["-uitest-unlocked", "-uitest-clear-own"]
        app.launch()
        let suffix = "1"

        app.buttons["addMenu"].tap()
        app.buttons["New SSH key"].tap()
        app.textFields["keyLabel"].tap()
        app.textFields["keyLabel"].typeText("pem-key-\(suffix)")
        app.textViews["keyText"].tap()
        app.textViews["keyText"].typeText(key)
        shot(app, "13-new-key")
        app.buttons["keySave"].tap()

        addHost(app, label: "my-sshd-\(suffix)", key: "pem-key-\(suffix)")
        addHost(app, label: "via-jump-\(suffix)", jump: "my-sshd-\(suffix)")
        XCTAssertTrue(app.staticTexts["via-jump-\(suffix)"].waitForExistence(timeout: 5))
        shot(app, "14-own-hosts")

        app.staticTexts["via-jump-\(suffix)"].tap()
        app.buttons["Open terminal"].tap()
        XCTAssertTrue(app.staticTexts["Connecting…"].waitForNonExistence(timeout: 20))
        XCTAssertFalse(app.staticTexts["Could not connect"].exists)
        app.typeText("echo jump:$SSH_CONNECTION\n")
        sleep(2)
        shot(app, "15-terminal-via-jump")
        app.navigationBars.buttons.element(boundBy: 0).tap()

        app.buttons["Files"].tap()
        XCTAssertTrue(app.buttons["folderMenu"].waitForExistence(timeout: 20))
        app.buttons["folderMenu"].tap()
        app.buttons["New folder"].tap()
        app.textFields.firstMatch.tap()
        app.textFields.firstMatch.typeText("ui-folder-\(suffix)")
        app.buttons["confirmAction"].tap()
        let folder = app.staticTexts["ui-folder-\(suffix)"]
        XCTAssertTrue(folder.waitForExistence(timeout: 10))
        shot(app, "16-files-new-folder")
        app.cells.containing(.staticText, identifier: "ui-folder-\(suffix)").firstMatch.swipeLeft()
        app.buttons["Delete"].firstMatch.tap()
        let confirm = app.buttons["confirmAction"]
        confirm.tap()
        XCTAssertTrue(folder.waitForNonExistence(timeout: 10))
    }

    /// iPad: sidebar and detail side by side (run on an iPad simulator after test6).
    func test7IPadLayout() {
        let app = XCUIApplication()
        app.launchArguments = ["-uitest-unlocked"]
        app.launch()
        // iPadOS opens apps as a window; make it fill the screen through the window controls.
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let controls = springboard.buttons["window-controls:com.ownshell.ios"]
        if controls.waitForExistence(timeout: 3) {
            controls.tap()
            let zoom = springboard.buttons["Zoom-button"]
            if zoom.waitForExistence(timeout: 3) { zoom.tap() }
            sleep(1)
        }
        XCTAssertTrue(app.staticTexts["my-sshd-1"].waitForExistence(timeout: 10))
        app.staticTexts["my-sshd-1"].tap()
        XCTAssertTrue(app.buttons["Open terminal"].waitForExistence(timeout: 5))
        shotScreen("17-ipad-detail")
        app.buttons["Open terminal"].tap()
        XCTAssertTrue(app.staticTexts["Connecting…"].waitForNonExistence(timeout: 20))
        app.typeText("ls -la /\n")
        sleep(2)
        shotScreen("18-ipad-terminal")
    }

    /// The QR payload and manually pasted text share the same review step. Never auto-save or connect.
    func testReviewMacAddress() {
        let app = XCUIApplication()
        app.launchArguments = ["-uitest-unlocked", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        if app.buttons["addMenu"].waitForExistence(timeout: 2) { app.buttons["addMenu"].tap() }
        let start = app.buttons["Import from Mac"]
        XCTAssertTrue(start.waitForExistence(timeout: 5))
        start.tap()
        let field = app.textFields["sshAddress"]
        field.tap()
        field.typeText("ssh://demo@web.example.org:2222/")
        app.buttons["Continue"].tap()
        XCTAssertTrue(app.staticTexts["Use a single SSH address without a password, path or options."].waitForExistence(timeout: 3))
        field.typeText(XCUIKeyboardKey.delete.rawValue)
        app.buttons["Continue"].tap()
        XCTAssertTrue(app.buttons["hostSave"].waitForExistence(timeout: 3))
        XCTAssertEqual(app.textFields["hostHostname"].value as? String, "web.example.org")
        XCTAssertEqual(app.textFields["hostPort"].value as? String, "2222")
        XCTAssertEqual(app.textFields["hostUsername"].value as? String, "demo")
        app.buttons["Cancel"].tap()
    }

    private func shotScreen(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    private func addHost(_ app: XCUIApplication, label: String, key: String? = nil, jump: String? = nil) {
        app.buttons["addMenu"].tap()
        app.buttons["New host"].tap()
        for (field, text) in [("hostLabel", label), ("hostHostname", "127.0.0.1"), ("hostUsername", "tester")] {
            app.textFields[field].tap()
            app.textFields[field].typeText(text)
        }
        app.textFields["hostPort"].tap()
        app.textFields["hostPort"].typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 4) + "2222")
        if let key {
            app.buttons["SSH key"].tap()
            menuItem(app, key, opener: app.buttons["hostKey"]).tap()
        } else {
            app.secureTextFields["hostPassword"].tap()
            app.secureTextFields["hostPassword"].typeText("test-password")
        }
        if let jump {
            menuItem(app, jump, opener: app.buttons["hostJump"]).tap()
        }
        shot(app, "host-form-\(label)")
        app.buttons["hostSave"].tap()
        // iOS offers to save the typed password to the Passwords app.
        let notNow = app.buttons["Not Now"]
        if notNow.waitForExistence(timeout: 3) { notNow.tap() }
    }

    /// The sidebar row with the same name is behind the form; the open open menu is the narrow list.
    private func menuItem(_ app: XCUIApplication, _ label: String, opener: XCUIElement) -> XCUIElement {
        for attempt in 0..<20 {
            // The first tap sometimes only ends text editing.
            if attempt % 8 == 0 { opener.tap() }
            // Menus are narrower than the screen; the lists behind are full width.
            if let menu = app.collectionViews.allElementsBoundByIndex.first(where: { $0.frame.width < app.frame.width - 50 && $0.buttons[label].exists }) {
                return menu.buttons[label]
            }
            usleep(250_000)
        }
        return app.buttons[label]
    }

    private func trustIfAsked(_ app: XCUIApplication) {
        guard app.staticTexts["Host key changed"].exists else { return }
        app.buttons["Trust new key"].firstMatch.tap()
        let confirm = app.buttons["confirmAction"]
        confirm.tap()
        XCTAssertTrue(app.staticTexts["Connecting…"].waitForNonExistence(timeout: 20))
    }

    private func shot(_ app: XCUIApplication, _ name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
