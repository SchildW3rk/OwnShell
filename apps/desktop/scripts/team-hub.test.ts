import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createHub, loadCertificate } from '../../sync-hub/src/hub';
import { newSigningKey, sealItem } from '@ownshell/sync-protocol';
import { hubRequest } from '../electron/team-hub/client';
import { claimHub, activateRecoveryCode, draftRecoveryCode, hubAdmin, hubMembers, joinHub, listHubTeams, probeHub, restoreHub, syncHub } from '../electron/team-hub/team';
import { addHost, createDb, master, uuid } from './team-test-helpers';

async function startHub() {
  const dir = mkdtempSync(path.join(tmpdir(), 'ownshell-hub-'));
  const tls = loadCertificate(dir);
  const hub = createHub({ dataDir: dir, name: 'test hub', port: 0, addresses: ['127.0.0.1', 'localhost'], tls });
  await new Promise<void>((resolve) => hub.server.listen(0, '127.0.0.1', resolve));
  const url = `https://127.0.0.1:${(hub.server.address() as AddressInfo).port}`;
  const stop = () => {
    hub.server.close();
    hub.store.db.close();
    rmSync(dir, { recursive: true, force: true });
  };
  return { dir, url, fp: tls.fp, setupCode: hub.setupCode()!, store: hub.store, stop };
}

const mac = (name: string) => ({ db: createDb(), crypto: master(name) });
const hostRow = (m: ReturnType<typeof mac>, n: number) => m.db.selectFrom('hosts').selectAll().where('id', '=', uuid(n)).executeTakeFirst();

