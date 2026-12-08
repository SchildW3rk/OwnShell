/**
 * Team server membership and sync for this Mac. One team per server. The device keys (and on
 * admin Macs the team root key) are stored encrypted with the master key; the team key is
 * unwrapped from the signed policy for every sync and never stored.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import os from 'node:os';
import { isDeepStrictEqual } from 'node:util';
import type { Kysely } from 'kysely';
import { z } from 'zod';
import type { Database } from '@ownshell/core';
import { endDeletedHostSessions } from '../db/host-deletion';
import {
  KINDS,
  MAX_MEMBERS,
  PROTOCOL,
  allows,
  alternativeUrls,
  checkItem,
  claimProof,
  infoSchema,
  itemRevisionNumber,
  policyResponseSchema,
  inviteLink,
  joinCode,
  newBoxKey,
  newRecoveryCode,
  newSigningKey,
  newTeamKey,
  openItem,
  parseInvite,
  recoveryKeys,
  recoveryMatches,
  sealItem,
  signPolicy,
  statusResponseSchema,
  syncResponseSchema,
  unwrapKey,
  unwrapRoot,
  verifyPolicy,
  wrapKey,
  wrapRoot,
  type KeyPair,
  type JoinRequest,
  type Member,
  type Permission,
  type Policy,
  type SyncResponse,
  type WireItem,
} from '@ownshell/sync-protocol';
import { parseTeamFields, type RemoteItems, type TeamPayload } from '../team-vault/format';
import { deleteTeamRows, keepUnsentAsPersonal, syncItems, withTeamLock, type MasterCrypto, type SyncResult } from '../team-vault/sync';
import { fetchCertificate, hubRequest, withHubDeadline, type HubEndpoint } from './client';

export interface HubConfig {
  url: string;
  alternatives?: string[]; // other addresses of the server, e.g. its VPN address
  cert: string;
  fp: string;
  org: string;
  root: string; // team root public key, pinned when joining
  device: string;
  deviceName: string;
  sign: KeyPair;
  box: KeyPair;
  rootKey?: KeyPair; // only on admin Macs
  hasRecovery?: boolean; // the team has a recovery code
  hashKey: string; // local HMAC key for change detection
  policyVersion: number; // newest verified policy: an older one means the server rolled back
  status: 'pending' | 'member' | 'removed';
  permission: Permission | null;
  joinCode: string;
}

export interface HubSyncResult extends SyncResult {
  status: HubConfig['status'];
  requests: number;
  /** This Mac's permission changed: the UI must re-read what it may edit. */
  permissionChanged?: boolean;
}

const contentSchema = z.object({
  kind: z.enum(KINDS),
  id: z.string(),
  updatedAt: z.number().int().nonnegative(),
  fields: z.unknown(),
});

function itemContent(kind: TeamPayload['kind'], id: string, value: unknown) {
  const parsed = contentSchema.safeParse(value);
  if (!parsed.success || parsed.data.kind !== kind || parsed.data.id !== id) throw new Error('team:item-invalid');
  return { ...parsed.data, fields: parseTeamFields(kind, parsed.data.fields) };
}

const endpoint = (cfg: HubConfig): HubEndpoint => ({ url: cfg.url, cert: cfg.cert, fp: cfg.fp, alternatives: cfg.alternatives });
const auth = (cfg: HubConfig) => ({ device: cfg.device, sign: cfg.sign });
const emptyResult = (status: HubConfig['status']): HubSyncResult => ({
  received: 0, sent: 0, deleted: 0, ignoredFiles: 0, issues: [], conflicts: 0, status, requests: 0,
});

async function loadConfig(db: Kysely<Database>, crypto: MasterCrypto, teamId: string): Promise<HubConfig> {
  if (!crypto.isUnlocked()) throw new Error('team:locked');
  const row = await db.selectFrom('team_vaults').select(['hub_url', 'hub_config_encrypted']).where('id', '=', teamId).executeTakeFirst();
  if (!row?.hub_url) throw new Error('team:not-found');
  if (!row.hub_config_encrypted) throw new Error('team:needs-join');
  return JSON.parse(crypto.decrypt(row.hub_config_encrypted)) as HubConfig;
}

