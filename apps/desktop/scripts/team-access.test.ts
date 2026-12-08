import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertTeamItemChange, teamAccessMap, touchesSharedFields } from '../electron/team-hub/access';
import { addHost, createDb, master, T, uuid } from './team-test-helpers';

const crypto = master('mac');

async function addTeam(db: ReturnType<typeof createDb>, n: number, name: string, hub: { status: string; permission: string | null } | null) {
  await db.insertInto('team_vaults').values({
    id: uuid(n), name, folder_path: hub ? '' : '/tmp/sync', password_encrypted: hub ? '' : crypto.encrypt('pw'),
    last_synced_at: null, last_error: null, created_at: T, updated_at: T,
    hub_url: hub ? 'https://hub.example' : null, hub_config_encrypted: hub ? crypto.encrypt(JSON.stringify(hub)) : null,
  }).execute();
}

test('team access: permission decides edit and delete on team server items only', async () => {
  const db = createDb();
  await addTeam(db, 100, 'Readers', { status: 'member', permission: 'read' });
  await addTeam(db, 101, 'Writers', { status: 'member', permission: 'write' });
  await addTeam(db, 102, 'Deleters', { status: 'member', permission: 'delete' });
  await addTeam(db, 103, 'Admins', { status: 'member', permission: 'admin' });
  await addTeam(db, 104, 'Pending', { status: 'pending', permission: null });
  await addTeam(db, 105, 'Removed', { status: 'removed', permission: 'admin' });
  await addTeam(db, 106, 'My Macs', null);

  const map = await teamAccessMap(db, crypto);
  assert.deepEqual(map[uuid(100)], { canEdit: false, canDelete: false, teamName: 'Readers' });
  assert.deepEqual(map[uuid(101)], { canEdit: true, canDelete: false, teamName: 'Writers' });
  assert.deepEqual(map[uuid(102)], { canEdit: true, canDelete: true, teamName: 'Deleters' });
  assert.deepEqual(map[uuid(103)], { canEdit: true, canDelete: true, teamName: 'Admins' });
  assert.deepEqual(map[uuid(104)], { canEdit: false, canDelete: false, teamName: 'Pending' });
  assert.deepEqual(map[uuid(105)], { canEdit: false, canDelete: false, teamName: 'Removed' });
  assert.equal(map[uuid(106)], undefined, 'device sync folders have no limits');

  const m = { db, crypto };
  await addHost(m, 1, 'read', uuid(100));
  await addHost(m, 2, 'write', uuid(101));
  await addHost(m, 3, 'pending', uuid(104));
  await addHost(m, 4, 'folder', uuid(106));
  await addHost(m, 5, 'personal', null);
  const check = (n: number, change: 'edit' | 'delete', update?: Record<string, unknown>) =>
    assertTeamItemChange(db, crypto, 'host', uuid(n), change, update);

  await assert.rejects(check(1, 'edit', { label: 'x' }), /team:read-only/);
  await assert.rejects(check(1, 'edit', { password_encrypted: 'x' }), /team:read-only/, 'stored secret columns count as shared');
  await assert.rejects(check(1, 'delete'), /team:read-only/);
  await check(1, 'edit', { favorite: 1, folder_id: null, sort_order: 2, host_key_fingerprint: null, label: undefined });
  await check(2, 'edit', { label: 'x' });
  await assert.rejects(check(2, 'delete'), /team:read-only/);
  await assert.rejects(check(3, 'edit', { hostname: 'x' }), /team:read-only/);
  for (const n of [4, 5]) {
    await check(n, 'edit', { label: 'x' });
    await check(n, 'delete');
  }

  assert.equal(touchesSharedFields('credential', { favorite: 1 }), false);
  assert.equal(touchesSharedFields('credential', { tags: null }), true);
  assert.equal(touchesSharedFields('snippet', { command: 'ls' }), true);
  assert.equal(touchesSharedFields('key', { label: 'k' }), true);
});
