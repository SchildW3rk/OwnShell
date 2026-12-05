import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chmodSync, closeSync, mkdtempSync, openSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { gzipSync } from 'node:zlib';
import { createCipheriv, pbkdf2Sync, randomBytes, scryptSync } from 'node:crypto';
import { Kysely, SqliteDialect } from 'kysely';
import { MongoClient } from 'mongodb';
import {
  SETTINGS_KEYS,
  encrypt,
  generateRecoveryKey,
  hashRecoveryKey,
  usesCurrentKdf,
  type Database,
} from '@ownshell/core';
import { runIncrementalMigrations } from '../electron/db/incremental-migrations';
import { restrictDatabaseFiles } from '../electron/db/file-permissions';
import {
  BACKUP_LIMITS,
  BackupManager,
  parseVaultJson,
  readVaultFile,
  writeVaultFile,
} from '../electron/backup/backup-manager';
import { VAULT_MAGIC } from '../electron/backup/types';
import {
  applyUriCredentials,
  assertNoSecretUriOptions,
  MongoUriOptionError,
  splitUriCredentials,
} from '../electron/db-explorer/connection/uri-credentials';
import { MongoDBAdapter } from '../electron/db-explorer/adapters/mongodb-adapter';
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
  const limits = { ...BACKUP_LIMITS, maxFileBytes: 1024 * 1024, maxJsonBytes: 1024 * 1024 };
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
    secretOptions: [],
  });
  assert.deepEqual(splitUriCredentials('mongodb+srv://user@cluster.example/db'), {
    uri: 'mongodb+srv://cluster.example/db',
    username: 'user',
    password: null,
    secretOptions: [],
  });
  // The driver reads `h/db?appName=me` as a user name and refuses the string, so a save does too.
  assert.throws(() => splitUriCredentials('mongodb://h/db?appName=me@x'), MongoUriOptionError);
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
      // The driver cannot parse it: the profile is restored without the string.
      connection('mongo-broken', 'mongodb+srv://root:plain-pw-3@h1,h2/app?proxyPassword=plain-pw-4', null),
    ],
  }));
  await new BackupManager(db).restoreVault(vault);

  const dump = dumpDatabase();
  assert.ok(!dump.includes('plain-pw-1') && !dump.includes('plain%2Dpw-1') && !dump.includes('plain-pw-2'));
  assert.ok(!dump.includes('plain-pw-3') && !dump.includes('plain-pw-4'));
  const rows = await db.selectFrom('db_connections').selectAll().orderBy('id').execute();
  const both = rows.find((row) => row.id === 'mongo-both')!;
  const uriOnly = rows.find((row) => row.id === 'mongo-uri-only')!;
  assert.equal(uriOnly.connection_uri, 'mongodb://h1:27017,h2:27017/app');
  assert.equal(uriOnly.username, 'admin');
  assert.equal(cryptoManager.decryptData(uriOnly.password_encrypted!), 'plain-pw-1');
  assert.equal(both.connection_uri, 'mongodb://db.example/app');
  assert.equal(cryptoManager.decryptData(both.password_encrypted!), 'kept-pw');
  assert.equal(rows.find((row) => row.id === 'mongo-broken')!.connection_uri, null);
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

test('a backup is read through one descriptor with a hard cap, not trusting the size it reported', { skip: process.platform === 'win32' }, async () => {
  const limits = { ...BACKUP_LIMITS, maxFileBytes: 64 * 1024 };
  // stat() reports size 0 for /dev/zero: only a capped read through the descriptor stops it.
  await assert.rejects(readVaultFile('/dev/zero', limits), (error: Error & { i18nKey?: string }) => {
    assert.equal(error.i18nKey, 'backup.tooLarge');
    return true;
  });
  const dir = mkdtempSync(path.join(tmpdir(), 'ownshell-backup-'));
  const exact = path.join(dir, 'exact.ownshell-vault');
  writeFileSync(exact, Buffer.alloc(limits.maxFileBytes, 7));
  assert.equal((await readVaultFile(exact, limits)).length, limits.maxFileBytes);
});

