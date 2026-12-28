import type { SSH2Adapter } from '../../../ssh/ssh2-adapter';
import { sshSessionManager } from '../../../ssh/session-manager';
import type { ActiveSSHSessionStore, SSHSession } from '../types';

export interface SSHDockerContext {
  activeSessions: Pick<ActiveSSHSessionStore, 'get' | 'keys'>;
  execCommand: (
    session: SSHSession,
    command: string,
    timeout?: number
  ) => Promise<{ stdout: string; stderr: string; exitCode: number }>;
  requireClient: (session: SSHSession) => Pick<SSH2Adapter, 'shell' | 'getClient'>;
  ensureSftpClient: (session: SSHSession) => Promise<unknown>;
  createBackgroundSSHSession: (hostId: string) => Promise<string>;
}

export function parseMemoryValue(value: string): number {
  const match = value.match(/^([\d.]+)\s*([KMGTP]?i?B)?$/i);
  if (!match) return 0;
  const num = parseFloat(match[1]);
  const unit = (match[2] || 'B').toUpperCase();
  const multipliers: Record<string, number> = {
    B: 1, KB: 1024, KIB: 1024, MB: 1024 ** 2, MIB: 1024 ** 2,
    GB: 1024 ** 3, GIB: 1024 ** 3, TB: 1024 ** 4, TIB: 1024 ** 4,
  };
  return Math.round(num * (multipliers[unit] || 1));
}

export function releaseDockerBackgroundSession(owner: { backgroundSessionId?: string }): void {
  const sessionId = owner.backgroundSessionId;
  if (!sessionId) return;
  owner.backgroundSessionId = undefined;
  if (sshSessionManager.getSession(sessionId)) {
    sshSessionManager.disconnect(sessionId, 'docker-stream-closed');
  }
}
