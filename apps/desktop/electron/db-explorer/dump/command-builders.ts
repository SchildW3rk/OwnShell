import type { DBConnectionConfig, DBType } from '@ownshell/core';
import { ConnectionString } from 'mongodb-connection-string-url';
import { applyUriCredentials } from '../connection/uri-credentials';
import { shellQuote } from '../../utils/shell-quote';
import { buildExecutableEnv } from '../../utils/executable-resolver';
import type { DbSslMode } from '../connection/ssl-mode';
import type { DumpCommandOptions } from './types';

/** Stored connection plus the decrypted SSL settings, as the app's own driver uses them. */
export type DumpConfig = DBConnectionConfig & {
  sslMode?: DbSslMode;
  sslCa?: string;
  /** Whether the mongodb+srv TXT record sets authSource (looked up by local-runner before the tool runs). */
  srvTxtAuthSource?: boolean;
};
/** The fields the TLS/host helpers read (also satisfied by the clear-command options). */
type ToolTarget = Pick<DumpConfig, 'type' | 'executionMode' | 'sslMode' | 'sslCa'> & {
  host?: string | null;
};

/** Shell reference to the temp CA file created by withCaFile(). */
const CA_REF = '"$ca"';

/**
 * TLS for psql/pg_dump/mysql/mysqldump/redis-cli/mongodump/mongorestore, mirroring the app's
 * connection: verify the certificate and host name in 'require', encrypt only in 'require-no-verify'.
 * Off (or Docker mode, where the tool talks to the database over the container's own
 * loopback) keeps the tool defaults.
 */
export function cliTls(
  config: ToolTarget,
  caPath?: string
): { env: Record<string, string>; args: string[] } {
  const mode = config.sslMode;
  if (!mode || mode === 'disabled' || config.executionMode === 'docker')
    return { env: {}, args: [] };
  const verify = mode === 'require';
  if (config.type === 'postgres') {
    const env: Record<string, string> = { PGSSLMODE: verify ? 'verify-full' : 'require' };
    // 'system' = the OS trust store (libpq 16+); older clients fail closed on it.
    if (verify) env.PGSSLROOTCERT = caPath ?? 'system';
    return { env, args: [] };
  }
  if (config.type === 'mysql') {
    // --loose-: MySQL clients apply --ssl-mode, MariaDB clients (the usual mysqldump on
    // Debian/Alpine) apply --ssl/--ssl-verify-server-cert; each ignores the other's flags.
    const args = verify
      ? ['--loose-ssl-mode=VERIFY_IDENTITY', '--loose-ssl', '--loose-ssl-verify-server-cert']
      : ['--loose-ssl-mode=REQUIRED', '--loose-ssl', '--loose-skip-ssl-verify-server-cert'];
    if (verify && caPath) args.push(`--ssl-ca=${caPath}`);
    return { env: {}, args };
  }
  if (config.type === 'mongodb') {
    // Database Tools 100.x names (mongosh: --tls, --tlsCAFile, --tlsAllowInvalidCertificates and
    // --tlsAllowInvalidHostnames). --tlsInsecure skips the CA and host name checks. A URI with
    // tls=false and --ssl together make the tools refuse to start, so TLS is never dropped.
    if (!verify) return { env: {}, args: ['--ssl', '--tlsInsecure'] };
    return { env: {}, args: caPath ? ['--ssl', `--sslCAFile=${caPath}`] : ['--ssl'] };
  }
  if (config.type === 'redis') {
    const args = ['--tls'];
    if (!verify) args.push('--insecure');
    else if (caPath) args.push('--cacert', caPath);
    return { env: {}, args };
  }
  return { env: {}, args: [] };
}

/** Whether cliTls() needs the CA PEM written to a file. */
export function needsCaFile(config: ToolTarget): boolean {
  return (
    Boolean(config.sslCa) &&
    config.sslMode === 'require' &&
    config.executionMode !== 'docker' &&
    ['postgres', 'mysql', 'redis', 'mongodb'].includes(config.type)
  );
}

export function shellTls(config: ToolTarget): { env: string; args: string } {
  const tls = cliTls(config, needsCaFile(config) ? CA_REF : undefined);
  const q = (v: string) => (v === CA_REF ? v : shellQuote(v));
  return {
    env: Object.entries(tls.env)
      .map(([k, v]) => `${k}=${q(v)} `)
      .join(''),
    args: tls.args.map((a) => ` ${a.endsWith(CA_REF) ? a : shellQuote(a)}`).join(''),
  };
}

