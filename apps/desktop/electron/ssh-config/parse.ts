/**
 * Minimal ~/.ssh/config reader for the host import. Follows OpenSSH's rule that the first
 * value found for a keyword wins, walking every matching `Host` block in file order.
 * shortcut: `Include` and `Match` blocks are skipped (reported to the user); follow Include if people ask.
 */

export interface SshConfigEntry {
  alias: string;
  hostname: string;
  user: string;
  port: number;
  /** Absolute IdentityFile path, or null when ssh would fall back to the default keys. */
  identityFile: string | null;
  /** First ProxyJump hop as written (alias or [user@]host[:port]); null if none. */
  proxyJump: string | null;
  /** ProxyJump had more than one hop; only the first one can be imported. */
  multiHopJump: boolean;
}

export interface ParsedSshConfig {
  entries: SshConfigEntry[];
  skippedIncludes: number;
  skippedMatchBlocks: number;
}

interface Block {
  patterns: string[];
  options: Map<string, string>;
}

const KEYWORDS = new Set(['hostname', 'user', 'port', 'identityfile', 'proxyjump']);

function splitLine(line: string): [string, string] | null {
  const match = /^\s*([A-Za-z]+)\s*(?:=\s*|\s+)(.*)$/.exec(line);
  if (!match) return null;
  return [match[1].toLowerCase(), match[2].trim()];
}

function unquote(value: string): string {
  return value.length >= 2 && value.startsWith('"') && value.endsWith('"')
    ? value.slice(1, -1)
    : value;
}

function globToRegExp(glob: string): RegExp {
  const escaped = glob
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`, 'i');
}

function blockMatches(patterns: string[], alias: string): boolean {
  let matched = false;
  for (const pattern of patterns) {
    if (pattern.startsWith('!')) {
      if (globToRegExp(pattern.slice(1)).test(alias)) return false;
    } else if (globToRegExp(pattern).test(alias)) {
      matched = true;
    }
  }
  return matched;
}

function expandPath(
  value: string,
  home: string,
  tokens: { alias: string; hostname: string; user: string }
): string {
  // One pass so a value like %%h stays a literal "%h".
  const path = value.replace(/^~(?=\/|$)/, home).replace(/%([%dhnr])/g, (_, token: string) => {
    if (token === 'd') return home;
    if (token === 'h') return tokens.hostname;
    if (token === 'n') return tokens.alias;
    if (token === 'r') return tokens.user;
    return '%';
  });
  return path.startsWith('/') ? path : `${home}/.ssh/${path}`;
}

export function parseSshConfig(
  text: string,
  options: { home: string; defaultUser: string }
): ParsedSshConfig {
  const blocks: Block[] = [{ patterns: ['*'], options: new Map() }]; // options before any Host apply to all
  let skippedIncludes = 0;
  let skippedMatchBlocks = 0;
  let inMatch = false;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const parts = splitLine(line);
    if (!parts) continue;
    const [keyword, value] = parts;

    if (keyword === 'host') {
      inMatch = false;
      blocks.push({
        patterns: value.split(/\s+/).map(unquote).filter(Boolean),
        options: new Map(),
      });
    } else if (keyword === 'match') {
      inMatch = true;
      skippedMatchBlocks += 1;
    } else if (keyword === 'include') {
      skippedIncludes += 1;
    } else if (!inMatch && KEYWORDS.has(keyword)) {
      const block = blocks[blocks.length - 1];
      if (!block.options.has(keyword)) block.options.set(keyword, unquote(value));
    }
  }

  const aliases: string[] = [];
  for (const block of blocks.slice(1)) {
    for (const pattern of block.patterns) {
      if (!/[*?!]/.test(pattern) && !aliases.includes(pattern)) aliases.push(pattern);
    }
  }

  const entries = aliases.map((alias): SshConfigEntry => {
    const resolved = new Map<string, string>();
    for (const block of blocks) {
      if (!blockMatches(block.patterns, alias)) continue;
      for (const [keyword, value] of block.options) {
        if (!resolved.has(keyword)) resolved.set(keyword, value);
      }
    }
    const user = resolved.get('user') || options.defaultUser;
    const port = Number.parseInt(resolved.get('port') ?? '', 10);
    const jump = resolved.get('proxyjump');
    const hops =
      jump && jump.toLowerCase() !== 'none' ? jump.split(',').map((hop) => hop.trim()) : [];
    const identity = resolved.get('identityfile');
    const hostname = (resolved.get('hostname') ?? alias).replace(/%h/g, alias);
    return {
      alias,
      hostname,
      user,
      port: Number.isInteger(port) && port >= 1 && port <= 65535 ? port : 22,
      identityFile:
        identity && identity.toLowerCase() !== 'none'
          ? expandPath(identity, options.home, { alias, hostname, user })
          : null,
      proxyJump: hops[0] ?? null,
      multiHopJump: hops.length > 1,
    };
  });

  return { entries, skippedIncludes, skippedMatchBlocks };
}
