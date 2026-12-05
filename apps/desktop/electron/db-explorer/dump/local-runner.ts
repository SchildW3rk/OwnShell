import * as fs from 'fs';
import { promises as dns } from 'dns';
import { ConnectionString } from 'mongodb-connection-string-url';
import { spawn } from 'child_process';
import { createGzip, createGunzip } from 'zlib';
import * as os from 'os';
import * as path from 'path';
import { logger } from '../../logger';
import {
  buildEnvVars,
  buildLocalDumpCommand,
  buildLocalRestoreCommand,
  mongoConfigFile,
  needsCaFile,
  usesMongoUri,
  type DumpConfig,
} from './command-builders';
import { formatBytes, hasInnerGzip } from './format';
import { SQLFilterTransform, sqlRestoreError } from './sql-filter';
import { checkLocalTools } from './tool-checker';
import { ClientOutputError, type DumpCommandOptions, type ProgressCallback } from './types';

export async function exportLocal(
  config: DumpConfig,
  outputPath: string,
  options: DumpCommandOptions,
  onProgress?: ProgressCallback
): Promise<{ success: boolean; error?: string; outputPath: string }> {
  const toolCheck = await checkLocalTools(config.type, config.executionMode);
  if (!toolCheck.available) {
    throw new Error(`Required tools not found. Please install: ${toolCheck.installHint}`);
  }

  config = await withSrvTxtAuthSource(config);
  const ca = await writeToolFiles(config);
  try {
    const { command, args } = buildLocalDumpCommand(config, options, ca.caPath, ca.mongoConfigPath);
    // args can hold MYSQL_PWD=… for docker exec
    logger.debug('Local export command', { command, argCount: args.length });

    onProgress?.({
      bytesProcessed: 0,
      stage: 'exporting',
      message: `Exporting ${config.type} database locally...`,
    });

    return await new Promise((resolve, reject) => {
      const writeStream = fs.createWriteStream(outputPath);
      let bytesWritten = 0;

      // toolCheck.dumpTool is this command resolved (mysqldump or mariadb-dump, or docker).
      const child = spawn(toolCheck.dumpTool ?? command, args, {
        env: buildEnvVars(config, ca.caPath),
      });

      child.stdout.on('data', (chunk: Buffer) => {
        bytesWritten += chunk.length;
        onProgress?.({
          bytesProcessed: bytesWritten,
          stage: 'exporting',
          message: `Exported ${formatBytes(bytesWritten)}...`,
        });
      });

      // mongodump --gzip already wrote the one gzip layer.
      if (options.compress && config.type !== 'mongodb') {
        const gzip = createGzip();
        child.stdout.pipe(gzip).pipe(writeStream);
      } else {
        child.stdout.pipe(writeStream);
      }

      let stderr = '';
      child.stderr.on('data', (data: Buffer) => {
        stderr += data.toString();
      });

      child.on('close', async (code) => {
        if (code !== 0) {
          writeStream.destroy();
          reject(new ClientOutputError(stderr || `Export failed with exit code ${code}`, `Export failed with exit code ${code}`));
          return;
        }

        try {
          const stats = await fs.promises.stat(outputPath);
          onProgress?.({
            bytesProcessed: stats.size,
            totalBytes: stats.size,
            percentage: 100,
            stage: 'completed',
            message: `Export completed (${formatBytes(stats.size)})`,
          });
          resolve({ success: true, outputPath });
        } catch (err) {
          reject(err);
        }
      });

      child.on('error', (err) => {
        writeStream.destroy();
        reject(new Error(`Failed to start export process: ${err.message}`));
      });
    });
  } finally {
    await ca.cleanup();
  }
}

