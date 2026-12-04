# Team-Vaults

Ein Team-Vault teilt **Hosts**, **SSH-Schlüssel**, **Snippets** und **Zugangsdaten** mit anderen oder zwischen deinen eigenen Macs. OwnShell braucht dafür keinen Server und kein Konto: Der Team-Vault ist ein Ordner, den du ohnehin synchronisierst, zum Beispiel mit

- einem **Git-Repository** (privat, auf GitHub, GitLab, Gitea oder deinem eigenen Server),
- **Syncthing** im lokalen Netzwerk,
- **iCloud Drive**, **Dropbox** oder einem **Netzlaufwerk**.

Alles im Ordner ist mit einem **Team-Passwort** verschlüsselt. Das Sync-Werkzeug und alle mit Zugriff auf den Ordner sehen nur verschlüsselte Dateien.

## Team-Vault anlegen

1. Öffne **Vault → Team-Vaults** und klicke auf **Team-Vault anlegen**.
2. Gib einen Namen ein, wähle einen leeren Ordner, den dein Team synchronisiert, und lege ein Team-Passwort fest (mindestens 8 Zeichen).
3. Klicke auf **Geteilte Einträge wählen** und hake die Hosts, Schlüssel, Snippets und Zugangsdaten an, die geteilt werden sollen.

Gib das Team-Passwort persönlich oder über einen Passwortmanager weiter, nie im selben Ordner.

## Team-Vault beitreten

Hol dir den synchronisierten Ordner auf deinen Mac (zum Beispiel per `git clone`), öffne **Vault → Team-Vaults → Team-Vault beitreten**, wähle den Ordner und gib das Team-Passwort ein. Die geteilten Einträge erscheinen in Seitenleiste und Vault neben deinen persönlichen.

## So funktioniert der Abgleich

- OwnShell gleicht ab, solange es entsperrt ist: jede Minute, bei **Jetzt abgleichen** und nachdem du einen Eintrag teilst.
- OwnShell liest und schreibt nur den Ordner. Den Transport zwischen den Macs übernimmt dein Sync-Werkzeug. Mit Git heißt das: vor der Arbeit `git pull`, danach `git add -A && git commit && git push`.
- Jeder Eintrag ist eine eigene Datei in `items/`, damit Git-Merges sauber bleiben.
- Änderungen, Löschungen und neue Einträge gehen in beide Richtungen. Ändern zwei Personen denselben Eintrag, gewinnt die neuere Änderung, und OwnShell sagt Bescheid. Eine Änderung gewinnt gegen eine Löschung.
- Nur die geteilten Felder werden abgeglichen. Favoriten, Seitenleisten-Ordner und der gespeicherte Host-Key bleiben auf deinem Mac.

Hakst du einen Eintrag unter **Geteilte Einträge wählen** ab, wird er nicht mehr geteilt: Bei den anderen verschwindet er, bei dir bleibt er als persönlicher Eintrag.

## SSH-Schlüssel

Ein geteilter Host mit Schlüssel braucht diesen Schlüssel im selben Team. OwnShell teilt Schlüssel nie automatisch: Wer einen Schlüssel teilt, gibt allen Mitgliedern den privaten Schlüssel. Teile also nur Schlüssel, die für das Team gedacht sind. Ein Host mit persönlichem Schlüssel wird nicht geteilt, und OwnShell weist darauf hin.

## Sicherheit

- Jeder Eintrag ist mit AES-256-GCM verschlüsselt und an Team und Eintrags-ID gebunden. Der Schlüssel wird mit scrypt aus dem Team-Passwort abgeleitet.
- Dateien im Ordner werden vor der Verwendung geprüft: falsche Namen, Verknüpfungen, zu große oder beschädigte Dateien und Konfliktkopien von Sync-Werkzeugen werden übersprungen und gemeldet.
- Geteilte Einträge überschreiben nie deine persönlichen Einträge.
- Das Team-Passwort liegt auf deinem Mac, verschlüsselt mit deinem Master-Passwort.

**Wer das Team-Passwort kennt, kann alle geteilten Einträge lesen und ändern.** Rechte pro Person gibt es nicht. Verlässt jemand das Team, leg einen neuen Team-Vault mit neuem Passwort an und ändere die geteilten Passwörter und Schlüssel.

## Team-Vault verlassen

**Verlassen** behält deine Kopien als persönliche Einträge und ändert weder den Ordner noch etwas bei den anderen.

Ein [Zurücksetzen mit dem Wiederherstellungsschlüssel](/de/getting-started#wiederherstellungsschlussel-sichern) entfernt die geteilten Einträge von deinem Mac (die anderen behalten sie). Gib das Team-Passwort erneut ein, dann kommen sie aus dem Ordner zurück.
