/**
 * Team vaults: hosts, keys, snippets and credentials shared through a folder the team
 * already syncs (Git, Syncthing, a network share). The team password is encrypted with
 * the master key. Shared rows carry `team_vault_id` in their own tables.
 */
export interface TeamVaultsTable {
  id: string; // the team id from the folder's ownshell-team.json
  name: string;
  folder_path: string; // machine-specific
  password_encrypted: string; // '' after a master password reset: needs the password again
  last_synced_at: number | null;
  last_error: string | null;
  created_at: number;
  updated_at: number;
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
