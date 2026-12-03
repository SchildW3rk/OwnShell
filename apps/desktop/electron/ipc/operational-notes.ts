/**
 * Operational notes: one encrypted Markdown note per host or project.
 * Everything (markdown and the owner name shown for orphans) is encrypted with the master
 * key and only handled while unlocked. Contents are never logged.
 */
import type { Kysely } from 'kysely';
import { v4 as uuidv4 } from 'uuid';
import { z } from 'zod';
import type { Database } from '@ownshell/core';
import { cryptoManager } from '../security/crypto';
import { safeHandle } from './safe-ipc';
import { noPayloadSchema } from './schemas/common';

export const MAX_NOTE_BYTES = 1024 * 1024;

export interface NoteCrypto {
  isUnlocked(): boolean;
  encrypt(plaintext: string): string;
  decrypt(ciphertext: string): string;
}

export type NoteOwnerKind = 'host' | 'project';

interface NotePayload {
  version: 1;
  markdown: string;
  ownerName: string;
}

const ownerSchema = z.object({
  kind: z.enum(['host', 'project']),
  id: z.string().min(1).max(200),
});
// Characters can be up to 3 UTF-8 bytes (BMP), so this cheap cap still allows every note
// under the byte limit; the exact byte check happens in saveNote.
const saveSchema = ownerSchema.extend({ markdown: z.string().max(MAX_NOTE_BYTES) });
const noteIdSchema = z.string().min(1).max(200);

function assertUnlocked(crypto: NoteCrypto): void {
  if (!crypto.isUnlocked()) throw new Error('OwnShell is locked');
}

export function encodePayload(crypto: NoteCrypto, markdown: string, ownerName: string): string {
  if (Buffer.byteLength(markdown, 'utf8') > MAX_NOTE_BYTES) throw new Error('Note is too large');
  const payload: NotePayload = { version: 1, markdown, ownerName };
  return crypto.encrypt(JSON.stringify(payload));
}

export function decodePayload(crypto: NoteCrypto, ciphertext: string): NotePayload {
  let parsed: unknown;
  try {
    parsed = JSON.parse(crypto.decrypt(ciphertext));
  } catch {
    // Never include ciphertext or plaintext in the error.
    throw new Error('Note could not be decrypted');
  }
  const payload = parsed as Partial<NotePayload> | null;
  if (!payload || typeof payload.markdown !== 'string' || typeof payload.ownerName !== 'string') {
    throw new Error('Note could not be decrypted');
  }
  return { version: 1, markdown: payload.markdown, ownerName: payload.ownerName };
}

async function ownerName(db: Kysely<Database>, kind: NoteOwnerKind, id: string): Promise<string> {
  const row =
    kind === 'host'
      ? await db.selectFrom('hosts').select('label as name').where('id', '=', id).executeTakeFirst()
      : await db.selectFrom('projects').select('name').where('id', '=', id).executeTakeFirst();
  if (!row) throw new Error(`Unknown ${kind}`);
  return row.name;
}

const ownerColumn = (kind: NoteOwnerKind) => (kind === 'host' ? 'host_id' : 'project_id');

export async function getNote(
  db: Kysely<Database>,
  crypto: NoteCrypto,
  kind: NoteOwnerKind,
  id: string
): Promise<{ markdown: string; updatedAt: number } | null> {
  assertUnlocked(crypto);
  const row = await db
    .selectFrom('operational_notes')
    .select(['payload_encrypted', 'updated_at'])
    .where(ownerColumn(kind), '=', id)
    .executeTakeFirst();
  if (!row) return null;
  return { markdown: decodePayload(crypto, row.payload_encrypted).markdown, updatedAt: row.updated_at };
}

/** Saves (or creates) the note of a host/project. An empty note is kept, not deleted. */
export async function saveNote(
  db: Kysely<Database>,
  crypto: NoteCrypto,
  kind: NoteOwnerKind,
  id: string,
  markdown: string
): Promise<{ updatedAt: number }> {
  assertUnlocked(crypto);
  const payload = encodePayload(crypto, markdown, await ownerName(db, kind, id));
  const now = Date.now();
  const column = ownerColumn(kind);
  const updated = await db
    .updateTable('operational_notes')
    .set({ payload_encrypted: payload, updated_at: now })
    .where(column, '=', id)
    .executeTakeFirst();
  if (Number(updated.numUpdatedRows) === 0) {
    await db
      .insertInto('operational_notes')
      .values({
        id: uuidv4(),
        owner_kind: kind,
        host_id: kind === 'host' ? id : null,
        project_id: kind === 'project' ? id : null,
        payload_encrypted: payload,
        created_at: now,
        updated_at: now,
      })
      .execute();
  }
  return { updatedAt: now };
}

