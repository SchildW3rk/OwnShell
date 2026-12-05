import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import * as electron from 'electron';
import { HostQueries, SettingsQueries, SETTINGS_KEYS } from '@ownshell/core';
import { itemRevisionNumber, PROTOCOL, PROTOCOL_HEADER } from '@ownshell/sync-protocol';
import { createHub, loadCertificate } from '../../sync-hub/src/hub';
import { dbConnectionManager } from '../electron/db-explorer/connection-manager';
import { endDeletedHostSessions } from '../electron/db/host-deletion';
import { registerHostHandlers } from '../electron/ipc/database/hosts';
import { setupTeamHubHandlers } from '../electron/ipc/team-hub';
import { master, setupTeamVaultHandlers } from '../electron/ipc/team-vaults';
import { clearEncryptedData, cryptoManager } from '../electron/security/crypto';
import { initHostKeyStore, loadHostRoute } from '../electron/ssh/host-key-store';
import { claimHub, hubAdmin, hubMembers, joinHub, syncHub } from '../electron/team-hub/team';
import { deleteTeamRows, withTeamLock } from '../electron/team-vault/sync';
import { createMeta, nextFolderRevision, readItems, writeItem } from '../electron/team-vault/format';
import { addHost, addLegacyTunnel, createDb, master as fakeMaster, T, uuid } from './team-test-helpers';

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>;
const handlers = (electron as unknown as { __testIpcMainHandlers: Map<string, Handler> }).__testIpcMainHandlers;
const frame = { url: 'ownshell://app/index.html' };
const sender = { mainFrame: frame, isDestroyed: () => false };
const window = {
  webContents: sender,
  isDestroyed: () => false,
  isVisible: () => true,
  isMinimized: () => false,
  focus: () => {},
} as unknown as Electron.BrowserWindow;

const invoke = (channel: string, ...args: unknown[]) => handlers.get(channel)!({ sender, senderFrame: frame }, ...args);

function setup(t: TestContext) {
  const db = createDb();
  t.after(() => db.destroy());
  const crypto = fakeMaster('desktop');
  t.mock.method(master, 'isUnlocked', crypto.isUnlocked);
  t.mock.method(master, 'encrypt', crypto.encrypt);
  t.mock.method(master, 'decrypt', crypto.decrypt);
  electron.BrowserWindow.fromWebContents = (contents) => contents === window.webContents ? window : null;
  electron.BrowserWindow.getFocusedWindow = () => null;
  electron.BrowserWindow.getAllWindows = () => [];
  setupTeamVaultHandlers(db, () => window);
  setupTeamHubHandlers(db);
  return { db, crypto };
}

