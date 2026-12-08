/**
 * OwnShell team server protocol. Shared by the desktop app and the hub.
 *
 * Trust model:
 * - The team owner holds the root signing key. A policy signed with it lists every member
 *   device (signing and box key), its permission and the team key wrapped for that device.
 *   The hub stores the policy but cannot change it.
 * - Items are encrypted with the team key (AES-256-GCM) and signed by the writing device.
 *   The hub checks permissions and order before it stores an item; every client checks the
 *   signature and the author's permission again, so the hub cannot forge or read items.
 * - Removing a member or lowering a permission starts a new epoch: new team key, every item
 *   re-encrypted and re-signed by the owner.
 * - Every admin gets the root signing key wrapped for its device, so any admin can manage
 *   the team. A recovery code is an admin entry whose keys are derived from the code: with
 *   it, a new Mac can take over the team when every admin Mac is lost.
 */
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  randomUUID,
  sign,
  verify,
} from 'node:crypto';
import { z } from 'zod';

export const PROTOCOL = 2;
export const PROTOCOL_HEADER = 'x-ownshell-protocol';
export const DEFAULT_PORT = 7464;
export const DISCOVER_MESSAGE = `ownshell-hub-discover/${PROTOCOL}`;
export const MAX_ITEM_DATA = 512 * 1024; // base64url of one sealed item
export const MAX_MEMBERS = 200;
export const MAX_PENDING = 20;
export const MAX_ITEMS = 5000;
/** All stored items together: a key rotation re-uploads them in one request (hub limit 64 MiB). */
export const MAX_TEAM_BYTES = 48 * 1024 * 1024;
export const MAX_HISTORY_ITEMS = 100_000;
export const PENDING_TTL_MS = 60 * 60_000;
export const MAX_PENDING_PER_ADDRESS = 3;
export const AUTH_WINDOW_MS = 5 * 60_000;
export const AUTH_HEADERS = { device: 'x-ownshell-device', time: 'x-ownshell-time', sig: 'x-ownshell-sig' } as const;

export const KINDS = ['key', 'host', 'snippet', 'credential'] as const;
export type Kind = (typeof KINDS)[number];
export const PERMISSIONS = ['read', 'write', 'delete', 'admin'] as const;
export type Permission = (typeof PERMISSIONS)[number];
const RANK: Record<Permission, number> = { read: 0, write: 1, delete: 2, admin: 3 };
/** delete includes write, admin includes everything. */
export const allows = (has: Permission, need: Permission) => RANK[has] >= RANK[need];

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const uuid = z.string().regex(new RegExp(`^${UUID}$`));
const key32 = z.string().regex(/^[A-Za-z0-9_-]{43}$/); // 32 raw bytes, base64url
const b64u = (max: number) => z.string().max(max).regex(/^[A-Za-z0-9_-]*$/);
const ITEM_REVISION = new RegExp(`^[1-9][0-9]{0,14}:${UUID}$`);
export const itemRevisionSchema = z.string().regex(ITEM_REVISION);

export function itemRevisionNumber(rev: string | null | undefined): number {
  return rev && ITEM_REVISION.test(rev) ? Number(rev.slice(0, rev.indexOf(':'))) : 0;
}

export function nextItemRevision(parent: string | null | undefined): string {
  return itemRevisionSchema.parse(`${itemRevisionNumber(parent) + 1}:${randomUUID()}`);
}

export const toB64u = (bytes: Buffer) => bytes.toString('base64url');
const fromB64u = (text: string) => Buffer.from(text, 'base64url');
export const sha256 = (data: string | Buffer) => toB64u(createHash('sha256').update(data).digest());

/** JSON with sorted keys and no undefined values: the exact bytes that get signed. */
export function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  const object = value as Record<string, unknown>;
  const keys = Object.keys(object).filter((key) => object[key] !== undefined).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonical(object[key])}`).join(',')}}`;
}

// ---------------------------------------------------------------------------------------
// Keys and signatures (Ed25519 for signing, X25519 for key wrapping; raw keys as base64url)

export interface KeyPair {
  pub: string;
  priv: string;
}

