# Datenbanken

Der Tab **Datenbank** verbindet sich mit **PostgreSQL**, **MySQL**, **SQLite**, **Redis** und **MongoDB**.

![SQL-Editor, Verlauf und Ergebnisse](/screenshots/database.png)

## Verbindungen

- Fülle Host, Port, Benutzer, Passwort und Datenbank aus oder füge eine Verbindungs-URI ein (`postgres://`, `postgresql://`, `mysql://`, `redis://`, `rediss://`, `mongodb://`, `mongodb+srv://`).
- Passwörter werden mit deinem Master-Passwort verschlüsselt.
- **SSL** hat pro Verbindung drei Modi:
  - **Aus**.
  - **Erforderlich (Zertifikat prüfen)**: verschlüsselt und prüft Server-Zertifikat und Hostnamen. Das ist der Standard, wenn du SSL einschaltest.
  - **Erforderlich, nicht prüfen**: verschlüsselt, akzeptiert aber jedes Zertifikat. Wird mit einer Warnung markiert, weil sich jemand zwischen dir und dem Server als dieser ausgeben könnte.
- Optional hinterlegst du ein **CA-Zertifikat** (PEM einfügen oder Datei wählen) für Server mit privater CA. Es wird verschlüsselt gespeichert; die App zeigt nur, dass eine CA gesetzt ist, und ihren Fingerprint.
- Über einen SSH-Host wird das Zertifikat gegen den Hostnamen der Datenbank geprüft, nicht gegen die lokale Tunnel-Adresse.
- MySQL kann das Zertifikat nur gegen einen Hostnamen prüfen. Mit einer IP-Adresse als Host (auch über einen SSH-Host) wähle **Erforderlich, nicht prüfen** oder trage den Namen aus dem Zertifikat ein.
- PostgreSQL- und MySQL-Verbindungen, die vor diesen Modi mit SSL gespeichert wurden, haben das Zertifikat nie geprüft. Sie funktionieren weiter als **Erforderlich, nicht prüfen** und zeigen einmalig einen Hinweis, damit du sie umstellen kannst.

### SQLite-Dateien

Wähle eine lokale Datei oder eine Datei auf einem gespeicherten SSH-Host (per SFTP durchsuchen oder Pfad eintippen). Eine entfernte Datei wird in einen privaten temporären Ordner heruntergeladen und **schreibgeschützt** geöffnet; die Kopie wird beim Trennen gelöscht. Änderungen werden nie auf den Server zurückgeschrieben.

### Über einen SSH-Host

Wähle einen gespeicherten SSH-Host, und OwnShell leitet einen lokalen Port auf `127.0.0.1` über diesen Host zur Datenbank weiter (inklusive Jump-Hosts). Du kannst dich auch mit einer Datenbank verbinden, die in einem Docker-Container auf dem Host läuft: OwnShell ermittelt die Adresse des Containers mit `docker inspect`. Die SSH-Verbindung wird geschlossen, wenn die letzte Datenbankverbindung, die sie nutzt, getrennt wird.

### Read-only-Modus

Schalte **Read-only** pro Verbindung ein, um Produktivdaten zu schützen:

- **SQL** (Abfrage-Editor): Die Datenbank setzt es durch. PostgreSQL führt jede Abfrage als einzelne Anweisung in einer Read-only-Transaktion aus; MySQL und MariaDB setzen Session und Transaktion auf read-only und nehmen jeweils nur eine Anweisung an; SQLite-Dateien werden schreibgeschützt geöffnet. Zusätzlich läuft nur eine einzelne `SELECT`-, `WITH`-, `SHOW`-, `DESCRIBE`- oder `EXPLAIN`-Anweisung, ohne schreibende Schlüsselwörter oder Funktionen, die Dateien schreiben oder Servereinstellungen ändern (etwa `INTO OUTFILE`, `LOAD_FILE` oder `set_config`).
- Zeilen bearbeiten, einfügen und löschen, Schemaänderungen und Importe sind blockiert, und die Kommandozeilen-Shell der Datenbank lässt sich nicht öffnen.
- Den stärksten Schutz bietet ein Datenbank-Benutzer, der nur Leserechte hat; nutze einen solchen für Produktionsdaten.
- **MongoDB**: Schreibvorgänge auf Dokumente und Collections sind blockiert; Aggregationen mit `$out` oder `$merge` sind blockiert.
- **Redis**: Alle Schreiboperationen sind blockiert.
- Exporte funktionieren weiterhin.