test('team server: owner, approval, read-only, write, conflict copy, removal with key rotation', async () => {
  const hub = await startHub();
  try {
    const a = mac('macA');
    const b = mac('macB');

    // Setting up needs the setup code and the right certificate.
    await assert.rejects(claimHub(a.db, a.crypto, { url: hub.url, fp: hub.fp, setupCode: 'AAAA-BBBB-CCCC-DDDD', teamName: 'Ops' }), /team:wrong-setup-code/);
    await assert.rejects(claimHub(a.db, a.crypto, { url: hub.url, fp: 'A'.repeat(43), setupCode: hub.setupCode, teamName: 'Ops' }), /team:wrong-server/);
    const { id } = await claimHub(a.db, a.crypto, { url: hub.url, fp: hub.fp, setupCode: hub.setupCode.toLowerCase(), teamName: 'Ops', deviceName: 'Mac A' });
    await assert.rejects(claimHub(b.db, b.crypto, { url: hub.url, fp: hub.fp, setupCode: hub.setupCode, teamName: 'Mine' }), /team:claimed/);

    const invite = (await hubMembers(a.db, a.crypto, id)).invite;
    assert.match(invite, /&alt=localhost$/, 'the invite carries the other addresses of the server');
    // Away from the office: the first address does not answer, the second one (e.g. VPN) does.
    const away = invite.replace('127.0.0.1', '192.0.2.1');
    assert.equal((await probeHub(away)).url, hub.url.replace('127.0.0.1', 'localhost'));
    const probe = await probeHub(invite);
    assert.equal(probe.info.claimed, true);
    assert.equal(probe.info.teamName, 'Ops');

    await addHost(a, 1, 'web', id);
    await addHost(a, 2, 'db', id);
    await addHost(a, 3, 'private', null);
    assert.equal((await syncHub(a.db, a.crypto, id)).sent, 2);

    // Joining: pending until the admin approves; both sides show the same code.
    const joined = await joinHub(b.db, b.crypto, { url: probe.url, fp: probe.fp, deviceName: 'Mac B' });
    assert.equal((await syncHub(b.db, b.crypto, id)).status, 'pending');
    const { requests } = await hubMembers(a.db, a.crypto, id);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].code, joined.code);
    const bDevice = requests[0].device;
    await assert.rejects(hubAdmin(a.db, a.crypto, id, { type: 'approve', device: bDevice, permission: 'read', code: 'AAAA-BBBB' }), /team:code-changed/);
    await hubAdmin(a.db, a.crypto, id, { type: 'approve', device: bDevice, permission: 'read', code: joined.code });

    const first = await syncHub(b.db, b.crypto, id);
    assert.equal(first.status, 'member');
    assert.equal(first.received, 2);
    assert.equal((await hostRow(b, 3)), undefined, 'personal host stays private');
    assert.equal(b.crypto.decrypt((await hostRow(b, 1))!.password_encrypted as string), 's3cret');

    // Read-only: a local edit is undone, not sent.
    await b.db.updateTable('hosts').set({ port: 2222, updated_at: Date.now() }).where('id', '=', uuid(1)).execute();
    const readOnly = await syncHub(b.db, b.crypto, id);
    assert.deepEqual(readOnly.issues.map((i) => i.reason), ['read-only']);
    assert.equal((await hostRow(b, 1))!.port, 22);

    // Raised to write: edits reach the owner.
    await hubAdmin(a.db, a.crypto, id, { type: 'permission', device: bDevice, permission: 'write' });
    await syncHub(b.db, b.crypto, id);
    await b.db.updateTable('hosts').set({ port: 2222, updated_at: Date.now() }).where('id', '=', uuid(1)).execute();
    assert.equal((await syncHub(b.db, b.crypto, id)).sent, 1);
    assert.equal((await syncHub(a.db, a.crypto, id)).received, 1);
    assert.equal((await hostRow(a, 1))!.port, 2222);

    // Both edit: the second one gets the first one's version plus a personal copy of its own.
    await a.db.updateTable('hosts').set({ label: 'web (A)', updated_at: Date.now() }).where('id', '=', uuid(2)).execute();
    await b.db.updateTable('hosts').set({ label: 'web (B)', updated_at: Date.now() + 60_000 }).where('id', '=', uuid(2)).execute();
    await syncHub(a.db, a.crypto, id);
    const conflict = await syncHub(b.db, b.crypto, id);
    assert.deepEqual(conflict.issues.map((i) => i.reason), ['conflict-copy']);
    assert.equal((await hostRow(b, 2))!.label, 'web (A)');
    const copy = await b.db.selectFrom('hosts').select(['label', 'team_vault_id']).where('label', '=', 'web (B)').executeTakeFirst();
    assert.deepEqual({ ...copy }, { label: 'web (B)', team_vault_id: null });

    // Write without delete: a deletion is undone.
    await b.db.deleteFrom('hosts').where('id', '=', uuid(1)).execute();
    const undo = await syncHub(b.db, b.crypto, id);
    assert.deepEqual(undo.issues.map((i) => i.reason), ['read-only']);
    assert.ok(await hostRow(b, 1));

    // The server only ever sees ciphertext.
    const raw = readFileSync(path.join(hub.dir, 'hub.db')).toString('latin1') + readFileSync(path.join(hub.dir, 'hub.db-wal')).toString('latin1');
    for (const secret of ['web.example', 's3cret', 'web (A)']) assert.ok(!raw.includes(secret), `${secret} stored in plain text`);

    // A tampered item is rejected by the clients, not applied.
    const tampered = hub.store.db.prepare("SELECT kind, id, body FROM items WHERE kind = 'host' LIMIT 1").get() as { kind: string; id: string; body: string };
    const body = JSON.parse(tampered.body);
    hub.store.db.prepare('UPDATE items SET body = ? WHERE kind = ? AND id = ?').run(JSON.stringify({ ...body, sig: body.sig.replace(/^./, (c: string) => (c === 'A' ? 'B' : 'A')) }), tampered.kind, tampered.id);
    assert.deepEqual((await syncHub(a.db, a.crypto, id)).issues.map((i) => i.reason), ['invalid-file']);
    hub.store.db.prepare('UPDATE items SET body = ? WHERE kind = ? AND id = ?').run(tampered.body, tampered.kind, tampered.id);

    // A server that merely claims "not a member" cannot make a Mac delete anything.
    const policyRow = hub.store.db.prepare("SELECT value FROM meta WHERE key = 'policy'").get() as { value: string };
    const forged = JSON.parse(policyRow.value);
    forged.policy.members = forged.policy.members.filter((m: { device: string }) => m.device !== bDevice);
    hub.store.db.prepare("UPDATE meta SET value = ? WHERE key = 'policy'").run(JSON.stringify(forged));
    await assert.rejects(syncHub(b.db, b.crypto, id), /team:(not-member|bad-policy)/);
    assert.ok(await hostRow(b, 1), 'nothing deleted on an unsigned removal');
    hub.store.db.prepare("UPDATE meta SET value = ? WHERE key = 'policy'").run(policyRow.value);

    // An edit B never got to send survives B's removal as a personal item.
    await b.db.updateTable('hosts').set({ label: 'B offline edit', updated_at: Date.now() }).where('id', '=', uuid(2)).execute();

    // Removal: new team key, every item re-signed by the owner; the removed Mac loses access.
    await hubAdmin(a.db, a.crypto, id, { type: 'remove', device: bDevice });
    const removed = await syncHub(b.db, b.crypto, id);
    assert.equal(removed.status, 'removed');
    assert.equal((await b.db.selectFrom('hosts').select('id').where('team_vault_id', '=', id).execute()).length, 0);
    assert.ok(await b.db.selectFrom('hosts').select('id').where('label', '=', 'web (B)').executeTakeFirst(), 'personal copy kept');
    assert.deepEqual({ ...(await b.db.selectFrom('hosts').select(['label', 'team_vault_id']).where('id', '=', uuid(2)).executeTakeFirst()) }, { label: 'B offline edit', team_vault_id: null });
    const after = await syncHub(a.db, a.crypto, id);
    assert.deepEqual(after.issues, []);
    assert.equal((await hostRow(a, 1))!.port, 2222);
    const epoch = JSON.parse((hub.store.db.prepare("SELECT value FROM meta WHERE key = 'policy'").get() as { value: string }).value).policy.epoch;
    assert.equal(epoch, 2, 'only the removal rotated the team key');
  } finally {
    hub.stop();
  }
});