/** Runs `cmd` in a POSIX sh with the CA PEM in a temp file ($ca) that is removed on exit. */
export function withCaFile(config: ToolTarget, cmd: string): string {
  if (!needsCaFile(config)) return cmd;
  const script = `ca=$(mktemp) || exit 1; export ca; trap 'rm -f "$ca"' EXIT; printf '%s' ${shellQuote(config.sslCa as string)} > "$ca" || exit 1; ${cmd}`;
  return `sh -c ${shellQuote(script)}`;
}

/**
 * `left | right` in POSIX sh that fails when either side fails: a plain pipe reports only
 * `right`, so a failed dump behind gzip, or a corrupt archive in front of psql, looked like success.
 */
export function strictPipe(left: string, right: string): string {
  const script = `exec 4>&1; s=$( { { ${left}; echo $? >&3; } | { ${right}; } >&4; echo $? >&3; } 3>&1 ); set -- $s; [ $# = 2 ] || exit 1; for c; do [ "$c" = 0 ] || exit "$c"; done`;
  return `sh -c ${shellQuote(script)}`;
}

/**
 * Backs up sql-filter: MariaDB's sandbox and MySQL's system-command switch (8.0.40+) turn off the
 * client's shell commands; with --loose- clients that lack an option ignore it, which is safe
 * because sql-filter alone keeps every client command and LOAD DATA out. --local-infile=0 (every
 * mysql and mariadb client has it) stops the client from sending a local file, even when the
 * server asks for one. --loose-skip-reconnect: a new session would drop the filter's sql_mode reset.
 * utf8mb4 pins how the client splits bytes into characters (a GBK/SJIS default from an option
 * file could hide a backslash or quote inside a multibyte character), so it reads the dump the
 * way the filter does. --skip-force: the client stops at the first SQL error.
 */
export const MYSQL_CLIENT_LOCKDOWN = [
  '--loose-sandbox',
  '--loose-system-command=0',
  '--local-infile=0',
  '--loose-skip-reconnect',
  '--default-character-set=utf8mb4',
  '--skip-force',
];

/**
 * Must be the first argument: no option file (~/.my.cnf, /etc/my.cnf, the container's
 * /etc/mysql/*) may turn force or load-data-local-dir back on or add other options. Everything
 * the client needs (host, port, user, TLS, CA) is passed explicitly; the password comes from MYSQL_PWD.
 */
export const MYSQL_NO_DEFAULTS = '--no-defaults';

/**
 * Oracle MySQL clients read ~/.mylogin.cnf (mysql_config_editor) even with --no-defaults, and its
 * password beats MYSQL_PWD; --no-login-paths only exists from 8.0.36. Pointing the login file at
 * /dev/null works on every version; MariaDB clients ignore the variable.
 */
// shortcut: a local Windows client gets \dev\null on the current drive (normally missing), untested there.
export const MYSQL_NO_LOGIN_FILE = { MYSQL_TEST_LOGIN_FILE: '/dev/null' };
/** The same as a shell prefix for commands that run in sh (SSH, Docker, clear). */
export const MYSQL_NO_LOGIN_FILE_SHELL = 'MYSQL_TEST_LOGIN_FILE=/dev/null';

/** MariaDB 11+ images and packages ship only these names; MariaDB 10.x and Oracle MySQL have the old ones. */
const MARIADB_NAMES: Record<'mysql' | 'mysqldump', string> = { mysql: 'mariadb', mysqldump: 'mariadb-dump' };

/**
 * Runs `mysql`/`mysqldump`, or MariaDB's own name where the old one is missing, with the arguments
 * that follow (sh passes them as "$@", so --no-defaults stays the client's first argument).
 * The old name wins where both exist: that is the client that worked before.
 */
export function mysqlClient(tool: 'mysql' | 'mysqldump'): string {
  return `sh -c ${shellQuote(mysqlClientScript(tool))} ${tool}`;
}

const mysqlClientScript = (tool: 'mysql' | 'mysqldump') =>
  `command -v ${tool} >/dev/null 2>&1 && exec ${tool} "$@"; exec ${MARIADB_NAMES[tool]} "$@"`;

