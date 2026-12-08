/**
 * Team vault folder format. The folder comes from a sync tool and is untrusted input:
 * names, sizes and types are checked before anything is parsed, symlinks are refused,
 * and every item is authenticated (AES-256-GCM, AAD = team id, kind and id).
 *
 *   <folder>/ownshell-team.json        { format, teamId, name, salt, check }
 *   <folder>/items/<kind>-<uuid>.json  { format, iv, tag, data }
 */
import { createCipheriv, createDecipheriv, createHmac, randomBytes, randomUUID, scryptSync } from 'crypto';
import { constants as fsConstants, promises as fs } from 'fs';
import path from 'path';
import { z } from 'zod';
import type { TeamItemKind } from '@ownshell/core';
import { itemRevisionNumber, itemRevisionSchema, nextItemRevision } from '@ownshell/sync-protocol';

export const TEAM_FORMAT = 2;
export const META_FILE = 'ownshell-team.json';
export const ITEMS_DIR = 'items';
export const MAX_ITEM_BYTES = 256 * 1024;
export const MAX_META_BYTES = 4 * 1024;
export const MAX_ITEMS = 5000;
export const TEAM_KINDS: readonly TeamItemKind[] = ['key', 'host', 'snippet', 'credential'];

// Fixed parameters: never read from the folder, so a tampered file cannot make scrypt eat memory.
const SCRYPT = { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const CHECK_TEXT = 'ownshell-team-vault';
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
export const UUID_RE = new RegExp(`^${UUID}$`);
const ITEM_FILE_RE = new RegExp(`^(host|key|snippet|credential)-(${UUID})\\.json$`);

const b64 = (length: number) =>
  z.string().max(Math.ceil(length / 3) * 4 + 4).refine((v) => Buffer.from(v, 'base64').length === length);
const sealedSchema = z.object({
  format: z.literal(TEAM_FORMAT),
  iv: b64(12),
  tag: b64(16),
  data: z.string().max(MAX_ITEM_BYTES * 2),
});
const metaSchema = z.object({
  format: z.literal(TEAM_FORMAT),
  teamId: z.string().regex(UUID_RE),
  name: z.string().trim().min(1).max(100),
  salt: b64(32),
  check: sealedSchema,
});
export type TeamMeta = z.infer<typeof metaSchema>;

const str = (max: number) => z.string().max(max);
const optStr = (max: number) => z.string().max(max).nullable();
const id = z.string().regex(UUID_RE);
export const fieldSchemas = {
  key: z.object({
    label: str(200),
    type: z.enum(['rsa', 'ed25519']),
    public_key: str(16_000),
    private_key: str(64_000),
    passphrase: optStr(1000),
  }),
  host: z.object({
    label: str(200),
    hostname: str(255),
    port: z.number().int().min(1).max(65535),
    username: str(255),
    auth_type: z.enum(['password', 'key']),
    password: optStr(1000),
    key_id: id.nullable(),
    jump_host_id: id.nullable(),
    connection_type: z.enum(['ssh', 'sftp_only']),
    persistent_session: z.union([z.literal(0), z.literal(1)]),
  }),
  snippet: z.object({ label: str(200), command: str(64_000), category: optStr(200) }),
  credential: z.object({
    title: str(200),
    username: optStr(500),
    password: str(10_000),
    url: optStr(2000),
    notes: optStr(64_000),
    tags: optStr(4000),
  }),
} as const;
export type TeamFields = { [K in TeamItemKind]: z.infer<(typeof fieldSchemas)[K]> };

export function parseTeamFields(kind: TeamItemKind, fields: unknown): TeamFields[TeamItemKind] {
  const parsed = fieldSchemas[kind].safeParse(fields);
  if (parsed.success) return parsed.data;
  const tooLarge = parsed.error.issues.some((issue) => issue.code === 'too_big' && issue.origin === 'string');
  throw new Error(tooLarge ? 'team:item-too-large' : 'team:item-invalid');
}

const payloadSchema = z.object({
  kind: z.enum(['host', 'key', 'snippet', 'credential']),
  id,
  rev: itemRevisionSchema,
  updatedAt: z.number().int().nonnegative(),
  deleted: z.literal(true).optional(),
  fields: z.unknown().optional(),
});
export type TeamPayload = {
  kind: TeamItemKind;
  id: string;
  rev: string;
  updatedAt: number;
  deleted?: true;
  fields?: TeamFields[TeamItemKind];
};

export function nextFolderRevision(appliedRev: string | null | undefined, remoteRev?: string): string {
  return nextItemRevision(itemRevisionNumber(appliedRev) > itemRevisionNumber(remoteRev) ? appliedRev : remoteRev);
}

/** An accepted revision can only be replaced by a higher revision number. */
export function isStaleFolderRevision(incomingRev: string, appliedRev: string | undefined): boolean {
  return appliedRev !== undefined && incomingRev !== appliedRev &&
    itemRevisionNumber(incomingRev) <= itemRevisionNumber(appliedRev);
}

function parsePayload(input: unknown): TeamPayload {
  const parsed = payloadSchema.safeParse(input);
  if (!parsed.success) throw new Error('team:item-invalid');
  const payload = parsed.data;
  return { ...payload, fields: payload.deleted ? undefined : parseTeamFields(payload.kind, payload.fields) };
}

export function deriveTeamKey(password: string, salt: string): Buffer {
  return scryptSync(password.normalize('NFC'), Buffer.from(salt, 'base64'), 32, SCRYPT);
}

function seal(key: Buffer, plaintext: string, aad: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(aad));
  const data = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return {
    format: TEAM_FORMAT,
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: data.toString('base64'),
  } as const;
}

