# Terminals & SSH

![Natives SSH-Terminal mit geteilten Panels](/screenshots/terminal.png)

## Hosts

Lege einen Host mit **Bezeichnung**, **Adresse**, **Port** (Standard 22) und **Benutzername** an.

- **Verbindungstyp**: *SSH + SFTP* (Terminal und alle Werkzeuge) oder *Nur SFTP* (Dateiübertragungen, kein Terminal).
- **Authentifizierung**: *Passwort* oder *Schlüssel*. Passwörter werden mit deinem Master-Passwort verschlüsselt. Lass das Passwort beim Bearbeiten leer, um das aktuelle zu behalten. Der eingebaute SSH-Client nutzt keinen ssh-agent; das native Terminal nutzt dein OpenSSH-Setup.
- **Jump Host**: *Direkt* oder ein anderer gespeicherter Host (siehe [Jump-Hosts](#jump-hosts)).

Hosts, S3-Verbindungen und Datenbanken lassen sich in der Seitenleiste in **Ordnern** organisieren und als **Favoriten** markieren. Zum Speichern eines Hosts muss OwnShell entsperrt sein.

### Filter und gespeicherte Ansichten

Tippe in das Feld **Filtern** oben in der Seitenleiste von Server, SFTP, Datenbanken oder S3, um die Liste einzugrenzen. Jedes Wort muss im Namen oder in der Adresse vorkommen, `prod web` findet also `acme-prod-web-1`.

Ein Klick auf das Lesezeichen-Symbol neben dem Filter speichert ihn als **Ansicht**. Ansichten erscheinen als Chips unter dem Filter: ein Klick wendet die Ansicht an, ein zweiter hebt sie auf, das × löscht sie. Ansichten werden pro Seitenleiste auf diesem Mac gespeichert.

![Server-Seitenleiste mit den gespeicherten Ansichten Production und Staging](/screenshots/saved-views.png)

### Aus ~/.ssh/config importieren

Klicke im Kopf der Server-Liste auf **Aus ~/.ssh/config importieren** (oder suche danach mit ⌘K). OwnShell zeigt die konkreten Hosts aus deiner SSH-Config mit Benutzer, Adresse, Port und Jump Host. Bereits vorhandene Hosts sind nicht ausgewählt.

- Gelesen werden `HostName`, `User`, `Port`, `IdentityFile` und `ProxyJump`; `%h`, `%n`, `%r`, `%d` und `~` werden aufgelöst. Platzhalter-Einträge (`Host *`) liefern nur Standardwerte. `Include` und `Match` werden übersprungen, und OwnShell weist darauf hin.
- Für jede Schlüsseldatei wählst du: in den verschlüsselten Vault kopieren (mit Passphrase, falls sie eine hat), einen Schlüssel aus dem Vault nehmen oder keinen Schlüssel. Hosts ohne Schlüssel nutzen Passwort-Anmeldung; das Passwort gibst du beim Verbinden ein.
- Ein `ProxyJump` wird zum Jump Host, wenn dieser Host mit importiert wird oder schon existiert. Bei mehreren Sprüngen wird nur der erste übernommen.

OwnShell liest nur `~/.ssh/config` und die darin genannten Schlüsseldateien. Es wird nichts zurückgeschrieben.

![Import-Dialog mit Hosts und Schlüsseldateien aus ~/.ssh/config](/screenshots/ssh-config-import.png)

## SSH-Schlüssel

Schlüssel verwaltest du unter **Sicherheit → SSH-Schlüssel**.

- **Schlüssel importieren** liest eine private Schlüsseldatei im OpenSSH- oder PEM-Format ein (OwnShell erzeugt keine Schlüssel).
- Gib die Passphrase ein, falls der Schlüssel eine hat. Schlüssel und Passphrase werden verschlüsselt gespeichert.
- Wähle in einem Host *Schlüssel* und den importierten Schlüssel aus.

## Sitzungen und Terminals

Wenn du einen Host öffnest, startet eine **Sitzung** mit den Tabs **Terminal**, **Dateien**, **Tunnel**, **Docker** und **Datenbank**. Eine lokale Sitzung hat **Terminal** und **Docker**.

OwnShell verwendet zwei SSH-Terminals:

| Host | Terminal |
| --- | --- |
| Kein Jump Host | **Natives OpenSSH-Terminal**: führt `/usr/bin/ssh` in einem echten PTY aus, mit Keep-Alive (`ServerAliveInterval=30`). Deine `~/.ssh/config` gilt. |
| Mit Jump Host | **Integriertes SSH-Terminal** (ssh2), das sich über die Jump-Kette verbindet. |

- Bei **Schlüssel-Authentifizierung** übergibt das native Terminal den entschlüsselten Schlüssel über eine temporäre Datei an `ssh`, die nur für dich lesbar ist (Modus 0600) und nach der Nutzung gelöscht wird.
- Bei **Passwort-Authentifizierung** übergibt das native Terminal das gespeicherte Passwort nicht: Tippe es am `ssh`-Prompt ein.
- Die Tabs **Dateien**, **Tunnel**, **Docker** und **Datenbank** nutzen immer eine separate integrierte SSH-Verbindung.

### Lokales Terminal

Eine lokale Sitzung öffnet deine Login-Shell (`$SHELL`, sonst `/bin/zsh`) in deinem Home-Verzeichnis, mit `TERM=xterm-256color` und `TERM_PROGRAM=OwnShell`.

### Panels

Öffne mehrere Sitzungen nebeneinander. OwnShell ordnet sie automatisch an: ein Panel, eine Teilung (horizontal oder vertikal) für zwei und ein Raster für drei oder mehr. ⌘W schließt das aktive Panel.

Terminals behalten 5000 Zeilen Scrollback. Schriftart und Schriftgröße (10–24) stellst du in den **Einstellungen** ein; Nerd-Font-Voreinstellungen sind enthalten.

### Snippets

Speichere häufig genutzte Befehle als **Snippets** mit Bezeichnung, Befehl und optionaler Kategorie. Blende das Snippets-Panel im aktiven Terminal mit **Ctrl+Shift+S** ein oder aus; beim Ausführen eines Snippets wird der Befehl eingetippt und Enter gedrückt.

### Sitzungen, die Verbindungsabbrüche überstehen (tmux)

Aktiviere in den Einstellungen eines Hosts **Terminal-Sitzungen auf dem Server halten (tmux)**. Das Terminal läuft dann in einer tmux-Sitzung auf dem Server (`ownshell-1`, `ownshell-2`, … pro Tab). Bricht die Verbindung ab oder schläft dein Mac, laufen die Programme auf dem Server weiter.

Verliert ein Terminal die Verbindung, zeigt es **Enter drücken, um neu zu verbinden**. Nach Enter bist du wieder in derselben tmux-Sitzung, genau dort, wo du warst. Ohne die Option funktioniert Enter zum Neuverbinden auch, startet aber eine neue Shell.

- tmux muss auf dem Server installiert sein. Fehlt es, sagt OwnShell das und öffnet eine normale Shell.
- Sitzungen bleiben auf dem Server, bis du sie beendest (`exit` oder `tmux kill-session -t ownshell-1`).

![Host-Formular mit der Option, Terminal-Sitzungen auf dem Server zu halten](/screenshots/host-persistent-session.png)

## Befehl auf mehreren Hosts ausführen

Klicke im Kopf der Server-Liste auf das Terminal-Symbol **Befehl auf mehreren Hosts ausführen** (auch über ⌘K), um einen Befehl auf bis zu 50 SSH-Hosts gleichzeitig auszuführen.

1. Hosts auswählen. Filter und gespeicherte Ansichten funktionieren auch hier; **Angezeigte auswählen** wählt alles, was der Filter zeigt.
2. Befehl eingeben und **Auf N Hosts ausführen** oder ⌘Enter drücken. OwnShell fragt noch einmal nach, bevor etwas läuft.
3. Jeder Host bekommt eine Ergebniskarte mit Exit-Code und Ausgabe.

Befehle laufen ohne Terminal, parallel, über dieselbe eingebaute SSH-Verbindung wie der Tab Dateien. Ein Befehl, der nach 60 Sekunden noch läuft, wird abgebrochen; manche Server lassen ihn trotzdem weiterlaufen, prüfe das also vor einem neuen Versuch. Lange Ausgaben werden auf ihr Ende gekürzt. Es gibt keine `sudo`-Passwortabfrage: nutze Befehle, die keine Eingabe brauchen.

![Befehl auf zwei Produktiv-Hosts mit Ergebnis pro Host](/screenshots/broadcast.png)

## Hosts aufs Handy übernehmen

Klicke mit der rechten Maustaste auf einen Host und wähle **Aufs Handy** (oder suche danach mit ⌘K), um deine Hosts in Termius, Blink, Prompt oder jedem OpenSSH-Client zu nutzen:

- **QR-Code**: für einen einzelnen Host, mit der Handy-Kamera scannen. Er enthält einen `ssh://user@host:port`-Link, den SSH-Apps direkt öffnen.
- **SSH-Config**: für mehrere Hosts einen OpenSSH-Config-Ausschnitt kopieren oder speichern. Jump Hosts werden als `ProxyJump` mitgenommen.

Der Export enthält nie Passwörter, Schlüssel oder Notizen. Erzeuge auf dem Handy in der SSH-App einen Schlüssel und hinterlege dessen öffentlichen Schlüssel auf dem Server. Hosts, deren Adresse oder Benutzer ungewöhnliche Zeichen enthält, werden mit Hinweis übersprungen. Für unterwegs kombinierst du das mit einem VPN wie Tailscale oder WireGuard.

![Export-Dialog mit QR-Code und SSH-Config-Ausschnitt](/screenshots/mobile-export.png)

## Host-Key-Prüfung

- **Integrierte SSH-Verbindungen** (Tabs Dateien, Tunnel, Docker, Datenbank, Jump-Hosts, das integrierte Terminal): Bei der ersten Verbindung zeigt OwnShell Adresse, Port, Schlüsseltyp und SHA256-Fingerprint des Servers in einem Systemdialog und wartet bis zu zwei Minuten auf deine Bestätigung, wie die Abfrage von OpenSSH. Der Schlüssel wird nur für die angezeigte Adresse gespeichert. Die SSH-Anmeldung wartet, bis du auf **Vertrauen und verbinden** klickst, dein Passwort oder Schlüssel geht also vorher nicht raus; **Abbrechen** schließt die Verbindung. Der bestätigte Fingerprint wird für diesen Host gespeichert, und jede spätere Verbindung muss denselben Schlüssel vorweisen. Ändert er sich, verweigert OwnShell die Verbindung und zeigt beide Fingerprints an.
- Wurde der Server-Schlüssel absichtlich geändert (Neuinstallation, neuer Server), öffne das Bearbeitungsformular des Hosts, prüfe den gespeicherten Fingerprint und klicke auf **Host-Schlüssel zurücksetzen** und bestätige den Vorgang im Systemdialog. Die nächste Verbindung zeigt den neuen Fingerprint zur Bestätigung an. Änderst du Adresse oder Port eines Hosts, wird der gespeicherte Schlüssel gelöscht, und die nächste Verbindung fragt erneut.
- Jump-Hosts werden genauso geprüft, jeder gegen seinen eigenen gespeicherten Schlüssel.
- Eine Verbindung, die startet, während das OwnShell-Fenster ausgeblendet ist, kann nicht fragen; ein unbekannter Schlüssel wird dann abgelehnt. Öffne das Fenster und verbinde dich erneut.
- Das **native OpenSSH-Terminal** nutzt den in OwnShell gespeicherten Schlüssel, wenn es einen gibt: `ssh` akzeptiert dann nur diesen Schlüssel, unabhängig von `~/.ssh/known_hosts` oder `~/.ssh/config`; geteilte Verbindungen (`ControlMaster`), DNS-Fingerprints und die Localhost-Ausnahme sind für diese Sitzung aus. Ohne gespeicherten Schlüssel nutzt OpenSSH deine `~/.ssh/known_hosts` und fragt bei unbekannten Servern; eine geteilte Verbindung, die deine Konfiguration schon geöffnet hat, wird ohne neue Prüfung genutzt. `ProxyJump`-Hops aus deiner `~/.ssh/config` prüft OpenSSH gegen `~/.ssh/known_hosts`.
- Das eingebaute SSH von OwnShell nutzt keine veralteten Algorithmen (SHA-1-Schlüsselaustausch, `ssh-rsa`- und `ssh-dss`-Host-Keys, CBC-Chiffren). RSA-Host-Keys funktionieren über `rsa-sha2-256`/`rsa-sha2-512`. Bietet ein Server nichts Neueres an, erscheint eine klare Fehlermeldung; aktualisiere dann seine SSH-Konfiguration.

## Jump-Hosts

Wähle im Host-Formular einen Jump Host. Hat dieser Jump Host selbst einen Jump Host, folgt OwnShell der Kette, sodass Multi-Hop-Setups funktionieren. Schleifen werden beim Speichern abgelehnt. Jeder Hop nutzt seine eigenen gespeicherten Zugangsdaten, mit einem Timeout von 30 Sekunden pro Hop (pausiert, solange eine Host-Key-Bestätigung offen ist).

Jump-Hosts gelten für das integrierte Terminal, SFTP, Tunnel, Docker und Datenbanken. Hosts mit Jump Host nutzen immer das integrierte Terminal.

## Tunnel

Der Tab **Tunnel** erstellt **lokale Portweiterleitungen** (wie `ssh -L`): Ein Port auf deinem Mac leitet an einen Host und Port weiter, wie ihn der Server sieht.

- Die lokale Seite lauscht nur auf `127.0.0.1`. OwnShell prüft, ob der Port frei ist.
- Speichere einen Tunnel mit Name, lokalem Port, Remote-Host und Remote-Port. **Automatisch bei Verbindung starten** startet gespeicherte Tunnel, wenn sich eine Sitzung mit dem integrierten SSH-Client verbindet.
- **Aktive Tunnel** listet laufende Tunnel mit ihrer Client-Anzahl und einem Stoppen-Button.
- **Gefundene Dienste** listet lauschende Ports auf dem Server (über `ss`, oder `netstat` als Fallback) und Ports von Docker-Containern, mit einem Klick weiterleitbar.

Remote- (`-R`) und dynamische/SOCKS-Weiterleitung (`-D`) werden nicht unterstützt.

::: tip Kein VPN
Ein Tunnel ist kein VPN wie Tailscale oder WireGuard. Er verbindet deinen Mac mit keinem Netzwerk, sondern macht einen einzelnen entfernten Port auf deinem Mac erreichbar, nur solange der Tunnel läuft, über die SSH-Verbindung, die du ohnehin hast. Auf dem Server braucht es nur SSH.

Beispiel: Deine Produktions-PostgreSQL lauscht nur auf `localhost:5432` des Servers. Leg einen Tunnel mit lokalem Port `15432`, Remote-Host `localhost` und Remote-Port `5432` an und verbinde dein Datenbank-Tool mit `127.0.0.1:15432`. Nach außen wird nichts geöffnet.
:::
