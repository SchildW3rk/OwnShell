import { v4 as uuidv4 } from 'uuid';
import type { Database, DBConnectionsTable, SettingsQueries } from '@ownshell/core';
import type { Kysely } from 'kysely';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { BrowserWindow, dialog } from 'electron';
import { ConnectionString } from 'mongodb-connection-string-url';
import { z } from 'zod';
import { dbConnectionManager } from '../../db-explorer/connection-manager';
import {
  caCertificateFingerprint,
  MAX_CA_PEM_LENGTH,
  resolveSslMode,
  type DbSslMode,
} from '../../db-explorer/connection/tls-options';
import { guardMongoDestinations } from '../../db-explorer/connection/test-connection';
import type { TestConnectionConfig } from '../../db-explorer/connection/types';
import { resolveDestination } from '../../s3/endpoint';
import { cliTls, pgDatabaseArg } from '../../db-explorer/dump/command-builders';
import {
  applyUriCredentials,
  assertMongoDirectConnection,
  assertNoSecretUriOptions,
  connectionUriForRenderer,
  MongoUriOptionError,
  splitUriCredentials,
  type SplitUri,
} from '../../db-explorer/connection/uri-credentials';
import { localPtyManager } from '../../pty/local-pty-manager';
import { cryptoManager } from '../../security/crypto';
import { logger } from '../../logger';
import { resolveExecutable } from '../../utils/executable-resolver';
import { safeHandle, safeHandleArgs } from '../safe-ipc';
import { confirmPrivateDestination } from '../s3/private-destination';
import { idSchema, noPayloadSchema, dbConnectionBaseSchema, dbConnectionUpdateArgsSchema, dbConnectionTestSchema } from '../schemas/database-explorer';
import { DBExplorerHandlerContext } from './context';
import { confirmMongoDestination } from './core';

const createDbShellPtySchema = z.object({
  connectionId: idSchema,
  cols: z.number().finite().positive().optional(),
  rows: z.number().finite().positive().optional(),
});

/** Profile columns the renderer may see: never the encrypted password or CA. */
const RENDERER_COLUMNS = [
  'id', 'name', 'type', 'host', 'port', 'database', 'username', 'connection_mode', 'ssh_host_id',
  'ssh_tunnel_enabled', 'ssl_enabled', 'ssl_mode', 'ssl_ca_fingerprint', 'ssl_legacy_hint',
  'read_only', 'color', 'file_path', 'is_remote', 'remote_path', 'remote_host_id',
  'local_cache_path', 'last_sync_at', 'auth_database', 'replica_set', 'connection_uri',
  'direct_connection', 'read_preference', 'execution_mode', 'docker_container', 'favorite',
  'folder_id', 'sort_order', 'created_at', 'updated_at',
] as const satisfies readonly (keyof DBConnectionsTable)[];

export type RendererDBConnection = Partial<Pick<DBConnectionsTable, (typeof RENDERER_COLUMNS)[number]>> & {
  hasPassword: boolean;
};

/** The renderer gets whether a password is saved, never its ciphertext (or the CA's). */
function toRendererConnection(connection: Partial<DBConnectionsTable>): RendererDBConnection {
  const view: Record<string, unknown> = { hasPassword: !!connection.password_encrypted };
  for (const column of RENDERER_COLUMNS) {
    if (column in connection) view[column] = connection[column];
  }
  // Rows saved by older versions can still hold a password or secret option in the string.
  if ('connection_uri' in view) view.connection_uri = connectionUriForRenderer(connection.connection_uri);
  return view as RendererDBConnection;
}

/**
 * Moves secrets out of connection strings saved by older versions: a URI password goes to the
 * encrypted column (a password already stored there wins), the user name to its column if empty.
 * Secret options and strings that cannot be split are dropped: there is no encrypted column for
 * them, and the driver could not use an unsplittable string either. Idempotent (a clean string
 * splits to itself) and atomic. Returns the names of profiles that lost something, to tell the user.
 */
