import type { DBConnectionConfig } from '@ownshell/core';
import { shellQuote } from '../../utils/shell-quote';
import {
  dockerSecretFlag,
  MYSQL_CLIENT_LOCKDOWN,
  MYSQL_NO_DEFAULTS,
  MYSQL_NO_LOGIN_FILE_SHELL,
  shellTls,
  strictPipe,
  toolHost,
  withCaFile,
  withStdinSecret,
  type DumpConfig,
} from './command-builders';

// Schema-qualified: a same-named table earlier in search_path (e.g. "$user") must not be hit.
const PG_TRUNCATE =
  "DO $$ DECLARE r RECORD; BEGIN FOR r IN (SELECT tablename FROM pg_tables WHERE schemaname = 'public') LOOP EXECUTE format('TRUNCATE TABLE public.%I CASCADE', r.tablename); END LOOP; END $$;";
const PG_DROP =
  "DO $$ DECLARE r RECORD; BEGIN FOR r IN (SELECT tablename FROM pg_tables WHERE schemaname = 'public') LOOP EXECUTE format('DROP TABLE IF EXISTS public.%I CASCADE', r.tablename); END LOOP; FOR r IN (SELECT viewname FROM pg_views WHERE schemaname = 'public') LOOP EXECUTE format('DROP VIEW IF EXISTS public.%I CASCADE', r.viewname); END LOOP; FOR r IN (SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'S') LOOP EXECUTE format('DROP SEQUENCE IF EXISTS public.%I CASCADE', r.relname); END LOOP; END $$;";

/**
 * SQL that prints one clear statement per table of the connected database. Each name is quoted
 * (backticks doubled) and the whole statement hex-encoded, so the printed text is fixed ASCII
 * whatever the name holds (spaces, backticks, newlines, `;`, `\\`), and runs as a prepared statement.
 */
export function mysqlClearList(mode: 'truncate' | 'drop'): string {
  const action =
    mode === 'truncate'
      ? "'TRUNCATE TABLE '"
      : "IF(table_type = 'VIEW', 'DROP VIEW IF EXISTS ', 'DROP TABLE IF EXISTS ')";
  const where = mode === 'truncate' ? " AND table_type = 'BASE TABLE'" : '';
  return `SELECT CONCAT('SET @ownshell_clear = CONVERT(0x', HEX(CONCAT(${action}, '\`', REPLACE(table_name, '\`', '\`\`'), '\`')), ' USING utf8mb4); PREPARE ownshell_clear FROM @ownshell_clear; EXECUTE ownshell_clear; DEALLOCATE PREPARE ownshell_clear;') FROM information_schema.tables WHERE table_schema = DATABASE()${where};`;
}

export function buildClearCommand(options: {
  type: DBConnectionConfig['type'];
  database?: string;
  username?: string;
  password?: string;
  executionMode?: 'direct' | 'docker';
  dockerContainer?: string;
  port: number;
  mode: 'truncate' | 'drop';
  host?: string | null;
  sslMode?: DumpConfig['sslMode'];
  sslCa?: string;
}): string | null {
  const { type, database, username, executionMode, dockerContainer, port, mode } = options;
  const config = options;
  const host = shellQuote(toolHost(config));
  const tls = shellTls(config);
  let clearCommand = '';

  switch (type) {
    case 'postgres': {
      // -X: no ~/.psqlrc. One -c runs the DO block as one transaction: it clears all or nothing.
      const psqlBase = `${tls.env}psql -X -q -v ON_ERROR_STOP=1 -h ${host} -p ${shellQuote(port)} -U ${shellQuote(username || 'postgres')} -d ${shellQuote(database || 'postgres')}`;
      clearCommand = `${psqlBase} -c ${shellQuote(mode === 'truncate' ? PG_TRUNCATE : PG_DROP)}`;
      break;
    }

    case 'mysql': {
      const mysqlBase = `${MYSQL_NO_LOGIN_FILE_SHELL} mysql ${MYSQL_NO_DEFAULTS} --protocol=TCP`;
      const target = `${tls.args} -h ${host} -P ${shellQuote(port)} -u ${shellQuote(username || 'root')} ${shellQuote(database || 'mysql')}`;
      // The first client only lists the statements; one session runs them all after
      // FOREIGN_KEY_CHECKS=0 and stops at the first error. strictPipe fails if either side fails.
      const list = `${mysqlBase} --default-character-set=utf8mb4 -N -B -e ${shellQuote(mysqlClearList(mode))}${target}`;
      clearCommand = strictPipe(
        `echo 'SET FOREIGN_KEY_CHECKS=0;' && ${list}`,
        `${mysqlBase} ${MYSQL_CLIENT_LOCKDOWN.join(' ')}${target}`
      );
      break;
    }

    default:
      return null;
  }

  if (executionMode === 'docker' && dockerContainer) {
    return withStdinSecret(
      config,
      `docker exec${dockerSecretFlag(config)} ${shellQuote(dockerContainer)} sh -c ${shellQuote(clearCommand)}`
    );
  }

  return withStdinSecret(config, withCaFile(config, clearCommand));
}
