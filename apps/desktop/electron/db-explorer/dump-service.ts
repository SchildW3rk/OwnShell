/**
 * Database Dump Service
 *
 * Orchestrates database export/import operations. Command building, local
 * process execution, SSH streaming, SQLite copying and clear operations live in
 * focused modules under ./dump.
 */

import * as fs from 'fs';
import type { DBConnectionConfig, DBType } from '@ownshell/core';
import { dbConnectionManager } from './connection-manager';
import { findSessionByHostId } from '../ipc/ssh';
import { logger } from '../logger';
import { clearDatabase } from './dump/clear-database';
import { exportLocal, importLocal, privateCopy } from './dump/local-runner';
import { assertSafeSqlDump } from './dump/sql-filter';
import { exportSQLite, importSQLite, SqlImportError } from './dump/sqlite-runner';
import { exportViaSSH, importViaSSH } from './dump/ssh-runner';
import { checkLocalTools } from './dump/tool-checker';
import { logSafeError, type ExportOptions, type ImportOptions, type ProgressCallback } from './dump/types';
import { READ_ONLY_ERROR } from './read-only-guard';
import type { SQLiteAdapter } from './adapters/sqlite-adapter';

export type { ExportOptions, ImportOptions, ProgressCallback } from './dump/types';

class DatabaseDumpService {
  /**
   * Export a database to a local file.
   */
  async exportDatabase(
    options: ExportOptions,
    onProgress?: ProgressCallback
  ): Promise<{ success: boolean; error?: string; outputPath: string }> {
    const {
      connectionId,
      config,
      outputPath,
      compress,
      tables,
      schemaOnly,
      dataOnly,
      clean,
      noOwner,
      create,
    } = options;

    try {
      const { sshSessionId, localPort } = this.assertTarget(options, false);

      logger.info('Starting database export', {
        connectionId,
        type: config.type,
        database: config.database,
        outputPath,
        compress,
        connectionMode: config.connectionMode,
        sshSessionId: sshSessionId || 'NOT_SET',
        localPort: localPort || 'NOT_SET',
      });

      onProgress?.({
        bytesProcessed: 0,
        stage: 'preparing',
        message: 'Preparing export...',
      });

      if (config.type === 'sqlite') {
        return await exportSQLite(
          this.sqliteFilePath(connectionId),
          outputPath,
          { tables, schemaOnly, dataOnly, compress },
          onProgress
        );
      }

      const effectiveSshSessionId = this.resolveSSHSessionId(sshSessionId, config);
      const commandOptions = { compress, tables, schemaOnly, dataOnly, clean, noOwner, create };

      if (config.connectionMode === 'ssh' && effectiveSshSessionId) {
        return await exportViaSSH(
          config,
          effectiveSshSessionId,
          config.port || 5432,
          outputPath,
          commandOptions,
          onProgress
        );
      }

      if (config.connectionMode === 'ssh') {
        throw new Error(
          'SSH session not found. Please ensure you have an active SSH connection to the host.'
        );
      }

      return await exportLocal(config, outputPath, commandOptions, onProgress);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      logger.error('Database export failed', { connectionId, error: logSafeError(error) });

      onProgress?.({
        bytesProcessed: 0,
        stage: 'error',
        message,
      });

      return { success: false, error: message, outputPath };
    }
  }

