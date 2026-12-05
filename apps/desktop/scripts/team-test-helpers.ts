/** Shared by the team sync tests: an in-memory OwnShell database and a fake master key. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Kysely, SqliteDialect } from 'kysely';
import type { Database } from '@ownshell/core';
import { runIncrementalMigrations } from '../electron/db/incremental-migrations';
import type { MasterCrypto } from '../electron/team-vault/sync';

export function createDb(): Kysely<Database> {
  const sqlite = new DatabaseSync(':memory:');
  const initSource = readFileSync(path.join(__dirname, '../electron/db/init.ts'), 'utf8');
  const inline = /function getInlineMigration\(\): string \{\s*return `([\s\S]*?)`;/.exec(initSource);
  assert.ok(inline);
  sqlite.exec(inline[1].replace(/\$\{Date\.now\(\)\}/g, String(Date.now())));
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

// Each Mac has its own master key: a different reversible prefix per member.
export const master = (name: string): MasterCrypto => ({
  isUnlocked: () => true,
  encrypt: (plain) => `${name}:${Buffer.from(plain).toString('base64')}`,
  decrypt: (cipher) => {
    assert.ok(cipher.startsWith(`${name}:`), 'secret encrypted for another Mac');
    return Buffer.from(cipher.slice(name.length + 1), 'base64').toString();
  },
});

export const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
export const T = 1_700_000_000_000;

export async function addLegacyTunnel(db: Kysely<Database>, hostId: string, id = 'legacy-tunnel') {
  await db.insertInto('db_connections').values({
    id, name: 'Test Database', type: 'postgres', host: 'db.example', port: 5432, database: 'test',
    username: null, password_encrypted: null, connection_mode: 'ssh', ssh_host_id: hostId,
    ssh_tunnel_enabled: 0, ssl_enabled: 0, color: null, created_at: T, updated_at: T,
  }).execute();
}

export async function addHost(m: { db: Kysely<Database>; crypto: MasterCrypto }, n: number, label: string, team: string | null, extra: Record<string, unknown> = {}) {
  await m.db.insertInto('hosts').values({
    id: uuid(n), label, hostname: `${label}.example`, port: 22, username: 'deploy', auth_type: 'password',
    password_encrypted: m.crypto.encrypt('s3cret'), key_id: null, jump_host_id: null, connection_type: 'ssh',
    favorite: 0, folder_id: null, sort_order: 0, team_vault_id: team, created_at: T, updated_at: T, ...extra,
  } as never).execute();
}

