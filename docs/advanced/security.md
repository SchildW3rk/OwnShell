# Security

OwnShell keeps your servers' passwords, keys and tokens. This page explains how they are protected, what OwnShell checks for you, and how to report a problem.

## Reporting a vulnerability

Please report security problems privately through GitHub: open the [OwnShell repository](https://github.com/SchildW3rk/OwnShell), go to **Security → Report a vulnerability**. Do not open a public issue with details. You will get an answer, and the fix is credited in the release notes if you wish.

## How your secrets are stored

- **Vault encryption:** every password, key, token and certificate is encrypted with AES-256-GCM before it is written to disk.
- **Master password:** the encryption key is protected by your master password through scrypt (N = 2¹⁷, r = 8, p = 1). This makes guessing the password from a copied vault file slow and expensive. Vaults created with 2.2.0 or older are upgraded automatically the next time you unlock.
- **File access:** the vault file (`ownshell.db`) and its journal files can only be read by your user account (mode 0600, data folder 0700). Deleted values are overwritten in the file.
- **Locking:** when OwnShell locks, cached S3 connections are closed and pending OAuth sign-ins are stopped. Host passwords never reach the app window; the background process reads them only to connect.
- **Backups:** encrypted with AES-256-GCM under a key derived from the backup password (scrypt, same cost). Files larger than 64 MB, or that unpack to more than 256 MB, are refused.

## SSH

- **Server identity:** the first time you connect to a server, OwnShell shows its SHA-256 fingerprint and waits for you before sending any password or key. Compare it with the fingerprint your provider or admin gives you (`ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` on the server). This applies to terminals, file transfer, tunnels, Docker, databases over SSH and every jump host.
- **Changed keys** are always refused. If a server really got a new key, reset the stored key in the host settings; the next connection asks again.
- **System terminal:** when OwnShell has a stored key, the macOS `ssh` command is pinned to it (OpenSSH 8.5 or newer). Without a stored key, `ssh` asks you itself, even if your `~/.ssh/config` says otherwise.
- **Algorithms:** OwnShell offers only current algorithms. SHA-1 key exchange, DSA keys and CBC ciphers are not offered, so very old servers may need an update.

## Database imports and read-only connections

- **Imports:** `.sql` files are checked before anything is changed. Files that contain client commands (`\!`, `system`, `\copy … program`, `\i`, `source` and similar) or `COPY … PROGRAM` are refused with the line number, because they could run programs on your Mac or on the server. Regular `pg_dump` and `mysqldump` output imports normally. Still: only import dumps from sources you trust; a dump can always change the data in the database you restore into.
- **MongoDB:** backup and restore pass the password through a private file or stdin, never on the command line where other users could see it.
- **Read-only connections** are enforced by the database (read-only transactions, one statement per query) and by a check in OwnShell. The strongest protection is a database user that only has read rights; use one for production data.

## Saved API credentials

- Saved tokens, passwords, API keys and OAuth client secrets are sent only to the address and path they were saved for. If a request that inherits them points somewhere else, OwnShell asks first.
- “Copy as curl” writes placeholders instead of your secrets.

## Connection tests

Testing S3 or MongoDB connections needs an unlocked app. Cloud metadata addresses (`169.254.169.254`) are always blocked. New S3 endpoints must use HTTPS; plain HTTP is allowed only for saved connections to local or private addresses, such as MinIO on your network.

## What OwnShell does not do

- No account, no telemetry, no automatic crash reports. See [Privacy & network](../privacy).
- OwnShell cannot protect you from a compromised Mac: malware running as your user can read what you type and what the unlocked app shows.

## Reviews

In December 2026 an independent security review found 21 issues, three of them serious (database imports). All were fixed in 2.2.1. The source code is public under GPL-3.0, so anyone can check it.
