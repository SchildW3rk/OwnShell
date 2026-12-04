## OwnShell 2.3

### Team vaults
- Share hosts, SSH keys, snippets and logins with your team, or between your own Macs, under **Vault → Team vaults**.
- A team vault is a folder you already sync: a private Git repository, Syncthing, iCloud Drive, Dropbox or a network share. OwnShell needs no server and no account.
- Everything in the folder is encrypted with a team password (AES-256-GCM, one file per item so Git merges stay clean).
- Changes sync both ways while OwnShell is unlocked. If two people change the same item, the newer change wins and you are told.
- SSH keys are never shared automatically, and shared items never overwrite your personal ones.
- Everyone with the team password can read and change all shared items. When someone leaves, create a new team vault and change the shared secrets.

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
