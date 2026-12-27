# Betriebsnotizen

Jeder Host und jedes Projekt kann eine **Betriebsnotiz** haben: eine Markdown-Seite für Runbooks, Eigenheiten, Ansprechpartner oder alles, was du bei der Arbeit daran brauchst.

## Notiz öffnen

- **Host**: Öffne das Menü des Hosts in der Seitenleiste (⋯ oder Rechtsklick) und wähle **Betriebsnotiz**.
- **Projekt**: Klick im Projektkopf auf **Notizen**.
- **Befehlspalette**: Drück ⌘K und such nach dem Host- oder Projektnamen. Hosts und Projekte mit Notiz erscheinen als eigener Notiz-Eintrag.

Schreib in Markdown und speichere mit **Speichern** oder **⌘S**. Schließt du die Notiz mit ungespeicherten Änderungen, fragt OwnShell vorher nach.

![Betriebsnotiz eines Hosts mit Deploy-Schritten, Eigenheiten und Kontakten](/screenshots/operational-notes.png)

## Datenschutz

Notizen werden mit deinem Master-Passwort verschlüsselt (AES-256-GCM), zusammen mit dem Namen ihres Hosts oder Projekts. Solange OwnShell gesperrt ist, lassen sie sich nicht öffnen, und eine offene Notiz schließt sich beim Sperren. Notizen sind in [Backups](/de/advanced/backup-restore) enthalten. Ein Zurücksetzen des Master-Passworts mit dem Wiederherstellungsschlüssel löscht sie wie alle anderen Secrets.

## Gelöschte Hosts und Projekte

Wenn du einen Host oder ein Projekt löschst, bleibt seine Notiz erhalten. Sie landet unter **Sicherheit → Verwaiste Notizen**. Dort kannst du sie

- lesen,
- einem anderen Host oder Projekt (derselben Art) ohne Notiz zuordnen,
- oder endgültig löschen.
