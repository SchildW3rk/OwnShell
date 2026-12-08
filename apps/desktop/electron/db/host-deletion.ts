import type { Database } from '@ownshell/core';
import type { Transaction } from 'kysely';
import { dbConnectionManager } from '../db-explorer/connection-manager';
import { endProfileSessions } from '../ipc/database-explorer/connections';

/** Refuses user-directed deletions that would strip a surviving host's jump route. */
export async function refuseIfJumpHost(trx: Transaction<Database>, hostIds: string[]): Promise<void> {
  if (!hostIds.length) return;
  const dependent = await trx.selectFrom('hosts').select('id')
    .where('jump_host_id', 'in', hostIds).where('id', 'not in', hostIds).executeTakeFirst();
  if (dependent) throw new Error('team:jump-in-use');
}

/** Run in the deletion transaction before the foreign keys clear the host references. */
export async function prepareHostDeletion(trx: Transaction<Database>, hostIds: string[]): Promise<string[]> {
  if (hostIds.length === 0) return [];
  await trx.updateTable('hosts').set({ jump_host_missing: 1 })
    .where('jump_host_id', 'in', hostIds).where('id', 'not in', hostIds).execute();

  const removed = new Set(hostIds);
  const profiles = await trx.withRecursive('affected_hosts(id)', (db) =>
    db.selectFrom('hosts').select('id').where('id', 'in', hostIds)
      .union((eb) => eb.selectFrom('hosts')
        .innerJoin('affected_hosts', 'affected_hosts.id', 'hosts.jump_host_id').select('hosts.id'))
  ).selectFrom('db_connections')
    .select(['id', 'type', 'is_remote', 'ssh_host_id', 'remote_host_id'])
    .where((eb) => {
      const affected = eb.selectFrom('affected_hosts').select('id');
      return eb.or([eb('ssh_host_id', 'in', affected), eb('remote_host_id', 'in', affected)]);
    })
    .execute();
  for (const profile of profiles) {
    dbConnectionManager.invalidateConfig(profile.id);
    const lostSshHost = profile.ssh_host_id !== null && removed.has(profile.ssh_host_id);
    const lostRemoteHost = profile.remote_host_id !== null && removed.has(profile.remote_host_id);
    if (!lostSshHost && !lostRemoteHost) continue;
    const lostSqliteHost = lostRemoteHost && profile.type === 'sqlite' && profile.is_remote === 1;
    await trx.updateTable('db_connections').set({
      // An explicit SQLite host must not fall back to a different legacy SSH host.
      ssh_host_id: lostSshHost || lostSqliteHost ? null : profile.ssh_host_id,
      remote_host_id: lostRemoteHost ? null : profile.remote_host_id,
    }).where('id', '=', profile.id).execute();
  }
  return profiles.map(({ id }) => id);
}

/** Disconnect after commit, when reconnects can only load the new profile. */
export async function endDeletedHostSessions(profileIds: string[]): Promise<void> {
  await Promise.all(profileIds.map(endProfileSessions));
}
