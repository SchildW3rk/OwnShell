# Installation & erster Start

OwnShell ist eine Desktop-App für macOS auf **Apple Silicon** (M1 oder neuer). Builds für Windows oder Linux gibt es nicht.

## Installation

1. Lade die aktuelle `.dmg` von [ownshell.app](https://ownshell.app/) herunter.
2. Öffne die `.dmg` und zieh **OwnShell** in **Programme**.
3. Starte OwnShell aus Programme oder dem Launchpad.

Release-Builds sind von Apple signiert und notarisiert, macOS öffnet sie ohne Zusatzschritte.

## Master-Passwort anlegen

Beim ersten Start fragt OwnShell nach einem **Master-Passwort**. Damit werden die Secrets verschlüsselt, die OwnShell speichert: Host-Passwörter, SSH-Schlüssel, Datenbank- und S3-Zugangsdaten, Vault-Einträge, als Secret markierte Variablen im API-Client, Tokens, Passwörter, API-Keys und OAuth-Client-Secrets in den **Auth**-Feldern eines Requests, OAuth-Tokens und Cookies.

Das Passwort braucht mindestens 8 Zeichen mit einem Großbuchstaben, einem Kleinbuchstaben und einer Ziffer.

### Wiederherstellungsschlüssel sichern

Danach zeigt OwnShell einmalig einen **Wiederherstellungsschlüssel** im Format `XXXX-XXXX-XXXX-XXXX-XXXX-XXXX`. Kopier ihn in einen Passwortmanager, bestätige die Checkbox und mach weiter.

::: warning Es gibt keinen anderen Weg zurück
Wenn du das Master-Passwort vergisst, kannst du nur mit dem Wiederherstellungsschlüssel ein neues setzen. Ohne ihn kann niemand (auch wir nicht) deine Daten entsperren.

Ein Zurücksetzen mit dem Wiederherstellungsschlüssel behält Hosts und Verbindungseinstellungen, **löscht aber alle gespeicherten Secrets**: Passwörter, private Schlüssel, Passphrasen, API-Tokens, Cookies und Betriebsnotizen. Diese gibst du danach neu ein. Einträge aus dem [Geräte-Sync](/de/features/device-sync) oder von einem [Team-Server](/de/features/team-server) werden stattdessen entfernt und kommen zurück, sobald du das Sync-Passwort erneut eingibst oder diesen Mac wieder mit dem Team verbindest.
:::

Eine Funktion „Master-Passwort ändern“ gibt es derzeit nicht. Für ein neues Passwort: [Backup](/de/advanced/backup-restore) anlegen und über den Wiederherstellungsschlüssel zurücksetzen.

### So sind deine Daten geschützt

- Ein zufälliger Schlüssel ist über scrypt (N = 2¹⁷, r = 8, p = 1, zufälliger Salt) mit deinem Master-Passwort geschützt. Vaults aus 2.2.0 oder älter behalten ihren Schlüssel, der beim nächsten Entsperren auf den neuen Schutz umgestellt wird.
- Secrets werden mit **AES-256-GCM** verschlüsselt, bevor sie in die lokale Datenbank geschrieben werden.
- Der Schlüssel liegt nur im Arbeitsspeicher, solange OwnShell entsperrt ist, und wird beim Sperren gelöscht.

## Sperren und Auto-Sperre

- Klick im Header auf **Sperren**, um OwnShell jederzeit zu sperren.
- OwnShell sperrt sich nach einer Zeit ohne Tastatur- oder Mausaktivität. Standard sind **5 Minuten**; ändern kannst du das (1–60 Minuten) unter **Einstellungen → Allgemein → Sicherheit → Auto-Sperre**.
- OwnShell sperrt sich immer, wenn dein Mac in den Ruhezustand geht oder der Bildschirm gesperrt wird.

Nach jedem Neustart entsperrst du mit deinem Master-Passwort.

## Updates

OwnShell sucht kurz nach dem Start und danach alle 30 Minuten nach Updates. Unter **Einstellungen → Allgemein → Updates** legst du fest, ob Updates automatisch heruntergeladen werden (standardmäßig aus). Ein heruntergeladenes Update wird beim Beenden installiert oder sofort über **Jetzt installieren**.

## Nächste Schritte

- [Mit deinem ersten Server verbinden](/de/features/ssh)
- [Dateien per SFTP durchsuchen](/de/features/files)
- [Secrets im Vault speichern](/de/features/vault)
- [Deinen ersten API-Request senden](/de/features/api-client)