async function saveConfig(db: Kysely<Database>, crypto: MasterCrypto, teamId: string, cfg: HubConfig, extra: { name?: string } = {}): Promise<void> {
  await db.updateTable('team_vaults').set({ hub_config_encrypted: crypto.encrypt(JSON.stringify(cfg)), updated_at: Date.now(), ...extra }).where('id', '=', teamId).execute();
}

async function insertTeam(db: Kysely<Database>, crypto: MasterCrypto, name: string, cfg: HubConfig): Promise<void> {
  const now = Date.now();
  await db.insertInto('team_vaults').values({
    id: cfg.org, name, folder_path: '', password_encrypted: '', last_synced_at: null, last_error: null,
    created_at: now, updated_at: now, hub_url: cfg.url, hub_config_encrypted: crypto.encrypt(JSON.stringify(cfg)),
  }).execute();
}

/** Connects to the server at an address or invite link and pins its certificate. */
async function pinned(url: string, fp: string): Promise<HubEndpoint> {
  const seen = await fetchCertificate(url);
  if (seen.fp !== fp) throw new Error('team:wrong-server');
  return { url, cert: seen.cert, fp };
}

/** What is at this address: used before the owner sets the server up or someone joins. */
export async function probeHub(address: string) {
  const invite = parseInvite(address);
  if (!invite) throw new Error('team:bad-address');
  // Away from the office the first address may not answer, but the VPN address in the invite does.
  const urls = invite.fp ? [invite.url, ...invite.alternatives] : [invite.url];
  const attempt = async (u: string) => {
    const cert = await fetchCertificate(u);
    if (invite.fp && invite.fp !== cert.fp) throw new Error('team:wrong-server');
    return { url: u, seen: cert };
  };
  const { url, seen } = await Promise.any(urls.map(attempt)).catch((error: AggregateError) => {
    throw error.errors[0] as Error;
  });
  const info = infoSchema.parse(await hubRequest({ url, cert: seen.cert, fp: seen.fp }, 'GET', '/v1/info'));
  return { url, fp: seen.fp, info };
}

async function existingTeam(db: Kysely<Database>, crypto: MasterCrypto, org: string): Promise<void> {
  const row = await db.selectFrom('team_vaults').select(['hub_config_encrypted']).where('id', '=', org).executeTakeFirst();
  if (!row) return;
  const stale = !row.hub_config_encrypted || (JSON.parse(crypto.decrypt(row.hub_config_encrypted)) as HubConfig).status === 'removed';
  if (!stale) throw new Error('team:already-joined');
  await db.deleteFrom('team_vaults').where('id', '=', org).execute();
}

/** First device: proves it knows the setup code and becomes the team owner. */
export async function claimHub(
  db: Kysely<Database>,
  crypto: MasterCrypto,
  input: { url: string; fp: string; setupCode: string; teamName: string; deviceName?: string }
): Promise<{ id: string }> {
  if (!crypto.isUnlocked()) throw new Error('team:locked');
  const ep = await pinned(input.url, input.fp);
  const root = newSigningKey();
  const sign = newSigningKey();
  const box = newBoxKey();
  const device = randomUUID();
  const org = randomUUID();
  const deviceName = (input.deviceName || os.hostname()).slice(0, 100);
  const policy: Policy = {
    protocol: PROTOCOL, org, name: input.teamName, version: 1, epoch: 1, root: root.pub,
    members: [{
      device, name: deviceName, sign: sign.pub, box: box.pub, permission: 'admin',
      key: wrapKey(newTeamKey(), box.pub, org, 1, device), root: wrapRoot(root, box.pub, org, device),
    }],
  };
  await hubRequest(ep, 'POST', '/v1/claim', {
    body: { policy: signPolicy(root, policy) },
    headers: (body) => ({ 'x-ownshell-proof': claimProof(input.setupCode, ep.fp, body) }),
  });
  const info = infoSchema.parse(await hubRequest(ep, 'GET', '/v1/info'));
  const cfg: HubConfig = {
    ...ep, alternatives: alternativeUrls(ep.url, info.addresses), org, root: root.pub, device, deviceName, sign, box, rootKey: root, hashKey: randomBytes(32).toString('base64url'),
    policyVersion: 1, status: 'member', permission: 'admin', joinCode: '',
  };
  await insertTeam(db, crypto, input.teamName, cfg);
  return { id: org };
}

