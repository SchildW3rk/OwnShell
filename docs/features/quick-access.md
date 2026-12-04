# Command palette & quick access

## Command palette

Press **⌘K** anywhere in OwnShell, also while a terminal has focus, to open the command palette. It finds and opens:

- SSH and SFTP hosts, databases, S3 storage, projects and API requests
- Operational notes (see [Operational notes](/features/notes))
- Actions such as **New SSH host** or **Open settings**
- Snippets: choosing one copies it to the clipboard. Nothing runs without you.

![Command palette searching for "acme" across hosts, projects, notes and API requests](/screenshots/command-palette.png)

Type several words to narrow the list. Every word must match the name, the details or the type, so `prod sftp` finds SFTP hosts with "prod" in the name. Use ↑/↓ to move, ↩ to open and Esc or ⌘K to close.

Only ⌘K opens the palette. Ctrl+K stays with the shell (delete to end of line).

### Quick-add a host

Type an address and the first entry offers **New SSH host** or **New SFTP host** with the form already filled in:

| You type | Result |
| --- | --- |
| `deploy@10.0.0.12:2222 web-1` | SSH host, user `deploy`, port 2222, label `web-1` |
| `ssh example.com` | SSH host on port 22 |
| `sftp backup@nas.local` | SFTP-only host |
| `ssh://admin@[2001:db8::1]:22` | SSH host with an IPv6 address |

Without a user the address must look like one (contain a dot, an IPv6 address or be `localhost`), so `ssh prod` stays a search. Quick-add only fills the form; you review and save it yourself.

## Menu bar icon

OwnShell shows an icon in the macOS menu bar. From it you can bring OwnShell to the front, open the command palette or open a favorite host or database directly. Favorites are only listed while OwnShell is unlocked.

Turn the icon off in **Settings → General → Quick access**.

## Global shortcut

Turn on **Global shortcut ⌥Space** in **Settings → General → Quick access** to bring OwnShell to the front with the command palette from any app. It is off by default because ⌥Space types a non-breaking space on some keyboard layouts. If another app (such as Alfred or Raycast) already uses ⌥Space, OwnShell tells you; free it there and turn the setting on again.