Der Read-only-Modus schützt vor Versehen. Den stärksten Schutz bietet ein Datenbank-User, der nur Leserechte hat: Nutze einen solchen für Produktivdaten.
## Tabellen und Abfragen

- Durchsuche Tabellen in einer seitenweisen Ansicht. Doppelklicke auf eine Zelle, um sie zu bearbeiten. Zeilen lassen sich löschen, wenn die Tabelle einen Primärschlüssel hat.
- Die Abfragekonsole hat Syntax-Highlighting und Vervollständigung von Tabellennamen. **⌘↩** führt den gesamten Editorinhalt aus. Verschiebe die Trennlinie, um die Höhe von Editor und Ergebnissen anzupassen. Beim Öffnen des Verlaufs bleiben die Ergebnisse an ihrem Platz.
- Der **Abfrageverlauf** wird pro Verbindung gespeichert (bis zu 100 Einträge), inklusive fehlgeschlagener Abfragen, mit Zeit und Zeilenanzahl. Passwörter, Tokens, Schlüssel und Zugangsdaten in Verbindungs-URIs werden vor dem Speichern geschwärzt. Du kannst ihn pro Verbindung leeren.

## Schema-Werkzeuge

- PostgreSQL: Datenbanken, Schemas und Tabellen erstellen und löschen.
- PostgreSQL, MySQL und SQLite: Der Dialog zum Erstellen von Tabellen umfasst Name, Typ (je Engine), Länge, Nullable, Primärschlüssel, Standardwert und Unique. Standardwerte wie `NULL`, `CURRENT_TIMESTAMP`, `NOW()` und Zahlen werden direkt übernommen, alles andere als Text gespeichert.
- Lege Datenbankbenutzer mit Zugriffsstufen (Login, Lesen, Lesen/Schreiben, Admin) für PostgreSQL, MySQL, MongoDB und Redis an.
- Bestehende Tabellen lassen sich in OwnShell nicht ändern.

## Import und Export

Datenbank-Dumps nutzen die offiziellen Werkzeuge:

| Engine | Werkzeuge |
| --- | --- |
| PostgreSQL | `pg_dump`, `psql` |
| MySQL / MariaDB | `mysqldump`, `mysql` (oder `mariadb-dump`, `mariadb`, wo es nur diese gibt, wie bei MariaDB 11) |
| MongoDB | `mongodump`, `mongorestore` |
| Redis | `redis-cli --rdb` (nur Export) |
| SQLite | eingebaut, kein Werkzeug nötig |