export async function importLocal(
  config: DumpConfig,
  inputPath: string,
  options: { compressed: boolean; totalBytes: number },
  onProgress?: ProgressCallback
): Promise<{ success: boolean; error?: string }> {
  const toolCheck = await checkLocalTools(config.type, config.executionMode);
  if (!toolCheck.available) {
    throw new Error(`Required tools not found. Please install: ${toolCheck.installHint}`);
  }

  // Older OwnShell versions gzipped a `mongodump --gzip` archive again; mongorestore gets it plain.
  const layers = !options.compressed ? 0 : config.type === 'mongodb' && (await hasInnerGzip(inputPath)) ? 2 : 1;
  config = await withSrvTxtAuthSource(config);
  const ca = await writeToolFiles(config);
  try {
    const { command, args, env } = buildLocalRestoreCommand(config, ca.caPath, ca.mongoConfigPath);
    // args can hold MYSQL_PWD=… for docker exec
    logger.debug('Local import command', { command, argCount: args.length });

    onProgress?.({
      bytesProcessed: 0,
      totalBytes: options.totalBytes,
      percentage: 0,
      stage: 'importing',
      message: `Importing ${config.type} database locally...`,
    });

    return await new Promise((resolve, reject) => {
      let bytesRead = 0;
      const readStream = fs.createReadStream(inputPath);

      readStream.on('data', (chunk: Buffer | string) => {
        const chunkLen = typeof chunk === 'string' ? Buffer.byteLength(chunk) : chunk.length;
        bytesRead += chunkLen;
        const percentage = Math.round((bytesRead / options.totalBytes) * 100);
        onProgress?.({
          bytesProcessed: bytesRead,
          totalBytes: options.totalBytes,
          percentage,
          stage: 'importing',
          message: `Imported ${formatBytes(bytesRead)} / ${formatBytes(options.totalBytes)}...`,
        });
      });

      readStream.on('error', (err) => {
        logger.error('Read stream error during import', { error: err.message });
        reject(new Error(`Failed to read import file: ${err.message}`));
      });

      // toolCheck.restoreTool is this command resolved (mysql or mariadb, or docker).
      const child = spawn(toolCheck.restoreTool ?? command, args, {
        env: { ...buildEnvVars(config, ca.caPath), ...env },
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      logger.debug('Import child process spawned', { pid: child.pid });

      const MAX_STDOUT = 50 * 1024;
      let stdout = '';
      child.stdout.on('data', (data: Buffer) => {
        if (stdout.length < MAX_STDOUT) {
          stdout += data.toString();
        }
      });

      const MAX_STDERR = 100 * 1024;
      let stderr = '';
      child.stderr.on('data', (data: Buffer) => {
        // Not logged: SQL errors can quote row data (see sqlRestoreError).
        if (stderr.length < MAX_STDERR) {
          stderr += data.toString();
        }
      });

      const sqlFilter =
        config.type === 'postgres' || config.type === 'mysql' ? new SQLFilterTransform(config.type) : null;

      if (sqlFilter) {
        sqlFilter.on('error', (err) => {
          logger.error('SQL filter error during import', { error: err.message });
          child.kill();
          reject(err);
        });
      }

      let source: NodeJS.ReadableStream = readStream;
      for (let i = 0; i < layers; i++) {
        const gunzip = createGunzip();
        gunzip.on('error', (err) => {
          logger.error('Gunzip error during import', { error: err.message });
          child.kill();
          reject(new Error(`Failed to decompress import file: ${err.message}`));
        });
        source = source.pipe(gunzip);
      }
      (sqlFilter ? source.pipe(sqlFilter) : source).pipe(child.stdin);

      child.stdin.on('error', (err) => {
        if ((err as NodeJS.ErrnoException).code !== 'EPIPE') {
          logger.error('Import stdin error', { error: err.message });
        }
      });

      child.on('close', (code, signal) => {
        logger.info('Import process closed', { code, signal, stderrLength: stderr.length });

        if (code !== 0) {
          logger.error('Import failed', { code, signal });
          reject(sqlRestoreError(config.type, stderr, code));
          return;
        }

        onProgress?.({
          bytesProcessed: options.totalBytes,
          totalBytes: options.totalBytes,
          percentage: 100,
          stage: 'completed',
          message: 'Import completed',
        });

        logger.info('Import completed successfully');
        resolve({ success: true });
      });

      child.on('error', (err) => {
        logger.error('Import child process error', { error: err.message });
        reject(new Error(`Failed to start import process: ${err.message}`));
      });
    });
  } finally {
    await ca.cleanup();
  }
}

/**
 * For a mongodb+srv string: whether its TXT record sets authSource, so mongoToolUri() knows when to
 * pin the explorer's auth database itself (the tools read the same record).
 */
export async function withSrvTxtAuthSource(config: DumpConfig): Promise<DumpConfig> {
  if (config.type !== 'mongodb' || !usesMongoUri(config)) return config;
  const uri = new ConnectionString(config.connectionUri as string);
  if (!uri.isSRV) return config;
  const records = await dns.resolveTxt(uri.hosts[0]).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENODATA' || error.code === 'ENOTFOUND') return [];
    throw error;
  });
  // The driver and the tools refuse more than one TXT record.
  if (records.length > 1) throw new Error('Invalid MongoDB TXT configuration');
  return { ...config, srvTxtAuthSource: new URLSearchParams(records[0]?.join('')).has('authSource') };
}

