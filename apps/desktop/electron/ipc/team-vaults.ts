/**
 * Device sync (team vault folders) IPC and the background sync for folders and team servers.
 * The sync password is stored encrypted with the master key; the team key is derived per
 * sync and never kept around, so locking OwnShell leaves nothing to wipe.
 */
import path from 'path';
import { isDeepStrictEqual } from 'node:util';
import { BrowserWindow, type IpcMainInvokeEvent } from 'electron';
import type { Kysely, Selectable } from 'kysely';
import { z } from 'zod';
import type { Database } from '@ownshell/core';
import { cryptoManager } from '../security/crypto';
import { createMeta, readMeta, unlockMeta } from '../team-vault/format';
import { deleteTeamRows, syncTeamVault, withTeamLock, type MasterCrypto, type SyncResult } from '../team-vault/sync';
import { endDeletedHostSessions } from '../db/host-deletion';
import { hubPermission, syncHub } from '../team-hub/team';
import { allows } from '@ownshell/sync-protocol';
import { logger } from '../logger';
import { safeHandle } from './safe-ipc';
import { noPayloadSchema } from './schemas/common';
import { confirmTeamShare, displayTeamServer, pickDeviceSyncFolder, type ShareItem } from './team-share-confirm';

const SYNC_INTERVAL_MS = 60_000;
const TABLE = { host: 'hosts', key: 'keys', snippet: 'snippets', credential: 'vault_credentials' } as const;
type ShareRow = { [Kind in keyof typeof TABLE]: Selectable<Database[(typeof TABLE)[Kind]]> }[keyof typeof TABLE];

const idSchema = z.string().min(1).max(200);
const folderSchema = z.string().min(1).max(4096).refine((value) => path.isAbsolute(value), 'Absolute path required');
const passwordSchema = z.string().min(8).max(1024);
const shareSchema = z.object({
  kind: z.enum(['host', 'key', 'snippet', 'credential']),
  id: idSchema,
  teamId: idSchema.nullable(),
});

async function loadShareChange(db: Kysely<Database>, { kind, id, teamId }: z.infer<typeof shareSchema>) {
  const row = await db.selectFrom(TABLE[kind]).selectAll().where('id', '=', id).executeTakeFirst() as ShareRow | undefined;
  const target = teamId ? await db.selectFrom('team_vaults')
    .select(['id', 'name', 'folder_path', 'hub_url', 'created_at'])
    .where('id', '=', teamId).executeTakeFirst() : undefined;
  if (!row || (teamId && !target)) throw new Error('team:not-found');
  const previous = row.team_vault_id ?? null;
  if (previous === teamId) return null;

  // Team servers: adding needs write permission, removing for everyone needs delete.
  for (const [team, need] of [[teamId, 'write'], [previous, 'delete']] as const) {
    if (!team) continue;
    const permission = await hubPermission(db, master, team);
    if (permission !== null && (permission === 'none' || !allows(permission, need))) throw new Error('team:forbidden');
  }
  if (teamId && 'key_id' in row && row.key_id) {
    const key = await db.selectFrom('keys').select('team_vault_id').where('id', '=', row.key_id).executeTakeFirst();
    if (key?.team_vault_id !== teamId) throw new Error('team:share-key-first');
  }
  return { row, target, previous };
}

async function selectFolder(db: Kysely<Database>, sender: IpcMainInvokeEvent['sender'], mode: 'create' | 'join') {
  if (!master.isUnlocked()) throw new Error('team:locked');
  const folder = await pickDeviceSyncFolder(db, sender, mode);
  if (!folder) return null;
  if (!master.isUnlocked()) throw new Error('team:locked');
  const parsed = folderSchema.safeParse(folder);
  if (!parsed.success) throw new Error('team:not-a-folder');
  return parsed.data;
}

export const master: MasterCrypto = {
  isUnlocked: () => cryptoManager.isUnlocked(),
  encrypt: (plaintext) => cryptoManager.encryptData(plaintext),
  decrypt: (ciphertext) => cryptoManager.decryptData(ciphertext),
};

