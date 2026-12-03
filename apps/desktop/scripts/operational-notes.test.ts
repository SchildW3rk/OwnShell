import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { Kysely, SqliteDialect } from 'kysely';
import type { Database } from '@ownshell/core';
import { runIncrementalMigrations } from '../electron/db/incremental-migrations';
import {
  MAX_NOTE_BYTES,
  deleteOrphan,
  getNote,
  listNoteOwners,
  listOrphans,
  reassignOrphan,
  saveNote,
  type NoteCrypto,
} from '../electron/ipc/operational-notes';

function createDb(): Kysely<Database> {
  const sqlite = new DatabaseSync(':memory:');
  const initSource = readFileSync(path.join(__dirname, '../electron/db/init.ts'), 'utf8');
  const inline = /function getInlineMigration\(\): string \{\s*return `([\s\S]*?)`;/.exec(initSource);
  assert.ok(inline);
  sqlite.exec(inline[1].replace(/\$\{Date\.now\(\)\}/g, String(Date.now())));
  runIncrementalMigrations(sqlite as never);
  runIncrementalMigrations(sqlite as never);
  sqlite.exec('PRAGMA foreign_keys = ON');
  return new Kysely<Database>({
    dialect: new SqliteDialect({
      database: {
        close: () => sqlite.close(),
        prepare(sql: string) {
          const statement = sqlite.prepare(sql);
          return {
            reader: statement.columns().length > 0,
            all: (params: ReadonlyArray<unknown>) => statement.all(...(params as never[])),
            run: (params: ReadonlyArray<unknown>) => statement.run(...(params as never[])),
            iterate: (params: ReadonlyArray<unknown>) => statement.iterate(...(params as never[])),
          };
        },
      },
    }),
  });
}

// Reversible stand-in for AES-GCM; the real cipher is covered by backup-and-recovery.test.ts.
let unlocked = true;
const crypto: NoteCrypto = {
  isUnlocked: () => unlocked,
  encrypt: (plain) => `enc:${Buffer.from(plain).toString('base64')}`,
  decrypt: (cipher) => {
    if (!cipher.startsWith('enc:')) throw new Error(`bad ${cipher}`);
    return Buffer.from(cipher.slice(4), 'base64').toString();
  },
};

const t = 1_700_000_000_000;
async function seed(db: Kysely<Database>) {
  for (const [id, label] of [['h1', 'web-1'], ['h2', 'web-2']]) {
    await db.insertInto('hosts').values({
      id, label, hostname: `${id}.example`, port: 22, username: 'root', auth_type: 'password',
      password_encrypted: null, key_id: null, jump_host_id: null, connection_type: 'ssh', favorite: 0,
      folder_id: null, sort_order: 0, host_key_fingerprint: null, created_at: t, updated_at: t,
    }).execute();
  }
  await db.insertInto('projects').values({
    id: 'p1', name: 'Shop', host_id: 'h1', repository_path: '/srv/shop', compose_project: null,
    created_at: t, updated_at: t,
  }).execute();
}

test('notes round-trip encrypted, one per owner, never stored in plain text', async () => {
  const db = createDb();
  await seed(db);
  assert.equal(await getNote(db, crypto, 'host', 'h1'), null);

  await saveNote(db, crypto, 'host', 'h1', '# Runbook\nrestart: `systemctl restart app` – ü');
  await saveNote(db, crypto, 'host', 'h1', '# Runbook v2');
  await saveNote(db, crypto, 'project', 'p1', '');
  assert.equal((await getNote(db, crypto, 'host', 'h1'))?.markdown, '# Runbook v2');
  assert.equal((await getNote(db, crypto, 'project', 'p1'))?.markdown, '');

  const rows = await db.selectFrom('operational_notes').selectAll().execute();
  assert.equal(rows.length, 2);
  assert.ok(rows.every((row) => !row.payload_encrypted.includes('Runbook') && !row.payload_encrypted.includes('web-1')));
  assert.deepEqual(
    (await listNoteOwners(db, crypto)).sort((a, b) => a.id.localeCompare(b.id)),
    [{ kind: 'host', id: 'h1' }, { kind: 'project', id: 'p1' }]
  );

  await assert.rejects(saveNote(db, crypto, 'host', 'missing', 'x'), /Unknown host/);
  await assert.rejects(saveNote(db, crypto, 'host', 'h2', 'ü'.repeat(MAX_NOTE_BYTES / 2 + 1)), /too large/);
});

test('every operation refuses while locked', async () => {
  const db = createDb();
  await seed(db);
  await saveNote(db, crypto, 'host', 'h1', 'secret ops');
  unlocked = false;
  try {
    await assert.rejects(getNote(db, crypto, 'host', 'h1'), /locked/);
    await assert.rejects(saveNote(db, crypto, 'host', 'h1', 'x'), /locked/);
    await assert.rejects(listNoteOwners(db, crypto), /locked/);
    await assert.rejects(listOrphans(db, crypto), /locked/);
    await assert.rejects(deleteOrphan(db, crypto, 'any'), /locked/);
  } finally {
    unlocked = true;
  }
});

test('deleting the owner keeps the note as an orphan that can be reassigned or deleted', async () => {
  const db = createDb();
  await seed(db);
  await saveNote(db, crypto, 'host', 'h1', 'web-1 notes');
  await saveNote(db, crypto, 'host', 'h2', 'web-2 notes');
  await saveNote(db, crypto, 'project', 'p1', 'shop notes');
  await db.deleteFrom('hosts').where('id', '=', 'h1').execute();
  await db.deleteFrom('projects').where('id', '=', 'p1').execute();

  const orphans = await listOrphans(db, crypto);
  assert.deepEqual(
    orphans.map((o) => [o.ownerKind, o.ownerName, o.markdown]).sort(),
    [['host', 'web-1', 'web-1 notes'], ['project', 'Shop', 'shop notes']]
  );
  const hostOrphan = orphans.find((o) => o.ownerKind === 'host')!;
  const projectOrphan = orphans.find((o) => o.ownerKind === 'project')!;

  // Notes of existing owners are not deletable through the orphan path.
  const live = await db.selectFrom('operational_notes').select('id').where('host_id', '=', 'h2').executeTakeFirstOrThrow();
  await assert.rejects(deleteOrphan(db, crypto, live.id), /not found/);
  // h2 already has a note: no silent overwrite.
  await assert.rejects(reassignOrphan(db, crypto, hostOrphan.id, 'h2'), /already has a note/);

  await db.insertInto('hosts').values({
    id: 'h3', label: 'web-3', hostname: 'h3.example', port: 22, username: 'root', auth_type: 'password',
    password_encrypted: null, key_id: null, jump_host_id: null, connection_type: 'ssh', favorite: 0,
    folder_id: null, sort_order: 0, host_key_fingerprint: null, created_at: t, updated_at: t,
  }).execute();
  await reassignOrphan(db, crypto, hostOrphan.id, 'h3');
  assert.equal((await getNote(db, crypto, 'host', 'h3'))?.markdown, 'web-1 notes');

  await deleteOrphan(db, crypto, projectOrphan.id);
  assert.deepEqual(await listOrphans(db, crypto), []);
});

test('a tampered payload fails without leaking ciphertext', async () => {
  const db = createDb();
  await seed(db);
  await saveNote(db, crypto, 'host', 'h1', 'x');
  await db.updateTable('operational_notes').set({ payload_encrypted: 'garbage-ciphertext' }).execute();
  await assert.rejects(getNote(db, crypto, 'host', 'h1'), (error: Error) =>
    error.message === 'Note could not be decrypted' && !error.message.includes('garbage')
  );
  // Unreadable orphans are skipped in the list, not deleted.
  await db.deleteFrom('hosts').where('id', '=', 'h1').execute();
  assert.deepEqual(await listOrphans(db, crypto), []);
  assert.equal((await db.selectFrom('operational_notes').selectAll().execute()).length, 1);
});
