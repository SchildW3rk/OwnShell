import * as fs from 'fs';
import { Transform, TransformCallback, Writable } from 'stream';
import { pipeline } from 'stream/promises';
import { createGunzip } from 'zlib';
import { logger } from '../../logger';
import { SqlImportError } from './sqlite-runner';
import { ClientOutputError } from './types';

/*
 * psql and the mysql/mariadb clients run their own commands from the input (`\!`, `system`,
 * `\o`, `\copy ... program`, backtick arguments, ...), so an imported dump could run programs as
 * the user. These filters mirror how each client tokenizes its input and reject any dump that
 * could reach a client command, on every import path (local, SSH, Docker). Where the client
 * could read the input in more than one way (server settings like standard_conforming_strings
 * or NO_BACKSLASH_ESCAPES, client encodings), the setting is pinned on a line of its own or the
 * ambiguous construct is rejected; the filter never changes the dump's data. Data is decoded as
 * latin1 so every byte passes through unchanged, and no single line may grow past
 * SQL_FILTER_LIMITS.maxLineBytes.
 */

export type DumpDialect = 'postgres' | 'mysql';

interface LineFilter {
  /** Lines sent before the dump. */
  prelude: string[];
  /** Lines to send for one input line (without its newline); throws to reject the dump. */
  line(text: string): string[];
}

class Rejected extends Error {
  constructor(
    reason: string,
    readonly i18nKey = 'db.importClientCommandRejected'
  ) {
    super(reason);
  }
}
const reject = (reason: string): never => {
  throw new Rejected(reason);
};

// psqlscan.l: space is [ \t\n\r\f] (\v only since psql 16, so it is rejected), newline [\n\r].
const PG_SPACE = /[ \t\n\r\f]/;
const PG_IDENT_START = /[A-Za-z_\x80-\xff]/;
const PG_IDENT_CHAR = /[A-Za-z0-9_$\x80-\xff]/;
const PG_IDENT = /[A-Za-z0-9_$\x80-\xff]*/y;
const PG_NUMBER = /\d+(\.\d*)?([eE][+-]?\d+)?/y;
const PG_DOLLAR = /\$([A-Za-z_\x80-\xff][A-Za-z0-9_\x80-\xff]*)?\$/y;
const PG_QUOTE_STOP = /['\\]/g;
/*
 * Lines pg_dump writes that must not reach psql: they switch databases or owners. psql runs with
 * ON_ERROR_STOP=1, so an owner the target server lacks would stop the import; pg_dump writes each
 * `ALTER <object> ... OWNER TO` on one line. pg_dump 17 writes `SET transaction_timeout = 0`,
 * which older servers reject; 0 is the default anyway.
 */
const PG_STRIPPED = [
  /^\\restrict\b/i,
  /^\\unrestrict\b/i,
  /^\\connect\b/i,
  /^DROP DATABASE\b/i,
  /^CREATE DATABASE\b/i,
  /^ALTER\b.*\sOWNER TO (?:[A-Za-z_][\w$]*|"(?:[^"]|"")*");$/i,
  /^SET transaction_timeout = 0;$/i,
];
/*
 * psql takes standard_conforming_strings (as the server last reported it) when it starts scanning a
 * line, and a literal keeps the reading it opened with, also over later lines. When the
 * dump declared it on (pg_dump always writes the exact line below), the filter sends PG_SCS_PIN on
 * its own line before a statement whose first line holds `'...\'` in a plain literal (a COMMENT or
 * value ending in a backslash): psql then reads that line, and the following lines until a
 * statement ends, with the setting on, however dynamic SQL may have changed it, and so does the
 * filter. It only repeats what the dump declared. Without the declaration, in E'' literals and on
 * lines psql scans after another statement ran, `\'` is still rejected.
 */