export function notifyChanged(): void {
  for (const window of BrowserWindow.getAllWindows()) window.webContents.send('team-vaults:changed');
}

export async function syncTeam(db: Kysely<Database>, teamId: string): Promise<SyncResult> {
  const team = await db.selectFrom('team_vaults').selectAll().where('id', '=', teamId).executeTakeFirst();
  if (!team) throw new Error('team:not-found');
  if (!team.hub_url && !team.password_encrypted) throw new Error('team:needs-password');
  try {
    let result: SyncResult;
    if (team.hub_url) {
      const hub = await syncHub(db, master, team.id);
      result = hub;
      if (hub.status !== 'member' || hub.permissionChanged) notifyChanged(); // waiting for approval, removed, or other rights
    } else {
      const meta = await readMeta(team.folder_path);
      if (meta.teamId !== team.id) throw new Error('team:other-team');
      const key = unlockMeta(meta, master.decrypt(team.password_encrypted));
      result = await syncTeamVault(db, master, { id: team.id, folder: team.folder_path }, key);
    }
    await db.updateTable('team_vaults').set({ last_synced_at: Date.now(), last_error: null }).where('id', '=', team.id).execute();
    if (result.received > 0 || result.deleted > 0) notifyChanged();
    return result;
  } catch (error) {
    const message = error instanceof Error && /^team:[a-z-]+$/.test(error.message) ? error.message : 'team:failed';
    await db.updateTable('team_vaults').set({ last_error: message }).where('id', '=', team.id).execute();
    throw error;
  }
}

async function syncAll(db: Kysely<Database>): Promise<void> {
  if (!cryptoManager.isUnlocked()) return;
  const teams = await db
    .selectFrom('team_vaults')
    .select('id')
    .where((eb) => eb.or([
      eb.and([eb('hub_url', 'is', null), eb('password_encrypted', '!=', '')]),
      eb.and([eb('hub_url', 'is not', null), eb('hub_config_encrypted', '!=', '')]),
    ]))
    .execute();
  for (const { id } of teams) {
    await syncTeam(db, id).catch((error) => logger.warn('Team vault sync failed', { error: (error as Error).message }));
  }
}

