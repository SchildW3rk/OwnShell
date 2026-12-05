import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { gzipSync } from 'node:zlib';
import type { DBConnectionConfig } from '@ownshell/core';
import {
  buildDumpCommand,
  buildEnvVars,
  buildLocalDumpCommand,
  buildLocalRestoreCommand,
  buildRestoreCommand,
  mongoConfigFile,
  mongoToolUri,
  MYSQL_NO_LOGIN_FILE_SHELL,
  mysqlClient,
  pgDatabaseArg,
  stdinSecret,
  type DumpConfig,
} from '../electron/db-explorer/dump/command-builders';
import { withSrvTxtAuthSource } from '../electron/db-explorer/dump/local-runner';
import { assertSafeSqlDump, SQLFilterTransform, sqlRestoreError, type DumpDialect } from '../electron/db-explorer/dump/sql-filter';
import { applySqliteScript, SqlImportError, type SqliteHandle } from '../electron/db-explorer/dump/sqlite-runner';
import { buildClearCommand, mysqlClearList, PG_DROP, PG_TRUNCATE } from '../electron/db-explorer/dump/clear-command-builder';
import { clearError } from '../electron/db-explorer/dump/clear-database';
import { hasInnerGzip } from '../electron/db-explorer/dump/format';
import { shellQuote } from '../electron/utils/shell-quote';
import { ClientOutputError, logSafeError } from '../electron/db-explorer/dump/types';

async function filter(
  dialect: DumpDialect,
  sql: string | Buffer,
  chunkSize = 7,
  limits?: { maxLineBytes: number }
): Promise<string> {
  const bytes = Buffer.isBuffer(sql) ? sql : Buffer.from(sql, 'utf8');
  const chunks: Buffer[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) chunks.push(bytes.subarray(i, i + chunkSize));
  const out: Buffer[] = [];
  for await (const chunk of Readable.from(chunks).pipe(new SQLFilterTransform(dialect, limits))) out.push(chunk);
  return Buffer.concat(out).toString('latin1');
}

/** Raw bytes as they would sit in a latin1 dump file. */
const latin1 = (text: string) => Buffer.from(text, 'latin1');

async function assertRejected(
  dialect: DumpDialect,
  sql: string | Buffer,
  line?: number,
  key = 'db.importClientCommandRejected'
) {
  await assert.rejects(filter(dialect, sql), (error: unknown) => {
    assert.ok(error instanceof SqlImportError, String(error));
    assert.equal(error.i18nKey, key, sql);
    if (line !== undefined) assert.equal(error.i18nParams.line, line, sql);
    return true;
  });
}

// Shaped like pg_dump 17.6 plain output (restrict key, COPY data, BEGIN ATOMIC, $$ bodies).
const PG_DUMP = [
  '--',
  '-- PostgreSQL database dump',
  '--',
  '',
  '\\restrict 9fKbq2zuc0MPLtNHmBtZ0QeQ8Zl1ftaw',
  '',
  'SET statement_timeout = 0;',
  "SET client_encoding = 'UTF8';",
  'SET standard_conforming_strings = on;',
  "SELECT pg_catalog.set_config('search_path', '', false);",
  'CREATE FUNCTION public.slug(t text) RETURNS text',
  '    LANGUAGE plpgsql',
  '    AS $_$',
  'BEGIN',
  "  RETURN regexp_replace(lower(t), '[^a-z0-9\\\\-]+', '-', 'g'); -- \\! not a command here",
  'END;',
  '$_$;',
  'CREATE FUNCTION public.answer() RETURNS integer',
  '    LANGUAGE sql',
  '    BEGIN ATOMIC',
  ' SELECT CASE WHEN true THEN 42 ELSE 0 END AS answer;',
  'END;',
  'ALTER FUNCTION public.answer() OWNER TO postgres;',
  'CREATE TABLE public.users (',
  '    id integer NOT NULL,',
  "    email text CHECK ((email ~ '^[^@]+@[^@]+\\.[a-z]+$'::text)),",
  '    bio text,',
  "    tags text[] DEFAULT '{}'::text[]",
  ');',
  '/* block /* nested */ comment with \\o and COPY */',
  'COMMENT ON TABLE public.users IS \'Users, see C:\\temp; COPY x FROM PROGRAM \'\'id\'\'\';',
  'COPY public.users (id, email, bio, tags) FROM stdin;',
  '1\ta@b.c\t\\N\t{}',
  '2\tc@d.e\tline\\nbreak \\\\ back\\tslash\t{x}',
  '\\! data, not a command',
  '\\.',
  '',
  'SELECT pg_catalog.setval(\'public.users_id_seq\', 2, true);',
  '\\unrestrict 9fKbq2zuc0MPLtNHmBtZ0QeQ8Zl1ftaw',
  '',
].join('\n');

/** Sent before a statement that spans lines or holds non-ASCII text: psql scans it in this encoding. */
const ENC_PIN = "SET client_encoding = 'UTF8';";

test('a pg_dump plain dump passes unchanged, apart from stripped lines (left empty, so line numbers stay) and encoding pins', async () => {
  const expected = PG_DUMP.replace(/^(\\restrict|\\unrestrict|ALTER FUNCTION).*$/gm, '').replace(
    /^CREATE (FUNCTION|TABLE)/gm,
    `${ENC_PIN}\n$&`
  );
  for (const size of [1, 7, 4096]) assert.equal(await filter('postgres', PG_DUMP, size), expected);

  // Owner changes for any object and pg_dump 17's transaction_timeout go; look-alikes stay.
  const owners = [
    'ALTER SCHEMA public OWNER TO pg_database_owner;',
    'ALTER VIEW public.v OWNER TO "Some Role";',
    'ALTER MATERIALIZED VIEW public.m OWNER TO app_owner;',
    'SET transaction_timeout = 0;',
  ].join('\n');
  assert.equal(await filter('postgres', `${owners}\nSELECT 1;\n`), '\n\n\n\nSELECT 1;\n');
  const kept = "ALTER TABLE t ADD COLUMN note text DEFAULT 'OWNER TO x';\nSET transaction_timeout = 5;\n";
  assert.equal(await filter('postgres', kept), kept);
});

test('PostgreSQL dumps with psql meta-commands are rejected on the line that holds them', async () => {
  const attacks = [
    '\\! touch /tmp/x',
    "\\copy users to program 'touch /tmp/x'",
    "COPY users TO PROGRAM 'touch /tmp/x';",
    "COPY (SELECT 1) TO PROGRAM 'id';",
    "COPY users FROM '/etc/passwd';",
    'SELECT 1; \\! id',
    'SELECT 1 \\g |id',
    '\\o /tmp/out',
    '\\w /tmp/out',
    '\\i /etc/passwd',
    '\\include /tmp/x.sql',
    '\\setenv PAGER id',
    '\\set x `id`',
    '\\lo_export 1 /tmp/x',
    '  \\! indented',
    'SELECT 1 :LAST_ERROR_MESSAGE;',
    // pg 16 reads `1$a$` as a number and a dollar quote, older psql as one token.
    "SELECT 1$a$ ' $a$ ;",
    'SELECT 1end;',
    'SELECT 0x1F;',
    'COPY users FROM stdin WITH (FORMAT csv);',
    'COPY users FROM stdin; SELECT 1;',
    'SELECT 1; COPY users FROM stdin;',
    'SELECT 1\0;',
    // psql ends a -- comment at CR too and scans on.
    'SELECT 1; -- note\r\\! id',
    '-- note\r\\o /tmp/out',
    // \v is whitespace only for psql 16+; other control characters are no whitespace at all.
    'SELECT\v1;',
    'SELECT\x1c1;',
    // :'name' / :"name" interpolate psql variables.
    "SELECT :'DBNAME';",
    'SELECT :"DBNAME";',
  ];
  for (const attack of attacks) await assertRejected('postgres', `SET x = 1;\n${attack}\n`, 2);

  // A COPY inside a statement psql has not ended (CREATE FUNCTION ... BEGIN, an open parenthesis,
  // a string) is no COPY for psql either: the lines after it stay SQL and are checked as such.
  await assertRejected('postgres', 'CREATE FUNCTION begin() RETURNS int LANGUAGE sql AS \'select 1\';\nCOPY t FROM stdin;\n\\! id\n\\.\nEND;\n', 3);
  await assertRejected('postgres', 'SELECT (1;\nCOPY t FROM stdin;\n\\! id\n', 3);
  await assertRejected('postgres', "SELECT '\nCOPY t FROM stdin;\n';\n\\! id\n", 4);
});

test('PostgreSQL: `copy` is a plain word except at the start of a statement', async () => {
  const sql = [
    'CREATE TABLE public.docs (',
    '    id integer,',
    '    copy text',
    ');',
    'INSERT INTO public.docs (id, copy) VALUES (1, \'x\');',
    'SELECT copy FROM public.docs; SELECT 1 AS copy;',
    '',
  ].join('\n');
  assert.equal(await filter('postgres', sql), `${ENC_PIN}\n${sql}`);
});

test('PostgreSQL literals are never rewritten; a backslash right before a quote is refused in every mode', async () => {
  // Same reading with standard_conforming_strings on or off and in every client encoding.
  const sql = "INSERT INTO t VALUES ('C:\\temp', 'it''s', E'\\n', E'\\\\x', B'01', U&'d\\0061', N'x');\n";
  assert.equal(await filter('postgres', sql), sql);
  // Data in COPY and in dollar quotes stays untouched.
  const copy = "COPY t (a) FROM stdin;\nC:\\\\\n\\.\nSELECT $$C:\\'$$;\n";
  assert.equal(await filter('postgres', copy), copy);

  const ambiguous = [
    // Ends the string only when standard_conforming_strings is on.
    "SELECT 'a\\' ; \\! id ' ;",
    "SELECT 'C:\\';",
    "SELECT 'C:\\\\';",
    "SELECT 'a\\''b';",
    "SELECT N'a\\' ; \\! id ' ;",
    "SELECT E'\\\\'' ;",
    "SELECT E'a\\\\' ;",
  ];
  for (const literal of ambiguous) {
    await assertRejected('postgres', `SET x = 1;\n${literal}\n`, 2, 'db.importBackslashQuote');
  }
  // Also when the literal started on an earlier line.
  await assertRejected('postgres', "SELECT 'a\nb\\' ; \\! id ';\n", 2, 'db.importBackslashQuote');
  // A dump that turns standard_conforming_strings off is fine: no literal it may hold is read differently.
  const legacy = "SET standard_conforming_strings = off;\nINSERT INTO t VALUES ('C:\\\\temp');\n";
  assert.equal(await filter('postgres', legacy), legacy);
});

