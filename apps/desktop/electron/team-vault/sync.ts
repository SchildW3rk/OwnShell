/**
 * Two-way sync between local team rows and a team folder.
 *
 * State per item (team_vault_items) = file revision and HMAC of the shared fields after the
 * last sync. With it every case has one rule:
 *   local edit only -> write file        remote edit only -> apply locally
 *   both edited     -> folder: newer updatedAt wins; team server: theirs is applied and yours
 *                      is kept as a personal copy (clocks differ, nothing is lost silently)
 *   deleted here, unchanged there -> tombstone file;  edited there -> restored, reported
 *   tombstone there, unchanged here -> delete here;  edited here -> kept and rewritten, reported
 * Remote data never touches rows of another team or personal rows (id + team_vault_id match).
 * Without write or delete permission (team server) local changes are undone instead of sent.
 */
import { randomUUID } from 'crypto';
import type { Kysely, Transaction } from 'kysely';
import type { Database, TeamItemKind, TeamVaultItemsTable } from '@ownshell/core';
import {
  TEAM_KINDS,
  UUID_RE,
  fieldsHash,
  readItems,
  writeItem,
  type RemoteItems,
  type TeamFields,
  type TeamPayload,
} from './format';

export interface MasterCrypto {
  isUnlocked(): boolean;
  encrypt(plaintext: string): string;
  decrypt(ciphertext: string): string;
}

export type TeamIssueReason =
  | 'remote-won' // both changed, the other member's newer edit replaced yours
  | 'local-won' // both changed, your newer edit replaced theirs
  | 'restored' // deleted here but edited by someone else: restored
  | 'kept' // deleted by someone else but edited here: kept
  | 'id-taken' // a shared item has the id of one of your personal items
  | 'personal-key' // shared host uses a key that is not shared with this team
  | 'missing-ref' // shared host references a key or jump host that is not in the folder
  | 'invalid-file' // unreadable, damaged or foreign file in the team folder
  | 'conflict-copy' // both changed (team server): theirs applied, yours kept as a personal copy
  | 'read-only'; // no permission for this change: undone, or kept as a personal item

export interface TeamIssue {
  reason: TeamIssueReason;
  kind?: TeamItemKind;
  id?: string;
  label?: string;
  file?: string;
}

export interface SyncResult {
  received: number;
  sent: number;
  deleted: number;
  ignoredFiles: number;
  issues: TeamIssue[];
  conflicts: number; // writes the team server refused because someone else was first
}

interface Team {
  id: string;
  folder: string;
}

/** Where shared items come from and go to: a team folder or a team server. */
export interface SyncTarget {
  teamId: string;
  remote: RemoteItems;
  hashKey: Buffer; // HMAC key for the local change detection hashes
  conflicts: 'newer-wins' | 'keep-copy';
  canWrite: boolean;
  canDelete: boolean;
  /** Returns the new revision, 'conflict' (someone else was first) or 'forbidden'. */
  write(payload: TeamPayload, parent: string | null): Promise<string | 'conflict' | 'forbidden'>;
}

type Trx = Transaction<Database> | Kysely<Database>;
const TABLE = { host: 'hosts', key: 'keys', snippet: 'snippets', credential: 'vault_credentials' } as const;
type AnyRow = Record<string, unknown> & { id: string; updated_at: number; team_vault_id?: string | null };

function rowLabel(kind: TeamItemKind, row: AnyRow | TeamFields[TeamItemKind] | undefined): string | undefined {
  if (!row) return undefined;
  const r = row as Record<string, unknown>;
  return String((kind === 'credential' ? r.title : r.label) ?? '') || undefined;
}

async function teamRows(db: Trx, team: string, kind: TeamItemKind): Promise<Map<string, AnyRow>> {
  const rows = (await db
    .selectFrom(TABLE[kind] as 'hosts')
    .selectAll()
    .where('team_vault_id', '=', team)
    .execute()) as unknown as AnyRow[];
  return new Map(rows.map((row) => [row.id, row]));
}