test('a backup with too many entries is refused with a translatable error', async () => {
  const manager = new BackupManager(db);
  const limits = { ...BACKUP_LIMITS, maxListItems: 3, maxTotalItems: 5 };
  const host = (id: string) => ({ id, label: id, hostname: 'h', port: 22, username: 'u', auth_type: 'password', key_id: null, created_at: t, updated_at: t, password: null });
  const tooManyItems = (error: Error & { i18nKey?: string; i18nParams?: Record<string, number> }) => {
    assert.equal(error.i18nKey, 'backup.tooManyItems');
    assert.deepEqual(error.i18nParams, { maxListItems: 3, maxTotalItems: 5 });
    return true;
  };
  const backupOf = (vault: object) => legacyBackup('pw', gzipSync(JSON.stringify(vault)));

  // One list over the cap.
  await assert.rejects(manager.decryptVault(backupOf({ ...minimalVault, hosts: ['a', 'b', 'c', 'd'].map(host) }), 'pw', limits), tooManyItems);
  // Lists within the cap, the total over it; nested lists (environment variables) count too.
  const variables = [{ key: 'A', value: '1' }, { key: 'B', value: '2' }, { key: 'C', value: '3' }];
  const environment = { id: 'env', name: 'env', variables, created_at: t, updated_at: t };
  await assert.rejects(
    manager.decryptVault(backupOf({ ...minimalVault, hosts: ['a', 'b'].map(host), vaultEnvironments: [environment] }), 'pw', limits),
    tooManyItems
  );
  assert.throws(() => parseVaultJson(JSON.stringify({ ...minimalVault, snippets: [1, 2, 3, 4] }), limits), tooManyItems);
  assert.equal((await manager.decryptVault(backupOf({ ...minimalVault, hosts: ['a', 'b', 'c'].map(host) }), 'pw', limits)).hosts.length, 3);
});

test('an exported backup that overwrites an existing file becomes owner-only', { skip: process.platform === 'win32' }, async () => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'ownshell-export-')), 'backup.ownshell-vault');
  writeFileSync(file, 'older, longer contents', { mode: 0o644 });
  chmodSync(file, 0o644);
  await writeVaultFile(file, Buffer.from('new'));
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(readFileSync(file, 'utf8'), 'new');
});

test('a legacy unlock cannot overwrite a recovery reset that runs at the same time, and a lock wins over a running unlock', async () => {
  const { db: raceDb } = createTestDb();
  cryptoManager.init(raceDb);
  try {
    const salt = randomBytes(32);
    const hashSalt = randomBytes(16);
    const legacyKey = pbkdf2Sync('old-pw', salt, 100_000, 32, 'sha256');
    const recoveryKey = generateRecoveryKey();
    for (const [key, value] of [
      [SETTINGS_KEYS.MASTER_KEY_SALT, salt.toString('hex')],
      [SETTINGS_KEYS.MASTER_PASSWORD_HASH, `${hashSalt.toString('hex')}$${scryptSync('old-pw', hashSalt, 64).toString('hex')}`],
      [SETTINGS_KEYS.RECOVERY_KEY_HASH, hashRecoveryKey(recoveryKey)],
    ]) {
      await raceDb.insertInto('app_settings').values({ key, value, updated_at: t }).execute();
    }
    await raceDb.insertInto('vault_credentials').values({
      id: 'cred', title: 'Old', username: null, password_encrypted: encrypt('legacy-secret', legacyKey),
      url: null, notes: null, tags: null, favorite: 0, created_at: t, updated_at: t, last_used_at: null,
    }).execute();

    // The legacy unlock starts first and spends longest in its KDF upgrade; the reset commits meanwhile.
    const [unlocked, reset] = await Promise.all([
      cryptoManager.unlock('old-pw'),
      cryptoManager.resetWithRecoveryKey(recoveryKey, 'new-pw'),
    ]);
    assert.equal(unlocked, true);
    assert.equal(reset.success, true);

    // The reset is what is stored: the new password opens it, the old one does not.
    cryptoManager.lock();
    assert.equal(await cryptoManager.unlock('old-pw'), false);
    assert.equal(await cryptoManager.unlock('new-pw'), true);
    const row = await raceDb.selectFrom('vault_credentials').selectAll().executeTakeFirstOrThrow();
    assert.equal(cryptoManager.decryptData(row.password_encrypted), '');
    cryptoManager.lock();

    // Locked while the unlock is deriving its key: the app stays locked.
    const pending = cryptoManager.unlock('new-pw');
    await new Promise((resolve) => setTimeout(resolve, 20));
    cryptoManager.lock();
    await assert.rejects(pending, /locked while unlocking/);
    assert.equal(cryptoManager.isUnlocked(), false);

    // Locked while an unlock still waits behind another job: it must not start afterwards and unlock.
    const ahead = cryptoManager.unlock('wrong-pw');
    const queued = cryptoManager.unlock('new-pw');
    cryptoManager.lock();
    assert.equal(await ahead, false);
    await assert.rejects(queued, /locked while unlocking/);
    assert.equal(cryptoManager.isUnlocked(), false);
    assert.equal(await cryptoManager.unlock('new-pw'), true);
  } finally {
    cryptoManager.lock();
    cryptoManager.init(db);
  }
});