test('PostgreSQL: a plain literal ending in a backslash passes when the dump declared standard_conforming_strings = on', async () => {
  const PIN = `${ENC_PIN} SET standard_conforming_strings = on;`;
  const head = "SET client_encoding = 'UTF8';\nSET standard_conforming_strings = on;\nSELECT pg_catalog.set_config('search_path', '', false);\n";
  // As pg_dump 17 writes a COMMENT ending in a backslash; the data is unchanged, the setting is
  // repeated on its own line right before, so psql scans the line with it on.
  const comment = "COMMENT ON TABLE public.t IS 'C:\\temp\\';\n";
  assert.equal(await filter('postgres', head + comment), `${head}${PIN}\n${comment}`);
  const values = "INSERT INTO public.t VALUES (1, 'a\\', 'b\\\\', 'it''s\\''s');\n";
  assert.equal(await filter('postgres', head + values), `${head}${PIN}\n${values}`);
  // A literal that started on the statement's first line may go on over more lines.
  const multi = "COMMENT ON COLUMN public.t.c IS 'line 1\nline 2\\';\nSELECT 1;\n";
  assert.equal(await filter('postgres', head + multi), `${head}${PIN}\n${multi}`);
  // Read with the setting on, `\` is data and the quote ends the literal: what follows is code.
  await assertRejected('postgres', `${head}SELECT 'a\\' ; \\! id ' ;\n`, 4);

  const refused = [
    // No declaration: the server default decides.
    "SET x = 1;\nSELECT 'C:\\';\n",
    // E'' literals depend on the client encoding.
    `${head}SELECT E'\\\\'' ;\n`,
    // Turned off (or reset) again, or mentioned anywhere else.
    `${head}SET standard_conforming_strings = off;\nSELECT 'C:\\';\n`,
    `${head}RESET ALL;\nSELECT 'C:\\';\n`,
    `${head}SET standard_conforming_strings = on; SELECT 'C:\\';\n`,
    // psql scans the next line after the first statement ran, which may have changed the setting.
    `${head}SELECT set_config('standard_conforming_strings', 'off', false); SELECT 'a\nb\\' ; \\! id ';\n`,
    `${head}SELECT 1 +\n'a\\';\n`,
  ];
  for (const sql of refused) await assertRejected('postgres', sql, undefined, 'db.importBackslashQuote');
});

test('PostgreSQL: psql scans non-ASCII lines in the declared server encoding; client-only encodings are refused', async () => {
  // psql in SJIS/BIG5/GBK/... reads 0x81 and the quote as one character: the quote vanishes and \echo runs.
  const payload = "SELECT 1 AS \x81' \\echo PWNED ';";
  for (const declare of [
    "SET client_encoding = 'SJIS';",
    "SET client_encoding = 'BIG5';",
    "SET client_encoding = 'GBK';",
    "SET client_encoding = 'GB18030';",
    "SET client_encoding = 'UHC';",
    "SET client_encoding = 'JOHAB';",
    "SET client_encoding = 'SHIFT_JIS_2004';",
    "set client_encoding to 'win932';",
    'SET SESSION client_encoding = mskanji;',
    "SET NAMES 'big5';",
    'SET client_encoding = DEFAULT;',
  ]) {
    await assertRejected('postgres', latin1(`SET x = 1;\n${declare}\n${payload}\n`), 2, 'db.importClientEncoding');
  }

  // A change the filter cannot see (dynamic SQL) is overridden: the pin runs right before the line.
  const dynamic = `SELECT set_config('client_encoding', 'SJIS', false);\n${payload}\n`;
  assert.equal(await filter('postgres', latin1(dynamic)), dynamic.replace('SELECT 1', `${ENC_PIN}\nSELECT 1`));
  // The pin repeats the server encoding the dump declared (pg_dump of a LATIN1 database).
  const latin = "SET client_encoding = 'LATIN1';\nINSERT INTO t VALUES ('caf\xe9');\n";
  assert.equal(await filter('postgres', latin1(latin)), latin.replace('INSERT', "SET client_encoding = 'LATIN1';\nINSERT"));
  // A statement that goes on to later lines is pinned on its first line; COPY data and ASCII-only
  // one-line statements are left alone.
  const utf8 = [
    "SET client_encoding = 'UTF8';",
    'CREATE TABLE t (',
    '    "näme" text',
    ');',
    'COPY t FROM stdin;',
    'Grüße',
    '\\.',
    "COMMENT ON TABLE t IS 'Grüße';",
    'SELECT 1;',
    '',
  ].join('\n');
  const pinned = utf8.replace('CREATE', `${ENC_PIN}\nCREATE`).replace('COMMENT', `${ENC_PIN}\nCOMMENT`);
  assert.equal(Buffer.from(await filter('postgres', utf8, 3), 'latin1').toString('utf8'), pinned);

  // psql scans the rest of a line, and the lines after it, in the encoding a statement that ended
  // there may have set: no pin can go in between.
  const midLine = `SELECT set_config('client_encoding', 'SJIS', false); SELECT 1 AS\n \x81' \\echo PWNED ';\n`;
  await assertRejected('postgres', latin1(midLine), 2, 'db.importEncodingLine');
});

test('SQL errors from psql or mysql reach the user with a hint; the log message carries no row data', () => {
  // psql 17 reading stdin with ON_ERROR_STOP=1 (exit code 3).
  const psql = 'ERROR:  duplicate key value violates unique constraint "e_pkey"\nDETAIL:  Key (email)=(alice@example.com) already exists.\n';
  const pgError = sqlRestoreError('postgres', psql, 3);
  assert.ok(pgError instanceof SqlImportError);
  assert.equal(pgError.i18nKey, 'db.importSqlErrorPostgres');
  assert.deepEqual(pgError.i18nParams, { detail: psql.trim() });
  assert.equal(pgError.message, 'Import stopped by an SQL error (psql, exit code 3)');

  const mysql = "ERROR 1062 (23000) at line 7: Duplicate entry 'alice@example.com' for key 'email'\n";
  const myError = sqlRestoreError('mysql', mysql, 1);
  assert.ok(myError instanceof SqlImportError);
  assert.equal(myError.i18nKey, 'db.importSqlError');
  assert.equal(myError.message, 'Import stopped by an SQL error (line 7, 1062 23000, exit code 1)');
  assert.doesNotMatch(pgError.message + myError.message, /alice/);

  // Not an SQL error in the dump (connection, login): the client's text as before.
  const login = 'psql: error: connection to server failed: FATAL:  password authentication failed';
  assert.equal(sqlRestoreError('postgres', login, 2).message, login);
  assert.ok(sqlRestoreError('postgres', login, 2) instanceof ClientOutputError);
  assert.equal(logSafeError(sqlRestoreError('postgres', login, 2)), 'Import failed with exit code 2');
  assert.ok(!(sqlRestoreError('postgres', 'ERROR:  x', 1) instanceof SqlImportError));
  assert.ok(!(sqlRestoreError('mysql', "ERROR 1045 (28000): Access denied for user 'x'", 1) instanceof SqlImportError));
});

const MYSQL_DUMP = [
  '/*M!999999\\- enable the sandbox mode */ ',
  '-- MariaDB dump 10.19  Distrib 10.11.8-MariaDB',
  '/*!40101 SET @OLD_CHARACTER_SET_CLIENT=@@CHARACTER_SET_CLIENT */;',
  '/*!40101 SET NAMES utf8mb4 */;',
  "/*!40101 SET @OLD_SQL_MODE=@@SQL_MODE, SQL_MODE='NO_AUTO_VALUE_ON_ZERO' */;",
  '/*M!100616 SET @OLD_NOTE_VERBOSITY=@@NOTE_VERBOSITY, NOTE_VERBOSITY=0 */;',
  'USE `shop`;',
  'DROP TABLE IF EXISTS `notes`;',
  'CREATE TABLE `notes` (',
  '  `id` int(11) NOT NULL,',
  '  `source` varchar(255) DEFAULT NULL,',
  '  `body` text',
  ') ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;',
  'LOCK TABLES `notes` WRITE;',
  "INSERT INTO `notes` VALUES (1,'O\\'Brien','C:\\\\temp\\r\\n\\\"quoted\\\" \\0 \\Z'),(2,'a;b','multi",
  'system touch /tmp/inside-a-string',
  "\\! still inside the string'),(3,NULL,'-- not a comment # either');",
  'UNLOCK TABLES;',
  'DELIMITER ;;',
  "/*!50003 SET @saved_sql_mode       = @@sql_mode */ ;;",
  "/*!50003 SET sql_mode              = 'STRICT_TRANS_TABLES,NO_ENGINE_SUBSTITUTION' */ ;;",
  '/*!50003 CREATE*/ /*!50017 DEFINER=`root`@`localhost`*/ /*!50003 TRIGGER `t` BEFORE INSERT ON `notes` FOR EACH ROW BEGIN',
  "  SET NEW.body = CONCAT(NEW.body, ';'); -- keep",
  'END */;;',
  '/*!50003 SET sql_mode              = @saved_sql_mode */ ;;',
  'DELIMITER ;',
  '/*!40101 SET SQL_MODE=@OLD_SQL_MODE */;',
].join('\n');