/** Asks to join; the admin approves after comparing the returned code. */
export async function joinHub(
  db: Kysely<Database>,
  crypto: MasterCrypto,
  input: { url: string; fp: string; deviceName?: string }
): Promise<{ id: string; code: string }> {
  if (!crypto.isUnlocked()) throw new Error('team:locked');
  const ep = await pinned(input.url, input.fp);
  const info = infoSchema.parse(await hubRequest(ep, 'GET', '/v1/info'));
  if (!info.claimed || !info.org || !info.root) throw new Error('team:not-claimed');
  await existingTeam(db, crypto, info.org);
  const sign = newSigningKey();
  const box = newBoxKey();
  const device = randomUUID();
  const deviceName = (input.deviceName || os.hostname()).slice(0, 100);
  await hubRequest(ep, 'POST', '/v1/join', { body: { device, name: deviceName, sign: sign.pub, box: box.pub } });
  const code = joinCode({ sign: sign.pub, box: box.pub }, ep.fp, info.root, info.org);
  const cfg: HubConfig = {
    ...ep, alternatives: alternativeUrls(ep.url, info.addresses), org: info.org, root: info.root, device, deviceName, sign, box, hashKey: randomBytes(32).toString('base64url'),
    policyVersion: 0, status: 'pending', permission: null, joinCode: code,
  };
  await insertTeam(db, crypto, info.teamName ?? info.name, cfg);
  return { id: info.org, code };
}

async function appliedRevisions(db: Kysely<Database>, teamId: string): Promise<Map<string, string>> {
  const rows = await db.selectFrom('team_vault_items').select(['kind', 'item_id', 'rev']).where('team_vault_id', '=', teamId).execute();
  return new Map(rows.map((row) => [`${row.kind}:${row.item_id}`, row.rev]));
}

/** Verifies each item and checks its signed revision against the local floor. */
function remoteItems(items: WireItem[], policy: Policy, teamKey: Buffer, revisions: Map<string, string>): RemoteItems {
  const result: RemoteItems = { items: new Map(), ignored: 0, invalid: [] };
  const seen = new Set<string>();
  const invalid = new Set<string>();
  for (const item of items) {
    const { kind, id, rev, parent, deleted } = item.envelope;
    const key = `${kind}:${id}`;
    const duplicate = seen.has(key);
    seen.add(key);
    try {
      if (duplicate) throw new Error('team:bad-item');
      checkItem(item, policy);
      const applied = revisions.get(key);
      if (applied && applied !== rev) {
        const appliedNumber = itemRevisionNumber(applied);
        const distance = itemRevisionNumber(rev) - appliedNumber;
        if (distance <= 0 || (distance === 1 && appliedNumber > 0 && parent !== applied)) {
          throw new Error('team:rollback');
        }
      }
      const payload: TeamPayload = deleted
        ? { kind, id, rev, updatedAt: 0, deleted: true }
        : { ...itemContent(kind, id, openItem(teamKey, item)), rev };
      result.items.set(key, payload);
    } catch {
      result.items.delete(key);
      invalid.add(`${kind}-${id}`);
    }
  }
  // The hub retains tombstones. An omission must not cause the sync loop to forget a floor.
  for (const key of revisions.keys()) {
    if (!seen.has(key)) invalid.add(key.replace(':', '-'));
  }
  result.invalid = [...invalid];
  return result;
}

function withHubTeamLock<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  return withTeamLock(() => withHubDeadline(run));
}

interface Session {
  cfg: HubConfig;
  ep: HubEndpoint;
  response: SyncResponse;
  policy: Policy;
  me: Member;
  teamKey: Buffer;
  signal: AbortSignal;
}

