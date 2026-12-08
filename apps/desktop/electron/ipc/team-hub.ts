/** Team server IPC: find servers, set one up, join, members and permissions. Sync and leave
 * are shared with device sync (team-vaults:sync / team-vaults:leave). */
import { isDeepStrictEqual } from 'node:util';
import type { IpcMainInvokeEvent } from 'electron';
import type { Kysely } from 'kysely';
import { z } from 'zod';
import type { Database } from '@ownshell/core';
import { KINDS, checkItem, joinCode, openItem, recoveryKeys, recoveryMatches, syncResponseSchema, unwrapKey, verifyPolicy, type JoinRequest, type Member } from '@ownshell/sync-protocol';
import { discoverHubs, hubRequest, withHubDeadline } from '../team-hub/client';
import { activateRecoveryCode, claimHub, draftRecoveryCode, hubAdmin, hubMembers, joinHub, listHubTeams, probeHub, restoreHub, type HubConfig } from '../team-hub/team';
import { fieldSchemas } from '../team-vault/format';
import { teamAccessMap } from '../team-hub/access';
import { safeHandle } from './safe-ipc';
import { noPayloadSchema } from './schemas/common';
import { confirmTeamShare, displayTeamServer, type AccessChange, type ShareItem } from './team-share-confirm';
import { master, notifyChanged } from './team-vaults';

const idSchema = z.string().min(1).max(200);
const urlSchema = z.string().url().max(300).refine((value) => value.startsWith('https://'));
const fpSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const deviceName = z.string().trim().max(100).optional();
const memberPermission = z.enum(['read', 'write', 'delete', 'admin']);
const approvalItemSchema = z.object({ kind: z.enum(KINDS), id: z.string(), fields: z.unknown() });
type HubAction = Parameters<typeof hubAdmin>[3];
type AccessRequest = HubAction | { type: 'recovery'; code: string };

async function loadAccessTarget(db: Kysely<Database>, id: string) {
  if (!master.isUnlocked()) throw new Error('team:locked');
  const row = await db.selectFrom('team_vaults').select(['hub_url', 'hub_config_encrypted', 'created_at'])
    .where('id', '=', id).executeTakeFirst();
  if (!row?.hub_url) throw new Error('team:not-found');
  if (!row.hub_config_encrypted) throw new Error('team:needs-join');
  const cfg = JSON.parse(master.decrypt(row.hub_config_encrypted)) as HubConfig;
  const { url, fp, org, root, device } = cfg;
  if (org !== id || url !== row.hub_url) throw new Error('team:bad-policy');
  return { cfg, binding: { url, fp, org, root, device, createdAt: row.created_at } };
}