test('Mongo connection strings: secret options are removed, credentials go back into multi-host and srv URIs', () => {
  const split = splitUriCredentials(
    'mongodb://admin:pw-secret@h1:27017,h2:27017/app?replicaSet=rs&tlsCertificateKeyFilePassword=kp-secret&proxyHost=px&proxyPassword=pp-secret&authMechanismProperties=SERVICE_NAME:mongo,AWS_SESSION_TOKEN:tok-secret'
  );
  assert.deepEqual(split.secretOptions, ['proxyPassword', 'tlsCertificateKeyFilePassword', 'authMechanismProperties.AWS_SESSION_TOKEN']);
  assert.ok(!split.uri.includes('-secret'), split.uri);
  assert.match(split.uri, /^mongodb:\/\/h1:27017,h2:27017\/app\?/);
  assert.match(decodeURIComponent(split.uri), /authMechanismProperties=SERVICE_NAME:mongo(&|$)/);
  assert.throws(() => assertNoSecretUriOptions(split), /proxyPassword.*cannot be saved/);
  assert.doesNotThrow(() => assertNoSecretUriOptions(splitUriCredentials('mongodb://u:p@h/db')));

  const srv = new URL(applyUriCredentials('mongodb+srv://cluster.example/db?retryWrites=true', 'u@x', 'p%:/@'));
  assert.equal(decodeURIComponent(srv.username), 'u@x');
  assert.equal(decodeURIComponent(srv.password), 'p%:/@');
  assert.equal(srv.host, 'cluster.example');
  // Credentials already in the URI win.
  assert.equal(applyUriCredentials('mongodb://a:b@h1,h2/db', 'c', 'd'), 'mongodb://a:b@h1,h2/db');
});

