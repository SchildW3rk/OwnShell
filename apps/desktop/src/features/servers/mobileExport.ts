/**
 * Host export for phones and other SSH apps. Only connection details leave OwnShell:
 * never passwords, keys or notes.
 */

export interface ExportHost {
  id: string;
  label: string;
  hostname: string;
  port: number;
  username: string;
  jump_host_id: string | null;
}

/** ssh_config Host aliases cannot contain whitespace or wildcards. */
export function hostAlias(label: string): string {
  return (
    label
      .trim()
      .replace(/[\s*?!#"]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'host'
  );
}

/** ssh://user@host:port, which SSH apps on iOS and Android open directly (e.g. from a QR code). */
export function sshUrl(host: ExportHost): string {
  const hostname = host.hostname.includes(':') ? `[${host.hostname}]` : host.hostname;
  const port = host.port && host.port !== 22 ? `:${host.port}` : '';
  return `ssh://${encodeURIComponent(host.username)}@${hostname}${port}`;
}

/** An OpenSSH config snippet; jump hosts are referenced by alias and included when needed. */
export function toSshConfig(selected: ExportHost[], allHosts: ExportHost[]): string {
  const byId = new Map(allHosts.map((host) => [host.id, host]));
  const ordered: ExportHost[] = [];
  const add = (host: ExportHost, seen: Set<string>) => {
    if (ordered.includes(host) || seen.has(host.id)) return;
    seen.add(host.id);
    const jump = host.jump_host_id ? byId.get(host.jump_host_id) : undefined;
    if (jump) add(jump, seen);
    ordered.push(host);
  };
  for (const host of selected) add(host, new Set());

  const aliases = new Map<string, string>();
  const used = new Set<string>();
  for (const host of ordered) {
    let alias = hostAlias(host.label);
    for (let i = 2; used.has(alias); i += 1) alias = `${hostAlias(host.label)}-${i}`;
    used.add(alias);
    aliases.set(host.id, alias);
  }

  const blocks = ordered.map((host) => {
    const lines = [
      `Host ${aliases.get(host.id)}`,
      `  HostName ${host.hostname}`,
      `  User ${host.username}`,
      `  Port ${host.port || 22}`,
    ];
    const jumpAlias = host.jump_host_id ? aliases.get(host.jump_host_id) : undefined;
    if (jumpAlias) lines.push(`  ProxyJump ${jumpAlias}`);
    return lines.join('\n');
  });
  return `# Exported from OwnShell. Contains no passwords or keys.\n\n${blocks.join('\n\n')}\n`;
}
