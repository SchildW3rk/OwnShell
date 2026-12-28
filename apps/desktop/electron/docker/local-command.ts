import { execFile, spawn } from 'node:child_process';

import { buildExecutableEnv, resolveExecutable } from '../utils/executable-resolver';

export interface LocalDockerCommandResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  executableFound: boolean;
}

const DEFAULT_TIMEOUT_MS = 20_000;
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;

// Keep only the end of the stream. A busy container can write much more than
// execFile's maxBuffer in a day, even when the caller only wants 100 lines.
export async function readLocalDockerLogs(
  containerId: string,
  lines: number
): Promise<LocalDockerCommandResult> {
  const executable = resolveExecutable('docker');
  if (!executable) {
    return { stdout: '', stderr: 'Docker executable not found', exitCode: 127, executableFound: false };
  }
  const child = spawn(executable, ['logs', '--since', '24h', '--', containerId], {
    env: buildExecutableEnv(),
    timeout: DEFAULT_TIMEOUT_MS,
    windowsHide: true,
  });
  child.stdin.end();
  const chunks: Buffer[] = [];
  let bytes = 0;
  function collect(chunk: Buffer) {
    chunks.push(chunk);
    bytes += chunk.length;
    while (chunks.length && bytes - chunks[0].length >= MAX_OUTPUT_BYTES) {
      bytes -= chunks[0].length;
      chunks.shift();
    }
  }
  child.stdout.on('data', collect);
  child.stderr.on('data', collect);
  return new Promise((resolve) => {
    child.once('error', (error) => {
      resolve({ stdout: '', stderr: error.message, exitCode: 1, executableFound: true });
    });
    child.once('close', (code) => {
      if (code !== 0) {
        resolve({ stdout: '', stderr: 'Failed to get container logs', exitCode: code ?? 1, executableFound: true });
        return;
      }
      const output = Buffer.concat(chunks).subarray(-MAX_OUTPUT_BYTES).toString('utf8');
      const end = output.endsWith('\n') ? '\n' : '';
      const stdout = output.replace(/\n$/, '').split('\n').slice(-lines).join('\n') + end;
      resolve({ stdout, stderr: '', exitCode: 0, executableFound: true });
    });
  });
}

/**
 * Execute the local Docker CLI without a shell. Every caller must supply an
 * explicit argv array; renderer input can therefore never become shell syntax.
 */
export function runLocalDocker(
  args: readonly string[],
  timeoutMs = DEFAULT_TIMEOUT_MS
): Promise<LocalDockerCommandResult> {
  const executable = resolveExecutable('docker');
  if (!executable) {
    return Promise.resolve({
      stdout: '',
      stderr: 'Docker executable not found',
      exitCode: 127,
      executableFound: false,
    });
  }

  return new Promise((resolve) => {
    execFile(
      executable,
      [...args],
      {
        encoding: 'utf8',
        env: buildExecutableEnv(),
        maxBuffer: MAX_OUTPUT_BYTES,
        timeout: timeoutMs,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        const errorCode = (error as (Error & { code?: string | number }) | null)?.code;
        resolve({
          stdout: String(stdout || ''),
          stderr: String(stderr || error?.message || ''),
          exitCode: error ? (typeof errorCode === 'number' ? errorCode : 1) : 0,
          executableFound: true,
        });
      }
    );
  });
}