test('a mysqldump/mariadb-dump file passes unchanged after a sql_mode reset', async () => {
  const out = await filter('mysql', MYSQL_DUMP);
  const [prelude, ...rest] = out.split('\n');
  assert.match(prelude, /^SET SESSION sql_mode = .*NO_BACKSLASH_ESCAPES.*ANSI_QUOTES.*;$/);
  assert.equal(rest.join('\n'), MYSQL_DUMP);
});

test('MySQL/MariaDB dumps with client commands are rejected', async () => {
  const attacks = [
    '\\! touch /tmp/x',
    'system touch /tmp/x',
    'SYSTEM touch /tmp/x;',
    '  system touch /tmp/x',
    'system\r',
    'SELECT 1; \\! id',
    "SELECT 'a' \\! id",
    'source /tmp/evil.sql',
    '\\. /tmp/evil.sql',
    'tee /tmp/out',
    '\\T /tmp/out',
    'pager id',
    '\\P id',
    'connect db evil.example',
    '\\r db evil.example',
    'charset gbk',
    'DELIMITER x',
    'SELECT 1 AS\ndelimiter //',
    "SET sql_mode='NO_BACKSLASH_ESCAPES';",
    "SET SESSION sql_mode = CONCAT('NO_BACKSLASH', '_ESCAPES');",
    "/*!40101 SET SQL_MODE='ANSI' */;",
    "SET @saved_sql_mode = 'NO_BACKSLASH_ESCAPES';",
    "PREPARE s FROM 'SET sql_mode=1';",
    "EXECUTE IMMEDIATE 'SELECT 1';",
    "/*M! ' */ SELECT 1;",
    '/*!50003 SELECT 1 /* x */ */;',
    'SELECT 1\0;',
    // The clients act on `delimiter ` anywhere outside strings, also inside a word.
    'SELECT 1 AS xdelimiter //',
    // A user variable named in quotes is still a name.
    "SET @'saved_sql_mode' = 'NO_BACKSLASH_ESCAPES';",
    "SET @`saved_sql_mode` = 'ANSI';",
    `SET @x = '${'a'.repeat(70000)}', sql_mode = 'ANSI';`,
    // LOAD DATA/XML LOCAL makes the client send a file; comments read as spaces.
    "LOAD DATA LOCAL INFILE '/etc/passwd' INTO TABLE t;",
    "load xml local infile '/etc/passwd' into table t;",
    "/*!50000 LOAD DATA LOCAL INFILE '/etc/passwd' INTO TABLE t */;",
    "LOAD/**/DATA LOCAL INFILE '/etc/passwd' INTO TABLE t;",
    "LOAD#x\nDATA LOCAL INFILE '/etc/passwd' INTO TABLE t;",
    "PREPARE/**/s FROM 'SET sql_mode=1';",
  ];
  for (const attack of attacks) await assertRejected('mysql', `SELECT 0;\n${attack}\n`);
  await assertRejected('mysql', 'SELECT 1;\n\\! touch /tmp/x\n', 2);

  // Command names are compared with latin1 collation weights (ß = s, ý = y, È = e, Ð = d).
  const folded = [
    '\xdfystem touch /tmp/x',
    's\xfdstem touch /tmp/x',
    'SOURC\xc8 /tmp/evil.sql',
    'SELECT 1 AS x\n\xd0ELIMITER //',
    // Only space and tab end the command word; the delimiter argument must be exact.
    'delimiter\xa0;;',
    'delimiter ;;\xa0',
    '\xa0system touch /tmp/x',
    // Whether --\xa0 starts a comment depends on the client charset.
    "SELECT 1 --\xa0 '",
  ];
  for (const attack of folded) await assertRejected('mysql', latin1(`SELECT 0;\n${attack}\n`));
  // The client skips a BOM on its first line; the filter drops it, so this is `system`.
  await assertRejected('mysql', latin1('\xef\xbb\xbfsystem touch /tmp/x\n'), 1);
});

test('MySQL: a column named sql_mode is no sql_mode change; SET forms and statement tricks still are', async () => {
  // As mysqldump 8.4 writes a table with such a column (also with --complete-insert).
  const table = [
    'DROP TABLE IF EXISTS `settings`;',
    'CREATE TABLE `settings` (',
    '  `id` int NOT NULL,',
    '  `sql_mode` varchar(255) DEFAULT NULL,',
    '  PRIMARY KEY (`id`)',
    ') ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;',
    "INSERT INTO `settings` VALUES (1,'ANSI_QUOTES'),(2,NULL);",
    "INSERT INTO `settings` (`id`, `sql_mode`) VALUES (3,'NO_BACKSLASH_ESCAPES');",
    "REPLACE INTO settings (id, sql_mode) VALUES (4, 'x');",
    'ALTER TABLE `settings` ADD COLUMN `old_sql_mode` text;',
    '',
  ].join('\n');
  assert.equal((await filter('mysql', table)).split('\n').slice(1).join('\n'), table);

  const attacks = [
    'SET `sql_mode` = \'ANSI_QUOTES\';',
    'SET @@SESSION.sql_mode = \'ANSI_QUOTES\';',
    'SET LOCAL sql_mode = \'ANSI_QUOTES\';',
    "/*!99999 INSERT */ SET sql_mode='ANSI_QUOTES';",
    "/*!40101 INSERT INTO t VALUES (1) */; SET sql_mode='ANSI';",
    // With another delimiter, the server runs a second statement after a `;`.
    "DELIMITER ;;\nINSERT INTO t VALUES (1); SET `sql_mode` = 'ANSI_QUOTES';;",
    "UPDATE t SET sql_mode = 'ANSI';",
    "CREATE PROCEDURE p() SET sql_mode = 'ANSI_QUOTES';",
  ];
  for (const attack of attacks) await assertRejected('mysql', `SELECT 0;\n${attack}\n`);
});

test('MySQL rows that mention sql_mode or start with a BOM import unchanged', async () => {
  const rows = "INSERT INTO `t` VALUES (1,'SET sql_mode=NO_BACKSLASH_ESCAPES; sql_mode docs'),(2,\"@@sql_mode\"),(3,'LOAD DATA LOCAL');\n";
  assert.equal((await filter('mysql', rows)).split('\n').slice(1).join('\n'), rows);
  const bom = await filter('mysql', latin1('\xef\xbb\xbfSELECT 1;\n'));
  assert.equal(bom.split('\n').slice(1).join('\n'), 'SELECT 1;\n');
  // A long statement without sql_mode is fine; only its head is kept for the checks.
  const long = `INSERT INTO t VALUES ('${'x'.repeat(200000)}');\nSELECT 2;\n`;
  assert.equal((await filter('mysql', long, 65536)).split('\n').slice(1).join('\n'), long);
});

test('a line longer than the limit is rejected with its own message, also when it spans chunks', async () => {
  for (const dialect of ['postgres', 'mysql'] as const) {
    for (const sql of [`SELECT '${'x'.repeat(300)}';\n`, `SELECT 1;\n-- ${'x'.repeat(300)}`]) {
      await assert.rejects(filter(dialect, sql, 7, { maxLineBytes: 100 }), (error: unknown) => {
        assert.ok(error instanceof SqlImportError, String(error));
        assert.equal(error.i18nKey, 'db.importLineTooLong');
        assert.deepEqual(error.i18nParams, { line: sql.startsWith('SELECT 1') ? 2 : 1, mb: 0 });
        return true;
      });
    }
    assert.equal(await filter(dialect, `SELECT '${'x'.repeat(80)}';\n`, 7, { maxLineBytes: 100 }).then(() => 'ok'), 'ok');
  }
});

