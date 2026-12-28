## OwnShell 2.5.2

### Docker logs
- Closing live logs or switching containers now stops the previous SSH log stream even when the container is silent. This prevents unused streams from keeping the server busy.
- Local and remote log views now show the selected number of recent lines from the last 24 hours. This avoids a Docker issue that could stall loading and drive up CPU usage.

## OwnShell 2.5.1

### Zeile30 colors and app icon
- The default OwnShell theme now uses warm light and dark surfaces with orange accents. In light mode, links and highlighted text use a deeper orange for readability.
- The new orange shield appears in the app, in the Dock and in Finder.
- Your selected theme, custom themes, saved connections and backups stay as they are.

## OwnShell 2.5.0

### A redesigned workspace
- The new OwnShell by Zeile30 start screen puts search and quick actions up front. The command palette shows what each result opens. Terminals distinguish local and SSH sessions, and you can keep a host note open next to your work.
- Projects keep the host, active branch and changes together. File paths show enough of the parent folder to tell apart files with the same name.
- Dialogs, settings and update notices share a more consistent layout. The updater shows when it last checked successfully and keeps the buttons in place during a download.

### Files and transfers
- SSH Files and File Transfer now share the same two-pane browser. Filter each side independently, select files or folders and check the destination before starting a transfer.
- Expand a failed transfer to copy the error or retry. OwnShell checks the connection, original target and local file permission again. If access has expired, select the file or folder again.
- The remote editor shows the host and file path. Renaming a file in the starting directory now keeps it in that directory. S3 has separate actions to open a file in the browser or download it.

### Docker, databases and APIs
- Docker keeps the tabs in place when metrics arrive. Search logs, jump between matches, wrap long lines and copy the original text. Scrolling up pauses automatic scrolling while new lines are counted.
- Resize the SQL editor and results independently of history. In MongoDB, click the code preview to jump to a pipeline step and search saved queries by name. The encrypted query index includes the step count when you save or restore a query. Existing queries and backups remain readable.
- Redis distinguishes deleting a field from deleting the whole key. The API client keeps the active tab and request destination in view, links failed checks to their conditions and adds search to WebSocket and event streams.

## OwnShell 2.4.0

### MongoDB Query Builder
- Build queries visually in the MongoDB Explorer. The mongosh preview updates as you edit, highlights the selected step and explains what it does. Run a query when you're ready or copy the code.
- Combine nested filters, sort and limit results, join collections with `$lookup`, combine them with `$unionWith` and group results. The builder is read-only and shows up to 500 results.
- Save a query by name, edit it later or save a copy. OwnShell encrypts saved queries locally for each connection, database and collection. Encrypted backups now include them. Restoring an older backup without queries keeps your existing drafts.

### Desktop improvements
- Settings now has one sidebar. Create and restore backups in Data & Backup, and open all six Security sections directly from the sidebar.
- The transfer bar hides when the queue is empty. Failed transfers stay visible until dismissed. Press ⌘K and choose Transfer history to see the last 100 transfers.
- MongoDB connection tests and saved profiles now flag invalid `directConnection` values consistently. Private destinations use an isolated confirmation dialog in the app's theme. Explorer headers and action bars line up across columns.

## OwnShell 2.3.2

- Fixed a MongoDB connection error (`Yh is not a constructor`) that could prevent OwnShell from connecting to local and remote databases. Existing connection profiles work without changes.

## OwnShell 2.3.1

Security update for the libraries OwnShell is built on.
- Electron 42 (Chromium and Node.js security fixes, including sandbox and popup restrictions).
- Updated the SQLite driver, MySQL driver, input validation (zod) and the update installer to versions without known vulnerabilities.

## OwnShell 2.3

