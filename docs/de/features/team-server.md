# Team-Server

Ein Team-Server teilt **Hosts**, **SSH-Schlüssel**, **Snippets** und **Zugangsdaten** mit deinem Team. Ihr betreibt ihn selbst, zum Beispiel mit Docker auf einem Dev-Server, den alle im Firmennetz oder über ein VPN erreichen. Es gibt keine OwnShell-Cloud und kein Konto.

- Jeder Mac (und später jedes Handy) hat **einen eigenen Schlüssel**. Niemand teilt ein Passwort.
- **Admins** geben neue Geräte frei und legt pro Gerät fest: **Lesen**, **Lesen und ändern** oder **Lesen, ändern und löschen**.
- Der Server speichert nur **verschlüsselte und signierte** Daten. Er kann eure Einträge nicht lesen und nicht unbemerkt ändern.
- Jeder Mac behält eine vollständige Kopie und funktioniert offline. Abgeglichen wird, sobald der Server erreichbar ist.

Wenn du nur deine eigenen Macs abgleichen willst, reicht der [Geräte-Sync](/de/features/device-sync).

## Server starten

Du brauchst Docker auf einem Rechner, den dein Team erreicht. Aus einer Kopie des OwnShell-Repositorys:

```bash
cd apps/sync-hub
docker compose up -d
docker compose logs
```

Im Log steht ein **Einrichtungscode**, zum Beispiel `Setup code: 05SD-PNK5-YZFZ-X57E`. Er gilt, bis der Server eingerichtet ist.