export async function migrateLegacyConnectionUris(db: Kysely<Database>): Promise<string[]> {
  if (!cryptoManager.isUnlocked()) return [];
  const changedProfiles: string[] = [];
  await db.transaction().execute(async (trx) => {
    const rows = await trx
      .selectFrom('db_connections')
      .select(['id', 'name', 'connection_uri', 'username', 'password_encrypted'])
      .where('connection_uri', 'is not', null)
      .execute();
    for (const row of rows) {
      let split: SplitUri | null = null;
      try {
        split = splitUriCredentials(row.connection_uri as string);
      } catch {
        logger.warn('Removed a stored connection string that is not valid', { id: row.id });
      }
      if (split?.uri === row.connection_uri) continue;
      const patch: { connection_uri: string | null; username?: string; password_encrypted?: string } = {
        connection_uri: split?.uri ?? null,
      };
      if (split?.username && !row.username) patch.username = split.username;
      if (split?.password && !row.password_encrypted) {
        patch.password_encrypted = cryptoManager.encryptData(split.password);
      }
      // Two different passwords: the saved one wins, so the user must check which one is right.
      const droppedPassword = !!split?.password && !!row.password_encrypted;
      if (droppedPassword) {
        logger.warn('Removed a password from a stored connection string, kept the saved password', { id: row.id });
      }
      if (split?.secretOptions.length) {
        logger.warn('Removed secret options from a stored connection string', { id: row.id, options: split.secretOptions });
      }
      if (!split || split.secretOptions.length || droppedPassword) changedProfiles.push(row.name);
      await trx.updateTable('db_connections').set(patch).where('id', '=', row.id).execute();
    }
  });
  return changedProfiles;
}

/** Profile columns an open session or shell was started with. */
const SESSION_COLUMNS = [
  'type', 'host', 'port', 'database', 'username', 'connection_uri', 'connection_mode',
  'ssh_host_id', 'ssh_tunnel_enabled', 'ssl_mode', 'ssl_enabled', 'ssl_ca_fingerprint',
  'read_only', 'auth_database', 'replica_set', 'direct_connection', 'read_preference',
  'file_path', 'is_remote', 'remote_host_id', 'execution_mode', 'docker_container',
] as const satisfies readonly (keyof DBConnectionsTable)[];

/** Shell PTYs started per profile. shortcut: ids of exited shells stay until the profile changes (kill ignores them), prune on PTY exit if this grows. */
const shellSessions = new Map<string, Set<string>>();

/** Ends a profile's open sessions and shells, so a reconnect has to read it again. */
export async function endProfileSessions(id: string): Promise<void> {
  await dbConnectionManager.disconnectForConfig(id);
  for (const sessionId of shellSessions.get(id) ?? []) localPtyManager.kill(sessionId);
  shellSessions.delete(id);
}

/** Ends every profile's sessions and shells, e.g. after a backup restore replaced the rows. */
export async function endAllProfileSessions(): Promise<void> {
  dbConnectionManager.invalidateAllConfigs();
  await dbConnectionManager.disconnectAll();
  for (const ids of shellSessions.values()) for (const sessionId of ids) localPtyManager.kill(sessionId);
  shellSessions.clear();
}

/** Validated CA columns for a create/update; null clears them. */
function caColumns(pem: string | null) {
  if (pem === null) return { ssl_ca_encrypted: null, ssl_ca_fingerprint: null };
  const fingerprint = caCertificateFingerprint(pem);
  return { ssl_ca_encrypted: cryptoManager.encryptData(pem), ssl_ca_fingerprint: fingerprint };
}

function appendArg(args: string[], flag: string, value?: string | number | null): void {
  if (value === undefined || value === null || value === '') return;
  args.push(flag, String(value));
}

function getHost(connection: DBConnectionsTable): string | null {
  return connection.host?.trim() || null;
}

function getPort(connection: DBConnectionsTable, fallback: number): number {
  return connection.port && Number.isFinite(connection.port) ? connection.port : fallback;
}

function getStoredPassword(connection: DBConnectionsTable): string | undefined {
  if (!connection.password_encrypted) return undefined;
  return cryptoManager.decryptData(connection.password_encrypted);
}