### Team server
- Share hosts, SSH keys, snippets and logins with your team under **Vault → Team server**, through a small server you run yourself (Docker, `apps/sync-hub`). No OwnShell cloud, no account.
- OwnShell finds the server in your network; behind a VPN you connect by address or invite link.
- Every Mac has its own key. An admin approves new devices after comparing a code and sets **read**, **read and change** or **read, change and delete** per device.
- The server stores only encrypted, signed items and enforces the permissions; every Mac checks the signatures again.
- Removing a device or lowering a permission gives the team a new key. A removed Mac loses the shared items at its next sync.
- If two people change the same item, the team keeps the first change and the other version stays as a personal copy.
- The invite is also shown as a QR code for the upcoming phone app.
- A team can have several admins.
- Optional WireGuard VPN next to the server (`docker compose --profile vpn up -d`); phones and laptops join it with a QR code.
- **Recovery code**: if every admin Mac is lost or stolen, a new Mac takes over the team with the code and removes the lost Mac.
- Shared items are read-only on a Mac without the permission: **Edit** and **Delete** are greyed out and say why. Favorites, sidebar folders and notes still work.

### Device sync
- Keep hosts, SSH keys, snippets and logins the same on all your Macs under **Vault → Device sync**, through an encrypted folder you already sync (iCloud Drive, Syncthing, a network share or Git). No server, no account.

### Appearance
- Choose from eight light and dark themes under **Settings → General → Appearance**. Use **System** to follow macOS and choose separate terminal colors if you like.
- Duplicate a theme, edit both variants with a live preview and contrast warnings, and share it as a JSON file.
- Scale the interface from 90% to 125% and adjust terminal and editor fonts independently.
- Search the app, theme and direct library license information under **Settings → Open-source licenses**.

### Fixes
- If macOS cancelled quitting OwnShell, clicking the Dock icon showed the first-run screen. OwnShell now restarts instead; your vault was never changed.

## OwnShell 2.2.1

