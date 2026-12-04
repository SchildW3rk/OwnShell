# Team vaults

A team vault shares **hosts**, **SSH keys**, **snippets** and **logins** with other people, or between your own Macs. OwnShell has no server and no account for this: the team vault is a folder that you already sync, for example with

- a **Git repository** (private, on GitHub, GitLab, Gitea or your own server),
- **Syncthing** in your local network,
- **iCloud Drive**, **Dropbox** or a **network share**.

Everything in the folder is encrypted with a **team password**. The sync tool, and anyone with access to the folder, only sees encrypted files.

## Create a team vault

1. Open **Vault → Team vaults** and click **Create team vault**.
2. Enter a name, choose an empty folder that your team syncs, and set a team password (at least 8 characters).
3. Click **Choose shared items** and tick the hosts, keys, snippets and logins to share.

Give the team password to your team in person or through a password manager, never in the same folder.

## Join a team vault

Get the synced folder onto your Mac (for example `git clone`), then open **Vault → Team vaults → Join team vault**, choose the folder and enter the team password. The shared items appear in your sidebar and vault next to your personal ones.

## How syncing works

- OwnShell syncs while it is unlocked: every minute, when you click **Sync now**, and after you share an item.
- OwnShell only reads and writes the folder. Moving the files between Macs is up to your sync tool. With Git, `git pull` before and `git add -A && git commit && git push` after working on shared items.
- Each item is one file in `items/`, so Git merges stay clean.
- Edits, deletions and new items go both ways. If two people change the same item, the newer change wins and OwnShell tells you. An edit wins over a deletion.
- Only the shared fields sync. Favorites, sidebar folders and the stored host key stay on your Mac.

Untick an item in **Choose shared items** to stop sharing it: it is removed for the others and stays on your Mac as a personal item.

## SSH keys

A shared host that uses a key needs that key to be shared with the same team. OwnShell never shares a key automatically: sharing a key gives every member its private key, so share only keys made for the team. A host whose key is personal is not shared, and OwnShell says so.

## Security

- Each item is encrypted with AES-256-GCM and bound to its team and item ID. The key is derived from the team password with scrypt.
- Files in the folder are checked before use: wrong names, links, oversized or damaged files and conflict copies from sync tools are skipped and reported.
- Shared items never overwrite your personal items.
- The team password is stored on your Mac, encrypted with your master password.

**Everyone with the team password can read and change every shared item.** There is no per-person access. When someone leaves the team, create a new team vault with a new password and change the shared passwords and keys.

## Leave a team vault

**Leave** keeps your copies as personal items and does not change the folder or the other members.

A [master password reset with the recovery key](/getting-started#save-your-recovery-key) removes the shared items from your Mac (the others keep them). Enter the team password again and they come back from the folder.
