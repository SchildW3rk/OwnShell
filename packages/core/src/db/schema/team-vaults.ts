/**
 * Shared hosts, keys, snippets and credentials. Two kinds of rows:
 * - device sync: a folder the user syncs (iCloud Drive, Syncthing, Git), sync password
 *   encrypted with the master key;
 * - team server: `hub_url` set, device keys and team root data in `hub_config_encrypted`.
 * Shared rows carry `team_vault_id` in their own tables.
 */
export interface TeamVaultsTable {
  id: string; // the team id from the folder's ownshell-team.json
  name: string;
  folder_path: string; // machine-specific; '' for a team server
  password_encrypted: string; // '' after a master password reset: needs the password again; '' for a team server
  last_synced_at: number | null;
  last_error: string | null;
  created_at: number;
  updated_at: number;
  hub_url: string | null;
  hub_config_encrypted: string | null; // '' after a master password reset: this Mac must join again
}

export type TeamItemKind = 'host' | 'key' | 'snippet' | 'credential';

/** State after the last sync, to tell local edits, remote edits and deletions apart. */
export interface TeamVaultItemsTable {
  team_vault_id: string;
  kind: TeamItemKind;
  item_id: string;
  rev: string; // revision id of the file last read or written
  hash: string | null; // HMAC of the shared fields at that point; null = tombstone
}
