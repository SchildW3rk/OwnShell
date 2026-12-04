/**
 * Import hosts from ~/.ssh/config. The renderer only sees a preview (no key contents);
 * key files are read here, and only paths that the config itself (or OpenSSH's default
 * key names) point to can be imported into the vault.
 */
import { readFile, stat } from 'fs/promises';
import os from 'os';
import path from 'path';
import { utils } from 'ssh2';
import { v4 as uuidv4 } from 'uuid';
import { z } from 'zod';
import type { HostQueries, KeyQueries, NewHost } from '@ownshell/core';
import { logger } from '../logger';
import { cryptoManager } from '../security/crypto';
import { parseSshConfig, type SshConfigEntry } from '../ssh-config/parse';
import { safeHandle } from './safe-ipc';
import { noPayloadSchema } from './schemas/common';

const MAX_FILE_BYTES = 1024 * 1024;
/** Key ssh offers when a host has no IdentityFile, in OpenSSH's order. */
const DEFAULT_KEY_NAMES = ['id_rsa', 'id_ecdsa', 'id_ed25519'];
export const DEFAULT_KEY_GROUP = 'default';

export interface KeyFileInfo {
  path: string;
  status: 'ok' | 'encrypted' | 'missing' | 'invalid';
}

type KeyChoice =
  | { mode: 'file'; path: string; passphrase?: string }
  | { mode: 'vault'; keyId: string }
  | { mode: 'none' };

const keyChoiceSchema = z.discriminatedUnion('mode', [
  z.object({
    mode: z.literal('file'),
    path: z.string().min(1).max(4096),
    passphrase: z.string().max(1024).optional(),
  }),
  z.object({ mode: z.literal('vault'), keyId: z.string().min(1).max(200) }),
  z.object({ mode: z.literal('none') }),
]);
const importSchema = z.object({
  aliases: z.array(z.string().min(1).max(255)).min(1).max(1000),
  keyChoices: z.record(z.string().max(4096), keyChoiceSchema),
});

const configPath = () => path.join(os.homedir(), '.ssh', 'config');
const defaultKeyPaths = () =>
  DEFAULT_KEY_NAMES.map((name) => path.join(os.homedir(), '.ssh', name));
export const keyGroupOf = (entry: SshConfigEntry) => entry.identityFile ?? DEFAULT_KEY_GROUP;

async function readSmallFile(filePath: string): Promise<string | null> {
  try {
    if ((await stat(filePath)).size > MAX_FILE_BYTES) return null;
    return await readFile(filePath, 'utf-8');
  } catch {
    return null;
  }
}

async function loadConfig() {
  const text = await readSmallFile(configPath());
  if (text === null) return null;
  return parseSshConfig(text, { home: os.homedir(), defaultUser: os.userInfo().username });
}

function parseKey(content: string, passphrase?: string) {
  const parsed = utils.parseKey(content, passphrase);
  return parsed instanceof Error ? parsed : Array.isArray(parsed) ? parsed[0] : parsed;
}

async function inspectKeyFile(filePath: string): Promise<KeyFileInfo> {
  const content = await readSmallFile(filePath);
  if (content === null) return { path: filePath, status: 'missing' };
  if (!content.includes('PRIVATE KEY')) return { path: filePath, status: 'invalid' };
  const parsed = parseKey(content);
  if (!(parsed instanceof Error)) return { path: filePath, status: 'ok' };
  return {
    path: filePath,
    status: /passphrase|encrypted/i.test(parsed.message) ? 'encrypted' : 'invalid',
  };
}

/** Splits a ProxyJump hop "[user@]host[:port]" into its host part for matching. */
function jumpHostPart(hop: string): string {
  const withoutUser = hop.includes('@') ? hop.slice(hop.lastIndexOf('@') + 1) : hop;
  return withoutUser.replace(/^\[(.*)\](?::\d+)?$/, '$1').replace(/:\d+$/, '');
}

