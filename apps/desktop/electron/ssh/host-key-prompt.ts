import type { SettingsQueries } from '@ownshell/core';
import { BrowserWindow, dialog } from 'electron';
import { nativeDialogLanguage } from '../ipc/dialog-language';
import { hosts as de, common as deCommon } from '../../src/i18n/locales/de/common.json';
import { hosts as en, common as enCommon } from '../../src/i18n/locales/en/common.json';
import { HOST_KEY_PROMPT_TIMEOUT_MS } from './host-key';

interface HostKeyPromptRequest {
  hostId: string;
  label: string;
  address: string;
  keyType: string;
  fingerprint: string;
}

type DialogSettings = Pick<SettingsQueries, 'get'>;

interface OpenPrompt {
  answer: Promise<boolean>;
  /** Handshakes still waiting for this prompt; the prompt closes when the last one ends. */
  waiters: number;
  close: () => void;
}

const openPrompts = new Map<string, OpenPrompt>();

/**
 * Resolves true only when the user trusts the key while `signal` (the handshake) is still alive.
 * Concurrent connections to the same host, address and key share one prompt, which closes once
 * every one of them has ended; with no visible window (nobody to ask) the key is refused.
 */
export function confirmHostKey(request: HostKeyPromptRequest, signal: AbortSignal, settings?: DialogSettings): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  const key = `${request.hostId}\n${request.address}\n${request.fingerprint}`;
  let prompt = openPrompts.get(key);
  if (!prompt) {
    const opened = ask(request, settings);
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
      if (--shared.waiters === 0) {
        openPrompts.delete(key);
        shared.close();
      }
    };
    signal.addEventListener('abort', onAbort, { once: true });
    void shared.answer.then((trust) => {
      signal.removeEventListener('abort', onAbort);
      resolve(trust && !signal.aborted);
    });
  });
}

function ask(request: HostKeyPromptRequest, settings?: DialogSettings): OpenPrompt {
  const controller = new AbortController();
  const close = () => controller.abort();
  const timer = setTimeout(close, HOST_KEY_PROMPT_TIMEOUT_MS);
  const closed = new Promise<boolean>((resolve) => {
    controller.signal.addEventListener('abort', () => resolve(false), { once: true });
  });
  const answer = Promise.race([closed, showHostKeyDialog(request, 'trust', settings, controller.signal)])
    .finally(() => clearTimeout(timer));
  return { answer, waiters: 0, close };
}

export function confirmHostKeyReset(
  request: Omit<HostKeyPromptRequest, 'hostId' | 'keyType'>,
  settings: DialogSettings,
  parent: BrowserWindow | null
): Promise<boolean> {
  if (!parent) return Promise.resolve(false);
  return showHostKeyDialog(request, 'reset', settings, undefined, parent);
}

async function showHostKeyDialog(
  request: Omit<HostKeyPromptRequest, 'hostId' | 'keyType'> & { keyType?: string },
  action: 'trust' | 'reset',
  settings?: DialogSettings,
  signal?: AbortSignal,
  window = BrowserWindow.getFocusedWindow?.() ?? BrowserWindow.getAllWindows()[0]
): Promise<boolean> {
  const visible = () => window && !window.isDestroyed() &&
    !window.webContents.isDestroyed() && window.isVisible() && !window.isMinimized?.();
  if (!visible()) return false;
  try {
    const german = (await nativeDialogLanguage(settings)) === 'de';
    const labels = german ? de : en;
    const common = german ? deCommon : enCommon;
    if (signal?.aborted || !visible()) return false;
    const { response } = await dialog.showMessageBox(window, {
      type: 'warning',
      message: action === 'trust' ? labels.hostKeyPrompt.title : labels.resetHostKey,
      detail: [
        JSON.stringify(request.label),
        JSON.stringify(request.address),
        request.keyType && JSON.stringify(request.keyType),
        JSON.stringify(request.fingerprint),
        action === 'trust' ? labels.hostKeyPrompt.compare : labels.resetHostKeyHelp,
      ].filter(Boolean).join('\n'),
      buttons: [common.cancel, action === 'trust' ? labels.hostKeyPrompt.trust : labels.resetHostKey],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
      signal,
    });
    return response === 1 && !signal?.aborted && !!visible();
  } catch {
    return false;
  }
}
