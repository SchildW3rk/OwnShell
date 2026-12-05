import type { Algorithms, ClientChannel, ConnectConfig as Ssh2ConnectConfig } from 'ssh2';
import { createHostVerifier, HOST_KEY_PROMPT_TIMEOUT_MS, type HostKeyCheck } from './host-key';

/**
 * Shared ssh2 connect options (used by the main process and the terminal worker,
 * so this module must stay free of Electron/logger imports).
 *
 * ssh2's defaults already leave out SHA-1 key exchange, ssh-dss and CBC ciphers; only the
 * SHA-1 `ssh-rsa` host key signature is removed here, as in OpenSSH 8.8+. RSA host keys keep
 * working through rsa-sha2-512/256.
 */
export const SSH_ALGORITHMS: Algorithms = {
  serverHostKey: [
    'ssh-ed25519',
    'ecdsa-sha2-nistp256',
    'ecdsa-sha2-nistp384',
    'ecdsa-sha2-nistp521',
    'rsa-sha2-512',
    'rsa-sha2-256',
  ],
};

/** Readable error when the server only offers algorithms OwnShell does not enable, else null. */
export function legacyAlgorithmMessage(err: Error, label: string): string | null {
  if (!/^Handshake failed: no matching/.test(err.message)) return null;
  return (
    `${label} only offers outdated SSH algorithms (such as SHA-1 key exchange, ssh-rsa or ` +
    'ssh-dss host keys, or CBC ciphers), which OwnShell does not use. ' +
    `Update the server's SSH configuration. (${err.message})`
  );
}

export interface ConnectOptionsInput {
  host: string;
  port: number;
  username: string;
  password?: string;
  privateKey?: string;
  passphrase?: string;
  readyTimeout?: number;
  keepaliveInterval?: number;
  /** Required: every connection is checked against the host's stored key (TOFU). */
  hostKey: HostKeyCheck;
}

export function toConnectOptions(
  config: ConnectOptionsInput,
  viaStream: boolean,
  stream?: ClientChannel
): Ssh2ConnectConfig {
  const baseOptions = {
    username: config.username,
    password: config.password,
    privateKey: normalizePrivateKey(config.privateKey),
    passphrase: config.passphrase,
    // Backstop only: OwnShell's own handshake deadline (watchHandshake) pauses while the user
    // answers a host key prompt, ssh2's readyTimeout cannot.
    readyTimeout: (config.readyTimeout || 30000) + HOST_KEY_PROMPT_TIMEOUT_MS,
    keepaliveInterval: config.keepaliveInterval || 10000,
    tryKeyboard: true,
    algorithms: SSH_ALGORITHMS,
    hostVerifier: createHostVerifier(config.hostKey, `${config.host}:${config.port}`),
  };

  if (viaStream) {
    return { ...baseOptions, sock: stream };
  }

  return { ...baseOptions, host: config.host, port: config.port };
}

function normalizePrivateKey(privateKey?: string): string | undefined {
  if (!privateKey) {
    return undefined;
  }

  const cleanKey = privateKey.toString().trim();
  return cleanKey.endsWith('\n') ? cleanKey : `${cleanKey}\n`;
}