async function deviceVault(t: TestContext) {
  const mac = setup(t);
  const folder = mkdtempSync(path.join(tmpdir(), 'ownshell-confirm-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const id = uuid(100);
  await mac.db.insertInto('team_vaults').values({
    id, name: 'My Macs', folder_path: folder, password_encrypted: '',
    last_synced_at: null, last_error: null, created_at: T, updated_at: T,
  }).execute();
  await addHost(mac, 1, 'db-prod', null);
  return { ...mac, folder, share: { kind: 'host', id: uuid(1), teamId: id } };
}

test('share: native Cancel leaves the stored host personal and skips sync', async (t) => {
  const { db, folder, share } = await deviceVault(t);
  await new SettingsQueries(db).set({ key: SETTINGS_KEYS.LANGUAGE, value: 'de', updated_at: T });
  const prompt = t.mock.method(electron.dialog, 'showMessageBox', async (parent, options) => {
    assert.equal(parent, window);
    assert.equal(options.defaultId, 0);
    assert.equal(options.cancelId, 0);
    assert.match(options.detail, /My Macs/);
    assert.ok(options.detail.includes(folder));
    assert.match(options.detail, /Host "db-prod". Enthält ein gespeichertes Passwort/);
    assert.doesNotMatch(options.detail, /s3cret/);
    return { response: 0 };
  });
  await invoke('team-vaults:share', share);
  assert.equal(prompt.mock.callCount(), 1);
  assert.equal((await db.selectFrom('hosts').select('team_vault_id').executeTakeFirstOrThrow()).team_vault_id, null);
  assert.equal((await db.selectFrom('team_vaults').select('last_error').executeTakeFirstOrThrow()).last_error, null);
});

test('share: approval of an old version does not mark the edited item', async (t) => {
  const { db, share } = await deviceVault(t);
  t.mock.method(electron.dialog, 'showMessageBox', async () => {
    await db.updateTable('hosts').set({ label: 'edited while confirming' }).where('id', '=', share.id).execute();
    return { response: 1 };
  });
  await assert.rejects(invoke('team-vaults:share', share), /team:share-changed/);
  assert.equal((await db.selectFrom('hosts').select('team_vault_id').executeTakeFirstOrThrow()).team_vault_id, null);
  t.mock.method(electron.dialog, 'showMessageBox', async () => ({ response: 1 }));
  await invoke('team-vaults:share', share);
  assert.equal((await db.selectFrom('hosts').select('team_vault_id').executeTakeFirstOrThrow()).team_vault_id, share.teamId);
});

test('share: a hidden sender cannot prompt and a visible unfocused sender can', async (t) => {
  const { db, share } = await deviceVault(t);
  const id = uuid(2);
  await db.insertInto('keys').values({
    id, label: 'Deploy key', type: 'ed25519', public_key: 'public key fixture',
    private_key_encrypted: 'encrypted private key fixture', passphrase_encrypted: 'encrypted passphrase fixture',
    team_vault_id: null, created_at: T, updated_at: T,
  }).execute();
  const prompt = t.mock.method(electron.dialog, 'showMessageBox', async (_window, options) => {
    assert.match(options.detail, /SSH key "Deploy key". Contains a private SSH key and its passphrase/);
    assert.doesNotMatch(options.detail, /encrypted .* fixture/);
    return { response: 0 };
  });
  const visible = t.mock.method(window, 'isVisible', () => false);
  const focus = t.mock.method(window, 'focus');
  await invoke('team-vaults:share', { ...share, id, kind: 'key' });
  assert.equal(prompt.mock.callCount(), 0);
  assert.equal(focus.mock.callCount(), 0);
  visible.mock.mockImplementation(() => true);
  await invoke('team-vaults:share', { ...share, id, kind: 'key' });
  assert.equal(prompt.mock.callCount(), 1);
  assert.equal(focus.mock.callCount(), 1);
  assert.equal((await db.selectFrom('keys').select('team_vault_id').where('id', '=', id).executeTakeFirstOrThrow()).team_vault_id, null);
});

test('device sync: create and join reject renderer-provided paths and stop on picker cancellation', async (t) => {
  const { db } = setup(t);
  const picker = t.mock.method(electron.dialog, 'showOpenDialog', async (parent, options) => {
    assert.equal(parent, window);
    assert.ok(options.properties.includes('openDirectory'));
    return { canceled: true, filePaths: [] };
  });
  const inputs = [
    { channel: 'team-vaults:create', payload: { name: 'My Macs', password: 'sync-password-fixture' } },
    { channel: 'team-vaults:join', payload: { password: 'sync-password-fixture' } },
  ];
  for (const { channel, payload } of inputs) {
    assert.deepEqual(await invoke(channel, { ...payload, folder: '/renderer-supplied' }), { success: false, error: 'Invalid IPC payload' });
  }
  assert.equal(picker.mock.callCount(), 0);
  for (const { channel, payload } of inputs) assert.equal(await invoke(channel, payload), null);
  assert.equal(picker.mock.callCount(), 2);
  assert.deepEqual(await db.selectFrom('team_vaults').select('id').execute(), []);

  const folder = mkdtempSync(path.join(tmpdir(), 'ownshell-picker-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  picker.mock.mockImplementation(async () => ({ canceled: false, filePaths: [folder] }));
  const { channel, payload } = inputs[0];
  assert.ok(await invoke(channel, payload));
  assert.equal((await db.selectFrom('team_vaults').select('folder_path').executeTakeFirstOrThrow()).folder_path, folder);
});

async function teamServer(t: TestContext) {
  const owner = setup(t);
  const guest = { db: createDb(), crypto: fakeMaster('guest') };
  t.after(() => guest.db.destroy());
  const dir = mkdtempSync(path.join(tmpdir(), 'ownshell-confirm-hub-'));
  const tls = loadCertificate(dir);
  const hub = createHub({ dataDir: dir, name: 'Test server', port: 0, tls });
  await new Promise<void>((resolve) => hub.server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise<void>((resolve, reject) => hub.server.close((error) => error ? reject(error) : resolve()));
    hub.store.db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const url = `https://127.0.0.1:${(hub.server.address() as AddressInfo).port}`;
  const { id } = await claimHub(owner.db, owner.crypto, { url, fp: tls.fp, setupCode: hub.setupCode()!, teamName: 'Ops' });
  return { owner, guest, hub, id, url, fp: tls.fp };
}

test('team server: cancelling access changes keeps the server policy and local state intact', async (t) => {
  const { owner, guest, id, url, fp } = await teamServer(t);
  await addHost(owner, 1, 'db-prod', id);
  await syncHub(owner.db, owner.crypto, id);
  const { code } = await joinHub(guest.db, guest.crypto, { url, fp, deviceName: 'Guest device' });
  const { requests: [request] } = await hubMembers(owner.db, owner.crypto, id);
  const approve = { id, action: { type: 'approve', device: request.device, permission: 'read', code } };
  const state = () => owner.db.selectFrom('team_vaults').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
  const prompt = t.mock.method(electron.dialog, 'showMessageBox', async (_window, options) => {
    assert.match(options.detail, /Ops[\s\S]*Guest device[\s\S]*db-prod[\s\S]*stored password/);
    assert.ok(options.detail.includes(url));
    assert.ok(options.detail.includes(code));
    return { response: 0 };
  });
  const before = await state();
  assert.equal(await invoke('team-hub:admin', approve), null);
  prompt.mock.mockImplementation(async (_window, options) => {
    assert.equal(options.message, 'Reject this join request?');
    assert.match(options.detail, /Guest device/);
    return { response: 0 };
  });
  assert.equal(await invoke('team-hub:admin', { id, action: { type: 'reject', device: request.device } }), null);
  assert.deepEqual(await state(), before);
  assert.equal((await hubMembers(owner.db, owner.crypto, id)).requests.length, 1);

  prompt.mock.mockImplementation(async () => ({ response: 1 }));
  assert.ok(await invoke('team-hub:admin', approve));
  const { code: recovery } = await invoke('team-hub:recovery-code', id) as { code: string };
  const approvedState = await state();
  prompt.mock.mockImplementation(async (_window, options) => {
    assert.ok(options.detail.includes(url));
    assert.doesNotMatch(options.detail, /s3cret/);
    assert.ok(!options.detail.includes(recovery));
    return { response: 0 };
  });
  assert.equal(await invoke('team-hub:recovery-activate', { id, code: recovery }), false);
  assert.equal(await invoke('team-hub:admin', { id, action: { type: 'permission', device: request.device, permission: 'admin' } }), null);
  prompt.mock.mockImplementation(async (_window, options) => {
    assert.equal(options.message, 'Remove this device from the team?');
    assert.match(options.detail, /Guest device[\s\S]*rotates the team key/);
    return { response: 0 };
  });
  assert.equal(await invoke('team-hub:admin', { id, action: { type: 'remove', device: request.device } }), null);
  assert.equal(prompt.mock.callCount(), 6);
  assert.deepEqual(await state(), approvedState);
  const roster = await hubMembers(owner.db, owner.crypto, id);
  assert.equal(roster.hasRecovery, false);
  assert.equal(roster.members.find((member) => member.device === request.device)?.permission, 'read');
});

test('team server: reject and remove bind consent to the displayed device', async (t) => {
  const { owner, guest, hub, id, url, fp } = await teamServer(t);
  const { code } = await joinHub(guest.db, guest.crypto, { url, fp, deviceName: 'Guest' });
  const { requests: [request] } = await hubMembers(owner.db, owner.crypto, id);
  const { device } = request;
  const pending = hub.store.db.prepare('SELECT body FROM requests WHERE device = ?').get(device) as { body: string };
  const replace = hub.store.db.prepare('UPDATE requests SET body = ? WHERE device = ?');
  const prompt = t.mock.method(electron.dialog, 'showMessageBox', async () => {
    replace.run(JSON.stringify({ ...JSON.parse(pending.body), name: 'Replacement' }), device);
    return { response: 1 };
  });
  const reject = { id, action: { type: 'reject', device } };
  await assert.rejects(invoke('team-hub:admin', reject), /team:share-changed/);
  assert.equal((await hubMembers(owner.db, owner.crypto, id)).requests[0].name, 'Replacement');

  replace.run(pending.body, device);
  await hubAdmin(owner.db, owner.crypto, id, { type: 'approve', device, permission: 'read', code });
  prompt.mock.mockImplementation(async () => {
    await hubAdmin(owner.db, owner.crypto, id, { type: 'permission', device, permission: 'write' });
    return { response: 1 };
  });
  const remove = { id, action: { type: 'remove', device } };
  await assert.rejects(invoke('team-hub:admin', remove), /team:share-changed/);
  assert.equal((await hubMembers(owner.db, owner.crypto, id)).members.find((member) => member.device === device)?.permission, 'write');

  prompt.mock.mockImplementation(async () => ({ response: 1 }));
  assert.ok(await invoke('team-hub:admin', remove));
  assert.equal((await hubMembers(owner.db, owner.crypto, id)).members.some((member) => member.device === device), false);
  await syncHub(guest.db, guest.crypto, id);
  await joinHub(guest.db, guest.crypto, { url, fp, deviceName: 'Guest again' });
  const newRequest = (await hubMembers(owner.db, owner.crypto, id)).requests[0];
  assert.ok(await invoke('team-hub:admin', { id, action: { type: 'reject', device: newRequest.device } }));
  assert.deepEqual((await hubMembers(owner.db, owner.crypto, id)).requests, []);
});

test('team server: the access preview aborts a streaming server response before prompting', { timeout: 5000 }, async (t) => {
  const { owner, hub, id } = await teamServer(t);
  const { code } = await invoke('team-hub:recovery-code', id) as { code: string };
  hub.server.removeAllListeners('request');
  const closed = new Promise<void>((resolve) => {
    hub.server.on('request', (_req, res) => {
      res.setHeader(PROTOCOL_HEADER, String(PROTOCOL));
      res.write('{"items":[');
      const timer = setInterval(() => res.write(' '), 10);
      res.once('close', () => { clearInterval(timer); resolve(); });
    });
  });
  const setTimer = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (callback, delay, ...args) =>
    setTimer(callback, delay === 60_000 ? 300 : delay, ...args)
  );
  const prompt = t.mock.method(electron.dialog, 'showMessageBox');
  const preview = assert.rejects(invoke('team-hub:recovery-activate', { id, code }), /team:sync-timeout/);
  assert.equal(await withTeamLock(async () => owner.crypto.isUnlocked()), true);
  await Promise.all([preview, closed]);
  assert.equal(prompt.mock.callCount(), 0);
});

test('host delete IPC refuses a jump in use and disconnects legacy tunnels before they can reconnect', async (t) => {
  const app = await deviceVault(t);
  const { db, share } = app;
  await db.updateTable('hosts').set({ team_vault_id: share.teamId }).where('id', '=', share.id).execute();
  await addHost(app, 2, 'uses-bastion', share.teamId, { jump_host_id: share.id });
  await addLegacyTunnel(db, share.id);
  registerHostHandlers(new HostQueries(db), db);
  const revision = dbConnectionManager.configRevision('legacy-tunnel');
  const disconnect = t.mock.method(dbConnectionManager, 'disconnectForConfig', async () => {
    assert.equal(await db.selectFrom('hosts').select('id').where('id', '=', share.id).executeTakeFirst(), undefined);
  });
  await assert.rejects(invoke('db:hosts:delete', share.id), /team:jump-in-use/);
  assert.equal(disconnect.mock.callCount(), 0);
  assert.equal((await db.selectFrom('hosts').select('jump_host_id').where('id', '=', uuid(2)).executeTakeFirstOrThrow()).jump_host_id, share.id);
  await db.updateTable('hosts').set({ jump_host_id: null }).where('id', '=', uuid(2)).execute();
  assert.deepEqual(await invoke('db:hosts:delete', share.id), { success: true });
  assert.equal(disconnect.mock.callCount(), 1);
  assert.ok(dbConnectionManager.configRevision('legacy-tunnel') > revision);
  const profile = await db.selectFrom('db_connections').select(['ssh_host_id', 'ssh_tunnel_enabled']).executeTakeFirstOrThrow();
  await assert.rejects(dbConnectionManager.connect({
    id: 'legacy-tunnel', name: 'Database', type: 'postgres', host: 'db.example', port: 5432,
    connectionMode: 'ssh', sshHostId: profile.ssh_host_id, sshTunnelEnabled: Boolean(profile.ssh_tunnel_enabled),
  }), { code: 'SSH_HOST_REQUIRED' });
});

test('host save IPC enforces jump-chain validation and repairs a blocked route', async (t) => {
  const app = setup(t);
  const { db } = app;
  const hosts = new HostQueries(db);
  registerHostHandlers(hosts, db);
  t.mock.method(cryptoManager, 'isUnlocked', () => true);
  await new SettingsQueries(db).set({ key: SETTINGS_KEYS.LANGUAGE, value: 'de', updated_at: T });
  const dependent = uuid(1);
  const blocked = uuid(2);
  const valid = uuid(3);
  await addHost(app, 1, 'dependent', null, { auth_type: 'key', password_encrypted: null, jump_host_missing: 1 });
  await addHost(app, 2, 'blocked', null, { jump_host_missing: 1 });
  await addHost(app, 3, 'bastion', null, { auth_type: 'key', password_encrypted: null });
  const host = { label: 'New host', hostname: 'new.example', username: 'test', auth_type: 'key' };

  for (const jumpHostId of [blocked, uuid(99)]) {
    const result = await invoke('db:hosts:validate-jump-chain', { hostId: dependent, jumpHostId }) as { valid: boolean; error?: string };
    assert.equal(result.valid, false);
    await assert.rejects(invoke('db:hosts:create', { ...host, jump_host_id: jumpHostId }), { message: result.error });
    await assert.rejects(invoke('db:hosts:update', dependent, { jump_host_id: jumpHostId }), { message: result.error });
  }
  assert.deepEqual(await invoke('db:hosts:update', dependent, { label: 'Renamed' }), { success: true });
  assert.equal((await hosts.getById(dependent))?.jump_host_missing, 1);
  assert.deepEqual(await invoke('db:hosts:update', dependent, { jump_host_id: valid }), { success: true });
  assert.equal((await hosts.getById(dependent))?.jump_host_id, valid);
  assert.equal((await hosts.getById(dependent))?.jump_host_missing, null);
  const cycle = await invoke('db:hosts:validate-jump-chain', { hostId: valid, jumpHostId: dependent }) as { valid: boolean; error?: string };
  assert.equal(cycle.valid, false);
  await assert.rejects(invoke('db:hosts:update', valid, { jump_host_id: dependent }), { message: cycle.error });
  assert.deepEqual(await invoke('db:hosts:update', blocked, { jump_host_id: null }), { success: true });
  assert.equal((await hosts.getById(blocked))?.jump_host_missing, null);
  const created = await invoke('db:hosts:create', { ...host, jump_host_id: valid }) as { id: string };
  assert.equal((await hosts.getById(created.id))?.jump_host_id, valid);
});

test('forced purges block surviving SSH routes and close their database sessions', async (t) => {
  for (const purge of ['revocation', 'recovery'] as const) {
    await t.test(purge, async (t) => {
      const app = await deviceVault(t);
      const { db, share } = app;
      const hosts = new HostQueries(db);
      registerHostHandlers(hosts, db);
      initHostKeyStore(hosts, db);
      t.mock.method(cryptoManager, 'isUnlocked', () => true);
      await new SettingsQueries(db).set({ key: SETTINGS_KEYS.LANGUAGE, value: 'de', updated_at: T });
      await db.updateTable('hosts').set({ team_vault_id: share.teamId }).where('id', '=', share.id).execute();
      await addHost(app, 2, 'personal-gateway', null, { jump_host_id: share.id });
      await addHost(app, 3, 'personal-db', null, { jump_host_id: uuid(2) });
      await addLegacyTunnel(db, uuid(2), 'gateway-profile');
      await addLegacyTunnel(db, uuid(3), 'remote-sqlite');
      await db.updateTable('db_connections').set({ type: 'sqlite', is_remote: 1, remote_host_id: uuid(3), ssh_host_id: null })
        .where('id', '=', 'remote-sqlite').execute();
      const revision = dbConnectionManager.configRevision('gateway-profile');
      const disconnect = t.mock.method(dbConnectionManager, 'disconnectForConfig', async (_id: string) => {
        assert.equal(await hosts.getById(share.id), undefined, 'cleanup runs after commit');
      });

      const affected = await db.transaction().execute((trx) => purge === 'revocation'
        ? deleteTeamRows(trx, share.teamId)
        : clearEncryptedData(trx, 'encrypted empty value'));
      await endDeletedHostSessions(affected);

      assert.deepEqual(disconnect.mock.calls.map(({ arguments: [id] }) => id).sort(), ['gateway-profile', 'remote-sqlite']);
      assert.ok(dbConnectionManager.configRevision('gateway-profile') > revision);
      assert.equal((await hosts.getById(uuid(2)))?.jump_host_id, null);
      assert.equal((await hosts.getById(uuid(2)))?.jump_host_missing, 1);
      await assert.rejects(loadHostRoute(uuid(2)), /Jump Host für diese Route wurde entfernt/);
      await assert.rejects(loadHostRoute(uuid(3)), /Jump Host für diese Route wurde entfernt/);
      for (const jumpHostId of [uuid(2), uuid(3)]) {
        const result = await invoke('db:hosts:validate-jump-chain', { hostId: null, jumpHostId }) as { valid: boolean; error?: string };
        assert.equal(result.valid, false);
        assert.match(result.error ?? '', /Jump Host für diese Route wurde entfernt/);
      }
      assert.deepEqual(await invoke('db:hosts:update', uuid(2), { label: 'New label' }), { success: true });
      await assert.rejects(loadHostRoute(uuid(3)), /Jump Host für diese Route wurde entfernt/);
      assert.deepEqual(await invoke('db:hosts:update', uuid(2), { jump_host_id: null }), { success: true });
      assert.deepEqual((await loadHostRoute(uuid(3))).map(({ id }) => id), [uuid(3), uuid(2)]);
      assert.deepEqual(await invoke('db:hosts:validate-jump-chain', { hostId: null, jumpHostId: uuid(3) }), { valid: true, chain: [uuid(3), uuid(2)] });
      assert.equal((await db.selectFrom('db_connections').select('remote_host_id')
        .where('id', '=', 'remote-sqlite').executeTakeFirstOrThrow()).remote_host_id, uuid(3));
    });
  }
});

test('leaving with remove copies invalidates and closes profiles that used the team host', async (t) => {
  const { db, share } = await deviceVault(t);
  await db.updateTable('hosts').set({ team_vault_id: share.teamId }).where('id', '=', share.id).execute();
  await addLegacyTunnel(db, share.id);
  const revision = dbConnectionManager.configRevision('legacy-tunnel');
  const disconnect = t.mock.method(dbConnectionManager, 'disconnectForConfig', async () => {
    assert.equal(await db.selectFrom('team_vaults').select('id').executeTakeFirst(), undefined);
  });
  await invoke('team-vaults:leave', { id: share.teamId, removeCopies: true });
  assert.equal(disconnect.mock.callCount(), 1);
  assert.ok(dbConnectionManager.configRevision('legacy-tunnel') > revision);
  assert.equal((await db.selectFrom('db_connections').select('ssh_host_id').executeTakeFirstOrThrow()).ssh_host_id, null);
});

test('password recovery closes affected tunnels and still rejects old folder content after re-entering the password', async (t) => {
  const { db, crypto } = setup(t);
  cryptoManager.init(db);
  t.after(() => cryptoManager.lock());
  const { recoveryKey } = await cryptoManager.initialize('test master');
  const folder = mkdtempSync(path.join(tmpdir(), 'ownshell-recovery-floor-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const password = 'folder password';
  const { meta, key } = await createMeta(folder, 'My Macs', password);
  const id = meta.teamId;
  const rev = nextFolderRevision(null);
  const deletedRev = nextFolderRevision(rev);
  const old = { kind: 'credential' as const, id: uuid(2), rev, updatedAt: T, fields: {
    title: 'Deleted credential', username: null, password: 'shared password', url: null, notes: null, tags: null,
  } };
  await db.insertInto('team_vaults').values({
    id, name: meta.name, folder_path: folder, password_encrypted: crypto.encrypt(password),
    last_synced_at: null, last_error: null, created_at: T, updated_at: T,
  }).execute();
  await addHost({ db, crypto }, 1, 'team-host', id);
  await addLegacyTunnel(db, uuid(1));
  await writeItem(folder, id, key, old);
  await invoke('team-vaults:sync', id);
  await writeItem(folder, id, key, { kind: 'credential', id: old.id, rev: deletedRev, updatedAt: T + 1, deleted: true });
  await invoke('team-vaults:sync', id);
  const state = () => db.selectFrom('team_vault_items').select(['rev', 'hash']).where('kind', '=', 'credential').executeTakeFirstOrThrow();
  assert.deepEqual({ ...await state() }, { rev: deletedRev, hash: null });
  const revision = dbConnectionManager.configRevision('legacy-tunnel');
  const disconnect = t.mock.method(dbConnectionManager, 'disconnectForConfig', async () => {
    assert.equal(await db.selectFrom('hosts').select('id').executeTakeFirst(), undefined);
  });
  cryptoManager.lock();
  assert.equal((await cryptoManager.resetWithRecoveryKey(recoveryKey, 'new test master')).success, true);
  assert.equal(disconnect.mock.callCount(), 1);
  assert.ok(dbConnectionManager.configRevision('legacy-tunnel') > revision);
  assert.deepEqual({ ...await state() }, { rev: deletedRev, hash: null });
  assert.equal((await db.selectFrom('team_vaults').select('password_encrypted').executeTakeFirstOrThrow()).password_encrypted, '');

  await writeItem(folder, id, key, old);
  await invoke('team-vaults:setPassword', { id, password });
  await invoke('team-vaults:sync', id);
  assert.equal(await db.selectFrom('vault_credentials').select('id').executeTakeFirst(), undefined);
  const republished = (await readItems(folder, id, key)).items.get(`credential:${old.id}`);
  assert.equal(republished?.deleted, true);
  assert.equal(itemRevisionNumber(republished?.rev), itemRevisionNumber(deletedRev) + 1);
  assert.deepEqual({ ...await state() }, { rev: republished?.rev, hash: null });
  assert.ok(await db.selectFrom('hosts').select('id').where('id', '=', uuid(1)).executeTakeFirst(), 'unchanged live item is re-imported');
});