Security release. An independent review found 21 issues; this release addresses them, and the fixes were reviewed again independently. The limits that remain are listed on the Security page. Details: [Security](https://ownshell.app/docs/advanced/security).

### Database imports
- Importing a `.sql` file can no longer use client commands to run programs on your Mac, in a container or on the server you restore to. PostgreSQL, MySQL and MariaDB dumps are checked before anything is changed; files with client commands (`\!`, `system`, `\copy … program`, `\i` and similar) or `COPY … PROGRAM` are refused with the line number. Normal `pg_dump` and `mysqldump` files import as before. Lines longer than 128 MB are refused.
- An import still runs SQL with the rights of the database user you connect as. Only import dumps from sources you trust.
- PostgreSQL and MySQL imports now stop at the first SQL error and show it, with a note that the statements before it may already have been applied, instead of reporting success with partial data. Dumps made on another server may need `pg_dump --no-owner --no-acl` if they grant rights to roles that do not exist here (ownership lines are skipped automatically).
- Strings with a backslash right before a quote (`'…\'…'`) can be read in two ways. In `pg_dump` files (default COPY format or `--inserts`) OwnShell fixes the reading so they import normally; in other files, and with `--rows-per-insert`, they are refused.
- Dumps that switch the client to an encoding such as SJIS, BIG5 or GBK are refused: in those encodings psql can read a quote differently than the check does. UTF8 and single-byte encodings such as LATIN1 import normally.
- MySQL dumps with a column named `sql_mode` import normally.
- SQLite dumps with `PRAGMA writable_schema` (the `sqlite3` tool writes it for full-text search tables) are refused, with a message that says why.
- MySQL and MariaDB imports ignore client option files (`~/.my.cnf`, `~/.mylogin.cnf`), so they cannot switch the safety options off.
- Imports and exports always use the open connection's own profile. Before each step OwnShell checks that the profile has not changed; imports also need a writable connection (exports work on read-only connections).
- “Clear before import” for MySQL and MariaDB works with any table name (spaces, backticks, accents) and stops the import if clearing fails. For PostgreSQL, clearing now covers tables in all schemas of the database (not only `public`), except system and extension objects, in one transaction; the import dialog says exactly what is removed.
- Imports and exports use exactly the settings of the open connection. Restoring a vault backup closes open database connections and shells.
- MariaDB 11 servers in Docker mode work for export, clear and import (OwnShell falls back to `mariadb` and `mariadb-dump` when `mysql` is missing). PostgreSQL data-only exports work again. MongoDB exports use the saved connection string (replica set, `mongodb+srv`) and the right authentication database.
- The file is checked and imported from a private copy, so changing it during the import has no effect.
- SQLite imports check exactly the text SQLite runs (a hidden byte-order mark could slip `ATTACH` through).
- MongoDB backups and restores no longer put the password in the process list (needs MongoDB Database Tools 100.3 or newer when a password is set). The MongoDB shell (`mongosh`) now asks for the password itself instead of receiving it on the command line.

### SSH
- The first time you connect to a server, OwnShell shows its fingerprint in a system dialog and waits (up to two minutes) for you to confirm before it sends a password or key. This applies to the built-in SSH: file transfer, tunnels, Docker, databases over SSH, the built-in terminal and every jump host. The native terminal uses the key OwnShell stored, or otherwise OpenSSH's own check.
- The system terminal now checks the server key OwnShell stored (needs OpenSSH 8.5+, included in macOS 12 and later). Shared connections (`ControlMaster`) can no longer skip that check. Keys stored by older versions stay valid.
- The confirmed server address, the connection and the stored key always use the same host and jump-host settings, even if you edit a host while connecting. Changing a host's address or port resets its stored key. Resetting a stored key is also confirmed in a system dialog, and it ends approvals and reused sessions that relied on the old key.
- The built-in SSH no longer offers outdated algorithms (SHA-1 key exchange, DSA keys, CBC ciphers). Very old servers that need them get a clear message.

### Read-only database connections
- Read-only mode is now enforced by the database itself (read-only transactions, one statement per query), not only by a text check. Read-only connections cannot open the database's command-line shell. Switching a connection to read-only (or changing its server or credentials) disconnects its open sessions, so the new setting applies right away; this now also applies to the execution mode and Docker container, and a connection that was still being opened during the change is refused. A read-only database user is still the strongest option.

### Vault and backups
- Your master password is now protected with scrypt at a much higher cost. Existing vaults are upgraded automatically the next time you unlock; unlocking takes a little longer (about 0.3 s on an Apple silicon Mac). After the upgrade, 2.2.0 can no longer open the vault, and 2.2.0 cannot import backups made with 2.2.1.
- The vault file is readable only by your user account, and SQLite overwrites deleted secrets in the database file.
- Backup files larger than 64 MB or that unpack to more than 256 MB are refused instead of crashing the app.
- Restoring a backup stores database passwords encrypted, as a normal save does. A MongoDB connection string with several hosts no longer keeps its password in plain text. Connection strings saved by older versions are cleaned up when you unlock: the password moves to the encrypted field, and the app window never receives database passwords.
- MongoDB connection strings with secret options (`proxyPassword`, `tlsCertificateKeyFilePassword`, `AWS_SESSION_TOKEN`) can no longer be saved. If you saved one before, OwnShell removes the option when you unlock and tells you which profiles were affected.

### Saved credentials
- Saved API tokens, passwords and API keys (also from vault variables) are only sent to the server they were saved for (same scheme, host and port). A request that inherits them, or uses a secret variable in a header, parameter or body, and points somewhere new asks first. It asks again when the value comes from another variable or vault environment. Vault values count as secrets, except `BASE_URL` and `API_BASE_URL` holding a plain web address. Redirects to another server are not followed with secrets.
- OAuth client secrets go only to their saved token endpoint; OAuth tokens are discarded when the request's server changes.
- “Copy as curl” uses placeholders instead of your saved secrets.
- Host passwords are no longer handed to the app window; they stay in the background process and are used only to connect.
- Testing S3 and MongoDB connections needs an unlocked app. Cloud metadata addresses are always blocked. The first time a saved connection reaches a private or local address (for example MinIO on your network), OwnShell asks you; plain HTTP works only for such saved connections. The answer is tied to the addresses the name resolved to; if they change, OwnShell asks again.
- SFTP transfers only read and write local files and folders you picked in a dialog or dragged into the window. Transfers still queued after a restart pause and ask you to pick the files again.
- MongoDB connections in the database explorer need an unlocked app; cloud metadata addresses are refused for the start addresses and for members found by name, and a member given as such an IP address ends the connection. Private, local or SSH-tunnelled servers need a confirmation once per app start, which also covers private replica-set members. Proxy options and the AWS, Kerberos and OIDC authentication mechanisms are not supported for MongoDB.
- Saved API credentials work with a variable base URL such as `{{baseUrl}}/invoices`: OwnShell asks once for the server the variable points to and asks again when it changes.
- Database tunnels reuse an open SSH connection only if the host's address and jump hosts have not changed; the same applies to API requests sent through an SSH host.
- Folder OAuth (“Get new token”) works with a variable base URL; you confirm the server once and the token is bound to it. If a folder has no requests yet or several servers, you enter the server the token is for. A folder keeps one token per server, so requests to several servers in one folder keep working. OAuth endpoints that use variables are confirmed in a system dialog before credentials are sent.
- Database shells (`psql`, `mysql`, `mongosh`, `redis-cli`, `sqlite3`) need an unlocked app, refuse cloud metadata addresses, share MongoDB's private-address confirmation and use the profile's TLS mode and CA certificate (`redis-cli` cannot check the server name, so its shell needs **Require, don't verify**). MongoDB exports and imports use them too. `psql` and `pg_dump` take the database name only as a name, so it cannot change the server or TLS settings. PostgreSQL shells over a Unix socket work as before.
- Compressed MongoDB exports can be restored again (older OwnShell archives too). PostgreSQL “drop and recreate” no longer removes dependent objects outside the cleared tables: if a function, type or extension table depends on them, clearing stops with a message naming it and nothing is changed. The same applies to partitions that belong to an extension, and to tables that are partitions of a table outside the clear.
- Security dialogs from the background process (server key, private addresses, secret variables) use your system language when you have not chosen one.
- Locking clears cached S3 connections, stops pending OAuth sign-ins and clears loaded data from the window; views reload after unlocking. Open terminals and connections stay open.

## OwnShell 2.2

### Saved views
- Filter the Servers, File Transfer, Databases and Storage lists by name, hostname, user or folder. Several words narrow the list (for example `prod web`).
- Save a filter as a view and switch to it with one click, for example "All production servers".

### Import from ~/.ssh/config
- Import hosts from your SSH config (Servers → import button, or `⌘K` → "Import hosts from ~/.ssh/config"). You see a preview and choose which hosts to add; hosts you already have are not selected.
- HostName, User, Port, IdentityFile and ProxyJump are taken over. Key files can be copied into the encrypted vault (with their passphrase) or replaced by a key you already have in the vault.
- `Include` and `Match` lines are not followed yet, and only the first ProxyJump hop is used.

### Run a command on several hosts
- Pick hosts (filter or saved view, then "Select shown"), type a command and run it on all of them in parallel. Results appear side by side with exit codes.
- You always confirm the command and the host list before anything runs. Commands run without a terminal and are stopped after 60 seconds.

### Sessions that survive disconnects
- New host option "Keep terminal sessions on the server (tmux)". Each terminal tab attaches to its own tmux session (`ownshell-1`, `ownshell-2`, …), so programs keep running when Wi-Fi drops or the Mac sleeps.
- When a connection is lost, press Enter in the terminal to reconnect; with the tmux option you continue exactly where you left off. Without tmux on the server, OwnShell says so and opens a normal shell.

### Take hosts to your phone
- Right-click a host → "Open on phone" shows a QR code (`ssh://user@host:port`) that SSH apps like Termius, Blink or Prompt open directly.
- Export several hosts as an SSH config file (with jump hosts) to import into other SSH apps. Exports never contain passwords or keys.

## OwnShell 2.1

### Command palette
- Press `⌘K` anywhere, even in a terminal, to find and open SSH hosts, SFTP, databases, storage, projects and API requests, or to run common actions such as "New SSH host" or "Open settings".
- Type several words to narrow results, including the type (for example `prod sftp`).
- Snippets are copied to the clipboard from the palette; nothing is run without you.
- Quick-add: type `deploy@10.0.0.12:2222 web-1`, `ssh example.com` or `sftp backup@nas.local` to open a pre-filled host form. You still review and save it.

### Quick access
- Menu bar icon: open OwnShell, the command palette or a favorite host or database straight from the menu bar. Favorites are only listed while OwnShell is unlocked.
- Optional global shortcut `⌥Space` brings OwnShell to the front with the command palette. Turn it on in Settings → General → Quick access.

### Operational notes
- One Markdown note per host and per project for runbooks, quirks and contacts. Open it from the host's menu, the project header or `⌘K`.
- Notes are encrypted with your master password and hidden while OwnShell is locked. They are included in backups.
- Deleting a host or project keeps its note. Find it under Vault → Orphaned notes, then assign it to another host or project or delete it.