/** Fetches and verifies the current state. Handles removal and approval of this device. */
async function open(db: Kysely<Database>, crypto: MasterCrypto, teamId: string, signal: AbortSignal): Promise<Session | HubConfig['status']> {
  const cfg = await loadConfig(db, crypto, teamId);
  const ep = endpoint(cfg);
  if (cfg.status === 'removed') return 'removed';
  if (cfg.status === 'pending') {
    const { status } = statusResponseSchema.parse(await hubRequest(ep, 'GET', '/v1/status', { auth: auth(cfg), signal }).catch((error: Error) => {
      if (error.message === 'team:unknown-device') return { status: 'unknown' };
      throw error;
    }));
    if (status === 'pending') return 'pending';
    cfg.status = status === 'member' ? 'member' : 'removed';
    await saveConfig(db, crypto, teamId, cfg);
    if (cfg.status === 'removed') return 'removed';
  }
  const removed = async () => {
    // Access was taken away (shown by a member list signed by the owner): drop the shared
    // items, as the others expect, but keep what this Mac never managed to send.
    const profiles = await db.transaction().execute(async (trx) => {
      await keepUnsentAsPersonal(trx, crypto, teamId, Buffer.from(cfg.hashKey, 'base64url'));
      return deleteTeamRows(trx, teamId);
    });
    await endDeletedHostSessions(profiles);
    await db.deleteFrom('team_vault_items').where('team_vault_id', '=', teamId).execute();
    cfg.status = 'removed';
    cfg.permission = null;
    cfg.rootKey = undefined;
    await saveConfig(db, crypto, teamId, cfg);
    return 'removed' as const;
  };
  let raw: unknown;
  try {
    raw = await hubRequest(ep, 'GET', '/v1/sync', { auth: auth(cfg), signal });
  } catch (error) {
    const code = (error as Error).message;
    if (code !== 'team:unknown-device' && code !== 'team:not-member') throw error;
    // The server's word alone is not enough: only a newer member list signed by the owner
    // that leaves this Mac out counts as removal.
    const signed = await hubRequest(ep, 'GET', '/v1/policy', { auth: auth(cfg), signal }).catch(() => {
      signal.throwIfAborted();
      return null;
    });
    const parsed = signed ? policyResponseSchema.safeParse(signed) : null;
    if (!parsed?.success) throw new Error('team:not-member');
    const latest = verifyPolicy(parsed.data.policy, cfg.root);
    if (latest.org !== cfg.org || latest.version <= cfg.policyVersion || latest.members.some((m) => m.device === cfg.device)) {
      throw new Error('team:not-member');
    }
    return removed();
  }
  const response = syncResponseSchema.parse(raw);
  const policy = verifyPolicy(response.policy, cfg.root);
  if (policy.org !== cfg.org) throw new Error('team:bad-policy');
  if (policy.version < cfg.policyVersion) throw new Error('team:rollback');
  const me = policy.members.find((member) => member.device === cfg.device);
  if (!me) return removed();
  const teamKey = unwrapKey(me.key, cfg.box, policy.org, policy.epoch, cfg.device);
  if (me.permission !== 'admin') cfg.rootKey = undefined;
  else if (me.root && !cfg.rootKey) cfg.rootKey = unwrapRoot(me.root, cfg.box, policy.org, cfg.device, cfg.root);
  cfg.hasRecovery = policy.members.some((m) => m.recovery);
  return { cfg, ep, response, policy, me, teamKey, signal };
}

async function syncOnce(db: Kysely<Database>, crypto: MasterCrypto, teamId: string, signal: AbortSignal): Promise<HubSyncResult> {
  const session = await open(db, crypto, teamId, signal);
  if (typeof session === 'string') return emptyResult(session);
  const { cfg, ep, policy, me, teamKey, response } = session;
  const result = await syncItems(db, crypto, {
    teamId,
    remote: remoteItems(response.items, policy, teamKey, await appliedRevisions(db, teamId)),
    hashKey: Buffer.from(cfg.hashKey, 'base64url'),
    conflicts: 'keep-copy',
    canWrite: allows(me.permission, 'write'),
    canDelete: allows(me.permission, 'delete'),
    write: async (payload, parent) => {
      signal.throwIfAborted();
      const { kind, id, updatedAt, fields } = payload;
      const content = payload.deleted ? null : itemContent(kind, id, { kind, id, updatedAt, fields });
      const item = sealItem(teamKey, { id: cfg.device, sign: cfg.sign }, { org: policy.org, kind, id, parent, epoch: policy.epoch }, content);
      try {
        const acknowledgement = await hubRequest<{ rev?: unknown } | null>(ep, 'PUT', '/v1/items', { body: item, auth: auth(cfg), signal });
        if (acknowledgement?.rev !== item.envelope.rev) throw new Error('team:bad-item');
        return item.envelope.rev;
      } catch (error) {
        const code = (error as Error).message;
        if (code === 'team:conflict') return 'conflict';
        if (code === 'team:forbidden') return 'forbidden';
        throw error;
      }
    },
  });
  const permissionChanged = cfg.permission !== me.permission;
  cfg.policyVersion = policy.version;
  cfg.permission = me.permission;
  if (response.addresses) cfg.alternatives = alternativeUrls(cfg.url, response.addresses);
  await saveConfig(db, crypto, teamId, cfg, { name: policy.name });
  return { ...result, status: 'member', requests: response.requests.length, permissionChanged };
}