/**
 * psql restores stop at the first error (ON_ERROR_STOP=1): the target may just have been cleared,
 * so a failed statement must fail the import, and psql must never read COPY data as commands.
 * -X skips ~/.psqlrc, which could turn ON_ERROR_STOP off again.
 */
const PSQL_RESTORE_FLAGS = ['-X', '-v', 'ON_ERROR_STOP=1', '-q'];

/**
 * The database for psql/pg_dump as a conninfo string holding only dbname: libpq reads a database
 * argument with `=` (or a postgres:// prefix) as a connection string, so a profile value such as
 * `host=evil sslmode=disable` could replace the checked host and the TLS settings. Quoted, it is
 * one literal name.
 */
export function pgDatabaseArg(database: string): string {
  return `dbname='${database.replace(/[\\']/g, '\\$&')}'`;
}

/** An RDB snapshot can only be restored on the server itself (stop Redis, replace dump.rdb). */
export const REDIS_IMPORT_UNSUPPORTED =
  'Redis import is not supported: restore an RDB snapshot on the server.';

/** redis-cli --tls checks only the CA chain, never the host name, so it cannot honour "verify". */
export const REDIS_VERIFY_UNSUPPORTED =
  "Redis export can't verify the server's host name (redis-cli only checks the CA). Set the connection's SSL mode to \"Require, don't verify\" to export.";

function assertRedisExportTls(config: ToolTarget): void {
  if (config.sslMode === 'require' && config.executionMode !== 'docker') {
    throw new Error(REDIS_VERIFY_UNSUPPORTED);
  }
}

const MONGO_CONFIG_VAR = 'OWNSHELL_MONGO_CONFIG';

/** Env var the CLI tool reads its password from (for MongoDB: the --config file line, see mongoTool). */
function secretVar(type: string): string | undefined {
  return (
    { postgres: 'PGPASSWORD', mysql: 'MYSQL_PWD', redis: 'REDISCLI_AUTH', mongodb: MONGO_CONFIG_VAR } as Record<
      string,
      string
    >
  )[type];
}

type SecretTarget = Pick<DumpConfig, 'type' | 'password' | 'username'>;

/** Whether the tool needs a secret; a MongoDB URI carries the password only together with a user. */
function hasSecret(config: SecretTarget): boolean {
  return Boolean(config.password && secretVar(config.type) && (config.type !== 'mongodb' || config.username));
}

/** The secret value for secretVar(): the password, or the mongodump/mongorestore --config line. */
function secretValue(config: DumpConfig, port: number): string {
  return config.type === 'mongodb'
    ? `uri: ${JSON.stringify(buildMongoURI({ ...config, host: toolHost(config) }, port))}`
    : (config.password as string);
}

/** The --config file content for a local mongodump/mongorestore, or undefined when no password is needed. */
export function mongoConfigFile(config: DumpConfig): string | undefined {
  return config.type === 'mongodb' && hasSecret(config) ? `uri: ${JSON.stringify(localMongoUri(config))}\n` : undefined;
}

/** Whether localMongoUri() uses the stored connection string (else host/port). */
export function usesMongoUri(config: DumpConfig): boolean {
  return Boolean(config.connectionUri) && config.connectionMode !== 'ssh' && config.executionMode !== 'docker';
}

export function dockerSecretFlag(config: SecretTarget): string {
  return hasSecret(config) ? ` -e ${secretVar(config.type)}` : '';
}

/**
 * mongodump/mongorestore take the password only inside the URI. A URI with a password goes into a
 * private --config file (database tools 100.3+), written by the shell from the exported variable.
 */
function mongoTool(tool: string, config: DumpConfig, port: number, flags: string): string {
  // With a secret, withStdinSecret (or docker's sh -c) runs this as a shell script.
  const all = `${flags}${shellTls(config).args}`;
  return hasSecret(config)
    ? mongoScript(tool, all)
    : `${tool} --uri=${shellQuote(buildMongoURI({ ...config, host: toolHost(config) }, port))} ${all}`;
}

// The signal traps turn a kill into an exit, so the EXIT trap still removes the file.
const mongoScript = (tool: string, flags: string) =>
  `f=$(mktemp) || exit 1; trap 'rm -f "$f"' EXIT; trap 'exit 129' HUP; trap 'exit 130' INT; trap 'exit 143' TERM; printf '%s\\n' "$${MONGO_CONFIG_VAR}" > "$f" || exit 1; ${tool} --config "$f" ${flags}`;

