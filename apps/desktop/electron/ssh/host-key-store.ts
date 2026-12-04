/**
 * Persists user-confirmed host key fingerprints on the host record (main process only).
 */

import { SSHConnectionError, type HostQueries } from '@ownshell/core';
import { logger } from '../logger';
import type { HostKeyCheck } from './host-key';
import { confirmHostKey, registerHostKeyPromptHandler } from './host-key-prompt';

let hostQueries: HostQueries | null = null;

export function initHostKeyStore(queries: HostQueries): void {
  hostQueries = queries;
  registerHostKeyPromptHandler();
}

export async function loadHostKeyCheck(hostId: string): Promise<HostKeyCheck> {
  const queries = hostQueries;
  if (!queries) {
    throw new SSHConnectionError('Host key store not initialized');
  }
  const host = await queries.getById(hostId);
  return {
    hostId,
    expected: host?.host_key_fingerprint ?? null,
    claim: async (fingerprint) => {
      try {
        // Another connection may have stored a key while this one was handshaking.
        const current = await queries.getById(hostId);
        if (!current) return null;
        if (current.host_key_fingerprint) return current.host_key_fingerprint;
        const trusted = await confirmHostKey({
          hostId,
          label: current.label || current.hostname,
          address: `${current.hostname}:${current.port}`,
          fingerprint,
        });
        if (!trusted) {
          logger.warn('SSH host key not confirmed; connection refused', { hostId, fingerprint });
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
