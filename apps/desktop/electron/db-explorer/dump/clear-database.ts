import { execSync } from 'child_process';
import { getSSHAdapter } from '../../ipc/ssh';
import { logger } from '../../logger';
import { buildClearCommand } from './clear-command-builder';
import { buildEnvVars, redactCommand, stdinSecret, type DumpConfig } from './command-builders';
import { ClientOutputError } from './types';
import { checkLocalTools } from './tool-checker';

/** Clears the target; throws on any client failure, so the restore never runs after a failed clear. */
export async function clearDatabase(
  config: DumpConfig,
  sshSessionId: string | undefined,
  port: number,
  mode: 'truncate' | 'drop'
): Promise<void> {
  const { type, database, executionMode } = config;

  logger.info('Clearing database', { type, database, mode });

  const clearCommand = buildClearCommand({ ...config, port, mode });

  if (!clearCommand) {
    // Importing without the clear the user asked for would mix old and new data.
    throw new Error(`Clearing a ${type} database before import is not supported.`);
  }

  if (config.connectionMode === 'ssh') {
    // Running it locally instead would reach a different server (or none).
    if (!sshSessionId) throw new Error('SSH session not found for clearing database');
  } else {
    const toolCheck = await checkLocalTools(type, executionMode);
    if (!toolCheck.available) {
      throw new Error(`Required tools not found. Please install: ${toolCheck.installHint}`);
    }
  }

  logger.debug('Clear command', { clearCommand: redactCommand(clearCommand) });

  if (sshSessionId && config.connectionMode === 'ssh') {
    await clearViaSSH(sshSessionId, clearCommand, stdinSecret(config));
  } else {
    clearLocally(clearCommand, config);
  }

  logger.info('Database cleared successfully', { mode });
}

async function clearViaSSH(
  sshSessionId: string,
  clearCommand: string,
  stdin: string | undefined
): Promise<void> {
  const sshClient = getSSHAdapter(sshSessionId);
  if (!sshClient) {
    throw new Error('SSH session not found for clearing database');
  }

  const result = await sshClient.exec(clearCommand, stdin);
  if (result.exitCode !== 0) throw clearError(result.stderr || '', result.exitCode);
}

function clearLocally(clearCommand: string, config: DumpConfig): void {
  try {
    execSync(clearCommand, {
      input: stdinSecret(config) ?? '',
      stdio: 'pipe',
      env: buildEnvVars(config),
    });
  } catch (err: unknown) {
    const error = err as { stderr?: Buffer; status?: number | null; message?: string };
    throw clearError(error.stderr?.toString() || error.message || '', error.status ?? null);
  }
}

/**
 * The client's text (it can quote table names) goes to the user only; the log gets the exit code.
 * DETAIL stays: it names what blocks a TRUNCATE/DROP … RESTRICT. HINT would suggest CASCADE, and
 * NOTICE/CONTEXT (with their continuation lines) are noise. German psql uses its own tags.
 */
export function clearError(stderr: string, exitCode: number | null): ClientOutputError {
  let keep = true;
  const lines = stderr
    .split('\n')
    .filter((line) => {
      const tag = /^([A-ZÄÖÜ]+):/.exec(line)?.[1];
      if (tag) keep = !['NOTICE', 'HINWEIS', 'HINT', 'TIPP', 'CONTEXT', 'KONTEXT'].includes(tag);
      return keep && line.trim() !== '';
    })
    .join('\n')
    .trim();
  return new ClientOutputError(
    `Failed to clear database: ${lines || `exit code ${exitCode}`}`,
    `Failed to clear database (exit code ${exitCode})`
  );
}