function sanitizeConnectionUriForStorage(value?: string | null): string | null {
  if (!value) return null;
  const split = splitUriCredentials(value);
  assertNoSecretUriOptions(split);
  if (/^mongodb(\+srv)?:/i.test(split.uri)) assertMongoDirectConnection(new ConnectionString(split.uri));
  return split.uri;
}

/** The mongosh URI with the user name but never the password (see buildShellLaunch). */
function buildMongoUri(connection: DBConnectionsTable): string {
  if (connection.connection_uri) {
    // Also drops a password or secret option that an older version stored in the string.
    const split = splitUriCredentials(connection.connection_uri);
    return applyUriCredentials(split.uri, connection.username || split.username);
  }

  const host = getHost(connection) || '127.0.0.1';
  const port = getPort(connection, 27017);
  const database = connection.database?.trim() || '';
  const uriPath = database ? `/${encodeURIComponent(database)}` : '';
  const params = new URLSearchParams();
  const authSource = connection.auth_database?.trim();
  if (authSource) params.set('authSource', authSource);
  if (connection.replica_set) params.set('replicaSet', connection.replica_set);
  if (connection.direct_connection !== null && connection.direct_connection !== undefined) {
    params.set('directConnection', connection.direct_connection === 1 ? 'true' : 'false');
  }
  if (connection.read_preference) params.set('readPreference', connection.read_preference);
  const uriQuery = params.size > 0 ? `?${params.toString()}` : '';
  const username = connection.username?.trim();
  const auth = username ? `${encodeURIComponent(username)}@` : '';

  return `mongodb://${auth}${host}:${port}${uriPath}${uriQuery}`;
}

export function buildShellLaunch(connection: DBConnectionsTable, caPath?: string): {
  shell: string | null;
  args: string[];
  env?: Record<string, string>;
  tool?: string;
  reason?: 'ssh' | 'unsupported' | 'missing-target' | 'missing-tool' | 'read-only' | 'redis-tls-verify';
} {
  // The raw CLI gets the stored (writable) credentials; read-only is only enforced in OwnShell's
  // own query paths, so no shell for read-only profiles, whatever the renderer asks.
  if (connection.read_only === 1) {
    return { shell: null, args: [], reason: 'read-only' };
  }
  if (connection.connection_mode === 'ssh') {
    return { shell: null, args: [], reason: 'ssh' };
  }

  const password = getStoredPassword(connection);
  // The profile's TLS settings, as the dump tools use them (cliTls); the CA file comes from the handler.
  const tls = cliTls({ type: connection.type, sslMode: resolveSslMode(connection) } as Parameters<typeof cliTls>[0], caPath);

  switch (connection.type) {
    case 'postgres': {
      const host = getHost(connection);
      if (!host) return { shell: null, args: [], reason: 'missing-target' };

      const tool = 'psql';
      const shell = resolveExecutable(tool);
      if (!shell) return { shell: null, args: [], reason: 'missing-tool', tool };

      const args: string[] = [];
      appendArg(args, '-h', host);
      appendArg(args, '-p', getPort(connection, 5432));
      appendArg(args, '-U', connection.username);
      if (connection.database) appendArg(args, '-d', pgDatabaseArg(connection.database));

      return {
        shell,
        args,
        tool,
        env: { ...tls.env, ...(password ? { PGPASSWORD: password } : {}) },
      };
    }

    case 'mysql': {
      const host = getHost(connection);
      if (!host) return { shell: null, args: [], reason: 'missing-target' };

      const tool = 'mysql';
      const shell = resolveExecutable(tool);
      if (!shell) return { shell: null, args: [], reason: 'missing-tool', tool };

      const args: string[] = [];
      appendArg(args, '-h', host);
      appendArg(args, '-P', getPort(connection, 3306));
      appendArg(args, '-u', connection.username);
      args.push(...tls.args);
      if (connection.database) {
        args.push(connection.database);
      }

      return {
        shell,
        args,
        tool,
        env: password ? { MYSQL_PWD: password } : undefined,
      };
    }

    case 'mongodb': {
      const host = getHost(connection);
      if (!host) return { shell: null, args: [], reason: 'missing-target' };

      const tool = 'mongosh';
      const shell = resolveExecutable(tool);
      if (!shell) return { shell: null, args: [], reason: 'missing-tool', tool };

      // mongosh takes a password only in its arguments or the URI, which every local process can
      // read (ps). So it gets the URI with the user name only and asks for the password itself.
      // TLS as the explorer's driver uses it; the CA file is added by the handler (--tlsCAFile).
      const args = [buildMongoUri(connection)];
      const sslMode = resolveSslMode(connection);
      if (sslMode !== 'disabled') args.push('--tls');
      if (sslMode === 'require-no-verify') args.push('--tlsAllowInvalidCertificates');
      if (sslMode === 'require' && caPath) args.push('--tlsCAFile', caPath);
      return { shell, args, tool };
    }

    case 'redis': {
      const host = getHost(connection);
      if (!host) return { shell: null, args: [], reason: 'missing-target' };

      // redis-cli checks the CA chain but not the host name (no option for it, 8.x included), so
      // another server with a certificate from the same CA could pose as this one. As for exports.
      if (resolveSslMode(connection) === 'require') return { shell: null, args: [], reason: 'redis-tls-verify' };

      const tool = 'redis-cli';
      const shell = resolveExecutable(tool);
      if (!shell) return { shell: null, args: [], reason: 'missing-tool', tool };

      const args: string[] = [];
      appendArg(args, '-h', host);
      appendArg(args, '-p', getPort(connection, 6379));
      args.push(...tls.args);

      const dbIndex = Number(connection.database);
      if (Number.isInteger(dbIndex) && dbIndex >= 0) {
        appendArg(args, '-n', dbIndex);
      }

      return {
        shell,
        args,
        tool,
        env: password ? { REDISCLI_AUTH: password } : undefined,
      };
    }

    case 'sqlite': {
      if (!connection.file_path) return { shell: null, args: [], reason: 'missing-target' };

      const tool = 'sqlite3';
      const shell = resolveExecutable(tool);
      if (!shell) return { shell: null, args: [], reason: 'missing-tool', tool };

      return { shell, args: [connection.file_path], tool };
    }

    default:
      return { shell: null, args: [], reason: 'unsupported' };
  }
}

