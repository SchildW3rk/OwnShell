import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import dns from 'node:dns/promises';
import { MongoClient } from 'mongodb';
import { createServer } from 'node:http';
import type { AddressInfo, LookupFunction } from 'node:net';
import { test } from 'node:test';
import { __testIpcMainHandlers, BrowserWindow, dialog } from 'electron';
import { HostQueries, SETTINGS_KEYS, type DBConnectionConfig, type S3ConnectionQueries } from '@ownshell/core';
import { registerHostHandlers } from '../electron/ipc/database/hosts';
import { setupDBConnectionHandlers } from '../electron/ipc/database-explorer/connections';
import type { DBExplorerHandlerContext } from '../electron/ipc/database-explorer/context';
import { guardMongoDestinations, prepareMongoProbes } from '../electron/db-explorer/connection/test-connection';
import { resolveSshSession } from '../electron/db-explorer/connection/tunnel';
import { downloadRemoteSqlite } from '../electron/db-explorer/connection/remote-sqlite';
import { isBlockedMongoHost, MongoDBAdapter } from '../electron/db-explorer/adapters/mongodb-adapter';
import { setupDBExplorerCoreHandlers } from '../electron/ipc/database-explorer/core';
import { dbConnectionManager } from '../electron/db-explorer/connection-manager';
import { registerS3ConnectionHandlers } from '../electron/ipc/s3/connections';
import { getDecryptedConfig } from '../electron/ipc/s3/helpers';
import { registerS3ObjectHandlers } from '../electron/ipc/s3/objects';
import { createSSHApi } from '../electron/preload/ssh';
import { assertS3Endpoint, s3Lookup } from '../electron/s3/endpoint';
import { S3Adapter, s3ClientCache } from '../electron/s3/s3-adapter';
import { setupCryptoHandlers } from '../electron/ipc/crypto';
import { sshSessionManager } from '../electron/ssh/session-manager';
import { hostRouteKey, initHostKeyStore } from '../electron/ssh/host-key-store';
import { cryptoManager } from '../electron/security/crypto';
import { localPtyManager, type CreateLocalPtyParams } from '../electron/pty/local-pty-manager';
import { obtainAccessToken } from '../electron/http/oauth';
import { addHost, createDb, master, uuid } from './team-test-helpers';

const frame = { url: 'ownshell://app/index.html' };
const event = { senderFrame: frame, sender: { mainFrame: frame } };

async function invoke(channel: string, ...args: unknown[]) {
  const handler = __testIpcMainHandlers.get(channel);
  assert.ok(handler, channel);
  return handler(event, ...args);
}

const s3Config = { endpoint: 'https://storage.example.test', region: 'us-east-1', accessKeyId: 'key', secretAccessKey: 'secret' };