/** Shared fields of a local row, or an issue when it cannot be shared as it is. */
function localFields(
  crypto: MasterCrypto,
  kind: TeamItemKind,
  row: AnyRow,
  teamKeys: Set<string>,
  teamHosts: Set<string>
): TeamFields[TeamItemKind] | TeamIssueReason {
  const dec = (value: unknown) => (typeof value === 'string' && value !== '' ? crypto.decrypt(value) : null);
  switch (kind) {
    case 'key':
      return {
        label: row.label as string,
        type: row.type as 'rsa' | 'ed25519',
        public_key: row.public_key as string,
        private_key: dec(row.private_key_encrypted) ?? '',
        passphrase: dec(row.passphrase_encrypted),
      };
    case 'host': {
      const keyId = (row.key_id as string | null) ?? null;
      if (keyId && !teamKeys.has(keyId)) return 'personal-key';
      const jump = (row.jump_host_id as string | null) ?? null;
      return {
        label: row.label as string,
        hostname: row.hostname as string,
        port: row.port as number,
        username: row.username as string,
        auth_type: row.auth_type as 'password' | 'key',
        password: dec(row.password_encrypted),
        key_id: keyId,
        // A personal jump host stays personal: the others connect directly.
        jump_host_id: jump && teamHosts.has(jump) ? jump : null,
        connection_type: (row.connection_type as 'ssh' | 'sftp_only') ?? 'ssh',
        persistent_session: row.persistent_session === 1 ? 1 : 0,
      };
    }
    case 'snippet':
      return {
        label: row.label as string,
        command: row.command as string,
        category: (row.category as string | null) ?? null,
      };
    case 'credential':
      return {
        title: row.title as string,
        username: (row.username as string | null) ?? null,
        password: dec(row.password_encrypted) ?? '',
        url: (row.url as string | null) ?? null,
        notes: (row.notes as string | null) ?? null,
        tags: (row.tags as string | null) ?? null,
      };
  }
}

/** Column values for a row from shared fields; secrets re-encrypted with this Mac's master key. */
function rowValues(crypto: MasterCrypto, kind: TeamItemKind, fields: TeamFields[TeamItemKind]): Record<string, unknown> {
  const enc = (value: string | null) => (value === null ? null : crypto.encrypt(value));
  switch (kind) {
    case 'key': {
      const f = fields as TeamFields['key'];
      return {
        label: f.label,
        type: f.type,
        public_key: f.public_key,
        private_key_encrypted: crypto.encrypt(f.private_key),
        passphrase_encrypted: enc(f.passphrase),
      };
    }
    case 'host': {
      const f = fields as TeamFields['host'];
      return {
        label: f.label,
        hostname: f.hostname,
        port: f.port,
        username: f.username,
        auth_type: f.auth_type,
        password_encrypted: enc(f.password),
        key_id: f.key_id,
        jump_host_id: f.jump_host_id,
        connection_type: f.connection_type,
        persistent_session: f.persistent_session,
      };
    }
    case 'snippet': {
      const f = fields as TeamFields['snippet'];
      return { label: f.label, command: f.command, category: f.category };
    }
    case 'credential': {
      const f = fields as TeamFields['credential'];
      return {
        title: f.title,
        username: f.username,
        password_encrypted: crypto.encrypt(f.password),
        url: f.url,
        notes: f.notes,
        tags: f.tags,
      };
    }
  }
}

let teamLock: Promise<unknown> = Promise.resolve();

/**
 * Runs `fn` after every earlier team operation finished, including a sync's file writes.
 * Sync, leave, share, backup restore and master password reset all take it, so none of
 * them can interleave with files still being published.
 */
export function withTeamLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = teamLock.then(fn, fn);
  teamLock = run.catch(() => undefined);
  return run;
}

const running = new Map<string, Promise<SyncResult>>();

