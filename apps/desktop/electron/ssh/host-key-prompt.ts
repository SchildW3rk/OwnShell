/**
 * Asks the renderer to confirm an unknown SSH host key (main process only).
 */

import { randomUUID } from 'crypto';
import { BrowserWindow } from 'electron';
import { z } from 'zod';
import { safeHandle } from '../ipc/safe-ipc';
import { HOST_KEY_PROMPT_TIMEOUT_MS } from './host-key';

export interface HostKeyPromptRequest {
  hostId: string;
  label: string;
  /** "hostname:port" the key was presented by. */
  address: string;
  fingerprint: string;
}

interface OpenPrompt {
  answer: Promise<boolean>;
  /** Handshakes still waiting for this prompt; the prompt closes when the last one ends. */
  waiters: number;
  close: () => void;
}

const answers = new Map<string, (trust: boolean) => void>();
const openPrompts = new Map<string, OpenPrompt>();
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
 * Resolves true only when the user trusts the key while `signal` (the handshake) is still alive.
 * Concurrent connections to the same host, address and key share one prompt, which closes once
 * every one of them has ended; with no visible window (nobody to ask) the key is refused.
 */
export function confirmHostKey(request: HostKeyPromptRequest, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  const key = `${request.hostId}\n${request.address}\n${request.fingerprint}`;
  let prompt = openPrompts.get(key);
  if (!prompt) {
    const opened = ask(request);
    prompt = opened;
    openPrompts.set(key, opened);
    void opened.answer.finally(() => {
      if (openPrompts.get(key) === opened) openPrompts.delete(key);
    });
  }
  const shared = prompt;
  shared.waiters++;
  return new Promise((resolve) => {
    const onAbort = () => {
      resolve(false);
      if (--shared.waiters === 0) shared.close();
    };
    signal.addEventListener('abort', onAbort, { once: true });
    void shared.answer.then((trust) => {
      signal.removeEventListener('abort', onAbort);
      resolve(trust && !signal.aborted);
    });
  });
}

function ask(request: HostKeyPromptRequest): OpenPrompt {
  const window = BrowserWindow.getAllWindows()[0];
  if (!window || window.isDestroyed() || window.webContents.isDestroyed() || !window.isVisible()) {
    return { answer: Promise.resolve(false), waiters: 0, close: () => {} };
  }
  const requestId = randomUUID();
  let finish!: (trust: boolean) => void;
  const answer = new Promise<boolean>((resolve) => {
    finish = (trust: boolean) => {
      if (!answers.delete(requestId)) return;
      clearTimeout(timer);
      // Removes the dialog when the handshake ended or the prompt timed out before an answer.
      if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
        window.webContents.send('ssh:host-key:closed', { requestId });
      }
      resolve(trust);
    };
    const timer = setTimeout(() => finish(false), HOST_KEY_PROMPT_TIMEOUT_MS);
    answers.set(requestId, finish);
    window.webContents.send('ssh:host-key:prompt', { requestId, ...request });
  });
  return { answer, waiters: 0, close: () => finish(false) };
}
