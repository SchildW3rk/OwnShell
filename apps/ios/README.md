# OwnShell for iPhone (in development)

Native SwiftUI app (iOS 17+, iPhone and iPad). Joins a team server team, shows the shared vault,
keeps the person's own hosts and keys on the device, and opens terminals (also through jump
hosts), files (SFTP: browse, upload, create, delete) and Docker (live logs). Not released yet.

- `OwnShellKit/` Swift package
  - `OwnShellKit`: team server protocol (same bytes and checks as `packages/sync-protocol`)
  - `OwnShellSSH`: SSH, SFTP and Docker over SSH (Citadel), terminal view (SwiftTerm)
- `OwnShell/` the app, `OwnShellUITests/` UI tests against a running hub

## Build

Open `OwnShell.xcodeproj` in Xcode, trust the SwiftTerm build plugin when asked, pick your team
under Signing to run on a device. SwiftTerm needs the Metal toolchain once:
`xcodebuild -downloadComponent MetalToolchain`. On the command line add
`-skipPackagePluginValidation`.

## Tests

```sh
cd OwnShellKit
swift test                                        # protocol tests against desktop vectors
sh Tests/ssh-server.sh --docker                   # test sshd on 127.0.0.1:2222, keys in Tests/.ssh-test
OWNSHELL_SSH_TEST=Tests/.ssh-test swift test      # also SSH (OpenSSH and PEM keys, jump host), SFTP, Docker
```

The test keys in `Tests/.ssh-test` are throwaway and gitignored. The UI test for own hosts
needs one of them passed in:
`TEST_RUNNER_OWNSHELL_KEY="$(cat OwnShellKit/Tests/.ssh-test/ed25519_pkcs8)" xcodebuild … test`.

`Tests/make-vectors.ts` regenerates `vectors.json` from the desktop code (command in its header).
The UI tests drive the app against a hub; see the comments in `JoinTeamUITests.swift` and
`apps/desktop/scripts/team-server-e2e.cjs` (`approve`, `sshd`).