const PG_SCS_ON = /^SET\s+(?:SESSION\s+)?standard_conforming_strings\s*(?:=|TO)\s*(?:on|'on'|true)\s*;$/i;
const PG_SCS_CHANGE = /standard_conforming_strings|\bRESET\s+ALL\b|\bDISCARD\b/i;
const PG_SCS_PIN = 'SET standard_conforming_strings = on;';
/*
 * psql scans a line in the client encoding the server last reported. In SJIS, BIG5, GBK, GB18030,
 * UHC, JOHAB and SHIFT_JIS_2004 (client-only encodings) it takes any byte after a lead byte as part
 * of the character, also a quote or backslash: `\x81'` hides the quote. Server encodings scan byte
 * by byte, like this filter, and ASCII-only lines read the same in every encoding. So the filter
 * sends `SET client_encoding = '<declared encoding, UTF8 if none>';` on its own line before a
 * statement's first line when that line holds a non-ASCII byte or the statement goes on to later
 * lines; psql scans until the statement ends in that encoding, whatever dynamic SQL set before. A dump that
 * declares a client-only encoding is rejected, and so is non-ASCII text psql scans after another
 * statement ran on the same line (no pin can go there). The data is not checked for valid UTF-8:
 * psql scans it byte by byte either way, and the server rejects invalid bytes.
 */
