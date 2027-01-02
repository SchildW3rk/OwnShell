# OwnShell for iPhone (in development)

Native SwiftUI app (iOS 17+, iPhone and iPad). Joins a team server team, shows the shared vault,
keeps the person's own hosts and keys on the device, and opens terminals (also through jump
hosts), files (SFTP: browse, upload, create, delete) and Docker (live logs). Not released yet.

- `OwnShellKit/` Swift package
  - `OwnShellKit`: team server protocol (same bytes and checks as `packages/sync-protocol`)
  - `OwnShellSSH`: SSH, SFTP and Docker over SSH (Citadel), terminal view (SwiftTerm)
- `OwnShell/` the app, `OwnShellUITests/` UI tests against a running hub

## TestFlight 1.0.0 (13)

- Pausing or closing Docker live logs now stops the remote log reader even when
  the container is silent. The reader also exits when the SSH channel closes.
- The initial log request times out after 20 seconds on hosts with `timeout`.

## TestFlight 1.0.0 (12)

- Save SSH tunnels per host in the device Keychain. Find active or interrupted tunnels
  under Hosts and reconnect on demand.
- Try a web service inside OwnShell or open it briefly in your browser. For persistent
  access, use Tailscale Serve on a host where the SSH user has permission to manage it.

## TestFlight 1.0.0 (11)

- DB Explorer and Query Builder now open the first result and show a compact preview of the other records.
- Expand individual objects and arrays, or tap **Show more** to read long values.
- Tap **JSON** for MongoDB and PostgreSQL or **Original** for MySQL to select and copy the full record.
  Switching views uses the result already on your device.

## On the go

- **Open terminal** and **+ → New terminal** check for tmux after SSH authentication.
  When available, each new terminal starts its own server session. Check for **Continues when locked**
  before starting a long job. Without tmux, the app warns that locking can interrupt commands.
  Use **+** for plain SSH, Mosh or a custom session name.
- Locking closes the connections. After unlocking or restarting the app, tap **Resume session**
  or expand **More sessions** on Hosts to reconnect to a specific tmux session.
  Only host references, session names and dates are saved in the device Keychain.
  No command is replayed. Long-press to hide a shortcut. Closing a tab detaches from tmux.
  Exiting the last shell or restarting the server can end the session.
- **+ → Mosh** starts `mosh-server` over verified SSH and switches to direct UDP
  (server ports 60000–61000). Jump hosts are unsupported. Locking OwnShell closes the
  connection. Use a named tmux session for work that needs to survive locking.
- Use **SSH tunnels** to forward a port on `127.0.0.1` to a service reachable from the selected host.
  **Choose service** lists TCP listeners and published Docker ports on demand. Check the
  target, then open it once or save the name, destination and ports in this device’s Keychain.
  Tap a saved profile to connect. Other apps on this device can use the local port.
- **Hosts** shows active and interrupted tunnels. Switching apps normally closes the
  connection. Tap **Reconnect** to request the same local port after unlocking. Interrupted
  sessions are held in memory. Saved profiles survive a restart and never connect automatically.
- For a web service, use **Open web page** and choose HTTP or HTTPS. **Open in OwnShell**
  keeps the app in the foreground. **Open in browser** opens the default browser and requests
  up to 20 seconds to load the page through that tunnel. OwnShell locks and closes all other
  tunnels. iOS can cut the time short. Return to OwnShell for longer sessions. Locking
  manually or quitting the app ends forwarding.
- **SSH tunnels → Persistent access with Tailscale** manages a server-side HTTPS share.
  The iPhone needs tailnet access. The SSH host needs a running Tailscale client, HTTPS
  certificates enabled and permission for the SSH user to manage Serve. OwnShell never
  enables Funnel, uses sudo or changes tailnet policy.
  1. Pick a web service (including a published Docker port) or enter its port on
     `127.0.0.1`. Select the backend protocol. HTTPS backends need a valid certificate.
  2. Choose a free HTTPS port, review the addresses and confirm. Tailnet rules control
     who can connect. Certificate issuance makes the DNS name public. The port stays
     shared across app and server restarts, including if its backend is replaced.
  3. Open the private HTTPS address in your browser. To end access, return to **Tailscale
     Serve** and confirm **Stop**. Stop shares before deleting the host or leaving a team.
     The device-only Keychain holds the association. Removing it does not stop the server.
     If the association is lost, check `tailscale serve status` on the host. After verifying
     the exact port and root route, use `tailscale serve --https=<port> --set-path=/ off`.
- In **Quick actions**, select additional hosts and review every destination and the full
  command before running it. Results are per host. If a connection drops, check the
  server before running the action again. OwnShell never retries it automatically.
- Open completion in the terminal to draft a line from one-line actions and favorite paths.
  Only tapping the SFTP browser requests a directory listing. Insert sends the text without Return.
- For a personal host, create a **Secure Enclave** P-256 SSH key on a supported iPhone
  with a passcode. Add its public key to the server user's `~/.ssh/authorized_keys` and
  select the key on the host. Each login requires device confirmation. Keep another
  way to sign in. Existing keys cannot be moved into the enclave and device keys never sync.
- Use the star in Files to pin a file or directory. Edit a text file and tap **±** to compare
  the draft with the copy you opened. Saving still checks the remote file for changes.
  The iOS Keychain keeps favorites, notes and quick actions per host on this device.