/**
 * sshd runs a command as `$SHELL -c "<command>"`, whose argv any user on the server can read
 * (`ps`, /proc). So the password never goes into the command: the outermost shell reads it
 * from the first stdin line (see stdinSecret) and exports it for the tool.
 */
export function withStdinSecret(config: SecretTarget, cmd: string): string {
  if (!hasSecret(config)) return cmd;
  const name = secretVar(config.type);
  return `sh -c ${shellQuote(`IFS= read -r ${name} || exit 1; export ${name}; ${cmd}`)}`;
}

/** The stdin prefix withStdinSecret() expects, or undefined when the command needs none. */
export function stdinSecret(config: DumpConfig, port = config.port ?? 0): string | undefined {
  if (!hasSecret(config)) return undefined;
  const secret = secretValue(config, port);
  if (/[\r\n]/.test(secret)) {
    throw new Error('Passwords with line breaks are not supported for dump tools.');
  }
  return `${secret}\n`;
}

/** Host the CLI tool connects to: the database host as the SSH server sees it, or the container's loopback. */
export function toolHost(config: ToolTarget): string {
  return config.executionMode === 'docker' ? '127.0.0.1' : config.host || '127.0.0.1';
}

export function buildDumpCommand(
  config: DumpConfig,
  port: number,
  options: DumpCommandOptions
): string {
  const { type, database, username, executionMode, dockerContainer } = config;
  const host = shellQuote(toolHost(config));
  const tls = shellTls(config);

  let cmd = '';

  switch (type) {
    case 'postgres': {
      cmd = `${tls.env}pg_dump -h ${host} -p ${shellQuote(port)} -U ${shellQuote(username || 'postgres')}`;
      // pg_dump refuses --clean (and ignores --create) with --data-only.
      if (options.clean !== false && !options.dataOnly) cmd += ' --clean --if-exists';
      if (options.noOwner !== false) cmd += ' --no-owner --no-acl';
      if (options.create && !options.dataOnly) cmd += ' --create';
      if (options.schemaOnly) cmd += ' --schema-only';
      if (options.dataOnly) cmd += ' --data-only';
      if (options.tables?.length) {
        for (const t of options.tables) {
          cmd += ` -t ${shellQuote(t)}`;
        }
      }
      cmd += ` ${shellQuote(pgDatabaseArg(database || 'postgres'))}`;
      break;
    }

    case 'mysql': {
      cmd = `${mysqlClient('mysqldump')} --protocol=TCP${tls.args} -h ${host} -P ${shellQuote(port)} -u ${shellQuote(username || 'root')}`;
      if (options.clean !== false) cmd += ' --add-drop-table';
      if (options.create) cmd += ' --databases';
      if (options.schemaOnly) cmd += ' --no-data';
      if (options.dataOnly) cmd += ' --no-create-info';
      if (options.tables?.length) {
        cmd += ` ${shellQuote(database || 'mysql')} ${options.tables.map(shellQuote).join(' ')}`;
      } else {
        cmd += ` ${shellQuote(database || 'mysql')}`;
      }
      break;
    }

    case 'mongodb':
      // --gzip compresses the whole archive stream: the one gzip layer, so no gzip below.
      cmd = mongoTool('mongodump', config, port, options.compress ? '--archive --gzip' : '--archive');
      break;

    case 'redis': {
      assertRedisExportTls(config);
      // Snapshot in a private temp file; the password arrives as REDISCLI_AUTH (withStdinSecret).
      const script = `f=$(mktemp) || exit 1; redis-cli${tls.args} -h ${host} -p ${shellQuote(port)} --rdb "$f" >&2 && cat "$f"; rc=$?; rm -f "$f"; exit $rc`;
      cmd = `sh -c ${shellQuote(script)}`;
      break;
    }

    default:
      throw new Error(`Unsupported database type for export: ${type}`);
  }

  if (executionMode === 'docker' && dockerContainer) {
    cmd = `docker exec${dockerSecretFlag(config)} ${shellQuote(dockerContainer)} sh -c ${shellQuote(cmd)}`;
  }
  cmd = withCaFile(config, cmd);

  if (options.compress && type !== 'mongodb') {
    cmd = strictPipe(cmd, 'gzip');
  }

  return withStdinSecret(config, cmd);
}