  /**
   * Import a database from a local file.
   */
  async importDatabase(
    options: ImportOptions,
    onProgress?: ProgressCallback
  ): Promise<{ success: boolean; error?: string }> {
    const { connectionId, config, compressed, clearMode } = options;
    let { inputPath } = options;
    let copy: Awaited<ReturnType<typeof privateCopy>> | undefined;
    // After the checks passed, a filter error means the import stopped part way.
    let checked = false;

    try {
      const { sshSessionId, localPort } = this.assertTarget(options, true);
      const stats = await fs.promises.stat(inputPath);
      const totalBytes = stats.size;

      logger.info('Starting database import', {
        connectionId,
        type: config.type,
        database: config.database,
        inputPath,
        compressed,
        totalBytes,
        connectionMode: config.connectionMode,
        clearMode: clearMode || 'none',
      });

      onProgress?.({
        bytesProcessed: 0,
        totalBytes,
        percentage: 0,
        stage: 'preparing',
        message: 'Preparing import...',
      });

      if (config.type === 'sqlite') {
        this.assertTarget(options, true);
        return await importSQLite(
          this.sqliteFilePath(connectionId),
          inputPath,
          { compressed, clearMode },
          onProgress
        );
      }

      // Reject a dump with client commands before anything is cleared or imported. The check and
      // the import read the same private copy, so a file changed in between cannot slip through.
      if (config.type === 'postgres' || config.type === 'mysql') {
        copy = await privateCopy(inputPath);
        inputPath = copy.path;
        await assertSafeSqlDump(inputPath, compressed, config.type);
        checked = true;
      }

      const effectiveSshSessionId = this.resolveSSHSessionId(sshSessionId, config);
      const port =
        config.connectionMode === 'ssh'
          ? config.port || 5432
          : localPort || config.port || 5432;

      if (clearMode && clearMode !== 'none') {
        onProgress?.({
          bytesProcessed: 0,
          totalBytes,
          percentage: 0,
          stage: 'preparing',
          message: clearMode === 'truncate' ? 'Clearing database data...' : 'Dropping tables...',
        });

        this.assertTarget(options, true);
        await clearDatabase(config, effectiveSshSessionId, port, clearMode);
      }

      // Again after the clear and right before the restore starts writing.
      this.assertTarget(options, true);
      if (config.connectionMode === 'ssh' && effectiveSshSessionId) {
        return await importViaSSH(
          config,
          effectiveSshSessionId,
          port,
          inputPath,
          { compressed, totalBytes },
          onProgress
        );
      }

      if (config.connectionMode === 'ssh') {
        throw new Error(
          'SSH session not found. Please ensure you have an active SSH connection to the host.'
        );
      }

      return await importLocal(config, inputPath, { compressed, totalBytes }, onProgress);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      logger.error('Database import failed', { connectionId, error: logSafeError(error) });

      onProgress?.({
        bytesProcessed: 0,
        stage: 'error',
        message,
        ...(error instanceof SqlImportError
          ? { i18nKey: error.i18nKey, i18nParams: checked ? { ...error.i18nParams, context: 'partial' } : error.i18nParams }
          : {}),
      });

      return { success: false, error: message };
    } finally {
      await copy?.cleanup();
    }
  }

  /**
   * Check if required tools are installed locally.
   */
  async checkLocalTools(
    dbType: DBType,
    executionMode?: 'direct' | 'docker'
  ): Promise<{
    available: boolean;
    dumpTool?: string;
    restoreTool?: string;
    installHint?: string;
  }> {
    return checkLocalTools(dbType, executionMode);
  }

  /**
   * The session must still be open, belong to the profile `config` was loaded from, and that
   * profile must not have changed since (connection-manager bumps its revision on every change).
   * Imports also need a writable session. Called before each step that touches the database.
   */
  private assertTarget(options: ExportOptions | ImportOptions, write: boolean) {
    const state = dbConnectionManager.getConnectionState(options.connectionId);
    const info = dbConnectionManager.getConnectionInfo(options.connectionId);
    if (!state || !info || state.status !== 'connected') {
      throw new Error('Database is not connected. Please connect to the database first.');
    }
    if (
      state.configId !== options.config.id ||
      dbConnectionManager.configRevision(state.configId) !== options.configRevision
    ) {
      throw new SqlImportError('The connection profile changed. Connect again and retry.', 'db.importProfileChanged', {});
    }
    if (write && state.readOnly) throw new Error(READ_ONLY_ERROR);
    return info;
  }

  /** The file the open connection uses (the local copy for remote SQLite files). */
  private sqliteFilePath(connectionId: string): string {
    return (dbConnectionManager.getAdapter(connectionId) as SQLiteAdapter).filePath;
  }

  private resolveSSHSessionId(
    sshSessionId: string | undefined,
    config: DBConnectionConfig
  ): string | undefined {
    if (sshSessionId) return sshSessionId;
    if (config.connectionMode !== 'ssh' || !config.sshHostId) return undefined;

    const found = findSessionByHostId(config.sshHostId) || undefined;
    logger.info('Looked up SSH session by host ID', {
      sshHostId: config.sshHostId,
      foundSessionId: found || 'NOT_FOUND',
    });
    return found;
  }
}

export const databaseDumpService = new DatabaseDumpService();
