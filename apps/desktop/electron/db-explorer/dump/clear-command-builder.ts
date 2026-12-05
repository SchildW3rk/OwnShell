import type { DBConnectionConfig } from '@ownshell/core';
import { shellQuote } from '../../utils/shell-quote';
import {
  dockerSecretFlag,
  MYSQL_CLIENT_LOCKDOWN,
  MYSQL_NO_DEFAULTS,
  MYSQL_NO_LOGIN_FILE_SHELL,
  mysqlClient,
  pgDatabaseArg,
  shellTls,
  strictPipe,
  toolHost,
  withCaFile,
  withStdinSecret,
  type DumpConfig,
} from './command-builders';

/**
 * Relations of every user schema: not the system schemas (`pg_` is reserved for them, which covers
 * pg_catalog, pg_toast* and pg_temp*) or information_schema, and no extension member (deptype 'e').
 */
const pgUserRelation = `n.nspname <> 'information_schema' AND n.nspname !~ '^pg_' AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e')`;
const pgUserRelations = (kinds: string) =>
  `FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relkind IN (${kinds}) AND ${pgUserRelation}`;

/**
 * Locks every listed table first (ACCESS EXCLUSIVE, ONLY: no new permission on other tables), so no
 * partition can be attached to or created in one of them until the clear commits. Then refuses if
 * a partition (at any depth) of a listed partitioned table is not a user relation: TRUNCATE of a
 * partitioned table always empties all of them, ONLY or not, and DROP removes them with it even
 * with RESTRICT.
 */
const pgPartitionGuard = (verb: 'emptied' | 'dropped', action: string) => `SELECT string_agg('ONLY ' || format('%I.%I', n.nspname, c.relname), ', ') INTO t ${pgUserRelations("'r', 'p'")}; IF t IS NOT NULL THEN EXECUTE 'LOCK TABLE ' || t || ' IN ACCESS EXCLUSIVE MODE'; END IF; WITH RECURSIVE tree(rel) AS (SELECT c.oid ${pgUserRelations("'p'")} AND NOT c.relispartition UNION ALL SELECT i.inhrelid FROM pg_inherits i JOIN tree ON i.inhparent = tree.rel) SELECT string_agg(DISTINCT format('%I.%I', n.nspname, c.relname), ', ') INTO blocked FROM tree JOIN pg_class c ON c.oid = tree.rel JOIN pg_namespace n ON n.oid = c.relnamespace WHERE NOT (${pgUserRelation}); IF blocked IS NOT NULL THEN RAISE EXCEPTION 'nothing was ${verb}: the partitions % belong to an extension or a system schema, and ${action}', blocked; END IF;`;

// One TRUNCATE … RESTRICT for all tables, so foreign keys among them need no order, while a table
// outside the set (an extension's) that points at one fails the clear instead of being emptied.
// ONLY keeps inheritance from reaching such a table; a partitioned table covers its partitions.
export const PG_TRUNCATE = `DO $$ DECLARE t text; blocked text; BEGIN ${pgPartitionGuard('emptied', 'emptying their partitioned table would empty them too')} SELECT string_agg(CASE c.relkind WHEN 'r' THEN 'ONLY ' ELSE '' END || format('%I.%I', n.nspname, c.relname), ', ') INTO t ${pgUserRelations("'r', 'p'")} AND NOT c.relispartition; IF t IS NOT NULL THEN EXECUTE 'TRUNCATE TABLE ' || t || ' RESTRICT'; END IF; END $$;`;

/**
 * Drops the listed relations only (RESTRICT, after the partition guard): anything else that depends on them (a function or
 * type using a table's row type, an extension's table or view) fails the clear, so nothing outside
 * the list is removed. Rounds: each view, materialized view, foreign table and sequence alone, and
 * all tables in one statement (foreign keys among them need no order); what still has dependents
 * waits for the next round. A round without progress raises one error listing every blocker.
 */
export const PG_DROP = `DO $$ DECLARE r RECORD; t text; blocked text; done boolean := false; progress boolean; pending boolean; msg text; detail text; blockers text[] := '{}'; BEGIN ${pgPartitionGuard('dropped', 'dropping their partitioned table would drop them too')} LOOP progress := false; pending := false; FOR r IN SELECT format('DROP %s IF EXISTS %s RESTRICT', kind, names) AS stmt FROM (SELECT 1 AS ord, 'TABLE' AS kind, string_agg(format('%I.%I', n.nspname, c.relname), ', ') AS names ${pgUserRelations("'r', 'p'")} HAVING count(*) > 0 UNION ALL SELECT CASE c.relkind WHEN 'S' THEN 2 ELSE 0 END, CASE c.relkind WHEN 'v' THEN 'VIEW' WHEN 'm' THEN 'MATERIALIZED VIEW' WHEN 'f' THEN 'FOREIGN TABLE' ELSE 'SEQUENCE' END, format('%I.%I', n.nspname, c.relname) ${pgUserRelations("'v', 'm', 'f', 'S'")}) s ORDER BY ord LOOP BEGIN EXECUTE r.stmt; progress := true; EXCEPTION WHEN dependent_objects_still_exist THEN pending := true; IF done THEN GET STACKED DIAGNOSTICS msg = MESSAGE_TEXT, detail = PG_EXCEPTION_DETAIL; blockers := blockers || concat_ws(': ', msg, nullif(detail, '')); END IF; END; END LOOP; EXIT WHEN NOT pending; IF done THEN RAISE EXCEPTION USING ERRCODE = 'dependent_objects_still_exist', MESSAGE = 'nothing was dropped: other objects depend on the tables, views or sequences', DETAIL = array_to_string(blockers, E'\\n'); END IF; done := NOT progress; END LOOP; END $$;`;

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
      const psqlBase = `${tls.env}psql -X -q -v ON_ERROR_STOP=1 -h ${host} -p ${shellQuote(port)} -U ${shellQuote(username || 'postgres')} -d ${shellQuote(pgDatabaseArg(database || 'postgres'))}`;
      clearCommand = `${psqlBase} -c ${shellQuote(mode === 'truncate' ? PG_TRUNCATE : PG_DROP)}`;
      break;
    }

    case 'mysql': {
      const mysqlBase = `${MYSQL_NO_LOGIN_FILE_SHELL} ${mysqlClient('mysql')} ${MYSQL_NO_DEFAULTS} --protocol=TCP`;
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
