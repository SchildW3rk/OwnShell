# Idea: team projects on the team server

Status: idea, not planned. Needs the team server first (branch `feat/team-server`).

## What the owner wants

A company team opens **project A** and sees, in one place:

- the project's access data: dev and production servers, S3 buckets, database logins, folder rights,
- a small kanban board,
- short notes,
- maybe live collaboration on a whiteboard (Excalidraw is MIT-licensed and could be embedded).

This only makes sense with a sync server. Without one, OwnShell lives on one person's Macs and phone.

## How it maps onto the team server

- **Project = collection.** The server design already plans "collections" with their own key and rights. A project would be a collection: hosts, keys, S3 connections, logins, board and notes of project A share one collection key and one member list. "Prod read-only for juniors" becomes "read in project A".
- OwnShell already has `projects` and per-project operational notes locally. Sharing a project would move those rows into the project's collection, like hosts move into a team today.
- **Board and notes** fit the item model: each card or note is one encrypted, signed item. Conflicts stay per card, so normal edits do not collide.
- **Live collaboration** is different: whiteboards need many small real-time edits (a CRDT such as Yjs, which Excalidraw collaboration uses) over a live connection to the server (WebSocket), still end-to-end encrypted. That is a second protocol next to item sync, so it comes last.

## Order if we do it

1. Team server pilot (one collection) works and is tested.
2. Several collections with their own rights.
3. Project view: a project's shared items on one page.
4. Board and notes as shared items.
5. Live whiteboard (encrypted Yjs over WebSocket, Excalidraw).

Open questions: rights per project only or also per item kind; how S3 and database connections are shared (they are not team items yet); whether the phone app needs the board.