export function buildRestoreCommand(config: DumpConfig, port: number, compressed: boolean): string {
  const { type, database, username, executionMode, dockerContainer } = config;

  const host = shellQuote(toolHost(config));
  const tls = shellTls(config);
  let dbCmd = '';

  switch (type) {
    case 'postgres': {
      dbCmd = `${tls.env}psql -h ${host} -p ${shellQuote(port)} -U ${shellQuote(username || 'postgres')} -d ${shellQuote(pgDatabaseArg(database || 'postgres'))} ${PSQL_RESTORE_FLAGS.join(' ')}`;
      break;
    }

    case 'mysql': {
      dbCmd = `${MYSQL_NO_LOGIN_FILE_SHELL} ${mysqlClient('mysql')} ${MYSQL_NO_DEFAULTS} --protocol=TCP ${MYSQL_CLIENT_LOCKDOWN.join(' ')}${tls.args} -h ${host} -P ${shellQuote(port)} -u ${shellQuote(username || 'root')} ${shellQuote(database || 'mysql')}`;
      break;
    }

    case 'mongodb':
      dbCmd = mongoTool('mongorestore', config, port, compressed ? '--archive --gzip' : '--archive');
      break;

    case 'redis':
      throw new Error(REDIS_IMPORT_UNSUPPORTED);

    default:
      throw new Error(`Unsupported database type for import: ${type}`);
  }

  if (executionMode === 'docker' && dockerContainer) {
    dbCmd = `docker exec -i${dockerSecretFlag(config)} ${shellQuote(dockerContainer)} sh -c ${shellQuote(dbCmd)}`;
  }

  dbCmd = withCaFile(config, dbCmd);
  return withStdinSecret(
    config,
    compressed && type !== 'mongodb' ? strictPipe('gunzip', dbCmd) : dbCmd
  );
}

export function buildLocalDumpCommand(
  config: DumpConfig,
  options: { compress: boolean; tables?: string[]; schemaOnly?: boolean; dataOnly?: boolean },
  caPath?: string,
  mongoConfigPath?: string
): { command: string; args: string[] } {
  const { type, host, port, database, username, password, executionMode, dockerContainer } = config;
  const effectiveHost = executionMode === 'docker' ? '127.0.0.1' : host || 'localhost';

  let baseCommand: string;
  let baseArgs: string[];

  switch (type) {
    case 'postgres': {
      baseCommand = 'pg_dump';
      baseArgs = [
        '-h',
        effectiveHost,
        '-p',
        String(port || 5432),
        '-U',
        username || 'postgres',
        // pg_dump refuses --clean with --data-only.
        ...(options.dataOnly ? [] : ['--clean', '--if-exists']),
        '--no-owner',
        '--no-acl',
      ];
      if (options.schemaOnly) baseArgs.push('--schema-only');
      if (options.dataOnly) baseArgs.push('--data-only');
      if (options.tables?.length) {
        for (const t of options.tables) {
          baseArgs.push('-t', t);
        }
      }
      baseArgs.push(pgDatabaseArg(database || 'postgres'));
      break;
    }

    case 'mysql': {
      baseCommand = 'mysqldump';
      baseArgs = [
        '--protocol=TCP',
        ...cliTls(config, caPath).args,
        '-h',
        effectiveHost,
        '-P',
        String(port || 3306),
        '-u',
        username || 'root',
      ];
      if (options.schemaOnly) baseArgs.push('--no-data');
      if (options.dataOnly) baseArgs.push('--no-create-info');
      baseArgs.push(database || 'mysql');
      if (options.tables?.length) {
        baseArgs.push(...options.tables);
      }
      break;
    }

    case 'mongodb':
      ({ command: baseCommand, args: baseArgs } = localMongoTool(
        'mongodump',
        config,
        // --gzip compresses the whole archive stream; local-runner adds no second layer.
        [...cliTls(config, caPath).args, ...(options.compress ? ['--archive', '--gzip'] : ['--archive'])],
        mongoConfigPath
      ));
      break;

    case 'redis': {
      assertRedisExportTls(config);
      baseCommand = 'redis-cli';
      baseArgs = [
        ...cliTls(config, caPath).args,
        '-h',
        effectiveHost,
        '-p',
        String(port || 6379),
        '--rdb',
        '-',
      ];
      break;
    }

    default:
      throw new Error(`Unsupported database type for local export: ${type}`);
  }

  if (executionMode === 'docker' && dockerContainer) {
    return wrapWithDockerExec(dockerContainer, type, password, baseCommand, baseArgs);
  }

  return { command: baseCommand, args: baseArgs };
}

