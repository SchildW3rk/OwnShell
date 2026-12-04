import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { __testIpcMainHandlers } from 'electron';
import type { HostQueries, S3ConnectionQueries } from '@ownshell/core';
import { registerHostHandlers } from '../electron/ipc/database/hosts';
import { setupDBConnectionHandlers } from '../electron/ipc/database-explorer/connections';
import type { DBExplorerHandlerContext } from '../electron/ipc/database-explorer/context';
import { dbConnectionManager } from '../electron/db-explorer/connection-manager';
import { registerS3ObjectHandlers } from '../electron/ipc/s3/objects';
import { createSSHApi } from '../electron/preload/ssh';
import { assertS3Endpoint, s3Lookup } from '../electron/s3/endpoint';
import { s3ClientCache } from '../electron/s3/s3-adapter';
import { setupCryptoHandlers } from '../electron/ipc/crypto';
import { cryptoManager } from '../electron/security/crypto';
import { obtainAccessToken } from '../electron/http/oauth';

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
  const getById = t.mock.fn(async () => ({
    endpoint,
    region: s3Config.region,
    access_key_id_encrypted: 'encrypted-key',
    secret_access_key_encrypted: 'encrypted-secret',
  }));
  registerS3ObjectHandlers({ getById } as unknown as S3ConnectionQueries);

  assert.deepEqual(await invoke('s3:test-connection', { ...s3Config, endpoint }), { success: false });
  assert.deepEqual(await invoke('s3:test-connection', { connectionId: 'saved' }), { success: false });
  assert.equal(getById.mock.callCount(), 0);
  assert.equal(decrypt.mock.callCount(), 0);

  unlocked = true;
  assert.deepEqual(await invoke('s3:test-connection', { ...s3Config, endpoint }), { success: false });
  assert.deepEqual(await invoke('s3:test-connection', { ...s3Config, endpoint: endpoint.replace('http:', 'https:') }), { success: false });
  assert.deepEqual(await invoke('s3:test-connection', { connectionId: 'saved' }), { success: true, bucketCount: 1 });
});

test('S3 filters private DNS results for unsaved tests and blocks metadata for saved endpoints', async () => {
  for (const endpoint of ['http://169.254.169.254', 'https://2852039166', 'https://[::ffff:a9fe:a9fe]', 'https://[fd00:ec2:0:0::254]', 'http://8.8.8.8']) {
    assert.throws(() => assertS3Endpoint(endpoint, true), /Invalid S3 endpoint/);
  }
  await assert.rejects(new Promise((resolve, reject) => {
    s3Lookup(false)('localhost', { all: true }, (error, addresses) => error ? reject(error) : resolve(addresses));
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
  const host = { id: 'host', hostname: 'example.test', password_encrypted: 'protected-value' };
  const update = t.mock.fn(async (_id: string, _patch: unknown) => undefined);
  registerHostHandlers({
    getAll: async () => [host],
    getById: async () => host,
    update,
  } as unknown as HostQueries);
  const expected = { ...host, password_encrypted: null, hasPassword: true };
  assert.deepEqual(await invoke('db:hosts:get-all'), [expected]);
  assert.deepEqual(await invoke('db:hosts:get-by-id', host.id), expected);
  assert.deepEqual(await invoke('db:hosts:update', host.id, { password: '' }), { success: true });
  assert.ok(!Object.hasOwn(update.mock.calls[0].arguments[1] as object, 'password_encrypted'));
  await assert.rejects(invoke('db:hosts:update', host.id, { hostname: 'other.test' }), /new SSH password/);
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