- Der Server lauscht auf Port **7464** (TCP für die App, UDP, damit OwnShell ihn im Netzwerk findet).
- Seine Daten liegen im Docker-Volume `ownshell-hub`. Sichere dieses Volume.
- Die Compose-Datei nutzt Host-Networking, damit OwnShell den Server im lokalen Netzwerk findet (Linux). Ohne das veröffentlichst du Port 7464 und setzt `HUB_ADDRESS` auf die Adresse des Servers; dann findet OwnShell ihn trotzdem, oder du verbindest dich über die Adresse.
- Für Leute außerhalb des Firmennetzes nutzt du euer VPN oder das [eingebaute WireGuard-VPN](#optional-wireguard-vpn). Der Server braucht keine Domain und kein Zertifikat von außen: OwnShell merkt sich sein selbst signiertes Zertifikat.
- Stell den Server nicht offen ins Internet. Wer ihn erreicht, kann eine Beitrittsanfrage stellen; eine Anfrage verfällt nach einer Stunde und pro Adresse sind höchstens drei offen, aber nur euer VPN hält Fremde fern.

### Optional: WireGuard-VPN

Habt ihr noch kein VPN, startet die Compose-Datei eines neben dem Server (Linux):

```bash
VPN_HOST=vpn.example.com docker compose --profile vpn up -d
docker compose exec wireguard /app/show-peer phone
```

- `VPN_HOST` ist die öffentliche Adresse oder der Name des Rechners; leite im Router den UDP-Port **51820** dorthin weiter. Ohne `VPN_HOST` wird die öffentliche IP erkannt.
- Der zweite Befehl zeigt einen **QR-Code**. Scanne ihn mit der WireGuard-App auf dem Handy oder Laptop. `VPN_PEERS` (Standard `phone,laptop`) legt fest, welche Geräte eine Konfiguration bekommen; `show-peer laptop` zeigt die nächste.
- Über das VPN ist der Team-Server unter **10.13.13.1** erreichbar. Einladungslink und QR-Code enthalten auch diese Adresse, ein Gerät außerhalb des Büros nutzt sie also von selbst. Nur diese Adresse läuft durch den Tunnel, der übrige Verkehr des Geräts nicht.
- Die VPN-Schlüssel liegen im Docker-Volume `ownshell-vpn`.

## Team einrichten

1. Öffne in OwnShell **Sicherheit → Team-Server**. Server in deinem Netzwerk erscheinen unter **Team-Server in deinem Netzwerk**. Hinter einem VPN gibst du die Adresse unter **Über Adresse oder Einladungslink verbinden** ein.
2. Klicke auf **Einrichten**, gib einen Team-Namen und den Einrichtungscode aus dem Log ein.
3. Du bist jetzt **Admin**. Klicke auf **Geteilte Einträge wählen** und hake die Hosts, Schlüssel, Snippets und Zugangsdaten an.
4. Erstelle gleich einen **Wiederherstellungscode** (siehe [unten](#wenn-der-admin-mac-verloren-geht)). OwnShell erinnert dich daran, bis du es tust.

## Mac hinzufügen

1. Öffne auf dem neuen Mac **Sicherheit → Team-Server** und klicke neben dem Team auf **Beitreten**, oder verbinde dich mit dem Einladungslink aus **Mitglieder**.
2. Der neue Mac zeigt einen **Freigabecode**, zum Beispiel `C629-8G53`.
3. Öffne auf dem Mac eines Admins **Mitglieder**. Das neue Gerät wartet unter **Warten auf Freigabe** mit seinem Code. Vergleiche den Code (persönlich, am Telefon oder im Chat), wähle das Recht und klicke auf **Freigeben**.

Der neue Mac bekommt die geteilten Einträge innerhalb weniger Sekunden.

**Vergleiche immer den Code.** Er ergibt sich aus dem Schlüssel des neuen Geräts, dem Zertifikat des Servers und dem Team-Schlüssel. Versucht sich jemand dazwischen an seiner Stelle anzumelden, sind die Codes verschieden.

### Handys

**Mitglieder** zeigt die Einladung auch als **QR-Code**. Die OwnShell-App fürs Handy wird damit demselben Team beitreten; die Desktop-App nimmt denselben Link an.

## Rechte

| Recht | Darf |
| --- | --- |
| Lesen | geteilte Einträge nutzen und kopieren |
| Lesen und ändern | zusätzlich geteilte Einträge anlegen und bearbeiten |
| Lesen, ändern und löschen | zusätzlich geteilte Einträge für alle löschen |
| Admin | alles, dazu Geräte freigeben, Rechte ändern und den Wiederherstellungscode erstellen |

Der Server lehnt Änderungen ab, die ein Gerät nicht machen darf, und jeder andere Mac prüft noch einmal nach. Auf einem Mac ohne das Recht wird eine lokale Änderung beim nächsten Abgleich zurückgenommen, und OwnShell sagt Bescheid.

Wird ein Recht verringert oder ein Gerät entfernt, bekommt das Team einen **neuen Schlüssel**: Der Mac des Admins verschlüsselt und signiert alle Einträge neu.

Ein Team kann **mehrere Admins** haben: Wähle **Admin**, wenn du ein Gerät freigibst oder sein Recht änderst. Mach nur Leute zum Admin, denen du vertraust: Ein Admin darf alles, und ein früherer Admin kennt weiterhin den Signaturschlüssel des Teams (der Server nimmt seine Änderungen aber nicht mehr an).

## So funktioniert der Abgleich

- OwnShell gleicht ab, solange es entsperrt ist: jede Minute, bei **Jetzt abgleichen** und nachdem du einen Eintrag auswählst.
- Ändern zwei Personen denselben Eintrag, bleibt die erste Änderung im Team, und die andere Version bleibt als **persönliche Kopie** auf dem Mac dieser Person. Es geht nichts verloren.
- Nur die geteilten Felder werden abgeglichen. Favoriten, Seitenleisten-Ordner und der gespeicherte Host-Key bleiben auf jedem Mac.
- Ein Host mit Schlüssel wird nur zusammen mit diesem Schlüssel geteilt. OwnShell teilt Schlüssel nie automatisch.

## Gerät entfernen

Klicke unter **Mitglieder** auf **Entfernen**. Das Gerät verliert den Zugriff, das Team bekommt einen neuen Schlüssel, und die Kopien der geteilten Einträge auf dem Gerät werden beim nächsten Abgleich gelöscht. Was das Gerät schon gesehen hat, kann es weiterhin kennen: Ändere geteilte Passwörter und Schlüssel, wenn jemand geht.

**Verlassen** auf dem eigenen Mac eines Mitglieds behält seine Kopien als persönliche Einträge; das Gerät bleibt eingetragen, bis ein Admin es entfernt.

## Sicherheit

- Geräte nutzen Ed25519-Schlüssel für Signaturen und X25519, um den Team-Schlüssel zu empfangen. Einträge sind mit AES-256-GCM verschlüsselt.
- Die Mitgliederliste ist mit dem Signaturschlüssel des Teams signiert, den nur Admins haben. Der Server kann keine Geräte hinzufügen und keine Rechte ändern.
- OwnShell merkt sich die neueste Mitgliederliste und lehnt eine ältere ab.
- Verbindungen nutzen TLS 1.3, das Zertifikat des Servers wird beim Beitritt gemerkt.
- Die Geräteschlüssel liegen auf deinem Mac, verschlüsselt mit deinem Master-Passwort. Nach einem [Zurücksetzen des Master-Passworts](/de/getting-started#wiederherstellungsschlussel-sichern) werden die geteilten Einträge entfernt, und der Mac muss neu beitreten.

## Wenn der Admin-Mac verloren geht

Mac kaputt oder gestohlen? Mit dem **Wiederherstellungscode** übernimmt ein neuer Mac das Team:

1. Öffne auf dem Mac eines Admins **Mitglieder** und klicke auf **Wiederherstellungscode erstellen**. Bewahre den Code (8 Gruppen wie `AH3N-5ETP-…`) im Passwortmanager auf oder drucke ihn aus und lege ihn sicher ab. Er wird nur einmal angezeigt; OwnShell speichert ihn nicht. **Neuen Code erstellen** ersetzt ihn, der alte gilt dann nicht mehr.
2. Sind alle Admin-Macs verloren: Öffne auf einem neuen Mac **Sicherheit → Team-Server**, klicke beim Team auf **Beitreten** und dann auf **Ich habe einen Wiederherstellungscode**. Gib den Code ein und klicke auf **Wiederherstellen**. Der neue Mac wird Admin und bekommt alle geteilten Einträge.
3. Öffne **Mitglieder** und **entferne** den verlorenen Mac. Das Team bekommt einen neuen Schlüssel, der verlorene Mac kann neue Änderungen nicht mehr lesen.

Wer den Wiederherstellungscode hat, kann das Team verwalten. Behandle ihn wie das Root-Passwort eines Servers. Ein zweiter Admin-Mac ist ebenfalls ein Backup.

Die Daten selbst sind auch ohne Code sicher: Jedes Mitglied hat eine vollständige Kopie, und der Server behält die verschlüsselten Einträge. Sichere zusätzlich das Docker-Volume des Servers.

Grenzen dieser Version: ein Team pro Server.
