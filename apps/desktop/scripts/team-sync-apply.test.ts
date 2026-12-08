import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import path from 'node:path';
import type { DBConnectionConfig } from '@ownshell/core';
import { BackupManager } from '../electron/backup/backup-manager';
import { dbConnectionManager } from '../electron/db-explorer/connection-manager';
import { databaseDumpService } from '../electron/db-explorer/dump-service';
import { migrateTransferHistoryHostId } from '../electron/db/init';
import { clearEncryptedData, cryptoManager } from '../electron/security/crypto';
import { nextFolderRevision, type TeamFields, type TeamPayload } from '../electron/team-vault/format';
import { markTeamItemsRestored, RESTORED_TEAM_HASH, syncItems, withTeamLock, type SyncTarget } from '../electron/team-vault/sync';
import { addHost, addLegacyTunnel, createDb, master, T, uuid } from './team-test-helpers';

const teamId = uuid(100);
const hashKey = Buffer.alloc(32, 4);
const host = (n: number, patch: Partial<TeamFields['host']> = {}, rev = uuid(1_000 + n)): TeamPayload => ({
  kind: 'host', id: uuid(n), rev, updatedAt: T,
  fields: {
    label: `Host ${n}`, hostname: `host-${n}.example`, port: 22, username: 'deploy', auth_type: 'password',
    password: 'shared password', key_id: null, jump_host_id: null, connection_type: 'ssh', persistent_session: 0, ...patch,
  },
});
const tombstone = (n: number, rev = uuid(2_000 + n)): TeamPayload => ({
  kind: 'host', id: uuid(n), rev, updatedAt: T, deleted: true,
});

async function fixture(t: TestContext) {
  const db = createDb();
  t.after(() => db.destroy());
  const crypto = master('test');
  await db.insertInto('team_vaults').values({
    id: teamId, name: 'Team', folder_path: '/team', password_encrypted: 'test',
    last_synced_at: null, last_error: null, created_at: T, updated_at: T,
  }).execute();
  const writes: TeamPayload[] = [];
  const sync = (items: TeamPayload[], overrides: Partial<SyncTarget> = {}) => withTeamLock(() => syncItems(db, crypto, {
    teamId, hashKey, conflicts: 'keep-copy', canWrite: true, canDelete: true,
    remote: { items: new Map(items.map((item) => [`${item.kind}:${item.id}`, item])), ignored: 0, invalid: [] },
    write: async (item) => { writes.push(item); return item.rev; },
    ...overrides,
  }));
  const getHost = (n: number) => db.selectFrom('hosts').selectAll().where('id', '=', uuid(n)).executeTakeFirst();
  const getState = (id: string) => db.selectFrom('team_vault_items').selectAll().where('item_id', '=', id).executeTakeFirst();
  return { db, crypto, sync, writes, getHost, getState };
}

