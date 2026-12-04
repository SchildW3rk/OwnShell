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
  stdinSecret,
  type DumpConfig,
} from '../electron/db-explorer/dump/command-builders';
import { assertSafeSqlDump, SQLFilterTransform, type DumpDialect } from '../electron/db-explorer/dump/sql-filter';
import { applySqliteScript, SqlImportError, type SqliteHandle } from '../electron/db-explorer/dump/sqlite-runner';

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

async function assertRejected(dialect: DumpDialect, sql: string | Buffer, line?: number) {
  await assert.rejects(filter(dialect, sql), (error: unknown) => {
    assert.ok(error instanceof SqlImportError, String(error));
    assert.equal(error.i18nKey, 'db.importClientCommandRejected');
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

test('a pg_dump plain dump passes unchanged, apart from stripped lines and ON_ERROR_STOP around COPY', async () => {
  const expected = PG_DUMP.replace(/^(\\restrict|\\unrestrict|ALTER FUNCTION).*\n/gm, '')
    .replace(/^COPY .*\n/m, (line) => `\\set ON_ERROR_STOP on\n${line}`)
    .replace(/^\\\.\n/m, '\\.\n\\set ON_ERROR_STOP off\n');
  for (const size of [1, 7, 4096]) assert.equal(await filter('postgres', PG_DUMP, size), expected);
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
    // Ends the string only when standard_conforming_strings is on.
    "SELECT 'a\\' ; \\! id ' ;",
    "SELECT E'\\\\'' ;",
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
    // N'' / E'' cannot take the U& rewrite.
    "SELECT N'a\\' ; \\! id ' ;",
    "SELECT E'a\\\\' ;",
  ];
  for (const attack of attacks) await assertRejected('postgres', `SET x = 1;\n${attack}\n`, 2);
  // A plain literal that started on an earlier line cannot be rewritten.
  await assertRejected('postgres', "SELECT 'a\nb\\' ; \\! id ';\n", 2);
  // ... nor one that is still open at the end of its first line.
  await assertRejected('postgres', "SELECT 'a\\''\n' ;\n", 1);

  // A COPY that psql would not run as one (still inside CREATE FUNCTION ... BEGIN) is rejected.
  await assertRejected('postgres', 'CREATE FUNCTION begin() RETURNS int LANGUAGE sql AS \'select 1\';\nCOPY t FROM stdin;\n\\! id\n\\.\nEND;\n', 2);
  // Unbalanced parentheses keep psql in the statement, so the COPY line is not a COPY.
  await assertRejected('postgres', 'SELECT (1;\nCOPY t FROM stdin;\n', 2);
  // A meta-command hidden after a COPY that is still inside a string for psql.
  await assertRejected('postgres', "SELECT '\nCOPY t FROM stdin;\n';\n\\! id\n", 4);
});

test('PostgreSQL plain literals ending in a backslash pass, rewritten so psql reads them the same in every mode', async () => {
  const sql = "INSERT INTO t VALUES ('C:\\', 'x', 'a\\''b', E'\\n', B'01', U&'d\\0061');\n";
  assert.equal(
    await filter('postgres', sql),
    "INSERT INTO t VALUES (U&'C:\\\\', 'x', U&'a\\\\''b', E'\\n', B'01', U&'d\\0061');\n"
  );
  // Data in COPY and in dollar quotes stays untouched.
  const copy = "COPY t (a) FROM stdin;\nC:\\\\\n\\.\nSELECT $$C:\\'$$;\n";
  assert.equal(
    await filter('postgres', copy),
    "\\set ON_ERROR_STOP on\nCOPY t (a) FROM stdin;\nC:\\\\\n\\.\n\\set ON_ERROR_STOP off\nSELECT $$C:\\'$$;\n"
  );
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

test('MySQL rows that mention sql_mode or start with a BOM import unchanged', async () => {
  const rows = "INSERT INTO `t` VALUES (1,'SET sql_mode=NO_BACKSLASH_ESCAPES; sql_mode docs'),(2,\"@@sql_mode\");\n";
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
  assert.equal(stdinSecret(c, 27017), `uri: "mongodb://admin:${encoded}@db.internal:27017/app"\n`);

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
    assert.match(out, /^--config \S+ --archive\|uri: "mongodb:\/\/admin:p%40ss'word%20%24\(id\)@db\.internal:27017\/app"\n-rw-------\n$/);
    assert.equal(fs.existsSync(fs.readFileSync(path.join(dir, 'mongodump.path'), 'utf8').trim()), false);
    // Restore: the archive after the secret line reaches mongorestore unchanged.
    const restored = run(buildRestoreCommand(c, 27017, false), `${stdinSecret(c, 27017)}ARCHIVE`);
    assert.ok(restored.endsWith('-rw-------\nARCHIVE'), restored);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  const local = mongo({ connectionMode: 'local', host: 'localhost' });
  assert.deepEqual(buildLocalRestoreCommand(local, undefined, '/tmp/x/mongo.yaml'), {
    command: 'mongorestore',
    args: ['--config', '/tmp/x/mongo.yaml', '--archive'],
  });
  assert.equal(mongoConfigFile(local), `uri: "mongodb://admin:${encoded}@localhost:27017/app"\n`);
  const localDocker = mongo({ connectionMode: 'local', executionMode: 'docker', dockerContainer: 'mongo' });
  const dumped = buildLocalDumpCommand(localDocker, { compress: true });
  assert.deepEqual(dumped.args.slice(0, 6), ['exec', '-i', '-e', 'OWNSHELL_MONGO_CONFIG', 'mongo', 'sh']);
  assert.ok(!dumped.args.join(' ').includes(encoded));
  assert.equal(buildEnvVars(localDocker).OWNSHELL_MONGO_CONFIG, `uri: "mongodb://admin:${encoded}@127.0.0.1:27017/app"`);
  // A local tool reads the --config file; the URI does not also go into its environment.
  assert.equal(buildEnvVars(local).OWNSHELL_MONGO_CONFIG, undefined);
  // Without a password nothing is secret and the plain --uri stays.
  assert.deepEqual(buildLocalDumpCommand(mongo({ password: undefined, connectionMode: 'local' }), { compress: false }).args, [
    '--uri',
    'mongodb://db.internal:27017/app',
    '--archive',
  ]);
});

test('mysql restores turn on the client sandbox / system-command switch where the client has it', () => {
  const my = mongo({ type: 'mysql', password: 'x' });
  assert.match(
    buildRestoreCommand(my, 3306, false),
    /mysql --protocol=TCP --loose-sandbox --loose-system-command=0 --default-character-set=utf8mb4 /
  );
  assert.deepEqual(buildLocalRestoreCommand(my).args.slice(0, 4), [
    '--protocol=TCP',
    '--loose-sandbox',
    '--loose-system-command=0',
    '--default-character-set=utf8mb4',
  ]);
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
    assert.match(sql, /\\set ON_ERROR_STOP on\nCOPY public\.users/);
    assert.doesNotMatch(sql, /\\restrict/);

    const bad = path.join(dir, 'bad.sql');
    fs.writeFileSync(bad, `${'SELECT 1;\n'.repeat(5000)}\\! touch /tmp/x\n`);
    await assert.rejects(importViaSSH(config, 's', 5432, bad, { compressed: false, totalBytes: 1 }), SqlImportError);
    assert.ok(!sent.toString().includes('touch'));
  } finally {
    sshSessionManager.getSession = original;
    fs.rmSync(dir, { recursive: true, force: true });
  }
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
