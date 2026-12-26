/**
 * SFTP Connection Manager (v1.16.0)
 *
 * Manages standalone SFTP connections independent of SSH terminal sessions.
 * This allows SFTP-only connections without requiring a full SSH shell.
 *
 * Features:
 * - Standalone SFTP connections (no terminal required)
 * - Connection pooling and reuse
 * - Automatic reconnection on failure
 * - Jump host support
 * - Connection status tracking
 */

import { v4 as uuidv4 } from 'uuid';
import { SSH2Adapter } from '../ssh/ssh2-adapter';
import { ISSHSFTP, SSHConnectionError } from '@ownshell/core';
import { cryptoManager } from '../security/crypto';
import { logger } from '../logger';
import { loadHostKeyCheck, loadHostRoute } from '../ssh/host-key-store';
import { buildJumpChain } from '../ipc/ssh/jump-chain';

/**
 * SFTP Connection status
 */
export type SFTPConnectionStatus = 'connecting' | 'connected' | 'disconnected' | 'error';

/**
 * SFTP Connection configuration
 */
export interface SFTPConnectionConfig {
  hostId: string;
  hostname: string;
  port: number;
  username: string;
  authType: 'password' | 'key';
  jumpHostId?: string | null;
}

/**
 * SFTP Connection instance
 */
export interface SFTPConnection {
  id: string;
  hostId: string;
  hostname: string;
  username: string;
  status: SFTPConnectionStatus;
  client: SSH2Adapter;
  sftpClient: ISSHSFTP | null;
  createdAt: number;
  lastActivityAt: number;
  error?: string;
}

/**
 * Database query function types (injected at setup)
 */
export type GetHostById = (id: string) => Promise<{
  id: string;
  label: string;
  hostname: string;
  port: number;
  username: string;
  auth_type: 'password' | 'key';
  password_encrypted?: string | null;
  key_id?: string | null;
  jump_host_id?: string | null;
} | null>;

export type GetKeyById = (id: string) => Promise<{
  private_key_encrypted: string;
  passphrase_encrypted?: string | null;
} | null>;

/**
 * SFTP Connection Manager Singleton
 *
 * Manages all standalone SFTP connections for the application.
 */
class SFTPConnectionManager {
  private connections = new Map<string, SFTPConnection>();
  private queueConnections = new Map<string, string>();
  private pendingHostConnections = new Map<string, Promise<ISSHSFTP>>();
  private getHostById: GetHostById | null = null;
  private getKeyById: GetKeyById | null = null;

  /**
   * Initialize the manager with database query functions
   */
  setup(getHostById: GetHostById, getKeyById: GetKeyById): void {
    this.getHostById = getHostById;
    this.getKeyById = getKeyById;
    logger.info('SFTP Connection Manager initialized');
  }

