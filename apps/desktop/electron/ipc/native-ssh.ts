import { BrowserWindow } from 'electron';
import { chmod, mkdtemp, rm, writeFile } from 'fs/promises';
import os from 'os';
import path from 'path';
import { Kysely } from 'kysely';
import { z } from 'zod';
import { Database, HostQueries, KeyQueries } from '@ownshell/core';
import { logger } from '../logger';
import { localPtyManager } from '../pty/local-pty-manager';
import { cryptoManager } from '../security/crypto';
import { safeHandle } from './safe-ipc';
import { assertJumpRouteAvailable } from '../ssh/host-key-store';
import { SSH_ALGORITHMS } from '../ssh/ssh2-compat';
import { tmuxRemoteCommand } from '../../src/components/terminal-view/persistentSession';

const nativeSshCreateSchema = z.object({
  hostId: z.string().min(1),
  cols: z.number().finite().positive().optional(),
  rows: z.number().finite().positive().optional(),
  /** tmux session number for hosts with persistent_session; ignored for other hosts. */
  tmuxSession: z.number().int().min(1).max(999).optional(),
  tmuxMissingMessage: z.string().max(300).optional(),
});

interface NativeSshKeyMaterial {
  keyPath?: string;
  cleanupPath?: string;
}

export function setupNativeSshHandlers(mainWindow: BrowserWindow, db: Kysely<Database>): void {
  const hostQueries = new HostQueries(db);
  const keyQueries = new KeyQueries(db);
  localPtyManager.setMainWindow(mainWindow);

  safeHandle('native-ssh:create', nativeSshCreateSchema, async (_event, params) => {
    let keyMaterial: NativeSshKeyMaterial = {};

    try {
      if (!cryptoManager.isUnlocked()) {
        throw new Error('App is locked. Please unlock to connect.');
      }

      const host = await hostQueries.getById(params.hostId);
      if (!host) {
        throw new Error(`Host not found: ${params.hostId}`);
      }

      await assertJumpRouteAvailable([host], db);
      if (host.jump_host_id) {
        throw new Error('Native OpenSSH terminal does not support OwnShell jump hosts yet.');
      }

      const args = [
        '-tt',
        '-o',
        'ServerAliveInterval=30',
        '-o',
        'ServerAliveCountMax=3',
        '-o',
        'TCPKeepAlive=yes',
        '-p',
        String(normalizePort(host.port)),
        ...hostKeyArgs(host.host_key_fingerprint),
      ];

      if (host.auth_type === 'key' && host.key_id) {
        const key = await keyQueries.getById(host.key_id);
        if (!key?.private_key_encrypted) {
          throw new Error('SSH key not found in database');
        }

        const privateKey = normalizePrivateKey(
          cryptoManager.decryptData(key.private_key_encrypted)
        );
        keyMaterial = await writeTemporaryPrivateKey(privateKey);
        args.push('-i', keyMaterial.keyPath!, '-o', 'IdentitiesOnly=yes');
      } else if (host.auth_type === 'password') {
        args.push('-o', 'PreferredAuthentications=password,keyboard-interactive,publickey');
      }

      // `--`: a host or user name starting with "-" must not be read as an ssh option.
      args.push('--', `${host.username}@${host.hostname}`);
      if (host.persistent_session === 1 && params.tmuxSession) {
        args.push(
          tmuxRemoteCommand(params.tmuxSession, params.tmuxMissingMessage ?? 'tmux not found')
        );
      }

      const result = localPtyManager.create({
        shell: '/usr/bin/ssh',
        args,
        cols: params.cols,
        rows: params.rows,
        env: {
          TERM_PROGRAM: 'OwnShell',
        },
        cleanupPaths: keyMaterial.cleanupPath ? [keyMaterial.cleanupPath] : [],
      });

      logger.info('Native OpenSSH PTY created', {
        sessionId: result.sessionId,
        hostId: host.id,
        hostname: host.hostname,
        username: host.username,
        authType: host.auth_type,
        hasTempKey: Boolean(keyMaterial.keyPath),
      });

      return { success: true, ...result };
    } catch (error) {
      if (keyMaterial.cleanupPath) {
        try {
          await rm(keyMaterial.cleanupPath, { recursive: true, force: true });
        } catch {
          // Best-effort cleanup. The PTY manager handles cleanup after successful spawns.
        }
      }

      logger.error('Failed to create native OpenSSH PTY', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to create native OpenSSH PTY',
      };
    }
  });

  logger.info('Native OpenSSH IPC handlers registered');
}

