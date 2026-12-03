export type PaletteKind =
  | 'action'
  | 'project'
  | 'ssh'
  | 'sftp'
  | 'database'
  | 'storage'
  | 'api'
  | 'snippet'
  | 'note';

export interface PaletteItem {
  id: string;
  kind: PaletteKind;
  title: string;
  detail?: string;
  /** Extra search words, e.g. the localized kind ('SSH', 'Datenbank'). */
  keywords?: string;
}

const MAX_RESULTS = 50;

function scoreField(field: string, token: string, weight: number): number {
  const index = field.indexOf(token);
  if (index < 0) return 0;
  if (field === token) return 100 * weight;
  if (index === 0) return 80 * weight;
  // Word start: "prod" matches "web-prod-1" and "Web Prod".
  if (/[\s\-_./@:]/.test(field[index - 1])) return 60 * weight;
  return 40 * weight;
}

function isSubsequence(field: string, token: string): boolean {
  let at = 0;
  for (const char of field) {
    if (char === token[at]) at += 1;
    if (at === token.length) return true;
  }
  return false;
}

function scoreItem(item: PaletteItem, tokens: string[]): number {
  const title = item.title.toLowerCase();
  const detail = item.detail?.toLowerCase() ?? '';
  const keywords = item.keywords?.toLowerCase() ?? '';
  let total = 0;
  for (const token of tokens) {
    const best = Math.max(
      scoreField(title, token, 1),
      scoreField(detail, token, 0.5),
      scoreField(keywords, token, 0.3),
      token.length > 1 && isSubsequence(title, token) ? 10 : 0
    );
    if (best === 0) return 0;
    total += best;
  }
  return total;
}

/** Every query word must match the title, detail or keywords; better matches rank first, ties keep input order. */
export function rankPaletteItems<T extends PaletteItem>(items: T[], query: string): T[] {
  const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return items.slice(0, MAX_RESULTS);

  return items
    .map((item, index) => ({ item, index, score: scoreItem(item, tokens) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, MAX_RESULTS)
    .map((entry) => entry.item);
}

export function isCommandPaletteShortcut(event: KeyboardEvent): boolean {
  // Cmd+K only: Ctrl+K stays with the shell (kill to end of line).
  return (
    event.metaKey &&
    !event.ctrlKey &&
    !event.altKey &&
    !event.shiftKey &&
    event.key.toLowerCase() === 'k'
  );
}

export interface QuickAddHost {
  connectionType: 'ssh' | 'sftp_only';
  username: string;
  hostname: string;
  port: string;
  label: string;
}

const HOST_TARGET =
  /^(?:(?:ssh|sftp):\/\/)?(?:([^@\s/]+)@)?(\[[0-9a-f:.]+\]|[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.?)(?::(\d{1,5}))?\/?$/i;

/**
 * Quick-add grammar: `[ssh|sftp] [user@]host[:port] [label …]`, or an `ssh://`/`sftp://` URL.
 * Without a user the host must look like an address (dot, IPv6 or localhost): `ssh prod` stays a search.
 * Only prefills the host form; nothing is saved or connected.
 */
export function parseQuickAddHost(query: string): QuickAddHost | null {
  const tokens = query.trim().split(/\s+/).filter(Boolean);
  const keyword = tokens[0]?.toLowerCase();
  const hasKeyword = keyword === 'ssh' || keyword === 'sftp';
  const target = hasKeyword ? tokens[1] : tokens[0];
  if (!target) return null;

  const match = HOST_TARGET.exec(target);
  if (!match) return null;
  const [, username = '', rawHost, port = '22'] = match;
  const isUrl = /^(ssh|sftp):\/\//i.test(target);
  if (!hasKeyword && !isUrl && !username) return null;
  if (!username && !/[.:]/.test(rawHost) && rawHost.toLowerCase() !== 'localhost') return null;
  const portNumber = Number(port);
  if (portNumber < 1 || portNumber > 65535) return null;

  const hostname = rawHost.replace(/^\[(.*)\]$/, '$1');
  const sftp = keyword === 'sftp' || /^sftp:\/\//i.test(target);
  const label = tokens.slice(hasKeyword ? 2 : 1).join(' ') || hostname;
  return {
    connectionType: sftp ? 'sftp_only' : 'ssh',
    username,
    hostname,
    port: String(portNumber),
    label,
  };
}