export function buildLocalRestoreCommand(
  config: DumpConfig,
  caPath?: string,
  mongoConfigPath?: string
): {
  command: string;
  args: string[];
  /** Extra environment for the tool (a container gets it via docker exec -e). */
  env: Record<string, string>;
} {
  const { type, host, port, database, username, password, executionMode, dockerContainer } = config;
  const effectiveHost = executionMode === 'docker' ? '127.0.0.1' : host || 'localhost';

  let baseCommand: string;
  let baseArgs: string[];

  switch (type) {
    case 'postgres':
      baseCommand = 'psql';
      baseArgs = [
        '-h',
        effectiveHost,
        '-p',
        String(port || 5432),
        '-U',
        username || 'postgres',
        '-d',
        pgDatabaseArg(database || 'postgres'),
        ...PSQL_RESTORE_FLAGS,
      ];
      break;

    case 'mysql':
      baseCommand = 'mysql';
      baseArgs = [
        MYSQL_NO_DEFAULTS,
        '--protocol=TCP',
        ...MYSQL_CLIENT_LOCKDOWN,
        ...cliTls(config, caPath).args,
        '-h',
        effectiveHost,
        '-P',
        String(port || 3306),
        '-u',
        username || 'root',
        database || 'mysql',
      ];
      break;

    case 'mongodb':
      ({ command: baseCommand, args: baseArgs } = localMongoTool(
        'mongorestore',
        config,
        // local-runner strips the gzip layers itself.
        [...cliTls(config, caPath).args, '--archive'],
        mongoConfigPath
      ));
      break;

    case 'redis':
      throw new Error(REDIS_IMPORT_UNSUPPORTED);

    default:
      throw new Error(`Unsupported database type for local import: ${type}`);
  }

  const env: Record<string, string> = type === 'mysql' ? { ...MYSQL_NO_LOGIN_FILE } : {};
  if (executionMode === 'docker' && dockerContainer) {
    const docker = wrapWithDockerExec(dockerContainer, type, password, baseCommand, baseArgs);
    // Name only, like the password: docker copies the value from our env.
    for (const name of Object.keys(env)) docker.args.splice(2, 0, '-e', name);
    return { ...docker, env };
  }

  return { command: baseCommand, args: baseArgs, env };
}

export function wrapWithDockerExec(
  dockerContainer: string,
  dbType: DBType,
  password: string | undefined,
  baseCommand: string,
  baseArgs: string[]
): { command: string; args: string[] } {
  const dockerArgs = ['exec', '-i'];

  // Name only: docker copies the value from our env (buildEnvVars), so it never shows up in `ps`.
  const passwordVar = secretVar(dbType);
  if (password && passwordVar) dockerArgs.push('-e', passwordVar);

  // Which client name the container has is only known inside it (see mysqlClient).
  const tool = baseCommand === 'mysql' || baseCommand === 'mysqldump' ? baseCommand : undefined;
  if (dbType === 'mysql' && tool) dockerArgs.push(dockerContainer, 'sh', '-c', mysqlClientScript(tool), tool, ...baseArgs);
  else dockerArgs.push(dockerContainer, baseCommand, ...baseArgs);

  return { command: 'docker', args: dockerArgs };
}

const localMongo = (config: DumpConfig): DumpConfig => ({
  ...config,
  host: config.executionMode === 'docker' ? '127.0.0.1' : config.host || 'localhost',
});
const localMongoPort = (config: DumpConfig): number => config.port || 27017;

/**
 * Local mongodump/mongorestore: the URI with a password goes in a --config file, written by
 * local-runner (mongoConfigFile) or, in a container, by the shell from the env var docker passes on.
 */