test('Mongo connection strings: every spelling of a secret option goes, strings the driver cannot parse are refused', () => {
  const split = splitUriCredentials(
    'mongodb://h/db?proxyPassword=a-secret&PROXYPASSWORD=b-secret&proxypassword=c-secret&appName=x' +
      '&authMechanismProperties=SERVICE_NAME:m,aws_session_token:d-secret&AUTHMECHANISMPROPERTIES=AWS_SESSION_TOKEN:e-secret'
  );
  assert.ok(!split.uri.includes('-secret'), split.uri);
  assert.deepEqual(split.secretOptions, ['proxyPassword', 'authMechanismProperties.AWS_SESSION_TOKEN']);
  assert.match(decodeURIComponent(split.uri), /appName=x/);
  assert.match(decodeURIComponent(split.uri), /authMechanismProperties=SERVICE_NAME:m(&|$)/);

  for (const bad of ['mongodb://u:pw@/db?proxyPassword=x', 'mongodb+srv://u:pw@h1,h2/db', 'MONGODB://u:pw@h/db', 'u:pw@h/db', 'not a uri']) {
    assert.throws(
      () => splitUriCredentials(bad),
      (error: unknown) => error instanceof MongoUriOptionError && error.i18nKey === 'db.connectionUriInvalid' && !error.message.includes('pw'),
      bad
    );
  }
  // The form also keeps PostgreSQL/MySQL/Redis strings (unused for connecting): credentials still go.
  assert.deepEqual(splitUriCredentials('postgres://u:pw@db/app?sslmode=require'), {
    uri: 'postgres://db/app?sslmode=require',
    username: 'u',
    password: 'pw',
    secretOptions: [],
  });
});

test('mongosh gets the connection string without any password and asks for it itself', async () => {
  const { buildShellLaunch } = await import('../electron/ipc/database-explorer/connections');
  const base = {
    id: 'c1', name: 'm', type: 'mongodb', host: 'db.internal', port: 27018, database: 'app', username: 'ad min',
    auth_database: 'admin', replica_set: 'rs0', connection_mode: 'local', read_only: 0, password_encrypted: null,
  };
  const launch = (extra: object) =>
    buildShellLaunch({ ...base, ...extra } as unknown as Parameters<typeof buildShellLaunch>[0]);
  const built = launch({ connection_uri: null });
  if (built.shell) {
    assert.deepEqual(built.args, ['mongodb://ad%20min@db.internal:27018/app?authSource=admin&replicaSet=rs0']);
    assert.equal(built.env, undefined);
    // A string an older version stored with the password in it: the password does not reach argv.
    const legacy = launch({ username: null, connection_uri: 'mongodb://root:legacy-secret@h1,h2/app?proxyPassword=px-secret' });
    assert.ok(!JSON.stringify(legacy).includes('secret'), JSON.stringify(legacy));
    assert.deepEqual(legacy.args, ['mongodb://root@h1,h2/app']);
  } else {
    assert.equal(built.reason, 'missing-tool');
  }
});

test('a restored multi-host Mongo profile gets its credentials back and parses in the driver', async () => {
  assert.equal(await cryptoManager.unlock('old-master'), true);
  const vault = parseVaultJson(JSON.stringify({
    ...minimalVault,
    dbConnections: [{
      id: 'mongo-rs', name: 'rs', type: 'mongodb', host: null, port: null, database: 'app', username: null, password: null,
      connection_mode: 'local', ssh_host_id: null, ssh_tunnel_enabled: 0, ssl_enabled: 0, color: null,
      connection_uri: 'mongodb://admin:p%40ss%2F1@h1:27017,h2:27018/app?replicaSet=rs&authSource=admin', created_at: t, updated_at: t,
    }],
  }));
  await new BackupManager(db).restoreVault(vault);
  const row = await db.selectFrom('db_connections').selectAll().where('id', '=', 'mongo-rs').executeTakeFirstOrThrow();
  assert.equal(row.connection_uri, 'mongodb://h1:27017,h2:27018/app?replicaSet=rs&authSource=admin');

  const adapter = new MongoDBAdapter({
    connectionUri: row.connection_uri!,
    username: row.username!,
    password: cryptoManager.decryptData(row.password_encrypted!),
    database: 'app',
  });
  const uri = (adapter as unknown as { buildConnectionUri(): string }).buildConnectionUri();
  const client = new MongoClient(uri);
  assert.equal(client.options.credentials?.username, 'admin');
  assert.equal(client.options.credentials?.password, 'p@ss/1');
  assert.deepEqual(client.options.hosts.map(String), ['h1:27017', 'h2:27018']);
  assert.equal(client.options.replicaSet, 'rs');
  await client.close();
  cryptoManager.lock();
});

