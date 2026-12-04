/** tmux-backed terminals: each terminal tab of a host gets its own stable session ownshell-<n>. */

export function lowestFreeNumber(used: Iterable<number>): number {
  const taken = new Set(used);
  let n = 1;
  while (taken.has(n)) n += 1;
  return n;
}

/** tmux session number per terminal tab, kept across reconnects of that tab. */
const tabNumbers = new Map<string, { hostId: string; n: number }>();

/** Number for this tab: its previous one, else the lowest one no other open tab of the host uses. */
export function tmuxNumberFor(tabId: string, hostId: string, openTabIds: Set<string>): number {
  const known = tabNumbers.get(tabId);
  if (known?.hostId === hostId) return known.n;
  const used = [...tabNumbers]
    .filter(([id, entry]) => id !== tabId && entry.hostId === hostId && openTabIds.has(id))
    .map(([, entry]) => entry.n);
  const n = lowestFreeNumber(used);
  tabNumbers.set(tabId, { hostId, n });
  return n;
}

const sanitize = (message: string) => message.replace(/[^\p{L}\p{N} .,:;/-]/gu, '');

/**
 * Remote command for `ssh host <command>`: attach (or create) the tab's tmux session and end
 * with it; if tmux is missing or fails, say so and fall back to a normal login shell.
 * Valid in sh, bash, zsh and fish 3+.
 */
export function tmuxRemoteCommand(n: number, missingMessage: string): string {
  return `command -v tmux >/dev/null 2>&1 && tmux new-session -A -s ownshell-${n} && exit; echo "${sanitize(missingMessage)}"; exec "$SHELL" -l`;
}

/**
 * Same, typed into an already running login shell (ssh2 terminal used with jump hosts).
 * The leading space keeps it out of shell history (HISTCONTROL=ignorespace).
 */
export function tmuxAttachLine(n: number, missingMessage: string): string {
  return ` command -v tmux >/dev/null 2>&1 && exec tmux new-session -A -s ownshell-${n} || echo "${sanitize(missingMessage)}"\r`;
}