- Export nach `.sql` oder `.sql.gz` (nur Schema, nur Daten, ausgewählte Tabellen und `pg_dump`-Optionen). Ein PostgreSQL-Export „nur Daten“ lässt `--clean` und `--create` weg (`pg_dump` kombiniert sie nicht mit `--data-only`), er enthält also nur Zeilen.
- MongoDB exportiert ein binäres Archiv (`mongodump --archive` der Datenbank der Verbindung); *Komprimiert* packt es einmal mit gzip (`--gzip`). Ein solches Archiv importierst du mit `mongorestore`; doppelt gepackte Archive älterer OwnShell-Versionen lassen sich ebenfalls importieren.
- Exporte funktionieren auch bei Read-only-Verbindungen; Importe sind dort gesperrt.
- Import von `.sql` / `.sql.gz`, optional nachdem das Ziel geleert wurde:
  - **PostgreSQL**: *Alle Daten löschen* leert jede Tabelle in allen Schemas der Datenbank mit einem `TRUNCATE ... RESTRICT` (eine partitionierte Tabelle mit ihren Partitionen, Vererbungs-Eltern ohne ihre Kinder, die selbst in der Liste stehen). Die Tabellen werden zuerst gesperrt, sodass in der Zeit keine Partition angehängt werden kann. Gehört eine Partition, auf welcher Ebene auch immer, zu einer Extension oder einem System-Schema, schlagen beide Varianten fehl und nennen sie, weil das Leeren oder Löschen ihrer partitionierten Tabelle sie mitleeren bzw. mitlöschen würde. Das gilt auch für eine Tabelle, die Partition einer solchen Tabelle ist. Die Liste der Tabellen steht beim Start fest; in der Zwischenzeit angelegte Tabellen bleiben unberührt. Eine Foreign Table (`postgres_fdw`), die Partition ist, wird mit ihrer partitionierten Tabelle geleert: *Alle Daten löschen* leert dabei auch die entfernte Tabelle, wie es `TRUNCATE` in PostgreSQL tut; *Löschen & neu erstellen* entfernt nur die lokale Definition. *Löschen & neu erstellen* löscht dort jede Tabelle, View, Materialized View, Sequenz und Foreign Table mit `RESTRICT`. System-Schemas und Objekte, die zu einer Extension gehören, bleiben; Schemas, Funktionen und Typen bleiben. Außerhalb dieser Auswahl wird nichts geleert oder gelöscht: Hängt ein anderes Objekt davon ab, etwa eine Tabelle einer Extension mit Fremdschlüssel auf eine der Tabellen oder eine Funktion bzw. ein Typ mit dem Zeilentyp einer Tabelle, schlägt das Leeren fehl, nennt das Objekt, und der Import startet nicht. Beides läuft in einer Transaktion: Lässt sich ein Objekt nicht leeren oder löschen (etwa wegen fehlender Rechte), passiert nichts.
  - **MySQL / MariaDB**: jede Tabelle (beim Löschen auch jede View) der verbundenen Datenbank, mit ausgeschalteten Fremdschlüsselprüfungen; andere Datenbanken auf dem Server bleiben unberührt. Beim ersten Fehler hört es auf, schon Geleertes bleibt geleert.
  - **SQLite**: jede Tabelle (beim Löschen auch jede View und jeder Trigger), in derselben Transaktion wie der Import.
  - MongoDB-Importe können vorher nicht leeren.
