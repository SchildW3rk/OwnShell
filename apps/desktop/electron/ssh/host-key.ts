/**
 * SSH host key trust on first use, confirmed by the user (like OpenSSH's prompt).
 *
 * Kept free of Electron/logger imports: the terminal worker thread uses it too.
 */

import { createHash } from 'crypto';
import type { EventEmitter } from 'events';

/** How long the user has to answer a host key prompt (OpenSSH's default LoginGraceTime). */
export const HOST_KEY_PROMPT_TIMEOUT_MS = 120_000;

export interface HostKeyClaimContext {
  /** "host:port" this handshake connects to. */
  address: string;
  /** Aborted when the handshake ends before the user answered: close the prompt, store nothing. */
  signal: AbortSignal;
  keyType: string;
}

export interface HostKeyCheck {
  hostId: string;
  /** Fingerprint stored on the host record; null until the first successful connect. */
  expected: string | null;
  /** Fingerprint the server presented during the last handshake. */
  seen?: string;
  /**
   * Asks the user to confirm an unknown fingerprint, then atomically stores it if none is stored
   * yet and resolves to the fingerprint on record (null when declined). Runs inside the handshake,
   * before credentials are sent, so of two concurrent first connections only the first key is
   * trusted. Not cloneable: stripped before postMessage.
   */
  claim?: (fingerprint: string, context: HostKeyClaimContext) => Promise<string | null>;
  /** Set while `claim` waits for the user; handshake deadlines wait for it. Not cloneable. */
  pending?: { abort: AbortController; ended: Promise<void> };
}

export type HostKeyDecision = 'trust-new' | 'match' | 'mismatch';

/** OpenSSH-style fingerprint of the raw public key blob ("SHA256:<base64>"). */
export function hostKeyFingerprint(key: Buffer): string {
  return `SHA256:${createHash('sha256').update(key).digest('base64').replace(/=+$/, '')}`;
}

export function decideHostKey(expected: string | null, seen: string): HostKeyDecision {
  if (!expected) return 'trust-new';
  return expected === seen ? 'match' : 'mismatch';
}

/**
 * Runs `check.claim` for this handshake. Resolves null (nothing trusted) when the claim fails or
 * the handshake ended first (`cancelHostKeyClaim`).
 */
export async function runHostKeyClaim(
  check: HostKeyCheck,
  fingerprint: string,
  address: string,
  keyType: string
): Promise<string | null> {
  if (!check.claim) return null;
  const abort = new AbortController();
  let ended!: () => void;
  check.pending = { abort, ended: new Promise<void>((resolve) => (ended = resolve)) };
  try {
    const stored = await check.claim(fingerprint, { address, keyType, signal: abort.signal });
    return abort.signal.aborted ? null : stored;
  } catch {
    return null;
  } finally {
    check.pending = undefined;
    ended();
  }
}

/** The handshake is over: closes its open prompt (if any), so a late answer stores nothing. */
export function cancelHostKeyClaim(check: HostKeyCheck | undefined): void {
  check?.pending?.abort.abort();
}

/**
 * Connection deadline that does not run out while the user is asked about the host key: it
 * restarts with the full time once the prompt is answered. Returns a stop function.
 */
export function handshakeDeadline(check: HostKeyCheck, ms: number, onTimeout: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const arm = () => {
    if (stopped) return;
    timer = setTimeout(() => {
      if (check.pending) void check.pending.ended.then(arm);
      else if (!stopped) {
        stopped = true;
        onTimeout();
      }
    }, ms);
  };
  arm();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

/**
 * Deadline for an ssh2 client handshake (see handshakeDeadline). Stops on 'ready'; when the
 * client errors, closes or times out first, a pending host key prompt is closed.
 */
export function watchHandshake(
  client: EventEmitter,
  check: HostKeyCheck,
  ms: number,
  onTimeout: () => void
): () => void {
  const stop = handshakeDeadline(check, ms, () => {
    cancelHostKeyClaim(check);
    onTimeout();
  });
  const fail = () => {
    stop();
    cancelHostKeyClaim(check);
  };
  client.once('ready', stop);
  client.once('error', fail);
  client.once('close', fail);
  return fail;
}

/**
 * ssh2 `hostVerifier` (async form): refuses a changed key; an unknown key is only accepted once
 * `claim` has stored it (after the user confirmed it), and refused when there is no `claim`, the
 * user declines, the handshake ended meanwhile or storing fails.
 */
export function createHostVerifier(check: HostKeyCheck, address: string) {
  return (key: Buffer, verify: (valid: boolean) => void): void => {
    const seen = hostKeyFingerprint(key);
    check.seen = seen;
    if (check.expected || !check.claim) {
      verify(check.expected !== null && check.expected === seen);
      return;
    }
    // The SSH public key blob starts with a length-prefixed key type (RFC 4253).
    const length = key.length >= 4 ? key.readUInt32BE(0) : 0;
    const type = length <= 128 && length <= key.length - 4 ? key.toString('ascii', 4, 4 + length) : '';
    const keyType = /^[a-zA-Z0-9._@+-]+$/.test(type) ? type : '—';
    void runHostKeyClaim(check, seen, address, keyType).then((stored) => {
      check.expected = stored;
      verify(stored === seen);
    });
  };
}

export interface HostKeyRefusal {
  code: 'HOST_KEY_CHANGED' | 'HOST_KEY_UNCONFIRMED';
  message: string;
}

/** Readable error for a refused handshake, or null if the key was not the cause. */
export function hostKeyRefusal(check: HostKeyCheck | undefined, label: string): HostKeyRefusal | null {
  if (!check?.seen) return null;
  const decision = decideHostKey(check.expected, check.seen);
  if (decision === 'mismatch') {
    return {
      code: 'HOST_KEY_CHANGED',
      message:
        `Host key for ${label} has changed (possible man-in-the-middle attack). ` +
        `Stored: ${check.expected}, received: ${check.seen}. ` +
        'If the server key was rotated on purpose, reset the stored host key in the host settings, ' +
        'then confirm the new fingerprint on the next connection.',
    };
  }
  // Declined, timed out while asking, or nobody could be asked: nothing was sent.
  if (decision === 'trust-new') {
    return {
      code: 'HOST_KEY_UNCONFIRMED',
      message:
        `The host key of ${label} (${check.seen}) was not confirmed, so the connection was closed ` +
        'before any credentials were sent. Connect again from the OwnShell window to review the fingerprint.',
    };
  }
  return null;
}
