import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { BrowserWindow } from 'electron';
import { __testIpcMainHandlers } from 'electron';
import { Kysely, SqliteDialect } from 'kysely';
import type { Database } from '@ownshell/core';
import { runIncrementalMigrations } from '../electron/db/incremental-migrations';
import { migrateLegacyConnectionUris, setupDBConnectionHandlers } from '../electron/ipc/database-explorer/connections';
import { setupDBExplorerCoreHandlers } from '../electron/ipc/database-explorer/core';
import type { DBExplorerHandlerContext } from '../electron/ipc/database-explorer/context';
import { dbConnectionManager } from '../electron/db-explorer/connection-manager';
import { cryptoManager } from '../electron/security/crypto';
import { localPtyManager } from '../electron/pty/local-pty-manager';

const frame = { url: 'ownshell://app/index.html' };
const event = { senderFrame: frame, sender: { mainFrame: frame } };

test('changing a live profile to read-only ends its open sessions; cosmetic edits do not', async (t) => {
  const rows: Record<string, Record<string, unknown>> = {
    p1: { id: 'p1', name: 'Prod', type: 'postgres', host: 'db.test', port: 5432, read_only: 0 },
    p2: { id: 'p2', name: 'Other', type: 'postgres', host: 'db2.test', port: 5432, read_only: 0 },
  };
  setupDBConnectionHandlers({
    dbConnectionQueries: {
      getById: async (id: string) => ({ ...rows[id] }),
      update: async (id: string, patch: Record<string, unknown>) => Object.assign(rows[id], patch),
    },
  } as unknown as DBExplorerHandlerContext);
  const update = (...args: unknown[]) => __testIpcMainHandlers.get('db:dbconnections:update')(event, ...args);

  const sent: Array<{ connectionId: string; status: string }> = [];
  dbConnectionManager.setMainWindow({ webContents: { send: (_channel: string, state: never) => sent.push(state) } } as unknown as BrowserWindow);
  const live = (dbConnectionManager as unknown as { connections: Map<string, unknown> }).connections;
  for (const [id, configId] of [['s1', 'p1'], ['s2', 'p2']]) {
    live.set(id, {
      id, configId, type: 'postgres', readOnly: false, status: 'connected',
      adapter: { disconnect: async () => undefined, isConnected: () => true },
    });
  }

  assert.deepEqual(await update('p1', { name: 'Production', color: '#f00', host: 'db.test' }), { success: true });
  assert.doesNotThrow(() => dbConnectionManager.assertWritable('s1'));

  // Dumps run with the profile's execution mode, so changing it ends the session too.
  assert.deepEqual(await update('p2', { executionMode: 'docker', dockerContainer: 'pg' }), { success: true });
  assert.throws(() => dbConnectionManager.assertWritable('s2'), { code: 'CONNECTION_NOT_FOUND' });
  live.set('s2', {
    id: 's2', configId: 'p2', type: 'postgres', readOnly: false, status: 'connected',
    adapter: { disconnect: async () => undefined, isConnected: () => true },
  });
  sent.length = 0;

  assert.deepEqual(await update('p1', { readOnly: true }), { success: true });
  assert.throws(() => dbConnectionManager.assertWritable('s1'), { code: 'CONNECTION_NOT_FOUND' });
  assert.deepEqual(sent.map(({ connectionId, status }) => [connectionId, status]), [['s1', 'disconnected']]);
  assert.doesNotThrow(() => dbConnectionManager.assertWritable('s2'));

  // A new password is encrypted with a fresh IV, so it counts as a change by itself.
  t.mock.method(cryptoManager, 'encryptData', (value: string) => `enc:${value}`);
  assert.deepEqual(await update('p2', { password: 'changed' }), { success: true });
  assert.throws(() => dbConnectionManager.assertWritable('s2'), { code: 'CONNECTION_NOT_FOUND' });
  live.clear();
});