const PG_ENCODING_SET = /^SET\s+(?:SESSION\s+)?(?:client_encoding\s*(?:=|TO)\s*|NAMES\b\s*)('?)([\w-]*)\1\s*;$/i;
// Server encodings and their aliases, as PostgreSQL compares them (lower case, letters and digits).
const PG_SAFE_ENCODINGS = new Set([
  'sqlascii', 'utf8', 'unicode', 'eucjp', 'euccn', 'euckr', 'euctw', 'eucjis2004', 'muleinternal',
  'latin1', 'latin2', 'latin3', 'latin4', 'latin5', 'latin6', 'latin7', 'latin8', 'latin9', 'latin10',
  'iso88591', 'iso88592', 'iso88593', 'iso88594', 'iso88595', 'iso88596', 'iso88597', 'iso88598',
  'iso88599', 'iso885910', 'iso885913', 'iso885914', 'iso885915', 'iso885916',
  'win1250', 'win1251', 'win1252', 'win1253', 'win1254', 'win1255', 'win1256', 'win1257', 'win1258',
  'windows1250', 'windows1251', 'windows1252', 'windows1253', 'windows1254', 'windows1255',
  'windows1256', 'windows1257', 'windows1258', 'win866', 'windows866', 'win874', 'windows874',
  'alt', 'win', 'abc', 'tcvn', 'tcvn5712', 'vscii', 'koi8', 'koi8r', 'koi8u',
]);
const PG_NON_ASCII = /[\x80-\xff]/;
const PG_COPY_FROM_STDIN = /^[ \t\r\f]*COPY[ \t\r\f][\s\S]*[ \t\r\f]FROM[ \t\r\f]+STDIN[ \t\r\f]*;$/i;

/**
 * How psql scans a quoted literal: 'plain' ('...' and N'...') depends on standard_conforming_strings,
 * 'e' (E'...') always reads backslash escapes, 'u' (U&'...') and 'bx' (B'...', X'...') never do.
 * In 'plain' and 'e' literals a quote right after a backslash ends the literal or not depending
 * on standard_conforming_strings. The dump can change it, also from dynamic SQL the filter cannot
 * follow (set_config, DO, functions, triggers), so such a literal is rejected, with one exception:
 * see PG_SCS_PIN. Any other quote ends (or, doubled, continues) the literal in every mode; the
 * client encoding is pinned (see PG_ENCODING_SET).
 */
type PgQuote = 'plain' | 'e' | 'u' | 'bx';

/**
 * Follows psql's lexer (psqlscan.l): quotes, dollar quotes, nested comments and its statement
 * end rule (parentheses, CREATE FUNCTION ... BEGIN ATOMIC). Outside quotes nothing may start a
 * meta-command or a `:variable` expansion. COPY ... FROM stdin data passes unchanged; psql would
 * read that data as commands if the COPY failed, which psql's ON_ERROR_STOP=1 (command-builders)
 * prevents: the first error ends the restore.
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
  private quote: PgQuote = 'plain';
  /** The dump set standard_conforming_strings = on and nothing visibly changed it since. */
  private scsOn = false;
  /** psql scans this line with standard_conforming_strings on: PG_SCS_PIN ran and no statement since. */
  private pinned = false;
  /** The client encoding the dump declared, repeated by the pin. */
  private encoding = 'UTF8';
  /** psql scans this line in `encoding`: the pin ran and no statement since. */
  private encodingPinned = false;

  line(text: string): string[] {
    if (text.includes('\0')) reject('NUL byte');
    if (this.copyData) {
      if (text === '\\.' || text === '\\.\r') {
        this.copyData = false;
        return [text];
      }
      return [text];
    }
    // These lines are short; the length cap keeps the patterns linear on huge lines. An empty
    // line keeps psql's line numbers (in its error messages) equal to the file's.
    if (this.state === 'code' && text.length < 4096 && PG_STRIPPED.some((pattern) => pattern.test(text.trim()))) {
      return [''];
    }

    const startsInCode = this.state === 'code';
    const startsClean = startsInCode && this.statementTokens === 0 && this.parenDepth === 0 && this.beginDepth === 0;
    if (PG_SCS_CHANGE.test(text)) this.scsOn = startsClean && PG_SCS_ON.test(text.trim());
    const declared = startsClean && text.length < 4096 ? PG_ENCODING_SET.exec(text.trim()) : null;
    if (declared) {
      if (!PG_SAFE_ENCODINGS.has(declared[2].toLowerCase().replace(/[^a-z0-9]/g, ''))) {
        throw new Rejected('client-only encoding', 'db.importClientEncoding');
      }
      this.encoding = declared[2];
    }
    // PG_SCS_PIN can go right before this line.
    const canPin = startsClean && this.scsOn;
    let pinHere = false;
    let ended = false;
    const s = `${text}\n`;
    let lineTokens = 0;
    let copy = false;
    let prefixAt = -1;
    let prefix: PgQuote = 'plain';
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
          // psql reads '' as a quote inside the literal, except after B'' / X'' (a new literal).
          if (s[m.index + 1] === "'" && this.quote !== 'bx') {
            i = m.index + 2;
          } else {
            this.state = 'code';
            i = m.index + 1;
          }
        } else {
          // See PgQuote: `\'` is read differently depending on server settings.
          let j = m.index;
          while (s[j] === '\\') j++;
          if (s[j] === "'" && (this.quote === 'plain' || this.quote === 'e')) {
            if (this.quote === 'e' || !(this.pinned || canPin)) {
              throw new Rejected('backslash before a quote', 'db.importBackslashQuote');
            }
            // standard_conforming_strings is on: the backslashes are data, the quote is a quote.
            pinHere = !this.pinned;
          }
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
        // A comment ends at CR as well as LF; psql scans on after a CR.
        i += 2;
        while (s[i] !== '\n' && s[i] !== '\r') i++;
      } else if (c === '/' && s[i + 1] === '*') {
        this.state = 'comment';
        this.commentDepth = 1;
        i += 2;
      } else {
        lineTokens++;
        this.statementTokens++;
        if (c === '\\') reject('psql meta-command');
        const code = c.charCodeAt(0);
        if (code < 0x20 || code === 0x7f) reject('control character');
        if (c === "'") {
          this.state = 'quote';
          this.quote = prefixAt === i ? prefix : 'plain';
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
          else if (PG_IDENT_START.test(s[i + 1]) || s[i + 1] === "'" || s[i + 1] === '"') reject('psql variable');
          else i++;
        } else if (c >= '0' && c <= '9') {
          PG_NUMBER.lastIndex = i;
          i += PG_NUMBER.exec(s)![0].length;
          // psql versions split `1end`, `0x1F`, `1_000` or `1$a$` differently.
          if (PG_IDENT_CHAR.test(s[i])) reject('ambiguous number');
        } else if (PG_IDENT_START.test(c)) {
          PG_IDENT.lastIndex = i + 1;
          const word = s.slice(i, i + 1 + PG_IDENT.exec(s)![0].length);
          i += word.length;
          const next = s[i];
          // E'', B'', X'', N'' and U&'' / U&"" prefixes are part of the literal, not words.
          if (/^[ebxn]$/i.test(word) && next === "'") {
            prefixAt = i;
            prefix = /^e$/i.test(word) ? 'e' : /^n$/i.test(word) ? 'plain' : 'bx';
          } else if (/^u$/i.test(word) && next === '&' && (s[i + 1] === "'" || s[i + 1] === '"')) {
            prefixAt = i + 1;
            prefix = 'u';
          } else copy = this.word(word, lineTokens === 1 && startsInCode) || copy;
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
            ended = true;
            if (copy) {
              if (s.slice(i).trim() !== '' || !PG_COPY_FROM_STDIN.test(text.slice(0, i))) {
                reject('COPY other than COPY ... FROM stdin');
              }
              this.copyData = true;
              return this.finishLine(text, pinHere, ended, startsClean);
            }
          }
        } else i++;
      }
    }
    if (copy) reject('COPY other than COPY ... FROM stdin');
    // A literal that goes on to the next line may hold `\'` there too.
    if (canPin && !ended && this.state === 'quote' && this.quote === 'plain') pinHere = !this.pinned;
    return this.finishLine(text, pinHere, ended, startsClean);
  }

  /**
   * Adds the pin line (encoding, and PG_SCS_PIN when `scsPin`) where needed. psql runs the
   * statements that ended on this line before it scans the next one.
   */
  private finishLine(text: string, scsPin: boolean, ended: boolean, startsClean: boolean): string[] {
    const endsClean = this.state === 'code' && this.statementTokens === 0 && this.parenDepth === 0 && this.beginDepth === 0;
    const encodingPin = !this.encodingPinned && (PG_NON_ASCII.test(text) || (startsClean && !ended && !endsClean));
    if (encodingPin && !startsClean) throw new Rejected('non-ASCII text after a statement', 'db.importEncodingLine');
    const pin = scsPin || encodingPin;
    this.encodingPinned = (this.encodingPinned || pin) && !ended;
    this.pinned = (this.pinned || scsPin) && !ended;
    if (!pin) return [text];
    return [`SET client_encoding = '${this.encoding}';${scsPin ? ` ${PG_SCS_PIN}` : ''}`, text];
  }

  /** Mirrors psql's BEGIN ... END tracking; returns true when the word starts a COPY. */
  private word(word: string, firstOnLine: boolean): boolean {
    const lower = word.toLowerCase();
    // Only a statement that starts with COPY can put psql into COPY mode (the server asks for the
    // data); elsewhere `copy` is a plain word, such as a column name. Allow just the one-line form
    // pg_dump writes, where data starts on the next line.
    if (lower === 'copy' && this.statementTokens === 1) {
      if (!firstOnLine) reject('COPY inside a line');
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
// Bytes a client may skip before a command name (my_isspace differs per client charset).
const MYSQL_LEADING_SPACE = /^[\0-\x20\x7f-\xa0\xff]+/;
const MYSQL_WORD_START = /[^\0-\x20\x7f-\xa0\xff]/;
// latin1_swedish_ci weight of each byte 0xC0-0xFF as a letter ('.' = not a letter): the clients
// compare command names (and `delimiter `) with these weights, so `ßystem` is `system` too.
const LATIN1_LETTERS = 'AAAA...CEEEEIIIIDNOOOO...UUUYY.SAAAA...CEEEEIIIIDNOOOO...UUUYY..';
// A statement head this long is kept for the checks; a longer statement may not touch sql_mode.
const MYSQL_STATEMENT_HEAD = 64 * 1024;

/** Upper-cases ASCII letters and folds accented latin1 letters the way the mysql clients do. */
function latin1Fold(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    out += code >= 0xc0 ? LATIN1_LETTERS[code - 0xc0] : code >= 0x61 && code <= 0x7a ? String.fromCharCode(code - 32) : text[i];
  }
  return out;
}

/** `delimiter` in every spelling the clients' latin1 folding reads as DELIMITER (no per-word copy). */
const MYSQL_DELIMITER_WORD = new RegExp(
  [...'DELIMITER']
    .map((letter) => {
      const bytes = Array.from({ length: 256 }, (_, code) => String.fromCharCode(code));
      return `[${bytes.filter((c) => latin1Fold(c) === letter).join('')}]`;
    })
    .join('')
);

/** The client command a line or statement starts with, as find_command() would see it ('' if none). */
function mysqlCommandName(text: string): string {
  const start = text.search(MYSQL_WORD_START);
  const head = start === -1 ? '' : latin1Fold(text.slice(start, start + 32));
  const name = /^[A-Z_?]+/.exec(head)?.[0].toLowerCase() ?? '';
  return MYSQL_COMMANDS.has(name) ? name : '';
}

/**
 * Follows the mysql/mariadb client's add_line(): quotes, comments, `/*!` version comments and
 * the delimiter. Rejects `\x` commands outside strings and statements or lines that start with
 * a client command name (compared with the clients' latin1 folding). The session starts without
 * NO_BACKSLASH_ESCAPES/ANSI_QUOTES and the dump may not turn them on, so the client keeps reading
 * strings the way this filter does. The client runs with --default-character-set=utf8mb4 (see
 * command-builders), so no multibyte character can hide a backslash or quote from it; only its
 * `charset` command changes that, SET NAMES / character_set_client do not (mysql 8.4, MariaDB 11.4).
 *
 * Older clients ignore --loose-sandbox / --loose-system-command=0; that is fine because this
 * filter alone keeps every client command and LOAD DATA LOCAL out, the switches are only a
 * second layer.
 */
class MysqlLineFilter implements LineFilter {
  prelude = [
    "SET SESSION sql_mode = TRIM(BOTH ',' FROM REPLACE(REPLACE(CONCAT(',', @@SESSION.sql_mode, ','), ',NO_BACKSLASH_ESCAPES,', ','), ',ANSI_QUOTES,', ','));",
  ];
  private state: 'code' | 'comment' | "'" | '"' | '`' = 'code';
  private versionComment = false;
  private delimiter = ';';
  private firstLine = true;
  /** Head of the current statement (at most MYSQL_STATEMENT_HEAD characters). */
  private statement = '';
  private truncated = false;
  /** The statement names sql_mode outside string literals. */
  private sqlMode = false;
  /** A `;` outside string literals that is not the delimiter: the server may run a second statement. */
  private semicolon = false;
  /** Last non-space character added, to spot quoted user variables (@'name'). */
  private prev = '';
  /** The open quote is an identifier or a variable name, not data. */
  private quotedName = false;

  line(text: string): string[] {
    if (text.includes('\0')) reject('NUL byte');
    // The client skips a UTF-8 BOM on its first line, which is the prelude here: drop it.
    if (this.firstLine) {
      this.firstLine = false;
      text = text.replace(/^\xef\xbb\xbf/, '');
    }
    const statementEmpty = this.statement.trim() === '';
    if (this.state === 'code' && !this.versionComment && statementEmpty) {
      if (MARIADB_SANDBOX.test(text)) {
        // MariaDB clients add the rest of this comment to the next statement.
        this.statement = '/*M!999999 */';
        return [text];
      }
      const name = mysqlCommandName(text);
      if (name && (name === 'delimiter' || !text.includes(this.delimiter))) {
        // The client runs the whole line as a command without parsing it as SQL. Accept only the
        // plain ASCII spelling, split on space/tab as the client does (it drops a trailing CR).
        const lead = text.replace(MYSQL_LEADING_SPACE, '');
        const rest = lead.slice(name.length).replace(/\r$/, '');
        const args = rest.split(/[ \t]+/).filter(Boolean);
        const plain = lead.slice(0, name.length).toLowerCase() === name && /^([ \t]|$)/.test(rest);
        if (plain && name === 'delimiter' && args.length === 1 && MYSQL_DELIMITERS.has(args[0])) {
          this.delimiter = args[0];
          return [text];
        }
        if (plain && name === 'use' && args.length <= 1 && !text.includes('\\')) return [text];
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
        this.add(s.slice(i, end), this.quotedName);
        i = end;
      } else if (this.state === '`') {
        const end = s.indexOf('`', i);
        const next = end === -1 ? s.length : end + 1;
        if (end !== -1) this.state = 'code';
        this.add(s.slice(i, next));
        i = next;
      } else if (c === '\\') {
        reject('mysql client command');
      } else if (s.startsWith(this.delimiter, i)) {
        this.endStatement();
        i += this.delimiter.length;
      } else if (c === '#' || (c === '-' && s[i + 1] === '-' && this.dashComment(s[i + 2]))) {
        // The server reads a comment as a space: `LOAD#\nDATA` is `LOAD DATA`.
        if (this.statement) this.add(' ');
        i = s.length;
      } else if (c === '/' && s[i + 1] === '*') {
        if (this.versionComment) reject('comment inside a version comment');
        if (s[i + 2] === '!') {
          this.versionComment = true;
          this.add('/*!');
          i += 3;
        } else if (s.startsWith('M!', i + 2) || s[i + 2] === '+') {
          // MariaDB runs `/*M!` and newer clients `/*+` as SQL, other clients skip them:
          // only accept them when both readings agree.
          const end = s.indexOf('*/', i + 2);
          const body = end === -1 ? '' : s.slice(i + 2, end);
          if (end === -1 || /['"`\\#]|--|\/\*/.test(body) || body.includes(this.delimiter)) {
            reject('unsupported comment');
          }
          this.add(s.slice(i, end + 2));
          i = end + 2;
        } else {
          if (this.statement) this.add(' ');
          this.state = 'comment';
          i += 2;
        }
      } else if (c === '*' && s[i + 1] === '/' && this.versionComment) {
        this.versionComment = false;
        this.add('*/');
        i += 2;
      } else if (/[A-Za-z_\x80-\xff]/.test(c)) {
        MYSQL_WORD.lastIndex = i;
        const word = MYSQL_WORD.exec(s)![0];
        // Clients act on `delimiter ` anywhere outside strings, also in the middle of a word.
        if (MYSQL_DELIMITER_WORD.test(word)) reject('DELIMITER inside a statement');
        this.add(word);
        i += word.length;
      } else {
        if (c === "'" || c === '"' || c === '`') {
          this.state = c;
          this.quotedName = c === '`' || this.prev === '@';
        }
        if (this.statement !== '' || !/\s/.test(c)) this.add(c);
        i++;
      }
    }
    return [text];
  }

  /** `--` starts a comment only before whitespace; a non-ASCII byte depends on the client charset. */
  private dashComment(next: string | undefined): boolean {
    if (next === undefined || /[ \t\n\v\f\r]/.test(next)) return true;
    if (next >= '\x80') reject('ambiguous comment');
    return false;
  }

  /** Adds to the statement head; `code` pieces are searched for sql_mode. */
  private add(piece: string, code = true): void {
    const room = MYSQL_STATEMENT_HEAD - this.statement.length;
    if (piece.length > room) this.truncated = true;
    if (room > 0) this.statement += piece.slice(0, room);
    if (code && /sql_mode/i.test(piece)) this.sqlMode = true;
    if (code && piece.includes(';')) this.semicolon = true;
    if (/\S/.test(piece)) this.prev = piece[piece.length - 1];
  }

  private endStatement(): void {
    const { statement: raw, truncated, sqlMode, semicolon } = this;
    this.statement = '';
    this.truncated = false;
    this.sqlMode = false;
    this.semicolon = false;
    this.prev = '';
    // At the delimiter the client checks whether the statement is one of its commands.
    const name = mysqlCommandName(raw);
    if (name && name !== 'use') reject(`client command ${name}`);
    const sql = raw
      .replace(/\/\*M?!\d*/g, ' ')
      .replace(/\*\//g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .toUpperCase();
    // Dynamic SQL could change sql_mode behind the filter's back.
    if (/^(PREPARE|EXECUTE)\b/.test(sql)) reject('PREPARE/EXECUTE');
    // LOAD DATA/XML LOCAL makes the client send a file the server names; --local-infile=0 is the
    // second layer. mysqldump never writes LOAD statements.
    if (/^LOAD\b/.test(sql)) reject('LOAD DATA');
    // A sql_mode column (CREATE TABLE, INSERT, ...) is no setting: a single statement that starts
    // with these words outside any comment cannot change the session's sql_mode (stored routines
    // and triggers it fires restore theirs).
    const dataStatement = !semicolon && /^(?:INSERT|REPLACE|(?:CREATE|ALTER)\s+TABLE)\b/i.test(raw);
    if (sqlMode && !dataStatement) {
      const modes = [...sql.matchAll(/'([^']*)'/g)].flatMap((m) => m[1].split(','));
      if (truncated || !MYSQL_MODE_STATEMENT.test(sql) || modes.some((mode) => MYSQL_UNSAFE_MODES.has(mode.trim()))) {
        reject('sql_mode change');
      }
    }
  }
}

/** Longest line the filter holds in memory (a JS string cannot exceed ~512 Mi characters). */
export const SQL_FILTER_LIMITS = { maxLineBytes: 128 * 1024 * 1024 };

/** Streams a plain SQL dump through the dialect's filter; fails with an i18n-ready SqlImportError. */
export class SQLFilterTransform extends Transform {
  private readonly lines: LineFilter;
  private pending: string[] = [];
  private pendingLength = 0;
  private lineCount = 0;
  private started = false;

  constructor(
    dialect: DumpDialect,
    private readonly limits = SQL_FILTER_LIMITS
  ) {
    super();
    this.lines = dialect === 'postgres' ? new PostgresLineFilter() : new MysqlLineFilter();
  }

  _transform(chunk: Buffer, _encoding: BufferEncoding, callback: TransformCallback): void {
    const text = chunk.toString('latin1');
    const end = text.lastIndexOf('\n');
    if (end === -1) {
      this.pending.push(text);
      this.pendingLength += text.length;
      if (this.pendingLength > this.limits.maxLineBytes) callback(this.lineTooLong(this.lineCount + 1));
      else callback();
      return;
    }
    const lines = (this.pending.join('') + text.slice(0, end)).split('\n');
    this.pending = [text.slice(end + 1)];
    this.pendingLength = this.pending[0].length;
    this.run(lines, true, callback);
  }

  _flush(callback: TransformCallback): void {
    const rest = this.pending.join('');
    this.run(rest ? [rest] : [], false, (error) => {
      if (!error) logger.info('SQL filter completed', { totalLines: this.lineCount });
      callback(error);
    });
  }

  private lineTooLong(line: number): SqlImportError {
    const mb = Math.round(this.limits.maxLineBytes / 1048576);
    logger.warn('SQL import rejected: line too long', { line });
    return new SqlImportError(`Import rejected: line ${line} is longer than ${mb} MB`, 'db.importLineTooLong', {
      line,
      mb,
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
        if (line.length > this.limits.maxLineBytes) {
          callback(this.lineTooLong(this.lineCount));
          return;
        }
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
          error.i18nKey,
          { line: this.lineCount }
        )
      );
      return;
    }
    if (out.length > 0) this.push(Buffer.from(out.join('\n') + (newline ? '\n' : ''), 'latin1'));
    callback();
  }
}

/**
 * psql (ON_ERROR_STOP=1: exit code 3) or mysql (`ERROR <code> (<state>) at line <n>`) stopped at an
 * SQL error. Its message can quote row data, so it goes only to the user (i18n param `detail`); the
 * log message holds the code and line. psql reading stdin prints no line number. Any other failure
 * (connection, login, missing tool) shows the client's text to the user and logs only the exit code.
 */
export function sqlRestoreError(type: string, stderr: string, exitCode: number | null): Error {
  const pg = type === 'postgres' && exitCode === 3;
  const my = type === 'mysql' ? /^ERROR (\d+) \(([0-9A-Z]{5})\) at line (\d+)/m.exec(stderr) : null;
  if (!pg && !my) {
    return new ClientOutputError(stderr || `Import failed with exit code ${exitCode}`, `Import failed with exit code ${exitCode}`);
  }
  const where = my ? `line ${my[3]}, ${my[1]} ${my[2]}` : 'psql';
  return new SqlImportError(
    `Import stopped by an SQL error (${where}, exit code ${exitCode})`,
    pg ? 'db.importSqlErrorPostgres' : 'db.importSqlError',
    { detail: stderr.trim().slice(0, 2000) }
  );
}

/** Runs the whole dump through the filter without importing, so a rejected file changes nothing. */
export async function assertSafeSqlDump(inputPath: string, compressed: boolean, dialect: DumpDialect): Promise<void> {
  const sink = new Writable({ write: (_chunk, _encoding, done) => done() });
  const source = fs.createReadStream(inputPath);
  const filter = new SQLFilterTransform(dialect);
  await (compressed ? pipeline(source, createGunzip(), filter, sink) : pipeline(source, filter, sink));
}