async function syncLocked(db: Kysely<Database>, crypto: MasterCrypto, teamId: string, signal: AbortSignal): Promise<HubSyncResult> {
  const first = await syncOnce(db, crypto, teamId, signal);
  if (first.conflicts === 0) return first;
  // Someone else changed an item first: the second pass sees both versions.
  const second = await syncOnce(db, crypto, teamId, signal);
  const issues = new Map([...first.issues, ...second.issues].map((issue) => [`${issue.reason}:${issue.kind}:${issue.id}:${issue.file}`, issue]));
  return { ...second, permissionChanged: first.permissionChanged || second.permissionChanged, received: first.received + second.received, sent: first.sent + second.sent, deleted: first.deleted + second.deleted, issues: [...issues.values()] };
}

export function syncHub(db: Kysely<Database>, crypto: MasterCrypto, teamId: string): Promise<HubSyncResult> {
  return withHubTeamLock((signal) => syncLocked(db, crypto, teamId, signal));
}

// ---------------------------------------------------------------------------------------
// Members

export interface HubMembers {
  isAdmin: boolean;
  invite: string;
  hasRecovery: boolean;
  members: Array<{ device: string; name: string; permission: Permission; self: boolean }>;
  requests: Array<{ device: string; name: string; code: string }>;
}

export function hubMembers(db: Kysely<Database>, crypto: MasterCrypto, teamId: string): Promise<HubMembers> {
  return withHubTeamLock(async (signal) => {
    const session = await open(db, crypto, teamId, signal);
    if (typeof session === 'string') throw new Error(`team:${session}`);
    const { cfg, policy, response } = session;
    return {
      isAdmin: !!cfg.rootKey,
      invite: inviteLink(cfg.url, cfg.fp, cfg.alternatives),
      hasRecovery: !!cfg.hasRecovery,
      members: policy.members.filter((m) => !m.recovery).map((m) => ({ device: m.device, name: m.name, permission: m.permission, self: m.device === cfg.device })),
      requests: cfg.rootKey ? response.requests.map((r) => ({ device: r.device, name: r.name, code: joinCode(r, cfg.fp, cfg.root, cfg.org) })) : [],
    };
  });
}

/** Signs and uploads the next policy; a new epoch re-encrypts and re-signs every item. */
async function publishPolicy(db: Kysely<Database>, session: Session, members: Member[], options: { rotate: boolean; reject?: JoinRequest[] }): Promise<void> {
  const { cfg, ep, policy, response, teamKey, signal } = session;
  if (!cfg.rootKey) throw new Error('team:forbidden');
  const epoch = options.rotate ? policy.epoch + 1 : policy.epoch;
  const key = options.rotate ? newTeamKey() : teamKey;
  const rootKey = cfg.rootKey;
  const next: Policy = {
    ...policy,
    version: policy.version + 1,
    epoch,
    // Every admin can sign the member list; nobody else holds the root key.
    members: members.map(({ root, ...m }) => ({
      ...m,
      key: options.rotate ? wrapKey(key, m.box, policy.org, epoch, m.device) : m.key,
      root: m.permission === 'admin' ? root ?? wrapRoot(rootKey, m.box, policy.org, m.device) : undefined,
    })),
  };
  let items: WireItem[] | undefined;
  if (options.rotate) {
    const snapshot = remoteItems(response.items, policy, teamKey, await appliedRevisions(db, cfg.org));
    // Rotation must never re-sign a stale item as a new revision or drop an unverifiable item.
    if (snapshot.invalid.length) throw new Error('team:bad-item');
    items = [...snapshot.items.values()].map(({ kind, id, rev, deleted, updatedAt, fields }) => {
      const base = { org: policy.org, kind, id, parent: rev, epoch };
      return sealItem(key, { id: cfg.device, sign: cfg.sign }, base, deleted ? null : { kind, id, updatedAt, fields });
    });
  }
  await hubRequest(ep, 'POST', '/v1/policy', { body: { policy: signPolicy(cfg.rootKey, next), items, reject: options.reject }, auth: auth(cfg), signal });
}