- Open **DB Explorer** from a host or **Tools**. Choose **Host** or **Docker** and, for Docker,
  a running container. Verify the engine, choose a database and select a table or collection.
  You can enter names manually if listing is restricted. The client must be installed on the
  chosen host or in the container. Docker needs permission to run `docker exec`.
  No published database port is needed.
- **Use container login** tests the current container over SSH. On success, subsequent
  reads in this view use that account. Only the client inside the container uses the
  configured password. The phone never receives it. This choice ends when you change
  source or leave the explorer. PostgreSQL uses `POSTGRES_USER` and `POSTGRES_PASSWORD`,
  MySQL and MariaDB prefer the configured application user and use the configured root
  login only if no application user is set. MongoDB uses the `MONGO_INITDB_ROOT_*` login.
  These users may be administrators. Prefer a dedicated read-only account when possible.
- **Sign in manually** supports accounts that use other settings, mounted secrets or
  rotated passwords. Empty fields use the client's defaults. After a successful test you
  can save a named login in the local Keychain for this SSH host key and container.
  PostgreSQL uses the public schema. Results use 50-row pages,
  exact text filters and a 1 MB response limit. The quick MongoDB filter matches strings.
- With a PostgreSQL or MySQL table selected, open **Query Builder**. Choose columns,
  join other tables, nest AND/OR filters, add calculations and sort the results. The list
  button loads column names on demand. Leave the column list empty for all base columns
  or a single overall calculation. With calculations, selected columns are grouping keys.
  Tap a line of live SQL for its explanation. Swipe left to remove an item in the editor.
  **Run** sends a generated SELECT in a read-only transaction (50 rows by default, up to
  500 within 1 MB). The bookmark saves the draft and filter values in this device’s
  Keychain by host, container, engine, database and table. Results and logins are excluded.
- With a MongoDB collection selected, open **Query Builder**. Add filter, sort or pipeline
  steps. Open a row to edit it, or press and hold to move or remove it. Select a code line
  for its explanation. Field suggestions use loaded rows or a sample of five documents
  requested from the field menu. Use dotted paths for nested fields.
  **Run** sends a generated read through the selected SSH host or container. The final limit
  is 50 documents by default (up to 500 within 1 MB). No custom JavaScript or write stages.
  The bookmark opens named queries for this host, container, database and collection.
  Steps and filter values stay in the local Keychain, without results or login details.
- **API client** defaults to direct HTTPS in Tools. From a host it uses SSH. Select a server-local
  HTTP service (including a Docker port published on loopback or all interfaces) and edit its path.
  Each request gets a temporary tunnel to the server's loopback interface. Redirects are disabled.
  No request history is stored.
- S3 uses an HTTPS origin,
  a region, a bucket and one local Keychain profile. It lists up to 200 entries per page.
  Transfers are limited to 20 MB. The endpoint must support conditional writes
  (`If-None-Match: *`) to prevent replacement of existing objects.
- The Home Screen widget opens Hosts or Tools without starting a connection.
  [Server alerts](Monitoring/README.md) require a separate, optional self-hosted monitor.

## Build

Open `OwnShell.xcodeproj` in Xcode, trust the SwiftTerm build plugin when asked, pick your team
under Signing for the app and widget. A device build requires a provisioning profile with
Push Notifications for the main app and a matching widget identifier. SwiftTerm needs the Metal toolchain once:
`xcodebuild -downloadComponent MetalToolchain`. On the command line add
`-skipPackagePluginValidation`.

## Tests

### Optional tips (local StoreKit testing)

In Xcode, select `OwnShellUITests/Support.storekit` under **Edit Scheme → Run → Options → StoreKit Configuration**.
Run on a simulator and open **Settings → Support OwnShell**. The local German storefront offers
three one-time consumables (€2.99, €5.99 and €14.99). Selecting an amount starts no transaction.
All features remain free. Switch the scheme back to **None** after testing.

The app gets localized prices from StoreKit. The local catalog is only in the UI test target.
Without matching App Store products or a local test configuration, the sheet offers a retry.

For an automated check, run `OwnShellUITests/SupportUITests` on an iPhone simulator.
It loads the catalog with `SKTestSession`, switches amounts and approves a pending test purchase.
No team server or Apple account is needed for this test.

### Protocol and SSH

```sh
cd OwnShellKit
swift test                                        # protocol tests against desktop vectors
sh Tests/ssh-server.sh --docker                   # test sshd on 127.0.0.1:2222, keys in Tests/.ssh-test
OWNSHELL_SSH_TEST=Tests/.ssh-test swift test      # also SSH (OpenSSH and PEM keys, jump host), SFTP, Docker
```

For the Mosh and loopback forwarding tests, set `OWNSHELL_MOSH_TEST_PORT` to the SSH
port of an isolated localhost fixture using the same test login. It needs `mosh-server`,
direct UDP access to its allocated port and TCP forwarding to its own `127.0.0.1:22`.
Run `swift test --filter 'SSHTests.test(MoshOverSSH|LoopbackTunnel)'` with this variable set.

The test keys in `Tests/.ssh-test` are throwaway and gitignored. The UI test for own hosts
needs one of them passed in:
`TEST_RUNNER_OWNSHELL_KEY="$(cat OwnShellKit/Tests/.ssh-test/ed25519_pkcs8)" xcodebuild … test`.

`Tests/make-vectors.ts` regenerates `vectors.json` from the desktop code (command in its header).
The UI tests drive the app against a hub; see the comments in `JoinTeamUITests.swift` and
`apps/desktop/scripts/team-server-e2e.cjs` (`approve`, `sshd`).
