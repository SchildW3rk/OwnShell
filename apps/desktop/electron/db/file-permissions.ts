import fs from 'fs';

/**
 * Owner-only access to the data directory and the vault database: the file holds the wrapped
 * master key and every encrypted secret, so other local users must not be able to copy it.
 * Creates the database file 0600 before SQLite opens it (SQLite would use 0644 under the usual
 * umask); SQLite gives -wal/-shm/-journal the mode of the database file. Existing files from
 * older versions are tightened.
 */
export function restrictDatabaseFiles(dataDir: string, dbPath: string): void {
  // POSIX modes; on Windows the profile directory ACLs apply.
  if (process.platform === 'win32') return;

  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dataDir, 0o700);
  fs.closeSync(fs.openSync(dbPath, 'a', 0o600));
  for (const file of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`, `${dbPath}-journal`]) {
    try {
      fs.chmodSync(file, 0o600);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
}