function newPair(type: 'ed25519' | 'x25519'): KeyPair {
  const { publicKey, privateKey } = generateKeyPairSync(type as 'ed25519');
  return { pub: publicKey.export({ format: 'jwk' }).x!, priv: privateKey.export({ format: 'jwk' }).d! };
}
export const newSigningKey = () => newPair('ed25519');
const PKCS8_PREFIX = { ed25519: '302e020100300506032b657004220420', x25519: '302e020100300506032b656e04220420' };
function pairFromSeed(type: 'ed25519' | 'x25519', seed: Buffer): KeyPair {
  const key = createPrivateKey({ key: Buffer.concat([Buffer.from(PKCS8_PREFIX[type], 'hex'), seed]), format: 'der', type: 'pkcs8' });
  return { pub: createPublicKey(key).export({ format: 'jwk' }).x!, priv: key.export({ format: 'jwk' }).d! };
}
export const newBoxKey = () => newPair('x25519');
const publicKey = (crv: 'Ed25519' | 'X25519', x: string) => createPublicKey({ key: { kty: 'OKP', crv, x }, format: 'jwk' });
const privateKey = (crv: 'Ed25519' | 'X25519', pair: KeyPair) =>
  createPrivateKey({ key: { kty: 'OKP', crv, x: pair.pub, d: pair.priv }, format: 'jwk' });

export function signText(key: KeyPair, text: string): string {
  return toB64u(sign(null, Buffer.from(text), privateKey('Ed25519', key)));
}

