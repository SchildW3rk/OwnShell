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
import { sql, type Kysely, type Transaction } from 'kysely';
import { HostQueries, type Database, type HostUpdate, type TeamItemKind, type TeamVaultItemsTable } from '@ownshell/core';
import { itemRevisionNumber } from '@ownshell/sync-protocol';
import { endDeletedHostSessions, prepareHostDeletion, refuseIfJumpHost } from '../db/host-deletion';
import {
  TEAM_KINDS,
  UUID_RE,
  fieldsHash,
  isStaleFolderRevision,
  nextFolderRevision,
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

/** Restore keeps the accepted hash and revision, while deferring local changes to reconciliation. */
export const RESTORED_TEAM_HASH = 'restore';

export async function markTeamItemsRestored(db: Transaction<Database>): Promise<void> {
  await db.updateTable('team_vault_items')
    .set({ hash: sql<string>`${RESTORED_TEAM_HASH + ':'} || hash` })
    .where('hash', 'not like', `${RESTORED_TEAM_HASH}%`).execute();
}

/** Older restore markers lacked a hash. An empty value signals restore with an unknown baseline. */
function hashBeforeRestore(hash: string | null | undefined): string | undefined {
  return hash?.startsWith(RESTORED_TEAM_HASH) ? hash.slice(RESTORED_TEAM_HASH.length + 1) : undefined;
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
  | 'item-too-large'
  | 'item-invalid'
  | 'conflict-copy' // remote version applied, local version kept as a personal copy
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
export const TABLE = { host: 'hosts', key: 'keys', snippet: 'snippets', credential: 'vault_credentials' } as const;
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
  teamHosts: ReadonlyMap<string, AnyRow>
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
      if (row.jump_host_missing === 1) return 'missing-ref';
      const keyId = (row.key_id as string | null) ?? null;
      if (keyId && !teamKeys.has(keyId)) return 'personal-key';
      const jump = (row.jump_host_id as string | null) ?? null;
      const visited = new Set([row.id]);
      for (let next = jump; next; ) {
        const hop = teamHosts.get(next);
        if (!hop || hop.jump_host_missing === 1 || visited.has(next)) return 'missing-ref';
        if (typeof hop.key_id === 'string' && !teamKeys.has(hop.key_id)) return 'missing-ref';
        visited.add(next);
        next = (hop.jump_host_id as string | null) ?? null;
      }
      return {
        label: row.label as string,
        hostname: row.hostname as string,
        port: row.port as number,
        username: row.username as string,
        auth_type: row.auth_type as 'password' | 'key',
        password: dec(row.password_encrypted),
        key_id: keyId,
        jump_host_id: jump,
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
        jump_host_missing: null,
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
  const teamHosts = await teamRows(db, teamId, 'host');
  for (const kind of TEAM_KINDS) {
    for (const row of (await teamRows(db, teamId, kind)).values()) {
      const fields = localFields(crypto, kind, row, teamKeys, teamHosts);
      const hash = typeof fields === 'string' ? null : fieldsHash(hashKey, kind, fields);
      const previous = states.get(`${kind}:${row.id}`);
      const restored = hashBeforeRestore(previous);
      // Legacy restore markers cannot distinguish team content from an offline edit.
      if (restored === '' || (hash !== null && (restored ?? previous) === hash)) continue;
      await db.updateTable(TABLE[kind] as 'hosts').set({ team_vault_id: null }).where('id', '=', row.id).execute();
    }
  }
}

/** Deletes every shared row of a team (keys still used by personal hosts become personal). */
export async function deleteTeamRows(trx: Transaction<Database>, teamId: string, voluntary = false): Promise<string[]> {
  const hosts = await trx.selectFrom('hosts').select('id').where('team_vault_id', '=', teamId).execute();
  const hostIds = hosts.map(({ id }) => id);
  if (voluntary) await refuseIfJumpHost(trx, hostIds);
  const profiles = await prepareHostDeletion(trx, hostIds);
  for (const table of ['hosts', 'snippets', 'vault_credentials'] as const) {
    await trx.deleteFrom(table).where('team_vault_id', '=', teamId).execute();
  }
  await removeTeamKeys(trx, teamId);
  return profiles;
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
  let affectedProfiles: string[] = [];
  // Team server: an item that failed verification exists there; leave it alone until it is fixed.
  const unverified = new Set(keepCopy ? remote.invalid.map((name) => name.replace('-', ':')) : []);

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
      const teamHosts = new Map(kind === 'host' ? local : undefined);
      // Only a route that lost a hop may be replaced by sync; a personal jump host is a local edit to keep.
      const routeBlocked = (row: AnyRow) => {
        const seen = new Set<unknown>();
        for (let hop: AnyRow | undefined = row; hop && !seen.has(hop.id); hop = teamHosts.get(hop.jump_host_id as string)) {
          if (hop.jump_host_missing === 1) return true;
          seen.add(hop.id);
        }
        return false;
      };
      const ids = new Set<string>();
      for (const k of [...states.keys(), ...remote.items.keys()]) if (k.startsWith(`${kind}:`)) ids.add(k.slice(kind.length + 1));
      for (const itemId of local.keys()) ids.add(itemId);

      const hosts = new HostQueries(trx);
      const hostApplies = new Map<string, { fields: TeamFields['host']; save: () => Promise<void> }>();
      const hostDeletes = new Map<string, { rev: string; copy?: AnyRow; restored: boolean }>();
      const applied = new Map<string, string>();

      const apply = async (payload: TeamPayload, exists: boolean, afterApply?: () => Promise<void>) => {
        if (!exists) {
          const taken = await trx.selectFrom(TABLE[kind] as 'hosts').select('id').where('id', '=', payload.id).executeTakeFirst();
          if (taken) {
            result.issues.push({ reason: 'id-taken', kind, id: payload.id, label: rowLabel(kind, payload.fields) });
            return;
          }
        }
        const save = async () => {
          const values = { ...rowValues(crypto, kind, payload.fields!), updated_at: payload.updatedAt };
          if (exists && kind === 'host') {
            // This row was selected by team inside the same transaction.
            await hosts.update(payload.id, values as HostUpdate);
          } else if (exists) {
            await trx.updateTable(TABLE[kind] as 'hosts').set(values as never)
              .where('id', '=', payload.id).where('team_vault_id', '=', team.id).execute();
          } else {
            const extra = kind === 'host'
              ? { favorite: 0, folder_id: null, sort_order: 0 }
              : kind === 'credential' ? { favorite: 0, last_used_at: null } : {};
            await trx.insertInto(TABLE[kind] as 'hosts')
              .values({ id: payload.id, ...values, ...extra, team_vault_id: team.id, created_at: payload.updatedAt } as never)
              .execute();
          }
          result.received += 1;
          applied.set(payload.id, payload.rev);
          await afterApply?.();
        };
        if (kind === 'host') hostApplies.set(payload.id, { fields: payload.fields as TeamFields['host'], save });
        else await save();
      };

      const remove = async (itemId: string, rev: string, copy?: AnyRow) => {
        if (copy) await keepConflictCopy(copy);
        if (kind === 'key') await removeTeamKeys(trx, team.id, itemId);
        else await trx.deleteFrom(TABLE[kind] as 'hosts').where('id', '=', itemId).where('team_vault_id', '=', team.id).execute();
        await setState(kind, itemId, rev, null);
        result.deleted += 1;
      };

      const acceptDeletion = async (file: TeamPayload, copy?: AnyRow, restored = false) => {
        if (kind === 'host') hostDeletes.set(file.id, { rev: file.rev, copy, restored });
        else await remove(file.id, file.rev, copy);
      };

      const hashOf = (row: AnyRow) => {
        const fields = localFields(crypto, kind, row, teamKeys, teamHosts);
        return typeof fields === 'string' ? fields : { fields, hash: fieldsHash(key, kind, fields) };
      };

      const queueWrite = (row: AnyRow, rowHash: { fields: TeamFields[TeamItemKind]; hash: string }, parent: string | null) => {
        const rev = outgoingRevision(row.id, parent);
        writes.push({ payload: { kind, id: row.id, rev, updatedAt: row.updated_at, fields: rowHash.fields }, hash: rowHash.hash, parent });
      };

      const outgoingRevision = (itemId: string, parent: string | null) => keepCopy
        ? randomUUID()
        : nextFolderRevision(states.get(`${kind}:${itemId}`)?.rev, parent ?? undefined);

      /** Your version of a row as a new personal item, so a refused or lost change survives. */
      const keepConflictCopy = async (row: AnyRow) => {
        const now = Date.now();
        await trx
          .insertInto(TABLE[kind] as 'hosts')
          .values({ ...row, id: randomUUID(), team_vault_id: null, created_at: now, updated_at: now } as never)
          .execute();
        result.issues.push({ reason: 'conflict-copy', kind, id: row.id, label: rowLabel(kind, row) });
      };

      for (const itemId of ids) {
        if (!UUID_RE.test(itemId) || unverified.has(`${kind}:${itemId}`)) continue;
        const floor = states.get(`${kind}:${itemId}`) as TeamVaultItemsTable | undefined;
        const restoredHash = hashBeforeRestore(floor?.hash);
        const reconcile = restoredHash !== undefined;
        const state = reconcile ? undefined : floor;
        const row = local.get(itemId);
        const file = remote.items.get(`${kind}:${itemId}`);
        if (!keepCopy && target.canWrite && target.canDelete && !row && file && !file.deleted && floor?.hash === null &&
            itemRevisionNumber(file.rev) <= itemRevisionNumber(floor.rev)) {
          // Repair the folder when a stale or concurrent live version replaces an accepted tombstone.
          writes.push({
            payload: { kind, id: itemId, rev: outgoingRevision(itemId, file.rev), updatedAt: Date.now(), deleted: true },
            hash: null, parent: file.rev,
          });
          continue;
        }
        if (!keepCopy && file && isStaleFolderRevision(file.rev, floor?.rev)) {
          if (target.canWrite && row) {
            // Repair the canonical file only with the content this Mac already accepted.
            const accepted = hashOf(row);
            if (typeof accepted !== 'string' && accepted.hash === (restoredHash ?? floor?.hash)) {
              queueWrite(row, accepted, file.rev);
            }
          }
          continue;
        }
        if (reconcile && !file) continue; // Wait for the authoritative item before comparing restored content.
        if (reconcile && row && file?.deleted) {
          await acceptDeletion(file, undefined, true);
          continue;
        }
        const rowHash = row ? hashOf(row) : undefined;
        if (reconcile && row && file) {
          const restored = typeof rowHash === 'string' ? undefined : rowHash?.hash;
          if (restored === fieldsHash(key, kind, file.fields)) await setState(kind, itemId, file.rev, restored);
          else await apply(file, true, restored === restoredHash ? undefined : () => keepConflictCopy(row));
          continue;
        }
        if (typeof rowHash === 'string') {
          if (rowHash === 'missing-ref' && kind === 'host' && routeBlocked(row!) && file && file.rev !== state?.rev) {
            // The local route cannot be shared, but a newer incoming route or deletion still applies.
            if (file.deleted) await acceptDeletion(file);
            else await apply(file, true);
          } else {
            result.issues.push({ reason: rowHash, kind, id: itemId, label: rowLabel(kind, row) });
          }
          continue;
        }
        const label = rowLabel(kind, row) ?? rowLabel(kind, file?.fields);
        const localChanged = row && !reconcile && (!state || rowHash!.hash !== state.hash);
        const remoteChanged = file && (!state || file.rev !== state.rev);

        if (row && !file) {
          // New here, or the file vanished (never treated as a deletion).
          if (target.canWrite) queueWrite(row, rowHash!, null);
          else {
            await trx.updateTable(TABLE[kind] as 'hosts').set({ team_vault_id: null }).where('id', '=', itemId).where('team_vault_id', '=', team.id).execute();
            teamHosts.delete(itemId);
            result.issues.push({ reason: 'read-only', kind, id: itemId, label });
          }
        } else if (!row && file && !state) {
          if (file.deleted) await setState(kind, itemId, file.rev, null);
          else await apply(file, false);
        } else if (!row && file && state) {
          if (state.hash === null && !remoteChanged) continue; // known tombstone
          if (!remoteChanged && !target.canDelete) {
            // Not allowed to delete for everyone: bring it back.
            await apply(file, false, async () => {
              result.issues.push({ reason: 'read-only', kind, id: itemId, label });
            });
          } else if (!remoteChanged) {
            // Deleted (or unshared) here: tell the others.
            writes.push({ payload: { kind, id: itemId, rev: outgoingRevision(itemId, file.rev), updatedAt: Date.now(), deleted: true }, hash: null, parent: file.rev });
          } else if (file.deleted) {
            await setState(kind, itemId, file.rev, null);
          } else {
            await apply(file, false, async () => {
              if (state.hash !== null) result.issues.push({ reason: 'restored', kind, id: itemId, label });
            });
          }
        } else if (!row && !file && state) {
          // Folder files can vanish temporarily. Retain the last accepted revision as a floor.
          if (keepCopy) await trx.deleteFrom('team_vault_items').where('team_vault_id', '=', team.id).where('kind', '=', kind).where('item_id', '=', itemId).execute();
        } else if (row && file) {
          if (!localChanged && !remoteChanged) continue;
          if (!state && !file.deleted && rowHash!.hash === fieldsHash(key, kind, file.fields)) {
            // Matching content needs only a comparison hash.
            await setState(kind, itemId, file.rev, rowHash!.hash);
            continue;
          }
          if (localChanged && !remoteChanged && !target.canWrite) {
            // Read-only: undo the local edit.
            result.issues.push({ reason: 'read-only', kind, id: itemId, label });
            if (file.deleted) await acceptDeletion(file);
            else await apply(file, true);
          } else if (localChanged && !remoteChanged) queueWrite(row, rowHash!, file.rev);
          else if (!localChanged && remoteChanged) {
            if (file.deleted) await acceptDeletion(file);
            else await apply(file, true);
          } else if (file.deleted && target.canWrite) {
            result.issues.push({ reason: 'kept', kind, id: itemId, label });
            queueWrite(row, rowHash!, file.rev);
          } else if (file.deleted) {
            await acceptDeletion(file, row);
          } else if (keepCopy) {
            await apply(file, true, () => keepConflictCopy(row));
          } else if (row.updated_at > file.updatedAt) {
            if (state) result.issues.push({ reason: 'local-won', kind, id: itemId, label });
            queueWrite(row, rowHash!, file.rev);
          } else {
            await apply(file, true, async () => {
              if (state) result.issues.push({ reason: 'remote-won', kind, id: itemId, label });
            });
          }
        }
      }

      // Validate the chosen routes before writing any host. A rejected hop also defers all
      // incoming routes that use it, even when an older version of the hop still exists here.
      const routes = new Map<string, boolean>();
      for (const itemId of hostApplies.keys()) {
        const path = new Set<string>();
        let next: string | null = itemId;
        while (next !== null && !routes.has(next) && !path.has(next)) {
          path.add(next);
          const desired: TeamFields['host'] | undefined = hostApplies.get(next)?.fields;
          const stored = teamHosts.get(next);
          const hop: TeamFields['host'] | AnyRow | undefined = desired ?? stored;
          if (!hop || hostDeletes.has(next) || (!desired && stored?.jump_host_missing === 1)) break;
          if (typeof hop.key_id === 'string' && !teamKeys.has(hop.key_id)) break;
          next = (hop.jump_host_id as string | null) ?? null;
        }
        const resolved = next === null || routes.get(next) === true;
        for (const hop of [...path].reverse()) routes.set(hop, resolved);
      }
      // Walking back from the last hop registers dependencies before the rows that need them.
      for (const [itemId, resolved] of routes) {
        const planned = hostApplies.get(itemId);
        if (!planned) continue;
        if (resolved) await planned.save();
        else result.issues.push({ reason: 'missing-ref', kind: 'host', id: itemId, label: planned.fields.label });
      }

      if (hostDeletes.size > 0) {
        // Ordinary tombstones can wait for updated routes. A restored hop must honor the
        // tombstone now, so prepareHostDeletion blocks the routes that still depend on it.
        const hostsWithJumps = await trx.selectFrom('hosts').select(['id', 'jump_host_id'])
          .where('jump_host_id', 'is not', null).execute();
        const jumps = new Map(hostsWithJumps.map((row) => [row.id, row.jump_host_id!]));
        const needed = new Set<string>();
        for (const [hostId, jump] of jumps) {
          if (hostDeletes.has(hostId) && !hostDeletes.get(hostId)?.copy) continue;
          let next: string | undefined = jump;
          while (next && hostDeletes.has(next) && !hostDeletes.get(next)?.restored && !needed.has(next)) {
            needed.add(next);
            next = jumps.get(next);
          }
        }
        const deletions = [...hostDeletes].filter(([id]) => !needed.has(id));
        // Create surviving copies before blocking routes that use a deleted hop.
        for (const [, { copy }] of deletions) {
          if (copy) await keepConflictCopy(copy);
        }
        affectedProfiles = await prepareHostDeletion(trx, deletions.map(([id]) => id));
        for (const [id, { rev }] of hostDeletes) {
          if (!needed.has(id)) await remove(id, rev);
          else result.issues.push({ reason: 'missing-ref', kind: 'host', id, label: rowLabel(kind, local.get(id)) });
        }
      }

      // Hash of what is stored now, so applied items do not count as local edits next time.
      if (applied.size === 0) continue;
      const after = await teamRows(trx, team.id, kind);
      const hostsAfter = kind === 'host' ? after : new Map<string, AnyRow>();
      const keysAfter = new Set((await teamRows(trx, team.id, 'key')).keys());
      for (const [itemId, rev] of applied) {
        const fields = localFields(crypto, kind, after.get(itemId)!, keysAfter, hostsAfter);
        await setState(kind, itemId, rev, typeof fields === 'string' ? null : fieldsHash(key, kind, fields));
      }
    }
  });

  // The committed profile rows are visible before disconnecting old sessions and shell PTYs.
  await endDeletedHostSessions(affectedProfiles);

  // Written after the local transaction; state only advances for accepted writes.
  for (const { payload, hash, parent } of writes) {
    let rev: string;
    try {
      rev = await target.write(payload, parent);
    } catch (error) {
      const reason = error instanceof Error ? error.message : '';
      if (reason === 'team:item-too-large' || reason === 'team:item-invalid') {
        result.issues.push({ reason: reason === 'team:item-too-large' ? 'item-too-large' : 'item-invalid', kind: payload.kind, id: payload.id, label: rowLabel(payload.kind, payload.fields) });
        continue;
      }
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
