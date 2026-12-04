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

### Device sync
- Keep hosts, SSH keys, snippets and logins the same on all your Macs under **Vault → Device sync**, through an encrypted folder you already sync (iCloud Drive, Syncthing, a network share or Git). No server, no account.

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