export function verifyText(pub: string, text: string, signature: string): boolean {
  try {
    return verify(null, Buffer.from(text), publicKey('Ed25519', pub), fromB64u(signature));
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------------------
// Symmetric sealing: iv (12) | ciphertext | tag (16), base64url

function seal(key: Buffer, plaintext: Buffer, aad: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(aad));
  return toB64u(Buffer.concat([iv, cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]));
}

function unseal(key: Buffer, sealed: string, aad: string): Buffer {
  const bytes = fromB64u(sealed);
  if (bytes.length < 28) throw new Error('team:bad-item');
  const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
  decipher.setAAD(Buffer.from(aad));
  decipher.setAuthTag(bytes.subarray(bytes.length - 16));
  return Buffer.concat([decipher.update(bytes.subarray(12, bytes.length - 16)), decipher.final()]);
}

// ---------------------------------------------------------------------------------------
// Team key wrapping: ephemeral X25519 + HKDF-SHA256 + AES-256-GCM, bound to team, epoch, device

const wrappedSchema = z.object({ eph: key32, data: b64u(200) });
export type Wrapped = z.infer<typeof wrappedSchema>;
const wrapAad = (org: string, epoch: number, device: string) => `ownshell-wrap:${PROTOCOL}:${org}:${epoch}:${device}`;

function wrapSecret(shared: Buffer, eph: string, box: string): Buffer {
  return Buffer.from(hkdfSync('sha256', shared, Buffer.concat([fromB64u(eph), fromB64u(box)]), 'ownshell-wrap', 32));
}

export function wrapKey(teamKey: Buffer, boxPub: string, org: string, epoch: number, device: string): Wrapped {
  const eph = newBoxKey();
  const shared = diffieHellman({ privateKey: privateKey('X25519', eph), publicKey: publicKey('X25519', boxPub) });
  return { eph: eph.pub, data: seal(wrapSecret(shared, eph.pub, boxPub), teamKey, wrapAad(org, epoch, device)) };
}

export function unwrapKey(wrapped: Wrapped, box: KeyPair, org: string, epoch: number, device: string): Buffer {
  const shared = diffieHellman({ privateKey: privateKey('X25519', box), publicKey: publicKey('X25519', wrapped.eph) });
  const key = unseal(wrapSecret(shared, wrapped.eph, box.pub), wrapped.data, wrapAad(org, epoch, device));
  if (key.length !== 32) throw new Error('team:bad-policy');
  return key;
}

export const newTeamKey = () => randomBytes(32);

// The root signing key, wrapped for an admin device. Not bound to an epoch: it never changes.
export const wrapRoot = (root: KeyPair, boxPub: string, org: string, device: string): Wrapped =>
  wrapKey(fromB64u(root.priv), boxPub, org, 0, `root:${device}`);

export function unwrapRoot(wrapped: Wrapped, box: KeyPair, org: string, device: string, rootPub: string): KeyPair {
  const root = { pub: rootPub, priv: toB64u(unwrapKey(wrapped, box, org, 0, `root:${device}`)) };
  if (!verifyText(root.pub, 'ownshell-root-check', signText(root, 'ownshell-root-check'))) throw new Error('team:bad-policy');
  return root;
}

// ---------------------------------------------------------------------------------------
// Policy: the member list, signed by the team root key

const memberSchema = z.object({
  device: uuid,
  name: z.string().trim().min(1).max(100),
  sign: key32,
  box: key32,
  permission: z.enum(PERMISSIONS),
  key: wrappedSchema,
  root: wrappedSchema.optional(), // admins only
  recovery: z.literal(true).optional(), // the recovery code, not a device
});
export type Member = z.infer<typeof memberSchema>;

export const policySchema = z
  .object({
    protocol: z.literal(PROTOCOL),
    org: uuid,
    name: z.string().trim().min(1).max(100),
    version: z.number().int().min(1),
    epoch: z.number().int().min(1),
    root: key32,
    members: z.array(memberSchema).min(1).max(MAX_MEMBERS),
  })
  .refine((policy) => new Set(policy.members.map((m) => m.device)).size === policy.members.length, 'duplicate device');
export type Policy = z.infer<typeof policySchema>;
export const signedPolicySchema = z.object({ policy: policySchema, sig: b64u(100) });
export type SignedPolicy = z.infer<typeof signedPolicySchema>;

const policyText = (policy: Policy) => `ownshell-policy:${canonical(policy)}`;

export function signPolicy(root: KeyPair, policy: Policy): SignedPolicy {
  return { policy, sig: signText(root, policyText(policy)) };
}

/** Parses and verifies a signed policy against the team root key the client pinned. */
export function verifyPolicy(input: unknown, root: string): Policy {
  const parsed = signedPolicySchema.safeParse(input);
  if (!parsed.success || parsed.data.policy.root !== root) throw new Error('team:bad-policy');
  if (!verifyText(root, policyText(parsed.data.policy), parsed.data.sig)) throw new Error('team:bad-policy');
  return parsed.data.policy;
}

// ---------------------------------------------------------------------------------------
// Items

export const envelopeSchema = z.object({
  org: uuid,
  kind: z.enum(KINDS),
  id: uuid,
  parent: itemRevisionSchema.nullable(), // exact signed revision this change is based on
  rev: itemRevisionSchema,
  epoch: z.number().int().min(1),
  device: uuid,
  deleted: z.boolean(),
  hash: z.string().max(50), // sha256 of data; '' for a deletion
}).strict();
export type Envelope = z.infer<typeof envelopeSchema>;

export const wireItemSchema = z.object({
  envelope: envelopeSchema,
  sig: b64u(100),
  data: b64u(MAX_ITEM_DATA).nullable(),
}).strict();
export type WireItem = z.infer<typeof wireItemSchema>;

const itemText = (envelope: Envelope) => `ownshell-item:${canonical(envelope)}`;
const itemAad = (e: Pick<Envelope, 'org' | 'kind' | 'id' | 'epoch'>) => `ownshell-item:${PROTOCOL}:${e.org}:${e.kind}:${e.id}:${e.epoch}`;

export interface DeviceIdentity {
  id: string;
  sign: KeyPair;
}

/** Encrypts and signs one item; `content === null` writes a deletion. */
export function sealItem(
  teamKey: Buffer,
  device: DeviceIdentity,
  base: Pick<Envelope, 'org' | 'kind' | 'id' | 'parent' | 'epoch'>,
  content: unknown | null
): WireItem {
  const data = content === null ? null : seal(teamKey, Buffer.from(JSON.stringify(content)), itemAad(base));
  if (data !== null && data.length > MAX_ITEM_DATA) throw new Error('team:item-too-large');
  const envelope: Envelope = {
    ...base, rev: nextItemRevision(base.parent), device: device.id, deleted: data === null, hash: data === null ? '' : sha256(data),
  };
  return { envelope, sig: signText(device.sign, itemText(envelope)), data };
}

/**
 * Checks an item against the policy: right team and epoch, author is a member allowed to
 * do this, data matches its hash, signature valid. Returns the author.
 */
export function checkItem(item: WireItem, policy: Policy): Member {
  const { envelope } = item;
  const author = policy.members.find((member) => member.device === envelope.device);
  const fail = () => new Error('team:bad-item');
  if (envelope.org !== policy.org || envelope.epoch !== policy.epoch || !author) throw fail();
  if (itemRevisionNumber(envelope.rev) !== itemRevisionNumber(envelope.parent) + 1) throw fail();
  if (!allows(author.permission, envelope.deleted ? 'delete' : 'write')) throw fail();
  if (envelope.deleted ? item.data !== null || envelope.hash !== '' : item.data === null || sha256(item.data) !== envelope.hash) throw fail();
  if (!verifyText(author.sign, itemText(envelope), item.sig)) throw fail();
  return author;
}

export function openItem(teamKey: Buffer, item: WireItem): unknown {
  if (item.data === null) return null;
  return JSON.parse(unseal(teamKey, item.data, itemAad(item.envelope)).toString('utf8'));
}

// ---------------------------------------------------------------------------------------
// Request authentication: every request after joining is signed by the device key

export const requestText = (method: string, path: string, time: string, body: string) =>
  `ownshell-request:${method.toUpperCase()} ${path}\n${time}\n${sha256(body)}`;

// ---------------------------------------------------------------------------------------
// Codes people compare or type

const BASE32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // Crockford: no I, L, O, U

function base32(bytes: Buffer, length: number): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5 && out.length < length) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
    value &= 0xff;
  }
  return out;
}

