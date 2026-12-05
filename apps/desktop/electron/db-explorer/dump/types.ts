import type { DBConnectionConfig } from '@ownshell/core';

/** The open session and the profile revision read before `config` was loaded from it. */
interface SessionTarget {
  connectionId: string;
  config: DBConnectionConfig;
  configRevision: number;
}

export interface ExportOptions extends SessionTarget {
  outputPath: string;
  compress: boolean;
  tables?: string[];
  schemaOnly?: boolean;
  dataOnly?: boolean;
  clean?: boolean;
  noOwner?: boolean;
  create?: boolean;
}

export interface ImportOptions extends SessionTarget {
  inputPath: string;
  compressed: boolean;
  clearMode?: 'none' | 'truncate' | 'drop';
}

export type ProgressCallback = (progress: {
  bytesProcessed: number;
  totalBytes?: number;
  percentage?: number;
  stage: 'preparing' | 'exporting' | 'importing' | 'completed' | 'error';
  message?: string;
  /** Translatable error for the renderer (falls back to `message`). */
  i18nKey?: string;
  i18nParams?: Record<string, string | number>;
}) => void;

export interface DumpCommandOptions {
  compress: boolean;
  tables?: string[];
  schemaOnly?: boolean;
  dataOnly?: boolean;
  clean?: boolean;
  noOwner?: boolean;
  create?: boolean;
}


/**
 * A failure whose message quotes the client's stderr (it can hold row data or names): the user
 * sees `message`, logs get only `logMessage` (exit code, error code, line).
 */
export class ClientOutputError extends Error {
  constructor(
    message: string,
    readonly logMessage: string
  ) {
    super(message);
    this.name = 'ClientOutputError';
  }
}

/** What a log may say about an import/export error. */
export function logSafeError(error: unknown): string {
  if (error instanceof ClientOutputError) return error.logMessage;
  return error instanceof Error ? error.message : 'Unknown error';
}
