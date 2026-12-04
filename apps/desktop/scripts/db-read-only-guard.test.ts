import assert from 'node:assert/strict';
import { test } from 'node:test';
import { shouldBlockReadOnlySql } from '../electron/db-explorer/read-only-guard';

const cases: Array<[sql: string, blocked: boolean]> = [
  ['SELECT * FROM users', false],
  ['  select id from t where note = \'insert into x\'', false],
  ['WITH x AS (SELECT 1) SELECT * FROM x', false],
  ['SHOW TABLES', false],
  ['EXPLAIN SELECT 1', false],
  ['SELECT "into" FROM t', false],
  // Postgres: SELECT INTO creates a table
  ['SELECT * INTO new_tbl FROM t', true],
  ['select a, b into temp copy from t', true],
  // MySQL: writes files on the server
  ["SELECT * FROM t INTO OUTFILE '/tmp/x.csv'", true],
  ["SELECT secret FROM t INTO DUMPFILE '/tmp/x'", true],
  ['SELECT 1 INTO @v', true],
  ['DELETE FROM t', true],
  ['SELECT 1; DROP TABLE t', true],
  ["SELECT nextval('seq')", true],
  ['VALUES (1)', true],
  ['', true],
  ['SELECT 1;', false],
  ['SELECT 1 ; \n', false],
  ['SELECT start, release FROM events', false],
  ["SELECT 'it''s', \"col\" FROM t -- trailing note", false],
  ['SELECT $$a b$$, 1', false],
  // Conservative: a `;` that only PostgreSQL reads as quoted still counts.
  ['SELECT $$a;b$$, 1', true],
  ["SELECT * FROM t WHERE name LIKE 'a\\_%'", false],
  // Review #10: `--` inside a string hid the rest from the old filter.
  ["SELECT '--'; COMMIT; BEGIN READ WRITE; DROP TABLE users", true],
  ["SELECT '--'; COMMIT", true],
  // PostgreSQL reads 'a\' as a whole string, MySQL as an escaped quote: either reading must pass.
  ["SELECT 'a\\'; DROP TABLE t; -- '", true],
  ["SELECT 'a\\' -- '\n; DROP TABLE t", true],
  // MySQL: `--1` is not a comment, so this writes a file.
  ["SELECT 1 --1 INTO OUTFILE '/tmp/x'", true],
  // MySQL runs the body of executable comments.
  ["SELECT 1 /*!50000 INTO OUTFILE '/tmp/x' */", true],
  ["SELECT 1 /*M! INTO DUMPFILE '/tmp/x' */", true],
  // MySQL: # is a comment, PostgreSQL: an operator.
  ['SELECT 1 # x\n; DROP TABLE t', true],
  // PostgreSQL nests block comments.
  ["SELECT 1 /* /* */ ' */ ; DROP TABLE t; --'", true],
  ['SELECT $a$; DROP TABLE t', true],
  ["SELECT LOAD_FILE('/etc/passwd')", true],
  ["SELECT set_config('default_transaction_read_only', 'off', false)", true],
  ["SELECT \"set_config\"('transaction_read_only', 'off', true)", true],
  ["SELECT lo_export(1234, '/tmp/x')", true],
  ['SELECT pg_terminate_backend(42)', true],
  ['SET GLOBAL read_only = 0', true],
  ['LOCK TABLES t WRITE', true],
  ["SELECT 1 INTO OUTFILE/**/'/tmp/x'", true],
];

test('read-only guard', () => {
  for (const [sql, blocked] of cases) {
    assert.equal(shouldBlockReadOnlySql(sql), blocked, sql);
  }
});

test('DB error logging keeps codes and drops the message that can quote user data', async () => {
  const { dbErrorCodes } = await import('../electron/logger');
  const error = Object.assign(new Error("Incorrect integer value: 'actual-secret' for column 'n'"), {
    code: 'ER_TRUNCATED_WRONG_VALUE_FOR_FIELD', errno: 1366, sqlState: 'HY000', sql: "INSERT ... 'actual-secret'",
  });
  const meta = dbErrorCodes(error);
  assert.deepEqual(meta, { name: 'Error', code: 'ER_TRUNCATED_WRONG_VALUE_FOR_FIELD', errno: '1366', sqlState: 'HY000' });
  assert.ok(!JSON.stringify(meta).includes('actual-secret'));
});

test('read-only profile: main refuses the raw database shell, whatever the renderer sends', async () => {
  const { buildShellLaunch } = await import('../electron/ipc/database-explorer/connections');
  for (const type of ['postgres', 'mysql', 'redis', 'sqlite', 'mongodb'] as const) {
    const launch = buildShellLaunch({
      id: 'c1',
      name: 'prod',
      type,
      host: '127.0.0.1',
      port: 5432,
      database: 'app',
      username: 'admin',
      file_path: '/tmp/x.db',
      connection_mode: 'direct',
      read_only: 1,
    } as unknown as Parameters<typeof buildShellLaunch>[0]);
    assert.equal(launch.shell, null, type);
    assert.equal(launch.reason, 'read-only', type);
  }
});