  /**
   * Connect to an SFTP server
   *
   * @param config - Connection configuration
   * @returns Connection ID
   */
  async connect(config: SFTPConnectionConfig): Promise<string> {
    const connectionId = uuidv4();

    logger.info('SFTP standalone connection requested', {
      connectionId,
      hostId: config.hostId,
      hostname: config.hostname,
      port: config.port,
      username: config.username,
      authType: config.authType,
      hasJumpHost: !!config.jumpHostId,
    });

    // Check if app is unlocked
    if (!cryptoManager.isUnlocked()) {
      throw new SSHConnectionError('App is locked. Please unlock to connect.');
    }

    // Create connection entry
    const connection: SFTPConnection = {
      id: connectionId,
      hostId: config.hostId,
      hostname: config.hostname,
      username: config.username,
      status: 'connecting',
      client: new SSH2Adapter(),
      sftpClient: null,
      createdAt: Date.now(),
      lastActivityAt: Date.now(),
    };

    this.connections.set(connectionId, connection);

    try {
      // One snapshot of the host and its jump hosts: the connection and every host key check use it.
      const route = await loadHostRoute(config.hostId);
      const host = route[0];
      if (!this.getKeyById) {
        throw new SSHConnectionError('SFTP connection manager is not initialized');
      }

      // Decrypt credentials
      let password: string | undefined;
      let privateKey: string | undefined;
      let passphrase: string | undefined;

      if (host.auth_type === 'password') {
        if (!host.password_encrypted) {
          throw new SSHConnectionError(
            'Password authentication requires a password, but none stored'
          );
        }
        password = cryptoManager.decryptData(host.password_encrypted);
      } else if (host.auth_type === 'key') {
        if (!host.key_id) {
          throw new SSHConnectionError('Key authentication requires a key, but none configured');
        }
        const key = await this.getKeyById(host.key_id);
        if (!key) throw new SSHConnectionError(`SSH key not found: ${host.key_id}`);
        privateKey = cryptoManager.decryptData(key.private_key_encrypted).trim() + '\n';
        if (key.passphrase_encrypted) {
          passphrase = cryptoManager.decryptData(key.passphrase_encrypted);
        }
      }

      // Build jump host chain if needed
      const jumpChain = await buildJumpChain(route, this.getKeyById);
      if (jumpChain.length > 0) {
        logger.info('Jump host chain built for SFTP', {
          connectionId,
          chainLength: jumpChain.length,
        });
      }

      // Connection configuration
      const connectionConfig = {
        host: host.hostname,
        port: host.port,
        username: host.username,
        password,
        privateKey,
        passphrase,
        readyTimeout: 30000,
        keepaliveInterval: 10000,
        hostKey: loadHostKeyCheck(route),
      };

      // Connect (with or without jump hosts)
      if (jumpChain.length > 0) {
        await connection.client.connectWithJumpChain(connectionConfig, jumpChain);
      } else {
        await connection.client.connect(connectionConfig);
      }

      // Initialize SFTP session
      connection.sftpClient = await connection.client.sftp();
      connection.status = 'connected';
      connection.lastActivityAt = Date.now();

      logger.info('SFTP standalone connection established', {
        connectionId,
        hostname: config.hostname,
        username: config.username,
      });

      // Setup disconnect handler
      connection.client.onClose(() => {
        logger.info('SFTP connection closed', { connectionId });
        connection.status = 'disconnected';
      });

      connection.client.onError((error) => {
        logger.error('SFTP connection error', { connectionId, error: error.message });
        connection.status = 'error';
        connection.error = error.message;
      });

      return connectionId;
    } catch (error) {
      // Update connection status on error
      connection.status = 'error';
      connection.error = error instanceof Error ? error.message : String(error);

      logger.error('SFTP standalone connection failed', {
        connectionId,
        error: connection.error,
      });

      // Clean up failed connection
      try {
        connection.client.destroy();
      } catch {
        // Ignore cleanup errors
      }
      this.connections.delete(connectionId);

      throw error;
    }
  }

  // Never reconnect automatically when checking an old failure.
  activeTransferClient(hostId: string, failedAt: number): ISSHSFTP | null {
    const id = this.queueConnections.get(hostId);
    const connection = id ? this.connections.get(id) : undefined;
    if (!connection || connection.createdAt > failedAt || !this.isConnected(connection.id)) return null;
    return connection.sftpClient;
  }

  /**
   * Resolve a queue-owned transport. A standalone pane's connection must not be
   * borrowed: its unmount cleanup is allowed to disconnect that connection.
   */
  async ensureClientForHost(hostId: string): Promise<ISSHSFTP> {
    const queueConnectionId = this.queueConnections.get(hostId);
    const connection = queueConnectionId ? this.connections.get(queueConnectionId) : undefined;
    if (
      connection?.status === 'connected' &&
      connection.sftpClient &&
      connection.client.isConnected()
    ) {
      connection.lastActivityAt = Date.now();
      return connection.sftpClient;
    }

    const pending = this.pendingHostConnections.get(hostId);
    if (pending) return pending;

    const attempt = (async () => {
      this.queueConnections.delete(hostId);
      if (connection) await this.disconnect(connection.id);
      if (!this.getHostById) {
        throw new SSHConnectionError('SFTP connection manager is not initialized');
      }
      const host = await this.getHostById(hostId);
      if (!host) throw new SSHConnectionError('SFTP host not found');

      const connectionId = await this.connect({
        hostId: host.id,
        hostname: host.hostname,
        port: host.port,
        username: host.username,
        authType: host.auth_type,
        jumpHostId: host.jump_host_id,
      });
      const client = this.getSFTPClient(connectionId);
      if (!client) throw new SSHConnectionError('SFTP connection is no longer active');
      this.queueConnections.set(hostId, connectionId);
      return client;
    })();
    this.pendingHostConnections.set(hostId, attempt);
    try {
      return await attempt;
    } finally {
      if (this.pendingHostConnections.get(hostId) === attempt) {
        this.pendingHostConnections.delete(hostId);
      }
    }
  }

