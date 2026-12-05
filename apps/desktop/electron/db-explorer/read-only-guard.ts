export const READ_ONLY_ERROR =
  'This connection is read-only. Disable read-only to run write operations.';

const MUTATING_SQL_PATTERN =
  /\b(INSERT|UPDATE|DELETE|UPSERT|REPLACE|MERGE|CREATE|ALTER|DROP|TRUNCATE|RENAME|GRANT|REVOKE|VACUUM|ANALYZE|REINDEX|CLUSTER|COMMENT|COPY|LOAD|CALL|EXECUTE|DO|REFRESH|LOCK|SET|RESET|INTO|OUTFILE|DUMPFILE)\b/i;
// Functions that write, read server files or change server state even inside a read-only transaction.
const MUTATING_SQL_FUNCTION_PATTERN =
  /\b(nextval|setval|set_config|load_file|lo_import|lo_export|lo_unlink|lo_put|lo_from_bytea|dblink_exec|pg_terminate_backend|pg_cancel_backend|pg_reload_conf|pg_rotate_logfile|pg_switch_wal|pg_promote|pg_file_write|pg_logical_emit_message)\s*\(/i;
// A quoted name used as a function ("set_config"(...)) would slip past the list above.
const QUOTED_FUNCTION_CALL_PATTERN = /(""|``)\s*\(/;
const READ_ONLY_SQL_PREFIX_PATTERN = /^(SELECT|WITH|SHOW|DESCRIBE|DESC|EXPLAIN)\b/i;

type SqlDialect = 'mysql' | 'postgres';

const isIdentifierChar = (char: string | undefined) => !!char && /[A-Za-z0-9_$]/.test(char);

/**
 * The SQL as `dialect` reads it, with string literals and quoted identifiers emptied and comments
 * blanked. MySQL and PostgreSQL disagree on backslashes, `--`, `#`, `"` and comment nesting, so a
 * caller checks both readings: text one of them hides is visible in the other.
 */
function sqlCode(sql: string, dialect: SqlDialect): string {
  const mysql = dialect === 'mysql';
  let code = '';
  let i = 0;
  const skipQuoted = (quote: string, backslashEscapes: boolean) => {
    for (i++; i < sql.length; i++) {
      if (backslashEscapes && sql[i] === '\\') i++;
      else if (sql[i] === quote) {
        if (sql[i + 1] !== quote) break;
        i++;
      }
    }
    i++;
  };
  const skipLine = () => {
    const end = sql.indexOf('\n', i);
    i = end === -1 ? sql.length : end;
  };

  while (i < sql.length) {
    const char = sql[i];
    const next = sql[i + 1];
    if (char === '-' && next === '-' && (!mysql || i + 2 >= sql.length || sql.charCodeAt(i + 2) <= 32)) {
      skipLine();
      code += ' ';
    } else if (char === '#' && mysql) {
      skipLine();
      code += ' ';
    } else if (char === '/' && next === '*') {
      const executable = mysql && /^\/\*M?!/.test(sql.slice(i, i + 4));
      if (executable) {
        // MySQL/MariaDB run the body of /*! ... */ and /*M! ... */: keep it as code.
        i += sql[i + 2] === 'M' ? 4 : 3;
        while (/[0-9]/.test(sql[i] ?? '')) i++;
      } else {
        let depth = 0;
        do {
          if (sql.startsWith('/*', i)) {
            depth = mysql ? 1 : depth + 1;
            i += 2;
          } else if (sql.startsWith('*/', i)) {
            depth--;
            i += 2;
          } else i++;
        } while (depth > 0 && i < sql.length);
      }
      code += ' ';
    } else if (char === "'") {
      const escapeString = mysql || (/[eE]/.test(sql[i - 1] ?? '') && !isIdentifierChar(sql[i - 2]));
      skipQuoted("'", escapeString);
      code += "''";
    } else if (char === '"') {
      skipQuoted('"', mysql);
      code += '""';
    } else if (char === '`' && mysql) {
      skipQuoted('`', false);
      code += '``';
    } else if (char === '$' && !mysql && !isIdentifierChar(sql[i - 1])) {
      const tag = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i))?.[0];
      if (tag) {
        const end = sql.indexOf(tag, i + tag.length);
        i = end === -1 ? sql.length : end + tag.length;
        code += "''";
      } else {
        code += char;
        i++;
      }
    } else {
      code += char;
      i++;
    }
  }
  return code;
}

function blockedAs(sql: string, dialect: SqlDialect): boolean {
  const code = sqlCode(sql, dialect).replace(/[\s;]+$/, '').trim();
  if (!code) return true;
  // One statement only: a second one could end the read-only transaction (COMMIT; ...).
  if (code.includes(';')) return true;
  if (MUTATING_SQL_PATTERN.test(code)) return true;
  if (MUTATING_SQL_FUNCTION_PATTERN.test(code)) return true;
  if (QUOTED_FUNCTION_CALL_PATTERN.test(code)) return true;
  return !READ_ONLY_SQL_PREFIX_PATTERN.test(code);
}

/**
 * Defense in depth for read-only connections; the database enforces read-only itself (read-only
 * transaction, single statement). Errs on the side of blocking.
 */
export function shouldBlockReadOnlySql(sql: string): boolean {
  return blockedAs(sql, 'mysql') || blockedAs(sql, 'postgres');
}

export function mongoPipelineWrites(pipeline: Array<Record<string, unknown>>, depth = 0): boolean {
  // Unparseable nesting depth counts as a write: refuse rather than guess.
  if (!Array.isArray(pipeline) || depth > 16) return true;
  const isObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);
  const nested = (value: unknown) =>
    Array.isArray(value) && mongoPipelineWrites(value as Array<Record<string, unknown>>, depth + 1);
  // Every key, not just the first: the IPC payload is not trusted to be well-formed.
  return pipeline.some(
    (stage) =>
      isObject(stage) &&
      Object.entries(stage).some(([key, value]) => {
        if (key === '$out' || key === '$merge') return true;
        // Sub-pipelines: $lookup.pipeline, $unionWith.pipeline, $facet.<name>.
        if ((key === '$lookup' || key === '$unionWith') && isObject(value)) return nested(value.pipeline);
        if (key === '$facet' && isObject(value)) return Object.values(value).some(nested);
        return false;
      })
  );
}

export function readOnlyFailure() {
  return { success: false, error: READ_ONLY_ERROR, reason: 'read-only' as const };
}
