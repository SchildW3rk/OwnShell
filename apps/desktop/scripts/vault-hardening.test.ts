import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chmodSync, closeSync, mkdtempSync, openSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { gzipSync } from 'node:zlib';
import { createCipheriv, pbkdf2Sync, randomBytes, scryptSync } from 'node:crypto';
import { Kysely, SqliteDialect } from 'kysely';
import { SETTINGS_KEYS, encrypt, usesCurrentKdf, type Database } from '@ownshell/core';
import { runIncrementalMigrations } from '../electron/db/incremental-migrations';
import { restrictDatabaseFiles } from '../electron/db/file-permissions';
import { BackupManager, parseVaultJson, readVaultFile } from '../electron/backup/backup-manager';
import { VAULT_MAGIC } from '../electron/backup/types';
import { splitUriCredentials } from '../electron/db-explorer/connection/uri-credentials';
import { cryptoManager } from '../electron/security/crypto';

// better-sqlite3 is built for Electron's ABI, so the tests run Kysely on node:sqlite.
function createTestDb(): { db: Kysely<Database>; sqlite: DatabaseSync } {
  const sqlite = new DatabaseSync(':memory:');
  const initSource = readFileSync(path.join(__dirname, '../electron/db/init.ts'), 'utf8');
  const inline = /function getInlineMigration\(\): string \{\s*return `([\s\S]*?)`;/.exec(initSource);
  assert.ok(inline, 'inline migration not found in init.ts');
  sqlite.exec(inline[1].replace(/\$\{Date\.now\(\)\}/g, String(Date.now())));
  runIncrementalMigrations(sqlite as never);
  runIncrementalMigrations(sqlite as never);
  sqlite.exec('PRAGMA foreign_keys = ON');

  const db = new Kysely<Database>({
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
  return { db, sqlite };
}

const { db, sqlite } = createTestDb();
cryptoManager.init(db);
const t = 1_700_000_000_000;
const setting = (key: string) =>
  db.selectFrom('app_settings').select('value').where('key', '=', key).executeTakeFirst().then((row) => row?.value);

/** Every stored value of every table, to look for a plaintext secret. */
function dumpDatabase(): string {
  const tables = sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>;
  return tables.map(({ name }) => JSON.stringify(sqlite.prepare(`SELECT * FROM "${name}"`).all())).join('\n');
}

test('a vault from 2.2.0 still unlocks and is upgraded to the new KDF on unlock', async () => {
  // Exactly what 2.2.0 stored: PBKDF2-SHA256 100k master key, scrypt N=2^14 `salt$hash`.
  const salt = randomBytes(32);
  const hashSalt = randomBytes(16);
  const legacyKey = pbkdf2Sync('old-master', salt, 100_000, 32, 'sha256');
  const legacyHash = `${hashSalt.toString('hex')}$${scryptSync('old-master', hashSalt, 64).toString('hex')}`;
  for (const [key, value] of [
    [SETTINGS_KEYS.MASTER_KEY_SALT, salt.toString('hex')],
    [SETTINGS_KEYS.MASTER_PASSWORD_HASH, legacyHash],
  ]) {
    await db.insertInto('app_settings').values({ key, value, updated_at: t }).execute();
  }
  await db.insertInto('vault_credentials').values({
    id: 'cred-legacy', title: 'Old', username: null, password_encrypted: encrypt('legacy-secret', legacyKey),
    url: null, notes: null, tags: null, favorite: 0, created_at: t, updated_at: t, last_used_at: null,
  }).execute();

  assert.equal(await cryptoManager.unlock('wrong'), false);
  assert.equal(cryptoManager.isUnlocked(), false);

  let started = performance.now();
  assert.equal(await cryptoManager.unlock('old-master'), true);
  console.log(`  upgrade unlock: ${Math.round(performance.now() - started)} ms`);
  const row = await db.selectFrom('vault_credentials').selectAll().where('id', '=', 'cred-legacy').executeTakeFirstOrThrow();
  assert.equal(cryptoManager.decryptData(row.password_encrypted), 'legacy-secret');

  // Upgraded: key wrapped under scrypt N=2^17, versioned hash, legacy salt gone.
  const wrapped = await setting(SETTINGS_KEYS.MASTER_KEY_WRAPPED);
  const hash = await setting(SETTINGS_KEYS.MASTER_PASSWORD_HASH);
  assert.ok(wrapped?.startsWith('scrypt$131072$8$1$'));
  assert.ok(hash?.startsWith('scrypt$131072$8$1$'));
  assert.ok(usesCurrentKdf(wrapped!) && usesCurrentKdf(hash!));
  assert.equal(await setting(SETTINGS_KEYS.MASTER_KEY_SALT), undefined);

  // Unlocks again from the new form, same data key.
  cryptoManager.lock();
  assert.equal(await cryptoManager.unlock('old-master2'), false);
  started = performance.now();
  assert.equal(await cryptoManager.unlock('old-master'), true);
  console.log(`  unlock: ${Math.round(performance.now() - started)} ms`);
  assert.equal(cryptoManager.decryptData(row.password_encrypted), 'legacy-secret');
  cryptoManager.lock();
});

test('a new vault uses a random wrapped master key and the new KDF parameters', async () => {
  const { db: freshDb } = createTestDb();
  cryptoManager.init(freshDb);
  try {
    await cryptoManager.initialize('fresh-master');
    const encrypted = cryptoManager.encryptData('fresh-secret');
    const get = (key: string) =>
      freshDb.selectFrom('app_settings').select('value').where('key', '=', key).executeTakeFirst().then((r) => r?.value);
    assert.ok((await get(SETTINGS_KEYS.MASTER_KEY_WRAPPED))?.startsWith('scrypt$131072$8$1$'));
    assert.ok((await get(SETTINGS_KEYS.MASTER_PASSWORD_HASH))?.startsWith('scrypt$131072$8$1$'));
    assert.equal(await get(SETTINGS_KEYS.MASTER_KEY_SALT), undefined);

    cryptoManager.lock();
    assert.equal(await cryptoManager.unlock('fresh-master'), true);
    assert.equal(cryptoManager.decryptData(encrypted), 'fresh-secret');
    cryptoManager.lock();
  } finally {
    cryptoManager.init(db);
  }
});

/** A backup file in the 2.2.0 format (version 1, scrypt N=2^14). */
function legacyBackup(password: string, payload: Buffer): Buffer {
  const salt = randomBytes(32);
  const iv = randomBytes(16);
  const key = scryptSync(password, salt, 32, { N: 16384, r: 8, p: 1 });
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([cipher.update(payload), cipher.final()]);
  return Buffer.concat([VAULT_MAGIC, Buffer.from([1]), salt, iv, cipher.getAuthTag(), body]);
}

const minimalVault = { version: 1, exportedAt: t, appVersion: '2.2.0', hosts: [], keys: [], tunnels: [], snippets: [], s3Connections: [] };

test('backups use the new scrypt cost and 2.2.0 backups stay importable', async () => {
  assert.equal(await cryptoManager.unlock('old-master'), true);
  const manager = new BackupManager(db);
  const exported = await manager.exportVault('backup-pw');
  assert.equal(exported[VAULT_MAGIC.length], 2);
  assert.ok((await manager.decryptVault(exported, 'backup-pw')).vaultCredentials?.length);
  await assert.rejects(manager.decryptVault(exported, 'nope'), /Wrong password/);

  const old = legacyBackup('pw', gzipSync(JSON.stringify(minimalVault)));
  assert.equal((await manager.decryptVault(old, 'pw')).appVersion, '2.2.0');
  cryptoManager.lock();
});

test('a decompression bomb or oversized backup is rejected without crashing', async () => {
  const manager = new BackupManager(db);
  const limits = { maxFileBytes: 1024 * 1024, maxJsonBytes: 1024 * 1024 };
  // ~16 KB of gzip that inflates to 16 MB.
  const bomb = legacyBackup('pw', gzipSync(Buffer.alloc(16 * 1024 * 1024, 0x20)));
  assert.ok(bomb.length < 64 * 1024);
  await assert.rejects(manager.decryptVault(bomb, 'pw', limits), (error: Error & { i18nKey?: string }) => {
    assert.equal(error.i18nKey, 'backup.tooLarge');
    return true;
  });
  await assert.rejects(manager.decryptVault(Buffer.alloc(limits.maxFileBytes + 1), 'pw', limits), /too large/);

  const dir = mkdtempSync(path.join(tmpdir(), 'ownshell-backup-'));
  const big = path.join(dir, 'big.ownshell-vault');
  writeFileSync(big, Buffer.alloc(limits.maxFileBytes + 1));
  await assert.rejects(readVaultFile(big, limits), /too large/);
});

test('connection URI credentials are split off, including multi-host URIs', () => {
  assert.deepEqual(splitUriCredentials('mongodb://admin:s3cr%40t@h1:27017,h2:27017/app?replicaSet=rs'), {
    uri: 'mongodb://h1:27017,h2:27017/app?replicaSet=rs',
    username: 'admin',
    password: 's3cr@t',
  });
  assert.deepEqual(splitUriCredentials('mongodb+srv://user@cluster.example/db'), {
    uri: 'mongodb+srv://cluster.example/db',
    username: 'user',
    password: null,
  });
  assert.deepEqual(splitUriCredentials('mongodb://h/db?appName=me@x'), {
    uri: 'mongodb://h/db?appName=me@x',
    username: null,
    password: null,
  });
});

test('a crafted backup cannot leave a plaintext password in the database', async () => {
  assert.equal(await cryptoManager.unlock('old-master'), true);
  const connection = (id: string, uri: string, password: string | null) => ({
    id, name: id, type: 'mongodb', host: null, port: null, database: null, username: null, password,
    connection_mode: 'local', ssh_host_id: null, ssh_tunnel_enabled: 0, ssl_enabled: 0, color: null,
    connection_uri: uri, created_at: t, updated_at: t,
  });
  const vault = parseVaultJson(JSON.stringify({
    ...minimalVault,
    dbConnections: [
      connection('mongo-uri-only', 'mongodb://admin:plain%2Dpw-1@h1:27017,h2:27017/app', null),
      connection('mongo-both', 'mongodb://root:plain-pw-2@db.example/app', 'kept-pw'),
    ],
  }));
  await new BackupManager(db).restoreVault(vault);

  const dump = dumpDatabase();
  assert.ok(!dump.includes('plain-pw-1') && !dump.includes('plain%2Dpw-1') && !dump.includes('plain-pw-2'));
  const rows = await db.selectFrom('db_connections').selectAll().orderBy('id').execute();
  const both = rows.find((row) => row.id === 'mongo-both')!;
  const uriOnly = rows.find((row) => row.id === 'mongo-uri-only')!;
  assert.equal(uriOnly.connection_uri, 'mongodb://h1:27017,h2:27017/app');
  assert.equal(uriOnly.username, 'admin');
  assert.equal(cryptoManager.decryptData(uriOnly.password_encrypted!), 'plain-pw-1');
  assert.equal(both.connection_uri, 'mongodb://db.example/app');
  assert.equal(cryptoManager.decryptData(both.password_encrypted!), 'kept-pw');
  cryptoManager.lock();
});

test('the vault database, its WAL files and the data directory are owner-only', { skip: process.platform === 'win32' }, () => {
  const dir = path.join(mkdtempSync(path.join(tmpdir(), 'ownshell-perm-')), 'userData');
  const dbPath = path.join(dir, 'ownshell.db');
  const mode = (file: string) => statSync(file).mode & 0o777;

  // Fresh profile: directory and file are created owner-only, SQLite's WAL/SHM follow the file.
  restrictDatabaseFiles(dir, dbPath);
  assert.equal(mode(dir), 0o700);
  assert.equal(mode(dbPath), 0o600);
  const vaultDb = new DatabaseSync(dbPath);
  vaultDb.exec('PRAGMA journal_mode = WAL; CREATE TABLE t (v TEXT); INSERT INTO t VALUES (1);');
  assert.equal(mode(`${dbPath}-wal`), 0o600);
  assert.equal(mode(`${dbPath}-shm`), 0o600);
  vaultDb.close();

  // Older install: world-readable files are tightened on the next start.
  for (const file of [dbPath, `${dbPath}-wal`]) {
    closeSync(openSync(file, 'a'));
    chmodSync(file, 0o644);
  }
  chmodSync(dir, 0o755);
  restrictDatabaseFiles(dir, dbPath);
  assert.equal(mode(dir), 0o700);
  assert.equal(mode(dbPath), 0o600);
  assert.equal(mode(`${dbPath}-wal`), 0o600);
});