async function confirmHubAccess(db: Kysely<Database>, event: IpcMainInvokeEvent, id: string, action: AccessRequest) {
  const { cfg, binding } = await loadAccessTarget(db, id);
  // Read the signed roster without syncing or applying membership changes before consent.
  const response = await withHubDeadline(async (signal) => syncResponseSchema.parse(
    await hubRequest(cfg, 'GET', '/v1/sync', { auth: { device: cfg.device, sign: cfg.sign }, signal })
  ));
  const policy = verifyPolicy(response.policy, cfg.root);
  if (policy.org !== id || policy.version < cfg.policyVersion) throw new Error('team:bad-policy');
  const self = policy.members.find((member) => member.device === cfg.device && !member.recovery);
  if (!self || self.permission !== 'admin') throw new Error('team:forbidden');

  let change: AccessChange;
  let confirmed: JoinRequest | Member | undefined;
  switch (action.type) {
    case 'recovery':
      if (!recoveryMatches(action.code, cfg.org, cfg.root)) throw new Error('team:wrong-recovery-code');
      change = { type: 'recovery', device: recoveryKeys(action.code).device };
      break;
    case 'approve':
    case 'reject': {
      const request = response.requests.find((item) => item.device === action.device);
      if (!request) throw new Error('team:not-found');
      confirmed = request;
      const { name, device } = request;
      if (action.type === 'approve') {
        const code = joinCode(request, cfg.fp, cfg.root, cfg.org);
        if (code !== action.code) throw new Error('team:code-changed');
        change = { type: 'approve', name, device, code, permission: action.permission };
      } else {
        change = { type: 'reject', name, device };
      }
      break;
    }
    case 'permission':
    case 'remove': {
      const member = policy.members.find((item) => item.device === action.device && !item.recovery);
      if (!member) throw new Error('team:not-found');
      if (member.device === cfg.device) throw new Error('team:forbidden');
      confirmed = member;
      const { name, device } = member;
      if (action.type === 'permission') {
        if (member.permission === action.permission) return null;
        change = { type: 'permission', name, device, permission: action.permission };
      } else {
        change = { type: 'remove', name, device };
      }
      break;
    }
  }

  const items: ShareItem[] = [];
  const currentItems = action.type === 'remove' || action.type === 'reject' ? [] : response.items.filter(({ envelope }) => !envelope.deleted);
  // The dialog grants team-wide access. Keep the native sheet readable for large teams.
  const key = unwrapKey(self.key, cfg.box, policy.org, policy.epoch, cfg.device);
  try {
    for (const item of currentItems.slice(0, 8)) {
      try {
        checkItem(item, policy);
        const { kind, id: itemId, fields } = approvalItemSchema.parse(openItem(key, item));
        if (kind !== item.envelope.kind || itemId !== item.envelope.id) continue;
        const data = fieldSchemas[kind].parse(fields);
        let risk: ShareItem['risk'] = 'noStoredSecret';
        if ('private_key' in data) risk = data.passphrase ? 'privateKeyWithPassphrase' : 'privateKey';
        else if ('password' in data && data.password) risk = 'password';
        else if (kind === 'snippet') risk = 'command';
        items.push({ kind, name: 'title' in data ? data.title : data.label, risk });
      } catch {
        // An unreadable item is still part of the team-wide scope shown below.
      }
    }
  } finally {
    key.fill(0);
  }

  const approved = await confirmTeamShare(db, event.sender, {
    type: 'access',
    target: { name: policy.name, address: displayTeamServer(cfg.url), via: 'server' },
    change,
    items,
    additionalItems: currentItems.length - items.length,
  });
  if (!approved) return null;
  if (!isDeepStrictEqual((await loadAccessTarget(db, id)).binding, binding)) throw new Error('team:share-changed');
  return { confirmed };
}

export function setupTeamHubHandlers(db: Kysely<Database>): void {
  safeHandle('team-hub:list', noPayloadSchema, () => listHubTeams(db, master));

  safeHandle('team-hub:access', noPayloadSchema, () => teamAccessMap(db, master));

  safeHandle('team-hub:discover', noPayloadSchema, () => discoverHubs());

  safeHandle('team-hub:probe', z.string().trim().min(1).max(500), (_event, address) => probeHub(address));

  safeHandle(
    'team-hub:claim',
    z.object({ url: urlSchema, fp: fpSchema, setupCode: z.string().trim().min(1).max(40), teamName: z.string().trim().min(1).max(100), deviceName }),
    async (_event, input) => {
      const result = await claimHub(db, master, input);
      notifyChanged();
      return result;
    }
  );

  safeHandle('team-hub:join', z.object({ url: urlSchema, fp: fpSchema, deviceName }), async (_event, input) => {
    const result = await joinHub(db, master, input);
    notifyChanged();
    return result;
  });

  safeHandle('team-hub:restore', z.object({ url: urlSchema, fp: fpSchema, code: z.string().trim().min(1).max(80), deviceName }), async (_event, input) => {
    const result = await restoreHub(db, master, input);
    notifyChanged();
    return result;
  });

  safeHandle('team-hub:recovery-code', idSchema, (_event, id) => draftRecoveryCode(db, master, id));

  safeHandle('team-hub:recovery-activate', z.object({ id: idSchema, code: z.string().trim().min(1).max(80) }), async (event, { id, code }) => {
    if (!await confirmHubAccess(db, event, id, { type: 'recovery', code })) return false;
    await activateRecoveryCode(db, master, id, code);
    return true;
  });

  safeHandle('team-hub:members', idSchema, (_event, id) => hubMembers(db, master, id));

  safeHandle(
    'team-hub:admin',
    z.object({
      id: idSchema,
      action: z.discriminatedUnion('type', [
        z.object({ type: z.literal('approve'), device: z.string().uuid(), permission: memberPermission, code: z.string().max(20) }),
        z.object({ type: z.literal('reject'), device: z.string().uuid() }),
        z.object({ type: z.literal('permission'), device: z.string().uuid(), permission: memberPermission }),
        z.object({ type: z.literal('remove'), device: z.string().uuid() }),
      ]),
    }),
    async (event, { id, action }) => {
      const access = await confirmHubAccess(db, event, id, action);
      if (!access?.confirmed) return null;
      const result = await hubAdmin(db, master, id, action, access.confirmed);
      notifyChanged();
      return result;
    }
  );
}
