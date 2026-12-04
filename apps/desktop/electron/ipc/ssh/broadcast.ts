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
  /** Hit the time limit; the command may have started (and may still run) on the server. */
  timedOut?: boolean;
  truncated: boolean;
}

/** Keeps only the last `max` characters while output streams in, so `yes` cannot exhaust memory. */
export class TailBuffer {
  private text = '';
  truncated = false;

  constructor(private readonly max = MAX_OUTPUT_CHARS) {}

  push(chunk: string): void {
    this.text += chunk;
    // Trim in batches so long streams do not re-slice on every chunk.
    if (this.text.length > this.max * 2) this.trim();
  }

  value(): string {
    this.trim();
    return this.text;
  }

  private trim(): void {
    if (this.text.length > this.max) {
      this.text = this.text.slice(-this.max);
      this.truncated = true;
    }
  }
}

export class BroadcastTimeoutError extends Error {}

interface ExecChannel {
  on(event: 'data', listener: (data: Buffer) => void): unknown;
  on(event: 'close', listener: (code: number | null) => void): unknown;
  on(event: 'error', listener: (error: Error) => void): unknown;
  stderr: { on(event: 'data', listener: (data: Buffer) => void): unknown };
  signal(name: string): unknown;
  close(): unknown;
}

export interface ExecClient {
  exec(
    command: string,
    callback: (error: Error | undefined, channel: ExecChannel) => void
  ): unknown;
}

/**
 * Runs the command with bounded output. When `signal` aborts (timeout), the channel gets
 * SIGKILL and is closed; servers that ignore SSH signals may keep the process running.
 */
export function execBounded(
  client: ExecClient,
  command: string,
  signal: AbortSignal
): Promise<{ stdout: string; stderr: string; exitCode: number | null; truncated: boolean }> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error('Not started: connecting took longer than the time limit'));
      return;
    }
    client.exec(command, (error, channel) => {
      if (error) {
        reject(error);
        return;
      }
      const stdout = new TailBuffer();
      const stderr = new TailBuffer();
      const onAbort = () => {
        try {
          channel.signal('KILL');
        } catch {
          // Not every server supports SSH signals; closing the channel is the fallback.
        }
        channel.close();
        reject(new BroadcastTimeoutError('Stopped after the time limit'));
      };
      signal.addEventListener('abort', onAbort, { once: true });
      channel.on('data', (data) => stdout.push(data.toString()));
      channel.stderr.on('data', (data) => stderr.push(data.toString()));
      channel.on('error', (streamError) => {
        signal.removeEventListener('abort', onAbort);
        reject(streamError);
      });
      channel.on('close', (code) => {
        signal.removeEventListener('abort', onAbort);
        resolve({
          stdout: stdout.value(),
          stderr: stderr.value(),
          exitCode: code ?? null,
          truncated: stdout.truncated || stderr.truncated,
        });
      });
    });
  });
}

export function setupSSHBroadcastHandlers(ctx: SSHIPCContext): void {
  safeHandle('ssh:broadcast:run', broadcastSchema, async (_event, { hostIds, command }) => {
    if (!cryptoManager.isUnlocked()) throw new Error('OwnShell is locked');
    const uniqueIds = [...new Set(hostIds)];
    logger.info('Running command on several hosts', { hosts: uniqueIds.length });

    return Promise.all(
      uniqueIds.map(async (hostId): Promise<BroadcastHostResult> => {
        const deadline = new AbortController();
        const timer = setTimeout(() => deadline.abort(), BROADCAST_TIMEOUT_MS);
        try {
          const sessionId = await ctx.getOrCreateBackgroundSession(hostId);
          const session = ctx.activeSessions.get(sessionId);
          if (!session) throw new Error('SSH session is not available');
          // Background sessions live in the main process, so the raw client is available.
          const client = ctx.requireClient(session).getClient() as unknown as ExecClient;
          const result = await execBounded(client, command, deadline.signal);
          return { hostId, ...result };
        } catch (error) {
          return {
            hostId,
            exitCode: null,
            stdout: '',
            stderr: '',
            truncated: false,
            timedOut: error instanceof BroadcastTimeoutError,
            error: error instanceof Error ? error.message : 'Command failed',
          };
        } finally {
          clearTimeout(timer);
        }
      })
    );
  });
}