export function setupSshConfigHandlers(hostQueries: HostQueries, keyQueries: KeyQueries) {
  safeHandle('ssh-config:preview', noPayloadSchema, async () => {
    const config = await loadConfig();
    if (!config) return { found: false as const, path: configPath() };
    const paths = new Set(
      config.entries.flatMap((entry) => (entry.identityFile ? [entry.identityFile] : []))
    );
    const usesDefault = config.entries.some((entry) => !entry.identityFile);
    const keyFiles = await Promise.all([...paths].map(inspectKeyFile));
    const defaultKeys = usesDefault
      ? (await Promise.all(defaultKeyPaths().map(inspectKeyFile))).filter(
          (info) => info.status !== 'missing'
        )
      : [];
    return { found: true as const, path: configPath(), ...config, keyFiles, defaultKeys };
  });

  safeHandle('ssh-config:import', importSchema, async (_event, { aliases, keyChoices }) => {
    if (!cryptoManager.isUnlocked()) throw new Error('OwnShell is locked');
    const config = await loadConfig();
    if (!config) throw new Error('~/.ssh/config not found');

    const wanted = new Set(aliases);
    const entries = config.entries.filter((entry) => wanted.has(entry.alias));
    const existingKeyIds = new Set((await keyQueries.getAll()).map((key) => key.id));
    const importedKeys = new Map<string, string | null>(); // file path -> vault key id (null = failed)
    const keyErrors: string[] = [];

    const resolveKey = async (group: string): Promise<string | null> => {
      const choice: KeyChoice = keyChoices[group] ?? { mode: 'none' };
      if (choice.mode === 'none') return null;
      if (choice.mode === 'vault') return existingKeyIds.has(choice.keyId) ? choice.keyId : null;
      // Trust boundary: only the group's own IdentityFile, or a default key for the default group.
      const allowed = group === DEFAULT_KEY_GROUP ? defaultKeyPaths() : [group];
      if (!allowed.includes(choice.path))
        throw new Error('Key file is not referenced by ~/.ssh/config');
      if (importedKeys.has(choice.path)) return importedKeys.get(choice.path) ?? null;
      const content = await readSmallFile(choice.path);
      const parsed = content
        ? parseKey(content, choice.passphrase || undefined)
        : new Error('missing');
      if (!content || parsed instanceof Error) {
        keyErrors.push(choice.path);
        importedKeys.set(choice.path, null);
        return null;
      }
      const id = uuidv4();
      const now = Date.now();
      await keyQueries.create({
        id,
        label: path.basename(choice.path),
        type: parsed.type === 'ssh-ed25519' ? 'ed25519' : 'rsa',
        public_key: `${parsed.type} ${parsed.getPublicSSH().toString('base64')}`,
        private_key_encrypted: cryptoManager.encryptData(content),
        passphrase_encrypted: choice.passphrase
          ? cryptoManager.encryptData(choice.passphrase)
          : null,
        created_at: now,
        updated_at: now,
      });
      importedKeys.set(choice.path, id);
      return id;
    };

    const created = new Map<string, string>(); // alias -> host id
    let withoutKey = 0;
    for (const entry of entries) {
      const keyId = await resolveKey(keyGroupOf(entry));
      if (!keyId) withoutKey += 1;
      const now = Date.now();
      const host: NewHost = {
        id: uuidv4(),
        label: entry.alias,
        hostname: entry.hostname,
        port: entry.port,
        username: entry.user,
        auth_type: keyId ? 'key' : 'password',
        password_encrypted: null,
        key_id: keyId,
        jump_host_id: null,
        connection_type: 'ssh',
        created_at: now,
        updated_at: now,
      };
      await hostQueries.create(host);
      created.set(entry.alias, host.id);
    }

    // Link ProxyJump after all hosts exist; match an imported alias first, then an existing host.
    const allHosts = await hostQueries.getAll();
    let unresolvedJumps = 0;
    for (const entry of entries) {
      if (!entry.proxyJump) continue;
      const target = jumpHostPart(entry.proxyJump);
      const jumpId =
        created.get(target) ??
        allHosts.find((host) => host.label === target || host.hostname === target)?.id;
      const hostId = created.get(entry.alias)!;
      if (jumpId && jumpId !== hostId) {
        await hostQueries.update(hostId, { jump_host_id: jumpId, updated_at: Date.now() });
      } else {
        unresolvedJumps += 1;
      }
    }

    logger.info('Imported hosts from ~/.ssh/config', {
      hosts: created.size,
      keys: importedKeys.size - keyErrors.length,
      withoutKey,
      unresolvedJumps,
      keyErrors: keyErrors.length,
    });
    return {
      hosts: created.size,
      keys: importedKeys.size - keyErrors.length,
      withoutKey,
      unresolvedJumps,
      keyErrors,
    };
  });
}