test('a synced host tombstone ends only affected DB sessions and cannot fall back to another target', async (t) => {
  const { db, sync, getHost } = await fixture(t);
  await sync([host(1), host(2)]);
  const postgres: DBConnectionConfig = {
    id: 'database', name: 'Database', type: 'postgres', host: 'db.example', port: 5432,
    connectionMode: 'ssh', sshHostId: uuid(1), sshTunnelEnabled: false,
  };
  const dbRow = {
    name: 'Test Database', host: postgres.host, port: postgres.port, database: 'test', username: null,
    password_encrypted: null, connection_mode: 'ssh' as const, ssh_host_id: uuid(1), ssh_tunnel_enabled: 0,
    ssl_enabled: 0, read_only: 0, color: null, created_at: T, updated_at: T,
  };
  await db.insertInto('db_connections').values([
    { ...dbRow, id: postgres.id, type: 'postgres' },
    { ...dbRow, id: 'remote-file', type: 'sqlite', is_remote: 1, remote_host_id: uuid(1), ssh_host_id: uuid(2) },
    { ...dbRow, id: 'unaffected', type: 'postgres', ssh_host_id: uuid(2) },
  ]).execute();

  const revision = dbConnectionManager.configRevision(postgres.id);
  const remoteRevision = dbConnectionManager.configRevision('remote-file');
  const unaffectedRevision = dbConnectionManager.configRevision('unaffected');
  const live = (dbConnectionManager as unknown as { connections: Map<string, unknown> }).connections;
  t.after(() => live.clear());
  const hostAtDisconnect: unknown[] = [];
  const disconnect = t.mock.fn(async () => {
    hostAtDisconnect.push(await getHost(1));
  });
  for (const id of [postgres.id, 'remote-file', 'unaffected']) {
    live.set(id, { id, configId: id, adapter: { disconnect }, status: 'connected' });
  }

  assert.equal((await sync([tombstone(1), host(2)])).deleted, 1);
  assert.equal(disconnect.mock.callCount(), 2);
  assert.deepEqual(hostAtDisconnect, [undefined, undefined], 'sessions close after the deletion commits');
  assert.deepEqual([...live.keys()], ['unaffected']);
  assert.ok(dbConnectionManager.configRevision(postgres.id) > revision);
  assert.ok(dbConnectionManager.configRevision('remote-file') > remoteRevision);
  assert.equal(dbConnectionManager.configRevision('unaffected'), unaffectedRevision);
  const profile = await db.selectFrom('db_connections').selectAll().where('id', '=', postgres.id).executeTakeFirstOrThrow();
  assert.equal(profile.ssh_host_id, null);
  assert.equal(profile.ssh_tunnel_enabled, 0, 'legacy profiles do not need the tunnel bit to fail closed');
  await assert.rejects(dbConnectionManager.connect(postgres, undefined, revision), { code: 'PROFILE_CHANGED' });
  await assert.rejects(dbConnectionManager.connect({ ...postgres, sshHostId: profile.ssh_host_id, sshTunnelEnabled: profile.ssh_tunnel_enabled === 1 }), { code: 'SSH_HOST_REQUIRED' });
  const remote = await db.selectFrom('db_connections').selectAll().where('id', '=', 'remote-file').executeTakeFirstOrThrow();
  assert.equal(remote.remote_host_id, null);
  assert.equal(remote.ssh_host_id, null, 'the file must not be fetched from the other host');
  const sqlite = { ...postgres, id: remote.id, type: 'sqlite' as const, isRemote: remote.is_remote === 1, sshHostId: remote.ssh_host_id };
  await assert.rejects(dbConnectionManager.connect(sqlite), { code: 'SSH_HOST_REQUIRED' });
  const stopped = await databaseDumpService.importDatabase({
    connectionId: postgres.id, config: postgres, configRevision: revision, inputPath: '/unused', compressed: false,
  });
  assert.match(stopped.error ?? '', /not connected/);
});

test('sync keeps an SSH pin at the same address and clears it when the port or hostname moves', async (t) => {
  const { db, sync, getHost } = await fixture(t);
  const pin = async () => {
    await db.updateTable('hosts').set({ host_key_fingerprint: 'SHA256:test-pin' }).where('id', '=', uuid(1)).execute();
  };
  await sync([host(1)]);
  await pin();
  await sync([host(1, { label: 'New label' }, uuid(3))]);
  assert.equal((await getHost(1))?.host_key_fingerprint, 'SHA256:test-pin');
  await sync([host(1, { port: 2222 }, uuid(4))]);
  assert.equal((await getHost(1))?.port, 2222);
  assert.equal((await getHost(1))?.host_key_fingerprint, null);
  await pin();
  await sync([host(1, { port: 2222, hostname: 'other.example' }, uuid(5))]);
  assert.equal((await getHost(1))?.hostname, 'other.example');
  assert.equal((await getHost(1))?.host_key_fingerprint, null);
});