function localMongoTool(
  tool: string,
  config: DumpConfig,
  flags: string[],
  mongoConfigPath?: string
): { command: string; args: string[] } {
  if (!hasSecret(config)) {
    return { command: tool, args: ['--uri', localMongoUri(config), ...flags] };
  }
  if (config.executionMode === 'docker' && config.dockerContainer) {
    return { command: 'sh', args: ['-c', mongoScript(tool, flags.join(' '))] };
  }
  if (!mongoConfigPath) throw new Error('MongoDB config file missing');
  return { command: tool, args: ['--config', mongoConfigPath, ...flags] };
}

/** host/port target; authenticates against authDatabase (default admin), as the explorer does. */
export function buildMongoURI(config: DBConnectionConfig, port: number): string {
  const { host, username, password, database } = config;
  const auth =
    username && password ? `${encodeURIComponent(username)}:${encodeURIComponent(password)}@` : '';
  const authSource = auth ? `?authSource=${encodeURIComponent(config.authDatabase || 'admin')}` : '';
  return `mongodb://${auth}${host || '127.0.0.1'}:${port}/${encodeURIComponent(database || 'admin')}${authSource}`;
}

/**
 * The target of a local mongodump/mongorestore: the stored connection URI (replica set, SRV,
 * options) where the explorer connects with it, i.e. a local connection outside Docker (a
 * container reaches the server on its own loopback). Otherwise host/port.
 */
function localMongoUri(config: DumpConfig): string {
  if (!usesMongoUri(config)) return buildMongoURI(localMongo(config), localMongoPort(config));
  return mongoToolUri(config.connectionUri as string, config);
}

/**
 * The stored URI with the explorer's database as its path (the tools dump and restore the path's
 * database) and the stored credentials. Without authSource the driver authenticates against the
 * path's database, so moving the path pins a source (SCRAM and the default mechanism only):
 * authSource in the URI wins, then an SRV record's TXT authSource (the tools read it, so nothing
 * is set; srvTxtAuthSource says whether there is one), then the old path, then admin: the
 * explorer's order, which ignores the profile's auth database for a stored URI.
 */
export function mongoToolUri(
  uri: string,
  config: Pick<DumpConfig, 'database' | 'username' | 'password' | 'srvTxtAuthSource'>
): string {
  const parsed = new ConnectionString(uri);
  const pathDb = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
  if (config.database && pathDb !== config.database) {
    const mechanism = parsed.searchParams.get('authMechanism');
    // Only with a user: the database tools try to log in whenever authSource is set.
    const pin =
      config.username &&
      !parsed.searchParams.has('authSource') &&
      (!mechanism || /^SCRAM-/i.test(mechanism));
    if (pin && parsed.isSRV && config.srvTxtAuthSource === undefined) {
      throw new Error('The MongoDB SRV record was not looked up.');
    }
    if (pin && !(parsed.isSRV && config.srvTxtAuthSource)) {
      parsed.searchParams.set('authSource', pathDb || 'admin');
    }
    parsed.pathname = `/${encodeURIComponent(config.database)}`;
  }
  return applyUriCredentials(parsed.toString(), config.username, config.password);
}

export function buildEnvVars(config: DumpConfig, caPath?: string): NodeJS.ProcessEnv {
  const env = { ...buildExecutableEnv(process.env), ...cliTls(config, caPath).env };

  if (config.password) {
    switch (config.type) {
      case 'postgres':
        env.PGPASSWORD = config.password;
        break;
      case 'mysql':
        env.MYSQL_PWD = config.password;
        break;
      case 'redis':
        env.REDISCLI_AUTH = config.password;
        break;
      case 'mongodb':
        // Only a container needs it (docker exec -e); a local tool reads the --config file.
        if (hasSecret(config) && config.executionMode === 'docker' && config.dockerContainer) {
          env[MONGO_CONFIG_VAR] = `uri: ${JSON.stringify(localMongoUri(config))}`;
        }
        break;
    }
  }

  return env;
}

export function redactCommand(command: string): string {
  return command
    .replace(/PGPASSWORD=.*?\s(?=(?:pg_dump|psql)\b)/g, "PGPASSWORD='***' ")
    .replace(/MYSQL_PWD=.*?\s(?=(?:mysql|mysqldump)\b)/g, "MYSQL_PWD='***' ")
    .replace(/REDISCLI_AUTH=.*?\s(?=redis-cli\b)/g, "REDISCLI_AUTH='***' ")
    .replace(/(mongodb:\/\/[^:@\s]+):[^@\s]+@/g, '$1:***@')
    .replace(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g, '<CA>');
}
