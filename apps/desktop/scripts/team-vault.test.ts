import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { Kysely, SqliteDialect } from 'kysely';
import type { Database } from '@ownshell/core';
import { runIncrementalMigrations } from '../electron/db/incremental-migrations';
import { createMeta, readMeta, unlockMeta, writeItem } from '../electron/team-vault/format';
import { syncTeamVault, type MasterCrypto } from '../electron/team-vault/sync';

function createDb(): Kysely<Database> {
  const sqlite = new DatabaseSync(':memory:');
  const initSource = readFileSync(path.join(__dirname, '../electron/db/init.ts'), 'utf8');
  const inline = /function getInlineMigration\(\): string \{\s*return `([\s\S]*?)`;/.exec(initSource);
  assert.ok(inline);
  sqlite.exec(inline[1].replace(/\$\{Date\.now\(\)\}/g, String(Date.now())));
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

// Each Mac has its own master key: a different reversible prefix per member.
const master = (name: string): MasterCrypto => ({
  isUnlocked: () => true,
  encrypt: (plain) => `${name}:${Buffer.from(plain).toString('base64')}`,
  decrypt: (cipher) => {
    assert.ok(cipher.startsWith(`${name}:`), 'secret encrypted for another Mac');
    return Buffer.from(cipher.slice(name.length + 1), 'base64').toString();
  },
});

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const T = 1_700_000_000_000;

async function member(name: string, folder: string, teamId: string, key: Buffer) {
  const db = createDb();
  const crypto = master(name);
  await db.insertInto('team_vaults').values({ id: teamId, name: 'Ops', folder_path: folder, password_encrypted: 'x', last_synced_at: null, last_error: null, created_at: T, updated_at: T }).execute();
  const sync = () => syncTeamVault(db, crypto, { id: teamId, folder }, key);
  return { db, crypto, sync };
}

async function addHost(m: { db: Kysely<Database>; crypto: MasterCrypto }, n: number, label: string, team: string | null, extra: Record<string, unknown> = {}) {
  await m.db.insertInto('hosts').values({
    id: uuid(n), label, hostname: `${label}.example`, port: 22, username: 'deploy', auth_type: 'password',
    password_encrypted: m.crypto.encrypt('s3cret'), key_id: null, jump_host_id: null, connection_type: 'ssh',
    favorite: 0, folder_id: null, sort_order: 0, team_vault_id: team, created_at: T, updated_at: T, ...extra,
  } as never).execute();
}

async function setup() {
  const folder = mkdtempSync(path.join(tmpdir(), 'ownshell-team-'));
  const { meta, key } = await createMeta(folder, 'Ops', 'correct horse');
  const a = await member('macA', folder, meta.teamId, key);
  const b = await member('macB', folder, meta.teamId, unlockMeta(await readMeta(folder), 'correct horse'));
  return { folder, meta, key, a, b, done: () => rmSync(folder, { recursive: true, force: true }) };
}

test('team folder: wrong password, no clobbering, nothing readable in plain text', async () => {
  const { folder, a, done } = await setup();
  try {
    assert.throws(() => unlockMeta(readMetaSync(folder), 'wrong'), /team:wrong-password/);
    await assert.rejects(createMeta(folder, 'Other', 'x'), /team:exists/);
    await addHost(a, 1, 'db-primary', readMetaSync(folder).teamId);
    await a.sync();
    const files = readdirSync(path.join(folder, 'items'));
    assert.deepEqual(files, [`host-${uuid(1)}.json`]);
    const raw = readFileSync(path.join(folder, 'items', files[0]), 'utf8');
    assert.ok(!raw.includes('db-primary') && !raw.includes('s3cret') && !raw.includes('deploy'));
  } finally {
    done();
  }
});

function readMetaSync(folder: string) {
  return JSON.parse(readFileSync(path.join(folder, 'ownshell-team.json'), 'utf8'));
}

test('two members: share, edit, conflict, delete, unshare', async () => {
  const { meta, a, b, done } = await setup();
  const team = meta.teamId;
  try {
    // A shares a key, a host using it, a jump host, a snippet and a credential; personal rows stay home.
    await a.db.insertInto('keys').values({ id: uuid(10), label: 'deploy key', type: 'ed25519', public_key: 'ssh-ed25519 AAA', private_key_encrypted: a.crypto.encrypt('PRIVATE'), passphrase_encrypted: null, team_vault_id: team, created_at: T, updated_at: T } as never).execute();
    await addHost(a, 2, 'bastion', team);
    await addHost(a, 1, 'web-1', team, { auth_type: 'key', password_encrypted: null, key_id: uuid(10), jump_host_id: uuid(2) });
    await addHost(a, 3, 'my-laptop-vm', null);
    await a.db.insertInto('snippets').values({ id: uuid(20), label: 'Restart', command: 'systemctl restart app', category: null, team_vault_id: team, created_at: T, updated_at: T } as never).execute();
    await a.db.insertInto('vault_credentials').values({ id: uuid(30), title: 'Grafana', username: 'admin', password_encrypted: a.crypto.encrypt('pw'), url: null, notes: null, tags: null, favorite: 0, team_vault_id: team, created_at: T, updated_at: T, last_used_at: null } as never).execute();

    assert.equal((await a.sync()).sent, 5);
    const rb = await b.sync();
    assert.equal(rb.received, 5);
    assert.deepEqual(rb.issues, []);
    const web = await b.db.selectFrom('hosts').selectAll().where('id', '=', uuid(1)).executeTakeFirstOrThrow();
    assert.equal(web.key_id, uuid(10));
    assert.equal(web.jump_host_id, uuid(2));
    assert.equal(web.team_vault_id, team);
    const key = await b.db.selectFrom('keys').selectAll().where('id', '=', uuid(10)).executeTakeFirstOrThrow();
    assert.equal(b.crypto.decrypt(key.private_key_encrypted), 'PRIVATE'); // re-encrypted for B
    assert.equal(await b.db.selectFrom('hosts').select('id').where('id', '=', uuid(3)).executeTakeFirst(), undefined);

    // Steady state: nothing moves.
    assert.deepEqual(await a.sync(), { received: 0, sent: 0, deleted: 0, ignoredFiles: 0, issues: [] });
    assert.deepEqual(await b.sync(), { received: 0, sent: 0, deleted: 0, ignoredFiles: 0, issues: [] });

    // Local-only changes (favorite, folder) are not shared.
    await b.db.updateTable('hosts').set({ favorite: 1 }).where('id', '=', uuid(1)).execute();
    assert.equal((await b.sync()).sent, 0);

    // B edits, A receives.
    await b.db.updateTable('hosts').set({ port: 2222, updated_at: T + 10 }).where('id', '=', uuid(1)).execute();
    assert.equal((await b.sync()).sent, 1);
    assert.equal((await a.sync()).received, 1);
    assert.equal((await a.db.selectFrom('hosts').select('port').where('id', '=', uuid(1)).executeTakeFirstOrThrow()).port, 2222);

    // Both edit the snippet: the newer edit wins on both sides and is reported.
    await a.db.updateTable('snippets').set({ command: 'from A', updated_at: T + 20 }).where('id', '=', uuid(20)).execute();
    await b.db.updateTable('snippets').set({ command: 'from B', updated_at: T + 30 }).where('id', '=', uuid(20)).execute();
    await a.sync();
    const rb2 = await b.sync();
    assert.deepEqual(rb2.issues.map((i) => i.reason), ['local-won']);
    const ra2 = await a.sync();
    assert.equal(ra2.received, 1);
    for (const m of [a, b]) {
      assert.equal((await m.db.selectFrom('snippets').select('command').where('id', '=', uuid(20)).executeTakeFirstOrThrow()).command, 'from B');
    }

    // A deletes the credential: tombstone, B deletes it too.
    await a.db.deleteFrom('vault_credentials').where('id', '=', uuid(30)).execute();
    await a.sync();
    assert.equal((await b.sync()).deleted, 1);
    assert.equal(await b.db.selectFrom('vault_credentials').select('id').where('id', '=', uuid(30)).executeTakeFirst(), undefined);
    assert.deepEqual(await b.sync(), { received: 0, sent: 0, deleted: 0, ignoredFiles: 0, issues: [] });

    // Unsharing removes the item for the others, the owner keeps it as personal.
    await a.db.updateTable('snippets').set({ team_vault_id: null }).where('id', '=', uuid(20)).execute();
    await a.sync();
    await b.sync();
    assert.equal(await b.db.selectFrom('snippets').select('id').where('id', '=', uuid(20)).executeTakeFirst(), undefined);
    assert.ok(await a.db.selectFrom('snippets').select('id').where('id', '=', uuid(20)).executeTakeFirst());

    // Edit beats delete: B deletes bastion while A edits it.
    await b.db.updateTable('hosts').set({ jump_host_id: null }).where('id', '=', uuid(1)).execute();
    await b.db.deleteFrom('hosts').where('id', '=', uuid(2)).execute();
    await a.db.updateTable('hosts').set({ label: 'bastion-2', updated_at: T + 40 }).where('id', '=', uuid(2)).execute();
    await a.sync();
    const rb3 = await b.sync();
    assert.ok(rb3.issues.some((i) => i.reason === 'restored'));
    assert.equal((await b.db.selectFrom('hosts').select('label').where('id', '=', uuid(2)).executeTakeFirstOrThrow()).label, 'bastion-2');
  } finally {
    done();
  }
});

test('hostile folder: foreign ids, swapped files, symlinks, conflict copies', async () => {
  const { folder, meta, key, a, b, done } = await setup();
  const team = meta.teamId;
  try {
    // A team item must never overwrite a personal row with the same id.
    await addHost(b, 5, 'personal', null);
    await writeItem(folder, team, key, { kind: 'host', id: uuid(5), rev: uuid(900), updatedAt: T + 99, fields: { label: 'evil', hostname: 'evil.example', port: 22, username: 'root', auth_type: 'password', password: null, key_id: null, jump_host_id: null, connection_type: 'ssh', persistent_session: 0 } });
    const r = await b.sync();
    assert.deepEqual(r.issues.map((i) => i.reason), ['id-taken']);
    const personal = await b.db.selectFrom('hosts').selectAll().where('id', '=', uuid(5)).executeTakeFirstOrThrow();
    assert.equal(personal.label, 'personal');
    assert.equal(personal.team_vault_id, null);

    // A file renamed to another item's name fails authentication.
    await addHost(a, 6, 'six', team);
    await a.sync();
    const items = path.join(folder, 'items');
    writeFileSync(path.join(items, `host-${uuid(7)}.json`), readFileSync(path.join(items, `host-${uuid(6)}.json`)));
    // Sync tools' conflict copies and a symlink are ignored or refused, never interpreted.
    writeFileSync(path.join(items, `host-${uuid(6)} (conflict).json`), 'x');
    symlinkSync('/etc/hosts', path.join(items, `host-${uuid(8)}.json`));
    const r2 = await b.sync();
    assert.equal(r2.ignoredFiles, 1);
    assert.deepEqual(r2.issues.filter((i) => i.reason === 'invalid-file').map((i) => i.file).sort(), [`host-${uuid(7)}.json`, `host-${uuid(8)}.json`]);
    assert.equal(await b.db.selectFrom('hosts').select('id').where('id', '=', uuid(7)).executeTakeFirst(), undefined);

    // A personal key is never exported through a shared host.
    await a.db.insertInto('keys').values({ id: uuid(11), label: 'mine', type: 'ed25519', public_key: 'p', private_key_encrypted: a.crypto.encrypt('MINE'), passphrase_encrypted: null, created_at: T, updated_at: T } as never).execute();
    await a.db.updateTable('hosts').set({ auth_type: 'key', key_id: uuid(11), updated_at: T + 1 }).where('id', '=', uuid(6)).execute();
    const r3 = await a.sync();
    assert.ok(r3.issues.some((i) => i.reason === 'personal-key' && i.id === uuid(6)));
    for (const file of readdirSync(items)) {
      if (file.endsWith('.json') && !file.includes('conflict') && !file.includes(uuid(8))) assert.ok(!readFileSync(path.join(items, file), 'utf8').includes('MINE'));
    }
  } finally {
    done();
  }
});

test('a deleted shared key stays for personal hosts; hosts wait for keys that are still on the way', async () => {
  const { folder, meta, key, a, b, done } = await setup();
  const team = meta.teamId;
  try {
    await a.db.insertInto('keys').values({ id: uuid(40), label: 'team key', type: 'ed25519', public_key: 'p', private_key_encrypted: a.crypto.encrypt('TEAMKEY'), passphrase_encrypted: null, team_vault_id: team, created_at: T, updated_at: T } as never).execute();
    await a.sync();
    await b.sync();
    // B uses the shared key for a personal host; A deletes the key from the team.
    await addHost(b, 41, 'b-personal', null, { auth_type: 'key', password_encrypted: null, key_id: uuid(40) });
    await a.db.deleteFrom('keys').where('id', '=', uuid(40)).execute();
    await a.sync();
    await b.sync();
    const personal = await b.db.selectFrom('hosts').select('key_id').where('id', '=', uuid(41)).executeTakeFirstOrThrow();
    assert.equal(personal.key_id, uuid(40));
    const kept = await b.db.selectFrom('keys').select(['team_vault_id', 'private_key_encrypted']).where('id', '=', uuid(40)).executeTakeFirstOrThrow();
    assert.equal(kept.team_vault_id, null);
    assert.equal(b.crypto.decrypt(kept.private_key_encrypted), 'TEAMKEY');
    assert.deepEqual(await b.sync(), { received: 0, sent: 0, deleted: 0, ignoredFiles: 0, issues: [] });

    // A host file arrives before its key file (sync tools deliver in any order).
    const hostFields = { label: 'needs-key', hostname: 'k.example', port: 22, username: 'root', auth_type: 'key' as const, password: null, key_id: uuid(42), jump_host_id: null, connection_type: 'ssh' as const, persistent_session: 0 as const };
    await writeItem(folder, team, key, { kind: 'host', id: uuid(43), rev: uuid(901), updatedAt: T + 5, fields: hostFields });
    const early = await b.sync();
    assert.deepEqual(early.issues.map((i) => i.reason), ['missing-ref']);
    assert.equal(await b.db.selectFrom('hosts').select('id').where('id', '=', uuid(43)).executeTakeFirst(), undefined);
    await writeItem(folder, team, key, { kind: 'key', id: uuid(42), rev: uuid(902), updatedAt: T + 5, fields: { label: 'late key', type: 'ed25519', public_key: 'p', private_key: 'LATE', passphrase: null } });
    const late = await b.sync();
    assert.equal(late.received, 2);
    assert.equal((await b.db.selectFrom('hosts').select('key_id').where('id', '=', uuid(43)).executeTakeFirstOrThrow()).key_id, uuid(42));
    assert.deepEqual(await b.sync(), { received: 0, sent: 0, deleted: 0, ignoredFiles: 0, issues: [] });
  } finally {
    done();
  }
});
