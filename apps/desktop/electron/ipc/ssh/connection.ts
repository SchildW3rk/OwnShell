import { v4 as uuidv4 } from 'uuid';
import { SSH2Adapter, JumpHostConfig } from '../../ssh/ssh2-adapter';
import { SSHStreamHandler } from '../../ssh/stream-handler';
import { cryptoManager } from '../../security/crypto';
import { logger } from '../../logger';
import { sshSessionManager } from '../../ssh/session-manager';
import { sshWorkerManager } from '../../ssh/worker-manager';
import { loadHostKeyCheck } from '../../ssh/host-key-store';
import { safeHandle } from '../safe-ipc';
import { sshConnectSchema } from '../schemas/ssh';
import { SSHAuthenticationError, SSHConnectionError, SSHTimeoutError } from '@ownshell/core';
import type { GetHostById, GetKeyById } from './types';
import type { SSHIPCContext } from './context';

export function setupSSHConnectionHandlers(ctx: SSHIPCContext) {
  const { mainWindow, hostQueries, keyQueries, buildJumpChain, useWorkerThreads } = ctx;
  const USE_WORKER_THREADS = useWorkerThreads;
  /**
   * Connect to SSH server and open shell
   * Supports multi-hop connections through jump hosts
   */
  safeHandle(
    'ssh:connect',
    sshConnectSchema,
    async (_event, { hostId }) => {
      const sessionId = uuidv4();

      try {
        if (!cryptoManager.isUnlocked()) {
          throw new SSHConnectionError('App is locked. Please unlock to connect.');
        }

        const host = await hostQueries.getById(hostId);
        if (!host) throw new SSHConnectionError('SSH host not found');
        const params = {
          hostId,
          hostname: host.hostname,
          port: host.port,
          username: host.username,
          jumpHostId: host.jump_host_id,
        };
        let password: string | undefined;
        let privateKey: string | undefined;
        let passphrase: string | undefined;
        if (host.auth_type === 'password' && host.password_encrypted) {
          password = cryptoManager.decryptData(host.password_encrypted);
        } else if (host.auth_type === 'key' && host.key_id) {
          const key = await keyQueries.getById(host.key_id);
          if (!key) throw new SSHConnectionError('SSH key not found');
          privateKey = cryptoManager.decryptData(key.private_key_encrypted).trim() + '\n';
          if (key.passphrase_encrypted) {
            passphrase = cryptoManager.decryptData(key.passphrase_encrypted);
          }
        }

        // Build jump host chain if jump_host_id is provided
        let jumpChain: JumpHostConfig[] = [];
        if (params.jumpHostId) {
          logger.info('Building jump host chain', { jumpHostId: params.jumpHostId });

          // Define functions to fetch host and key data
          const getHostById: GetHostById = async (id: string) => {
            const host = await hostQueries.getById(id);
            if (!host) return null;
            return {
              id: host.id,
              label: host.label,
              hostname: host.hostname,
              port: host.port,
              username: host.username,
              auth_type: host.auth_type as 'password' | 'key',
              password_encrypted: host.password_encrypted,
              key_id: host.key_id,
              jump_host_id: host.jump_host_id,
            };
          };

          const getKeyById: GetKeyById = async (id: string) => {
            const key = await keyQueries.getById(id);
            if (!key) return null;
            return {
              private_key_encrypted: key.private_key_encrypted,
              passphrase_encrypted: key.passphrase_encrypted,
            };
          };

          jumpChain = await buildJumpChain(params.jumpHostId, getHostById, getKeyById);

          logger.info('Jump host chain built', {
            chainLength: jumpChain.length,
            hops: jumpChain.map((j) => j.label).join(' -> '),
          });
        }

        // Connection config
        const connectionConfig = {
          host: params.hostname,
          port: params.port,
          username: params.username,
          password,
          privateKey,
          passphrase,
          readyTimeout: 20000, // 20 seconds
          keepaliveInterval: 10000, // 10 seconds
          hostKey: await loadHostKeyCheck(params.hostId),
        };

        // Worker Threads path (v1.21.0): Use isolated Worker for SSH connection
        // Note: Jump hosts are not yet supported with Worker Threads
        if (USE_WORKER_THREADS && jumpChain.length === 0) {
          logger.info('Using Worker Thread for SSH connection', { sessionId });

          // Register session with isWorkerSession=true, no client needed
          sshSessionManager.createSession(
            sessionId,
            null, // No client in Main Process
            params.hostId,
            params.hostname,
            params.username,
            null, // No stream handler, worker handles output
            true, // isWorkerSession
            sessionId // workerId = sessionId for simplicity
          );

          // Connect via Worker Manager
          await sshWorkerManager.connect(sessionId, params.hostId, connectionConfig);

          logger.info('SSH session established via Worker', {
            sessionId,
            hostname: params.hostname,
            username: params.username,
          });
        } else {
          // Legacy Main Process path (or jump hosts)
          if (jumpChain.length > 0 && USE_WORKER_THREADS) {
            logger.info('Jump hosts detected, using Main Process path', {
              sessionId,
              jumpHosts: jumpChain.length,
            });
          }

          // Create SSH client
          const client = new SSH2Adapter();

          // Register session in SessionManager
          const managedSession = sshSessionManager.createSession(
            sessionId,
            client,
            params.hostId,
            params.hostname,
            params.username,
            null, // streamHandler added later
            false // not a worker session
          );

          // Connect to SSH server (with or without jump hosts)
          if (jumpChain.length > 0) {
            await client.connectWithJumpChain(connectionConfig, jumpChain);
          } else {
            await client.connect(connectionConfig);
          }

          logger.info('SSH client connected, opening shell', { sessionId });

          // Open interactive shell
          const shell = await client.shell({
            term: 'xterm', // Plain xterm for maximum compatibility
            cols: 80,
            rows: 24,
          });

          // Create stream handler with adaptive buffering
          const streamHandler = new SSHStreamHandler(mainWindow, shell, {
            sessionId,
            maxBufferSize: 8192, // 8KB
          });

          // Attach stream handler to the managed session
          managedSession.streamHandler = streamHandler;

          logger.info('SSH session established', {
            sessionId,
            hostname: params.hostname,
            username: params.username,
            jumpHosts: jumpChain.length,
          });
        }

        return {
          success: true,
          sessionId,
        };
      } catch (error) {
        // Clean up session on error
        sshSessionManager.disconnect(sessionId, 'connection-failed');

        logger.error('SSH connection failed', {
          sessionId,
          error,
        });

        // Map error types for better UI feedback
        let errorMessage = 'Unknown error';
        let errorType = 'SSHConnectionError';

        if (error instanceof SSHAuthenticationError) {
          errorMessage = error.message;
          errorType = 'SSHAuthenticationError';
        } else if (error instanceof SSHTimeoutError) {
          errorMessage = error.message;
          errorType = 'SSHTimeoutError';
        } else if (error instanceof SSHConnectionError) {
          errorMessage = error.message;
          errorType = 'SSHConnectionError';
        } else if (error instanceof Error) {
          errorMessage = error.message;
        }

        return {
          success: false,
          error: {
            message: errorMessage,
            type: errorType,
          },
        };
      }
    }
  );


}