test('team server: second admin, recovery code after losing every admin Mac', async () => {
  const hub = await startHub();
  try {
    const a = mac('macA');
    const b = mac('macB');
    const c = mac('macC');
    const { id } = await claimHub(a.db, a.crypto, { url: hub.url, fp: hub.fp, setupCode: hub.setupCode, teamName: 'Ops', deviceName: 'Mac A' });
    await addHost(a, 1, 'web', id);
    await syncHub(a.db, a.crypto, id);
    assert.equal((await listHubTeams(a.db, a.crypto))[0].hasRecovery, false);

    // B becomes a second admin and can approve others itself.
    await joinHub(b.db, b.crypto, { url: hub.url, fp: hub.fp, deviceName: 'Mac B' });
    const bRequest = (await hubMembers(a.db, a.crypto, id)).requests[0];
    const bDevice = bRequest.device;
    await hubAdmin(a.db, a.crypto, id, { type: 'approve', device: bDevice, permission: 'admin', code: bRequest.code });
    await syncHub(b.db, b.crypto, id);
    assert.equal((await hubMembers(b.db, b.crypto, id)).isAdmin, true);
    const d = mac('macD');
    await joinHub(d.db, d.crypto, { url: hub.url, fp: hub.fp, deviceName: 'Mac D' });
    const dRequest = (await hubMembers(b.db, b.crypto, id)).requests[0];
    const dDevice = dRequest.device;
    await hubAdmin(b.db, b.crypto, id, { type: 'approve', device: dDevice, permission: 'read', code: dRequest.code });
    assert.equal((await syncHub(d.db, d.crypto, id)).received, 1);

    // A lowers B again: B loses the admin role.
    await hubAdmin(a.db, a.crypto, id, { type: 'permission', device: bDevice, permission: 'write' });
    await syncHub(b.db, b.crypto, id);
    assert.equal((await hubMembers(b.db, b.crypto, id)).isAdmin, false);
    await assert.rejects(hubAdmin(b.db, b.crypto, id, { type: 'remove', device: dDevice }), /team:forbidden/);

    // Recovery code: shown once, not listed as a member.
    const { code } = await draftRecoveryCode(a.db, a.crypto, id);
    assert.equal((await hubMembers(a.db, a.crypto, id)).hasRecovery, false, 'a draft changes nothing');
    await activateRecoveryCode(a.db, a.crypto, id, code);
    const members = await hubMembers(a.db, a.crypto, id);
    assert.equal(members.hasRecovery, true);
    assert.deepEqual(members.members.map((m) => m.name).sort(), ['Mac A', 'Mac B', 'Mac D']);

    // Mac A is gone. A new Mac takes over with the code; a wrong code gets nowhere.
    await assert.rejects(restoreHub(c.db, c.crypto, { url: hub.url, fp: hub.fp, code: 'AAAA-BBBB-CCCC-DDDD-EEEE-FFFF-GGGG-HHHH' }), /team:wrong-recovery-code/);
    await restoreHub(c.db, c.crypto, { url: hub.url, fp: hub.fp, code: code.toLowerCase(), deviceName: 'Mac C' });
    assert.equal((await syncHub(c.db, c.crypto, id)).received, 1);
    const aDevice = (await hubMembers(c.db, c.crypto, id)).members.find((m) => m.name === 'Mac A')!.device;
    await hubAdmin(c.db, c.crypto, id, { type: 'remove', device: aDevice });
    assert.equal((await syncHub(a.db, a.crypto, id)).status, 'removed');
    assert.equal((await syncHub(d.db, d.crypto, id)).status, 'member');
    assert.equal((await listHubTeams(a.db, a.crypto))[0].isAdmin, false, 'a removed Mac drops the root key');

    // A new code replaces the old one, which then stops working.
    const second = await draftRecoveryCode(c.db, c.crypto, id);
    await activateRecoveryCode(c.db, c.crypto, id, second.code);
    assert.notEqual(second.code, code);
    const e = mac('macE');
    await assert.rejects(restoreHub(e.db, e.crypto, { url: hub.url, fp: hub.fp, code }), /team:wrong-recovery-code/);
    await syncHub(b.db, b.crypto, id);
    assert.equal((await hostRow(b, 1))?.label, 'web', 'members keep working after the new key');

    // A damaged item on the server stops a key change instead of being re-signed as a deletion.
    const row = hub.store.db.prepare('SELECT kind, id, body FROM items LIMIT 1').get() as { kind: string; id: string; body: string };
    const damaged = JSON.parse(row.body);
    damaged.sig = damaged.sig.slice(0, -4) + 'AAAA';
    hub.store.db.prepare('UPDATE items SET body = ? WHERE kind = ? AND id = ?').run(JSON.stringify(damaged), row.kind, row.id);
    await assert.rejects(hubAdmin(c.db, c.crypto, id, { type: 'remove', device: dDevice }), /team:bad-item/);
    assert.equal((await syncHub(d.db, d.crypto, id)).status, 'member', 'nothing changed');
  } finally {
    hub.stop();
  }
});