/** Owners that have a note (ids only, for the command palette; no content). */
export async function listNoteOwners(
  db: Kysely<Database>,
  crypto: NoteCrypto
): Promise<Array<{ kind: NoteOwnerKind; id: string }>> {
  assertUnlocked(crypto);
  const rows = await db
    .selectFrom('operational_notes')
    .select(['owner_kind', 'host_id', 'project_id'])
    .execute();
  return rows.flatMap((row) => {
    const id = row.owner_kind === 'host' ? row.host_id : row.project_id;
    return id ? [{ kind: row.owner_kind, id }] : [];
  });
}

export interface OrphanNote {
  id: string;
  ownerKind: NoteOwnerKind;
  ownerName: string;
  markdown: string;
  updatedAt: number;
}

/** Notes whose host/project was deleted. Unreadable ones are skipped, not dropped. */
export async function listOrphans(db: Kysely<Database>, crypto: NoteCrypto): Promise<OrphanNote[]> {
  assertUnlocked(crypto);
  const rows = await db
    .selectFrom('operational_notes')
    .selectAll()
    .where('host_id', 'is', null)
    .where('project_id', 'is', null)
    .orderBy('updated_at', 'desc')
    .execute();
  return rows.flatMap((row) => {
    try {
      const payload = decodePayload(crypto, row.payload_encrypted);
      return [
        {
          id: row.id,
          ownerKind: row.owner_kind,
          ownerName: payload.ownerName,
          markdown: payload.markdown,
          updatedAt: row.updated_at,
        },
      ];
    } catch {
      return [];
    }
  });
}

/** Deletes an orphan only: notes of existing hosts/projects are never removed this way. */
export async function deleteOrphan(db: Kysely<Database>, crypto: NoteCrypto, id: string): Promise<void> {
  assertUnlocked(crypto);
  const result = await db
    .deleteFrom('operational_notes')
    .where('id', '=', id)
    .where('host_id', 'is', null)
    .where('project_id', 'is', null)
    .executeTakeFirst();
  if (Number(result.numDeletedRows) === 0) throw new Error('Note not found');
}

/** Gives an orphan a new owner of the same kind; refuses if that owner already has a note. */
export async function reassignOrphan(
  db: Kysely<Database>,
  crypto: NoteCrypto,
  noteId: string,
  ownerId: string
): Promise<void> {
  assertUnlocked(crypto);
  const note = await db
    .selectFrom('operational_notes')
    .selectAll()
    .where('id', '=', noteId)
    .where('host_id', 'is', null)
    .where('project_id', 'is', null)
    .executeTakeFirst();
  if (!note) throw new Error('Note not found');
  const column = ownerColumn(note.owner_kind);
  const taken = await db
    .selectFrom('operational_notes')
    .select('id')
    .where(column, '=', ownerId)
    .executeTakeFirst();
  if (taken) throw new Error('This item already has a note');
  const { markdown } = decodePayload(crypto, note.payload_encrypted);
  await db
    .updateTable('operational_notes')
    .set({
      [column]: ownerId,
      payload_encrypted: encodePayload(crypto, markdown, await ownerName(db, note.owner_kind, ownerId)),
      updated_at: Date.now(),
    })
    .where('id', '=', noteId)
    .execute();
}

export function setupOperationalNotesHandlers(db: Kysely<Database>): void {
  const crypto: NoteCrypto = {
    isUnlocked: () => cryptoManager.isUnlocked(),
    encrypt: (plaintext) => cryptoManager.encryptData(plaintext),
    decrypt: (ciphertext) => cryptoManager.decryptData(ciphertext),
  };

  safeHandle('notes:get', ownerSchema, (_event, owner) => getNote(db, crypto, owner.kind, owner.id));
  safeHandle('notes:save', saveSchema, (_event, note) =>
    saveNote(db, crypto, note.kind, note.id, note.markdown)
  );
  safeHandle('notes:listOwners', noPayloadSchema, () => listNoteOwners(db, crypto));
  safeHandle('notes:listOrphans', noPayloadSchema, () => listOrphans(db, crypto));
  safeHandle('notes:deleteOrphan', noteIdSchema, (_event, id) => deleteOrphan(db, crypto, id));
  safeHandle(
    'notes:reassignOrphan',
    z.object({ noteId: noteIdSchema, ownerId: z.string().min(1).max(200) }),
    (_event, { noteId, ownerId }) => reassignOrphan(db, crypto, noteId, ownerId)
  );
}
