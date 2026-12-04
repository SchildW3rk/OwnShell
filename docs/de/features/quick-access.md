# Befehlspalette & Schnellzugriff

## Befehlspalette

Drück **⌘K** überall in OwnShell, auch wenn ein Terminal den Fokus hat, um die Befehlspalette zu öffnen. Sie findet und öffnet:

- SSH- und SFTP-Hosts, Datenbanken, S3-Speicher, Projekte und API-Requests
- Betriebsnotizen (siehe [Betriebsnotizen](/de/features/notes))
- Aktionen wie **Neuer SSH-Host** oder **Einstellungen öffnen**
- Snippets: Auswählen kopiert sie in die Zwischenablage. Ohne dich wird nichts ausgeführt.

![Befehlspalette mit Suche nach „acme“ über Hosts, Projekte, Notizen und API-Requests](/screenshots/command-palette.png)

Tipp mehrere Wörter, um die Liste einzugrenzen. Jedes Wort muss im Namen, in den Details oder im Typ vorkommen, `prod sftp` findet also SFTP-Hosts mit „prod“ im Namen. Mit ↑/↓ bewegen, ↩ öffnen, Esc oder ⌘K schließen.

Nur ⌘K öffnet die Palette. Ctrl+K bleibt bei der Shell (bis Zeilenende löschen).

### Host per Schnelleingabe anlegen

Tipp eine Adresse ein, und der erste Eintrag bietet **Neuer SSH-Host** oder **Neuer SFTP-Host** mit vorausgefülltem Formular an:

| Eingabe | Ergebnis |
| --- | --- |
| `deploy@10.0.0.12:2222 web-1` | SSH-Host, Benutzer `deploy`, Port 2222, Name `web-1` |
| `ssh example.com` | SSH-Host auf Port 22 |
| `sftp backup@nas.local` | Reiner SFTP-Host |
| `ssh://admin@[2001:db8::1]:22` | SSH-Host mit IPv6-Adresse |

Ohne Benutzer muss die Eingabe wie eine Adresse aussehen (mit Punkt, als IPv6-Adresse oder `localhost`), damit `ssh prod` eine Suche bleibt. Die Schnelleingabe füllt nur das Formular aus; prüfen und speichern machst du selbst.

## Symbol in der Menüleiste

OwnShell zeigt ein Symbol in der macOS-Menüleiste. Darüber holst du OwnShell nach vorne, öffnest die Befehlspalette oder direkt einen Favoriten-Host oder eine Favoriten-Datenbank. Favoriten erscheinen nur, solange OwnShell entsperrt ist.

Ausschalten kannst du das Symbol unter **Einstellungen → Allgemein → Schnellzugriff**.

## Globaler Kurzbefehl

Schalte unter **Einstellungen → Allgemein → Schnellzugriff** den **Globalen Kurzbefehl ⌥Leertaste** ein, um OwnShell aus jeder App mit der Befehlspalette nach vorne zu holen. Er ist standardmäßig aus, weil ⌥Leertaste auf manchen Tastaturbelegungen ein geschütztes Leerzeichen tippt. Belegt schon eine andere App (z. B. Alfred oder Raycast) ⌥Leertaste, zeigt OwnShell das an; gib die Taste dort frei und schalte die Einstellung erneut ein.
