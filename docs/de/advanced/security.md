# Sicherheit

OwnShell verwahrt Passwörter, Schlüssel und Tokens deiner Server. Diese Seite erklärt, wie sie geschützt sind, was OwnShell für dich prüft und wie du ein Problem meldest.

## Sicherheitslücke melden

Bitte melde Sicherheitsprobleme vertraulich über GitHub: Öffne das [OwnShell-Repository](https://github.com/SchildW3rk/OwnShell) und wähle **Security → Report a vulnerability**. Bitte kein öffentliches Issue mit Details. Du bekommst eine Antwort, und auf Wunsch wirst du in den Release-Notes genannt.

## Wie deine Geheimnisse gespeichert werden

- **Verschlüsselung:** Gespeicherte Passwörter, Schlüssel, Tokens und Zertifikate werden mit AES-256-GCM verschlüsselt, bevor sie auf die Festplatte kommen.
- **Master-Passwort:** Der Schlüssel ist über scrypt (N = 2¹⁷, r = 8, p = 1) mit deinem Master-Passwort geschützt. Das macht es langsam und teuer, das Passwort aus einer kopierten Vault-Datei zu erraten. Vaults aus 2.2.0 oder älter werden beim nächsten Entsperren automatisch umgestellt.
- **Dateizugriff:** Unter macOS und Linux kann nur dein Benutzerkonto die Vault-Datei (`ownshell.db`), ihre Journal-Dateien und exportierte Backups lesen (Rechte 0600, Datenordner 0700); OwnShell setzt die Rechte bei jedem Start; erlaubt ein Dateisystem das nicht, protokolliert OwnShell das und startet trotzdem. Unter Windows schützen die Rechte deines Benutzerprofils. SQLite überschreibt gelöschte Werte in der Datenbankdatei. Eine Garantie ist das nicht: Journal-Dateien, SSD-Wear-Leveling und ältere Kopien (etwa Time Machine) können sie noch enthalten.
- **Sperren:** Beim Sperren schließt OwnShell zwischengespeicherte S3-Verbindungen, bricht laufende OAuth-Anmeldungen ab, und das Fenster vergisst die geladenen Daten. Offene Terminals und Verbindungen bleiben offen, bis du sie schließt. Host-Passwörter erreichen nie das App-Fenster; der Hintergrundprozess liest sie nur zum Verbinden.
- **Backups:** verschlüsselt mit AES-256-GCM, der Schlüssel kommt aus dem Backup-Passwort (scrypt, gleiche Stärke). Dateien über 64 MB oder solche, die entpackt mehr als 256 MB ergeben, werden abgelehnt.

## SSH

- **Server-Identität:** Beim ersten Verbinden zeigt OwnShell den SHA-256-Fingerprint des Servers in einem System-Dialog und wartet auf dich (bis zu zwei Minuten), bevor es ein Passwort oder einen Schlüssel sendet. Der Schlüssel wird nur für die angezeigte Adresse gespeichert. Schlüssel, die ältere Versionen gespeichert haben, bleiben gültig. Vergleiche ihn mit dem Fingerprint, den dir dein Anbieter oder Admin nennt (`ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` auf dem Server). Das gilt für das eingebaute SSH von OwnShell: Dateiübertragung, Tunnel, Docker, Datenbanken über SSH, das eingebaute Terminal und jeden Jump-Host. Für das native Terminal, das deinen `ssh`-Befehl startet, siehe unten.
- **Geänderte Schlüssel** werden immer abgelehnt. Hat ein Server wirklich einen neuen Schlüssel, setze den gespeicherten Schlüssel in den Host-Einstellungen zurück; die nächste Verbindung fragt dann erneut.
- **System-Terminal:** Wenn OwnShell einen Schlüssel gespeichert hat, ist der macOS-Befehl `ssh` darauf festgelegt (OpenSSH 8.5 oder neuer); geteilte Verbindungen (`ControlMaster`), DNS-Fingerprints und die Localhost-Ausnahme sind für diese Sitzung aus. Ohne gespeicherten Schlüssel prüft `ssh` deine `~/.ssh/known_hosts` und fragt bei unbekannten Servern, auch wenn deine `~/.ssh/config` etwas anderes sagt; eine geteilte Verbindung, die deine Konfiguration schon geöffnet hat, wird ohne neue Prüfung genutzt. `ProxyJump`-Hops aus deiner eigenen `~/.ssh/config` prüft OpenSSH gegen `~/.ssh/known_hosts`.
- **Verfahren:** Das eingebaute SSH von OwnShell bietet nur aktuelle Verfahren an. SHA-1-Schlüsseltausch, DSA-Schlüssel und CBC-Verschlüsselung gibt es nicht mehr; sehr alte Server brauchen eventuell ein Update.

## Datenbank-Importe und Nur-Lesen-Verbindungen

- **Importe:** `.sql`-Dateien werden geprüft, bevor irgendetwas geändert wird. Dateien mit Client-Befehlen (`\!`, `system`, `\copy … program`, `\i`, `source` und Ähnliche) oder `COPY … PROGRAM` werden mit Zeilennummer abgelehnt, bevor irgendetwas geändert wird, weil sie Programme auf deinem Mac oder dem Server starten könnten. Dumps, die auf eine Client-Kodierung wie SJIS, BIG5 oder GBK umschalten, werden abgelehnt. Auch Zeilen über 128 MB werden abgelehnt, ebenso SQLite-Dumps mit `PRAGMA writable_schema` (etwa `.dump` einer Volltextsuche-Tabelle). Normale Ausgaben von `pg_dump` und `mysqldump` lassen sich wie gewohnt importieren. Trotzdem gilt: Importiere nur Dumps aus Quellen, denen du vertraust. Der Import führt SQL mit den Rechten des Datenbank-Benutzers aus, mit dem du verbunden bist: Er kann Daten ändern oder löschen und Funktionen anlegen, mit einem Superuser alles, was dieser Benutzer darf. Bricht ein Import mit einem Fehler ab, sind die Anweisungen davor schon ausgeführt; Dumps von einem anderen Server brauchen oft `pg_dump --no-owner --no-acl`.
- **MongoDB:** Backup und Wiederherstellung geben das Passwort über eine private Datei oder stdin weiter, nie über die Kommandozeile, wo andere Benutzer es sehen könnten. Passwörter in einem gespeicherten Verbindungs-String verschiebt OwnShell beim Entsperren in das verschlüsselte Passwortfeld. Geheime Optionen wie `proxyPassword` oder `AWS_SESSION_TOKEN` lassen sich nicht speichern und werden entfernt; OwnShell sagt dir, welche Profile betroffen sind.
- **Nur-Lesen-Verbindungen:** Im Abfrage-Editor setzt die Datenbank das durch (Nur-Lesen-Transaktionen, eine Anweisung pro Abfrage), zusätzlich prüft OwnShell jede Abfrage. Nur-Lesen-Verbindungen können die Kommandozeilen-Shell der Datenbank nicht öffnen. Den stärksten Schutz bietet ein Datenbank-Benutzer, der nur Leserechte hat; nutze einen solchen für Produktionsdaten.

## Gespeicherte API-Zugangsdaten

- Gespeicherte Tokens, Passwörter und API-Schlüssel, auch aus Vault-Variablen, gehen nur an den Server, für den sie gespeichert wurden (gleiches Schema, gleicher Host und Port). Zeigt ein Request, der sie erbt, auf ein anderes Ziel, fragt OwnShell vorher, und es fragt erneut, wenn der Wert aus einer anderen Variable oder Vault-Umgebung kommt.
- Werte aus einer Vault-Umgebung gelten als Geheimnisse, außer `BASE_URL` und `API_BASE_URL` mit einer einfachen Web-Adresse. Andere nicht geheime Werte gehören in Collection- oder globale Variablen. Werte, die eine Request-Kette aus einer früheren Antwort übernimmt, gelten nicht als Geheimnisse. Skripte in importierten Postman-Collections werden nicht ausgeführt.
- OAuth-Client-Secrets gehen nur an den mit ihnen gespeicherten Token-Endpunkt. OAuth-Tokens sind an den Server gebunden, für den sie geholt wurden, und werden verworfen, wenn du ihn änderst.
- „Als curl kopieren“ schreibt Platzhalter statt deiner Geheimnisse.

## Dateiübertragungen

SFTP-Übertragungen lesen und schreiben nur lokale Dateien und Ordner, die du in einem Dateidialog gewählt oder ins Fenster gezogen hast.

## Verbindungen und Verbindungstests

S3- und MongoDB-Verbindungen lassen sich nur bei entsperrter App testen, und Fehlermeldungen verraten nichts über andere Rechner.

- **S3:** Cloud-Metadaten-Adressen (`169.254.169.254` und ähnliche) sind immer gesperrt. Bevor eine gespeicherte Verbindung zum ersten Mal eine private oder lokale Adresse erreicht (etwa MinIO im eigenen Netz), fragt OwnShell nach; die Antwort gilt, bis sich die Adressen ändern, auf die der Name zeigt. Der Test eines neuen, noch nicht gespeicherten Endpunkts braucht HTTPS; einfaches HTTP geht nur für gespeicherte Verbindungen zu privaten Adressen, die du bestätigt hast.
- **MongoDB im Datenbank-Explorer:** Verbinden braucht eine entsperrte App. Metadaten-Adressen werden für die Startadressen (auch nach dem `mongodb+srv`-Lookup) und für Replica-Set-Mitglieder abgelehnt, die über ihren Namen gefunden werden; ist ein Mitglied als solche IP-Adresse angegeben, beendet OwnShell die Verbindung, sobald der Treiber es zu erreichen versucht. Private, lokale oder per SSH getunnelte Server brauchen eine Bestätigung pro App-Start; sie gilt auch für private Mitglieder dieses Replica Sets. Durch einen SSH-Tunnel löst der SSH-Server Hostnamen auf, deshalb kann OwnShell dort nur Adressen und bekannte Namen prüfen. Proxy-Optionen und externe Anmeldeverfahren (AWS, Kerberos, OIDC) werden nicht unterstützt.
- **Datenbank-Werkzeuge** öffnen eigene Verbindungen und lösen Namen selbst auf, deshalb kann OwnShell nicht jede ihrer Verbindungen prüfen. `mongosh`, `psql`, `mysql` und `redis-cli` werden einmal vor dem Start geprüft (entsperrte App, keine Metadaten-Adresse, bei MongoDB die Bestätigung für private Adressen). `mongodump` und `mongorestore` nutzen die Einstellungen der Verbindung, die du im Datenbank-Explorer geöffnet hast, ohne neue Prüfung.

## Was OwnShell nicht tut

- Kein Konto, keine Telemetrie, keine automatischen Absturzberichte. Siehe [Datenschutz & Netzwerk](../privacy).
- OwnShell kann dich nicht vor einem kompromittierten Mac schützen: Schadsoftware, die unter deinem Benutzer läuft, kann mitlesen, was du tippst und was die entsperrte App anzeigt.

## Prüfungen

Im Dezember 2026 hat ein unabhängiges Sicherheitsreview 21 Probleme gefunden, drei davon schwer (Datenbank-Importe). 2.2.1 behebt sie, und die Korrekturen wurden noch einmal unabhängig geprüft; welche Grenzen bleiben, steht auf dieser Seite. Der Quellcode ist unter GPL-3.0 öffentlich, jeder kann ihn prüfen.