function open(key: Buffer, sealed: z.infer<typeof sealedSchema>, aad: string): string {
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(sealed.iv, 'base64'));
  decipher.setAAD(Buffer.from(aad));
  decipher.setAuthTag(Buffer.from(sealed.tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(sealed.data, 'base64')), decipher.final()]).toString('utf8');
}

const metaAad = (teamId: string, name: string, salt: string) => `meta:${TEAM_FORMAT}:${teamId}:${salt}:${name}`;
const itemAad = (teamId: string, kind: TeamItemKind, itemId: string) => `item:${TEAM_FORMAT}:${teamId}:${kind}:${itemId}`;

/** HMAC of the shared fields, stored locally to notice edits without keeping secrets in plain hashes. */
export function fieldsHash(key: Buffer, kind: TeamItemKind, fields: unknown): string {
  return createHmac('sha256', key).update(`${kind}\0${JSON.stringify(fields)}`).digest('base64');
}

/** Reads a regular file (no symlink) of at most `max` bytes. */
async function readBounded(file: string, max: number): Promise<string> {
  const handle = await fs.open(file, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw new Error('not a file');
    if (stat.size > max) throw new Error('file too large');
    return await handle.readFile('utf8');
  } finally {
    await handle.close();
  }
}

async function assertRealDir(dir: string): Promise<void> {
  const stat = await fs.lstat(dir);
  if (!stat.isDirectory()) throw new Error('team:not-a-folder');
}

