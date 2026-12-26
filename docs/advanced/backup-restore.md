# Backup & restore

Backups are in **Settings → Data & Backup**. A backup is a single encrypted file you can store anywhere, for example to move OwnShell to a new Mac.

![Create and restore a backup with the list of included data expanded](/screenshots/backup-en.png)

## What is included

- SSH hosts with their credentials, SSH keys (private keys and passphrases)
- Tunnels and snippets
- S3 connections, database connections and saved MongoDB queries
- Vault credentials and environments
- Projects
- Operational notes, including orphaned ones
- API collections, requests and global API variables
- Sidebar folders

**Not included**: app settings and your master password.

After restoring, select the original collection and choose [Query Builder → Open](/features/databases#query-builder). Restoring an older backup without a saved queries section leaves your existing drafts untouched.

## Export

1. Unlock OwnShell and choose **Settings → Data & Backup → Create backup**.
2. Enter a **backup password** (at least 4 characters). It is separate from your master password.
3. Confirm the password and choose **Save file…**. The default file name is `ownshell-backup-YYYY-MM-DD.ownshell-vault`.

Secrets are decrypted with your master key and re-encrypted with the backup password. The file is compressed and encrypted with AES-256-GCM, with a key derived from the backup password via scrypt.

::: tip
Use a strong backup password: anyone with the file and the password can read all your credentials.
:::

## Import

1. Open **Settings → Data & Backup → Restore**.
2. Enter the backup password and click **Choose file…**.
3. Confirm the overwrite and select the backup file. The restore starts immediately.

::: danger Import replaces your data
An import **replaces** the matching data in OwnShell; it does not merge. It runs in a single transaction: if anything fails, nothing is changed. Data types that the backup does not contain (from older versions) stay untouched. Backups made by a newer OwnShell version are rejected.
:::
