# App Store listing: OwnShell for iPhone 1.0

Texts to paste into App Store Connect. Limits in brackets are Apple's.
Demo credentials for the review are NOT stored here; they live in App Store Connect only.

## App information

| Field | Value |
| --- | --- |
| Name [30] | OwnShell |
| Bundle ID | com.ownshell.ios |
| SKU | ownshell-ios |
| Primary category | Developer Tools |
| Secondary category | Utilities |
| Price | Free (no in-app purchases) |
| Availability | All countries (check the France encryption note below) |
| Copyright | 2026 René Schober |
| Support URL | https://ownshell.app/docs/ |
| Marketing URL | https://ownshell.app/ |
| Privacy policy URL | https://ownshell.app/privacy |
| Trader status (EU DSA) | Not a trader |

## English (primary)

**Subtitle [30]:** SSH, files and Docker for teams

**Promotional text [170]:**
Your team's servers in your pocket. Join your self-hosted OwnShell team server, open a terminal, browse files and follow Docker logs. No account, no OwnShell cloud.

**Description [4000]:**
OwnShell for iPhone connects you to your servers over SSH: open a terminal, manage files and follow Docker logs, also through jump hosts.

Use it on its own with your own hosts and SSH keys, or join your team's self-hosted OwnShell team server to get the hosts, keys, snippets and logins your team shares.

TERMINAL
• Full terminal with a keyboard bar for Esc, Ctrl, Tab and arrow keys
• Password and SSH key login (Ed25519, ECDSA, RSA), jump hosts
• Server keys are checked before any password or key is sent

FILES
• Browse, upload, create and delete files and folders over SFTP

DOCKER
• See containers on a host and follow their logs live

TEAM SERVER
• Join by scanning the invite QR code from OwnShell on the Mac
• Every iPhone has its own key; the team admin approves it and decides what it may do
• Shared items are end-to-end encrypted and signed; the server cannot read them
• Works offline with the last synced copy

PRIVATE BY DESIGN
• No account, no tracking, no analytics, no ads
• Your hosts, keys and passwords stay on your iPhone, protected by the Keychain and Face ID
• Free and open source (GPL-3.0)

The team server runs on your own machine (Docker). OwnShell for Mac is a free download at ownshell.app.

**Keywords [100]:** ssh,sftp,terminal,docker,devops,server,sysadmin,team,vault,keys

## Deutsch

**Untertitel [30]:** SSH, Dateien und Docker im Team

**Werbetext [170]:**
Die Server deines Teams in der Tasche. Tritt deinem selbst betriebenen OwnShell-Team-Server bei, öffne ein Terminal, verwalte Dateien und verfolge Docker-Logs. Ohne Konto.

**Beschreibung [4000]:**
OwnShell für iPhone verbindet dich per SSH mit deinen Servern: Terminal öffnen, Dateien verwalten und Docker-Logs live verfolgen, auch über Jump-Hosts.

Nutze die App allein mit deinen eigenen Hosts und SSH-Schlüsseln, oder tritt dem selbst betriebenen OwnShell-Team-Server deines Teams bei und erhalte die Hosts, Schlüssel, Snippets und Logins, die dein Team teilt.

TERMINAL
• Vollwertiges Terminal mit Tastenleiste für Esc, Ctrl, Tab und Pfeiltasten
• Anmeldung per Passwort oder SSH-Schlüssel (Ed25519, ECDSA, RSA), Jump-Hosts
• Der Server-Schlüssel wird geprüft, bevor ein Passwort oder Schlüssel gesendet wird

DATEIEN
• Dateien und Ordner per SFTP durchsuchen, hochladen, anlegen und löschen

DOCKER
• Container eines Hosts sehen und ihre Logs live verfolgen

TEAM-SERVER
• Beitreten per QR-Code aus OwnShell auf dem Mac
• Jedes iPhone hat einen eigenen Schlüssel; der Team-Admin bestätigt es und legt die Rechte fest
• Geteilte Einträge sind Ende-zu-Ende verschlüsselt und signiert; der Server kann sie nicht lesen
• Funktioniert offline mit der zuletzt abgeglichenen Kopie

PRIVAT VON GRUND AUF
• Kein Konto, kein Tracking, keine Analyse, keine Werbung
• Hosts, Schlüssel und Passwörter bleiben auf deinem iPhone, geschützt durch Schlüsselbund und Face ID
• Kostenlos und Open Source (GPL-3.0)

Der Team-Server läuft auf deinem eigenen Rechner (Docker). OwnShell für Mac gibt es kostenlos auf ownshell.app.

**Keywords [100]:** ssh,sftp,terminal,docker,devops,server,admin,team,tresor,schlüssel

## App privacy (App Store Connect → App Privacy)

- Data collection: **No, we do not collect data from this app.**
- Result on the store page: "Data Not Collected".

## Age rating

Answer **None / No** to every question. There is no unrestricted web access (no browser) and no user-generated content shared through OwnShell. Result: 4+.

## Encryption (export compliance)

The app uses encryption: SSH, TLS, AES-GCM and Ed25519/X25519 through open-source libraries (swift-crypto, swift-nio-ssh). It uses only standard algorithms and no proprietary encryption, and the source is public on GitHub.
In App Store Connect: "Does your app use encryption?" → **Yes**. Then "Does your app qualify for any of the exemptions…" → choose the standard-algorithms option.
France: distribution in France can need an extra declaration for encryption. If in doubt, leave France out for 1.0 or ask an advisor. This is a pointer, not legal advice.

## App Review notes (template; the password and invite go into App Store Connect only)

The demo environment and how to start it: `review-demo/README.md`.

OwnShell is a client for servers the user runs themselves (SSH servers and a self-hosted OwnShell team server). There is no OwnShell account.

To test without your own server, we run a demo environment:

1. Own host (terminal, files, Docker):
   Hosts tab → "+" → Host `46.62.137.241`, port `2222`, user `demo`, password `<password>`.
   Confirm the server key when asked, then open Terminal, Files or Docker.
2. Team server: scan or paste this invite: `<invite link>`.
   The demo team approves new devices automatically with read access within about 10 seconds. You then see the shared host "demo-server".

The demo server is isolated and contains only sample data; its Docker containers are simulated.
NSAllowsArbitraryLoads: OwnShell connects to self-hosted team servers by IP address or local hostname. These use self-signed TLS certificates that the app pins on first join, so their addresses cannot be listed in advance. No plain-HTTP requests are made.
Camera: used only to scan the team invite QR code.
Local network: used to reach team servers and SSH hosts in the user's network.
