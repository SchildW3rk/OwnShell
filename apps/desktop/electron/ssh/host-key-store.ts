/**
 * Persists user-confirmed host key fingerprints on the host record (main process only).
 */

import { SSHConnectionError, type HostQueries, type HostRouteHop } from '@ownshell/core';
import { logger } from '../logger';
import type { HostKeyCheck } from './host-key';
import { confirmHostKey, registerHostKeyPromptHandler } from './host-key-prompt';

let hostQueries: HostQueries | null = null;

export function initHostKeyStore(queries: HostQueries): void {
  hostQueries = queries;
  registerHostKeyPromptHandler();
}

const sameRoute = (a: HostRouteHop[], b: HostRouteHop[]) => JSON.stringify(a) === JSON.stringify(b);

export async function loadHostKeyCheck(hostId: string): Promise<HostKeyCheck> {
  const queries = hostQueries;
  if (!queries) {
    throw new SSHConnectionError('Host key store not initialized');
  }
  const host = await queries.getById(hostId);
  // Route this connection was started for; a key is only pinned while the host still has it.
  const route = await queries.getRoute(hostId);
  return {
    hostId,
    expected: host?.host_key_fingerprint ?? null,
    claim: async (fingerprint, { address, signal }) => {
      try {
        // Another connection may have stored a key while this one was handshaking.
        const current = await queries.getById(hostId);
        if (!current) return null;
        if (current.host_key_fingerprint) return current.host_key_fingerprint;
        const shownRoute = await queries.getRoute(hostId);
        if (!sameRoute(shownRoute, route) || `${current.hostname}:${current.port}` !== address) {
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
        const stored = await queries.claimHostKey(
          hostId,
          fingerprint,
          shownRoute,
          () => signal.aborted
        );
        if (stored === fingerprint) {
          logger.info('SSH host key confirmed and stored', { hostId, fingerprint });
        } else if (!stored) {
          logger.warn('SSH host changed or connection ended while confirming; key not stored', {
            hostId,
          });
        }
        return stored;
      } catch (error) {
        logger.error('Failed to store SSH host key fingerprint', { hostId, error });
        throw error;
      }
    },
  };
}