/** One sync per team at a time; a second call gets the running one. */
export function syncTeamVault(db: Kysely<Database>, crypto: MasterCrypto, team: Team, key: Buffer): Promise<SyncResult> {
  const current = running.get(team.id);
  if (current) return current;
  const run = withTeamLock(async () => {
    if (!crypto.isUnlocked()) throw new Error('team:locked');
    // Read and validate the whole folder before touching anything locally.
    const remote = await readItems(team.folder, team.id, key);
    return syncItems(db, crypto, {
      teamId: team.id,
      remote,
      hashKey: key,
      conflicts: 'newer-wins',
      canWrite: true,
      canDelete: true,
      write: async (payload) => {
        await writeItem(team.folder, team.id, key, payload);
        return payload.rev;
      },
    });
  }).finally(() => running.delete(team.id));
  running.set(team.id, run);
  return run;
}

/**
 * Turns shared rows with changes that never reached the others (new or edited since the last
 * sync) into personal rows, so losing access does not lose your own work.
 */
export async function keepUnsentAsPersonal(db: Trx, crypto: MasterCrypto, teamId: string, hashKey: Buffer): Promise<void> {
  const states = new Map(
    (await db.selectFrom('team_vault_items').selectAll().where('team_vault_id', '=', teamId).execute()).map((s) => [`${s.kind}:${s.item_id}`, s.hash])
  );
  const teamKeys = new Set((await teamRows(db, teamId, 'key')).keys());
  const teamHosts = new Set((await teamRows(db, teamId, 'host')).keys());
  for (const kind of TEAM_KINDS) {
    for (const row of (await teamRows(db, teamId, kind)).values()) {
      const fields = localFields(crypto, kind, row, teamKeys, teamHosts);
      const hash = typeof fields === 'string' ? null : fieldsHash(hashKey, kind, fields);
      if (hash !== null && states.get(`${kind}:${row.id}`) === hash) continue;
      await db.updateTable(TABLE[kind] as 'hosts').set({ team_vault_id: null }).where('id', '=', row.id).execute();
    }
  }
}

/** Deletes every shared row of a team (keys still used by personal hosts become personal). */
export async function deleteTeamRows(db: Trx, teamId: string): Promise<void> {
  for (const table of ['hosts', 'snippets', 'vault_credentials'] as const) {
    await db.deleteFrom(table as 'hosts').where('team_vault_id', '=', teamId).execute();
  }
  await removeTeamKeys(db, teamId);
}

/**
 * Removes shared keys of a team, except keys still used by hosts outside it: those become
 * personal copies, so ON DELETE SET NULL never silently breaks a personal host.
 */
export async function removeTeamKeys(db: Trx, teamId: string, keyId?: string): Promise<number> {
  let detach = db.updateTable('keys').set({ team_vault_id: null }).where('team_vault_id', '=', teamId)
    .where('id', 'in', db.selectFrom('hosts').select('key_id').where('key_id', 'is not', null).where((eb) => eb.or([eb('team_vault_id', 'is', null), eb('team_vault_id', '!=', teamId)])) as never);
  let remove = db.deleteFrom('keys').where('team_vault_id', '=', teamId);
  if (keyId) {
    detach = detach.where('id', '=', keyId);
    remove = remove.where('id', '=', keyId);
  }
  await detach.execute();
  const deleted = await remove.executeTakeFirst();
  return Number(deleted.numDeletedRows ?? 0);
}