test('host apply defers unresolved and cyclic routes, then retries in dependency order', async (t) => {
  const app = await fixture(t);
  const { db, sync, getHost, getState } = app;
  const appHost = host(1, { jump_host_id: uuid(2) });
  const bastion = host(2);
  await sync([appHost, bastion]);
  await addHost(app, 3, 'personal', null);
  const before = await getHost(1);
  const beforeState = await getState(uuid(1));
  const update = host(1, { hostname: 'moved.example', jump_host_id: uuid(3) }, uuid(101));
  const cycleB = host(2, { jump_host_id: uuid(1) }, uuid(102));
  const cycleA = host(1, { jump_host_id: uuid(2) }, uuid(103));
  assert.equal((await sync([cycleA, cycleB])).received, 0);
  assert.deepEqual(await getHost(1), before);
  assert.equal((await getHost(2))?.jump_host_id, null);
  assert.equal((await sync([appHost, bastion, host(4, { jump_host_id: uuid(4) })])).received, 0);
  assert.equal(await getHost(4), undefined);

  const unresolved = await sync([update, host(3), tombstone(2)]);
  assert.equal(unresolved.received, 0);
  assert.equal(unresolved.deleted, 0);
  assert.ok(unresolved.issues.some((issue) => issue.reason === 'missing-ref' && issue.id === uuid(1)));
  assert.deepEqual(await getHost(1), before);
  assert.deepEqual(await getState(uuid(1)), beforeState);
  assert.equal((await getHost(3))?.team_vault_id, null);

  await db.deleteFrom('hosts').where('id', '=', uuid(3)).execute();
  const hop = host(3, { jump_host_id: uuid(4), key_id: uuid(5) });
  assert.equal((await sync([update, hop, host(4), tombstone(2)])).received, 1, 'only the independent last hop applies');
  assert.deepEqual(await getHost(1), before);
  const key: TeamPayload = { kind: 'key', id: uuid(5), rev: uuid(33), updatedAt: T, fields: {
    label: 'Key', type: 'ed25519', public_key: 'public', private_key: 'private', passphrase: null,
  } };
  const applied = await sync([update, hop, host(4), tombstone(2), key]);
  assert.equal(applied.received, 3);
  assert.equal(applied.deleted, 1);
  assert.deepEqual(applied.issues, []);
  assert.equal((await getHost(1))?.jump_host_id, uuid(3));
  assert.equal((await getHost(3))?.jump_host_id, uuid(4));
  assert.equal(await getHost(2), undefined);
});

test('transfer history survives both a team tombstone and recovery clearing team hosts', async (t) => {
  const { db, sync } = await fixture(t);
  await sync([host(1), host(2)]);
  for (const id of [uuid(1), uuid(2)]) {
    await db.insertInto('transfer_history').values({
      id, host_id: id, host_label: 'Cached host label', type: 'download', status: 'completed',
      local_path: '/local', remote_path: '/remote', file_name: 'example', file_size: 1, transferred: 1,
      error: null, started_at: T, completed_at: T + 1,
    }).execute();
  }
  assert.equal((await sync([tombstone(1), host(2)])).deleted, 1);
  await db.transaction().execute((trx) => clearEncryptedData(trx, 'encrypted empty value'));
  const rows = await db.selectFrom('transfer_history').select(['host_id', 'host_label']).execute();
  assert.deepEqual(rows.map(({ host_id, host_label }) => [host_id, host_label]), [[null, 'Cached host label'], [null, 'Cached host label']]);
});