test('assertSafeSqlDump checks gzipped dumps before anything runs', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ownshell-dump-filter-'));
  try {
    const bad = path.join(dir, 'bad.sql.gz');
    fs.writeFileSync(bad, gzipSync(Buffer.from('SELECT 1;\n\\! touch /tmp/x\n')));
    await assert.rejects(assertSafeSqlDump(bad, true, 'postgres'), SqlImportError);
    const good = path.join(dir, 'good.sql');
    fs.writeFileSync(good, PG_DUMP);
    await assertSafeSqlDump(good, false, 'postgres');
    // Bytes that are not UTF-8 pass through unchanged.
    const latin1 = Buffer.from("INSERT INTO t VALUES ('caf\xe9');\n", 'latin1');
    assert.deepEqual(Buffer.from(await filter('mysql', latin1), 'latin1').subarray(-latin1.length), latin1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('SQLite import checks the text it executes: a BOM or U+00A0 cannot hide ATTACH', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ownshell-sqlite-bom-'));
  try {
    const other = path.join(dir, 'other.db');
    const db = new DatabaseSync(':memory:');
    db.exec('CREATE TABLE t (x)');
    const handle = db as unknown as SqliteHandle;
    assert.throws(() => applySqliteScript(handle, `\uFEFFATTACH DATABASE '${other}' AS o;`), /ATTACH/);
    assert.throws(() => applySqliteScript(handle, `INSERT INTO t VALUES (1);\n\u00A0ATTACH DATABASE '${other}' AS o;`));
    assert.throws(() => applySqliteScript(handle, `\uFEFF  attach '${other}' AS o;`), /ATTACH/);
    // SQLite reads a BOM as whitespace wherever a token starts, not only at the beginning.
    assert.throws(() => applySqliteScript(handle, `INSERT INTO t VALUES (1);\uFEFFATTACH DATABASE '${other}' AS o;`), /ATTACH/);
    assert.throws(() => applySqliteScript(handle, `INSERT INTO t VALUES (1);\n\uFEFF\uFEFFattach '${other}' AS o;`), /ATTACH/);
    assert.throws(() => applySqliteScript(handle, `SELECT 1 /* x */\uFEFF;\uFEFFDETACH o;`), /DETACH/);
    // sqlite3 .dump of an FTS table (3.54); refused on purpose, with its own message.
    const fts = [
      '/* WARNING: Script requires that SQLITE_DBCONFIG_DEFENSIVE be disabled */',
      'PRAGMA foreign_keys=OFF;',
      'BEGIN TRANSACTION;',
      "INSERT INTO t VALUES(1);",
      'PRAGMA writable_schema=ON;',
      "INSERT INTO sqlite_schema(type,name,tbl_name,rootpage,sql)VALUES('table','docs','docs',0,'CREATE VIRTUAL TABLE docs USING fts5(body)');",
      'PRAGMA writable_schema=OFF;',
      'COMMIT;',
    ].join('\n');
    assert.throws(
      () => applySqliteScript(handle, fts),
      (error: unknown) => error instanceof SqlImportError && error.i18nKey === 'db.importSqliteWritableSchema'
    );
    // EXPLAIN PRAGMA still applies the pragma while SQLite prepares it.
    assert.throws(() => applySqliteScript(handle, 'EXPLAIN PRAGMA writable_schema=ON;'), /EXPLAIN/);
    assert.equal(fs.existsSync(other), false);
    assert.equal(db.prepare('SELECT count(*) AS n FROM t').get()!.n, 0);
    // An ordinary dump saved with a BOM still imports.
    applySqliteScript(handle, '\uFEFFBEGIN TRANSACTION;\nINSERT INTO t VALUES (2);\nCOMMIT;\n');
    assert.equal(db.prepare('SELECT x FROM t').get()!.x, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const mongo = (over: Partial<DumpConfig> = {}): DumpConfig =>
  ({
    id: 'm',
    name: 'm',
    type: 'mongodb',
    host: 'db.internal',
    port: 27017,
    database: 'app',
    username: 'admin',
    password: "p@ss'word $(id)",
    connectionMode: 'ssh',
    ...over,
  }) as DBConnectionConfig & DumpConfig;

test('MongoDB passwords never reach a command line: the URI goes into a private --config file', () => {
  const encoded = encodeURIComponent("p@ss'word $(id)");
  const c = mongo();
  const remote = [buildDumpCommand(c, 27017, {}), buildRestoreCommand(c, 27017, true)];
  const docker = buildRestoreCommand(mongo({ executionMode: 'docker', dockerContainer: 'mongo' }), 27017, false);
  for (const cmd of [...remote, docker]) {
    assert.ok(!cmd.includes(encoded) && !cmd.includes('p@ss'), cmd);
    assert.doesNotMatch(cmd, /--uri/);
  }
  assert.match(docker, /docker exec -i -e OWNSHELL_MONGO_CONFIG /);
  assert.equal(stdinSecret(c, 27017), `uri: "mongodb://admin:${encoded}@db.internal:27017/app?authSource=admin"\n`);

  // The shell writes the config file, the tool reads it, and the file is gone afterwards.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ownshell-fake-mongo-'));
  try {
    for (const tool of ['mongodump', 'mongorestore']) {
      fs.writeFileSync(
        path.join(dir, tool),
        `#!/bin/sh\nprintf '%s|' "$*"; cat "$2"; ls -l "$2" | cut -c1-10; echo "$2" > "${dir}/${tool}.path"; cat\n`,
        { mode: 0o755 }
      );
    }
    const run = (cmd: string, input: string) =>
      execFileSync('/bin/sh', ['-c', cmd], { input, env: { ...process.env, PATH: `${dir}:${process.env.PATH}` } }).toString();
    const out = run(remote[0], stdinSecret(c, 27017)!);
    assert.match(out, /^--config \S+ --archive\|uri: "mongodb:\/\/admin:p%40ss'word%20%24\(id\)@db\.internal:27017\/app\?authSource=admin"\n-rw-------\n$/);
    assert.equal(fs.existsSync(fs.readFileSync(path.join(dir, 'mongodump.path'), 'utf8').trim()), false);
    // Restore: the archive after the secret line reaches mongorestore unchanged.
    const restored = run(buildRestoreCommand(c, 27017, false), `${stdinSecret(c, 27017)}ARCHIVE`);
    assert.ok(restored.endsWith('-rw-------\nARCHIVE'), restored);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  const local = mongo({ connectionMode: 'local', host: 'localhost' });
  assert.deepEqual(buildLocalRestoreCommand(local, undefined, '/tmp/x/mongo.yaml'), {
    env: {},
    command: 'mongorestore',
    args: ['--config', '/tmp/x/mongo.yaml', '--archive'],
  });
  assert.equal(mongoConfigFile(local), `uri: "mongodb://admin:${encoded}@localhost:27017/app?authSource=admin"\n`);
  const localDocker = mongo({ connectionMode: 'local', executionMode: 'docker', dockerContainer: 'mongo' });
  const dumped = buildLocalDumpCommand(localDocker, { compress: true });
  assert.deepEqual(dumped.args.slice(0, 6), ['exec', '-i', '-e', 'OWNSHELL_MONGO_CONFIG', 'mongo', 'sh']);
  assert.ok(!dumped.args.join(' ').includes(encoded));
  assert.equal(buildEnvVars(localDocker).OWNSHELL_MONGO_CONFIG, `uri: "mongodb://admin:${encoded}@127.0.0.1:27017/app?authSource=admin"`);
  // A local tool reads the --config file; the URI does not also go into its environment.
  assert.equal(buildEnvVars(local).OWNSHELL_MONGO_CONFIG, undefined);
  // Without a password nothing is secret and the plain --uri stays.
  assert.deepEqual(buildLocalDumpCommand(mongo({ password: undefined, connectionMode: 'local' }), { compress: false }).args, [
    '--uri',
    'mongodb://db.internal:27017/app',
    '--archive',
  ]);
});

test('mysql restores turn off client commands, LOCAL INFILE and reconnects where the client has them', () => {
  const my = mongo({ type: 'mysql', password: 'x' });
  const lockdown = [
    '--no-defaults',
    '--protocol=TCP',
    '--loose-sandbox',
    '--loose-system-command=0',
    '--local-infile=0',
    '--loose-skip-reconnect',
    '--default-character-set=utf8mb4',
    '--skip-force',
  ];
  assert.ok(buildRestoreCommand(my, 3306, false).includes(`mysql ${lockdown.join(' ')} `));
  // No option file may turn force or load-data-local-dir back on, in a container either.
  const docker = mongo({ type: 'mysql', password: 'x', executionMode: 'docker', dockerContainer: 'db' });
  assert.match(buildRestoreCommand(docker, 3306, false), /'MYSQL_TEST_LOGIN_FILE=\/dev\/null sh -c .*? mysql --no-defaults --protocol=TCP /);
  assert.deepEqual(buildLocalRestoreCommand(docker).args.slice(0, 7), ['exec', '-i', '-e', 'MYSQL_TEST_LOGIN_FILE', '-e', 'MYSQL_PWD', 'db']);
  assert.deepEqual(buildLocalRestoreCommand(docker).args.slice(7, 9), ['sh', '-c']);
  assert.deepEqual(buildLocalRestoreCommand(docker).args.slice(10, 12), ['mysql', '--no-defaults']);
  assert.match(buildClearCommand({ type: 'mysql', port: 3306, mode: 'drop', database: 'app' })!, /MYSQL_TEST_LOGIN_FILE=\/dev\/null sh -c .*? mysql --no-defaults /);
  assert.deepEqual(buildLocalRestoreCommand(my).args.slice(0, lockdown.length), lockdown);
  // Oracle MySQL reads ~/.mylogin.cnf even with --no-defaults; its password would beat MYSQL_PWD.
  assert.deepEqual(buildLocalRestoreCommand(my).env, { MYSQL_TEST_LOGIN_FILE: '/dev/null' });
  assert.match(buildRestoreCommand(my, 3306, false), /MYSQL_TEST_LOGIN_FILE=\/dev\/null sh -c .*? mysql --no-defaults /);
});

test('psql restores stop at the first SQL error and ignore ~/.psqlrc', () => {
  const pg = mongo({ type: 'postgres', password: 'x' });
  assert.deepEqual(buildLocalRestoreCommand(pg).args.slice(-4), ['-X', '-v', 'ON_ERROR_STOP=1', '-q']);
  assert.match(buildRestoreCommand(pg, 5432, false), / -X -v ON_ERROR_STOP=1 -q/);
});

test('SSH restores send only filtered SQL, gzipped again when the file was gzipped', async () => {
  const { importViaSSH } = await import('../electron/db-explorer/dump/ssh-runner');
  const { sshSessionManager } = await import('../electron/ssh/session-manager');
  const { execFromFile } = await import('../electron/ssh/ssh2-exec');
  const { PassThrough } = await import('node:stream');
  const { gunzipSync } = await import('node:zlib');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ownshell-ssh-filter-'));
  let sent = Buffer.alloc(0);
  let command = '';
  // A fake ssh2 client: collects what the remote command would read on stdin.
  const client = {
    exec(cmd: string, cb: (err: Error | undefined, stream: unknown) => void) {
      command = cmd;
      const stream = Object.assign(new PassThrough(), { stderr: new PassThrough() });
      const chunks: Buffer[] = [];
      stream.on('data', (c: Buffer) => chunks.push(c));
      stream.on('finish', () => {
        sent = Buffer.concat(chunks);
        stream.emit('close', 0);
      });
      cb(undefined, stream);
    },
  };
  const adapter = {
    execFromFile: (...args: Parameters<typeof execFromFile> extends [unknown, unknown, ...infer R] ? R : never) =>
      execFromFile(client as never, true, ...args),
  };
  const original = sshSessionManager.getSession;
  sshSessionManager.getSession = (() => ({ isWorkerSession: false, client: adapter })) as never;
  try {
    const config = { id: 'c', name: 'n', type: 'postgres', host: 'db', port: 5432, database: 'd', username: 'u', password: 'pw', connectionMode: 'ssh' } as DBConnectionConfig;
    const good = path.join(dir, 'good.sql.gz');
    fs.writeFileSync(good, gzipSync(Buffer.from(PG_DUMP)));
    await importViaSSH(config, 's', 5432, good, { compressed: true, totalBytes: 1 });
    assert.match(command, /gunzip/);
    assert.ok(sent.toString().startsWith('pw\n'));
    const sql = gunzipSync(sent.subarray(3)).toString();
    assert.match(sql, /\nCOPY public\.users/);
    assert.doesNotMatch(sql, /ON_ERROR_STOP/);
    assert.match(command, / -X -v ON_ERROR_STOP=1 -q/);
    assert.doesNotMatch(sql, /\\restrict/);

    const bad = path.join(dir, 'bad.sql');
    fs.writeFileSync(bad, `${'SELECT 1;\n'.repeat(5000)}\\! touch /tmp/x\n`);
    await assert.rejects(importViaSSH(config, 's', 5432, bad, { compressed: false, totalBytes: 1 }), SqlImportError);
    assert.ok(!sent.toString().includes('touch'));

    // MongoDB: mongorestore --gzip gets exactly one gzip layer, also from an old double-gzipped archive.
    const mongoConfig = { ...config, type: 'mongodb', port: 27017, password: undefined } as DBConnectionConfig;
    const single = gzipSync(Buffer.from('ARCHIVE'));
    for (const body of [single, gzipSync(single)]) {
      const file = path.join(dir, 'm.archive');
      fs.writeFileSync(file, body);
      await importViaSSH(mongoConfig, 's', 27017, file, { compressed: true, totalBytes: 1 });
      assert.match(command, /mongorestore --uri=\S+ --archive --gzip$/);
      assert.deepEqual(sent, single);
    }
  } finally {
    sshSessionManager.getSession = original;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('an import checks and restores the same private copy, even if the file changes in between', async () => {
  const { databaseDumpService } = await import('../electron/db-explorer/dump-service');
  const { dbConnectionManager } = await import('../electron/db-explorer/connection-manager');
  const { sshSessionManager } = await import('../electron/ssh/session-manager');
  const { execFromFile } = await import('../electron/ssh/ssh2-exec');
  const { PassThrough } = await import('node:stream');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ownshell-snapshot-'));
  let sent = '';
  let readFrom = '';
  const client = {
    exec(_cmd: string, cb: (err: Error | undefined, stream: unknown) => void) {
      const stream = Object.assign(new PassThrough(), { stderr: new PassThrough() });
      const chunks: Buffer[] = [];
      stream.on('data', (c: Buffer) => chunks.push(c));
      stream.on('finish', () => {
        sent = Buffer.concat(chunks).toString();
        stream.emit('close', 0);
      });
      cb(undefined, stream);
    },
  };
  const adapter = {
    execFromFile: (...args: Parameters<typeof execFromFile> extends [unknown, unknown, ...infer R] ? R : never) => {
      readFrom = args[1] as string;
      return execFromFile(client as never, true, ...args);
    },
  };
  const originalSession = sshSessionManager.getSession;
  const originalInfo = dbConnectionManager.getConnectionInfo;
  sshSessionManager.getSession = (() => ({ isWorkerSession: false, client: adapter })) as never;
  const originalState = dbConnectionManager.getConnectionState;
  const config = { id: 'c', name: 'n', type: 'postgres', host: 'db', port: 5432, database: 'd', username: 'u', connectionMode: 'ssh' } as DBConnectionConfig;
  dbConnectionManager.getConnectionInfo = (() => ({ status: 'connected', sshSessionId: 's', config, configRevision: 0 })) as never;
  dbConnectionManager.getConnectionState = (() => ({ status: 'connected', configId: 'c', readOnly: false })) as never;
  try {
    const input = path.join(dir, 'dump.sql');
    fs.writeFileSync(input, 'SELECT 1;\n');
    const result = await databaseDumpService.importDatabase(
      { connectionId: 'c', config, configRevision: 0, inputPath: input, compressed: false },
      (progress) => {
        // Swapped after the check, right before the import opens its file.
        if (progress.stage === 'importing') fs.writeFileSync(input, '\\! touch /tmp/x\n');
      }
    );
    assert.deepEqual(result, { success: true });
    assert.equal(sent, 'SELECT 1;\n');
    assert.notEqual(readFrom, input);
    assert.ok(!fs.existsSync(path.dirname(readFrom)), 'the private copy is removed');
  } finally {
    sshSessionManager.getSession = originalSession;
    dbConnectionManager.getConnectionInfo = originalInfo;
    dbConnectionManager.getConnectionState = originalState;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the private import copy is owner-only and independent of the original', { skip: process.platform === 'win32' }, async () => {
  const { privateCopy } = await import('../electron/db-explorer/dump/local-runner');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ownshell-copy-'));
  try {
    const input = path.join(dir, 'in.sql');
    fs.writeFileSync(input, 'SELECT 1;\n', { mode: 0o644 });
    const copy = await privateCopy(input);
    fs.writeFileSync(input, 'changed\n');
    assert.equal(fs.readFileSync(copy.path, 'utf8'), 'SELECT 1;\n');
    assert.equal(fs.statSync(copy.path).mode & 0o777, 0o600);
    assert.equal(fs.statSync(path.dirname(copy.path)).mode & 0o777, 0o700);
    await copy.cleanup();
    assert.ok(!fs.existsSync(path.dirname(copy.path)));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('MongoDB archives carry one gzip layer on every path; old double-gzipped archives are recognised', async () => {
  const ssh = mongo({ password: undefined });
  // SSH: mongodump --gzip compresses the whole archive, no gzip pipe after it.
  assert.equal(buildDumpCommand(ssh, 27017, { compress: true }), "mongodump --uri='mongodb://db.internal:27017/app' --archive --gzip");
  assert.equal(buildRestoreCommand(ssh, 27017, true), "mongorestore --uri='mongodb://db.internal:27017/app' --archive --gzip");
  // SSH + Docker: the tool runs in the container against its loopback, like every other engine.
  const sshDocker = mongo({ executionMode: 'docker', dockerContainer: 'm' });
  const dumped = buildDumpCommand(sshDocker, 27017, { compress: true });
  assert.match(dumped, /docker exec -e OWNSHELL_MONGO_CONFIG .*mongodump --config "\$f" --archive --gzip/);
  assert.doesNotMatch(dumped, /\{ gzip; \}/);
  assert.match(buildDumpCommand(mongo({ type: 'postgres' }), 5432, { compress: true }), /\{ gzip; \}/);
  assert.match(stdinSecret(sshDocker, 27017)!, /@127\.0\.0\.1:27017\/app/);
  // Local: mongodump --gzip, and local-runner adds no second layer (it strips what it finds on import).
  assert.deepEqual(buildLocalDumpCommand(mongo({ password: undefined, connectionMode: 'local' }), { compress: true }).args, [
    '--uri', 'mongodb://db.internal:27017/app', '--archive', '--gzip',
  ]);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ownshell-mongo-gz-'));
  try {
    const write = (name: string, body: Buffer) => (fs.writeFileSync(path.join(dir, name), body), path.join(dir, name));
    const archive = Buffer.from('\x6d\xe2\x99\x81archive', 'latin1');
    assert.equal(await hasInnerGzip(write('plain', archive)), false);
    assert.equal(await hasInnerGzip(write('one', gzipSync(archive))), false);
    assert.equal(await hasInnerGzip(write('two', gzipSync(gzipSync(archive)))), true);
    assert.equal(await hasInnerGzip(write('broken', Buffer.from([0x1f, 0x8b, 1, 2]))), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("MongoDB tools follow the connection's SSL mode and CA", () => {
  const ca = '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----';
  const verify = mongo({ password: undefined, sslMode: 'require', sslCa: ca });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ownshell-fake-mongo-tls-'));
  try {
    // The fake tool prints its arguments, and the CA file's content and mode.
    for (const tool of ['mongodump', 'mongorestore']) {
      fs.writeFileSync(
        path.join(dir, tool),
        `#!/bin/sh\nfor a; do echo "$a"; case "$a" in --sslCAFile=*) f=\${a#--sslCAFile=}; cat "$f"; echo; ls -l "$f" | cut -c1-10; echo "$f" > "${dir}/ca.path";; esac; done\n`,
        { mode: 0o755 }
      );
    }
    const run = (cmd: string, input = '') => {
      const args = execFileSync('/bin/sh', ['-c', cmd], { input, env: { ...process.env, PATH: `${dir}:${process.env.PATH}` } })
        .toString()
        .split('\n');
      return args.slice(args[0].startsWith('--uri=') ? 1 : 2); // after the target (--uri=… or --config <file>)
    };
    // SSH: the CA goes into a temp file the shell removes; the tool verifies CA and host name.
    for (const cmd of [buildDumpCommand(verify, 27017, { compress: false }), buildRestoreCommand(verify, 27017, false)]) {
      const out = run(cmd);
      assert.deepEqual(out.slice(0, 2), ['--archive', '--ssl']);
      assert.match(out[2], /^--sslCAFile=\S+$/);
      assert.equal(out.slice(3, 7).join('\n'), `${ca}\n-rw-------`);
      assert.equal(fs.existsSync(fs.readFileSync(path.join(dir, 'ca.path'), 'utf8').trim()), false);
    }
    // Verify without a CA: the system trust store.
    assert.deepEqual(run(buildDumpCommand(mongo({ password: undefined, sslMode: 'require' }), 27017, { compress: false })), ['--archive', '--ssl', '']);
    // "Require, don't verify" is the only mode that skips the checks; its CA is not needed.
    const noVerify = mongo({ password: undefined, sslMode: 'require-no-verify', sslCa: ca });
    assert.deepEqual(run(buildDumpCommand(noVerify, 27017, { compress: true })), ['--archive', '--gzip', '--ssl', '--tlsInsecure', '']);
    // With a password the flags reach the tool inside the --config script.
    const secret = mongo({ sslMode: 'require-no-verify' });
    assert.deepEqual(run(buildDumpCommand(secret, 27017, { compress: false }), stdinSecret(secret, 27017)), ['--archive', '--ssl', '--tlsInsecure', '']);
    assert.deepEqual(run(buildDumpCommand(mongo({ password: undefined, sslMode: 'disabled', sslCa: ca }), 27017, { compress: false })), ['--archive', '']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  // Local: the CA file local-runner wrote (owner-only temp dir); none for Docker or SSL off.
  const local = { ...verify, connectionMode: 'local' } as DumpConfig;
  assert.deepEqual(buildLocalDumpCommand(local, { compress: true }, '/tmp/t/ca.pem').args.slice(2), ['--ssl', '--sslCAFile=/tmp/t/ca.pem', '--archive', '--gzip']);
  assert.deepEqual(buildLocalRestoreCommand(local, '/tmp/t/ca.pem').args.slice(2), ['--ssl', '--sslCAFile=/tmp/t/ca.pem', '--archive']);
  const docker = { ...local, executionMode: 'docker', dockerContainer: 'm' } as DumpConfig;
  assert.ok(!buildLocalDumpCommand(docker, { compress: false }).args.some((a) => a.startsWith('--ssl')));
  assert.ok(!buildLocalDumpCommand({ ...local, sslMode: 'disabled' }, { compress: false }).args.some((a) => a.startsWith('--ssl')));
});

test('a killed remote mongodump/mongorestore shell still removes its --config file', () => {
  const c = mongo();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ownshell-fake-mongo-kill-'));
  try {
    // The fake tool notes the config path, then the shell running it is killed.
    fs.writeFileSync(path.join(dir, 'mongodump'), `#!/bin/sh\necho "$2" > "${dir}/path"\nkill -TERM $PPID\nexit 0\n`, {
      mode: 0o755,
    });
    let status = 0;
    try {
      execFileSync('/bin/sh', ['-c', buildDumpCommand(c, 27017, {})], {
        input: stdinSecret(c, 27017),
        env: { ...process.env, PATH: `${dir}:${process.env.PATH}` },
      });
    } catch (error) {
      status = (error as { status: number }).status;
    }
    assert.equal(status, 143);
    const config = fs.readFileSync(path.join(dir, 'path'), 'utf8').trim();
    assert.ok(config.length > 0);
    assert.equal(fs.existsSync(config), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('stale ownshell-tool temp dirs from a killed app are swept, fresh ones stay', async () => {
  const { sweepStaleToolDirs } = await import('../electron/db-explorer/dump/local-runner');
  const stale = fs.mkdtempSync(path.join(os.tmpdir(), 'ownshell-tool-'));
  const fresh = fs.mkdtempSync(path.join(os.tmpdir(), 'ownshell-tool-'));
  try {
    fs.writeFileSync(path.join(stale, 'mongo.yaml'), 'uri: "mongodb://u:p@h/db"\n', { mode: 0o600 });
    const old = new Date(Date.now() - 60 * 60_000);
    fs.utimesSync(stale, old, old);
    await sweepStaleToolDirs();
    assert.equal(fs.existsSync(stale), false);
    assert.equal(fs.existsSync(fresh), true);
  } finally {
    fs.rmSync(stale, { recursive: true, force: true });
    fs.rmSync(fresh, { recursive: true, force: true });
  }
});

test('MySQL clear: the listed statements and FOREIGN_KEY_CHECKS=0 run in one session; any failure fails the clear', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ownshell-clear-'));
  try {
    // Fake client: with -e it lists, otherwise it records its stdin (the one clearing session).
    fs.writeFileSync(
      `${dir}/mysql`,
      '#!/bin/sh\necho "$MYSQL_TEST_LOGIN_FILE" >> "$D/env"\ncase " $* " in *" -e "*) echo LIST1; echo LIST2; exit ${LIST_RC:-0};; esac\ncat > "$D/stdin"; exit ${RUN_RC:-0}\n',
      { mode: 0o755 }
    );
    const cmd = buildClearCommand({ type: 'mysql', port: 3306, mode: 'drop', database: 'app', host: 'db' })!;
    const run = (extra: Record<string, string> = {}) =>
      execFileSync('/bin/sh', ['-c', cmd], { env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, D: dir, ...extra }, stdio: 'pipe' });
    run();
    assert.equal(fs.readFileSync(`${dir}/stdin`, 'utf8'), 'SET FOREIGN_KEY_CHECKS=0;\nLIST1\nLIST2\n');
    assert.equal(fs.readFileSync(`${dir}/env`, 'utf8'), '/dev/null\n/dev/null\n');
    assert.doesNotMatch(cmd, /FOREIGN_KEY_CHECKS=1/);
    assert.match(cmd, /--skip-force/);
    assert.throws(() => run({ LIST_RC: '1' }));
    assert.throws(() => run({ RUN_RC: '1' }));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  // Names are quoted (backticks doubled) and hex-encoded server-side; nothing is read from a variable schema string.
  const list = mysqlClearList('truncate');
  assert.match(list, /HEX\(CONCAT\('TRUNCATE TABLE ', '`', REPLACE\(table_name, '`', '``'\), '`'\)\)/);
  assert.match(list, /table_schema = DATABASE\(\) AND table_type = 'BASE TABLE';$/);
  assert.match(mysqlClearList('drop'), /IF\(table_type = 'VIEW', 'DROP VIEW IF EXISTS ', 'DROP TABLE IF EXISTS '\)/);
  // PostgreSQL: one transaction (one -c), no ~/.psqlrc, schema-qualified names.
  const pg = buildClearCommand({ type: 'postgres', port: 5432, mode: 'truncate', database: 'd' })!;
  assert.match(pg, /^psql -X -q -v ON_ERROR_STOP=1 /);
  assert.equal(pg.match(/ -c /g)?.length, 1);
  assert.ok(pg.includes(shellQuote(PG_TRUNCATE)));
});

test('PostgreSQL clear reaches every user schema, but not system schemas or extension members', () => {
  for (const sql of [PG_TRUNCATE, PG_DROP]) {
    assert.doesNotMatch(sql, /'public'/);
    assert.match(sql, /n\.nspname <> 'information_schema' AND n\.nspname !~ '\^pg_'/);
    assert.match(sql, /NOT EXISTS \(SELECT 1 FROM pg_depend d WHERE d\.classid = 'pg_class'::regclass AND d\.objid = c\.oid AND d\.deptype = 'e'\)/);
    // Nothing outside the listed relations: a dependent object fails the clear instead.
    assert.doesNotMatch(sql, /CASCADE/);
  }
});

test('PostgreSQL clear empties or drops only the listed relations (RESTRICT) and names what blocks it', () => {
  // One TRUNCATE: ONLY plain tables (inheritance cannot reach an extension's child), partitioned
  // parents without ONLY (they cover their partitions, which are not listed again).
  assert.match(PG_TRUNCATE, /CASE c\.relkind WHEN 'r' THEN 'ONLY ' ELSE '' END .*WHERE c\.oid = ANY \(targets\) AND NOT c\.relispartition\);/);
  assert.match(PG_TRUNCATE, /EXECUTE 'TRUNCATE TABLE ' \|\| t \|\| ' RESTRICT'/);
  // The tables are listed once, locked, and only that list is checked and cleared: a table created
  // meanwhile is never touched, and a partition created in a listed table fails the clear.
  for (const sql of [PG_TRUNCATE, PG_DROP]) {
    assert.equal(sql.match(/c\.relkind IN \('r', 'p'\)/g)?.length, 1);
    assert.match(sql, /BEGIN SELECT coalesce\(array_agg\(c\.oid\), '\{\}'\) INTO targets FROM .*c\.relkind IN \('r', 'p'\)/);
    assert.match(sql, /EXECUTE 'LOCK TABLE ' \|\| t \|\| ' IN ACCESS EXCLUSIVE MODE'; IF t IS DISTINCT FROM/);
    assert.ok(sql.indexOf('LOCK TABLE') < sql.indexOf('WITH RECURSIVE'));
    // Every partition (any depth) of every listed partitioned table must be listed too.
    assert.match(sql, /WITH RECURSIVE tree\(rel\) AS \(SELECT c\.oid FROM pg_class c WHERE c\.oid = ANY \(targets\) AND c\.relkind = 'p' UNION SELECT i\.inhrelid FROM pg_inherits i JOIN tree ON i\.inhparent = tree\.rel\).* WHERE NOT c\.oid = ANY \(targets \|\| foreigns\); IF blocked IS NOT NULL/);
    // User foreign tables (postgres_fdw partitions) go with their partitioned table, as in 2.2.0.
    assert.match(sql, /INTO foreigns FROM .*c\.relkind IN \('f'\)/);
    // A listed partition of an unlisted parent: dropping or emptying it would change that parent.
    assert.match(sql, /c\.relispartition AND EXISTS \(SELECT 1 FROM pg_inherits i WHERE i\.inhrelid = c\.oid AND NOT i\.inhparent = ANY \(targets\)\)/);
    assert.ok(sql.lastIndexOf('IF blocked IS NOT NULL') < sql.search(/TRUNCATE TABLE|DROP %s/));
  }
  assert.match(PG_DROP, /RAISE EXCEPTION 'nothing was dropped: the partitions %/);
  assert.match(PG_TRUNCATE, /RAISE EXCEPTION 'nothing was emptied: the tables % are partitions of a table that is not cleared/);
  // DROP: all tables in one statement, the other kinds one by one, repeated while it makes progress.
  assert.match(PG_DROP, /format\('DROP %s IF EXISTS %s RESTRICT', kind, names\)/);
  assert.match(PG_DROP, /'TABLE' AS kind, \(SELECT string_agg\('' \|\| format\('%I\.%I', n\.nspname, c\.relname\), ', ' ORDER BY c\.oid\) FROM .*WHERE c\.oid = ANY \(targets\)\) AS names/);
  assert.match(PG_DROP, /INTO others FROM .*c\.relkind IN \('v', 'm', 'f', 'S'\).* WHERE c\.oid = ANY \(others\)\) s WHERE names IS NOT NULL/);
  assert.match(PG_DROP, /EXCEPTION WHEN dependent_objects_still_exist THEN pending := true;/);
  assert.match(PG_DROP, /EXIT WHEN NOT pending; IF done THEN RAISE EXCEPTION USING ERRCODE = 'dependent_objects_still_exist'.*DETAIL = array_to_string\(blockers, E'\\n'\)/);

  // psql's DETAIL (the blocker) reaches the user; the CASCADE hint and context lines do not.
  const stderr = [
    'NOTICE:  sequence "s_seq" does not exist, skipping',
    'ERROR:  cannot truncate a table referenced in a foreign key constraint',
    'DETAIL:  Table "t" references "a".',
    'HINT:  Truncate table "t" at the same time, or use TRUNCATE ... CASCADE.',
    'CONTEXT:  SQL statement "TRUNCATE TABLE ONLY public.a RESTRICT"',
    'PL/pgSQL function inline_code_block line 1 at EXECUTE',
    '',
  ].join('\n');
  assert.equal(
    clearError(stderr, 1).message,
    'Failed to clear database: ERROR:  cannot truncate a table referenced in a foreign key constraint\nDETAIL:  Table "t" references "a".'
  );
  assert.equal(clearError(stderr, 1).logMessage, 'Failed to clear database (exit code 1)');
  assert.equal(clearError('ERROR 1451 (23000) at line 1: Cannot delete', 1).message, 'Failed to clear database: ERROR 1451 (23000) at line 1: Cannot delete');
});

test('MySQL tools: the old client name where it exists, MariaDB 11 names otherwise; --no-defaults stays first', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ownshell-mariadb-'));
  try {
    // PATH holds only this dir, so a real client on the machine cannot answer.
    fs.symlinkSync('/bin/sh', path.join(dir, 'sh'));
    const fake = (name: string) =>
      fs.writeFileSync(path.join(dir, name), `#!/bin/sh\necho "${name} $MYSQL_TEST_LOGIN_FILE $*"\n`, { mode: 0o755 });
    const run = (cmd: string) => execFileSync('/bin/sh', ['-c', cmd], { env: { PATH: dir } }).toString();
    const restore = `${MYSQL_NO_LOGIN_FILE_SHELL} ${mysqlClient('mysql')} --no-defaults -h 'a b'`;
    fake('mariadb');
    fake('mariadb-dump');
    assert.equal(run(restore), "mariadb /dev/null --no-defaults -h a b\n");
    assert.equal(run(`${mysqlClient('mysqldump')} --protocol=TCP`), 'mariadb-dump  --protocol=TCP\n');
    fake('mysql');
    assert.equal(run(restore), "mysql /dev/null --no-defaults -h a b\n");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  // Every MySQL path goes through it: SSH/Docker dump, restore, clear, and docker exec from the app.
  const my = mongo({ type: 'mysql', password: 'x' });
  const docker = mongo({ type: 'mysql', password: 'x', executionMode: 'docker', dockerContainer: 'db', connectionMode: 'local' });
  for (const cmd of [buildDumpCommand(my, 3306, {}), buildRestoreCommand(my, 3306, false), buildClearCommand({ type: 'mysql', port: 3306, mode: 'truncate' })!]) {
    assert.match(cmd, /exec mariadb(-dump)? "\$@"/);
  }
  assert.deepEqual(buildLocalDumpCommand(docker, { compress: false }).args.slice(5, 7), ['sh', '-c']);
  assert.equal(buildLocalDumpCommand(docker, { compress: false }).args[8], 'mysqldump');
});

test('PostgreSQL data-only export leaves out --clean and --create (pg_dump refuses the pair)', () => {
  const pg = mongo({ type: 'postgres', password: 'x' });
  const dataOnly = buildDumpCommand(pg, 5432, { compress: false, dataOnly: true, create: true });
  assert.match(dataOnly, /--data-only/);
  assert.doesNotMatch(dataOnly, /--clean|--if-exists|--create/);
  assert.match(buildDumpCommand(pg, 5432, { compress: false }), /--clean --if-exists/);
  const local = buildLocalDumpCommand({ ...pg, connectionMode: 'local' }, { compress: false, dataOnly: true }).args;
  assert.ok(local.includes('--data-only') && !local.includes('--clean') && !local.includes('--if-exists'), local.join(' '));
  assert.ok(buildLocalDumpCommand({ ...pg, connectionMode: 'local' }, { compress: false }).args.includes('--clean'));
});

test('MongoDB tools use the stored connection URI the explorer uses, with the explorer database and stored credentials', () => {
  const plain = mongo({ connectionMode: 'local', password: undefined, username: undefined, database: 'app' });
  // Replica set, SRV and options stay; the path becomes the explorer's database.
  const rs = { ...plain, connectionUri: 'mongodb://h1:27017,h2:27018/?replicaSet=rs0&readPreference=secondary' };
  assert.deepEqual(buildLocalDumpCommand(rs, { compress: false }).args, [
    '--uri',
    'mongodb://h1:27017,h2:27018/app?replicaSet=rs0&readPreference=secondary',
    '--archive',
  ]);
  // Without a user nothing pins authSource (the tools would then try to log in).
  assert.equal(mongoToolUri('mongodb+srv://cluster.example.net/admin?retryWrites=true', plain), 'mongodb+srv://cluster.example.net/app?retryWrites=true');
  // With a user the source the URI had is kept: an explicit authSource, else (SRV) the TXT record
  // the tools read themselves, else the old path, else admin. The profile's auth database is
  // ignored for a stored URI, as in the explorer.
  const user = { database: 'app', username: 'u@x', password: 'p:w/' };
  const txt = { ...user, srvTxtAuthSource: true };
  const noTxt = { ...user, srvTxtAuthSource: false };
  assert.equal(mongoToolUri('mongodb+srv://cluster.example.net/?w=majority', txt), 'mongodb+srv://u%40x:p%3Aw%2F@cluster.example.net/app?w=majority');
  assert.equal(mongoToolUri('mongodb+srv://cluster.example.net/users', { ...txt, authDatabase: 'x' }), 'mongodb+srv://u%40x:p%3Aw%2F@cluster.example.net/app');
  // No TXT authSource: the same fallback as a plain string, not the export database.
  assert.equal(mongoToolUri('mongodb+srv://cluster.example.net/?w=majority', noTxt), 'mongodb+srv://u%40x:p%3Aw%2F@cluster.example.net/app?w=majority&authSource=admin');
  assert.equal(mongoToolUri('mongodb+srv://cluster.example.net/users', noTxt), 'mongodb+srv://u%40x:p%3Aw%2F@cluster.example.net/app?authSource=users');
  assert.equal(mongoToolUri('mongodb+srv://cluster.example.net/users', { ...noTxt, authDatabase: 'x' }), 'mongodb+srv://u%40x:p%3Aw%2F@cluster.example.net/app?authSource=users');
  assert.equal(mongoToolUri('mongodb+srv://cluster.example.net/', { ...noTxt, authDatabase: 'x' }), 'mongodb+srv://u%40x:p%3Aw%2F@cluster.example.net/app?authSource=admin');
  // Not looked up: refused rather than guessed.
  assert.throws(() => mongoToolUri('mongodb+srv://cluster.example.net/users', user), /SRV record was not looked up/);
  assert.equal(mongoToolUri('mongodb+srv://cluster.example.net/?authSource=ext', user), 'mongodb+srv://u%40x:p%3Aw%2F@cluster.example.net/app?authSource=ext');
  assert.equal(mongoToolUri('mongodb://h/users', user), 'mongodb://u%40x:p%3Aw%2F@h/app?authSource=users');
  assert.equal(mongoToolUri('mongodb://h/users', { ...user, authDatabase: 'staff' }), 'mongodb://u%40x:p%3Aw%2F@h/app?authSource=users');
  assert.equal(mongoToolUri('mongodb://h/', { ...user, authDatabase: 'staff' }), 'mongodb://u%40x:p%3Aw%2F@h/app?authSource=admin');
  assert.equal(mongoToolUri('mongodb://h/?w=1', user), 'mongodb://u%40x:p%3Aw%2F@h/app?w=1&authSource=admin');
  assert.equal(mongoToolUri('mongodb://h/x?authSource=ext', { ...user, authDatabase: 'staff' }), 'mongodb://u%40x:p%3Aw%2F@h/app?authSource=ext');
  assert.equal(mongoToolUri('mongodb://h/x?authMechanism=MONGODB-X509', { ...user, authDatabase: 'staff' }), 'mongodb://u%40x:p%3Aw%2F@h/app?authMechanism=MONGODB-X509');
  // The path stays: nothing to pin, even with a profile auth database.
  assert.equal(mongoToolUri('mongodb://h/app', { ...user, authDatabase: 'staff' }), 'mongodb://u%40x:p%3Aw%2F@h/app');
  // The URI with the password goes into the --config file, never onto the command line.
  const secret = mongo({ connectionMode: 'local', connectionUri: 'mongodb://h1,h2/?replicaSet=rs0' });
  assert.equal(mongoConfigFile(secret), `uri: "mongodb://admin:${encodeURIComponent("p@ss'word $(id)")}@h1,h2/app?replicaSet=rs0&authSource=admin"\n`);
  // SSH and Docker reach one server by host/port (the explorer ignores the URI over SSH; a container uses its loopback).
  assert.equal(stdinSecret({ ...secret, connectionMode: 'ssh' }, 27017), `uri: "mongodb://admin:${encodeURIComponent("p@ss'word $(id)")}@db.internal:27017/app?authSource=admin"\n`);
  assert.equal(
    buildEnvVars({ ...secret, executionMode: 'docker', dockerContainer: 'm' }).OWNSHELL_MONGO_CONFIG,
    `uri: "mongodb://admin:${encodeURIComponent("p@ss'word $(id)")}@127.0.0.1:27017/app?authSource=admin"`
  );
});

test('an import that should clear a database type without a clear fails instead of importing over old data', async () => {
  const { clearDatabase } = await import('../electron/db-explorer/dump/clear-database');
  await assert.rejects(clearDatabase(mongo({ connectionMode: 'local' }), undefined, 27017, 'truncate'), /not supported/);
});

/** Stubs the session, SSH and log for dump-service tests; returns what ran and what was logged. */
async function dumpServiceHarness(state: { configId: string; readOnly?: boolean }, execExit = 0) {
  const { dbConnectionManager } = await import('../electron/db-explorer/connection-manager');
  const { sshSessionManager } = await import('../electron/ssh/session-manager');
  const { logger } = await import('../electron/logger');
  const ran: string[] = [];
  const logged: string[] = [];
  let revision = 0;
  const adapter = {
    exec: async (cmd: string) => {
      ran.push(`clear:${cmd.includes('DROP') ? 'drop' : 'other'}`);
      return { exitCode: execExit, stderr: "ERROR 1142 (42000) at line 2: DROP command denied for table 'secret_table'" };
    },
    execFromFile: async () => {
      ran.push('restore');
      return { exitCode: 0, stderr: '' };
    },
  };
  const saved = {
    getSession: sshSessionManager.getSession,
    getConnectionInfo: dbConnectionManager.getConnectionInfo,
    getConnectionState: dbConnectionManager.getConnectionState,
    configRevision: dbConnectionManager.configRevision,
    error: logger.error,
    info: logger.info,
    debug: logger.debug,
    warn: logger.warn,
  };
  sshSessionManager.getSession = (() => ({ isWorkerSession: false, client: adapter })) as never;
  // The config the session was opened with; the dump service runs against this one.
  const config = { id: state.configId, name: 'n', type: 'mysql', host: 'db', port: 3306, database: 'd', username: 'u', connectionMode: 'ssh' };
  dbConnectionManager.getConnectionInfo = (() => ({ status: 'connected', sshSessionId: 's', config, configRevision: 0 })) as never;
  dbConnectionManager.getConnectionState = (() => ({ status: 'connected', readOnly: false, ...state })) as never;
  dbConnectionManager.configRevision = (() => revision) as never;
  for (const level of ['error', 'info', 'debug', 'warn'] as const) {
    logger[level] = ((...args: unknown[]) => logged.push(JSON.stringify(args))) as never;
  }
  return {
    ran,
    logged,
    bump: () => revision++,
    restore() {
      sshSessionManager.getSession = saved.getSession;
      Object.assign(dbConnectionManager, {
        getConnectionInfo: saved.getConnectionInfo,
        getConnectionState: saved.getConnectionState,
        configRevision: saved.configRevision,
      });
      Object.assign(logger, { error: saved.error, info: saved.info, debug: saved.debug, warn: saved.warn });
    },
  };
}

test('import and export run only against the profile of the open session, unchanged and writable', async () => {
  const { databaseDumpService } = await import('../electron/db-explorer/dump-service');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ownshell-target-'));
  const input = path.join(dir, 'dump.sql');
  fs.writeFileSync(input, 'SELECT 1;\n');
  const config = { id: 'c', name: 'n', type: 'mysql', host: 'db', port: 3306, database: 'd', username: 'u', connectionMode: 'ssh' } as DBConnectionConfig;
  const importWith = (state: { configId: string; readOnly?: boolean }, onPreparing?: () => void) =>
    dumpServiceHarness(state).then(async (h) => {
      try {
        const result = await databaseDumpService.importDatabase(
          { connectionId: 'conn', config, configRevision: 0, inputPath: input, compressed: false, clearMode: 'drop' },
          (p) => p.stage === 'preparing' && onPreparing?.()
        );
        return { result, ran: h.ran };
      } finally {
        h.restore();
      }
    });
  try {
    // A session opened from another profile: nothing runs.
    let r = await importWith({ configId: 'other' });
    assert.equal(r.result.success, false);
    assert.deepEqual(r.ran, []);
    // A read-only session: nothing runs.
    r = await importWith({ configId: 'c', readOnly: true });
    assert.match(r.result.error ?? '', /read-only/);
    assert.deepEqual(r.ran, []);
    // The profile changes after the start (file pick, precheck): neither clear nor restore runs.
    let h = await dumpServiceHarness({ configId: 'c' });
    try {
      const result = await databaseDumpService.importDatabase(
        { connectionId: 'conn', config, configRevision: 0, inputPath: input, compressed: false, clearMode: 'drop' },
        (p) => p.stage === 'preparing' && p.message === 'Preparing import...' && h.bump()
      );
      assert.match(result.error ?? '', /profile changed/);
      assert.deepEqual(h.ran, []);
    } finally {
      h.restore();
    }
    // Unchanged: clear, then restore.
    r = await importWith({ configId: 'c' });
    assert.deepEqual(r.result, { success: true });
    assert.deepEqual(r.ran, ['clear:drop', 'restore']);
    // Export: same binding.
    h = await dumpServiceHarness({ configId: 'other' });
    try {
      const result = await databaseDumpService.exportDatabase({
        connectionId: 'conn', config, configRevision: 0, outputPath: path.join(dir, 'out.sql'), compress: false,
      });
      assert.equal(result.success, false);
    } finally {
      h.restore();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a failed clear stops the import before the restore; client text reaches the user, not the log', async () => {
  const { databaseDumpService } = await import('../electron/db-explorer/dump-service');
  const { clearDatabase } = await import('../electron/db-explorer/dump/clear-database');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ownshell-clearfail-'));
  const input = path.join(dir, 'dump.sql');
  fs.writeFileSync(input, 'SELECT 1;\n');
  const config = { id: 'c', name: 'n', type: 'mysql', host: 'db', port: 3306, database: 'd', username: 'u', connectionMode: 'ssh' } as DBConnectionConfig;
  const h = await dumpServiceHarness({ configId: 'c' }, 1);
  try {
    const result = await databaseDumpService.importDatabase(
      { connectionId: 'conn', config, configRevision: 0, inputPath: input, compressed: false, clearMode: 'drop' },
      () => undefined
    );
    assert.equal(result.success, false);
    assert.match(result.error ?? '', /secret_table/);
    assert.deepEqual(h.ran, ['clear:drop']);
    assert.ok(h.logged.some((line) => line.includes('Failed to clear database (exit code 1)')));
    assert.ok(!h.logged.some((line) => line.includes('secret_table')), h.logged.join('\n'));
    // In SSH mode without a session the clear never falls back to a local client.
    await assert.rejects(clearDatabase(config, undefined, 3306, 'drop'), /SSH session not found/);
  } finally {
    h.restore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('psql and pg_dump get the profile database as one quoted dbname, never as a connection string', () => {
  // libpq expands a database argument with `=` or a URI prefix; quoted inside dbname='…' it stays a name.
  assert.equal(pgDatabaseArg('app'), "dbname='app'");
  assert.equal(pgDatabaseArg("host=evil sslmode=disable"), "dbname='host=evil sslmode=disable'");
  assert.equal(pgDatabaseArg("it's \\ odd"), "dbname='it\\'s \\\\ odd'");
  const evil = 'host=evil sslmode=disable';
  // No password: withStdinSecret would wrap (and quote again) the whole command.
  const pg = mongo({ type: 'postgres', password: undefined, database: evil });
  const local = { ...pg, connectionMode: 'local' as const };
  const quoted = shellQuote(pgDatabaseArg(evil));
  assert.ok(buildDumpCommand(pg, 5432, { compress: false }).includes(` ${quoted}`));
  assert.ok(buildRestoreCommand(pg, 5432, false).includes(`-d ${quoted} `));
  assert.ok(buildClearCommand({ type: 'postgres', port: 5432, mode: 'truncate', database: evil })!.includes(`-d ${quoted} `));
  assert.equal(buildLocalDumpCommand(local, { compress: false }).args.at(-1), pgDatabaseArg(evil));
  const restore = buildLocalRestoreCommand(local).args;
  assert.equal(restore[restore.indexOf('-d') + 1], pgDatabaseArg(evil));
});

test('a mongodb+srv export looks up the TXT record to know whether it sets authSource', async (t) => {
  const { promises: dns } = await import('node:dns');
  let records: string[][] = [];
  let failure: NodeJS.ErrnoException | undefined;
  const lookup = t.mock.method(dns, 'resolveTxt', async () => {
    if (failure) throw failure;
    return records;
  });
  const srv = mongo({ connectionMode: 'local', connectionUri: 'mongodb+srv://cluster.example.net/users' });
  records = [['authSource=admin&replicaSet=rs']];
  assert.equal((await withSrvTxtAuthSource(srv)).srvTxtAuthSource, true);
  assert.equal(lookup.mock.calls[0].arguments[0], 'cluster.example.net');
  records = [['replicaSet=rs']];
  const noTxt = await withSrvTxtAuthSource(srv);
  assert.equal(noTxt.srvTxtAuthSource, false);
  // The original path is the auth source, not the export database.
  assert.match(mongoConfigFile(noTxt)!, /@cluster\.example\.net\/app\?authSource=users"/);
  failure = Object.assign(new Error('none'), { code: 'ENODATA' });
  assert.equal((await withSrvTxtAuthSource(srv)).srvTxtAuthSource, false);
  failure = Object.assign(new Error('timeout'), { code: 'ETIMEOUT' });
  await assert.rejects(withSrvTxtAuthSource(srv), /timeout/);
  failure = undefined;
  records = [['authSource=a'], ['authSource=b']];
  await assert.rejects(withSrvTxtAuthSource(srv), /Invalid MongoDB TXT/);
  // Not an SRV string, over SSH or in Docker: no lookup.
  const calls = lookup.mock.callCount();
  await withSrvTxtAuthSource(mongo({ connectionMode: 'local', connectionUri: 'mongodb://h/users' }));
  await withSrvTxtAuthSource({ ...srv, connectionMode: 'ssh' });
  await withSrvTxtAuthSource({ ...srv, executionMode: 'docker', dockerContainer: 'm' });
  assert.equal(lookup.mock.callCount(), calls);
});
