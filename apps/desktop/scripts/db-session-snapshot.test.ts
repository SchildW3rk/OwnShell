import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { __testIpcMainHandlers, dialog } from 'electron';
import type { DBConnectionConfig, HostQueries } from '@ownshell/core';
import { BackupManager } from '../electron/backup/backup-manager';
import { dbConnectionManager } from '../electron/db-explorer/connection-manager';
import { databaseDumpService } from '../electron/db-explorer/dump-service';
import { setupDatabaseTunnel } from '../electron/db-explorer/connection/tunnel';
import { setupDBConnectionHandlers } from '../electron/ipc/database-explorer/connections';
import { setupDatabaseImportExportHandlers } from '../electron/ipc/database-explorer/import-export';
import type { DBExplorerHandlerContext } from '../electron/ipc/database-explorer/context';
import { localPtyManager } from '../electron/pty/local-pty-manager';
import { cryptoManager } from '../electron/security/crypto';
import { hostRouteKey, initHostKeyStore } from '../electron/ssh/host-key-store';
import { sshSessionManager } from '../electron/ssh/session-manager';

const frame = { url: 'ownshell://app/index.html' };
const event = { senderFrame: frame, sender: { mainFrame: frame, send: () => undefined } };
const call = (channel: string, ...args: unknown[]) => __testIpcMainHandlers.get(channel)(event, ...args);
const live = (dbConnectionManager as unknown as { connections: Map<string, unknown> }).connections;

/** The config the session was opened with, and the row as a restore or a direct write left it. */
const snapshot = {
  id: 'p1', name: 'Prod', type: 'postgres', host: 'snap.db', port: 5432, database: 'snapdb',
  username: 'snap_user', password: 'snap-pw', connectionMode: 'ssh', sshHostId: 'h1',
} as DBConnectionConfig;
const row = {
  id: 'p1', name: 'Prod', type: 'postgres', host: 'row.db', port: 5432, database: 'rowdb',
  username: 'row_user', connection_mode: 'local', read_only: 0,
};

function openSession(id: string, config = snapshot) {
  live.set(id, {
    id, configId: config.id, config, configRevision: dbConnectionManager.configRevision(config.id),
    type: config.type, readOnly: false, status: 'connected', sshSessionId: 'ssh-1',
    adapter: { disconnect: async () => undefined, isConnected: () => true },
  });
}

test('import and export target the config the session was opened with, not the current row', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'ownshell-snapshot-'));
  t.after(() => { rmSync(dir, { recursive: true, force: true }); live.clear(); });
  const input = path.join(dir, 'dump.sql');
  writeFileSync(input, 'SELECT 1;\n');
  // The row changed under the same id without a revision bump; nothing may read it.
  const getById = t.mock.fn(async () => ({ ...row }));
  setupDatabaseImportExportHandlers({ dbConnectionQueries: { getById } } as unknown as DBExplorerHandlerContext);
  t.mock.method(dialog, 'showOpenDialog', async () => ({ canceled: false, filePaths: [input] }));
  const ran: Array<{ command: string; secret: unknown }> = [];
  const adapter = {
    exec: async (command: string, _opts?: unknown, secret?: unknown) => {
      ran.push({ command, secret });
      return { exitCode: 0, stdout: '', stderr: '' };
    },
    execFromFile: async (command: string, _file: string, _progress: unknown, secret: unknown) => {
      ran.push({ command, secret });
      return { exitCode: 0, stderr: '' };
    },
  };
  t.mock.method(sshSessionManager, 'getSession', () => ({ isWorkerSession: false, client: adapter }));
  openSession('s1');

  assert.deepEqual(await call('dbexplorer:import', { connectionId: 's1', configId: 'p1', clearMode: 'none' }), { success: true });
  assert.equal(getById.mock.callCount(), 0);
  const text = JSON.stringify(ran);
  assert.match(text, /snapdb/);
  assert.match(text, /snap_user/);
  assert.match(text, /snap-pw/);
  assert.doesNotMatch(text, /row\.db|rowdb|row_user/);
  // The renderer cannot point the session at another profile.
  assert.match((await call('dbexplorer:import', { connectionId: 's1', configId: 'p2' })).error, /does not belong/);
});

test('a backup restore ends open DB sessions and shells, and refuses imports started before it', async (t) => {
  t.after(() => live.clear());
  const bin = mkdtempSync(path.join(tmpdir(), 'ownshell-bin-'));
  writeFileSync(path.join(bin, 'psql'), '#!/bin/sh\n', { mode: 0o755 });
  const previousPath = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${previousPath}`;
  t.after(() => { process.env.PATH = previousPath; rmSync(bin, { recursive: true, force: true }); });

  setupDBConnectionHandlers({
    // An IP literal: the shell resolves its target before it starts.
    dbConnectionQueries: { getById: async (id: string) => (id === 'p1' ? { ...row, host: '10.0.0.1' } : undefined) },
  } as unknown as DBExplorerHandlerContext);
  setupDatabaseImportExportHandlers({} as DBExplorerHandlerContext);
  t.mock.method(localPtyManager, 'create', () => ({ sessionId: 'pty-1', pid: 1 }));
  const kill = t.mock.method(localPtyManager, 'kill', () => undefined);
  t.mock.method(cryptoManager, 'isUnlocked', () => true);
  assert.equal((await call('db:dbconnections:create-shell-pty', { connectionId: 'p1' })).sessionId, 'pty-1');

  openSession('s1');
  const before = dbConnectionManager.configRevision('p1');
  const other = dbConnectionManager.configRevision('never-seen');
  // An import that read the session before the restore, and checks again at its next step.
  const started = { connectionId: 's1', config: snapshot, configRevision: before };
  let restored = false;
  const fakeDb = { transaction: () => ({ execute: async () => { restored = true; } }) };
  await new BackupManager(fakeDb as never).restoreVault({} as never);

  assert.ok(restored);
  assert.equal(live.size, 0, 'the session opened from the old row is closed');
  assert.deepEqual(kill.mock.calls.map(({ arguments: [id] }) => id), ['pty-1']);
  assert.ok(dbConnectionManager.configRevision('p1') > before, 'connects that read the old row are refused');
  assert.ok(dbConnectionManager.configRevision('never-seen') > other, 'every profile, also ones not open');
  assert.match((await call('dbexplorer:import', { connectionId: 's1', configId: 'p1' })).error, /not connected/);
  // Even if a session were registered again under the old id, the revision no longer matches.
  openSession('s1');
  (live.get('s1') as { configRevision: number }).configRevision = before;
  const result = await databaseDumpService.exportDatabase({ ...started, outputPath: path.join(tmpdir(), 'x.sql'), compress: false });
  assert.match(result.error ?? '', /profile changed/);
});

test('a DB tunnel that must reuse a session refuses it once the host route changed', async (t) => {
  const hop = (hostname: string) => ({ id: 'h1', hostname, port: 22, username: 'u', jump_host_id: null });
  let route = [hop('ssh.a.test')];
  initHostKeyStore({ getRouteSnapshot: async () => route } as unknown as HostQueries);
  const session = {
    id: 'ssh-1', hostId: 'h1', hostname: 'ssh.a.test', route: hostRouteKey(route), isWorkerSession: false,
    client: { isConnected: () => true, getClient: () => null },
  };
  t.mock.method(sshSessionManager, 'getSession', () => session);
  route = [hop('ssh.moved.test')];
  await assert.rejects(
    setupDatabaseTunnel(snapshot, 'ssh-1', 'x', { reuseOnly: true, validateRemoteHost: () => undefined }),
    { code: 'SSH_ROUTE_CHANGED' }
  );
});
