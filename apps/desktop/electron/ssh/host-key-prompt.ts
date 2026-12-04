/**
 * Asks the renderer to confirm an unknown SSH host key (main process only).
 */

import { randomUUID } from 'crypto';
import { BrowserWindow } from 'electron';
import { z } from 'zod';
import { safeHandle } from '../ipc/safe-ipc';

export interface HostKeyPromptRequest {
  hostId: string;
  label: string;
  /** "hostname:port" the key was presented by. */
  address: string;
  fingerprint: string;
}

// OpenSSH servers drop clients that have not authenticated after LoginGraceTime (120 s).
const PROMPT_TIMEOUT_MS = 120_000;

const answers = new Map<string, (trust: boolean) => void>();
const openPrompts = new Map<string, Promise<boolean>>();
let registered = false;

export function registerHostKeyPromptHandler(): void {
  if (registered) return;
  registered = true;
  safeHandle(
    'ssh:host-key:answer',
    z.object({ requestId: z.string().uuid(), trust: z.boolean() }),
    (_event, { requestId, trust }) => {
      answers.get(requestId)?.(trust);
    }
  );
}

/**
 * Resolves true only when the user trusts the key. Concurrent connections to the same host with the
 * same key share one prompt; with no visible window (nobody to ask) the key is refused.
 */
export function confirmHostKey(request: HostKeyPromptRequest): Promise<boolean> {
  const key = `${request.hostId}\n${request.fingerprint}`;
  let pending = openPrompts.get(key);
  if (!pending) {
    pending = ask(request).finally(() => openPrompts.delete(key));
    openPrompts.set(key, pending);
  }
  return pending;
}

function ask(request: HostKeyPromptRequest): Promise<boolean> {
  const window = BrowserWindow.getAllWindows()[0];
  if (!window || window.isDestroyed() || window.webContents.isDestroyed() || !window.isVisible()) {
    return Promise.resolve(false);
  }
  const requestId = randomUUID();
  return new Promise((resolve) => {
    const finish = (trust: boolean) => {
      clearTimeout(timer);
      answers.delete(requestId);
      resolve(trust);
    };
    const timer = setTimeout(() => finish(false), PROMPT_TIMEOUT_MS);
    answers.set(requestId, finish);
    window.webContents.send('ssh:host-key:prompt', { requestId, ...request });
  });
}