- PostgreSQL- und MySQL-Importe brechen beim ersten SQL-Fehler ab und melden ihn; Anweisungen davor können schon ausgeführt sein. OwnShell prüft vorher die ganze Datei und lehnt Client-Befehle (etwa `\!` oder `system`), `LOAD DATA`, Client-Kodierungen wie SJIS, BIG5 oder GBK und PostgreSQL-Strings mit einem Backslash direkt vor einem Anführungszeichen außerhalb von `pg_dump`-Ausgaben ab (`pg_dump` im Standard-COPY-Format oder mit `--inserts` lässt sich normal importieren, `--rows-per-insert` nicht). Besitzerwechsel (`ALTER ... OWNER TO`) werden übersprungen.
- SQLite exportiert einen SQL-Dump (wie `sqlite3 .dump`). Ein Import läuft in einer Transaktion, ein fehlgeschlagener Import lässt die Datenbank also unverändert.
- Redis exportiert einen RDB-Snapshot. Zum Wiederherstellen stoppst du Redis auf dem Server und ersetzt dessen `dump.rdb`; OwnShell importiert keine RDB-Dateien. `redis-cli` kann den Hostnamen des Servers nicht prüfen, deshalb braucht ein Redis-Export mit SSL den Modus **Erforderlich, nicht prüfen**.
- PostgreSQL-, MySQL- und Redis-Passwörter erreichen die Dump-Werkzeuge über stdin und Umgebungsvariablen, nie über die Kommandozeile – andere Nutzer auf dem Server können sie also nicht mit `ps` mitlesen.
- PostgreSQL-, MySQL-, Redis- und MongoDB-Dumps nutzen den SSL-Modus und das CA-Zertifikat der Verbindung. Prüfen ohne CA nutzt bei PostgreSQL-Werkzeugen ab Version 16 und den MongoDB Database Tools den System-Zertifikatsspeicher; MySQL-Werkzeuge brauchen zum Prüfen das CA-Zertifikat. *Erforderlich, nicht prüfen* schaltet die Prüfung von Zertifikat und Hostname ab (MongoDB: `--tlsInsecure`). Ein MongoDB-Connection-String mit `tls=false` und ein anderer SSL-Modus als „Aus“ lassen die Werkzeuge nicht starten. Im Docker-Modus laufen die Werkzeuge im Container (`docker exec`), erreichen die Datenbank über dessen Loopback; Exporte und die interaktive Shell behalten die Client-Standards des Containers, Importe ignorieren Optionsdateien; der Port muss der sein, auf dem die Datenbank im Container lauscht.
- MongoDB-Exporte und -Importe verbinden sich wie der Explorer: Eine direkte Verbindung mit gespeichertem Connection String nutzt diesen (Replica Set, `mongodb+srv`, Optionen) mit der Datenbank der Verbindung; sonst Host und Port, angemeldet an der Auth-Datenbank (Standard `admin`). Weicht die Datenbank der Verbindung von der im String ab, behalten die Werkzeuge die Auth-Datenbank, die der String nutzte: dessen `authSource`, sonst die aus dem DNS-Eintrag von `mongodb+srv`, sonst die Datenbank im String, sonst `admin`. Das Passwort kommt in eine private temporäre Datei für das Werkzeug, nie auf die Kommandozeile.
- Bei Verbindungen über einen SSH-Host laufen die Werkzeuge **auf dem Server** und der Dump wird zu deinem Mac gestreamt, daher müssen sie dort installiert sein. Bei direkten Verbindungen müssen sie auf deinem Mac installiert sein. OwnShell sagt dir, welches Werkzeug fehlt.

## Redis

Durchsuche Keys mit einem Muster (`SCAN`) und filtere nach Typ (String, Hash, List, Set, Sorted Set). Zeige Werte an und bearbeite sie, benenne Keys um, setze oder entferne eine TTL und lösche Keys. Server-Infos und Datenbankstatistiken sind verfügbar. Der Browser nutzt Datenbank 0.

## MongoDB

### Query Builder

Wähle im MongoDB-Explorer eine Collection und klicke neben der Dokumentanzahl auf **Query Builder**. Wenn du links ein Feld bearbeitest, markiert OwnShell rechts den passenden Teil des `mongosh`-Codes und erklärt den Schritt darunter. Erst **Ausführen** oder **⌘↩** sendet die Abfrage an MongoDB. Der Builder liest Daten und zeigt höchstens 500 Ergebnisse.

**Beispiel mit der Collection `drinks`**

Welche drei Getränke mit mindestens vier Sternen sind am günstigsten?

1. Klicke unter **Filtern** auf **Bedingung**. Gib `rating` ein, wähle `≥ $gte` und setze den Wert auf `4`. Damit zählen auch Getränke mit genau vier Sternen.
2. Ersetze unter **Sortieren** das Feld `_id` durch `price` und wähle **Aufsteigend**.
3. Setze **Begrenzen** auf `3` und klicke auf **Ausführen**. Ändere zum Vergleich die Bewertung auf `5` und beobachte die erste Zeile im Code.

