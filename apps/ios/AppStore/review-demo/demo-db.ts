/** Database and demo crypto shared by bot.ts and check.ts. */
import { DatabaseSync } from 'node:sqlite';
import { Kysely, SqliteDialect } from 'kysely';
import type { Database } from '@ownshell/core';
import { runIncrementalMigrations } from '../../../desktop/electron/db/incremental-migrations';
import type { MasterCrypto } from '../../../desktop/electron/team-vault/sync';
// @ts-expect-error the desktop app's first migration, injected by build.cjs
import INIT_SQL from 'init-sql';

export function openDb(file: string): Kysely<Database> {
  const sqlite = new DatabaseSync(file);
  const fresh = !sqlite.prepare("SELECT name FROM sqlite_master WHERE name = 'hosts'").get();
  if (fresh) sqlite.exec(INIT_SQL.replace(/\$\{Date\.now\(\)\}/g, String(Date.now())));
  runIncrementalMigrations(sqlite as never);
  sqlite.exec('PRAGMA foreign_keys = ON');
  return new Kysely<Database>({
    dialect: new SqliteDialect({
      database: {
        close: () => sqlite.close(),
        prepare(sql: string) {
          const statement = sqlite.prepare(sql);
          return {
            reader: statement.columns().length > 0,
            all: (params: ReadonlyArray<unknown>) => statement.all(...(params as never[])),
            run: (params: ReadonlyArray<unknown>) => statement.run(...(params as never[])),
            iterate: (params: ReadonlyArray<unknown>) => statement.iterate(...(params as never[])),
          };
        },
      },
    }),
  });
}

// shortcut: demo secrets are only encoded, not encrypted; never use this bot for a real team.
export const crypto: MasterCrypto = {
  isUnlocked: () => true,
  encrypt: (plain) => `demo:${Buffer.from(plain).toString('base64')}`,
  decrypt: (cipher) => Buffer.from(cipher.slice('demo:'.length), 'base64').toString(),
};