/**
 * The connection's CA PEM and the mongodump/mongorestore --config (its URI holds the password) in
 * private temp files for the CLI tool; cleanup() removes them.
 */
async function writeToolFiles(
  config: DumpConfig
): Promise<{ caPath?: string; mongoConfigPath?: string; cleanup: () => Promise<void> }> {
  const mongoConfig = config.executionMode === 'docker' ? undefined : mongoConfigFile(config);
  if (!needsCaFile(config) && !mongoConfig) return { cleanup: async () => undefined };
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), TOOL_DIR_PREFIX));
  const cleanup = () => fs.promises.rm(dir, { recursive: true, force: true });
  const write = async (name: string, content: string) => {
    const file = path.join(dir, name);
    await fs.promises.writeFile(file, content, { mode: 0o600 });
    return file;
  };
  try {
    return {
      caPath: needsCaFile(config) ? await write('ca.pem', config.sslCa as string) : undefined,
      mongoConfigPath: mongoConfig ? await write('mongo.yaml', mongoConfig) : undefined,
      cleanup,
    };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

const TOOL_DIR_PREFIX = 'ownshell-tool-';

/**
 * Copies an import file into a private temp dir, so the checks and the import read the same
 * bytes even if the original changes in between. cleanup() removes the copy.
 */
export async function privateCopy(inputPath: string): Promise<{ path: string; cleanup: () => Promise<void> }> {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), TOOL_DIR_PREFIX));
  const cleanup = () => fs.promises.rm(dir, { recursive: true, force: true });
  const file = path.join(dir, 'import');
  try {
    await fs.promises.copyFile(inputPath, file, fs.constants.COPYFILE_EXCL);
    await fs.promises.chmod(file, 0o600);
    return { path: file, cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

/**
 * Removes tool-file dirs that a killed app left behind (cleanup() never ran). Each tool reads its
 * files when it starts and an import opens its privateCopy() before it runs, so a dir older than
 * maxAgeMs is no longer in use, even by another process (an open file stays readable on POSIX).
 */
export async function sweepStaleToolDirs(maxAgeMs = 15 * 60_000): Promise<void> {
  const tmp = os.tmpdir();
  const names = await fs.promises.readdir(tmp).catch(() => [] as string[]);
  const uid = process.getuid?.();
  await Promise.all(
    names
      .filter((name) => name.startsWith(TOOL_DIR_PREFIX))
      .map(async (name) => {
        const dir = path.join(tmp, name);
        const stats = await fs.promises.lstat(dir).catch(() => undefined);
        if (!stats?.isDirectory() || (uid !== undefined && stats.uid !== uid)) return;
        if (Date.now() - stats.mtimeMs < maxAgeMs) return;
        await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => undefined);
      })
  );
}

// Once per app start (the dump service loads this module at startup).
void sweepStaleToolDirs();
