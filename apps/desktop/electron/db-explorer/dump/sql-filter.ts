import * as fs from 'fs';
import { Transform, TransformCallback, Writable } from 'stream';
import { pipeline } from 'stream/promises';
import { createGunzip } from 'zlib';
import { logger } from '../../logger';
import { SqlImportError } from './sqlite-runner';

/*
 * psql and the mysql/mariadb clients run their own commands from the input (`\!`, `system`,
 * `\o`, `\copy ... program`, backtick arguments, ...), so an imported dump could run programs as
 * the user. These filters mirror how each client tokenizes its input and reject any dump that
 * could reach a client command, on every import path (local, SSH, Docker). Where the client
 * could read the input in more than one way (server settings like standard_conforming_strings
 * or NO_BACKSLASH_ESCAPES, client encodings), the ambiguous construct is rejected.
 * Data is decoded as latin1 so every byte passes through unchanged.
 */

export type DumpDialect = 'postgres' | 'mysql';

interface LineFilter {
  /** Lines sent before the dump. */
  prelude: string[];
  /** Lines to send for one input line (without its newline); throws to reject the dump. */
  line(text: string): string[];
}

class Rejected extends Error {}
const reject = (reason: string): never => {
  throw new Rejected(reason);
};

const PG_SPACE = /[ \t\n\r\f\v]/;
const PG_IDENT_START = /[A-Za-z_\x80-\xff]/;
const PG_IDENT = /[A-Za-z0-9_$\x80-\xff]*/y;
const PG_NUMBER = /\d+(\.\d*)?([eE][+-]?\d+)?/y;
const PG_DOLLAR = /\$([A-Za-z_\x80-\xff][A-Za-z0-9_\x80-\xff]*)?\$/y;
const PG_QUOTE_STOP = /['\\]/g;
// Lines pg_dump writes that must not reach psql: they switch databases or owners.
const PG_STRIPPED = [
  /^\\restrict\b/i,
  /^\\unrestrict\b/i,
  /^\\connect\b/i,
  /^DROP DATABASE\b/i,
  /^CREATE DATABASE\b/i,
  /^ALTER DATABASE\b.*\bOWNER TO\b/i,
  /^ALTER TABLE\b.*\bOWNER TO\b/i,
  /^ALTER SEQUENCE\b.*\bOWNER TO\b/i,
  /^ALTER FUNCTION\b.*\bOWNER TO\b/i,
  /^ALTER TYPE\b.*\bOWNER TO\b/i,
];
const PG_COPY_FROM_STDIN = /^[ \t\r]*COPY\s[\s\S]*\sFROM\s+STDIN\s*;$/i;

/**
 * Follows psql's lexer (psqlscan.l): quotes, dollar quotes, nested comments and its statement
 * end rule (parentheses, CREATE FUNCTION ... BEGIN ATOMIC). Outside quotes nothing may start a
 * meta-command or a `:variable` expansion. COPY ... FROM stdin data passes unchanged; psql would
 * read that data as commands if the COPY failed, so ON_ERROR_STOP is on around each COPY.
 */
class PostgresLineFilter implements LineFilter {
  prelude: string[] = [];
  private state: 'code' | 'comment' | 'quote' | 'ident' | 'dollar' = 'code';
  private commentDepth = 0;
  private dollarTag = '';
  private copyData = false;
  private parenDepth = 0;
  private beginDepth = 0;
  private identifiers = ['', '', '', ''];
  private identifierCount = 0;
  private statementTokens = 0;

  line(text: string): string[] {
    if (text.includes('\0')) reject('NUL byte');
    if (this.copyData) {
      if (text === '\\.' || text === '\\.\r') {
        this.copyData = false;
        return [text, '\\set ON_ERROR_STOP off'];
      }
      return [text];
    }
    if (this.state === 'code' && PG_STRIPPED.some((pattern) => pattern.test(text.trim()))) {
      return [];
    }

    const startsInCode = this.state === 'code';
    const s = `${text}\n`;
    let lineTokens = 0;
    let copy = false;
    let i = 0;
    while (i < s.length) {
      const c = s[i];
      if (this.state === 'comment') {
        if (c === '/' && s[i + 1] === '*') {
          this.commentDepth++;
          i += 2;
        } else if (c === '*' && s[i + 1] === '/') {
          i += 2;
          if (--this.commentDepth === 0) this.state = 'code';
        } else i++;
      } else if (this.state === 'quote') {
        PG_QUOTE_STOP.lastIndex = i;
        const m = PG_QUOTE_STOP.exec(s);
        if (!m) {
          i = s.length;
        } else if (m[0] === "'") {
          this.state = 'code';
          i = m.index + 1;
        } else {
          // `\'` ends the string or not depending on standard_conforming_strings and the
          // client encoding, which the dump can change; either reading must agree.
          let j = m.index;
          while (s[j] === '\\') j++;
          if (s[j] === "'") reject('backslash before a quote');
          i = j;
        }
      } else if (this.state === 'ident') {
        const end = s.indexOf('"', i);
        i = end === -1 ? s.length : end + 1;
        if (end !== -1) this.state = 'code';
      } else if (this.state === 'dollar') {
        const end = s.indexOf(this.dollarTag, i);
        i = end === -1 ? s.length : end + this.dollarTag.length;
        if (end !== -1) this.state = 'code';
      } else if (PG_SPACE.test(c)) {
        i++;
      } else if (c === '-' && s[i + 1] === '-') {
        i = s.length;
      } else if (c === '/' && s[i + 1] === '*') {
        this.state = 'comment';
        this.commentDepth = 1;
        i += 2;
      } else {
        lineTokens++;
        this.statementTokens++;
        if (c === '\\') reject('psql meta-command');
        if (c === "'") {
          this.state = 'quote';
          i++;
        } else if (c === '"') {
          this.state = 'ident';
          i++;
        } else if (c === '$') {
          PG_DOLLAR.lastIndex = i;
          const m = PG_DOLLAR.exec(s);
          if (m) {
            this.state = 'dollar';
            this.dollarTag = m[0];
            i += m[0].length;
          } else i++;
        } else if (c === ':') {
          if (s[i + 1] === ':') i += 2;
          else if (PG_IDENT_START.test(s[i + 1])) reject('psql variable');
          else i++;
        } else if (c >= '0' && c <= '9') {
          PG_NUMBER.lastIndex = i;
          i += PG_NUMBER.exec(s)![0].length;
          // psql versions split `1end`, `0x1F`, `1_000` or `1$a$` differently.
          if (/[A-Za-z0-9_$\x80-\xff]/.test(s[i])) reject('ambiguous number');
        } else if (PG_IDENT_START.test(c)) {
          PG_IDENT.lastIndex = i + 1;
          const word = s.slice(i, i + 1 + PG_IDENT.exec(s)![0].length);
          i += word.length;
          const next = s[i];
          // E'', B'', X'', N'' and U&'' / U&"" prefixes are part of the literal, not words.
          const prefix =
            (/^[ebxn]$/i.test(word) && next === "'") ||
            (/^u$/i.test(word) && next === '&' && (s[i + 1] === "'" || s[i + 1] === '"'));
          if (!prefix) copy = this.word(word, lineTokens === 1 && startsInCode) || copy;
        } else if (c === '(') {
          this.parenDepth++;
          i++;
        } else if (c === ')') {
          if (this.parenDepth > 0) this.parenDepth--;
          i++;
        } else if (c === ';') {
          i++;
          if (this.parenDepth === 0 && this.beginDepth === 0) {
            this.statementTokens = 0;
            this.identifierCount = 0;
            if (copy) {
              if (s.slice(i).trim() !== '' || !PG_COPY_FROM_STDIN.test(text.slice(0, i))) {
                reject('COPY other than COPY ... FROM stdin');
              }
              this.copyData = true;
              return ['\\set ON_ERROR_STOP on', text];
            }
          }
        } else i++;
      }
    }
    if (copy) reject('COPY other than COPY ... FROM stdin');
    return [text];
  }

  /** Mirrors psql's BEGIN ... END tracking; returns true when the word starts a COPY. */
  private word(word: string, firstOnLine: boolean): boolean {
    const lower = word.toLowerCase();
    if (lower === 'copy') {
      // psql enters COPY mode only for a statement that starts with COPY; allow just the
      // one-line form pg_dump writes, where data starts on the next line.
      if (!firstOnLine || this.statementTokens !== 1) reject('COPY inside a statement');
      return true;
    }

    if (this.identifierCount === 0) this.identifiers = ['', '', '', ''];
    if (['create', 'function', 'procedure', 'or', 'replace'].includes(lower) && this.identifierCount < 4) {
      this.identifiers[this.identifierCount] = lower[0];
    }
    this.identifierCount++;
    const [first, second, third, fourth] = this.identifiers;
    const inRoutine =
      first === 'c' &&
      (second === 'f' || second === 'p' || (second === 'o' && third === 'r' && (fourth === 'f' || fourth === 'p')));
    if (inRoutine && this.parenDepth === 0) {
      if (lower === 'begin') this.beginDepth++;
      else if (lower === 'case' && this.beginDepth >= 1) this.beginDepth++;
      else if (lower === 'end' && this.beginDepth > 0) this.beginDepth--;
    }
    return false;
  }
}

// Long names of mysql/mariadb client commands (`\h` lists them). Only `use` and `delimiter`
// appear in mysqldump output.
const MYSQL_COMMANDS = new Set([
  '?', 'charset', 'clear', 'connect', 'delimiter', 'edit', 'ego', 'exit', 'go', 'help',
  'nopager', 'notee', 'nowarning', 'pager', 'print', 'prompt', 'query_attributes', 'quit',
  'rehash', 'resetconnection', 'sandbox', 'source', 'ssl_session_data_print', 'status',
  'system', 'tee', 'use', 'warnings',
]);
const MYSQL_DELIMITERS = new Set([';', ';;', '$$', '//']);
// mariadb-dump's first line turns on the client's sandbox mode; MySQL clients see a comment.
const MARIADB_SANDBOX = /^\/\*M!999999\\- enable the sandbox mode \*\/\s*$/;
// Modes that make the client read `\` or `"` differently (ANSI and the DB2/MSSQL/... sets
// include ANSI_QUOTES).
const MYSQL_UNSAFE_MODES = new Set([
  'NO_BACKSLASH_ESCAPES', 'ANSI_QUOTES', 'ANSI', 'DB2', 'MAXDB', 'MSSQL', 'ORACLE', 'POSTGRESQL',
]);
const MYSQL_MODE_ASSIGN = String.raw`(?:@(?:OLD|SAVED)_SQL_MODE\s*:?=\s*@@SQL_MODE|SQL_MODE\s*:?=\s*(?:'[A-Z0-9_,]*'|@(?:OLD|SAVED)_SQL_MODE))`;
// The sql_mode statements mysqldump writes (header/footer, around routines and triggers).
const MYSQL_MODE_STATEMENT = new RegExp(`^SET\\s+${MYSQL_MODE_ASSIGN}(?:\\s*,\\s*${MYSQL_MODE_ASSIGN})*$`);
const MYSQL_WORD = /[A-Za-z0-9_$\x80-\xff]+/y;
const MYSQL_STRING_STOP = { "'": /['\\]/g, '"': /["\\]/g } as const;

/**
 * Follows the mysql/mariadb client's add_line(): quotes, comments, `/*!` version comments and
 * the delimiter. Rejects `\x` commands outside strings and statements or lines that start with
 * a client command name. The session starts without NO_BACKSLASH_ESCAPES/ANSI_QUOTES and the
 * dump may not turn them on, so the client keeps reading strings the way this filter does.
 */
class MysqlLineFilter implements LineFilter {
  prelude = [
    "SET SESSION sql_mode = TRIM(BOTH ',' FROM REPLACE(REPLACE(CONCAT(',', @@SESSION.sql_mode, ','), ',NO_BACKSLASH_ESCAPES,', ','), ',ANSI_QUOTES,', ','));",
  ];
  private state: 'code' | 'comment' | "'" | '"' | '`' = 'code';
  private versionComment = false;
  private delimiter = ';';
  private statement = '';

  line(text: string): string[] {
    if (text.includes('\0')) reject('NUL byte');
    const statementEmpty = this.statement.trim() === '';
    if (this.state === 'code' && !this.versionComment && statementEmpty) {
      if (MARIADB_SANDBOX.test(text)) {
        // MariaDB clients add the rest of this comment to the next statement.
        this.statement = '/*M!999999 */';
        return [text];
      }
      const name = text.trim().split(/\s/, 1)[0].toLowerCase();
      if (MYSQL_COMMANDS.has(name) && (name === 'delimiter' || !text.includes(this.delimiter))) {
        // The client runs the whole line as a command without parsing it as SQL.
        const args = text.trim().split(/\s+/).slice(1);
        if (name === 'delimiter' && args.length === 1 && MYSQL_DELIMITERS.has(args[0])) {
          this.delimiter = args[0];
          return [text];
        }
        if (name === 'use' && args.length <= 1 && !text.includes('\\')) return [text];
        reject(`client command ${name}`);
      }
    }

    const s = `${text}\n`;
    let i = 0;
    while (i < s.length) {
      const c = s[i];
      if (this.state === 'comment') {
        const end = s.indexOf('*/', i);
        i = end === -1 ? s.length : end + 2;
        if (end !== -1) this.state = 'code';
      } else if (this.state === "'" || this.state === '"') {
        const stop = MYSQL_STRING_STOP[this.state];
        stop.lastIndex = i;
        const m = stop.exec(s);
        const end = m ? m.index + (m[0] === '\\' ? 2 : 1) : s.length;
        if (m && m[0] !== '\\') this.state = 'code';
        this.statement += s.slice(i, end);
        i = end;
      } else if (this.state === '`') {
        const end = s.indexOf('`', i);
        const next = end === -1 ? s.length : end + 1;
        if (end !== -1) this.state = 'code';
        this.statement += s.slice(i, next);
        i = next;
      } else if (c === '\\') {
        reject('mysql client command');
      } else if (s.startsWith(this.delimiter, i)) {
        this.endStatement();
        i += this.delimiter.length;
      } else if (c === '#' || (c === '-' && s[i + 1] === '-' && /\s/.test(s[i + 2] ?? ''))) {
        i = s.length;
      } else if (c === '/' && s[i + 1] === '*') {
        if (this.versionComment) reject('comment inside a version comment');
        if (s[i + 2] === '!') {
          this.versionComment = true;
          this.statement += '/*!';
          i += 3;
        } else if (s.startsWith('M!', i + 2) || s[i + 2] === '+') {
          // MariaDB runs `/*M!` and newer clients `/*+` as SQL, other clients skip them:
          // only accept them when both readings agree.
          const end = s.indexOf('*/', i + 2);
          const body = end === -1 ? '' : s.slice(i + 2, end);
          if (end === -1 || /['"`\\#]|--|\/\*/.test(body) || body.includes(this.delimiter)) {
            reject('unsupported comment');
          }
          this.statement += s.slice(i, end + 2);
          i = end + 2;
        } else {
          this.state = 'comment';
          i += 2;
        }
      } else if (c === '*' && s[i + 1] === '/' && this.versionComment) {
        this.versionComment = false;
        this.statement += '*/';
        i += 2;
      } else if (/[A-Za-z_]/.test(c)) {
        MYSQL_WORD.lastIndex = i;
        const word = MYSQL_WORD.exec(s)![0];
        // Newer clients act on `delimiter` anywhere in a statement.
        if (word.toLowerCase() === 'delimiter') reject('DELIMITER inside a statement');
        this.statement += word;
        i += word.length;
      } else {
        if (c === "'" || c === '"' || c === '`') this.state = c;
        if (this.statement !== '' || !/\s/.test(c)) this.statement += c;
        i++;
      }
    }
    return [text];
  }

  private endStatement(): void {
    const raw = this.statement;
    this.statement = '';
    // At the delimiter the client checks whether the statement is one of its commands.
    const name = raw.trim().split(/\s/, 1)[0].toLowerCase();
    if (MYSQL_COMMANDS.has(name) && name !== 'use') reject(`client command ${name}`);
    const sql = raw
      .replace(/\/\*M?!\d*/g, ' ')
      .replace(/\*\//g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .toUpperCase();
    // Dynamic SQL could change sql_mode behind the filter's back.
    if (/^(PREPARE|EXECUTE)\b/.test(sql)) reject('PREPARE/EXECUTE');
    if (sql.includes('SQL_MODE')) {
      const modes = [...sql.matchAll(/'([^']*)'/g)].flatMap((m) => m[1].split(','));
      if (!MYSQL_MODE_STATEMENT.test(sql) || modes.some((mode) => MYSQL_UNSAFE_MODES.has(mode.trim()))) {
        reject('sql_mode change');
      }
    }
  }
}

/** Streams a plain SQL dump through the dialect's filter; fails with an i18n-ready SqlImportError. */
export class SQLFilterTransform extends Transform {
  private readonly lines: LineFilter;
  private pending: string[] = [];
  private lineCount = 0;
  private started = false;

  constructor(dialect: DumpDialect) {
    super();
    this.lines = dialect === 'postgres' ? new PostgresLineFilter() : new MysqlLineFilter();
  }

  _transform(chunk: Buffer, _encoding: BufferEncoding, callback: TransformCallback): void {
    const text = chunk.toString('latin1');
    const end = text.lastIndexOf('\n');
    if (end === -1) {
      this.pending.push(text);
      callback();
      return;
    }
    const lines = (this.pending.join('') + text.slice(0, end)).split('\n');
    this.pending = [text.slice(end + 1)];
    this.run(lines, true, callback);
  }

  _flush(callback: TransformCallback): void {
    const rest = this.pending.join('');
    this.run(rest ? [rest] : [], false, (error) => {
      if (!error) logger.info('SQL filter completed', { totalLines: this.lineCount });
      callback(error);
    });
  }

  private run(lines: string[], newline: boolean, callback: TransformCallback): void {
    const out: string[] = [];
    if (!this.started) {
      this.started = true;
      out.push(...this.lines.prelude);
    }
    try {
      for (const line of lines) {
        this.lineCount++;
        out.push(...this.lines.line(line));
      }
    } catch (error) {
      if (!(error instanceof Rejected)) {
        callback(error as Error);
        return;
      }
      logger.warn('SQL import rejected', { line: this.lineCount, reason: error.message });
      callback(
        new SqlImportError(
          `Import rejected: line ${this.lineCount} contains a client command or a construct the import does not allow (${error.message})`,
          'db.importClientCommandRejected',
          { line: this.lineCount }
        )
      );
      return;
    }
    if (out.length > 0) this.push(Buffer.from(out.join('\n') + (newline ? '\n' : ''), 'latin1'));
    callback();
  }
}

/** Runs the whole dump through the filter without importing, so a rejected file changes nothing. */
export async function assertSafeSqlDump(inputPath: string, compressed: boolean, dialect: DumpDialect): Promise<void> {
  const sink = new Writable({ write: (_chunk, _encoding, done) => done() });
  const source = fs.createReadStream(inputPath);
  const filter = new SQLFilterTransform(dialect);
  await (compressed ? pipeline(source, createGunzip(), filter, sink) : pipeline(source, filter, sink));
}
