# Sicherheit

OwnShell verwahrt Passwörter, Schlüssel und Tokens deiner Server. Diese Seite erklärt, wie sie geschützt sind, was OwnShell für dich prüft und wie du ein Problem meldest.

## Sicherheitslücke melden

Bitte melde Sicherheitsprobleme vertraulich über GitHub: Öffne das [OwnShell-Repository](https://github.com/SchildW3rk/OwnShell) und wähle **Security → Report a vulnerability**. Bitte kein öffentliches Issue mit Details. Du bekommst eine Antwort, und auf Wunsch wirst du in den Release-Notes genannt.

## Wie deine Geheimnisse gespeichert werden

- **Verschlüsselung:** Jedes Passwort, jeder Schlüssel, Token und jedes Zertifikat wird mit AES-256-GCM verschlüsselt, bevor es auf die Festplatte kommt.
- **Master-Passwort:** Der Schlüssel ist über scrypt (N = 2¹⁷, r = 8, p = 1) mit deinem Master-Passwort geschützt. Das macht es langsam und teuer, das Passwort aus einer kopierten Vault-Datei zu erraten. Vaults aus 2.2.0 oder älter werden beim nächsten Entsperren automatisch umgestellt.
- **Dateizugriff:** Die Vault-Datei (`ownshell.db`) und ihre Journal-Dateien kann nur dein Benutzerkonto lesen (Rechte 0600, Datenordner 0700). Gelöschte Werte werden in der Datei überschrieben.
- **Sperren:** Beim Sperren schließt OwnShell zwischengespeicherte S3-Verbindungen und bricht laufende OAuth-Anmeldungen ab. Host-Passwörter erreichen nie das App-Fenster; der Hintergrundprozess liest sie nur zum Verbinden.
- **Backups:** verschlüsselt mit AES-256-GCM, der Schlüssel kommt aus dem Backup-Passwort (scrypt, gleiche Stärke). Dateien über 64 MB oder solche, die entpackt mehr als 256 MB ergeben, werden abgelehnt.

## SSH

- **Server-Identität:** Beim ersten Verbinden zeigt OwnShell den SHA-256-Fingerprint des Servers und wartet auf dich, bevor es ein Passwort oder einen Schlüssel sendet. Vergleiche ihn mit dem Fingerprint, den dir dein Anbieter oder Admin nennt (`ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` auf dem Server). Das gilt für Terminals, Dateiübertragung, Tunnel, Docker, Datenbanken über SSH und jeden Jump-Host.
- **Geänderte Schlüssel** werden immer abgelehnt. Hat ein Server wirklich einen neuen Schlüssel, setze den gespeicherten Schlüssel in den Host-Einstellungen zurück; die nächste Verbindung fragt dann erneut.
- **System-Terminal:** Wenn OwnShell einen Schlüssel gespeichert hat, ist der macOS-Befehl `ssh` darauf festgelegt (OpenSSH 8.5 oder neuer). Ohne gespeicherten Schlüssel fragt `ssh` selbst, auch wenn deine `~/.ssh/config` etwas anderes sagt.
- **Verfahren:** OwnShell bietet nur aktuelle Verfahren an. SHA-1-Schlüsseltausch, DSA-Schlüssel und CBC-Verschlüsselung gibt es nicht mehr; sehr alte Server brauchen eventuell ein Update.

## Datenbank-Importe und Nur-Lesen-Verbindungen

- **Importe:** `.sql`-Dateien werden geprüft, bevor irgendetwas geändert wird. Dateien mit Client-Befehlen (`\!`, `system`, `\copy … program`, `\i`, `source` und Ähnliche) oder `COPY … PROGRAM` werden mit Zeilennummer abgelehnt, weil sie Programme auf deinem Mac oder dem Server starten könnten. Normale Ausgaben von `pg_dump` und `mysqldump` lassen sich wie gewohnt importieren. Trotzdem gilt: Importiere nur Dumps aus Quellen, denen du vertraust; ein Dump kann immer die Daten der Zieldatenbank ändern.
- **MongoDB:** Backup und Wiederherstellung geben das Passwort über eine private Datei oder stdin weiter, nie über die Kommandozeile, wo andere Benutzer es sehen könnten.
- **Nur-Lesen-Verbindungen** setzt die Datenbank durch (Nur-Lesen-Transaktionen, eine Anweisung pro Abfrage), zusätzlich prüft OwnShell. Den stärksten Schutz bietet ein Datenbank-Benutzer, der nur Leserechte hat; nutze einen solchen für Produktionsdaten.

## Gespeicherte API-Zugangsdaten

- Gespeicherte Tokens, Passwörter, API-Schlüssel und OAuth-Client-Secrets gehen nur an die Adresse und den Pfad, für die sie gespeichert wurden. Zeigt ein Request, der sie erbt, auf ein anderes Ziel, fragt OwnShell vorher.
- „Als curl kopieren“ schreibt Platzhalter statt deiner Geheimnisse.

## Verbindungstests

S3- und MongoDB-Verbindungen lassen sich nur bei entsperrter App testen. Cloud-Metadaten-Adressen (`169.254.169.254`) sind immer gesperrt. Neue S3-Endpunkte brauchen HTTPS; einfaches HTTP ist nur für gespeicherte Verbindungen zu lokalen oder privaten Adressen erlaubt, etwa MinIO im eigenen Netz.

## Was OwnShell nicht tut

- Kein Konto, keine Telemetrie, keine automatischen Absturzberichte. Siehe [Datenschutz & Netzwerk](../privacy).
- OwnShell kann dich nicht vor einem kompromittierten Mac schützen: Schadsoftware, die unter deinem Benutzer läuft, kann mitlesen, was du tippst und was die entsperrte App anzeigt.

## Prüfungen

Im Dezember 2026 hat ein unabhängiges Sicherheitsreview 21 Probleme gefunden, drei davon schwer (Datenbank-Importe). Alle sind in 2.2.1 behoben. Der Quellcode ist unter GPL-3.0 öffentlich, jeder kann ihn prüfen.
