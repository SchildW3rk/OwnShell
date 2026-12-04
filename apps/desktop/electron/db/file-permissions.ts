import fs from 'fs';

/**
 * Owner-only access to the data directory and the vault database: the file holds the wrapped
 * master key and every encrypted secret, so other local users must not be able to copy it.
 * Creates the database file 0600 before SQLite opens it (SQLite would use 0644 under the usual
 * umask); SQLite gives -wal/-shm/-journal the mode of the database file. Existing files from
 * older versions are tightened.
 *
 * Each path is handled on its own, so one failure does not leave the others untouched.
 * Returns the paths still open to group/others afterwards (e.g. a volume that ignores POSIX
 * modes, or a file owned by another user), each with its mode or error; empty when all is fine.
 */
export function restrictDatabaseFiles(dataDir: string, dbPath: string): string[] {
  // POSIX modes; on Windows the profile directory ACLs apply.
  if (process.platform === 'win32') return [];

  const exposed: string[] = [];
  const restrict = (file: string, mode: number) => {
    try {
      fs.chmodSync(file, mode);
      const actual = fs.statSync(file).mode & 0o777;
      if (actual & 0o077) exposed.push(`${file} (mode ${actual.toString(8)})`);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT') exposed.push(`${file} (${code ?? String(error)})`);
    }
  };

  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  restrict(dataDir, 0o700);
  try {
    fs.closeSync(fs.openSync(dbPath, 'a', 0o600));
  } catch {
    // Reported below by restrict(); SQLite reports a file it cannot open itself.
  }
  for (const file of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`, `${dbPath}-journal`]) {
    restrict(file, 0o600);
  }
  return exposed;
}
