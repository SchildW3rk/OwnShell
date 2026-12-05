# Security

OwnShell keeps your servers' passwords, keys and tokens. This page explains how they are protected, what OwnShell checks for you, and how to report a problem.

## Reporting a vulnerability

Please report security problems privately through GitHub: open the [OwnShell repository](https://github.com/SchildW3rk/OwnShell), go to **Security → Report a vulnerability**. Do not open a public issue with details. You will get an answer, and the fix is credited in the release notes if you wish.

## How your secrets are stored

- **Vault encryption:** saved passwords, keys, tokens and certificates are encrypted with AES-256-GCM before they are written to disk.
- **Master password:** the encryption key is protected by your master password through scrypt (N = 2¹⁷, r = 8, p = 1). This makes guessing the password from a copied vault file slow and expensive. Vaults created with 2.2.0 or older are upgraded automatically the next time you unlock.
- **File access:** on macOS and Linux the vault file (`ownshell.db`), its journal files and exported backups can only be read by your user account (mode 0600, data folder 0700); OwnShell tightens them at every start; if a file system does not allow that, OwnShell logs it and still starts. On Windows the protection comes from your user profile's permissions. SQLite overwrites deleted values in the database file. That is not a guarantee: journal files, SSD wear levelling and older copies (for example Time Machine) can still hold them.
- **Locking:** when OwnShell locks, cached S3 connections are closed, pending OAuth sign-ins are stopped and the window forgets the data it loaded. Open terminals and connections stay open until you close them. Host passwords never reach the app window; the background process reads them only to connect.
- **Backups:** encrypted with AES-256-GCM under a key derived from the backup password (scrypt, same cost). Files larger than 64 MB, or that unpack to more than 256 MB, are refused.

## SSH

- **Server identity:** the first time you connect to a server, OwnShell shows its SHA-256 fingerprint in a system dialog and waits for you (up to two minutes) before sending any password or key. The key is stored only for the address that was shown. Keys stored by older versions stay valid. Compare it with the fingerprint your provider or admin gives you (`ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` on the server). This applies to OwnShell's built-in SSH: file transfer, tunnels, Docker, databases over SSH, the built-in terminal and every jump host. The native terminal that runs your `ssh` command is described below.
- **Changed keys** are always refused. If a server really got a new key, reset the stored key in the host settings; the next connection asks again.
- **System terminal:** when OwnShell has a stored key, the macOS `ssh` command is pinned to it (OpenSSH 8.5 or newer); shared connections (`ControlMaster`), DNS fingerprints and the localhost exception are turned off for that session. Without a stored key, `ssh` checks your `~/.ssh/known_hosts` and asks for unknown servers, even if your `~/.ssh/config` says otherwise; a shared connection your config already opened is reused without a new check. `ProxyJump` hops from your own `~/.ssh/config` are checked by OpenSSH against `~/.ssh/known_hosts`.
- **Algorithms:** OwnShell's built-in SSH offers only current algorithms. SHA-1 key exchange, DSA keys and CBC ciphers are not offered, so very old servers may need an update.

## Database imports and read-only connections

- **Imports:** `.sql` files are checked before anything is changed. Files that contain client commands (`\!`, `system`, `\copy … program`, `\i`, `source` and similar) or `COPY … PROGRAM` are refused with the line number before anything is changed, because they could run programs on your Mac or on the server. Dumps that switch to a client encoding such as SJIS, BIG5 or GBK are refused. Lines longer than 128 MB are refused as well, and so are SQLite dumps that use `PRAGMA writable_schema` (for example `.dump` of a full-text search table). Regular `pg_dump` and `mysqldump` output imports normally. Still: only import dumps from sources you trust. The import runs SQL with the rights of the database user you connect as, so it can change or delete data and create functions; with a superuser it can do everything that user can. If an import stops with an error, the statements before it were already applied; dumps from another server often need `pg_dump --no-owner --no-acl`.
- **MongoDB:** backup and restore pass the password through a private file or stdin, never on the command line where other users could see it. Passwords in a saved connection string are moved to the encrypted password field when you unlock. Secret options such as `proxyPassword` or `AWS_SESSION_TOKEN` cannot be stored and are removed; OwnShell tells you which profiles were affected.
- **Read-only connections:** in the query editor the database enforces it (read-only transactions, one statement per query), and OwnShell checks each query as well. Read-only connections cannot open the database's own command-line shell. The strongest protection is a database user that only has read rights; use one for production data.

## Saved API credentials

- Saved tokens, passwords and API keys, also when they come from vault variables, are sent only to the server they were saved for (same scheme, host and port). If a request that inherits them points somewhere else, OwnShell asks first, and it asks again when the value comes from another variable or vault environment.
- Values from a vault environment count as secrets, except `BASE_URL` and `API_BASE_URL` holding a plain web address. Keep other non-secret values in collection or global variables. Values captured from an earlier response in a request chain are not treated as secrets. Scripts in imported Postman collections are not run.
- OAuth client secrets go only to the token endpoint saved with them. OAuth tokens are bound to the server they were obtained for and are discarded when you change it.
- “Copy as curl” writes placeholders instead of your secrets.

## File transfers

SFTP transfers read and write only local files and folders you picked in a file dialog or dragged into the window.

## Connections and connection tests

Testing S3 or MongoDB connections needs an unlocked app, and errors do not reveal details about other machines.

- **S3:** cloud metadata addresses (`169.254.169.254` and similar) are always blocked. Before a saved connection reaches a private or local address for the first time (for example MinIO on your network), OwnShell asks you; the answer is remembered until the addresses the name resolves to change. Testing a new, unsaved endpoint needs HTTPS; plain HTTP works only for saved connections to private addresses you confirmed.
- **MongoDB in the database explorer:** connecting needs an unlocked app. Metadata addresses are refused for the start addresses (also after `mongodb+srv` lookup) and for replica-set members found by name; if a member is given as such an IP address, OwnShell ends the connection as soon as the driver tries to reach it. Private, local or SSH-tunnelled servers need a confirmation once per app start; it also covers private members of that replica set. Through an SSH tunnel, the SSH server resolves host names, so OwnShell can only check addresses and known names. Proxy options and external authentication mechanisms (AWS, Kerberos, OIDC) are not supported.
- **Database tools** open their own connections and resolve names themselves, so OwnShell cannot check every connection they make. `mongosh`, `psql`, `mysql` and `redis-cli` are checked once before they start (unlocked app, no metadata address, MongoDB's private-address confirmation). `mongodump` and `mongorestore` use the settings of the connection you opened in the database explorer, without a new check.

## What OwnShell does not do

- No account, no telemetry, no automatic crash reports. See [Privacy & network](../privacy).
- OwnShell cannot protect you from a compromised Mac: malware running as your user can read what you type and what the unlocked app shows.

## Reviews

In December 2026 an independent security review found 21 issues, three of them serious (database imports). 2.2.1 addresses them, and the fixes were reviewed again independently; the limits that remain are described on this page. The source code is public under GPL-3.0, so anyone can check it.
