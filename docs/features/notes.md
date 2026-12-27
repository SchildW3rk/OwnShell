# Operational notes

Every host and every project can have one **operational note**: a Markdown page for runbooks, quirks, contacts or anything else you need when working on it.

## Open a note

- **Host**: open the host's menu in the sidebar (⋯ or right-click) and choose **Operational note**.
- **Project**: click **Notes** in the project header.
- **Command palette**: press ⌘K and search for the host or project name. Hosts and projects that already have a note are listed as a note entry.

Write in Markdown and save with **Save** or **⌘S**. If you close the note with unsaved changes, OwnShell asks first.

![Operational note for a host with deploy steps, quirks and contacts](/screenshots/operational-notes.png)

## Privacy

Notes are encrypted with your master password (AES-256-GCM), together with the name of their host or project. While OwnShell is locked they cannot be opened, and an open note closes when OwnShell locks. Notes are included in [backups](/advanced/backup-restore). A master password reset with the recovery key deletes them like all other secrets.

## Deleted hosts and projects

Deleting a host or project does not delete its note. The note moves to **Security → Orphaned notes**, where you can:

- read it,
- assign it to another host or project (of the same kind) that has no note yet,
- or delete it for good.