function createTestDb(): Kysely<Database> {
  const sqlite = new DatabaseSync(':memory:');
  const initSource = readFileSync(path.join(__dirname, '../electron/db/init.ts'), 'utf8');
  const inline = /function getInlineMigration\(\): string \{\s*return `([\s\S]*?)`;/.exec(initSource);
  assert.ok(inline, 'inline migration not found in init.ts');
  sqlite.exec(inline[1].replace(/\$\{Date\.now\(\)\}/g, String(Date.now())));
  runIncrementalMigrations(sqlite as never);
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

test('unlock moves secrets out of connection strings saved by older versions, once', async (t) => {
  t.mock.method(cryptoManager, 'isUnlocked', () => true);
  t.mock.method(cryptoManager, 'encryptData', (value: string) => `enc:${value}`);
  const db = createTestDb();
  const row = (id: string, connection_uri: string, extra: Record<string, unknown> = {}) => ({
    id, name: `Profile ${id}`, type: 'mongodb', connection_uri, connection_mode: 'local',
    created_at: 1, updated_at: 1, ...extra,
  });
  await db.insertInto('db_connections').values([
    // Multi-host: the old WHATWG parser could not split it.
    row('a', 'mongodb://alice:s%40cret@h1:27017,h2:27017/app?replicaSet=rs0'),
    row('b', 'mongodb://bob:uri-pass@h1/app', { username: 'bob', password_encrypted: 'enc:kept' }),
    row('c', 'mongodb://h1/app?proxyHost=p&proxyPassword=pp&authMechanismProperties=AWS_SESSION_TOKEN:tok'),
    row('d', 'mongodb://u:p4ss@'),
    row('e', 'mongodb://h1/app?replicaSet=rs0'),
  ] as never).execute();

  assert.deepEqual(await migrateLegacyConnectionUris(db), ['Profile b', 'Profile c', 'Profile d']);
  const rows = Object.fromEntries(
    (await db.selectFrom('db_connections').selectAll().execute()).map((r) => [r.id, r])
  );
  assert.equal(rows.a.connection_uri, 'mongodb://h1:27017,h2:27017/app?replicaSet=rs0');
  assert.equal(rows.a.username, 'alice');
  assert.equal(rows.a.password_encrypted, 'enc:s@cret');
  // A stored password wins over the one in the string; the string is stripped anyway.
  assert.equal(rows.b.connection_uri, 'mongodb://h1/app');
  assert.equal(rows.b.password_encrypted, 'enc:kept');
  assert.equal(rows.c.connection_uri, 'mongodb://h1/app?proxyHost=p');
  assert.equal(rows.d.connection_uri, null);
  assert.equal(rows.e.connection_uri, 'mongodb://h1/app?replicaSet=rs0');
  assert.doesNotMatch(JSON.stringify(Object.values(rows).map((r) => r.connection_uri)), /cret|uri-pass|p4ss|proxyPassword|tok/);

  // Idempotent: nothing left to do, so no second notice.
  assert.deepEqual(await migrateLegacyConnectionUris(db), []);
  assert.deepEqual(
    (await db.selectFrom('db_connections').select('updated_at').execute()).map((r) => r.updated_at),
    [1, 1, 1, 1, 1]
  );
});

test('the renderer never gets a password or secret option from a stored connection string', async (t) => {
  t.mock.method(cryptoManager, 'encryptData', (value: string) => `enc:${value}`);
  const stored = {
    id: 'm1', name: 'Mongo', type: 'mongodb', ssl_ca_encrypted: 'enc:ca', password_encrypted: 'enc:pw',
    connection_uri: 'mongodb://u:p4ss@h1,h2/app?proxyPassword=pp&replicaSet=rs0',
  };
  const noPassword = { id: 'm2', name: 'Open', type: 'postgres', password_encrypted: null };
  setupDBConnectionHandlers({
    dbConnectionQueries: {
      getAll: async () => [stored, noPassword], getById: async () => stored, create: async () => undefined,
    },
  } as unknown as DBExplorerHandlerContext);
  const call = (channel: string, ...args: unknown[]) => __testIpcMainHandlers.get(channel)(event, ...args);
  const { connections: [listed, open] } = await call('db:dbconnections:get-all');
  const { connection: single } = await call('db:dbconnections:get-by-id', 'm1');
  const { connection: created } = await call('db:dbconnections:create', {
    name: 'New', type: 'postgres', host: 'db.test', port: 5432, password: 'typed-secret',
  });
  for (const connection of [listed, single]) {
    assert.equal(connection.connection_uri, 'mongodb://h1,h2/app?replicaSet=rs0');
    assert.equal(connection.ssl_ca_encrypted, undefined);
  }
  for (const connection of [listed, single, created]) {
    assert.equal(connection.password_encrypted, undefined);
    assert.equal(connection.hasPassword, true);
  }
  assert.equal(open.hasPassword, false);
  assert.equal(created.host, 'db.test');
  assert.doesNotMatch(JSON.stringify([listed, open, single, created]), /enc:|typed-secret|p4ss/);
  stored.connection_uri = 'mongodb://u:p4ss@';
  assert.equal((await call('db:dbconnections:get-by-id', 'm1')).connection.connection_uri, null);
});

test('edits and deletes refuse connects in flight before the row changes, and end the profile shells', async (t) => {
  // A fake psql, so the shell path does not depend on the machine.
  const bin = mkdtempSync(path.join(tmpdir(), 'ownshell-bin-'));
  writeFileSync(path.join(bin, 'psql'), '#!/bin/sh\n', { mode: 0o755 });
  const previousPath = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${previousPath}`;
  t.after(() => { process.env.PATH = previousPath; rmSync(bin, { recursive: true, force: true }); });

  const rows: Record<string, Record<string, unknown>> = {
    p7: { id: 'p7', name: 'Shell', type: 'postgres', host: '10.0.0.1', port: 5432, read_only: 0, connection_mode: 'local' },
  };
  const revisionAtWrite: Array<[string, number]> = [];
  setupDBConnectionHandlers({
    dbConnectionQueries: {
      getById: async (id: string) => rows[id] && { ...rows[id] },
      update: async (id: string, patch: Record<string, unknown>) => {
        revisionAtWrite.push(['update', dbConnectionManager.configRevision(id)]);
        Object.assign(rows[id], patch);
      },
      delete: async (id: string) => {
        revisionAtWrite.push(['delete', dbConnectionManager.configRevision(id)]);
        delete rows[id];
      },
    },
  } as unknown as DBExplorerHandlerContext);
  const call = (channel: string, ...args: unknown[]) => __testIpcMainHandlers.get(channel)(event, ...args);
  let ptys = 0;
  t.mock.method(localPtyManager, 'create', () => ({ sessionId: `pty-${++ptys}`, pid: 1 }));
  const kill = t.mock.method(localPtyManager, 'kill', () => undefined);
  t.mock.method(cryptoManager, 'isUnlocked', () => true);

  const start = dbConnectionManager.configRevision('p7');
  assert.equal((await call('db:dbconnections:create-shell-pty', { connectionId: 'p7' })).sessionId, 'pty-1');
  // Cosmetic edit: no new revision, the shell stays.
  assert.deepEqual(await call('db:dbconnections:update', 'p7', { name: 'Renamed', host: '10.0.0.1' }), { success: true });
  assert.equal(kill.mock.callCount(), 0);
  assert.equal(dbConnectionManager.configRevision('p7'), start);
  // A target change bumps the revision before the row is written, and again after it.
  assert.deepEqual(await call('db:dbconnections:update', 'p7', { host: '10.0.0.2' }), { success: true });
  assert.deepEqual(kill.mock.calls.map(({ arguments: [id] }) => id), ['pty-1']);
  assert.equal(dbConnectionManager.configRevision('p7'), start + 2);

  assert.equal((await call('db:dbconnections:create-shell-pty', { connectionId: 'p7' })).sessionId, 'pty-2');
  assert.deepEqual(await call('db:dbconnections:delete', 'p7'), { success: true });
  assert.deepEqual(kill.mock.calls.map(({ arguments: [id] }) => id), ['pty-1', 'pty-2']);
  assert.deepEqual(revisionAtWrite, [['update', start], ['update', start + 1], ['delete', start + 3]]);
  assert.equal(dbConnectionManager.configRevision('p7'), start + 4);
});

test('a connect that read the profile before a change refuses to register its adapter', async (t) => {
  t.mock.method(cryptoManager, 'decryptData', (value: string) => value);
  t.mock.method(cryptoManager, 'isUnlocked', () => true);
  const rows: Record<string, Record<string, unknown>> = {
    p9: { id: 'p9', name: 'Race', type: 'postgres', host: 'old.test', port: 5432, read_only: 0, connection_mode: 'local' },
  };
  let releaseRead: () => void = () => undefined;
  let delayRead = false;
  const ctx = {
    dbConnectionQueries: {
      getById: async (id: string) => {
        const snapshot = { ...rows[id] };
        // Injected delay: the connect read finishes after the update below.
        if (delayRead) await new Promise<void>((resolve) => { releaseRead = resolve; });
        return snapshot;
      },
      update: async (id: string, patch: Record<string, unknown>) => Object.assign(rows[id], patch),
    },
  } as unknown as DBExplorerHandlerContext;
  setupDBConnectionHandlers(ctx);
  setupDBExplorerCoreHandlers(ctx);
  const call = (channel: string, ...args: unknown[]) => __testIpcMainHandlers.get(channel)(event, ...args);

  const hosts: unknown[] = [];
  let closed = 0;
  t.mock.method(dbConnectionManager as never, 'createAdapterForConnection', async (config: { host: string }) => {
    hosts.push(config.host);
    return {
      connect: async () => undefined,
      testConnection: async () => true,
      disconnect: async () => { closed += 1; },
      isConnected: () => true,
    };
  });
  const live = (dbConnectionManager as unknown as { connections: Map<string, unknown> }).connections;

  delayRead = true;
  const racing = call('dbexplorer:connect', { configId: 'p9' });
  await new Promise((resolve) => setImmediate(resolve));
  delayRead = false;
  assert.deepEqual(await call('db:dbconnections:update', 'p9', { host: 'new.test' }), { success: true });
  releaseRead();
  const result = await racing;
  assert.equal(result.success, false);
  assert.equal(result.code, 'PROFILE_CHANGED');
  assert.deepEqual(hosts, ['old.test']);
  assert.equal(closed, 1, 'the adapter opened with the old settings is closed');
  assert.equal(live.size, 0);

  // Without a concurrent change the next connect uses the new settings.
  const next = await call('dbexplorer:connect', { configId: 'p9' });
  assert.equal(next.success, true);
  assert.deepEqual(hosts, ['old.test', 'new.test']);
  await dbConnectionManager.disconnect(next.connectionId);
});
