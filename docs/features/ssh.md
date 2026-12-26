# Terminals & SSH

![Native SSH terminal with split panes](/screenshots/terminal.png)

## Hosts

Add a host with **Label**, **Address**, **Port** (default 22) and **Username**.

- **Connection type**: *SSH + SFTP* (terminal and all tools) or *SFTP Only* (file transfers, no terminal).
- **Authentication**: *Password* or *Key*. Passwords are encrypted with your master password. When editing, leave the password empty to keep the current one. The built-in SSH client does not use ssh-agent; the native terminal uses your OpenSSH setup.
- **Jump host**: *Direct* or another saved host (see [Jump hosts](#jump-hosts)).

Hosts, S3 connections and databases can be organized in sidebar **folders** and marked as **favorites**. Saving a host needs OwnShell to be unlocked.

### Filter and saved views

Type into the **Filter** field at the top of the Servers, SFTP, Databases or S3 sidebar to narrow the list. Every word must appear in the name or address, so `prod web` finds `acme-prod-web-1`.

Click the bookmark icon next to a filter to save it as a **view**. Views appear as chips below the filter: one click applies the view, another clears it, the × deletes it. Views are stored per sidebar on this Mac.

![Servers sidebar with the saved views Production and Staging](/screenshots/saved-views.png)

### Import from ~/.ssh/config

Click **Import from ~/.ssh/config** in the Servers header (or search for it with ⌘K). OwnShell lists the concrete hosts from your SSH config with user, address, port and jump host. Hosts you already have are not selected.

- `HostName`, `User`, `Port`, `IdentityFile` and `ProxyJump` are read; `%h`, `%n`, `%r`, `%d` and `~` are expanded. Wildcard entries (`Host *`) only supply defaults. `Include` and `Match` are skipped, and you are told so.
- For each key file you choose: copy it into the encrypted vault (with its passphrase if it has one), use a key already in the vault, or no key. Hosts without a key use password authentication; enter the password when you connect.
- A `ProxyJump` becomes the host's jump host when that host is imported or already exists. For multi-hop chains only the first hop is taken.

OwnShell only reads `~/.ssh/config` and the key files it names. Nothing is written back.

![Import dialog listing hosts and key files from ~/.ssh/config](/screenshots/ssh-config-import.png)

## SSH keys

Keys are managed in **Security → SSH Keys**.

- **Import Private Key** reads an OpenSSH or PEM private key file (OwnShell does not generate keys).
- Enter the passphrase if the key has one. Key and passphrase are stored encrypted.
- In a host, choose *Key* and pick the imported key.

## Sessions and terminals

Opening a host starts a **session** with the tabs **Terminal**, **Files**, **Tunnels**, **Docker** and **Database**. A local session has **Terminal** and **Docker**.

OwnShell uses two SSH terminals:

| Host | Terminal |
| --- | --- |
| No jump host | **Native OpenSSH terminal**: runs `/usr/bin/ssh` in a real PTY, with keep-alive (`ServerAliveInterval=30`). Your `~/.ssh/config` applies. |
| With jump host | **Built-in SSH terminal** (ssh2) that connects through the jump chain. |

- With **key auth**, the native terminal hands the decrypted key to `ssh` through a temporary file readable only by you (mode 0600), deleted after use.
- With **password auth**, the native terminal does not pass the saved password: type it at the `ssh` prompt.
- The **Files**, **Tunnels**, **Docker** and **Database** tabs always use a separate built-in SSH connection.

### Local terminal

A local session opens your login shell (`$SHELL`, otherwise `/bin/zsh`) in your home directory, with `TERM=xterm-256color` and `TERM_PROGRAM=OwnShell`.

### Panes

Open several sessions side by side. OwnShell arranges them automatically: one pane, a split (horizontal or vertical) for two, and a grid for three or more. ⌘W closes the active pane.

Terminals keep 5000 lines of scrollback. Font and font size (10–24) are set in **Settings**; Nerd Font presets are included.

### Snippets

Save frequently used commands as **snippets** with a label, command and optional category. Toggle the snippets panel with **Ctrl+Shift+S** in the active terminal; running a snippet types the command and presses Enter.

### Sessions that survive disconnects (tmux)

Turn on **Keep terminal sessions on the server (tmux)** in a host's settings. The terminal then runs inside a tmux session on the server (`ownshell-1`, `ownshell-2`, … per tab). When the connection drops or your Mac sleeps, programs on the server keep running.

If a terminal loses its connection, it shows **Press Enter to reconnect**. Press Enter and you are back in the same tmux session, where you left off. Without the option, Enter-to-reconnect still works but starts a new shell.

- tmux must be installed on the server. If it is missing, OwnShell says so and opens a normal shell.
- Sessions stay on the server until you exit them (`exit` or `tmux kill-session -t ownshell-1`).

![Host form with the option to keep terminal sessions on the server](/screenshots/host-persistent-session.png)

## Run a command on several hosts

Click the terminal icon in the Servers header, **Run command on several hosts** (also in ⌘K), to run one command on up to 50 SSH hosts at once.

1. Select hosts. The filter and your saved views work here too; **Select shown** selects everything the filter shows.
2. Enter the command and press **Run on N hosts** or ⌘Enter. OwnShell asks once more before anything runs.
3. Each host gets a result card with its exit code and output.

Commands run non-interactively, in parallel, over the same built-in SSH connection the Files tab uses. A command still running after 60 seconds is stopped; some servers keep it running anyway, so check before running it again. Long output is shortened to its end. There is no `sudo` password prompt: use commands that need no input.

![Command run on two production hosts with results per host](/screenshots/broadcast.png)

## Take hosts to your phone

Right-click a host and choose **Open on phone** (or search for it with ⌘K) to use your hosts in Termius, Blink, Prompt or any OpenSSH client:

- **QR code**: for a single host, scan it with your phone camera. It contains an `ssh://user@host:port` link that SSH apps open directly.
- **SSH config**: for several hosts, copy or save an OpenSSH config snippet. Jump hosts are included as `ProxyJump`.

The export never contains passwords, keys or notes. On your phone, create a key in the SSH app and add its public key to the server. Hosts whose address or user contains unusual characters are skipped with a notice. For use away from home, combine it with a VPN like Tailscale or WireGuard.

![Export dialog with a QR code and an SSH config snippet](/screenshots/mobile-export.png)

## Host key verification

- **Built-in SSH connections** (Files, Tunnels, Docker, Database tabs, jump hosts, the built-in terminal): on the first connection OwnShell shows the server address, port, key type and SHA256 host key fingerprint in a system dialog and waits up to two minutes for you to confirm it, like OpenSSH's prompt. The key is stored only for the address that was shown. SSH authentication waits until you click **Trust and connect**, so your password or key is not sent before; **Cancel** closes the connection. The confirmed fingerprint is stored for that host, and every later connection must present the same key. If it changes, OwnShell refuses to connect and shows both fingerprints.
- If the server key changed on purpose (reinstall, new server), open the host's edit form, check the stored fingerprint and click **Reset host key** and confirm in the system dialog. The next connection shows the new fingerprint for you to confirm. Changing a host's address or port clears the stored key, so the next connection asks again.
- Jump hosts are verified the same way, each against its own stored key.
- A connection that starts while the OwnShell window is hidden cannot ask, so an unknown key is refused. Open the window and connect again.
- The **native OpenSSH terminal** uses the key stored in OwnShell when there is one: `ssh` then accepts only that key, whatever `~/.ssh/known_hosts` or `~/.ssh/config` say; shared connections (`ControlMaster`), DNS fingerprints and the localhost exception are turned off for that session. Without a stored key, OpenSSH uses your `~/.ssh/known_hosts` and asks for unknown servers; a shared connection your config already opened is reused without a new check. `ProxyJump` hops from your `~/.ssh/config` are checked by OpenSSH against `~/.ssh/known_hosts`.
- OwnShell's built-in SSH does not use outdated algorithms (SHA-1 key exchange, `ssh-rsa` and `ssh-dss` host keys, CBC ciphers). RSA host keys work through `rsa-sha2-256`/`rsa-sha2-512`. A server that offers nothing newer gets a clear error; update its SSH configuration.

## Jump hosts

Pick a jump host in the host form. If that jump host has its own jump host, OwnShell follows the chain, so multi-hop setups work. Loops are rejected when you save. Each hop uses its own saved credentials, with a 30-second timeout per hop (paused while a host key confirmation is open).

Jump hosts apply to the built-in terminal, SFTP, tunnels, Docker and databases. Hosts with a jump host always use the built-in terminal.

## Tunnels

The **Tunnels** tab creates **local port forwards** (like `ssh -L`): a port on your Mac forwards to a host and port as seen from the server.

- The local side listens on `127.0.0.1` only. OwnShell checks whether the port is free.
- Save a tunnel with name, local port, remote host and remote port. **Auto start** starts saved tunnels when a session connects with the built-in SSH client.
- **Active** lists running tunnels with their client count and a Stop button.
- **Discovered services** lists listening ports on the server (via `ss`, or `netstat` as fallback) and Docker container ports, ready to forward in one click.

Remote (`-R`) and dynamic/SOCKS (`-D`) forwarding are not supported.

::: tip Not a VPN
A tunnel is not a VPN like Tailscale or WireGuard. It does not join your Mac to a network; it makes one remote port reachable on your Mac, only while the tunnel runs, through the SSH connection you already have. The server needs nothing but SSH.

Example: your production PostgreSQL only listens on the server's `localhost:5432`. Create a tunnel with local port `15432`, remote host `localhost` and remote port `5432`, then connect your database tool to `127.0.0.1:15432`. Nothing is opened to the internet.
:::