/**
 * A PostgreSQL host that is one absolute path: libpq's Unix socket directory, a local socket that
 * needs no destination check. A list (`/tmp,db.example.com`) is not: it can also reach a network host.
 */
export function isPgSocketDir(connection: Pick<DBConnectionsTable, 'type' | 'host'>): boolean {
  return connection.type === 'postgres' && /^\/[^,]*$/.test(connection.host?.trim() ?? '');
}

/**
 * Destination rules for a CLI shell, as for the explorer's own connect. Returns false when the user
 * declined a private MongoDB destination; throws on a metadata destination.
 * shortcut: the CLI resolves and dials hosts itself (mongosh also finds replica set members), so the
 * explorer's per-socket lookup hook cannot apply: a DNS answer that changes after this check, or a
 * member the server announces, is not checked. Upgrade only by proxying the CLI's traffic.
 */
async function checkShellDestination(
  connection: DBConnectionsTable,
  confirm: (destination: string) => Promise<boolean>
): Promise<boolean> {
  if (connection.type === 'mongodb') {
    const guard = await guardMongoDestinations({
      type: 'mongodb',
      host: getHost(connection) ?? '',
      port: getPort(connection, 27017),
      database: connection.database || undefined,
      username: connection.username || undefined,
      connectionUri: connection.connection_uri || undefined,
      authDatabase: connection.auth_database || undefined,
      replicaSet: connection.replica_set || undefined,
      directConnection: connection.direct_connection === 1,
      readPreference: connection.read_preference || undefined,
      // mongosh dials the saved URI (or host) directly, also for profiles with a tunnel.
      connectionMode: 'local',
      sshTunnelEnabled: false,
    } satisfies TestConnectionConfig, confirm);
    return guard !== null;
  }
  // Throws on a metadata address; private targets are what these shells are mostly for.
  if (connection.type !== 'sqlite' && !isPgSocketDir(connection)) await resolveDestination(getHost(connection) ?? '');
  return true;
}