const FINGERPRINT_PATTERN = /^SHA256:[A-Za-z0-9+/]{43}$/;

/**
 * OpenSSH host key options. With a fingerprint on record, ssh only accepts the key OwnShell
 * stored: KnownHostsCommand vouches for the presented key (%f) only when it matches, and the
 * known_hosts files are ignored. Without one, OpenSSH asks as usual, even if ~/.ssh/config says
 * otherwise.
 *
 * Command line options win over ~/.ssh/config, so every session turns off what would skip the
 * prompt or the check: SSHFP records (VerifyHostKeyDNS) and the localhost exemption. A pinned
 * session also turns off the known_hosts IP check and connection sharing (an existing
 * ControlMaster socket would reuse a connection whose host key was never checked against the pin).
 * Without a pin, connection sharing stays as the user set it up: OwnShell has no key of its own to
 * enforce, and a shared socket was opened by the user's own ssh under their own known_hosts.
 *
 * ProxyJump / ProxyCommand from ~/.ssh/config stay: OwnShell's own jump hosts are not used here,
 * so they are the user's explicit route, and the pin is checked end to end through them. Those
 * hops are verified by OpenSSH against ~/.ssh/known_hosts, as in a normal terminal.
 */
export function hostKeyArgs(fingerprint: string | null | undefined): string[] {
  const noSkip = ['-o', 'VerifyHostKeyDNS=no', '-o', 'NoHostAuthenticationForLocalhost=no'];
  if (!fingerprint) return ['-o', 'StrictHostKeyChecking=ask', ...noSkip];
  if (!FINGERPRINT_PATTERN.test(fingerprint)) {
    throw new Error('The stored host key fingerprint is invalid. Reset it in the host settings.');
  }
  return [
    '-o',
    'StrictHostKeyChecking=yes',
    '-o',
    'FingerprintHash=sha256',
    '-o',
    'UserKnownHostsFile=/dev/null',
    '-o',
    'GlobalKnownHostsFile=/dev/null',
    '-o',
    'UpdateHostKeys=no',
    ...noSkip,
    '-o',
    'CheckHostIP=no',
    '-o',
    'ControlMaster=no',
    '-o',
    'ControlPath=none',
    // Same host key types and order as the built-in client, so ssh meets the key that was pinned.
    '-o',
    `HostKeyAlgorithms=${(SSH_ALGORITHMS.serverHostKey as string[]).join(',')}`,
    '-o',
    `KnownHostsCommand=/bin/sh -c '[ "$1" = "$2" ] && echo "$3 $4 $5"; exit 0' ownshell ${fingerprint} %f %H %t %K`,
  ];
}

function normalizePort(port: number): number {
  if (!Number.isFinite(port)) return 22;
  return Math.min(65535, Math.max(1, Math.floor(port)));
}

function normalizePrivateKey(privateKey: string): string {
  const normalized = privateKey.trim();
  return normalized.endsWith('\n') ? normalized : `${normalized}\n`;
}

async function writeTemporaryPrivateKey(privateKey: string): Promise<NativeSshKeyMaterial> {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'ownshell-ssh-'));
  await chmod(tempDir, 0o700);

  const keyPath = path.join(tempDir, 'id_ownshell');
  await writeFile(keyPath, privateKey, { mode: 0o600 });
  await chmod(keyPath, 0o600);

  return { keyPath, cleanupPath: tempDir };
}
