import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BrowserWindow } from 'electron';
import { __testIpcMainHandlers } from 'electron';
import { setupDBConnectionHandlers } from '../electron/ipc/database-explorer/connections';
import type { DBExplorerHandlerContext } from '../electron/ipc/database-explorer/context';
import { dbConnectionManager } from '../electron/db-explorer/connection-manager';
import { cryptoManager } from '../electron/security/crypto';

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
