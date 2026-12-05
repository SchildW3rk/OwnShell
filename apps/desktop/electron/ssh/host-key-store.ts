/**
 * Persists user-confirmed host key fingerprints on the host record (main process only).
 */

import {
  SSHConnectionError,
  SettingsQueries,
  type Database,
  toHostRoute,
  type HostQueries,
  type HostRouteHop,
  type HostsTable,
} from '@ownshell/core';
import type { Kysely } from 'kysely';
import { hosts as de } from '../../src/i18n/locales/de/common.json';
import { hosts as en } from '../../src/i18n/locales/en/common.json';
import { nativeDialogLanguage } from '../ipc/dialog-language';
import { logger } from '../logger';
import type { HostKeyCheck } from './host-key';
import { confirmHostKey } from './host-key-prompt';

let hostQueries: HostQueries | null = null;

let database: Kysely<Database> | undefined;
const resetKeyPrefix = 'ssh.hostKeyReset.';
export const hostKeyResetSetting = (hostId: string) => resetKeyPrefix + hostId;

export function initHostKeyStore(queries: HostQueries, db?: Kysely<Database>): void {
  hostQueries = queries;
  database = db;
}

export type PinnedHostRouteHop = HostRouteHop & {
  host_key_fingerprint?: string | null;
  resetMarker?: string;
};

export async function assertJumpRouteAvailable(route: HostsTable[], db?: Kysely<Database>): Promise<void> {
  if (!route.some((hop) => hop.jump_host_missing === 1)) return;
  const language = await nativeDialogLanguage(db && new SettingsQueries(db));
  throw new SSHConnectionError((language === 'de' ? de : en).jumpHostMissingHelp);
}

export async function readPinnedHostRoute(queries: HostQueries, hostId: string, db?: Kysely<Database>) {
  const readResets = async () => new Map(db ? (await db.selectFrom('app_settings').select(['key', 'value'])
    .where('key', 'like', resetKeyPrefix + '%').execute()).map(({ key, value }) => [key, value]) : []);
  const before = await readResets();
  const route = await queries.getRouteSnapshot(hostId);
  await assertJumpRouteAvailable(route, db);
  const after = await readResets();
  return route.map((hop) => {
    const key = hostKeyResetSetting(hop.id);
    const resetMarker = before.get(key);
    if (resetMarker !== after.get(key)) throw new SSHConnectionError('SSH host key changed during route lookup');
    return { ...hop, resetMarker };
  });
}

const sameRoute = (a: HostRouteHop[], b: HostRouteHop[]) => JSON.stringify(a) === JSON.stringify(b);

/** Fingerprint of a route (target and jump hops) to store on a session opened over it. */
export function hostRouteKey(route: PinnedHostRouteHop[], checks?: HostKeyCheck[]): string {
  return JSON.stringify(toHostRoute(route).map((hop, i) => ({
    ...hop,
    fingerprint: checks?.find((check) => check.hostId === hop.id)?.seen ?? route[i].host_key_fingerprint ?? null,
    reset: route[i].resetMarker ?? null,
  })));
}

/**
 * True while `hostId` is still stored with the route `key` was taken from. An edited address,
 * port, user or jump host means a session opened over `key` reaches another server: don't reuse it.
 */
export async function isRouteCurrent(hostId: string, key: string | undefined): Promise<boolean> {
  if (!key) return false;
  try {
    return key === hostRouteKey(await readPinnedHostRoute(store(), hostId, database));
  } catch {
    return false;
  }
}

function store(): HostQueries {
  if (!hostQueries) {
    throw new SSHConnectionError('Host key store not initialized');
  }
  return hostQueries;
}

/**
 * The host and its jump hosts (target first) from one read. A connection is built from this
 * snapshot only, and each hop's host key check gets its part of it (loadHostKeyCheck).
 */
export async function loadHostRoute(hostId: string) {
  const route = await readPinnedHostRoute(store(), hostId, database);
  const last = route[route.length - 1];
  if (!last) throw new SSHConnectionError('SSH host not found');
  if (last.jump_host_id) {
    const ids = [...route.map((hop) => hop.id), last.jump_host_id];
    throw new SSHConnectionError(
      route.some((hop) => hop.id === last.jump_host_id)
        ? 'Circular jump host reference detected: ' + ids.join(' -> ')
        : 'Jump host not found: ' + last.jump_host_id
    );
  }
  return route;
}

/** Host key check for `route[0]`, reached over `route` (a tail of one loadHostRoute snapshot). */
export function loadHostKeyCheck(route: HostsTable[]): HostKeyCheck {
  const queries = store();
  const [host] = route;
  const hostId = host.id;
  const shown = toHostRoute(route);
  return {
    hostId,
    expected: host.host_key_fingerprint ?? null,
    claim: async (fingerprint, { address, keyType, signal }) => {
      try {
        // Another connection may have stored a key while this one was handshaking.
        const current = await queries.getById(hostId);
        if (!current) return null;
        if (current.host_key_fingerprint) return current.host_key_fingerprint;
        // The connection was built from `route`; ask only while the host is still stored that way.
        const stored = await queries.getRoute(hostId);
        if (!sameRoute(stored, shown) || `${host.hostname}:${host.port}` !== address) {
          logger.warn('SSH host address changed during connect; host key not trusted', { hostId });
          return null;
        }
        const trusted = await confirmHostKey(
          { hostId, label: current.label || current.hostname, address, keyType, fingerprint },
          signal,
          database && new SettingsQueries(database)
        );
        if (!trusted) {
          logger.warn('SSH host key not confirmed; connection refused', { hostId, fingerprint });
          return null;
        }
        // The key belongs to what was shown: stored only while the host and its jump hosts are
        // unchanged and the handshake still waits, checked in the same transaction as the write.
        const pinned = await queries.claimHostKey(hostId, fingerprint, shown, () => signal.aborted);
        if (pinned === fingerprint) {
          logger.info('SSH host key confirmed and stored', { hostId, fingerprint });
        } else if (!pinned) {
          logger.warn('SSH host changed or connection ended while confirming; key not stored', {
            hostId,
          });
        }
        return pinned;
      } catch (error) {
        logger.error('Failed to store SSH host key fingerprint', { hostId, error });
        throw error;
      }
    },
  };
}