  /**
   * Get a connection by ID
   */
  getConnection(connectionId: string): SFTPConnection | undefined {
    const connection = this.connections.get(connectionId);
    if (connection) {
      connection.lastActivityAt = Date.now();
    }
    return connection;
  }

  /**
   * Get SFTP client for a connection
   */
  getSFTPClient(connectionId: string): ISSHSFTP | null {
    const connection = this.getConnection(connectionId);
    if (!connection || connection.status !== 'connected') {
      return null;
    }
    return connection.sftpClient;
  }

  /**
   * Check if a connection is active
   */
  isConnected(connectionId: string): boolean {
    const connection = this.connections.get(connectionId);
    return connection?.status === 'connected' && connection.client.isConnected();
  }

  /**
   * Disconnect a connection
   */
  async disconnect(connectionId: string): Promise<void> {
    const connection = this.connections.get(connectionId);
    if (!connection) {
      logger.warn('Attempted to disconnect non-existent SFTP connection', { connectionId });
      return;
    }

    logger.info('Disconnecting SFTP connection', {
      connectionId,
      hostname: connection.hostname,
    });

    try {
      // Close SFTP session
      if (connection.sftpClient) {
        await connection.sftpClient.close();
      }

      // Disconnect SSH client
      await connection.client.disconnect();

      // Cleanup
      connection.client.destroy();
    } catch (error) {
      logger.warn('Error during SFTP disconnect', {
        connectionId,
        error: error instanceof Error ? error.message : String(error),
      });
    }

    this.connections.delete(connectionId);
    if (this.queueConnections.get(connection.hostId) === connectionId) {
      this.queueConnections.delete(connection.hostId);
    }
    logger.info('SFTP connection disconnected', { connectionId });
  }

  /**
   * Disconnect all connections for a host
   */
  async disconnectByHost(hostId: string): Promise<void> {
    const toDisconnect: string[] = [];

    for (const [id, connection] of this.connections) {
      if (connection.hostId === hostId) {
        toDisconnect.push(id);
      }
    }

    for (const connectionId of toDisconnect) {
      await this.disconnect(connectionId);
    }

    logger.info('Disconnected all SFTP connections for host', {
      hostId,
      count: toDisconnect.length,
    });
  }

  /**
   * Get all active connections
   */
  getAllConnections(): SFTPConnection[] {
    return Array.from(this.connections.values());
  }

  /**
   * Disconnect all connections
   */
  async disconnectAll(): Promise<void> {
    const connectionIds = Array.from(this.connections.keys());

    for (const connectionId of connectionIds) {
      await this.disconnect(connectionId);
    }

    logger.info('All SFTP connections disconnected', { count: connectionIds.length });
  }

  /**
   * Get connection stats for debugging
   */
  getStats(): {
    totalConnections: number;
    connectedCount: number;
    disconnectedCount: number;
    errorCount: number;
  } {
    let connectedCount = 0;
    let disconnectedCount = 0;
    let errorCount = 0;

    for (const connection of this.connections.values()) {
      switch (connection.status) {
        case 'connected':
          connectedCount++;
          break;
        case 'disconnected':
          disconnectedCount++;
          break;
        case 'error':
          errorCount++;
          break;
      }
    }

    return {
      totalConnections: this.connections.size,
      connectedCount,
      disconnectedCount,
      errorCount,
    };
  }
}

// Export singleton instance
export const sftpConnectionManager = new SFTPConnectionManager();
