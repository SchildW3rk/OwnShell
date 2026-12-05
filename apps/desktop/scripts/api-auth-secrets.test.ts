import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { __testIpcMainHandlers, app, BrowserWindow, dialog, shell } from 'electron';
import { Kysely, SqliteDialect } from 'kysely';
import { HostQueries, type Database } from '@ownshell/core';
import { BackupManager } from '../electron/backup/backup-manager';
import { runIncrementalMigrations } from '../electron/db/incremental-migrations';
import { insertImportTree } from '../electron/http/api-import';
import { publicAuthConfig, revealAuthSecrets, storedAuthConfig } from '../electron/http/oauth';
import { buildOwnShellApiDocument } from '../electron/http/ownshell-api-format';
import { openHostStream } from '../electron/http/host-stream';
import { setupSSHHandlers } from '../electron/ipc/ssh';
import { createHostVerifier } from '../electron/ssh/host-key';
import { sshWorkerManager } from '../electron/ssh/worker-manager';
import { SSH2Adapter, type HostConnectConfig } from '../electron/ssh/ssh2-adapter';
import { createPickedFiles } from '../electron/http/request-files';
import { registerApiRunnerHandlers } from '../electron/ipc/api-client/runner';
import { registerApiWebSocketHandlers } from '../electron/ipc/api-client/websocket';
import { prepareForSend, registerApiExecutionHandlers } from '../electron/ipc/api-client/execute';
import { registerHostHandlers } from '../electron/ipc/database/hosts';
import { createTokenStore, registerApiOAuthHandlers } from '../electron/ipc/api-client/oauth';
import type { HttpRequestConfig } from '../electron/http/types';
import { registerApiCollectionHandlers } from '../electron/ipc/api-client/collections';
import { confirmSecretVariables, exportCurl } from '../electron/ipc/api-client/request-context';
import { setupVaultEnvironmentHandlers } from '../electron/ipc/vault/environments';
import { registerApiRequestHandlers } from '../electron/ipc/api-client/requests';
import { cryptoManager } from '../electron/security/crypto';
import { hostRouteKey, initHostKeyStore, isRouteCurrent, readPinnedHostRoute } from '../electron/ssh/host-key-store';
import { sshSessionManager } from '../electron/ssh/session-manager';