const group = (code: string) => code.match(/.{1,4}/g)!.join('-');
export const normalizeCode = (code: string) =>
  code.toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');

// Last 8 characters of a recovery code: which team it belongs to, so a server cannot pass off
// another team (with its own root key) as the one being restored.
const recoveryCheck = (org: string, root: string) =>
  base32(createHash('sha256').update(`ownshell-recovery-team:${org}:${root}`).digest(), 8);

/** 160-bit secret plus the team check. Shown once; only the keys derived from it are stored. */
export const newRecoveryCode = (org: string, root: string) => group(base32(randomBytes(20), 32) + recoveryCheck(org, root));

export function recoveryMatches(code: string, org: string, root: string): boolean {
  const normalized = normalizeCode(code);
  return normalized.length === 40 && normalized.slice(32) === recoveryCheck(org, root);
}

export function recoveryKeys(code: string): { device: string; sign: KeyPair; box: KeyPair } {
  const secret = normalizeCode(code).slice(0, 32);
  const derive = (label: string) => Buffer.from(hkdfSync('sha256', secret, 'ownshell-recovery', label, 32));
  const id = derive('device').subarray(0, 16);
  id[6] = (id[6] & 0x0f) | 0x40;
  id[8] = (id[8] & 0x3f) | 0x80;
  const hex = id.toString('hex');
  const device = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  return { device, sign: pairFromSeed('ed25519', derive('sign')), box: pairFromSeed('x25519', derive('box')) };
}

/** 80-bit one-time code the hub prints while nobody owns it yet. */
export const newSetupCode = () => group(base32(randomBytes(10), 16));

/**
 * Proof that the owner knows the setup code, bound to the hub certificate the owner sees.
 * A machine in between has another certificate, so it can neither reuse nor relay the proof.
 */
export function claimProof(setupCode: string, certFingerprint: string, body: string): string {
  return toB64u(createHmac('sha256', normalizeCode(setupCode)).update(`ownshell-claim:${certFingerprint}:${sha256(body)}`).digest());
}

/**
 * Code the new device and the admin compare before the admin approves it. It covers the
 * device keys, the hub certificate and the team root key as each side sees them; 40 bits,
 * so an attacker in between cannot find matching keys while the person waits.
 */
export function joinCode(device: { sign: string; box: string }, certFingerprint: string, root: string, org: string): string {
  const digest = createHash('sha256').update(`ownshell-join:${org}:${root}:${certFingerprint}:${device.sign}:${device.box}`).digest();
  return group(base32(digest, 8));
}