type AdminAction =
  | { type: 'approve'; device: string; permission: Permission; code: string }
  | { type: 'reject'; device: string }
  | { type: 'permission'; device: string; permission: Permission }
  | { type: 'remove'; device: string };

export function hubAdmin(db: Kysely<Database>, crypto: MasterCrypto, teamId: string, action: AdminAction, confirmed?: JoinRequest | Member): Promise<HubSyncResult> {
  return withHubTeamLock(async (signal) => {
    // Send local changes first: a rotation re-signs exactly what is on the server.
    await syncLocked(db, crypto, teamId, signal);
    const session = await open(db, crypto, teamId, signal);
    if (typeof session === 'string') throw new Error(`team:${session}`);
    const { policy, response, cfg } = session;
    if (action.device === cfg.device) throw new Error('team:forbidden');
    const member = policy.members.find((m) => m.device === action.device && !m.recovery);
    const request = response.requests.find((r) => r.device === action.device);
    const target = action.type === 'approve' || action.type === 'reject' ? request : member;
    if (confirmed && !isDeepStrictEqual(confirmed, target)) throw new Error('team:share-changed');
    switch (action.type) {
      case 'approve': {
        if (!request || member) throw new Error('team:not-found');
        // The admin compared the code shown earlier: the keys must still be the ones behind it.
        if (joinCode(request, cfg.fp, cfg.root, cfg.org) !== action.code) throw new Error('team:code-changed');
        // One place stays free so the recovery code can always add a new Mac.
        if (policy.members.length >= MAX_MEMBERS - 1) throw new Error('team:team-full');
        const added: Member = { ...request, permission: action.permission, key: wrapKey(session.teamKey, request.box, policy.org, policy.epoch, request.device) };
        await publishPolicy(db, session, [...policy.members, added], { rotate: false });
        break;
      }
      case 'reject':
        if (!request || member) throw new Error('team:not-found');
        await publishPolicy(db, session, policy.members, { rotate: false, reject: [request] });
        break;
      case 'permission': {
        if (!member) throw new Error('team:not-found');
        const members = policy.members.map((m) => (m.device === action.device ? { ...m, permission: action.permission } : m));
        await publishPolicy(db, session, members, { rotate: !allows(action.permission, member.permission) });
        break;
      }
      case 'remove':
        if (!member) throw new Error('team:not-found');
        await publishPolicy(db, session, policy.members.filter((m) => m.device !== action.device), { rotate: true });
        break;
    }
    return syncLocked(db, crypto, teamId, signal);
  });
}

/** A new recovery code to show the admin. Nothing changes until it is activated. */
export async function draftRecoveryCode(db: Kysely<Database>, crypto: MasterCrypto, teamId: string): Promise<{ code: string }> {
  const cfg = await loadConfig(db, crypto, teamId);
  if (!cfg.rootKey) throw new Error('team:forbidden');
  return { code: newRecoveryCode(cfg.org, cfg.root) };
}

/**
 * Activates a recovery code the admin has stored; an older code stops working. The code is
 * never stored on this Mac.
 */
export function activateRecoveryCode(db: Kysely<Database>, crypto: MasterCrypto, teamId: string, code: string): Promise<void> {
  return withHubTeamLock(async (signal) => {
    await syncLocked(db, crypto, teamId, signal);
    const session = await open(db, crypto, teamId, signal);
    if (typeof session === 'string') throw new Error(`team:${session}`);
    const { policy, teamKey, cfg } = session;
    if (!recoveryMatches(code, cfg.org, cfg.root)) throw new Error('team:wrong-recovery-code');
    const rk = recoveryKeys(code);
    const others = policy.members.filter((m) => !m.recovery);
    const replacing = others.length !== policy.members.length;
    const entry: Member = { device: rk.device, name: 'Recovery code', sign: rk.sign.pub, box: rk.box.pub, permission: 'admin', recovery: true, key: wrapKey(teamKey, rk.box.pub, policy.org, policy.epoch, rk.device) };
    // Dropping the old code's entry needs a new team key, like removing a member.
    await publishPolicy(db, session, [...others, entry], { rotate: replacing });
    await syncLocked(db, crypto, teamId, signal);
  });
}

/**
 * A new Mac takes over the team with the recovery code: it signs itself in as admin with the
 * keys derived from the code. The lost Macs stay members until an admin removes them.
 */