function createTestDb(): Kysely<Database> {
  const sqlite = new DatabaseSync(':memory:');
  const initSource = readFileSync(path.join(__dirname, '../electron/db/init.ts'), 'utf8');
  const inline = /function getInlineMigration\(\): string \{\s*return `([\s\S]*?)`;/.exec(initSource);
  assert.ok(inline, 'inline migration not found in init.ts');
  sqlite.exec(inline[1].replace(/\$\{Date\.now\(\)\}/g, String(Date.now())));
  sqlite.exec('PRAGMA foreign_keys = ON');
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

const encrypt = (value: string) => `enc(${value})`;
const decrypt = (value: string) => value.replace(/^enc\((.*)\)$/s, '$1');
const SECRETS = /TOKEN-SECRET|PASSWORD-SECRET|APIKEY-SECRET/;

async function setup() {
  const db = createTestDb();
  cryptoManager.init(db);
  const { recoveryKey } = await cryptoManager.initialize('master-password');
  __testIpcMainHandlers.clear();
  registerApiCollectionHandlers(db);
  registerApiRequestHandlers(db);
  const mainFrame = { url: 'ownshell://app/index.html' };
  const event = { senderFrame: mainFrame, sender: { id: 1, mainFrame, isDestroyed: () => false, send() {}, once() {} } };
  const invoke = (channel: string, ...args: unknown[]) => {
    const handler = __testIpcMainHandlers.get(channel);
    assert.ok(handler, `${channel} registered`);
    return handler(event, ...args) as Promise<Record<string, unknown> & { id: string; auth_config: string }>;
  };
  return { db, invoke, recoveryKey };
}

function sendConfig(request: { id: string }, collectionId: string | null): HttpRequestConfig {
  return {
    method: 'GET',
    url: 'https://api.test/data',
    params: '[]',
    headers: '[]',
    body: '',
    bodyType: 'none',
    authType: 'inherit',
    authConfig: '{}',
    collectionId,
    requestId: request.id,
    networkHostId: null,
    environmentId: null,
  };
}

async function sentHeaders(db: Kysely<Database>, config: HttpRequestConfig) {
  const pickedFiles = createPickedFiles({ get: async () => undefined, set: async () => undefined });
  const prepared = await prepareForSend(db, pickedFiles, createTokenStore(db), config, new AbortController().signal);
  return { headers: prepared.headers, url: prepared.url.href };
}

test('stored config: bearer/basic/api-key secrets encrypted, kept, cleared, never public', () => {
  for (const [type, field, flag] of [
    ['bearer', 'token', 'hasToken'],
    ['basic', 'password', 'hasPassword'],
    ['api-key', 'value', 'hasValue'],
  ] as const) {
    const stored = storedAuthConfig(type, JSON.stringify({ username: 'u', [field]: 's3cr3t' }), undefined, encrypt);
    assert.deepEqual(JSON.parse(stored), { username: 'u', [`${field}Encrypted`]: 'enc(s3cr3t)' });
    const pub = publicAuthConfig(type, stored);
    assert.deepEqual(JSON.parse(pub), { username: 'u', [flag]: true });
    // Saving the public config back (empty input) keeps the secret; reveal decrypts it.
    const kept = storedAuthConfig(type, pub, stored, encrypt);
    assert.equal(JSON.parse(kept)[`${field}Encrypted`], 'enc(s3cr3t)');
    assert.equal(JSON.parse(revealAuthSecrets(pub, kept, decrypt))[field], 's3cr3t');
    // Explicit '' clears it.
    const cleared = storedAuthConfig(type, JSON.stringify({ [field]: '' }), stored, encrypt);
    assert.deepEqual(JSON.parse(cleared), {});
    // A new value replaces it.
    assert.equal(JSON.parse(storedAuthConfig(type, JSON.stringify({ [field]: 'new' }), stored, encrypt))[`${field}Encrypted`], 'enc(new)');
  }
});

test('stored config: a pure {{variable}} reference stays plain and visible, literal text around it is encrypted', () => {
  const variable = storedAuthConfig('bearer', '{"token":"{{TOKEN}}"}', undefined, encrypt);
  assert.deepEqual(JSON.parse(variable), { token: '{{TOKEN}}' });
  assert.equal(publicAuthConfig('bearer', variable), variable);
  const mixed = storedAuthConfig('bearer', '{"token":"abc{{TOKEN}}"}', undefined, encrypt);
  assert.deepEqual(JSON.parse(mixed), { tokenEncrypted: 'enc(abc{{TOKEN}})' });
  // Secrets of another auth type in the same config are encrypted too.
  const lingering = storedAuthConfig('bearer', '{"token":"t","password":"p"}', undefined, encrypt);
  assert.deepEqual(JSON.parse(lingering), { tokenEncrypted: 'enc(t)', passwordEncrypted: 'enc(p)' });
  // Imported encrypted fields are never trusted as stored ciphertext.
  assert.deepEqual(JSON.parse(storedAuthConfig('bearer', '{"tokenEncrypted":"x"}', undefined, encrypt)), {});
});

test('IPC save/load, inherited send and curl export: the secret stays in the main process', async (t) => {
  t.mock.method(dialog, 'showMessageBox', async () => ({ response: 1 }));
  const { db, invoke } = await setup();
  const folder = await invoke('api:collections:create', {
    name: 'F',
    auth_type: 'basic',
    auth_config: JSON.stringify({ username: 'user', password: 'PASSWORD-SECRET' }),
  });
  const request = await invoke('api:requests:create', {
    name: 'R',
    collection_id: folder.id,
    url: 'https://api.test/data',
    auth_type: 'bearer',
    auth_config: JSON.stringify({ token: 'TOKEN-SECRET' }),
  });
  assert.equal(JSON.parse(request.auth_config).hasToken, true);
  assert.equal(JSON.parse(folder.auth_config).hasPassword, true);

  const renderer = JSON.stringify([
    folder,
    request,
    await invoke('api:collections:get-all'),
    await invoke('api:requests:get-all'),
    await invoke('api:requests:get-by-id', request.id),
  ]);
  assert.doesNotMatch(renderer, SECRETS);
  assert.doesNotMatch(renderer, /Encrypted/);
  const rows = JSON.stringify([
    await db.selectFrom('api_collections').selectAll().execute(),
    await db.selectFrom('api_requests').selectAll().execute(),
  ]);
  assert.doesNotMatch(rows, SECRETS);

  // Saving the public config back keeps the secret.
  await invoke('api:requests:update', request.id, { auth_config: request.auth_config });

  // Own bearer token.
  const own = { ...sendConfig(request, folder.id), authType: 'bearer' as const, authConfig: request.auth_config };
  assert.equal((await sentHeaders(db, own)).headers.Authorization, 'Bearer TOKEN-SECRET');
  // A typed (unsaved) value wins over the stored one.
  const typed = { ...own, authConfig: '{"token":"TYPED"}' };
  assert.equal((await sentHeaders(db, typed)).headers.Authorization, 'Bearer TYPED');
  // Inherited basic password.
  const child = await invoke('api:requests:create', {
    name: 'Inherited',
    collection_id: folder.id,
    url: 'https://api.test/data',
    auth_type: 'inherit',
  });
  const inherited = sendConfig(child, folder.id);
  const basic = `Basic ${Buffer.from('user:PASSWORD-SECRET').toString('base64')}`;
  assert.equal((await sentHeaders(db, inherited)).headers.Authorization, basic);

  // Both export modes retain credential placeholders.
  assert.match(await exportCurl(db, own, true), /Bearer \{\{bearerToken\}\}/);
  const placeholder = await exportCurl(db, own, false);
  assert.match(placeholder, /Bearer \{\{bearerToken\}\}/);
  assert.doesNotMatch(placeholder, SECRETS);
  assert.match(await exportCurl(db, inherited, true), /-u 'user:\{\{basicPassword\}\}'/);
  assert.doesNotMatch(await exportCurl(db, inherited, false), SECRETS);

  // Explicit clear removes it.
  await invoke('api:requests:update', request.id, { auth_config: '{"token":""}' });
  const stored = await db.selectFrom('api_requests').select('auth_config').where('id', '=', request.id).executeTakeFirstOrThrow();
  assert.equal(stored.auth_config, '{}');
});

test('legacy plain-text secrets are hidden, encrypted on the first read after unlock, idempotently', async () => {
  const { db, invoke } = await setup();
  const now = Date.now();
  await db.insertInto('api_collections').values({
    id: 'c1', parent_id: null, name: 'F', description: null, sort_order: 0, variables: '[]',
    auth_type: 'api-key', auth_config: JSON.stringify({ key: 'X-Key', value: 'APIKEY-SECRET', addTo: 'query' }),
    created_at: now, updated_at: now,
  } as never).execute();
  await db.insertInto('api_requests').values({
    id: 'r1', collection_id: 'c1', name: 'R', method: 'GET', url: 'https://api.test/data', params: '[]',
    headers: '[]', body: '', body_type: 'none', auth_type: 'bearer',
    auth_config: JSON.stringify({ token: 'TOKEN-SECRET' }), sort_order: 0, created_at: now, updated_at: now,
  } as never).execute();
  await db.insertInto('api_requests').values({
    id: 'r2', collection_id: 'c1', name: 'V', method: 'GET', url: 'https://api.test/data', params: '[]',
    headers: '[]', body: '', body_type: 'none', auth_type: 'bearer',
    auth_config: JSON.stringify({ token: '{{TOKEN}}' }), sort_order: 1, created_at: now, updated_at: now,
  } as never).execute();

  // Never public, even before the migration.
  const legacy = await db.selectFrom('api_requests').select('auth_config').where('id', '=', 'r1').executeTakeFirstOrThrow();
  assert.deepEqual(JSON.parse(publicAuthConfig('bearer', legacy.auth_config)), { hasToken: true });

  const renderer = JSON.stringify([await invoke('api:requests:get-all'), await invoke('api:collections:get-all')]);
  assert.doesNotMatch(renderer, SECRETS);
  const after = JSON.stringify([
    await db.selectFrom('api_collections').selectAll().execute(),
    await db.selectFrom('api_requests').selectAll().execute(),
  ]);
  assert.doesNotMatch(after, SECRETS);
  const r2 = await db.selectFrom('api_requests').select('auth_config').where('id', '=', 'r2').executeTakeFirstOrThrow();
  assert.equal(r2.auth_config, '{"token":"{{TOKEN}}"}', 'variable references stay as they are');

  const r1 = await db.selectFrom('api_requests').select('auth_config').where('id', '=', 'r1').executeTakeFirstOrThrow();
  await invoke('api:requests:get-all');
  const again = await db.selectFrom('api_requests').select('auth_config').where('id', '=', 'r1').executeTakeFirstOrThrow();
  assert.equal(again.auth_config, r1.auth_config, 'idempotent');

  const sent = await sentHeaders(db, { ...sendConfig({ id: 'r1' }, 'c1'), authType: 'bearer', authConfig: '{"hasToken":true}' });
  assert.equal(sent.headers.Authorization, 'Bearer TOKEN-SECRET');
  await db.updateTable('api_requests').set({ auth_type: 'inherit' }).where('id', '=', 'r1').execute();
  const viaFolder = await sentHeaders(db, sendConfig({ id: 'r1' }, 'c1'));
  assert.equal(viaFolder.url, 'https://api.test/data?X-Key=APIKEY-SECRET');
});

test('backup carries the secrets inside the encrypted file and re-encrypts them on restore', async () => {
  const { db, invoke } = await setup();
  const folder = await invoke('api:collections:create', {
    name: 'F', auth_type: 'api-key', auth_config: JSON.stringify({ key: 'X-Key', value: 'APIKEY-SECRET' }),
  });
  await invoke('api:requests:create', {
    name: 'R', collection_id: folder.id, url: 'https://api.test', auth_type: 'bearer',
    auth_config: JSON.stringify({ token: 'TOKEN-SECRET' }),
  });
  const manager = new BackupManager(db);
  const exported = await manager.decryptVault(await manager.exportVault('backup-pw'), 'backup-pw');
  assert.equal(JSON.parse(exported.apiRequests![0]!.auth_config).token, 'TOKEN-SECRET');
  assert.equal(JSON.parse(exported.apiCollections![0]!.auth_config).value, 'APIKEY-SECRET');

  await db.deleteFrom('api_requests').execute();
  await manager.restoreVault(exported);
  const rows = JSON.stringify([
    await db.selectFrom('api_collections').selectAll().execute(),
    await db.selectFrom('api_requests').selectAll().execute(),
  ]);
  assert.doesNotMatch(rows, SECRETS);
  const request = await db.selectFrom('api_requests').selectAll().executeTakeFirstOrThrow();
  const sent = await sentHeaders(db, { ...sendConfig(request, folder.id), authType: 'bearer', authConfig: '{}' });
  assert.equal(sent.headers.Authorization, 'Bearer TOKEN-SECRET');
});

test('import encrypts literal secrets; the OwnShell export writes placeholders for stored ones', async () => {
  const db = createTestDb();
  await insertImportTree(db, {
    name: 'Imported', description: null, auth_type: 'bearer', auth_config: '{"token":"TOKEN-SECRET"}',
    variables: [], folders: [], requests: [],
  }, encrypt);
  const collections = await db.selectFrom('api_collections').selectAll().execute();
  assert.deepEqual(JSON.parse(collections[0]!.auth_config), { tokenEncrypted: 'enc(TOKEN-SECRET)' });
  const document = buildOwnShellApiDocument(collections[0]!.id, collections, []);
  assert.doesNotMatch(JSON.stringify(document), /TOKEN-SECRET|Encrypted/);
  assert.match(JSON.stringify(document), /\{\{bearerToken\}\}/);
});

test('recovery-key reset drops the encrypted auth secrets and keeps the rest', async () => {
  const { db, invoke, recoveryKey } = await setup();
  const request = await invoke('api:requests:create', {
    name: 'R', url: 'https://api.test', auth_type: 'basic',
    auth_config: JSON.stringify({ username: 'user', password: 'PASSWORD-SECRET', token: '{{TOKEN}}' }),
  });
  cryptoManager.lock();
  assert.equal((await cryptoManager.resetWithRecoveryKey(recoveryKey, 'new-master')).success, true);
  const row = await db.selectFrom('api_requests').select('auth_config').where('id', '=', request.id).executeTakeFirstOrThrow();
  assert.deepEqual(JSON.parse(row.auth_config), { username: 'user', token: '{{TOKEN}}' });
});

test('stored bearer, basic and API-key auth requires the saved origin after interpolation', async () => {
  const { db, invoke } = await setup();
  const wrongOrigin = { code: 'AUTH_DESTINATION_CHANGED' };

  for (const [type, authConfig] of [
    ['bearer', { token: 'TOKEN-SECRET' }],
    ['basic', { username: 'test', password: 'PASSWORD-SECRET' }],
    ['api-key', { key: 'X-Api-Key', value: 'APIKEY-SECRET', addTo: 'query' }],
  ] as const) {
    const request = await invoke('api:requests:create', {
      name: type,
      url: 'https://api.test/{{path}}',
      auth_type: type,
      auth_config: JSON.stringify(authConfig),
    });
    const config = {
      ...sendConfig(request, null),
      url: 'https://api.test/{{path}}',
      variables: JSON.stringify([{ key: 'path', value: 'data' }]),
      authType: type,
      authConfig: request.auth_config,
    };
    assert.ok((await sentHeaders(db, config)).url.startsWith('https://api.test/data'));
    const command = await exportCurl(db, config, true);
    assert.ok(command.includes('https://api.test/data'));
    assert.doesNotMatch(command, SECRETS);
    await assert.rejects(sentHeaders(db, { ...config, url: 'https://other.test/data' }), wrongOrigin);
    await assert.rejects(sentHeaders(db, {
      ...config,
      url: '{{base}}/data',
      variables: JSON.stringify([{ key: 'base', value: 'https://other.test' }]),
    }), wrongOrigin);
    await assert.rejects(sentHeaders(db, {
      ...config,
      headers: JSON.stringify([{ key: 'Host', value: 'other.test', enabled: true }]),
    }), wrongOrigin);
    await assert.rejects(invoke('api:requests:update', request.id, { url: 'https://other.test/data' }), wrongOrigin);
  }
});

test('saved bearer auth remembers the approved resolved origin and prompts for changes', async (t) => {
  const { db, invoke } = await setup();
  t.after(() => db.destroy());
  let allowed = false;
  const confirm = t.mock.method(dialog, 'showMessageBox', async (_options: { detail?: string }) => ({ response: Number(allowed) }));
  const url = '{{baseUrl}}/invoices';
  const create = { name: 'Invoices', url, auth_type: 'bearer' };
  const request = await invoke('api:requests:create', { ...create, auth_config: '{"token":"TOKEN-SECRET"}' });
  const config = (baseUrl: string) => ({
    ...sendConfig(request, null),
    url,
    authType: 'bearer' as const,
    authConfig: request.auth_config,
    variables: JSON.stringify([{ key: 'baseUrl', value: baseUrl }]),
  });
  const original = config('https://api.test');
  const moved = config('https://api.test:8443');
  const rejected = { code: 'AUTH_DESTINATION_CHANGED' };
  await assert.rejects(sentHeaders(db, original), rejected);
  assert.equal(confirm.mock.callCount(), 1);
  allowed = true;
  assert.equal((await sentHeaders(db, original)).headers.Authorization, 'Bearer TOKEN-SECRET');
  assert.equal((await sentHeaders(db, config('https://api.test/v2'))).url, 'https://api.test/v2/invoices');
  assert.equal(confirm.mock.callCount(), 2);

  allowed = false;
  await assert.rejects(sentHeaders(db, moved), rejected);
  assert.match(confirm.mock.calls[2].arguments[0].detail ?? '', /^https:\/\/api\.test:8443\n/);
  assert.equal((await sentHeaders(db, original)).url, 'https://api.test/invoices');
  assert.equal(confirm.mock.callCount(), 3);
  allowed = true;
  assert.equal((await sentHeaders(db, moved)).headers.Authorization, 'Bearer TOKEN-SECRET');
  assert.equal((await sentHeaders(db, moved)).url, 'https://api.test:8443/invoices');
  assert.equal(confirm.mock.callCount(), 4);

  await assert.rejects(sentHeaders(db, { ...moved, networkHostId: 'other-route' }), rejected);
  await assert.rejects(sentHeaders(db, { ...moved, verifyTls: false }), rejected);
  assert.equal(confirm.mock.callCount(), 4);

  await invoke('api:requests:update', request.id, { auth_type: 'bearer', auth_config: '{"token":"rotated"}' });
  assert.equal((await sentHeaders(db, moved)).headers.Authorization, 'Bearer rotated');
  assert.equal(confirm.mock.callCount(), 5);
});

test('folder auth cannot be borrowed by an unrelated request and requires approval for a variable authority', async (t) => {
  const { db, invoke } = await setup();
  const folder = await invoke('api:collections:create', {
    name: 'F', auth_type: 'bearer', auth_config: '{"token":"TOKEN-SECRET"}',
  });
  const unrelated = await invoke('api:requests:create', { name: 'R', url: 'https://api.test/data' });
  await assert.rejects(sentHeaders(db, sendConfig(unrelated, folder.id)), { code: 'AUTH_DESTINATION_CHANGED' });
  const request = await invoke('api:requests:create', {
    name: 'R',
    collection_id: folder.id,
    url: 'https://{{host}}/data',
    auth_type: 'inherit',
  });
  let allowed = false;
  const confirm = t.mock.method(dialog, 'showMessageBox', async (_options: { detail?: string }) => ({ response: Number(allowed) }));
  const config = {
    ...sendConfig(request, folder.id),
    url: 'https://{{host}}/data',
    variables: JSON.stringify([{ key: 'host', value: 'other.test' }]),
  };
  await assert.rejects(sentHeaders(db, config), { code: 'AUTH_DESTINATION_CHANGED' });
  assert.match(confirm.mock.calls[0].arguments[0].detail ?? '', /^https:\/\/other\.test\n/);
  allowed = true;
  assert.equal((await sentHeaders(db, config)).headers.Authorization, 'Bearer TOKEN-SECRET');
});

test('a first API send pins its SSH host before approving credentials and forwarding', async (t) => {
  const { db, invoke } = await setup();
  const window = {
    isDestroyed: () => false,
    isVisible: () => true,
    webContents: { isDestroyed: () => false },
  } as Electron.BrowserWindow;
  t.mock.method(sshWorkerManager, 'initialize', () => {});
  setupSSHHandlers(window, db);
  registerApiExecutionHandlers(db);
  const hosts = new HostQueries(db);
  const hostId = 'first-api-ssh';
  await hosts.create({
    id: hostId, label: 'API SSH', hostname: 'ssh.test', port: 22, username: 'test',
    auth_type: 'password', created_at: 0, updated_at: 0,
  });
  t.after(async () => {
    for (const session of sshSessionManager.getAllSessions()) {
      if (session.hostId === hostId) sshSessionManager.disconnect(session.id);
    }
    await db.destroy();
  });

  BrowserWindow.getAllWindows ??= () => [];
  t.mock.method(BrowserWindow, 'getAllWindows', () => [window]);
  const steps: string[] = [];
  t.mock.method(dialog, 'showMessageBox', async (parentOrOptions, options?: Electron.MessageBoxOptions) => {
    if (options) {
      assert.equal(parentOrOptions, window);
      assert.equal((await hosts.getById(hostId))?.host_key_fingerprint, null);
      steps.push('host key');
    } else {
      const pin = (await hosts.getById(hostId))?.host_key_fingerprint;
      assert.ok(pin && (parentOrOptions as Electron.MessageBoxOptions).detail?.includes(pin));
      steps.push('API credentials');
    }
    return { response: 1 };
  });
  const connect = t.mock.method(SSH2Adapter.prototype, 'connect', async ({ host, port, hostKey }: HostConnectConfig) => {
    assert.equal(await new Promise<boolean>((resolve) =>
      createHostVerifier(hostKey, `${host}:${port}`)(Buffer.from('fixture-key'), resolve)
    ), true);
  });
  t.mock.method(SSH2Adapter.prototype, 'isConnected', () => true);
  t.mock.method(SSH2Adapter.prototype, 'getClient', () => ({
    forwardOut(_source: string, _sourcePort: number, _destination: string, _port: number, done: (error: Error) => void) {
      steps.push('forward');
      done(new Error('test stops at channel open'));
    },
  }));
  const request = await invoke('api:requests:create', {
    name: 'R', url: 'https://api.test/data', auth_type: 'bearer', network_host_id: hostId,
    auth_config: '{"token":"TOKEN-SECRET"}',
  });
  const config = {
    ...sendConfig(request, null), authType: 'bearer' as const, authConfig: request.auth_config, networkHostId: hostId,
  };
  assert.equal((await invoke('api:requests:execute', config)).errorCode, 'NETWORK_HOST_UNAVAILABLE');
  assert.equal((await invoke('api:requests:execute', config)).errorCode, 'NETWORK_HOST_UNAVAILABLE');
  assert.deepEqual(steps, ['host key', 'API credentials', 'forward', 'forward']);
  assert.equal(connect.mock.callCount(), 1);
});

test('changing a jump port requires a fresh API approval and checks the route before forwarding', async (t) => {
  const { db, invoke } = await setup();
  t.after(() => db.destroy());
  registerApiExecutionHandlers(db);
  const hosts = new HostQueries(db);
  initHostKeyStore(hosts, db);
  const hop = { label: 'API SSH', port: 22, username: 'test', auth_type: 'password' as const, created_at: 0, updated_at: 0 };
  await hosts.create({ ...hop, id: 'jump', hostname: 'jump.test' });
  await hosts.create({ ...hop, id: 'target', hostname: 'ssh.test', jump_host_id: 'jump' });
  await hosts.update('jump', { host_key_fingerprint: 'SHA256:jump' });
  await hosts.update('target', { host_key_fingerprint: 'SHA256:target' });
  const readRoute = () => readPinnedHostRoute(hosts, 'target', db);
  const request = await invoke('api:requests:create', {
    name: 'R', url: '{{baseUrl}}/data', auth_type: 'bearer', network_host_id: 'target',
    auth_config: '{"token":"TOKEN-SECRET"}',
  });
  const config = {
    ...sendConfig(request, null), url: '{{baseUrl}}/data', authType: 'bearer' as const,
    authConfig: request.auth_config, networkHostId: 'target',
    variables: JSON.stringify([{ key: 'baseUrl', value: 'https://api.test' }]),
    timeoutSeconds: 2,
  };
  let allowed = true;
  let afterPrompt: (() => Promise<void>) | undefined;
  const confirm = t.mock.method(dialog, 'showMessageBox', async (_options: { detail?: string }) => {
    await afterPrompt?.();
    return { response: Number(allowed) };
  });
  const stopAtChannel = (_source: string, _sourcePort: number, _destination: string, _port: number, done: (error: Error) => void) =>
    done(new Error('test stops at channel open'));
  const forwardOut = t.mock.fn(stopAtChannel);
  const session = {
    id: 'session', hostId: 'target', route: hostRouteKey(await readRoute()), isWorkerSession: false,
    client: { isConnected: () => true, getClient: () => ({ forwardOut }) },
  };
  const sessions = [session];
  t.mock.method(sshSessionManager, 'getSession', (id: string) => sessions.find((entry) => entry.id === id));
  t.mock.method(sshSessionManager, 'findSessionByHostId', () => session);
  t.mock.method(sshSessionManager, 'getAllSessions', () => sessions);

  assert.equal((await invoke('api:requests:execute', config)).errorCode, 'NETWORK_HOST_UNAVAILABLE');
  assert.equal(forwardOut.mock.callCount(), 1);
  await hosts.update('jump', { port: 2022, host_key_fingerprint: 'SHA256:jump' });
  allowed = false;
  assert.equal((await invoke('api:requests:execute', config)).errorCode, 'AUTH_DESTINATION_CHANGED');
  assert.match(confirm.mock.calls[1].arguments[0].detail ?? '', /jump\.test:2022/);
  assert.equal(forwardOut.mock.callCount(), 1);
  allowed = true;
  afterPrompt = () => hosts.update('jump', { port: 3022, host_key_fingerprint: 'SHA256:jump' });
  assert.equal((await invoke('api:requests:execute', config)).errorCode, 'SSH_ROUTE_CHANGED');
  await assert.rejects(openHostStream('target', 'api.test', 443, session.route), { code: 'SSH_ROUTE_CHANGED' });
  assert.equal(forwardOut.mock.callCount(), 1);
  afterPrompt = undefined;
  const reconnectedForwardOut = t.mock.fn(stopAtChannel);
  sessions.push({
    ...session, id: 'reconnected-session', route: hostRouteKey(await readRoute()),
    client: { ...session.client, getClient: () => ({ forwardOut: reconnectedForwardOut }) },
  });
  assert.equal((await invoke('api:requests:execute', config)).errorCode, 'NETWORK_HOST_UNAVAILABLE');
  assert.equal(forwardOut.mock.callCount(), 1);
  assert.equal(reconnectedForwardOut.mock.callCount(), 1);
  assert.equal(confirm.mock.callCount(), 4);

  registerHostHandlers(hosts, db);
  BrowserWindow.fromWebContents ??= () => null;
  t.mock.method(BrowserWindow, 'fromWebContents', () => ({
    isDestroyed: () => false,
    isVisible: () => true,
    webContents: { isDestroyed: () => false },
  }));
  let resetAllowed = false;
  confirm.mock.mockImplementation(async (_parent, options?: Electron.MessageBoxOptions) => {
    if (!options) return { response: 0 }; // Deny the subsequent fresh API approval.
    assert.match(options.detail ?? '', /jump\.test:3022[\s\S]*SHA256:jump/);
    return { response: Number(resetAllowed) };
  });
  const priorRoute = sessions[1].route;
  assert.deepEqual(await invoke('db:hosts:reset-host-key', 'jump'), { success: false });
  assert.equal(await isRouteCurrent('target', priorRoute), true);
  resetAllowed = true;
  assert.deepEqual(await invoke('db:hosts:reset-host-key', 'jump'), { success: true });
  assert.equal((await hosts.getById('jump'))?.host_key_fingerprint, null);
  await hosts.update('jump', { host_key_fingerprint: 'SHA256:jump' });
  assert.equal(await isRouteCurrent('target', priorRoute), false);
  assert.equal((await invoke('api:requests:execute', config)).errorCode, 'AUTH_DESTINATION_CHANGED');
  assert.equal(reconnectedForwardOut.mock.callCount(), 1);
});

test('folder PKCE approves a saved variable origin and scopes the token to that origin', async (t) => {
  const { db, invoke } = await setup();
  t.after(() => db.destroy());
  registerApiOAuthHandlers(db);
  const authConfig = JSON.stringify({
    grantType: 'authorization_code', authUrl: '{{issuer}}/authorize', tokenUrl: '{{issuer}}/token', clientId: 'client',
  });
  const folder = await invoke('api:collections:create', { name: 'OAuth', auth_type: 'oauth2', auth_config: authConfig });
  const child = await invoke('api:collections:create', { name: 'Nested', parent_id: folder.id });
  const url = '{{baseUrl}}/data';
  const variables = JSON.stringify([
    { key: 'baseUrl', value: 'https://api.test' },
    { key: 'issuer', value: 'https://idp.test' },
  ]);
  const { fetch: realFetch } = globalThis;
  shell.openExternal ??= async () => assert.fail('unexpected browser launch');
  const open = t.mock.method(shell, 'openExternal', async (target: string) => {
    const auth = new URL(target);
    assert.equal(auth.origin + auth.pathname, 'https://idp.test/authorize');
    assert.equal(auth.searchParams.get('code_challenge_method'), 'S256');
    const callback = new URL(auth.searchParams.get('redirect_uri')!);
    callback.searchParams.set('code', 'test-code');
    callback.searchParams.set('state', auth.searchParams.get('state')!);
    await realFetch(callback);
  });
  const fetch = t.mock.method(globalThis, 'fetch', async (endpoint: URL, init: RequestInit) => {
    assert.equal(String(endpoint), 'https://idp.test/token');
    assert.equal(new URLSearchParams(String(init.body)).get('grant_type'), 'authorization_code');
    const token = fetch.mock.callCount() ? 'other-token' : 'folder-token';
    return new Response(JSON.stringify({ access_token: token, refresh_token: 'refresh-token' }));
  });
  let allowed = false;
  const confirm = t.mock.method(dialog, 'showMessageBox', async (_options: { detail?: string }) => ({ response: Number(allowed) }));
  const acquire = (resourceOrigin?: string) => invoke('api:oauth:get-token', {
    resourceOrigin,
    owner: { type: 'collection', id: folder.id },
    config: { ...sendConfig(folder, folder.id), url: 'http://localhost', requestId: null, authType: 'oauth2', authConfig, variables },
  });
  assert.equal((await acquire()).errorCode, 'FOLDER_OAUTH_ORIGIN_CHOICE_REQUIRED');
  assert.equal((await acquire('https://api.test/path')).errorCode, 'INVALID_FOLDER_OAUTH_ORIGIN');
  assert.equal((await acquire('https://api.test@other.test')).errorCode, 'INVALID_FOLDER_OAUTH_ORIGIN');
  assert.equal((await acquire('https://api.test')).errorCode, 'AUTH_DESTINATION_CHANGED');
  assert.equal(open.mock.callCount(), 0);
  assert.match(confirm.mock.calls[0]?.arguments[0].detail ?? '', /^https:\/\/api\.test$/);
  allowed = true;
  assert.deepEqual(await acquire('https://api.test'), { ok: true });
  assert.equal(confirm.mock.calls[2].arguments[0].detail, 'https://idp.test/token\nhttps://idp.test/authorize');
  const request = await invoke('api:requests:create', { name: 'R', collection_id: child.id, url, variables, auth_type: 'inherit' });
  const config = { ...sendConfig(request, child.id), url, variables };
  assert.equal((await sentHeaders(db, config)).headers.Authorization, 'Bearer folder-token');
  assert.equal((await sentHeaders(db, { ...config, variables: variables.replace('https://', 'https:') })).headers.Authorization, 'Bearer folder-token');
  await assert.rejects(sentHeaders(db, { ...config, variables: variables.replace('api.test', 'other.test') }), { code: 'OAUTH_TOKEN_REQUIRED' });
  await invoke('api:requests:create', {
    name: 'Other', collection_id: folder.id, url: 'https://other.test/{{runtimeId}}', auth_type: 'inherit',
  });
  assert.equal((await acquire()).errorCode, 'FOLDER_OAUTH_ORIGIN_CHOICE_REQUIRED');
  assert.deepEqual(await acquire('https://other.test'), { ok: true });
  // Each approved origin keeps its own token: a run over both origins needs no new sign-in.
  assert.equal((await sentHeaders(db, config)).headers.Authorization, 'Bearer folder-token');
  const otherConfig = { ...config, variables: variables.replace('api.test', 'other.test') };
  assert.equal((await sentHeaders(db, otherConfig)).headers.Authorization, 'Bearer other-token');
  assert.equal(open.mock.callCount(), 2);
  assert.equal(fetch.mock.callCount(), 2);
  // Editing one request (inherited auth to No Auth) keeps the folder's tokens, other origins' included.
  await invoke('api:requests:update', request.id, { auth_type: 'none' });
  const other = (await db.selectFrom('api_requests').select('id').where('name', '=', 'Other').executeTakeFirstOrThrow());
  const otherSend = { ...sendConfig(other, folder.id), url: 'https://other.test/x', variables };
  assert.equal((await sentHeaders(db, otherSend)).headers.Authorization, 'Bearer other-token');
  assert.equal((await db.selectFrom('api_oauth_tokens').select('owner_key').execute()).length, 2);
  await invoke('api:requests:update', request.id, { auth_type: 'inherit' });
  // A token cached once per folder by an older version still serves the origin it was issued for.
  const ownerKey = `collection:${folder.id}`;
  await db.deleteFrom('api_oauth_tokens').where('owner_key', '=', `${ownerKey}\nhttps://other.test`).execute();
  await db.updateTable('api_oauth_tokens').set({ owner_key: ownerKey }).where('owner_key', '=', `${ownerKey}\nhttps://api.test`).execute();
  assert.equal((await sentHeaders(db, config)).headers.Authorization, 'Bearer folder-token');
  await assert.rejects(sentHeaders(db, otherConfig), { code: 'OAUTH_TOKEN_REQUIRED' });
  assert.equal((await invoke('api:oauth:status', { type: 'collection', id: folder.id })).hasToken, true);
  await invoke('api:oauth:clear-token', { type: 'collection', id: folder.id });
  assert.equal((await db.selectFrom('api_oauth_tokens').select('owner_key').execute()).length, 0);
});

test('a saved OAuth endpoint template needs approval for the resolved URL before credentials are sent', async (t) => {
  const { db, invoke } = await setup();
  t.after(() => db.destroy());
  registerApiOAuthHandlers(db);
  const request = await invoke('api:requests:create', {
    name: 'R', url: 'https://api.test/data', auth_type: 'oauth2',
    auth_config: JSON.stringify({ tokenUrl: '{{endpoint}}', clientId: 'client', clientSecret: 'CLIENT-SECRET' }),
  });
  const owner = { type: 'request', id: request.id };
  const config = (value: string) => ({
    ...sendConfig(request, null),
    authType: 'oauth2' as const,
    // A renderer change to the saved endpoint is ignored while retaining the stored secret.
    authConfig: JSON.stringify({ tokenUrl: 'https://ignored.test/token', clientId: 'client', hasClientSecret: true }),
    variables: JSON.stringify([{ key: 'endpoint', value }]),
  });
  let allowed = false;
  const confirm = t.mock.method(dialog, 'showMessageBox', async (_options: { detail?: string }) => ({ response: Number(allowed) }));
  const fetch = t.mock.method(globalThis, 'fetch', async (_url: URL, init: RequestInit) => {
    assert.equal(new Headers(init.headers).get('authorization'), 'Basic ' + Buffer.from('client:CLIENT-SECRET').toString('base64'));
    return new Response(JSON.stringify({ access_token: 'access-token' }));
  });
  const endpoint = 'https://idp.test/tenant/token';
  assert.equal((await invoke('api:oauth:get-token', { owner, config: config(endpoint) })).errorCode, 'AUTH_DESTINATION_CHANGED');
  assert.equal(confirm.mock.calls[0].arguments[0].detail, endpoint);
  assert.equal(fetch.mock.callCount(), 0);
  allowed = true;
  assert.deepEqual(await invoke('api:oauth:get-token', { owner, config: config(endpoint) }), { ok: true });
  assert.equal(String(fetch.mock.calls[0].arguments[0]), endpoint);
  assert.equal((await sentHeaders(db, config(endpoint))).headers.Authorization, 'Bearer access-token');
  assert.equal(confirm.mock.callCount(), 2);
  allowed = false;
  await assert.rejects(sentHeaders(db, config('https://idp.test/another/token')), { code: 'AUTH_DESTINATION_CHANGED' });
  assert.equal(confirm.mock.calls[2].arguments[0].detail, 'https://idp.test/another/token');
  assert.equal(fetch.mock.callCount(), 1);
});

test('OAuth acquisition uses the saved token endpoint and a save cannot rebind the secret', async (t) => {
  const { db, invoke } = await setup();
  registerApiOAuthHandlers(db);
  const request = await invoke('api:requests:create', {
    name: 'R',
    url: 'https://api.test/data',
    auth_type: 'oauth2',
    auth_config: JSON.stringify({ tokenUrl: 'https://idp.test/token', clientId: 'client', clientSecret: 'CLIENT-SECRET' }),
  });
  const fetch = t.mock.method(globalThis, 'fetch', async (_url: URL) =>
    new Response(JSON.stringify({ access_token: 'access-token' })));
  const authConfig = JSON.stringify({ tokenUrl: '{{endpoint}}', clientId: 'client', hasClientSecret: true });
  const config = {
    ...sendConfig(request, null),
    authType: 'oauth2',
    authConfig,
    variables: JSON.stringify([{ key: 'endpoint', value: 'https://other.test/capture' }]),
  };
  assert.deepEqual(await invoke('api:oauth:get-token', {
    config,
    owner: { type: 'request', id: request.id },
  }), { ok: true });
  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(String(fetch.mock.calls[0].arguments[0]), 'https://idp.test/token');
  await assert.rejects(invoke('api:requests:update', request.id, { auth_config: authConfig }), {
    code: 'AUTH_DESTINATION_CHANGED',
  });
});

test('a renderer cannot silently save a new destination for inherited credentials', async (t) => {
  const { db, invoke } = await setup();
  const confirm = t.mock.method(dialog, 'showMessageBox', async (_options: { detail?: string }) => ({ response: 0 }));
  const folder = await invoke('api:collections:create', {
    name: 'F', auth_type: 'bearer', auth_config: '{"token":"TOKEN-SECRET"}',
  });
  await assert.rejects(invoke('api:requests:create', {
    name: 'R', collection_id: folder.id, auth_type: 'inherit', url: 'https://other.test/path',
  }), { code: 'AUTH_DESTINATION_CHANGED' });
  assert.equal(confirm.mock.calls[0].arguments[0].detail, 'https://other.test');
  assert.equal((await db.selectFrom('api_requests').select('id').execute()).length, 0);

  const unrelated = await invoke('api:collections:create', { name: 'Unrelated' });
  await assert.rejects(invoke('api:collections:update', unrelated.id, { parent_id: folder.id }), {
    code: 'AUTH_DESTINATION_CHANGED',
  });
});

test('editing a public OAuth resource origin discards the access and refresh tokens', async (t) => {
  const { db, invoke } = await setup();
  t.after(() => db.destroy());
  registerApiOAuthHandlers(db);
  const authConfig = JSON.stringify({
    grantType: 'client_credentials', tokenUrl: 'https://idp.test/token', clientId: 'public-client',
  });
  const request = await invoke('api:requests:create', {
    name: 'OAuth', url: 'https://api.test/data', auth_type: 'oauth2', auth_config: authConfig,
  });
  const config = { ...sendConfig(request, null), authType: 'oauth2' as const, authConfig };
  const fetch = t.mock.method(globalThis, 'fetch', async () =>
    new Response(JSON.stringify({ access_token: 'initial-token', refresh_token: 'initial-refresh', expires_in: 600 })));
  assert.equal((await sentHeaders(db, config)).headers.Authorization, 'Bearer initial-token');
  assert.equal((await sentHeaders(db, { ...config, url: 'https://api.test/another-path' })).headers.Authorization, 'Bearer initial-token');
  assert.equal(fetch.mock.callCount(), 1);
  await invoke('api:requests:update', request.id, { url: 'https://different.test/data' });
  assert.equal(await createTokenStore(db).get(`request:${request.id}`), undefined);
  fetch.mock.mockImplementation(async (_url: URL, init: RequestInit) => {
    assert.equal(new URLSearchParams(String(init.body)).get('grant_type'), 'client_credentials');
    return new Response(JSON.stringify({ access_token: 'new-token' }));
  });
  assert.equal((await sentHeaders(db, { ...config, url: 'https://different.test/data' })).headers.Authorization, 'Bearer new-token');
});

test('vault-backed auth requires a saved reference and origin, and permits path edits', async (t) => {
  const { db, invoke } = await setup();
  t.after(() => db.destroy());
  let allow = false;
  const confirm = t.mock.method(dialog, 'showMessageBox', async (_options: { detail?: string }) => ({ response: Number(allow) }));
  await db.insertInto('vault_environments').values({
    id: 'auth-env', name: 'Auth', project: 'Test', created_at: 1, updated_at: 1, favorite: 0,
    variables: JSON.stringify([{ key: 'secret', value_encrypted: cryptoManager.encryptData('vault-value') }]),
  }).execute();
  const authConfig = '{"token":"{{secret}}"}';
  const create = { name: 'Bound', url: 'https://api.test/data', auth_type: 'bearer', auth_config: authConfig };
  await assert.rejects(invoke('api:requests:create', create), { code: 'AUTH_DESTINATION_CHANGED' });
  assert.equal(confirm.mock.calls[0].arguments[0].detail, 'https://api.test');
  allow = true;
  const request = await invoke('api:requests:create', create);
  const config = { ...sendConfig(request, null), authType: 'bearer' as const, authConfig, environmentId: 'auth-env' };
  const result = await sentHeaders(db, { ...config, url: 'https://api.test/another-path' });
  assert.equal(result.headers.Authorization, 'Bearer vault-value');
  assert.match(confirm.mock.calls.at(-1)?.arguments[0].detail ?? '', /"secret".*"auth-env"/);
  assert.doesNotMatch(confirm.mock.calls.at(-1)?.arguments[0].detail ?? '', /vault-value/);
  await db.insertInto('vault_environments').values({
    id: 'alternate-env', name: 'Alternate', project: 'Test', created_at: 1, updated_at: 1, favorite: 0,
    variables: JSON.stringify([{ key: 'secret', value_encrypted: cryptoManager.encryptData('alternate-value') }]),
  }).execute();
  allow = false;
  await assert.rejects(sentHeaders(db, { ...config, environmentId: 'alternate-env' }), { code: 'AUTH_DESTINATION_CHANGED' });
  assert.match(confirm.mock.calls.at(-1)?.arguments[0].detail ?? '', /"secret".*"alternate-env"/);
  allow = true;
  assert.equal((await sentHeaders(db, { ...config, environmentId: 'alternate-env' })).headers.Authorization, 'Bearer alternate-value');
  await invoke('api:variables:set', { collectionId: null, variables: [{ key: 'secret', value: 'global-value', enabled: true, secret: true }] });
  allow = false;
  await assert.rejects(sentHeaders(db, { ...config, environmentId: null }), { code: 'AUTH_DESTINATION_CHANGED' });
  assert.match(confirm.mock.calls.at(-1)?.arguments[0].detail ?? '', /Global variables.*"secret"/);
  allow = true;
  await assert.rejects(sentHeaders(db, { ...config, url: 'https://different.test/another-path' }), { code: 'AUTH_DESTINATION_CHANGED' });
  await assert.rejects(sentHeaders(db, { ...config, requestId: null }), { code: 'AUTH_DESTINATION_CHANGED' });
  allow = false;
  await assert.rejects(invoke('api:requests:update', request.id, { url: 'https://different.test/data' }), {
    code: 'AUTH_DESTINATION_CHANGED',
  });
});

test('vault base URLs resolve without prompting, and credential URLs stay protected', async (t) => {
  const { db, invoke } = await setup();
  t.after(() => db.destroy());
  const confirm = t.mock.method(dialog, 'showMessageBox', async () => ({ response: 0 }));
  await db.insertInto('vault_environments').values([
    {
      id: 'plain-env', name: 'Plain', project: 'Test', created_at: 1, updated_at: 1, favorite: 0,
      variables: JSON.stringify([{ key: 'BASE_URL', value_encrypted: cryptoManager.encryptData('https://api.test/v1') }]),
    },
    {
      id: 'private-env', name: 'Private', project: 'Test', created_at: 1, updated_at: 1, favorite: 0,
      variables: JSON.stringify([{ key: 'BASE_URL', value_encrypted: cryptoManager.encryptData('https://user:pass@api.test') }]),
    },
  ]).execute();
  const request = await invoke('api:requests:create', { name: 'Plain URL', url: '{{BASE_URL}}/items' });
  const config = { ...sendConfig(request, null), url: '{{BASE_URL}}/items', environmentId: 'plain-env' };
  assert.equal((await sentHeaders(db, config)).url, 'https://api.test/v1/items');
  await assert.rejects(sentHeaders(db, { ...config, environmentId: 'private-env' }), { code: 'AUTH_DESTINATION_CHANGED' });
  assert.equal(confirm.mock.callCount(), 0);
  assert.match(await exportCurl(db, config, true), /\{\{BASE_URL\}\}/);
});

test('vault display IPC requires unlock and deliberately returns plaintext for display', async (t) => {
  const { db, invoke } = await setup();
  t.after(() => db.destroy());
  setupVaultEnvironmentHandlers(db);
  const env = await invoke('vault:environments:create', {
    name: 'Display', project: 'Test', description: null, host_id: null, default_remote_path: null,
    variables: [{ key: 'TEST', value: 'fixture' }],
  });
  assert.doesNotMatch(JSON.stringify(env), /fixture/);
  assert.deepEqual(await invoke('vault:environments:decrypt-variables', env.id), [{ key: 'TEST', value: 'fixture' }]);
  cryptoManager.lock();
  await assert.rejects(invoke('vault:environments:decrypt-variables', env.id), /locked/);
});

test('API secret confirmation follows the native system language', async (t) => {
  const { db } = await setup();
  t.after(() => db.destroy());
  t.mock.method(app, 'getPreferredSystemLanguages', () => ['de-AT']);
  const confirm = t.mock.method(dialog, 'showMessageBox', async () => ({ response: 1 }));
  await confirmSecretVariables(db, {} as HttpRequestConfig, [new URL('https://api.test')], [
    { name: 'TOKEN', scope: 'environment', scopeId: 'environment-id' },
  ]);
  assert.match(confirm.mock.calls[0].arguments[0].detail, /Tresor-Umgebung|Vault-Umgebung/);
});

test('an OAuth vault variable uses the exact saved token endpoint', async (t) => {
  const { db, invoke } = await setup();
  t.after(() => db.destroy());
  registerApiOAuthHandlers(db);
  t.mock.method(dialog, 'showMessageBox', async () => ({ response: 1 }));
  await db.insertInto('vault_environments').values({
    id: 'auth-env', name: 'Auth', project: 'Test', created_at: 1, updated_at: 1, favorite: 0,
    variables: JSON.stringify([{ key: 'secret', value_encrypted: cryptoManager.encryptData('vault-value') }]),
  }).execute();
  const authConfig = { tokenUrl: 'https://idp.test/token', clientId: 'client', clientSecret: '{{secret}}' };
  const request = await invoke('api:requests:create', {
    name: 'OAuth', url: 'https://api.test/data', auth_type: 'oauth2', auth_config: JSON.stringify(authConfig),
  });
  const fetch = t.mock.method(globalThis, 'fetch', async (_url: URL) =>
    new Response(JSON.stringify({ access_token: 'access-token' })));
  const config = {
    ...sendConfig(request, null), authType: 'oauth2' as const, environmentId: 'auth-env',
    authConfig: JSON.stringify({ ...authConfig, tokenUrl: 'https://idp.test/different-path' }),
  };
  assert.deepEqual(await invoke('api:oauth:get-token', {
    config,
    owner: { type: 'request', id: request.id },
  }), { ok: true });
  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(String(fetch.mock.calls[0].arguments[0]), authConfig.tokenUrl);
  await assert.rejects(sentHeaders(db, { ...config, url: 'https://other.test/data' }), {
    code: 'AUTH_DESTINATION_CHANGED',
  });
  assert.equal(fetch.mock.callCount(), 1);

  await db.insertInto('vault_environments').values({
    id: 'alternate-env', name: 'Alternate', project: 'Test', created_at: 1, updated_at: 1, favorite: 0,
    variables: JSON.stringify([{ key: 'secret', value_encrypted: cryptoManager.encryptData('alternate-value') }]),
  }).execute();
  fetch.mock.mockImplementation(async () => new Response(JSON.stringify({ access_token: 'alternate-token' })));
  const result = await sentHeaders(db, { ...config, environmentId: 'alternate-env' });
  assert.equal(result.headers.Authorization, 'Bearer alternate-token');
  assert.equal(fetch.mock.callCount(), 2);
});

test('saved variables outside Auth require native approval in each send path and never resolve in curl', async (t) => {
  const { db, invoke } = await setup();
  t.after(() => db.destroy());
  const execution = registerApiExecutionHandlers(db);
  registerApiRunnerHandlers(db, execution);
  registerApiWebSocketHandlers(db, execution);
  const folder = await invoke('api:collections:create', { name: 'With credentials' });
  await invoke('api:variables:set', { collectionId: folder.id, variables: [
    { key: 'secret', value: 'vault-only-sentinel', enabled: true, secret: true },
    { key: 'plain', value: 'non-secret-value', enabled: true, secret: false },
  ] });
  const headers = JSON.stringify([{ key: 'X-Custom', value: 'prefix-{{secret}}-suffix', enabled: true }]);
  const params = JSON.stringify([{ key: 'target', value: '{{secret}}', enabled: true }]);
  const request = await invoke('api:requests:create', {
    name: 'Saved request', collection_id: folder.id, url: 'https://api.test/path', headers,
  });
  const config = { ...sendConfig(request, folder.id), headers };
  let allow = false;
  const confirm = t.mock.method(dialog, 'showMessageBox', async (_options: { detail?: string }) => ({ response: Number(allow) }));
  const fetch = t.mock.method(globalThis, 'fetch', async () => assert.fail('denied requests must not send'));

  for (const patch of [
    {},
    { headers: '[]', params },
    { headers: '[]', method: 'POST', bodyType: 'json', body: '{"secret":"{{secret}}"}' },
    { headers: '[]', bodyType: 'graphql', body: JSON.stringify({ query: 'query Example { id }', variables: '{"id":"{{secret}}"}' }) },
    { headers: JSON.stringify([{ key: 'Accept', value: 'text/event-stream', enabled: true }, ...JSON.parse(headers)]), executionId: 'sse' },
  ]) {
    const result = await invoke('api:requests:execute', { ...config, ...patch });
    assert.equal(result.errorCode, 'AUTH_DESTINATION_CHANGED');
  }
  const ws = await invoke('api:ws:connect', { connectionId: 'test-ws', config: { ...config, url: 'wss://api.test/path' } });
  assert.equal(ws.errorCode, 'AUTH_DESTINATION_CHANGED');
  const run = await invoke('api:runner:run', { collectionId: folder.id, runId: 'runner', stopOnFailure: true });
  assert.equal((run.results as Array<{ passed: boolean }>)[0]?.passed, false);
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(confirm.mock.callCount(), 7);
  for (const { arguments: [options] } of confirm.mock.calls) {
    assert.match(options.detail ?? '', /api\.test/);
    assert.doesNotMatch(options.detail ?? '', /vault-only-sentinel/);
  }

  const prepare = (patch: Partial<HttpRequestConfig>) => prepareForSend(
    db, execution.pickedFiles, execution.tokens, { ...config, ...patch }, new AbortController().signal
  );
  for (const patch of [
    { url: 'https://{{secret}}/path' },
    { headers: JSON.stringify([{ key: 'Host', value: 'elsewhere.test', enabled: true }, ...JSON.parse(headers)]) },
  ]) {
    await assert.rejects(prepare(patch), { code: 'AUTH_DESTINATION_CHANGED' });
  }
  assert.equal(confirm.mock.callCount(), 7);

  allow = true;
  const prepared = await prepare({ params });
  assert.deepEqual(prepared.secretVariables?.[0], { name: 'secret', scope: 'collection', scopeId: folder.id });
  assert.equal(prepared.url.searchParams.get('target'), 'vault-only-sentinel');
  const command = await exportCurl(db, { ...config, params, method: 'POST', bodyType: 'json', body: '{"a":"{{secret}}","b":"{{plain}}"}' }, true);
  assert.match(command, /prefix-\{\{secret\}\}-suffix/);
  assert.match(command, /target=\{\{secret\}\}/);
  assert.match(command, /"a":"\{\{secret\}\}","b":"non-secret-value"/);
  assert.doesNotMatch(command, /vault-only-sentinel/);
});

test('cross-origin redirects are blocked even after a same-origin hop', async () => {
  const { sendPreparedRequest } = await import('../electron/http/http-client');
  const destinations: string[] = [];
  const response = await sendPreparedRequest({
    method: 'POST',
    url: new URL('https://api.test/start'),
    headers: { 'X-Custom': 'value' },
    body: Buffer.from('body'),
    secretVariables: [{ name: 'secret', scope: 'environment', scopeId: 'owner' }],
  }, null, {
    openHostStream: async () => assert.fail('unexpected SSH hop'),
    fetch: async (target) => {
      destinations.push(String(target));
      return new Response(null, { status: 307, headers: {
        location: destinations.length === 1 ? '/next' : 'https://other.test/path',
      } });
    },
  });
  assert.deepEqual(destinations, ['https://api.test/start', 'https://api.test/next']);
  assert.equal(response.redirectNotice, 'REDIRECT_SECRET_VARIABLES');
});
