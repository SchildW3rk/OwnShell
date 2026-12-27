# Device sync

Device sync keeps **hosts**, **SSH keys**, **snippets** and **logins** the same on all your Macs. OwnShell needs no server and no account for this: it uses a folder that you already sync, for example with

- **iCloud Drive** or **Dropbox**,
- **Syncthing** in your local network,
- a **network share**,
- a private **Git repository**.

Everything in the folder is encrypted with a **sync password**. The sync tool, and anyone with access to the folder, only sees encrypted files.

Device sync is made for **your own Macs**: everyone with the folder and the sync password can read and change every synced item. To share with a team, with rights per person, use a [team server](/features/team-server).

## Set up a sync folder

1. On your first Mac, open **Security → Device sync** and click **Set up sync folder**.
2. Enter a name, choose an empty folder that your sync tool copies to your other Macs, and set a sync password (at least 8 characters).
3. Click **Choose synced items** and tick the hosts, keys, snippets and logins to sync.

## Connect another Mac

Wait until your sync tool has copied the folder, then open **Security → Device sync → Connect sync folder**, choose the folder and enter the sync password. The synced items appear in your sidebar and vault next to your personal ones.

## How syncing works

- OwnShell syncs while it is unlocked: every minute, when you click **Sync now**, and after you choose an item.
- OwnShell only reads and writes the folder. Moving the files between Macs is up to your sync tool. With Git, `git pull` before and `git add -A && git commit && git push` after working on synced items.
- Each item is one file in `items/`, so Git merges stay clean.
- Edits, deletions and new items go both ways. If an item is changed on two Macs, the newer change wins and OwnShell tells you. An edit wins over a deletion.
- Only the shared fields sync. Favorites, sidebar folders and the stored host key stay on each Mac.

Untick an item in **Choose synced items** to stop syncing it: it is removed on the other Macs and stays on this Mac as a personal item.

## SSH keys

A synced host that uses a key needs that key to be synced too. OwnShell never syncs a key automatically. A host whose key is not synced stays on this Mac, and OwnShell says so.

## Security

- Each item is encrypted with AES-256-GCM and bound to its sync folder and item ID. The key is derived from the sync password with scrypt.
- Files in the folder are checked before use: wrong names, links, oversized or damaged files and conflict copies from sync tools are skipped and reported.
- Synced items never overwrite your personal items.
- The sync password is stored on your Mac, encrypted with your master password.

## Disconnect

**Disconnect** keeps the synced items on this Mac as personal items and does not change the folder or your other Macs.

A [master password reset with the recovery key](/getting-started#save-your-recovery-key) removes the synced items from this Mac. Enter the sync password again and they come back from the folder.