test('upgrade rebuilds legacy SFTP history with nullable hosts and preserves row data and indexes', (t) => {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  const source = readFileSync(path.join(__dirname, '../electron/db/init.ts'), 'utf8');
  const inline = /function getInlineMigration\(\): string \{\s*return `([\s\S]*?)`;/.exec(source);
  assert.ok(inline);
  const legacy = inline[1].replace(/(CREATE TABLE IF NOT EXISTS transfer_history \(\s*id TEXT PRIMARY KEY NOT NULL,\s*host_id TEXT),/, '$1 NOT NULL,');
  assert.notEqual(legacy, inline[1]);
  sqlite.exec(legacy.replace(/\$\{Date\.now\(\)\}/g, String(T)));
  sqlite.exec(`INSERT INTO hosts (id, label, hostname, username, auth_type, created_at, updated_at)
    VALUES ('host', 'Host', 'host.example', 'user', 'password', 1, 1);
    INSERT INTO transfer_history (id, host_id, host_label, type, status, local_path, remote_path, file_name, completed_at)
    VALUES ('transfer', 'host', 'Host', 'download', 'completed', '/local', '/remote', 'file', 2);`);

  migrateTransferHistoryHostId(sqlite as never);
  migrateTransferHistoryHostId(sqlite as never); // startup may repeat after a successful upgrade
  assert.equal(sqlite.prepare('PRAGMA foreign_keys').get()?.foreign_keys, 1);
  assert.equal(sqlite.prepare('SELECT host_id FROM transfer_history').get()?.host_id, 'host');
  sqlite.exec("DELETE FROM hosts WHERE id = 'host'");
  assert.deepEqual({ ...sqlite.prepare('SELECT host_id, host_label, file_name, completed_at FROM transfer_history').get() }, {
    host_id: null, host_label: 'Host', file_name: 'file', completed_at: 2,
  });
  const indexes = sqlite.prepare("SELECT name FROM sqlite_master WHERE tbl_name = 'transfer_history' AND sql IS NOT NULL AND type = 'index' ORDER BY name").all();
  assert.deepEqual(indexes.map(({ name }) => name), [
    'idx_transfer_history_completed_at', 'idx_transfer_history_host_id', 'idx_transfer_history_status', 'idx_transfer_history_type',
  ]);
});

test('restoring equal team-server items sets a fresh comparison hash without making personal copies', async (t) => {
  const { db, crypto, sync, getState, writes } = await fixture(t);
  t.mock.method(cryptoManager, 'isUnlocked', crypto.isUnlocked);
  t.mock.method(cryptoManager, 'encryptData', crypto.encrypt);
  t.mock.method(cryptoManager, 'decryptData', crypto.decrypt);
  const credential: TeamPayload = { kind: 'credential', id: uuid(2), rev: uuid(202), updatedAt: T, fields: {
    title: 'Team credential', username: 'user', password: 'shared password', url: null, notes: null, tags: null,
  } };
  const revision = nextFolderRevision(undefined);
  const items = [host(1, {}, revision), credential];
  await sync(items);
  const before = await getState(uuid(2));
  const manager = new BackupManager(db);
  const backup = await manager.decryptVault(await manager.exportVault('test backup'), 'test backup');
  await manager.restoreVault(backup);
  assert.equal((await getState(uuid(2)))?.hash, `${RESTORED_TEAM_HASH}:${before?.hash}`);
  assert.equal((await getState(uuid(2)))?.rev, before?.rev);

  const stale = await sync([host(1, { hostname: 'previous.example' }), credential], { conflicts: 'newer-wins', canWrite: false });
  assert.equal(stale.received, 0);
  assert.equal((await getState(uuid(1)))?.rev, revision);
  const result = await sync(items);
  assert.deepEqual(result, { received: 0, sent: 0, deleted: 0, ignoredFiles: 0, issues: [], conflicts: 0 });
  assert.equal((await db.selectFrom('vault_credentials').selectAll().execute()).length, 1);
  assert.equal((await db.selectFrom('hosts').selectAll().execute()).length, 1);
  assert.deepEqual(await getState(uuid(2)), before);
  assert.deepEqual(writes, []);
});

test('restoring an offline edit keeps one personal copy before accepting the live team item', async (t) => {
  const { db, crypto, sync, getState, writes } = await fixture(t);
  t.mock.method(cryptoManager, 'isUnlocked', crypto.isUnlocked);
  t.mock.method(cryptoManager, 'encryptData', crypto.encrypt);
  t.mock.method(cryptoManager, 'decryptData', crypto.decrypt);
  const shared = host(1, { label: 'Last shared version' });
  await sync([shared, host(2)]);
  await db.updateTable('hosts').set({ label: 'Offline edit' }).where('id', '=', shared.id).execute();
  const manager = new BackupManager(db);
  const backup = await manager.decryptVault(await manager.exportVault('test backup'), 'test backup');

  await manager.restoreVault(backup);
  await manager.restoreVault(backup);
  const current = [host(1, { label: 'Live server version' }, uuid(301)), host(2, { label: 'Also updated remotely' }, uuid(302))];
  const result = await sync(current);
  assert.equal(result.received, 2);
  assert.deepEqual(result.issues, [{ reason: 'conflict-copy', kind: 'host', id: shared.id, label: 'Offline edit' }]);
  assert.deepEqual((await db.selectFrom('hosts').select(['label', 'team_vault_id']).orderBy('label').execute()).map((row) => ({ ...row })), [
    { label: 'Also updated remotely', team_vault_id: teamId },
    { label: 'Live server version', team_vault_id: teamId },
    { label: 'Offline edit', team_vault_id: null },
  ]);
  assert.equal((await getState(shared.id))?.rev, current[0].rev);
  assert.deepEqual((await sync(current)).issues, []);
  assert.deepEqual(writes, []);
});

test('a writable Mac honors a newer tombstone after restoring an older shared credential', async (t) => {
  const { db, crypto, sync, getState, writes } = await fixture(t);
  t.mock.method(cryptoManager, 'isUnlocked', crypto.isUnlocked);
  t.mock.method(cryptoManager, 'encryptData', crypto.encrypt);
  t.mock.method(cryptoManager, 'decryptData', crypto.decrypt);
  const id = uuid(2);
  const rev = nextFolderRevision(null);
  const credential: TeamPayload = { kind: 'credential', id, rev, updatedAt: T, fields: {
    title: 'Team credential', username: 'user', password: 'old shared password', url: null, notes: null, tags: null,
  } };
  await sync([credential]);
  const manager = new BackupManager(db);
  const backup = await manager.decryptVault(await manager.exportVault('test backup'), 'test backup');
  await sync([{ ...credential, rev: nextFolderRevision(rev), fields: { ...credential.fields as TeamFields['credential'], password: 'replaced' } }]);
  await manager.restoreVault(backup);
  const deletedRev = nextFolderRevision((await getState(id))!.rev);
  assert.equal((await sync([{ kind: 'credential', id, rev: deletedRev, updatedAt: T + 10, deleted: true }])).deleted, 1);
  assert.deepEqual(await db.selectFrom('vault_credentials').select('id').execute(), []);
  assert.equal((await getState(id))?.rev, deletedRev);
  assert.equal((await getState(id))?.hash, null);
  assert.deepEqual(writes, []);
});

test('a restored jump host is deleted and its personal dependents are blocked', async (t) => {
  const app = await fixture(t);
  const { db, crypto, sync, getHost, getState } = app;
  t.mock.method(cryptoManager, 'isUnlocked', crypto.isUnlocked);
  t.mock.method(cryptoManager, 'encryptData', crypto.encrypt);
  t.mock.method(cryptoManager, 'decryptData', crypto.decrypt);
  const rev = nextFolderRevision(undefined);
  const folder = { conflicts: 'newer-wins' as const };
  await sync([host(1, {}, rev)], folder);
  await addHost(app, 2, 'Personal host', null, { jump_host_id: uuid(1) });
  const manager = new BackupManager(db);
  const backup = await manager.decryptVault(await manager.exportVault('test backup'), 'test backup');
  await manager.restoreVault(backup);
  await addLegacyTunnel(db, uuid(2), 'personal-tunnel');
  const disconnect = t.mock.method(dbConnectionManager, 'disconnectForConfig', async (_id: string) => {
    assert.equal(await getHost(1), undefined, 'cleanup runs after commit');
  });

  const deletedRev = nextFolderRevision(rev);
  assert.equal((await sync([tombstone(1, deletedRev)], folder)).deleted, 1);
  assert.equal(await getHost(1), undefined);
  const personal = await getHost(2);
  assert.equal(personal?.team_vault_id, null);
  assert.equal(personal?.jump_host_id, null);
  assert.equal(personal?.jump_host_missing, 1);
  assert.equal((await getState(uuid(1)))?.rev, deletedRev);
  assert.equal((await getState(uuid(1)))?.hash, null);
  assert.deepEqual(disconnect.mock.calls.map(({ arguments: args }) => args), [['personal-tunnel']]);
});

test('a later team route replaces a jump host blocked by a tombstone', async (t) => {
  const { db, sync, getHost, getState, writes } = await fixture(t);
  const firstRev = nextFolderRevision(undefined);
  const nextRev = nextFolderRevision(firstRev);
  const oldHop = host(1, {}, firstRev);
  const dependent = host(2, { jump_host_id: oldHop.id }, firstRev);
  const newHop = host(3, {}, firstRev);
  await sync([oldHop, dependent, newHop]);
  await db.transaction().execute(markTeamItemsRestored);
  const deleted = tombstone(1, nextRev);
  assert.equal((await sync([deleted, dependent, newHop])).deleted, 1);
  assert.equal((await getHost(2))?.jump_host_missing, 1);

  const downstream = host(4, { jump_host_id: dependent.id }, firstRev);
  assert.equal((await sync([deleted, dependent, newHop, downstream])).received, 0);
  assert.equal(await getHost(4), undefined, 'an unchanged blocked host is not a usable hop');

  const replacement = host(2, { jump_host_id: newHop.id }, nextRev);
  const current = [deleted, replacement, newHop, downstream];
  assert.equal((await sync(current)).received, 2);
  assert.equal((await getHost(2))?.jump_host_id, newHop.id);
  assert.equal((await getHost(2))?.jump_host_missing, null);
  assert.equal((await getState(dependent.id))?.rev, nextRev);
  assert.deepEqual((await sync(current)).issues, []);
  assert.deepEqual(writes, []);
});

test('a host blocked by a missing jump host still accepts a newer tombstone', async (t) => {
  const { db, sync, getHost, getState, writes } = await fixture(t);
  const firstRev = nextFolderRevision(undefined);
  const nextRev = nextFolderRevision(firstRev);
  const hop = host(1, {}, firstRev);
  const dependent = host(2, { jump_host_id: hop.id }, firstRev);
  await sync([hop, dependent]);
  await db.transaction().execute(markTeamItemsRestored);
  await sync([tombstone(1, nextRev), dependent]);
  assert.equal((await getHost(2))?.jump_host_missing, 1);

  const current = [tombstone(1, nextRev), tombstone(2, nextRev)];
  assert.equal((await sync(current)).deleted, 1);
  assert.equal(await getHost(2), undefined);
  assert.equal((await getState(dependent.id))?.rev, nextRev);
  assert.deepEqual((await sync(current)).issues, []);
  assert.deepEqual(writes, []);
});

test('a personal jump host is a local edit that sync does not overwrite', async (t) => {
  const app = await fixture(t);
  const { db, sync, getHost } = app;
  const firstRev = nextFolderRevision(undefined);
  await sync([host(2, {}, firstRev)]);
  await addHost(app, 5, 'Personal hop', null);
  await db.updateTable('hosts').set({ label: 'Local edit', jump_host_id: uuid(5) }).where('id', '=', uuid(2)).execute();
  const result = await sync([host(2, { label: 'Remote edit' }, nextFolderRevision(firstRev))]);
  assert.equal((await getHost(2))?.label, 'Local edit');
  assert.equal((await getHost(2))?.jump_host_id, uuid(5));
  assert.deepEqual(result.issues.map((issue) => issue.reason), ['missing-ref']);
});

test('a writable Mac republishes a folder tombstone over older and same-number live files', async (t) => {
  const { sync, getHost, getState, writes } = await fixture(t);
  const folder = { conflicts: 'newer-wins' as const };
  const firstRev = nextFolderRevision(undefined);
  const deletedRev = nextFolderRevision(firstRev);
  await sync([host(1, {}, firstRev)], folder);
  await sync([tombstone(1, deletedRev)], folder);
  await sync([], folder);
  assert.equal((await getState(uuid(1)))?.rev, deletedRev);
  let accepted = deletedRev;
  for (const liveRev of [firstRev, nextFolderRevision(deletedRev)]) {
    const result = await sync([host(1, {}, liveRev)], folder);
    assert.equal(result.received, 0);
    assert.equal(result.sent, 1);
    assert.equal(await getHost(1), undefined);
    const republished = writes.at(-1)!;
    assert.equal(republished.deleted, true);
    assert.equal(Number(republished.rev.split(':')[0]), Number(accepted.split(':')[0]) + 1);
    assert.equal((await getState(uuid(1)))?.rev, republished.rev);
    accepted = republished.rev;
  }
});