export async function restoreHub(
  db: Kysely<Database>,
  crypto: MasterCrypto,
  input: { url: string; fp: string; code: string; deviceName?: string }
): Promise<{ id: string }> {
  if (!crypto.isUnlocked()) throw new Error('team:locked');
  const ep = await pinned(input.url, input.fp);
  const info = infoSchema.parse(await hubRequest(ep, 'GET', '/v1/info'));
  if (!info.claimed || !info.org || !info.root) throw new Error('team:not-claimed');
  if (!recoveryMatches(input.code, info.org, info.root)) throw new Error('team:wrong-recovery-code');
  const rk = recoveryKeys(input.code);
  const recovery = { device: rk.device, sign: rk.sign };
  const raw = await hubRequest(ep, 'GET', '/v1/sync', { auth: recovery }).catch((error: Error) => {
    throw new Error(error.message === 'team:unknown-device' || error.message === 'team:not-member' ? 'team:wrong-recovery-code' : error.message);
  });
  const policy = verifyPolicy(syncResponseSchema.parse(raw).policy, info.root);
  const entry = policy.members.find((m) => m.device === rk.device && m.recovery && m.permission === 'admin' && m.root);
  if (policy.org !== info.org || !entry?.root) throw new Error('team:wrong-recovery-code');
  const teamKey = unwrapKey(entry.key, rk.box, policy.org, policy.epoch, rk.device);
  const rootKey = unwrapRoot(entry.root, rk.box, policy.org, rk.device, policy.root);
  await existingTeam(db, crypto, policy.org);

  const sign = newSigningKey();
  const box = newBoxKey();
  const device = randomUUID();
  const deviceName = (input.deviceName || os.hostname()).slice(0, 100);
  const next: Policy = {
    ...policy,
    version: policy.version + 1,
    members: [...policy.members, {
      device, name: deviceName, sign: sign.pub, box: box.pub, permission: 'admin',
      key: wrapKey(teamKey, box.pub, policy.org, policy.epoch, device), root: wrapRoot(rootKey, box.pub, policy.org, device),
    }],
  };
  await hubRequest(ep, 'POST', '/v1/policy', { body: { policy: signPolicy(rootKey, next) }, auth: recovery });
  const cfg: HubConfig = {
    ...ep, alternatives: alternativeUrls(ep.url, info.addresses), org: policy.org, root: policy.root, device, deviceName, sign, box, rootKey, hasRecovery: true,
    hashKey: randomBytes(32).toString('base64url'), policyVersion: next.version, status: 'member', permission: 'admin', joinCode: '',
  };
  await insertTeam(db, crypto, policy.name, cfg);
  return { id: policy.org };
}

// ---------------------------------------------------------------------------------------

export interface HubTeam {
  id: string;
  name: string;
  url: string;
  status: HubConfig['status'] | 'needs-join';
  permission: Permission | null;
  isAdmin: boolean;
  hasRecovery: boolean;
  joinCode: string;
  deviceName: string;
  last_synced_at: number | null;
  last_error: string | null;
}

export async function listHubTeams(db: Kysely<Database>, crypto: MasterCrypto): Promise<HubTeam[]> {
  const rows = await db.selectFrom('team_vaults').selectAll().where('hub_url', 'is not', null).orderBy('name').execute();
  return rows.map((row) => {
    const cfg = row.hub_config_encrypted && crypto.isUnlocked() ? (JSON.parse(crypto.decrypt(row.hub_config_encrypted)) as HubConfig) : null;
    return {
      id: row.id, name: row.name, url: row.hub_url!, status: cfg?.status ?? 'needs-join', permission: cfg?.permission ?? null,
      isAdmin: !!cfg?.rootKey, hasRecovery: !!cfg?.hasRecovery, joinCode: cfg?.joinCode ?? '', deviceName: cfg?.deviceName ?? '',
      last_synced_at: row.last_synced_at, last_error: row.last_error,
    };
  });
}

/** Permission of this Mac in a team server team, or null for device sync folders. */
export async function hubPermission(db: Kysely<Database>, crypto: MasterCrypto, teamId: string): Promise<Permission | null | 'none'> {
  const row = await db.selectFrom('team_vaults').select(['hub_url']).where('id', '=', teamId).executeTakeFirst();
  if (!row?.hub_url) return null;
  const cfg = await loadConfig(db, crypto, teamId).catch(() => null);
  return cfg?.status === 'member' && cfg.permission ? cfg.permission : 'none';
}