export function setupTeamVaultHandlers(db: Kysely<Database>, _getWindow: () => BrowserWindow | null): void {
  safeHandle('team-vaults:list', noPayloadSchema, async () => {
    const rows = await db.selectFrom('team_vaults').selectAll().where('hub_url', 'is', null).orderBy('name').execute();
    return rows.map(({ password_encrypted, hub_url: _url, hub_config_encrypted: _config, ...row }) => ({ ...row, needsPassword: password_encrypted === '' }));
  });

  safeHandle(
    'team-vaults:create',
    z.object({ name: z.string().trim().min(1).max(100), password: passwordSchema }).strict(),
    async (event, { name, password }) => {
      const folder = await selectFolder(db, event.sender, 'create');
      if (!folder) return null;
      const { meta } = await createMeta(folder, name, password);
      const now = Date.now();
      await db.insertInto('team_vaults').values({
        id: meta.teamId, name: meta.name, folder_path: folder, password_encrypted: master.encrypt(password),
        last_synced_at: null, last_error: null, created_at: now, updated_at: now,
      }).execute();
      return { id: meta.teamId };
    }
  );

  safeHandle(
    'team-vaults:join',
    z.object({ password: z.string().min(1).max(1024) }).strict(),
    async (event, { password }) => {
      const folder = await selectFolder(db, event.sender, 'join');
      if (!folder) return null;
      const meta = await readMeta(folder);
      unlockMeta(meta, password);
      const existing = await db.selectFrom('team_vaults').select('id').where('id', '=', meta.teamId).executeTakeFirst();
      if (existing) throw new Error('team:already-joined');
      const now = Date.now();
      await db.insertInto('team_vaults').values({
        id: meta.teamId, name: meta.name, folder_path: folder, password_encrypted: master.encrypt(password),
        last_synced_at: null, last_error: null, created_at: now, updated_at: now,
      }).execute();
      return { id: meta.teamId, result: await syncTeam(db, meta.teamId) };
    }
  );

  safeHandle('team-vaults:sync', idSchema, (_event, id) => syncTeam(db, id));

  // What can be shared: names only, never secrets.
  safeHandle('team-vaults:items', noPayloadSchema, async () => {
    const [hosts, keys, snippets, credentials] = await Promise.all([
      db.selectFrom('hosts').select(['id', 'label', 'team_vault_id', 'key_id']).orderBy('label').execute(),
      db.selectFrom('keys').select(['id', 'label', 'team_vault_id']).orderBy('label').execute(),
      db.selectFrom('snippets').select(['id', 'label', 'team_vault_id']).orderBy('label').execute(),
      db.selectFrom('vault_credentials').select(['id', 'title as label', 'team_vault_id']).orderBy('title').execute(),
    ]);
    return { host: hosts, key: keys, snippet: snippets, credential: credentials };
  });

  safeHandle(
    'team-vaults:setPassword',
    z.object({ id: idSchema, password: z.string().min(1).max(1024) }),
    async (_event, { id, password }) => {
      const team = await db.selectFrom('team_vaults').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
      const meta = await readMeta(team.folder_path);
      if (meta.teamId !== team.id) throw new Error('team:other-team');
      unlockMeta(meta, password);
      await db.updateTable('team_vaults').set({ password_encrypted: master.encrypt(password), updated_at: Date.now() }).where('id', '=', id).execute();
    }
  );

  // Leaving never writes to the folder: the others keep everything.
  safeHandle(
    'team-vaults:leave',
    z.object({ id: idSchema, removeCopies: z.boolean() }),
    async (_event, { id, removeCopies }) => {
      await withTeamLock(async () => {
        const profiles = await db.transaction().execute(async (trx) => {
          const affected = removeCopies ? await deleteTeamRows(trx, id, true) : [];
          // ON DELETE SET NULL turns kept copies into personal items; state rows cascade.
          await trx.deleteFrom('team_vaults').where('id', '=', id).execute();
          return affected;
        });
        await endDeletedHostSessions(profiles);
      });
      notifyChanged();
    }
  );

  safeHandle(
    'team-vaults:share',
    shareSchema,
    async (event, payload) => {
      const { kind, id, teamId } = payload;
      const change = await loadShareChange(db, payload);
      if (!change) return;
      const { row, target, previous } = change;
      if (target) {
        if (!master.isUnlocked()) throw new Error('team:locked');
        let risk: ShareItem['risk'] = 'noStoredSecret';
        if ('private_key_encrypted' in row) risk = row.passphrase_encrypted ? 'privateKeyWithPassphrase' : 'privateKey';
        else if ('password_encrypted' in row && row.password_encrypted) risk = 'password';
        else if (kind === 'snippet') risk = 'command';
        const approved = await confirmTeamShare(db, event.sender, {
          type: 'share',
          target: target.hub_url
            ? { name: target.name, address: displayTeamServer(target.hub_url), via: 'server' }
            : { name: target.name, address: target.folder_path, via: 'folder' },
          item: { kind, name: 'title' in row ? row.title : row.label, risk },
        });
        if (!approved) return;
      }

      await withTeamLock(() => db.transaction().execute(async (trx) => {
        if (target && !master.isUnlocked()) throw new Error('team:locked');
        // The modal gives other IPC calls time to edit the item or replace its destination.
        if (!isDeepStrictEqual(await loadShareChange(trx, payload), change)) throw new Error('team:share-changed');
        await trx.updateTable(TABLE[kind]).set({ team_vault_id: teamId }).where('id', '=', id).execute();
      }));
      notifyChanged();
      for (const team of new Set([teamId, previous])) if (team) void syncTeam(db, team).catch(() => {});
    }
  );

  const timer = setInterval(() => void syncAll(db), SYNC_INTERVAL_MS);
  timer.unref?.();
}
