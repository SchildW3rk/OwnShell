## OwnShell 2.2.1

Security release. An independent review found 21 issues; they are fixed, and the fixes were reviewed again independently. Details: [Security](https://ownshell.app/docs/advanced/security).

### Database imports
- Importing a `.sql` file can no longer run commands on your Mac, in a container or on the server you restore to. PostgreSQL, MySQL and MariaDB dumps are checked before anything is changed; files with client commands (`\!`, `system`, `\copy … program`, `\i` and similar) or `COPY … PROGRAM` are refused with the line number. Normal `pg_dump` and `mysqldump` files import as before. Lines longer than 128 MB are refused.
- PostgreSQL imports now stop at the first SQL error and show it, instead of reporting success with partial data. Dumps made on another server may need `pg_dump --no-owner --no-acl` if they grant rights to roles that do not exist here (ownership lines are skipped automatically).
- Strings with a backslash right before a quote (`'…\'…'`) are refused, because PostgreSQL can read them in two ways. Re-export such data with `pg_dump` in the default COPY format.
- The file is checked and imported from a private copy, so changing it during the import has no effect.
- SQLite imports check exactly the text SQLite runs (a hidden byte-order mark could slip `ATTACH` through).
- MongoDB backups and restores no longer put the password in the process list (needs MongoDB Database Tools 100.3 or newer when a password is set). The MongoDB shell (`mongosh`) now asks for the password itself instead of receiving it on the command line.

### SSH
- The first time you connect to a server, OwnShell shows its fingerprint and waits (up to two minutes) for you to confirm before it sends a password or key. This applies to terminals, file transfer, tunnels, Docker, databases over SSH and every jump host.
- The system terminal now checks the server key OwnShell stored (needs OpenSSH 8.5+, included in macOS 12 and later). Shared connections (`ControlMaster`) can no longer skip that check.
- The built-in SSH no longer offers outdated algorithms (SHA-1 key exchange, DSA keys, CBC ciphers). Very old servers that need them get a clear message.

### Read-only database connections
- Read-only mode is now enforced by the database itself (read-only transactions, one statement per query), not only by a text check. Read-only connections cannot open the database's command-line shell. Switching a connection to read-only (or changing its server or credentials) disconnects its open sessions, so the new setting applies right away. A read-only database user is still the strongest option.

### Vault and backups
- Your master password is now protected with scrypt at a much higher cost. Existing vaults are upgraded automatically the next time you unlock; unlocking takes a little longer (about 0.3 s on an Apple silicon Mac). After the upgrade, 2.2.0 can no longer open the vault, and 2.2.0 cannot import backups made with 2.2.1.
- The vault file is readable only by your user account, and SQLite overwrites deleted secrets in the database file.
- Backup files larger than 64 MB or that unpack to more than 256 MB are refused instead of crashing the app.
- Restoring a backup stores database passwords encrypted, as a normal save does. A MongoDB connection string with several hosts no longer keeps its password in plain text.
- MongoDB connection strings with secret options (`proxyPassword`, `tlsCertificateKeyFilePassword`, `AWS_SESSION_TOKEN`) can no longer be saved. If you saved one before, remove the option and enter it again where your tool expects it.

### Saved credentials
- Saved API tokens, passwords and API keys (also from vault variables) are only sent to the server they were saved for (same scheme, host and port). A request that inherits them, or uses a secret variable in a header, parameter or body, and points somewhere new asks first. Redirects to another server are not followed with secrets.
- OAuth client secrets go only to their saved token endpoint; OAuth tokens are discarded when the request's server changes.
- “Copy as curl” uses placeholders instead of your saved secrets.
- Host passwords are no longer handed to the app window; they stay in the background process and are used only to connect.
- Testing S3 and MongoDB connections needs an unlocked app. Cloud metadata addresses are always blocked. The first time a saved connection reaches a private or local address (for example MinIO on your network), OwnShell asks you; plain HTTP works only for such saved connections. The answer is tied to the addresses the name resolved to; if they change, OwnShell asks again.
- Locking clears cached S3 connections, stops pending OAuth sign-ins and clears loaded data from the window; views reload after unlocking.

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
