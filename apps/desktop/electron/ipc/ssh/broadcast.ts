/**
 * Run one command on several hosts at once (non-interactive exec, in parallel).
 * The renderer asks for confirmation before calling this; the command itself is never logged.
 */
import { z } from 'zod';
import { logger } from '../../logger';
import { cryptoManager } from '../../security/crypto';
import { safeHandle } from '../safe-ipc';
import type { SSHIPCContext } from './context';

export const BROADCAST_MAX_HOSTS = 50;
export const BROADCAST_TIMEOUT_MS = 60_000;
const MAX_OUTPUT_CHARS = 64 * 1024;

const broadcastSchema = z.object({
  hostIds: z.array(z.string().min(1).max(200)).min(1).max(BROADCAST_MAX_HOSTS),
  command: z.string().trim().min(1).max(10_000),
});

export interface BroadcastHostResult {
  hostId: string;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  error?: string;
  truncated: boolean;
}

/** Keeps the end of long output; that is where errors and summaries usually are. */
export function clipOutput(
  text: string,
  max = MAX_OUTPUT_CHARS
): { text: string; truncated: boolean } {
  return text.length > max
    ? { text: text.slice(-max), truncated: true }
    : { text, truncated: false };
}

export function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Timed out after ${Math.round(ms / 1000)}s`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export function setupSSHBroadcastHandlers(ctx: SSHIPCContext): void {
  safeHandle('ssh:broadcast:run', broadcastSchema, async (_event, { hostIds, command }) => {
    if (!cryptoManager.isUnlocked()) throw new Error('OwnShell is locked');
    const uniqueIds = [...new Set(hostIds)];
    logger.info('Running command on several hosts', { hosts: uniqueIds.length });

    return Promise.all(
      uniqueIds.map(async (hostId): Promise<BroadcastHostResult> => {
        try {
          // shortcut: output is buffered in full before clipping; stream it if people run log-heavy commands.
          const result = await withTimeout(
            (async () => {
              const sessionId = await ctx.getOrCreateBackgroundSession(hostId);
              const session = ctx.activeSessions.get(sessionId);
              if (!session) throw new Error('SSH session is not available');
              return ctx.execCommand(session, command, BROADCAST_TIMEOUT_MS);
            })(),
            BROADCAST_TIMEOUT_MS
          );
          const stdout = clipOutput(result.stdout);
          const stderr = clipOutput(result.stderr);
          return {
            hostId,
            exitCode: result.exitCode,
            stdout: stdout.text,
            stderr: stderr.text,
            truncated: stdout.truncated || stderr.truncated,
          };
        } catch (error) {
          return {
            hostId,
            exitCode: null,
            stdout: '',
            stderr: '',
            truncated: false,
            error: error instanceof Error ? error.message : 'Command failed',
          };
        }
      })
    );
  });
}