// ---------------------------------------------------------------------------------------
// Invite links: ownshell-team://host:port?fp=<certificate sha256>

/** Invite for other devices: the address, more addresses of the same server (e.g. its VPN address) and the certificate. */
export function inviteLink(url: string, certFingerprint: string, alternatives: string[] = []): string {
  const { host } = new URL(url);
  const alt = alternatives.map((u) => new URL(u).hostname).join(',');
  return `ownshell-team://${host}?fp=${certFingerprint}${alt ? `&alt=${alt}` : ''}`;
}

const hostPattern = /^[A-Za-z0-9.-]{1,253}$/;

/** Other addresses of the same server as URLs with its port, without the one already used. */
export function alternativeUrls(url: string, addresses: string[] | undefined): string[] {
  const { hostname, port } = new URL(url);
  return [...new Set(addresses ?? [])].filter((a) => hostPattern.test(a) && a !== hostname).slice(0, 8).map((a) => `https://${a}:${port || DEFAULT_PORT}`);
}

/** Accepts an invite link, https://host:port or host[:port]. */
export function parseInvite(text: string): { url: string; fp: string | null; alternatives: string[] } | null {
  const raw = text.trim();
  if (!raw || raw.length > 500) return null;
  try {
    const parsed = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw.replace(/^ownshell-team:/i, 'https:') : `https://${raw}`);
    if (parsed.protocol !== 'https:' || !parsed.hostname || parsed.username || parsed.password) return null;
    const fp = parsed.searchParams.get('fp');
    if (fp !== null && !/^[A-Za-z0-9_-]{43}$/.test(fp)) return null;
    const url = `https://${parsed.hostname.includes(':') && !parsed.hostname.startsWith('[') ? `[${parsed.hostname}]` : parsed.hostname}:${parsed.port || DEFAULT_PORT}`;
    return { url, fp, alternatives: alternativeUrls(url, parsed.searchParams.get('alt')?.split(',')) };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------------------
// Hub responses

export const infoSchema = z.object({
  ownshellHub: z.literal(PROTOCOL),
  name: z.string().max(100),
  claimed: z.boolean(),
  org: uuid.nullable(),
  root: key32.nullable(),
  teamName: z.string().max(100).nullable(),
  addresses: z.array(z.string().max(253)).max(8).optional(), // every address of this server, e.g. LAN and VPN
});
export type HubInfo = z.infer<typeof infoSchema>;

export const discoverReplySchema = z.object({
  ownshellHub: z.literal(PROTOCOL),
  name: z.string().max(100),
  port: z.number().int().min(1).max(65535),
  fp: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  claimed: z.boolean(),
  teamName: z.string().max(100).nullable(),
  address: z.string().max(253).regex(/^[A-Za-z0-9.-]+$/).nullable().optional(), // set when the server runs behind NAT
});

export const joinRequestSchema = z.object({
  device: uuid,
  name: z.string().trim().min(1).max(100),
  sign: key32,
  box: key32,
});
export type JoinRequest = z.infer<typeof joinRequestSchema>;

export const syncResponseSchema = z.object({
  policy: signedPolicySchema,
  items: z.array(wireItemSchema).max(MAX_ITEMS),
  history: z.array(wireItemSchema).max(MAX_HISTORY_ITEMS).optional(),
  requests: z.array(joinRequestSchema).max(MAX_PENDING),
  addresses: z.array(z.string().max(253)).max(8).optional(),
});
export type SyncResponse = z.infer<typeof syncResponseSchema>;

export const statusResponseSchema = z.object({ status: z.enum(['pending', 'member', 'unknown']) });
export const policyResponseSchema = z.object({ policy: signedPolicySchema });

export const claimBodySchema = z.object({ policy: signedPolicySchema });
export const policyBodySchema = z.object({
  policy: signedPolicySchema,
  items: z.array(wireItemSchema).max(MAX_ITEMS).optional(), // required when the epoch changes
  reject: z.array(joinRequestSchema).max(MAX_PENDING).optional(), // exact join requests to drop
});
