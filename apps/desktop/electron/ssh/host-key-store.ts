/**
 * Persists user-confirmed host key fingerprints on the host record (main process only).
 */

import {
  SSHConnectionError,
  toHostRoute,
  type HostQueries,
  type HostRouteHop,
  type HostsTable,
} from '@ownshell/core';
import { logger } from '../logger';
import type { HostKeyCheck } from './host-key';
import { confirmHostKey, registerHostKeyPromptHandler } from './host-key-prompt';

let hostQueries: HostQueries | null = null;

export function initHostKeyStore(queries: HostQueries): void {
  hostQueries = queries;
  registerHostKeyPromptHandler();
}

const sameRoute = (a: HostRouteHop[], b: HostRouteHop[]) => JSON.stringify(a) === JSON.stringify(b);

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
export async function loadHostRoute(hostId: string): Promise<HostsTable[]> {
  const route = await store().getRouteSnapshot(hostId);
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
    claim: async (fingerprint, { address, signal }) => {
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
          { hostId, label: current.label || current.hostname, address, fingerprint },
          signal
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