/** The profile's CA in a private temp dir for the shell's CA option, or null when it needs none. */
async function writeShellCa(connection: DBConnectionsTable): Promise<{ dir: string; file: string } | null> {
  if (connection.type === 'sqlite' || !connection.ssl_ca_encrypted || resolveSslMode(connection) !== 'require') return null;
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'ownshell-ca-'));
  const file = path.join(dir, 'ca.pem');
  await fs.writeFile(file, cryptoManager.decryptData(connection.ssl_ca_encrypted), { mode: 0o600 });
  return { dir, file };
}

export function setupDBConnectionHandlers(
  ctx: DBExplorerHandlerContext,
  settings?: Pick<SettingsQueries, 'get'>
) {
  const { dbConnectionQueries } = ctx;
  // ============================================
  // DATABASE CONNECTIONS CRUD
  // ============================================

  /**
   * Get all stored database connections
   */
  safeHandle('db:dbconnections:get-all', noPayloadSchema, async () => {
    try {
      const connections = await dbConnectionQueries.getAll();
      return { success: true, connections: connections.map(toRendererConnection) };
    } catch (error) {
      logger.error('Failed to get database connections', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      };
    }
  });

  /**
   * Get a single database connection by ID
   */
  safeHandle('db:dbconnections:get-by-id', idSchema, async (_event, id) => {
    try {
      const connection = await dbConnectionQueries.getById(id);
      return { success: true, connection: connection && toRendererConnection(connection) };
    } catch (error) {
      logger.error('Failed to get database connection', { id, error });
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      };
    }
  });

  /**
   * Create a local PTY running the database CLI directly.
   * Secrets are decrypted in the main process and passed via environment variables,
   * so credentials do not get typed into terminal history.
   */
  safeHandle('db:dbconnections:create-shell-pty', createDbShellPtySchema, async (event, params) => {
    let ca: { dir: string; file: string } | null = null;
    try {
      // Same as dbexplorer:connect, also for profiles without a stored password.
      if (!cryptoManager.isUnlocked()) {
        return { success: false, code: 'APP_LOCKED', error: 'App is locked' };
      }
      const revision = dbConnectionManager.configRevision(params.connectionId);
      const connection = await dbConnectionQueries.getById(params.connectionId);
      if (!connection) {
        return { success: false, error: 'Connection configuration not found' };
      }

      const result = buildShellLaunch(connection);
      if (!result.shell) {
        return {
          success: false,
          reason: result.reason || 'unsupported',
          tool: result.tool,
          error:
            result.reason === 'missing-tool'
              ? `${result.tool || 'Database CLI'} is not installed or not in PATH`
              : result.reason === 'ssh'
                ? 'Shell is available for local/direct connections'
                : result.reason === 'read-only'
                  ? 'Shell is disabled for read-only connections'
                  : result.reason === 'redis-tls-verify'
                    ? "redis-cli can't verify the server's host name"
                    : 'Shell command cannot be built for this connection',
        };
      }

      const allowed = await checkShellDestination(connection, (destination) => confirmMongoDestination(
        connection.id, destination, settings, BrowserWindow.fromWebContents?.(event.sender)
      ));
      if (!allowed) {
        return { success: false, code: 'DESTINATION_NOT_ALLOWED', error: 'The database destination is not allowed' };
      }
      // Checked after every await: a lock or an edit during the dialog or the CA write refuses the stale shell.
      const stale = () =>
        !cryptoManager.isUnlocked()
          ? { success: false, code: 'APP_LOCKED', error: 'App is locked' }
          : dbConnectionManager.configRevision(params.connectionId) !== revision
            ? { success: false, code: 'PROFILE_CHANGED', error: 'The connection profile changed. Try again.' }
            : null;
      const staleBeforeCa = stale();
      if (staleBeforeCa) return staleBeforeCa;

      ca = await writeShellCa(connection);
      const staleAfterCa = stale();
      if (staleAfterCa) {
        if (ca) await fs.rm(ca.dir, { recursive: true, force: true });
        return staleAfterCa;
      }
      const launch = ca ? buildShellLaunch(connection, ca.file) : result;
      const pty = localPtyManager.create({
        shell: launch.shell ?? result.shell,
        args: launch.args,
        cols: params.cols,
        rows: params.rows,
        env: launch.env,
        cleanupPaths: ca ? [ca.dir] : undefined,
      });
      ca = null;

      const sessions = shellSessions.get(connection.id) ?? new Set<string>();
      shellSessions.set(connection.id, sessions.add(pty.sessionId));

      return { success: true, sessionId: pty.sessionId, pid: pty.pid, tool: result.tool };
    } catch (error) {
      if (ca) await fs.rm(ca.dir, { recursive: true, force: true });
      logger.error('Failed to create database shell PTY', {
        connectionId: params.connectionId,
        error,
      });
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      };
    }
  });

  /**
   * Create a new database connection
   */
  safeHandle(
    'db:dbconnections:create',
    dbConnectionBaseSchema,
    async (
      _event,
      data: {
        name: string;
        type: 'postgres' | 'mysql' | 'redis' | 'sqlite' | 'mongodb';
        // Network database fields
        host?: string | null;
        port?: number | null;
        database?: string;
        username?: string;
        password?: string;
        connectionUri?: string;
        connectionMode?: 'local' | 'ssh';
        sshHostId?: string;
        sshTunnelEnabled?: boolean;
        sslEnabled?: boolean;
        sslMode?: DbSslMode;
        sslCa?: string;
        readOnly?: boolean;
        authDatabase?: string;
        replicaSet?: string;
        directConnection?: boolean;
        readPreference?: string;
        color?: string;
        // SQLite-specific fields
        filePath?: string;
        isRemote?: boolean;
        remoteHostId?: string;
        // Export/Import execution mode (v1.21.0)
        executionMode?: 'direct' | 'docker';
        dockerContainer?: string;
        favorite?: number;
        folderId?: string | null;
        sortOrder?: number;
      }
    ) => {
      try {
        const id = uuidv4();
        const now = Date.now();

        // Encrypt password if provided
        const passwordEncrypted = data.password ? cryptoManager.encryptData(data.password) : null;
        const sslMode: DbSslMode = data.sslMode ?? (data.sslEnabled ? 'require' : 'disabled');

        const newConnection: Record<string, unknown> = {
          id,
          name: data.name,
          type: data.type,
          host: data.host || null,
          port: data.port ?? null,
          database: data.database || null,
          username: data.username || null,
          password_encrypted: passwordEncrypted,
          connection_uri: sanitizeConnectionUriForStorage(data.connectionUri),
          connection_mode: data.connectionMode || (data.type === 'sqlite' ? 'local' : 'ssh'),
          ssh_host_id: data.sshHostId || null,
          ssh_tunnel_enabled: data.sshTunnelEnabled ? 1 : 0,
          ssl_enabled: sslMode === 'disabled' ? 0 : 1,
          ssl_mode: sslMode,
          ...(data.sslCa ? caColumns(data.sslCa) : {}),
          read_only: data.readOnly ? 1 : 0,
          auth_database: data.authDatabase || null,
          replica_set: data.replicaSet || null,
          direct_connection: data.directConnection ? 1 : 0,
          read_preference: data.readPreference || null,
          color: data.color || null,
          favorite: data.favorite ?? 0,
          folder_id: data.folderId ?? null,
          sort_order: data.sortOrder ?? 0,
          created_at: now,
          updated_at: now,
        };

        // SQLite-specific fields
        if (data.type === 'sqlite') {
          newConnection.file_path = data.filePath || null;
          newConnection.is_remote = data.isRemote ? 1 : 0;
          newConnection.remote_host_id = data.remoteHostId || null;
        }

        // Export/Import execution mode (v1.21.0)
        if (data.executionMode) {
          newConnection.execution_mode = data.executionMode;
          newConnection.docker_container = data.dockerContainer || null;
        }

        await dbConnectionQueries.create(newConnection as any);

        logger.info('Database connection created', { id, name: data.name, type: data.type });

        return { success: true, connection: toRendererConnection({ ...newConnection, id } as Partial<DBConnectionsTable>) };
      } catch (error) {
        if (error instanceof MongoUriOptionError) return { success: false, i18nKey: error.i18nKey };
        logger.error('Failed to create database connection', error);
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Unknown error',
        };
      }
    }
  );

  /**
   * Update an existing database connection
   */
  safeHandleArgs(
    'db:dbconnections:update',
    dbConnectionUpdateArgsSchema,
    async (_event, [id, update]) => {
      try {
        const dbUpdate: Record<string, unknown> = {
          updated_at: Date.now(),
        };

        if (update.name !== undefined) dbUpdate.name = update.name;
        if (update.type !== undefined) dbUpdate.type = update.type;
        if (update.host !== undefined) dbUpdate.host = update.host;
        if (update.port !== undefined) dbUpdate.port = update.port;
        if (update.database !== undefined) dbUpdate.database = update.database;
        if (update.username !== undefined) dbUpdate.username = update.username;
        if (update.connectionUri !== undefined) {
          dbUpdate.connection_uri = sanitizeConnectionUriForStorage(update.connectionUri);
        }
        if (update.connectionMode !== undefined) dbUpdate.connection_mode = update.connectionMode;
        if (update.sshHostId !== undefined) dbUpdate.ssh_host_id = update.sshHostId;
        if (update.sshTunnelEnabled !== undefined)
          dbUpdate.ssh_tunnel_enabled = update.sshTunnelEnabled ? 1 : 0;
        const sslMode =
          update.sslMode ??
          (update.sslEnabled === undefined ? undefined : update.sslEnabled ? 'require' : 'disabled');
        if (sslMode !== undefined) {
          dbUpdate.ssl_mode = sslMode;
          dbUpdate.ssl_enabled = sslMode === 'disabled' ? 0 : 1;
          dbUpdate.ssl_legacy_hint = 0;
        }
        if (update.sslLegacyHint === false) dbUpdate.ssl_legacy_hint = 0;
        if (update.sslCa !== undefined) Object.assign(dbUpdate, caColumns(update.sslCa));
        if (update.readOnly !== undefined) dbUpdate.read_only = update.readOnly ? 1 : 0;
        if (update.authDatabase !== undefined) dbUpdate.auth_database = update.authDatabase;
        if (update.replicaSet !== undefined) dbUpdate.replica_set = update.replicaSet;
        if (update.directConnection !== undefined)
          dbUpdate.direct_connection = update.directConnection ? 1 : 0;
        if (update.readPreference !== undefined) dbUpdate.read_preference = update.readPreference;
        if (update.color !== undefined) dbUpdate.color = update.color;

        // SQLite-specific fields
        if (update.filePath !== undefined) dbUpdate.file_path = update.filePath;
        if (update.isRemote !== undefined) dbUpdate.is_remote = update.isRemote ? 1 : 0;
        if (update.remoteHostId !== undefined) dbUpdate.remote_host_id = update.remoteHostId;

        // Export/Import execution mode (v1.21.0)
        if (update.executionMode !== undefined) dbUpdate.execution_mode = update.executionMode;
        if (update.dockerContainer !== undefined)
          dbUpdate.docker_container = update.dockerContainer;
        if (update.favorite !== undefined) dbUpdate.favorite = update.favorite;
        if (update.folderId !== undefined) dbUpdate.folder_id = update.folderId;
        if (update.sortOrder !== undefined) dbUpdate.sort_order = update.sortOrder;

        // Handle password update
        if (update.password !== undefined) {
          dbUpdate.password_encrypted = update.password
            ? cryptoManager.encryptData(update.password)
            : null;
        }

        const before = await dbConnectionQueries.getById(id);
        // Open sessions and shells keep the settings they started with; end them so a reconnect
        // applies a new read-only flag, target or credentials.
        const endsSessions =
          update.password !== undefined ||
          SESSION_COLUMNS.some((column) => column in dbUpdate && dbUpdate[column] !== before?.[column]);
        // Before the write: a connect that read the old row can no longer register its session.
        if (endsSessions) dbConnectionManager.invalidateConfig(id);
        await dbConnectionQueries.update(id, dbUpdate as any);
        // After the write too: catches a connect that read the old row between the two.
        if (endsSessions) await endProfileSessions(id);

        logger.info('Database connection updated', { id });

        return { success: true };
      } catch (error) {
        if (error instanceof MongoUriOptionError) return { success: false, i18nKey: error.i18nKey };
        logger.error('Failed to update database connection', { id, error });
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Unknown error',
        };
      }
    }
  );

  /**
   * Delete a database connection
   */
  safeHandle('db:dbconnections:delete', idSchema, async (_event, id) => {
    try {
      // Refuse connects in flight, delete, then end what was opened before the row was gone.
      dbConnectionManager.invalidateConfig(id);
      await dbConnectionQueries.delete(id);
      await endProfileSessions(id);

      logger.info('Database connection deleted', { id });

      return { success: true };
    } catch (error) {
      logger.error('Failed to delete database connection', { id, error });
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      };
    }
  });

  /**
   * Test a database connection (without saving)
   */
  safeHandle(
    'db:dbconnections:test',
    dbConnectionTestSchema,
    async (event, data) => {
      const isMongo = data.type === 'mongodb';
      if (isMongo && !cryptoManager.isUnlocked()) return { success: false };
      try {
        let sslCa = data.sslCa;
        if (!sslCa && data.configId) {
          const stored = await dbConnectionQueries.getById(data.configId);
          sslCa = stored?.ssl_ca_encrypted
            ? cryptoManager.decryptData(stored.ssl_ca_encrypted)
            : undefined;
        }
        // testConnection() handles its own error catching and logging internally
        if (isMongo && !cryptoManager.isUnlocked()) return { success: false };
        const result = await dbConnectionManager.testConnection({
          type: data.type,
          name: data.name,
          host: data.host,
          port: data.port,
          database: data.database,
          username: data.username,
          password: data.password,
          connectionUri: data.connectionUri,
          connectionMode: data.connectionMode,
          sshHostId: data.sshHostId,
          sshTunnelEnabled: data.sshTunnelEnabled,
          sslMode: data.sslMode ?? 'disabled',
          sslCa,
          authDatabase: data.authDatabase,
          replicaSet: data.replicaSet,
          directConnection: data.directConnection,
          readPreference: data.readPreference,
          executionMode: data.executionMode,
          dockerContainer: data.dockerContainer,
        }, isMongo ? (service, destination) => confirmPrivateDestination(
          service, destination, settings, BrowserWindow.fromWebContents?.(event.sender)
        ) : undefined);
        if (!isMongo || result.success) return result;
        if (result.code === 'MONGO_TEST_SSH_SESSION_REQUIRED' || result.code === 'MONGO_TEST_SSH_IP_REQUIRED' ||
            result.code === 'MONGO_DIRECT_CONNECTION_INVALID') {
          return { success: false, code: result.code };
        }
        return { success: false };
      } catch (error) {
        if (!isMongo) throw error;
        return { success: false };
      }
    }
  );

  /**
   * Pick a CA certificate file. The main process reads and validates it, so the renderer
   * never gets file system access; the PEM goes back only to be saved with the connection.
   */
  safeHandle('db:dbconnections:pick-ca-file', noPayloadSchema, async () => {
    const result = await dialog.showOpenDialog({
      properties: ['openFile'],
      filters: [
        { name: 'PEM', extensions: ['pem', 'crt', 'cer'] },
        { name: '*', extensions: ['*'] },
      ],
    });
    if (result.canceled || result.filePaths.length === 0) return { success: false };
    try {
      const filePath = result.filePaths[0];
      if ((await fs.stat(filePath)).size > MAX_CA_PEM_LENGTH) {
        throw new Error('CA certificate must be a PEM certificate');
      }
      const pem = await fs.readFile(filePath, 'utf8');
      return { success: true, pem, fingerprint: caCertificateFingerprint(pem) };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Invalid CA certificate',
      };
    }
  });


}