test('S3 tests require unlock, reject unsaved private endpoints, and support saved HTTP MinIO', async (t) => {
  let unlocked = false;
  const server = createServer((_request, response) => {
    response.setHeader('content-type', 'application/xml');
    response.end('<ListAllMyBucketsResult><Buckets><Bucket><Name>local</Name></Bucket></Buckets></ListAllMyBucketsResult>');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  t.mock.method(cryptoManager, 'isUnlocked', () => unlocked);
  const decrypt = t.mock.method(cryptoManager, 'decryptData', () => 'credentials');
  let savedEndpoint = endpoint;
  const getById = t.mock.fn(async () => ({
    id: 'saved',
    endpoint: savedEndpoint,
    region: s3Config.region,
    access_key_id_encrypted: 'encrypted-key',
    secret_access_key_encrypted: 'encrypted-secret',
  }));
  const approvals = new Map<string, string>();
  let allow = false;
  const confirm = t.mock.method(dialog, 'showMessageBox', async (_options: { detail?: string }) => ({ response: Number(allow) }));
  registerS3ObjectHandlers({ getById } as unknown as S3ConnectionQueries, {
    get: async (key) => approvals.get(key),
    approve: async (connection, url) => { approvals.set(`s3.privateDestination.${connection.id}`, url); return true; },
  });

  assert.deepEqual(await invoke('s3:test-connection', { ...s3Config, endpoint }), { success: false });
  assert.deepEqual(await invoke('s3:test-connection', { connectionId: 'saved' }), { success: false });
  assert.equal(getById.mock.callCount(), 0);
  assert.equal(decrypt.mock.callCount(), 0);

  unlocked = true;
  assert.deepEqual(await invoke('s3:test-connection', { ...s3Config, endpoint }), { success: false });
  assert.deepEqual(await invoke('s3:test-connection', { ...s3Config, endpoint: endpoint.replace('http:', 'https:') }), { success: false });
  assert.deepEqual(await invoke('s3:test-connection', { connectionId: 'saved' }), { success: false });
  assert.equal(decrypt.mock.callCount(), 0);
  assert.equal(confirm.mock.calls[0].arguments[0].detail, `${endpoint}/\n127.0.0.1`);
  allow = true;
  assert.deepEqual(await invoke('s3:test-connection', { connectionId: 'saved' }), { success: true, bucketCount: 1 });
  assert.deepEqual(await invoke('s3:test-connection', { connectionId: 'saved' }), { success: true, bucketCount: 1 });
  assert.equal(confirm.mock.callCount(), 2);

  savedEndpoint = endpoint.replace('127.0.0.1', 'localhost').replace('http:', 'https:') + '/changed';
  allow = false;
  assert.deepEqual(await invoke('s3:test-connection', { connectionId: 'saved' }), { success: false });
  assert.match(confirm.mock.calls[2].arguments[0].detail ?? '', /^https:\/\/localhost:.*\/changed\n/);
  savedEndpoint = 'http://169.254.169.254';
  assert.deepEqual(await invoke('s3:test-connection', { connectionId: 'saved' }), { success: false });
  assert.equal(confirm.mock.callCount(), 3);
});

test('S3 filters private DNS results for unsaved tests and blocks metadata for saved endpoints', async () => {
  for (const endpoint of ['http://169.254.169.254', 'https://2852039166', 'https://[::ffff:a9fe:a9fe]', 'https://[fd00:ec2:0:0::254]', 'http://8.8.8.8']) {
    assert.throws(() => assertS3Endpoint(endpoint, true), /Invalid S3 endpoint/);
  }
  await assert.rejects(new Promise((resolve, reject) => {
    s3Lookup([])('localhost', { all: true }, (error, addresses) => error ? reject(error) : resolve(addresses));
  }), /Invalid S3 endpoint/);
});

test('MongoDB probes require unlock and return a generic failure', async (t) => {
  let unlocked = false;
  t.mock.method(cryptoManager, 'isUnlocked', () => unlocked);
  const testConnection = t.mock.method(dbConnectionManager, 'testConnection', async () => ({
    success: false, error: 'ECONNREFUSED 127.0.0.1:27017', code: 'ECONNREFUSED',
  }));
  setupDBConnectionHandlers({ dbConnectionQueries: {} } as DBExplorerHandlerContext);
  const config = { type: 'mongodb', host: '127.0.0.1', port: 27017, password: 'password' };
  assert.deepEqual(await invoke('db:dbconnections:test', config), { success: false });
  assert.equal(testConnection.mock.callCount(), 0);
  unlocked = true;
  assert.deepEqual(await invoke('db:dbconnections:test', config), { success: false });
  assert.equal(testConnection.mock.callCount(), 1);
});

test('host list and detail expose password presence only, and an empty edit preserves it', async (t) => {
  t.mock.method(cryptoManager, 'isUnlocked', () => true);
  const decrypt = t.mock.method(cryptoManager, 'decryptData', () => assert.fail('must not decrypt'));
  const db = createDb();
  t.after(() => db.destroy());
  await addHost({ db, crypto: master('test') }, 1, 'host', null);
  const hosts = new HostQueries(db);
  const host = (await hosts.getById(uuid(1)))!;
  registerHostHandlers(hosts, db);
  const expected = { ...host, password_encrypted: null, hasPassword: true };
  assert.deepEqual(await invoke('db:hosts:get-all'), [expected]);
  assert.deepEqual(await invoke('db:hosts:get-by-id', host.id), expected);
  assert.deepEqual(await invoke('db:hosts:update', host.id, { password: '' }), { success: true });
  assert.equal((await hosts.getById(host.id))?.password_encrypted, host.password_encrypted);
  await assert.rejects(invoke('db:hosts:update', host.id, { hostname: 'other.test' }), /new SSH password/);
  assert.deepEqual(await invoke('db:hosts:update', host.id, {
    hostname: 'other.test', auth_type: 'key',
  }), { success: true });
  assert.equal((await hosts.getById(host.id))?.password_encrypted, null);
  assert.equal(decrypt.mock.callCount(), 0);
});

test('locking destroys cached S3 clients and cancels in-flight OAuth fetches', async (t) => {
  const db = {
    selectFrom: () => ({ selectAll() { return this; }, select() { return this; }, where() { return this; },
      executeTakeFirst: async () => undefined }),
  };
  setupCryptoHandlers({} as never, db as never);
  const cached = s3ClientCache.getOrCreate('saved', s3Config);
  const destroy = t.mock.method(cached, 'destroy');
  const { promise: started, resolve: fetchStarted } = Promise.withResolvers<void>();
  const token = obtainAccessToken({
    grantType: 'client_credentials',
    tokenUrl: 'https://authorization.example.test/token',
    authUrl: '',
    clientId: 'client',
    clientSecret: 'secret',
    scopes: '',
    audience: '',
    clientAuth: 'basic',
  }, {
    ownerKey: 'request:saved',
    store: { get: async () => undefined, save: async () => assert.fail('aborted token must not be cached') },
    fetch: async (_url, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      fetchStarted();
    }),
  });
  const cancelled = assert.rejects(token, { code: 'CANCELLED' });
  await started;
  assert.deepEqual(await invoke('crypto:lock'), { success: true });
  await cancelled;
  assert.equal(destroy.mock.callCount(), 1);
  assert.notEqual(s3ClientCache.getOrCreate('saved', s3Config), cached);
  s3ClientCache.clear();
});

test('legacy SFTP temporary-file IPC is absent from both sides of the bridge', () => {
  const ssh = createSSHApi({} as never);
  for (const method of ['downloadToTemp', 'uploadFromTemp', 'cleanupTemp']) {
    assert.ok(!Object.hasOwn(ssh, method));
  }
  const mainRegistration = readFileSync(new URL('../electron/ipc/ssh.ts', `file://${__filename}`), 'utf8');
  assert.doesNotMatch(mainRegistration, /sftp-temp|setupSSHTempFileHandlers/);
});

test('MongoDB probes confirm private hosts and never send a metadata target to the driver', async (t) => {
  t.mock.method(cryptoManager, 'isUnlocked', () => true);
  let allow = false;
  const confirm = t.mock.method(dialog, 'showMessageBox', async (_options: { detail?: string }) => ({ response: Number(allow) }));
  const connect = t.mock.method(MongoClient.prototype, 'connect', async () => undefined);
  setupDBConnectionHandlers({ dbConnectionQueries: {} } as DBExplorerHandlerContext);
  const config = { type: 'mongodb', host: 'localhost', port: 27017, password: 'password' };
  assert.deepEqual(await invoke('db:dbconnections:test', config), { success: false });
  assert.equal(connect.mock.callCount(), 0);
  assert.equal(confirm.mock.calls[0].arguments[0].detail, 'localhost:27017');
  allow = true;
  assert.deepEqual(await invoke('db:dbconnections:test', config), { success: true });
  for (const connectionUri of [
    'mongodb://169.254.169.254:27017/db',
    'mongodb://localhost:27017,[::ffff:a9fe:a9fe]:27017/db',
  ]) {
    assert.deepEqual(await invoke('db:dbconnections:test', { ...config, connectionUri }), { success: false });
  }
  assert.equal(connect.mock.callCount(), 1);
  assert.equal(confirm.mock.callCount(), 2);
});

test('MongoDB validates directConnection before replacing it for a probe or saving the profile', async (t) => {
  t.mock.method(cryptoManager, 'isUnlocked', () => true);
  const prompt = t.mock.method(dialog, 'showMessageBox', async () => ({ response: 1 }));
  const connect = t.mock.method(MongoClient.prototype, 'connect', async () => undefined);
  setupDBConnectionHandlers({ dbConnectionQueries: {} } as DBExplorerHandlerContext);
  const base = { type: 'mongodb', name: 'Local', host: 'localhost', port: 27017, database: 'app' };
  const uri = 'mongodb://localhost:27017/app?replicaSet=rs0&directConnection=';
  for (const value of ['tru', '1', 'True', '', 'true&directConnection=false']) {
    const config = { ...base, connectionUri: uri + value };
    assert.deepEqual(await invoke('db:dbconnections:test', config), { success: false, code: 'MONGO_DIRECT_CONNECTION_INVALID' });
    assert.deepEqual(await invoke('db:dbconnections:create', config), {
      success: false, i18nKey: 'db.connectionErrors.MONGO_DIRECT_CONNECTION_INVALID',
    });
  }
  assert.equal(prompt.mock.callCount(), 0);
  assert.equal(connect.mock.callCount(), 0);
  for (const value of ['true', 'false']) {
    assert.deepEqual(await invoke('db:dbconnections:test', { ...base, connectionUri: uri + value }), { success: true });
  }
  assert.equal(connect.mock.callCount(), 2);
});

test('MongoDB SRV probes pin validated DNS and restrict connections to each seed', async (t) => {
  t.mock.method(dns, 'resolveSrv', async () => [{ name: 'member.example.test', port: 27017, priority: 0, weight: 1 }]);
  t.mock.method(dns, 'resolveTxt', async () => [['authSource=admin']]);
  let address = '127.0.0.1';
  t.mock.method(dns, 'lookup', async () => [{ address, family: 4 }]);
  const config = { type: 'mongodb' as const, host: 'different.test', port: 27017,
    connectionUri: 'mongodb+srv://cluster.example.test/db' };
  const [probe] = await prepareMongoProbes(config);
  assert.equal(probe.privateTarget, true);
  assert.equal(probe.uri.searchParams.get('directConnection'), 'true');
  assert.equal(probe.uri.searchParams.get('authSource'), 'admin');
  assert.equal(probe.uri.searchParams.get('tls'), 'true');
  assert.deepEqual(probe.uri.hosts, ['member.example.test:27017']);
  address = '169.254.169.254';
  await new Promise<void>((resolve, reject) => {
    probe.lookup(probe.host, { all: true }, (error, addresses) => {
      if (error) return reject(error);
      assert.deepEqual(addresses, [{ address: '127.0.0.1', family: 4 }]);
      resolve();
    });
  });
  await assert.rejects(prepareMongoProbes(config), /Invalid network destination/);
});

test('both renderer lock paths clear the React Query caches', async () => {
  const { queryClient } = await import('../src/lib/queryClient');
  const previousWindow = globalThis.window;
  let autoLocked: ((reason: string) => void) | undefined;
  (globalThis as Record<string, unknown>).window = { electronAPI: { crypto: {
    lock: async () => ({ success: true }),
    onAutoLocked: (callback: (reason: string) => void) => { autoLocked = callback; },
  } } };
  try {
    const { useAuthStore } = await import('../src/stores/useAuthStore');
    const fill = async () => {
      useAuthStore.setState({ isSetup: true, isLocked: false });
      queryClient.setQueryData(['s3', 'saved'], 'query-value');
      await queryClient.getMutationCache().build(queryClient, { mutationFn: async () => undefined }).execute('mutation-value');
    };
    const assertCleared = () => {
      assert.equal(useAuthStore.getState().isLocked, true);
      assert.equal(queryClient.getQueryCache().getAll().length, 0);
      assert.equal(queryClient.getMutationCache().getAll().length, 0);
    };
    await fill();
    await useAuthStore.getState().lock();
    assertCleared();
    await fill();
    assert.ok(autoLocked);
    autoLocked('timeout');
    assertCleared();
    const s3Hooks = readFileSync(new URL('../src/hooks/s3/useS3Mutations.ts', `file://${__filename}`), 'utf8');
    assert.doesNotMatch(s3Hooks, /mutationFn:.*(?:CreateConnectionData|UpdateConnectionData)/);
  } finally {
    globalThis.window = previousWindow;
  }
});

test('MongoDB probes require a connected SSH route and confirm before using it', async (t) => {
  t.mock.method(cryptoManager, 'isUnlocked', () => true);
  const connect = t.mock.method(MongoClient.prototype, 'connect', async () => undefined);
  const confirm = t.mock.method(dialog, 'showMessageBox', async (_options: { detail?: string }) => ({ response: 0 }));
  let connected = false;
  const session = {
    id: 'existing', hostname: 'ssh.example.test', isWorkerSession: false,
    client: { isConnected: () => connected, getClient: () => ({}) },
  };
  t.mock.method(sshSessionManager, 'findSessionByHostId', () => session);
  t.mock.method(sshSessionManager, 'getSession', () => session);
  setupDBConnectionHandlers({ dbConnectionQueries: {} } as DBExplorerHandlerContext);
  const config = { type: 'mongodb', host: '127.0.0.1', port: 27017, connectionMode: 'ssh', sshHostId: 'jump' };
  assert.deepEqual(await invoke('db:dbconnections:test', config), { success: false, code: 'MONGO_TEST_SSH_SESSION_REQUIRED' });
  assert.equal(confirm.mock.callCount(), 0);
  connected = true;
  assert.deepEqual(await invoke('db:dbconnections:test', { ...config, host: 'mongo.internal' }),
    { success: false, code: 'MONGO_TEST_SSH_IP_REQUIRED' });
  assert.deepEqual(await invoke('db:dbconnections:test', { ...config, host: '169.254.169.254' }), { success: false });
  assert.equal(confirm.mock.callCount(), 0);
  assert.deepEqual(await invoke('db:dbconnections:test', config), { success: false });
  assert.equal(confirm.mock.calls[0].arguments[0].detail, '127.0.0.1:27017 via ssh.example.test');
  assert.equal(connect.mock.callCount(), 0);
});

test('S3 approval and socket lookup require the same private DNS answer', async (t) => {
  t.mock.method(cryptoManager, 'isUnlocked', () => true);
  t.mock.method(cryptoManager, 'decryptData', () => 'credentials');
  const parent = {};
  Object.defineProperty(BrowserWindow, 'getFocusedWindow', { configurable: true, value: () => parent });
  t.after(() => Reflect.deleteProperty(BrowserWindow, 'getFocusedWindow'));
  let address = '10.0.0.5';
  t.mock.method(dns, 'lookup', async () => [{ address, family: 4 }]);
  const confirm = t.mock.method(dialog, 'showMessageBox', async (_parent: object, _options: { detail: string; buttons: string[] }) => ({ response: 1 }));
  const queries = { getById: async () => ({
    id: 'saved', endpoint: s3Config.endpoint, region: s3Config.region, updated_at: 4,
  }) } as unknown as S3ConnectionQueries;
  let approval: string | undefined;
  const settings = {
    get: async (key: string) => key === SETTINGS_KEYS.LANGUAGE ? 'de' : approval,
    approve: async (_connection: unknown, value: string) => { approval = value; return true; },
  };
  assert.deepEqual((await getDecryptedConfig(queries, 'saved', settings))?.approvedAddresses, [address]);
  await getDecryptedConfig(queries, 'saved', settings);
  assert.equal(confirm.mock.callCount(), 1);
  address = '10.0.0.6';
  assert.deepEqual((await getDecryptedConfig(queries, 'saved', settings))?.approvedAddresses, [address]);
  assert.equal(confirm.mock.callCount(), 2);
  assert.equal(confirm.mock.calls[1].arguments[0], parent);
  assert.match(confirm.mock.calls[1].arguments[1].detail, /10\.0\.0\.6/);
  assert.deepEqual(confirm.mock.calls[1].arguments[1].buttons, ['Abbrechen', 'Erlauben']);

  await assert.rejects(new Promise((resolve, reject) => {
    s3Lookup(['10.0.0.6'], false, 'localhost')('localhost', { all: true }, (error, addresses) =>
      error ? reject(error) : resolve(addresses));
  }), /Invalid S3 endpoint/);
});

test('active S3 test adapters abort and are destroyed at their deadline or on lock', async (t) => {
  setupCryptoHandlers({} as never, {
    selectFrom: () => ({ selectAll() { return this; }, select() { return this; }, where() { return this; },
      executeTakeFirst: async () => undefined }),
  } as never);
  for (const onLock of [false, true]) {
    const adapter = new S3Adapter(s3Config);
    let signal: AbortSignal | undefined;
    t.mock.method(adapter, 'testConnection', (value: AbortSignal) => {
      signal = value;
      return new Promise(() => {});
    });
    const destroy = t.mock.method(adapter, 'destroy');
    const pending = s3ClientCache.test(adapter, onLock ? 10000 : 1);
    assert.equal(signal?.aborted, false);
    if (onLock) await invoke('crypto:lock');
    assert.deepEqual(await pending, { success: false });
    assert.equal(signal?.aborted, true);
    assert.equal(destroy.mock.callCount(), 1);
  }
});

test('MongoDB private confirmation uses the calling window and selected app language', async (t) => {
  t.mock.method(cryptoManager, 'isUnlocked', () => true);
  const parent = {};
  Object.defineProperty(BrowserWindow, 'fromWebContents', { configurable: true, value: () => parent });
  t.after(() => Reflect.deleteProperty(BrowserWindow, 'fromWebContents'));
  const confirm = t.mock.method(dialog, 'showMessageBox', async (_parent: object, _options: { buttons: string[] }) => ({ response: 0 }));
  setupDBConnectionHandlers({ dbConnectionQueries: {} } as DBExplorerHandlerContext, {
    get: async (key) => key === SETTINGS_KEYS.LANGUAGE ? 'de' : undefined,
  });
  assert.deepEqual(await invoke('db:dbconnections:test', { type: 'mongodb', host: '127.0.0.1', port: 27017 }), { success: false });
  assert.equal(confirm.mock.calls[0].arguments[0], parent);
  assert.deepEqual(confirm.mock.calls[0].arguments[1].buttons, ['Abbrechen', 'Erlauben']);
});

test('S3 re-entry and MongoDB URI-option validation return localized error keys', async (t) => {
  t.mock.method(cryptoManager, 'isUnlocked', () => true);
  setupDBConnectionHandlers({ dbConnectionQueries: {} } as DBExplorerHandlerContext);
  const connectionUri = 'mongodb://db.example.test/app?proxyPassword=value';
  const config = { type: 'mongodb', name: 'Invalid options', connectionUri };
  assert.deepEqual(await invoke('db:dbconnections:create', config), { success: false, i18nKey: 'db.mongoUriSecretOptions' });
  const getById = { selectFrom: () => ({
    selectAll() { return this; }, where() { return this; },
    executeTakeFirst: async () => ({ endpoint: 'https://old.example.test' }),
  }) };
  registerS3ConnectionHandlers({} as S3ConnectionQueries, {
    transaction: () => ({ execute: (operation: (transaction: unknown) => unknown) => operation(getById) }),
  } as never);
  assert.deepEqual(await invoke('db:s3:update', 'saved', { endpoint: 'https://new.example.test' }),
    { success: false, i18nKey: 's3.credentialsRequiredForOriginChange' });
});

test('a DB tunnel or remote SQLite reuses a named SSH session only for the profile SSH host', async (t) => {
  const hop = (id: string, hostname: string) => ({ id, hostname, port: 22, username: 'u', jump_host_id: null });
  const routes: Record<string, object[]> = { 'db-host': [hop('db-host', 'ssh.a.test')], 'other-host': [hop('other-host', 'ssh.b.test')] };
  initHostKeyStore({ getRouteSnapshot: async (id: string) => routes[id] } as unknown as HostQueries);
  const session = (id: string, hostId: string) =>
    ({ id, hostId, route: hostRouteKey(routes[hostId] as never), isWorkerSession: false, client: { isConnected: () => true } });
  const sessions: Record<string, object> = {
    mine: session('mine', 'db-host'),
    other: session('other', 'other-host'),
    legacy: { id: 'legacy', hostId: 'db-host', isWorkerSession: false, client: { isConnected: () => true } },
  };
  t.mock.method(sshSessionManager, 'getSession', (id: string) => sessions[id]);
  const config = { id: 'c', name: 'c', type: 'postgres', host: '10.0.0.5', port: 5432, sshHostId: 'db-host' } as DBConnectionConfig;
  assert.deepEqual(await resolveSshSession(config, 'mine', 'x'), { sshSessionId: 'mine', autoCreatedSshSession: false });
  // A session without a recorded route is never reused.
  await assert.rejects(resolveSshSession(config, 'legacy', 'x'), { code: 'SSH_CONNECTION_FAILED' });
  // The host's address, user or jump host changed after the session opened: it reaches another
  // server now, so a fresh session is opened instead (fails here: no SSH handlers in this test).
  routes['db-host'] = [{ ...hop('db-host', 'ssh.a.test'), jump_host_id: 'j' }, hop('j', 'jump.test')];
  await assert.rejects(resolveSshSession(config, 'mine', 'x'), { code: 'SSH_CONNECTION_FAILED' });
  routes['db-host'] = [hop('db-host', 'ssh.moved.test')];
  await assert.rejects(resolveSshSession(config, 'mine', 'x'), { code: 'SSH_CONNECTION_FAILED' });
  await assert.rejects(
    downloadRemoteSqlite({ ...config, type: 'sqlite', filePath: '/srv/app.db', remoteHostId: 'db-host' }, 'mine', 'x'),
    { code: 'SSH_CONNECTION_FAILED' }
  );
  routes['db-host'] = [hop('db-host', 'ssh.a.test')];
  // Another host's session is ignored: a fresh session is opened from the profile's own host
  // (which fails here, because the SSH handlers are not set up in this test).
  await assert.rejects(resolveSshSession(config, 'other', 'x'), { code: 'SSH_CONNECTION_FAILED' });
  await assert.rejects(
    downloadRemoteSqlite({ ...config, type: 'sqlite', filePath: '/srv/app.db', remoteHostId: 'db-host' }, 'other', 'x'),
    { code: 'SSH_CONNECTION_FAILED' }
  );
});

test('a saved MongoDB profile connects only when unlocked and after the destination checks of the test', async (t) => {
  let unlocked = false;
  t.mock.method(cryptoManager, 'isUnlocked', () => unlocked);
  let allow = false;
  const confirm = t.mock.method(dialog, 'showMessageBox', async (_options: { detail?: string }) => ({ response: Number(allow) }));
  const lookups: unknown[] = [];
  const connect = t.mock.method(MongoClient.prototype, 'connect', async function (this: MongoClient) {
    lookups.push((this.options as { lookup?: unknown }).lookup);
    throw new Error('stop here');
  });
  const row: Record<string, unknown> = {
    id: 'mg', name: 'Mongo', type: 'mongodb', host: '127.0.0.1', port: 27017, database: 'app', connection_mode: 'local',
  };
  const getById = t.mock.fn(async () => ({ ...row }));
  setupDBExplorerCoreHandlers({ dbConnectionQueries: { getById } } as unknown as DBExplorerHandlerContext);

  assert.equal((await invoke('dbexplorer:connect', { configId: 'mg' })).code, 'APP_LOCKED');
  assert.equal(getById.mock.callCount(), 0);
  unlocked = true;

  assert.equal((await invoke('dbexplorer:connect', { configId: 'mg' })).code, 'DESTINATION_NOT_ALLOWED');
  assert.equal(confirm.mock.calls[0].arguments[0].detail, '127.0.0.1:27017');
  for (const target of [{ host: '169.254.169.254' }, { connection_uri: 'mongodb://localhost:27017,[::ffff:a9fe:a9fe]:27017/app' }]) {
    Object.assign(row, target);
    assert.equal((await invoke('dbexplorer:connect', { configId: 'mg' })).success, false);
    Object.assign(row, { host: '127.0.0.1', connection_uri: null });
  }
  assert.equal(confirm.mock.callCount(), 1);
  assert.equal(connect.mock.callCount(), 0);

  allow = true;
  assert.equal((await invoke('dbexplorer:connect', { configId: 'mg' })).success, false);
  // Asked once per profile and destination while the app runs.
  assert.equal((await invoke('dbexplorer:connect', { configId: 'mg' })).success, false);
  assert.equal(confirm.mock.callCount(), 2);
  assert.equal(connect.mock.callCount(), 2);
  assert.ok(lookups.every((lookup) => typeof lookup === 'function'), 'the driver resolves every host through the guard');
});

test('DB CLI shells refuse while locked and metadata targets, and share the explorer approval', async (t) => {
  // Fake CLIs, so the launch does not depend on the machine.
  const bin = mkdtempSync(path.join(tmpdir(), 'ownshell-bin-'));
  for (const tool of ['mongosh', 'psql']) writeFileSync(path.join(bin, tool), '#!/bin/sh\n', { mode: 0o755 });
  const previousPath = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${previousPath}`;
  t.after(() => { process.env.PATH = previousPath; rmSync(bin, { recursive: true, force: true }); });

  let unlocked = false;
  t.mock.method(cryptoManager, 'isUnlocked', () => unlocked);
  const decrypt = t.mock.method(cryptoManager, 'decryptData', (value: string) => value);
  let allow = true;
  const confirm = t.mock.method(dialog, 'showMessageBox', async () => ({ response: Number(allow) }));
  t.mock.method(MongoClient.prototype, 'connect', async () => { throw new Error('stop here'); });
  const created: CreateLocalPtyParams[] = [];
  t.mock.method(localPtyManager, 'create', (params: CreateLocalPtyParams) => {
    created.push(params);
    return { sessionId: `pty-${created.length}`, pid: 1 };
  });
  const rows: Record<string, Record<string, unknown>> = {
    ms: { id: 'ms', name: 'Mongo shell', type: 'mongodb', host: '10.0.0.5', port: 27017, database: 'app', connection_mode: 'local', read_only: 0 },
    pg: { id: 'pg', name: 'Metadata', type: 'postgres', host: '169.254.169.254', port: 5432, connection_mode: 'local', read_only: 0 },
    lite: { id: 'lite', name: 'Lite', type: 'sqlite', file_path: '/srv/app.db', connection_mode: 'local', read_only: 0 },
  };
  const ctx = { dbConnectionQueries: { getById: async (id: string) => rows[id] && { ...rows[id] } } } as unknown as DBExplorerHandlerContext;
  setupDBConnectionHandlers(ctx);
  setupDBExplorerCoreHandlers(ctx);
  const shell = (connectionId: string) => invoke('db:dbconnections:create-shell-pty', { connectionId });

  // No stored password, nothing to decrypt: still refused while locked.
  for (const id of ['ms', 'lite']) assert.equal((await shell(id)).code, 'APP_LOCKED');
  unlocked = true;

  assert.match((await shell('pg')).error, /Invalid network destination/);
  for (const target of [{ host: '169.254.169.254' }, { connection_uri: 'mongodb://10.0.0.5:27017,[::ffff:a9fe:a9fe]:27017/app' }]) {
    Object.assign(rows.ms, target);
    assert.equal((await shell('ms')).success, false);
    Object.assign(rows.ms, { host: '10.0.0.5', connection_uri: null });
  }
  assert.equal(confirm.mock.callCount(), 0);
  assert.equal(created.length, 0);

  // Approved in the explorer: the shell is not asked again.
  assert.equal((await invoke('dbexplorer:connect', { configId: 'ms' })).success, false);
  assert.equal(confirm.mock.callCount(), 1);
  assert.equal((await shell('ms')).sessionId, 'pty-1');
  assert.equal(confirm.mock.callCount(), 1);

  allow = false;
  rows.ms.host = '10.0.0.6';
  assert.equal((await shell('ms')).code, 'DESTINATION_NOT_ALLOWED');
  assert.equal(confirm.mock.callCount(), 2);
  assert.equal(created.length, 1);

  // The profile's TLS and CA, as the explorer's driver uses them.
  allow = true;
  Object.assign(rows.ms, { ssl_mode: 'require', ssl_ca_encrypted: 'CA-PEM' });
  assert.equal((await shell('ms')).sessionId, 'pty-2');
  const { args = [], cleanupPaths = [] } = created[1];
  t.after(() => rmSync(cleanupPaths[0], { recursive: true, force: true }));
  assert.deepEqual(args.slice(0, -1), ['mongodb://10.0.0.6:27017/app', '--tls', '--tlsCAFile']);
  assert.equal(readFileSync(args.at(-1) as string, 'utf8'), 'CA-PEM');
  assert.equal(path.dirname(args.at(-1) as string), cleanupPaths[0]);

  // A lock or a profile edit while the CA file is written: no shell, and the file is removed.
  const caDirs = () => readdirSync(tmpdir()).filter((name) => name.startsWith('ownshell-ca-')).length;
  const before = caDirs();
  let revision = 0;
  t.mock.method(dbConnectionManager, 'configRevision', () => revision);
  for (const [during, code] of [[() => { unlocked = false; }, 'APP_LOCKED'], [() => { revision += 1; }, 'PROFILE_CHANGED']] as const) {
    decrypt.mock.mockImplementation((value: string) => {
      if (value === 'CA-PEM') during();
      return value;
    });
    assert.equal((await shell('ms')).code, code);
    unlocked = true;
  }
  decrypt.mock.mockImplementation((value: string) => value);
  assert.equal(created.length, 2);
  assert.equal(caDirs(), before);

  // A Unix socket directory is local, so no DNS lookup (it reached psql as -h in 2.2.0); a host
  // list with a socket directory can also reach a network host, so it is checked as before.
  rows.sock = { id: 'sock', name: 'Socket', type: 'postgres', host: '/var/run/postgresql', port: 5432, database: 'host=evil', connection_mode: 'local', read_only: 0 };
  assert.equal((await shell('sock')).sessionId, 'pty-3');
  assert.deepEqual(created[2].args, ['-h', '/var/run/postgresql', '-p', '5432', '-d', "dbname='host=evil'"]);
  rows.sock.host = '/tmp,169.254.169.254';
  assert.equal((await shell('sock')).success, false);
  assert.equal(created.length, 3);
});

test('the MongoDB connect guard refuses metadata and private DNS changes before dialing', async (t) => {
  const answers: Record<string, string> = { 'public.test': '93.184.216.34', 'meta.test': '169.254.169.254', 'lan.test': '10.0.0.7' };
  t.mock.method(dns, 'lookup', async (host: string) => [{ address: answers[host], family: 4 }]);
  const resolveWith = (guard: { lookup: LookupFunction }, host: string) => new Promise((resolve) => {
    guard.lookup(host, { all: true }, (error, addresses) => resolve(error ? 'refused' : addresses));
  });

  const publicGuard = await guardMongoDestinations({ type: 'mongodb', host: 'public.test', port: 27017 }, async () => {
    throw new Error('a public seed needs no confirmation');
  });
  assert.ok(publicGuard);
  assert.deepEqual(await resolveWith(publicGuard, 'public.test'), [{ address: '93.184.216.34', family: 4 }]);
  assert.equal(await resolveWith(publicGuard, 'meta.test'), 'refused');
  assert.equal(await resolveWith(publicGuard, 'lan.test'), 'refused');

  const lanGuard = await guardMongoDestinations({ type: 'mongodb', host: 'lan.test', port: 27017 }, async () => true);
  assert.ok(lanGuard);
  assert.deepEqual(await resolveWith(lanGuard, 'lan.test'), [{ address: '10.0.0.7', family: 4 }]);
  assert.equal(await resolveWith(lanGuard, 'meta.test'), 'refused');
  assert.equal(await guardMongoDestinations({ type: 'mongodb', host: 'lan.test', port: 27017 }, async () => false), null);
});

test('saved MongoDB connections keep SRV, seed lists and replica set discovery behind the guard', async (t) => {
  const answers: Record<string, string> = {
    'a.test': '93.184.216.34', 'b.test': '93.184.216.35', 'meta.test': '169.254.169.254',
    'lan.test': '10.0.0.7', 'lan2.test': '10.0.0.8',
    'shard-00.cluster0.atlas.test': '93.184.216.40', 'shard-01.cluster0.atlas.test': '93.184.216.41',
  };
  t.mock.method(dns, 'lookup', async (host: string) => [{ address: answers[host], family: 4 }]);
  t.mock.method(dns, 'resolveSrv', async () => [
    { name: 'shard-00.cluster0.atlas.test', port: 27017, priority: 0, weight: 1 },
    { name: 'shard-01.cluster0.atlas.test', port: 27017, priority: 0, weight: 1 },
  ]);
  t.mock.method(dns, 'resolveTxt', async () => [['authSource=admin&replicaSet=atlas-rs']]);
  const opened: Array<{ directConnection: boolean; lookup?: unknown }> = [];
  let members: string[] = [];
  t.mock.method(MongoClient.prototype, 'connect', async function (this: MongoClient) {
    opened.push(this.options as never);
    for (const address of members) this.emit('serverOpening', { address } as never);
    return this;
  });
  const close = t.mock.method(MongoClient.prototype, 'close', async () => undefined);
  const noPrompt = async () => { throw new Error('public seeds need no confirmation'); };
  const guarded = async (connectionUri: string, confirm: (d: string) => Promise<boolean> = noPrompt) => {
    const guard = await guardMongoDestinations({ type: 'mongodb', host: 'x.test', port: 27017, connectionUri }, confirm);
    assert.ok(guard);
    return new MongoDBAdapter({ host: 'x.test', database: 'app', connectionUri, destinationGuard: guard });
  };

  // Atlas: SRV + replica set discovery, no forced direct connection.
  const atlas = await guarded('mongodb+srv://user@cluster0.atlas.test/app');
  await atlas.connect();
  // A replica set from several seeds.
  await (await guarded('mongodb://a.test,b.test:27018/app?replicaSet=rs')).connect();
  assert.deepEqual(opened.map(({ directConnection }) => directConnection), [false, false]);
  assert.ok(opened.every(({ lookup }) => typeof lookup === 'function'), 'discovered names resolve through the guard');

  await assert.rejects(guardMongoDestinations({ type: 'mongodb', host: 'x', port: 1, connectionUri: 'mongodb://a.test,meta.test/app' }, noPrompt));
  for (const uri of ['mongodb://a.test/app?PrOxYhOsT=proxy.test', 'mongodb://a.test,[fd20:ce::254]/app']) {
    await assert.rejects(new MongoDBAdapter({ host: 'x', database: 'app', connectionUri: uri }).connect());
  }
  // A guard only fits the seed list it checked.
  const other = await guardMongoDestinations({ type: 'mongodb', host: 'a.test', port: 27017 }, noPrompt);
  await assert.rejects(new MongoDBAdapter({
    host: 'x', database: 'app', connectionUri: 'mongodb://a.test,b.test/app', destinationGuard: other!,
  }).connect(), /Invalid MongoDB destination/);

  // Private seeds: one prompt for the whole list.
  const prompts: string[] = [];
  const decline = async (destination: string) => { prompts.push(destination); return false; };
  assert.equal(await guardMongoDestinations({ type: 'mongodb', host: 'x', port: 1, connectionUri: 'mongodb://lan.test,lan2.test/app' }, decline), null);
  assert.deepEqual(prompts, ['lan.test:27017\nlan2.test:27017']);

  // A discovered IP-literal member outside the rules closes the client and fails the connect.
  members = ['93.184.216.50:27017', '10.0.0.9:27017'];
  const closesBefore = close.mock.callCount();
  await assert.rejects((await guarded('mongodb://a.test/app?replicaSet=rs')).connect(), /Invalid MongoDB destination/);
  assert.equal(close.mock.callCount(), closesBefore + 1);
  members = ['93.184.216.50:27017'];
  await (await guarded('mongodb://a.test/app?replicaSet=rs')).connect();
});

test('MongoDB tunnel destination policy recognizes metadata names and addresses without DNS', () => {
  for (const host of ['metadata', 'METADATA.Google.Internal.', '169.254.169.254', '[fd20:ce::254]']) {
    assert.equal(isBlockedMongoHost(host), true);
  }
  assert.equal(isBlockedMongoHost('db.private.test'), false);
  assert.equal(isBlockedMongoHost('127.0.0.1'), false);
});
