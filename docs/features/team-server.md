# Team server

A team server shares **hosts**, **SSH keys**, **snippets** and **logins** with your team. You run it yourself, for example with Docker on a dev server that everyone reaches in the office network or over a VPN. There is no OwnShell cloud and no account.

- Every Mac (and later every phone) has **its own key**. Nobody shares a password.
- **Admins** approve new devices and decides per device: **read**, **read and change**, or **read, change and delete**.
- The server only stores **encrypted and signed** data. It cannot read your items and cannot change them unnoticed.
- Every Mac keeps a full copy and works offline. Changes sync when the server is reachable.

To keep only your own Macs in sync, [device sync](/features/device-sync) is enough.

## Start the server

You need Docker on a machine that your team can reach. From a copy of the OwnShell repository:

```bash
cd apps/sync-hub
docker compose up -d
docker compose logs
```

The log shows a **setup code**, for example `Setup code: 05SD-PNK5-YZFZ-X57E`. It is valid until the server is set up.

- The server listens on port **7464** (TCP for the app, UDP so OwnShell finds it in the network).
- Its data lives in the Docker volume `ownshell-hub`. Back up that volume.
- The compose file uses host networking so that OwnShell finds the server in the local network (Linux). Without it, publish port 7464 and set `HUB_ADDRESS` to the server's address; OwnShell then still finds it, or you connect by address.
- For people outside the office network, use your VPN or the [built-in WireGuard VPN](#optional-wireguard-vpn). The server itself needs no domain and no certificate from outside: OwnShell pins its self-signed certificate.
- Do not put the server on the open internet. Anyone who reaches it can ask to join; a request expires after an hour and one address can have at most three open, but only your VPN keeps strangers out.

### Optional: WireGuard VPN

If you have no VPN yet, the compose file can start one next to the server (Linux):

```bash
VPN_HOST=vpn.example.com docker compose --profile vpn up -d
docker compose exec wireguard /app/show-peer phone
```

- `VPN_HOST` is the public address or name of the machine; forward UDP port **51820** to it in your router. Without `VPN_HOST`, the public IP is detected.
- The second command shows a **QR code**. Scan it with the WireGuard app on the phone or laptop. `VPN_PEERS` (default `phone,laptop`) sets which devices get a configuration; `show-peer laptop` shows the next one.
- Over the VPN the team server is at **10.13.13.1**. The invite link and QR code contain this address too, so a device that is away from the office uses it on its own. Only that address goes through the tunnel; the rest of the device's traffic does not.
- The VPN keys live in the Docker volume `ownshell-vpn`.

## Set up the team

1. In OwnShell, open **Security → Team server**. Servers in your network appear under **Team servers in your network**. Behind a VPN, enter the address under **Connect by address or invite link**.
2. Click **Set up**, enter a team name and the setup code from the log.
3. You are now an **admin**. Click **Choose shared items** and tick the hosts, keys, snippets and logins to share.
4. Create a **recovery code** right away (see [below](#if-the-admin-mac-is-lost)). OwnShell reminds you until you do.

## Add a Mac

1. On the new Mac, open **Security → Team server** and click **Join** next to the team, or connect with the invite link from **Members**.
2. The new Mac shows an **approval code**, for example `C629-8G53`.
3. On an admin's Mac, open **Members**. The new device waits under **Waiting for approval** with its code. Compare the code (in person, by phone or chat), choose the permission and click **Approve**.

The new Mac receives the shared items within a few seconds.

**Always compare the code.** It is derived from the new device's key, the server's certificate and the team key. If someone in between tried to join in its place, the codes differ.

### Phones

**Members** also shows the invite as a **QR code**. The OwnShell phone app will use it to join the same team; the desktop app accepts the same link.

## Permissions

| Permission | Can |
| --- | --- |
| Read | use and copy the shared items |
| Read and change | also add and edit shared items |
| Read, change and delete | also delete shared items for everyone |
| Admin | everything, plus approve devices, change permissions and create the recovery code |

The server refuses changes a device may not make, and every other Mac checks again. On a Mac without the permission, a local change is undone at the next sync and OwnShell says so.

Lowering a permission or removing a device gives the team a **new key**: the admin's Mac encrypts and signs every item again.

A team can have **several admins**: choose **Admin** when you approve a device or change its permission. Make only people admin you trust: an admin can do everything, and a former admin still knows the team's signing key (the server no longer accepts its changes).

## How syncing works

- OwnShell syncs while it is unlocked: every minute, when you click **Sync now**, and after you choose an item.
- If two people change the same item, the first change is kept for the team and the other version is kept as a **personal copy** on that person's Mac. Nothing is lost.
- Only the shared fields sync. Favorites, sidebar folders and the stored host key stay on each Mac.
- A host that uses a key is only shared together with that key. OwnShell never shares a key automatically.

## Remove a device

In **Members**, click **Remove**. The device loses access, the team gets a new key, and the device's copies of the shared items are deleted at its next sync. What the device has already seen can still be known: change shared passwords and keys when someone leaves.

**Leave** on a member's own Mac keeps its copies as personal items; the device stays listed until an admin removes it.

## Security

- Devices use Ed25519 keys for signatures and X25519 to receive the team key. Items are encrypted with AES-256-GCM.
- The member list is signed by the team's signing key, which only admins hold. The server cannot add devices or change permissions.
- OwnShell remembers the newest member list it has seen and refuses an older one.
- Connections use TLS 1.3 with the server's certificate pinned when you join.
- The device keys are stored on your Mac, encrypted with your master password. After a [master password reset](/getting-started#save-your-recovery-key) the shared items are removed and the Mac must join again.

## If the admin Mac is lost

Mac broken or stolen? With the **recovery code** a new Mac takes over the team:

1. On an admin's Mac, open **Members** and click **Create recovery code**. Store the code (8 groups like `AH3N-5ETP-…`) in your password manager or print it and keep it somewhere safe. It is shown only once; OwnShell does not keep it. **Create new code** replaces it, and the old one stops working.
2. When every admin Mac is lost: on a new Mac, open **Security → Team server**, click **Join** next to the team, then **I have a recovery code**. Enter the code and click **Restore**. The new Mac becomes admin and receives all shared items.
3. Open **Members** and **remove** the lost Mac. The team gets a new key, so the lost Mac can no longer read new changes.

Whoever has the recovery code can manage the team. Treat it like the master password of a server. A second admin Mac is a backup too.

The data itself is safe without the code: every member keeps a full copy, and the server keeps the encrypted items. Back up the server's Docker volume as well.

Limits of this version: one team per server.