/** Writes via an exclusive temp file and rename, so readers never see half a file. */
async function writeAtomic(file: string, content: string, exclusive = false): Promise<void> {
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${randomUUID()}.tmp`);
  await fs.writeFile(tmp, content, { flag: 'wx', mode: 0o600 });
  try {
    if (exclusive) await fs.link(tmp, file); // fails if the file exists: no clobbering
    else await fs.rename(tmp, file);
  } finally {
    await fs.rm(tmp, { force: true });
  }
}

export async function readMeta(folder: string): Promise<TeamMeta> {
  await assertRealDir(folder);
  let raw: string;
  try {
    raw = await readBounded(path.join(folder, META_FILE), MAX_META_BYTES);
  } catch {
    throw new Error('team:no-vault');
  }
  const contents = safeJson(raw);
  if (contents && typeof contents === 'object' && 'format' in contents &&
      typeof contents.format === 'number' && contents.format !== TEAM_FORMAT) {
    throw new Error('team:incompatible-version');
  }
  const parsed = metaSchema.safeParse(contents);
  if (!parsed.success) throw new Error('team:damaged');
  return parsed.data;
}

/** Returns the team key, or throws if the password is wrong. */
export function unlockMeta(meta: TeamMeta, password: string): Buffer {
  const key = deriveTeamKey(password, meta.salt);
  try {
    if (open(key, meta.check, metaAad(meta.teamId, meta.name, meta.salt)) === CHECK_TEXT) return key;
  } catch {
    // fall through
  }
  throw new Error('team:wrong-password');
}

/** Creates a new team vault; refuses a folder that already has one. */
export async function createMeta(folder: string, name: string, password: string): Promise<{ meta: TeamMeta; key: Buffer }> {
  await assertRealDir(folder);
  const teamId = randomUUID();
  const salt = randomBytes(32).toString('base64');
  const key = deriveTeamKey(password, salt);
  const meta: TeamMeta = { format: TEAM_FORMAT, teamId, name: name.trim(), salt, check: seal(key, CHECK_TEXT, metaAad(teamId, name.trim(), salt)) };
  try {
    await writeAtomic(path.join(folder, META_FILE), `${JSON.stringify(meta, null, 2)}\n`, true);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('team:exists');
    throw error;
  }
  await fs.mkdir(path.join(folder, ITEMS_DIR), { recursive: true });
  return { meta, key };
}

export interface RemoteItems {
  items: Map<string, TeamPayload>; // key `${kind}:${id}`
  ignored: number; // files that are not canonical items (conflict copies, temp files, …)
  invalid: string[]; // canonical names that failed to read, decrypt or validate
}

export async function readItems(folder: string, teamId: string, key: Buffer): Promise<RemoteItems> {
  const dir = path.join(folder, ITEMS_DIR);
  const result: RemoteItems = { items: new Map(), ignored: 0, invalid: [] };
  try {
    await assertRealDir(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return result;
    throw error;
  }
  const names = await fs.readdir(dir);
  if (names.length > MAX_ITEMS * 2) throw new Error('team:too-many');
  for (const name of names) {
    const match = ITEM_FILE_RE.exec(name);
    if (!match) {
      if (!name.startsWith('.')) result.ignored += 1;
      continue;
    }
    if (result.items.size >= MAX_ITEMS) throw new Error('team:too-many');
    const [, kind, itemId] = match as unknown as [string, TeamItemKind, string];
    try {
      const sealed = sealedSchema.parse(safeJson(await readBounded(path.join(dir, name), MAX_ITEM_BYTES)));
      const payload = parsePayload(safeJson(open(key, sealed, itemAad(teamId, kind, itemId))));
      if (payload.kind !== kind || payload.id !== itemId) throw new Error('identity mismatch');
      result.items.set(`${kind}:${itemId}`, payload);
    } catch {
      result.invalid.push(name);
    }
  }
  return result;
}

export async function writeItem(folder: string, teamId: string, key: Buffer, payload: TeamPayload): Promise<void> {
  const validated = parsePayload(payload);
  const sealed = seal(key, JSON.stringify(validated), itemAad(teamId, validated.kind, validated.id));
  const content = `${JSON.stringify(sealed)}\n`;
  if (Buffer.byteLength(content) > MAX_ITEM_BYTES) throw new Error('team:item-too-large');

  const dir = path.join(folder, ITEMS_DIR);
  await fs.mkdir(dir, { recursive: true });
  await assertRealDir(dir);
  const file = path.join(dir, `${validated.kind}-${validated.id}.json`);
  try {
    const stat = await fs.lstat(file);
    if (!stat.isFile()) throw new Error('team:not-a-folder');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  await writeAtomic(file, content);
}

function safeJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}
