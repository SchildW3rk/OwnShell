# Backup & Wiederherstellung

Backups findest du unter **Einstellungen → Daten & Backup**. Ein Backup ist eine einzelne verschlüsselte Datei, die du überall ablegen kannst, zum Beispiel um OwnShell auf einen neuen Mac umzuziehen.

![Backup erstellen und wiederherstellen mit aufgeklappter Inhaltsliste](/screenshots/backup-de.png)

## Was enthalten ist

- SSH-Hosts mit ihren Zugangsdaten, SSH-Schlüssel (private Schlüssel und Passphrasen)
- Tunnel und Snippets
- S3-Verbindungen, Datenbankverbindungen und gespeicherte MongoDB-Abfragen
- Vault-Zugangsdaten und Umgebungen
- Projekte
- Betriebsnotizen, auch verwaiste
- API-Collections, Requests und globale API-Variablen
- Ordner der Seitenleiste

**Nicht enthalten**: App-Einstellungen und dein Master-Passwort.

Nach der Wiederherstellung findest du gespeicherte Abfragen in der jeweiligen Collection unter [Query Builder → Öffnen](/de/features/databases#query-builder). Ein älteres Backup ohne Abfragebereich lässt deine vorhandenen Entwürfe unverändert.

## Export

1. Entsperre OwnShell und wähle **Einstellungen → Daten & Backup → Backup erstellen**.
2. Gib ein **Backup-Passwort** ein (mindestens 4 Zeichen). Es ist unabhängig von deinem Master-Passwort.
3. Bestätige das Passwort und wähle **Datei speichern …**. Der Standard-Dateiname ist `ownshell-backup-YYYY-MM-DD.ownshell-vault`.

Secrets werden mit deinem Master-Schlüssel entschlüsselt und mit dem Backup-Passwort neu verschlüsselt. Die Datei wird komprimiert und mit AES-256-GCM verschlüsselt, mit einem Schlüssel, der per scrypt aus dem Backup-Passwort abgeleitet wird.

::: tip
Nutze ein starkes Backup-Passwort: Wer die Datei und das Passwort hat, kann alle deine Zugangsdaten lesen.
:::

## Import

1. Öffne **Einstellungen → Daten & Backup → Wiederherstellen**.
2. Gib das Backup-Passwort ein und klicke auf **Datei auswählen …**.
3. Bestätige das Überschreiben und wähle die Backup-Datei. Die Wiederherstellung startet sofort.

::: danger Import ersetzt deine Daten
Ein Import **ersetzt** die entsprechenden Daten in OwnShell; er führt nichts zusammen. Er läuft in einer einzigen Transaktion: Schlägt etwas fehl, wird nichts verändert. Datentypen, die das Backup nicht enthält (aus älteren Versionen), bleiben unberührt. Backups einer neueren OwnShell-Version werden abgelehnt.
:::