test('one database file that cannot be restricted is reported and does not stop the others', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, () => {
  const dir = path.join(mkdtempSync(path.join(tmpdir(), 'ownshell-perm-')), 'userData');
  const dbPath = path.join(dir, 'ownshell.db');
  assert.deepEqual(restrictDatabaseFiles(dir, dbPath), []);
  // A journal the user does not own (root-owned, world-readable): chmod fails with EPERM.
  symlinkSync('/etc/hosts', `${dbPath}-journal`);
  chmodSync(dbPath, 0o644);
  chmodSync(dir, 0o755);
  const exposed = restrictDatabaseFiles(dir, dbPath);
  assert.equal(exposed.length, 1);
  assert.match(exposed[0], /ownshell\.db-journal \(EPERM\)/);
  assert.equal(statSync(dbPath).mode & 0o777, 0o600);
  assert.equal(statSync(dir).mode & 0o777, 0o700);
});

test('psql, mysql and redis-cli shells use the profile TLS settings', async () => {
  const { buildShellLaunch } = await import('../electron/ipc/database-explorer/connections');
  const launch = (extra: object, ca?: string) => buildShellLaunch({
    id: 'c2', name: 'x', host: 'db.internal', port: 5432, database: 'app', username: 'u',
    connection_mode: 'local', read_only: 0, password_encrypted: null, ...extra,
  } as unknown as Parameters<typeof buildShellLaunch>[0], ca);
  const pg = launch({ type: 'postgres', ssl_mode: 'require' }, '/tmp/ca.pem');
  if (pg.shell) {
    assert.equal(pg.env?.PGSSLMODE, 'verify-full');
    assert.equal(pg.env?.PGSSLROOTCERT, '/tmp/ca.pem');
    assert.equal(launch({ type: 'postgres', ssl_mode: 'require-no-verify' }).env?.PGSSLMODE, 'require');
    assert.equal(launch({ type: 'postgres', ssl_mode: 'disabled' }).env?.PGSSLMODE, undefined);
  }
  const my = launch({ type: 'mysql', ssl_mode: 'require' }, '/tmp/ca.pem');
  if (my.shell) {
    assert.ok(my.args.includes('--loose-ssl-mode=VERIFY_IDENTITY') && my.args.includes('--ssl-ca=/tmp/ca.pem'), my.args.join(' '));
    assert.equal(my.args.at(-1), 'app'); // the database stays the last, positional argument
  }
  const redis = launch({ type: 'redis', ssl_mode: 'require-no-verify', database: '0' });
  if (redis.shell) assert.ok(redis.args.includes('--tls') && redis.args.includes('--insecure'), redis.args.join(' '));
  // redis-cli checks the CA but never the host name, so verify mode gets no shell (as exports).
  assert.deepEqual(launch({ type: 'redis', ssl_mode: 'require', database: '0' }, '/tmp/ca.pem'), { shell: null, args: [], reason: 'redis-tls-verify' });
});

test('psql gets the profile database as one literal name, never as a connection string', async () => {
  const { buildShellLaunch } = await import('../electron/ipc/database-explorer/connections');
  const launch = (database: string | null) => buildShellLaunch({
    id: 'c3', name: 'x', type: 'postgres', host: 'db.internal', port: 5432, database, username: 'u',
    connection_mode: 'local', read_only: 0, password_encrypted: null, ssl_mode: 'require',
  } as unknown as Parameters<typeof buildShellLaunch>[0], '/tmp/ca.pem');
  const pg = launch('host=evil sslmode=disable');
  if (!pg.shell) return assert.equal(pg.reason, 'missing-tool');
  assert.deepEqual(pg.args, ['-h', 'db.internal', '-p', '5432', '-U', 'u', '-d', "dbname='host=evil sslmode=disable'"]);
  assert.equal(pg.env?.PGSSLMODE, 'verify-full');
  assert.ok(!launch(null).args.includes('-d'));
});
