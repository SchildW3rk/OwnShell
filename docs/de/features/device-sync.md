# Geräte-Sync

Der Geräte-Sync hält **Hosts**, **SSH-Schlüssel**, **Snippets** und **Zugangsdaten** auf all deinen Macs gleich. OwnShell braucht dafür keinen Server und kein Konto, sondern nutzt einen Ordner, den du ohnehin synchronisierst, zum Beispiel mit

- **iCloud Drive** oder **Dropbox**,
- **Syncthing** im lokalen Netzwerk,
- einem **Netzlaufwerk**,
- einem privaten **Git-Repository**.

Alles im Ordner ist mit einem **Sync-Passwort** verschlüsselt. Das Sync-Werkzeug und alle mit Zugriff auf den Ordner sehen nur verschlüsselte Dateien.

Der Geräte-Sync ist für **deine eigenen Macs** gedacht: Wer den Ordner und das Sync-Passwort hat, kann alle abgeglichenen Einträge lesen und ändern. Zum Teilen im Team mit Rechten pro Person nimm einen [Team-Server](/de/features/team-server).

## Sync-Ordner einrichten

1. Öffne auf deinem ersten Mac **Sicherheit → Geräte-Sync** und klicke auf **Sync-Ordner einrichten**.
2. Gib einen Namen ein, wähle einen leeren Ordner, den dein Sync-Werkzeug auf deine anderen Macs kopiert, und lege ein Sync-Passwort fest (mindestens 8 Zeichen).
3. Klicke auf **Abgeglichene Einträge wählen** und hake die Hosts, Schlüssel, Snippets und Zugangsdaten an.

## Weiteren Mac verbinden

Warte, bis dein Sync-Werkzeug den Ordner kopiert hat, öffne dann **Sicherheit → Geräte-Sync → Sync-Ordner verbinden**, wähle den Ordner und gib das Sync-Passwort ein. Die abgeglichenen Einträge erscheinen in Seitenleiste und Vault neben deinen persönlichen.

## So funktioniert der Abgleich

- OwnShell gleicht ab, solange es entsperrt ist: jede Minute, bei **Jetzt abgleichen** und nachdem du einen Eintrag auswählst.
- OwnShell liest und schreibt nur den Ordner. Den Transport zwischen den Macs übernimmt dein Sync-Werkzeug. Mit Git heißt das: vorher `git pull`, danach `git add -A && git commit && git push`.
- Jeder Eintrag ist eine eigene Datei in `items/`, damit Git-Merges sauber bleiben.
- Änderungen, Löschungen und neue Einträge gehen in beide Richtungen. Wird ein Eintrag auf zwei Macs geändert, gewinnt die neuere Änderung, und OwnShell sagt Bescheid. Eine Änderung gewinnt gegen eine Löschung.
- Nur die geteilten Felder werden abgeglichen. Favoriten, Seitenleisten-Ordner und der gespeicherte Host-Key bleiben auf jedem Mac.

Hakst du einen Eintrag unter **Abgeglichene Einträge wählen** ab, verschwindet er auf den anderen Macs und bleibt hier als persönlicher Eintrag.

## SSH-Schlüssel

Ein abgeglichener Host mit Schlüssel braucht auch diesen Schlüssel im Abgleich. OwnShell gleicht Schlüssel nie automatisch ab. Ein Host, dessen Schlüssel nicht abgeglichen wird, bleibt auf diesem Mac, und OwnShell weist darauf hin.

## Sicherheit

- Jeder Eintrag ist mit AES-256-GCM verschlüsselt und an Sync-Ordner und Eintrags-ID gebunden. Der Schlüssel wird mit scrypt aus dem Sync-Passwort abgeleitet.
- Dateien im Ordner werden vor der Verwendung geprüft: falsche Namen, Verknüpfungen, zu große oder beschädigte Dateien und Konfliktkopien von Sync-Werkzeugen werden übersprungen und gemeldet.
- Abgeglichene Einträge überschreiben nie deine persönlichen Einträge.
- Das Sync-Passwort liegt auf deinem Mac, verschlüsselt mit deinem Master-Passwort.

## Trennen

**Trennen** behält die abgeglichenen Einträge als persönliche Einträge auf diesem Mac und ändert weder den Ordner noch deine anderen Macs.

Ein [Zurücksetzen mit dem Wiederherstellungsschlüssel](/de/getting-started#wiederherstellungsschlussel-sichern) entfernt die abgeglichenen Einträge von diesem Mac. Gib das Sync-Passwort erneut ein, dann kommen sie aus dem Ordner zurück.