![Filter, Sortierung und Limit mit Live-Code und den drei günstigsten Getränken](/screenshots/mongo-query-de.png)

**Mehrere Collections verknüpfen**

Wie hoch ist der Durchschnittspreis je aktiver Kategorie? Behalte den Filter `rating ≥ 4`. Deaktiviere die bisherige Sortierung und das Limit, damit alle passenden Getränke zählen.

1. Wähle **Schritt hinzufügen → Verknüpfen** (`$lookup`). Verbinde `categoryId` mit `_id` in der Collection `categories`. Gib unter **Einbetten als** den Namen `categories` ein.
2. Füge innerhalb der Ziel-Collection einen Filter für `active = true` hinzu. Mit **Array aufteilen** (`$unwind`) auf `categories` erhältst du je Treffer ein Dokument. Lass leere Arrays weg.
3. Wähle **Gruppieren** (`$group`) und gib `categories.name` als Gruppenfeld ein. Ergänze zur Anzahl eine **Kennzahl** namens `average` mit `$avg` für `price`. Sortiere nach `average` und führe die Abfrage aus.

![Verschachtelter Filter in der verknüpften Collection mit Durchschnittspreis pro Kategorie](/screenshots/mongo-lookup-de.png)

Bei solchen Schritten wechselt die Vorschau von `find()` zu `aggregate()`. Du kannst Bedingungen in **Gruppen** verschachteln, mit **Zusammenführen** (`$unionWith`) Dokumente einer weiteren Collection ergänzen oder einen eigenen Schritt als JSON eingeben.

Klicke in der Codevorschau auf einen Schritt, um ihn links im Builder aufzuklappen. Die Abfrage wird dabei nicht ausgeführt.

**Abfragen speichern und bearbeiten**

Wähle **Speichern** oder **⌘S** und vergib einen Namen. Über **Öffnen** findest du die Abfrage in derselben Verbindung, Datenbank und Collection wieder. Der bisherige Name aktualisiert die Abfrage. Mit einem neuen Namen speicherst du eine Kopie. OwnShell verschlüsselt die Entwürfe lokal und nimmt sie in dein [Backup](/de/advanced/backup-restore) auf.

Du kannst gespeicherte Abfragen nach Namen durchsuchen. Die verschlüsselte Liste zeigt die Schrittzahl für Abfragen, die du ab OwnShell 2.5.0 speicherst oder wiederherstellst.

### Dokumente und JSON-Abfragen

Durchsuche Collections (erstellen und löschen), filtere Dokumente mit einer JSON-Abfrage, blättere durch die Ergebnisse und füge Dokumente in einem JSON-Editor ein, bearbeite oder lösche sie.

Führe **Aggregation-Pipelines** auf einer Collection aus: ein JSON-Array aus Stages. Extended JSON wie `{"$oid": "…"}` oder `{"$date": "…"}` wird unterstützt. Bis zu 500 Ergebnisse werden angezeigt. Bei Read-only-Verbindungen sind Pipelines mit `$out` oder `$merge` blockiert.

## Externe CLI

Bei direkten Verbindungen öffnest du `psql`, `mysql`, `mongosh`, `redis-cli` oder `sqlite3` in einem lokalen Terminal mit bereits ausgefüllten Verbindungsdaten. `mongosh` fragt im Terminal nach dem Passwort: Es nimmt ein Passwort nur in der Befehlszeile an, wo andere Programme auf deinem Mac es lesen könnten.

- PostgreSQL: Ist der Host ein Socket-Verzeichnis (etwa `/var/run/postgresql`), öffnet `psql` die Verbindung über den lokalen Unix-Socket. Der Datenbankname wird nur als Name übergeben und kann daher weder Host noch SSL-Einstellungen ändern.
- Redis: `redis-cli` kann den Hostnamen des Servers nicht prüfen, deshalb braucht die Shell für eine Verbindung mit SSL den Modus **Erforderlich, nicht prüfen**.