/** Two-way sync of one team's rows with `target`. Call inside withTeamLock. */
export async function syncItems(db: Kysely<Database>, crypto: MasterCrypto, target: SyncTarget): Promise<SyncResult> {
  if (!crypto.isUnlocked()) throw new Error('team:locked');
  const { remote, hashKey: key } = target;
  const team = { id: target.teamId };
  const keepCopy = target.conflicts === 'keep-copy';
  const result: SyncResult = {
    received: 0,
    sent: 0,
    deleted: 0,
    ignoredFiles: remote.ignored,
    issues: remote.invalid.map((file) => ({ reason: 'invalid-file' as const, file })),
    conflicts: 0,
  };
  const writes: Array<{ payload: TeamPayload; hash: string | null; parent: string | null }> = [];
  // Team server: an item that failed verification exists there; leave it alone until it is fixed.
  const unverified = new Set(keepCopy ? remote.invalid.map((name) => /[0-9a-f-]{36}/.exec(name)?.[0]) : []);

  await db.transaction().execute(async (trx) => {
    if (!crypto.isUnlocked()) throw new Error('team:locked');
    const states = new Map(
      (await trx.selectFrom('team_vault_items').selectAll().where('team_vault_id', '=', team.id).execute()).map(
        (state) => [`${state.kind}:${state.item_id}`, state]
      )
    );
    const setState = async (kind: TeamItemKind, itemId: string, rev: string, hash: string | null) => {
      await trx
        .insertInto('team_vault_items')
        .values({ team_vault_id: team.id, kind, item_id: itemId, rev, hash })
        .onConflict((oc) => oc.columns(['team_vault_id', 'kind', 'item_id']).doUpdateSet({ rev, hash }))
        .execute();
    };

    // Keys first, hosts last: hosts reference keys and other hosts.
    for (const kind of TEAM_KINDS) {
      const local = await teamRows(trx, team.id, kind);
      const teamKeys = new Set((await teamRows(trx, team.id, 'key')).keys());
      const teamHosts = new Set(kind === 'host' ? local.keys() : []);
      const ids = new Set<string>();
      for (const k of [...states.keys(), ...remote.items.keys()]) if (k.startsWith(`${kind}:`)) ids.add(k.slice(kind.length + 1));
      for (const itemId of local.keys()) ids.add(itemId);

      // Host jump references are resolved after all hosts exist.
      const pendingJumps: Array<{ id: string; jump: string }> = [];

      const apply = async (payload: TeamPayload, exists: boolean): Promise<boolean> => {
        const values = rowValues(crypto, kind, payload.fields!);
        if (kind === 'host') {
          // A sync tool may deliver a host before its key or jump host: wait for them
          // instead of storing (and later publishing) the host without the reference.
          const jump = values.jump_host_id as string | null;
          const jumpComing = !!jump && (teamHosts.has(jump) || (remote.items.has(`host:${jump}`) && !remote.items.get(`host:${jump}`)!.deleted));
          if ((values.key_id && !teamKeys.has(values.key_id as string)) || (jump && !jumpComing)) {
            result.issues.push({ reason: 'missing-ref', kind, id: payload.id, label: rowLabel(kind, payload.fields) });
            return false;
          }
          values.jump_host_id = null;
          if (jump) pendingJumps.push({ id: payload.id, jump });
        }
        if (exists) {
          await trx
            .updateTable(TABLE[kind] as 'hosts')
            .set({ ...values, updated_at: payload.updatedAt } as never)
            .where('id', '=', payload.id)
            .where('team_vault_id', '=', team.id)
            .execute();
        } else {
          const taken = await trx.selectFrom(TABLE[kind] as 'hosts').select('id').where('id', '=', payload.id).executeTakeFirst();
          if (taken) {
            result.issues.push({ reason: 'id-taken', kind, id: payload.id, label: rowLabel(kind, payload.fields) });
            return false;
          }
          const now = payload.updatedAt;
          const extra: Record<string, unknown> =
            kind === 'host'
              ? { favorite: 0, folder_id: null, sort_order: 0 }
              : kind === 'credential'
                ? { favorite: 0, last_used_at: null }
                : {};
          await trx
            .insertInto(TABLE[kind] as 'hosts')
            .values({ id: payload.id, ...values, ...extra, team_vault_id: team.id, created_at: now, updated_at: now } as never)
            .execute();
        }
        result.received += 1;
        return true;
      };

      const remove = async (itemId: string) => {
        if (kind === 'key') await removeTeamKeys(trx, team.id, itemId);
        else await trx.deleteFrom(TABLE[kind] as 'hosts').where('id', '=', itemId).where('team_vault_id', '=', team.id).execute();
        result.deleted += 1;
      };

      const hashOf = (row: AnyRow) => {
        const fields = localFields(crypto, kind, row, teamKeys, teamHosts);
        return typeof fields === 'string' ? fields : { fields, hash: fieldsHash(key, kind, fields) };
      };

      const queueWrite = (row: AnyRow, rowHash: { fields: TeamFields[TeamItemKind]; hash: string }, parent: string | null) => {
        writes.push({ payload: { kind, id: row.id, rev: randomUUID(), updatedAt: row.updated_at, fields: rowHash.fields }, hash: rowHash.hash, parent });
      };

      /** Your version of a row as a new personal item, so a refused or lost change survives. */
      const keepPersonalCopy = async (row: AnyRow) => {
        const now = Date.now();
        await trx
          .insertInto(TABLE[kind] as 'hosts')
          .values({ ...row, id: randomUUID(), team_vault_id: null, created_at: now, updated_at: now } as never)
          .execute();
      };

      for (const itemId of ids) {
        if (!UUID_RE.test(itemId) || unverified.has(itemId)) continue; // only uuid ids can be shared
        const state = states.get(`${kind}:${itemId}`) as TeamVaultItemsTable | undefined;
        const row = local.get(itemId);
        const file = remote.items.get(`${kind}:${itemId}`);
        const rowHash = row ? hashOf(row) : undefined;
        if (typeof rowHash === 'string') {
          result.issues.push({ reason: rowHash, kind, id: itemId, label: rowLabel(kind, row) });
          continue;
        }
        const label = rowLabel(kind, row) ?? rowLabel(kind, file?.fields);
        const localChanged = row && (!state || rowHash!.hash !== state.hash);
        const remoteChanged = file && (!state || file.rev !== state.rev);

        if (row && !file) {
          // New here, or the file vanished (never treated as a deletion).
          if (target.canWrite) queueWrite(row, rowHash!, null);
          else {
            await trx.updateTable(TABLE[kind] as 'hosts').set({ team_vault_id: null }).where('id', '=', itemId).where('team_vault_id', '=', team.id).execute();
            result.issues.push({ reason: 'read-only', kind, id: itemId, label });
          }
        } else if (!row && file && !state) {
          if (file.deleted) await setState(kind, itemId, file.rev, null);
          else if (await apply(file, false)) await setState(kind, itemId, file.rev, null); // hash fixed below
        } else if (!row && file && state) {
          if (state.hash === null && !remoteChanged) continue; // known tombstone
          if (!remoteChanged && !target.canDelete) {
            // Not allowed to delete for everyone: bring it back.
            if (await apply(file, false)) {
              result.issues.push({ reason: 'read-only', kind, id: itemId, label });
              await setState(kind, itemId, file.rev, null);
            }
          } else if (!remoteChanged) {
            // Deleted (or unshared) here: tell the others.
            writes.push({ payload: { kind, id: itemId, rev: randomUUID(), updatedAt: Date.now(), deleted: true }, hash: null, parent: file.rev });
          } else if (file.deleted) {
            await setState(kind, itemId, file.rev, null);
          } else if (await apply(file, false)) {
            if (state.hash !== null) result.issues.push({ reason: 'restored', kind, id: itemId, label });
            await setState(kind, itemId, file.rev, null);
          }
        } else if (!row && !file && state) {
          await trx.deleteFrom('team_vault_items').where('team_vault_id', '=', team.id).where('kind', '=', kind).where('item_id', '=', itemId).execute();
        } else if (row && file) {
          if (!localChanged && !remoteChanged) continue;
          if (localChanged && !remoteChanged && !target.canWrite) {
            // Read-only: undo the local edit.
            result.issues.push({ reason: 'read-only', kind, id: itemId, label });
            if (file.deleted) {
              await remove(itemId);
              await setState(kind, itemId, file.rev, null);
            } else if (await apply(file, true)) await setState(kind, itemId, file.rev, null);
          } else if (localChanged && !remoteChanged) queueWrite(row, rowHash!, file.rev);
          else if (!localChanged && remoteChanged) {
            if (file.deleted) {
              await remove(itemId);
              await setState(kind, itemId, file.rev, null);
            } else if (await apply(file, true)) {
              await setState(kind, itemId, file.rev, null);
            }
          } else if (file.deleted && target.canWrite) {
            result.issues.push({ reason: 'kept', kind, id: itemId, label });
            queueWrite(row, rowHash!, file.rev);
          } else if (file.deleted) {
            await keepPersonalCopy(row);
            await remove(itemId);
            await setState(kind, itemId, file.rev, null);
            result.issues.push({ reason: 'conflict-copy', kind, id: itemId, label });
          } else if (keepCopy) {
            if (await apply(file, true)) {
              await keepPersonalCopy(row);
              await setState(kind, itemId, file.rev, null);
              result.issues.push({ reason: 'conflict-copy', kind, id: itemId, label });
            }
          } else if (row.updated_at > file.updatedAt) {
            if (state) result.issues.push({ reason: 'local-won', kind, id: itemId, label });
            queueWrite(row, rowHash!, file.rev);
          } else {
            if (state) result.issues.push({ reason: 'remote-won', kind, id: itemId, label });
            if (await apply(file, true)) await setState(kind, itemId, file.rev, null);
          }
        }
      }

      for (const { id: hostId, jump } of pendingJumps) {
        const target = await trx.selectFrom('hosts').select('id').where('id', '=', jump).where('team_vault_id', '=', team.id).executeTakeFirst();
        if (target && jump !== hostId) {
          await trx.updateTable('hosts').set({ jump_host_id: jump }).where('id', '=', hostId).where('team_vault_id', '=', team.id).execute();
        } else {
          // Jump host did not make it in (e.g. its id is taken): retry this host next time.
          result.issues.push({ reason: 'missing-ref', kind: 'host', id: hostId });
          await setState('host', hostId, 'pending', null);
        }
      }

      // Hash of what is stored now, so applied items do not count as local edits next time.
      const after = await teamRows(trx, team.id, kind);
      const hostsAfter = new Set(kind === 'host' ? after.keys() : []);
      const keysAfter = new Set((await teamRows(trx, team.id, 'key')).keys());
      for (const [itemId, state] of (await trx
        .selectFrom('team_vault_items')
        .selectAll()
        .where('team_vault_id', '=', team.id)
        .where('kind', '=', kind)
        .where('hash', 'is', null)
        .execute()).map((s) => [s.item_id, s] as const)) {
        const row = after.get(itemId);
        if (!row) continue;
        const fields = localFields(crypto, kind, row, keysAfter, hostsAfter);
        if (typeof fields !== 'string') await setState(kind, itemId, state.rev, fieldsHash(key, kind, fields));
      }
    }
  });

  // Written after the local transaction; state only advances for accepted writes.
  for (const { payload, hash, parent } of writes) {
    let rev: string;
    try {
      rev = await target.write(payload, parent);
    } catch (error) {
      if (keepCopy) throw error; // team server unreachable: report the sync as failed
      result.issues.push({ reason: 'invalid-file', kind: payload.kind, id: payload.id, file: `${payload.kind}-${payload.id}.json` });
      continue;
    }
    if (rev === 'conflict') {
      result.conflicts += 1; // the next sync sees both changes
      continue;
    }
    if (rev === 'forbidden') {
      result.issues.push({ reason: 'read-only', kind: payload.kind, id: payload.id });
      continue;
    }
    await db
      .insertInto('team_vault_items')
      .values({ team_vault_id: team.id, kind: payload.kind, item_id: payload.id, rev, hash })
      .onConflict((oc) => oc.columns(['team_vault_id', 'kind', 'item_id']).doUpdateSet({ rev, hash }))
      .execute();
    result.sent += 1;
  }
  return result;
}
