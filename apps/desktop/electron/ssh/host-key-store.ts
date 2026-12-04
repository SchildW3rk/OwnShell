/**
 * Persists user-confirmed host key fingerprints on the host record (main process only).
 */

import { SSHConnectionError, type HostQueries } from '@ownshell/core';
import { logger } from '../logger';
import type { HostKeyCheck } from './host-key';
import { confirmHostKey, registerHostKeyPromptHandler } from './host-key-prompt';

let hostQueries: HostQueries | null = null;

type HostRecord = NonNullable<Awaited<ReturnType<HostQueries['getById']>>>;

export function initHostKeyStore(queries: HostQueries): void {
  hostQueries = queries;
  registerHostKeyPromptHandler();
}

/** "host:port" of the host followed by its jump hosts, e.g. "10.0.0.5:22 <- bastion:22". */
async function hostRoute(queries: HostQueries, host: HostRecord): Promise<string> {
  const hops: string[] = [];
  const seen = new Set<string>();
  let current: HostRecord | null | undefined = host;
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    hops.push(`${current.hostname}:${current.port}`);
    current = current.jump_host_id ? await queries.getById(current.jump_host_id) : null;
  }
  return hops.join(' <- ');
}

export async function loadHostKeyCheck(hostId: string): Promise<HostKeyCheck> {
  const queries = hostQueries;
  if (!queries) {
    throw new SSHConnectionError('Host key store not initialized');
  }
  const host = await queries.getById(hostId);
  // Route this connection was started for; a key is only pinned while the host still has it.
  const route = host ? await hostRoute(queries, host) : null;
  return {
    hostId,
    expected: host?.host_key_fingerprint ?? null,
    claim: async (fingerprint, { address, signal }) => {
      try {
        // Another connection may have stored a key while this one was handshaking.
        const current = await queries.getById(hostId);
        if (!current) return null;
        if (current.host_key_fingerprint) return current.host_key_fingerprint;
        const shownRoute = await hostRoute(queries, current);
        if (shownRoute !== route || `${current.hostname}:${current.port}` !== address) {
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
        // The host may have been edited while the prompt was open: the key belongs to what was shown.
        const after = await queries.getById(hostId);
        if (signal.aborted || !after || (await hostRoute(queries, after)) !== shownRoute) {
          logger.warn('SSH host changed or connection ended while confirming; key not stored', {
            hostId,
          });
          return null;
        }
        const stored = await queries.claimHostKey(hostId, fingerprint);
        if (stored === fingerprint) {
          logger.info('SSH host key confirmed and stored', { hostId, fingerprint });
        }
        return stored;
      } catch (error) {
        logger.error('Failed to store SSH host key fingerprint', { hostId, error });
        throw error;
      }
    },
  };
}