test('team server: hub refuses writes it should not accept', async () => {
  const hub = await startHub();
  try {
    const a = mac('macA');
    const { id } = await claimHub(a.db, a.crypto, { url: hub.url, fp: hub.fp, setupCode: hub.setupCode, teamName: 'Ops' });
    await addHost(a, 1, 'web', id);
    await syncHub(a.db, a.crypto, id);
    const row = await a.db.selectFrom('team_vaults').select('hub_config_encrypted').executeTakeFirstOrThrow();
    const cfg = JSON.parse(a.crypto.decrypt(row.hub_config_encrypted!));
    const ep = { url: cfg.url, cert: cfg.cert, fp: cfg.fp };
    const auth = { device: cfg.device, sign: cfg.sign };
    const put = (parent: string | null, epoch: number) =>
      hubRequest(ep, 'PUT', '/v1/items', { body: sealItem(Buffer.alloc(32), { id: cfg.device, sign: cfg.sign }, { org: id, kind: 'host', id: uuid(1), parent, epoch }, { x: 1 }), auth });

    await assert.rejects(put(null, 1), /team:conflict/, 'stale parent');
    await assert.rejects(put('1', 5), /team:forbidden/, 'wrong epoch');
    await assert.rejects(hubRequest(ep, 'GET', '/v1/sync', { auth: { device: cfg.device, sign: newSigningKey() } }), /team:unknown-device/);
    await assert.rejects(hubRequest(ep, 'GET', '/v1/sync'), /team:clock/, 'unsigned request');
    await assert.rejects(hubRequest({ ...ep, fp: 'A'.repeat(43) }, 'GET', '/v1/info'), /team:wrong-server/);

    // Join requests: few per address, so one machine cannot fill the queue.
    const ask = () => { const k = newSigningKey(); return hubRequest(ep, 'POST', '/v1/join', { body: { device: randomUUID(), name: 'x', sign: k.pub, box: k.pub } }); };
    for (let i = 0; i < 3; i += 1) await ask();
    await assert.rejects(ask(), /team:too-many-requests/);
  } finally {
    hub.stop();
  }
});
