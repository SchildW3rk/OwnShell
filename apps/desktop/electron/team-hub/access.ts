/**
 * What this Mac may change on items shared through a team server. Device sync folders and
 * personal items have no limits. Without the permission an edit would be undone at the next
 * sync, so the IPC handlers refuse it and the UI disables the buttons.
 */
import type { Database, TeamItemKind } from '@ownshell/core';
import type { Kysely } from 'kysely';
import { allows } from '@ownshell/sync-protocol';
import { fieldSchemas } from '../team-vault/format';
import { TABLE, type MasterCrypto } from '../team-vault/sync';
import { listHubTeams, type HubTeam } from './team';

export interface TeamAccess {
  canEdit: boolean;
  canDelete: boolean;
  teamName: string;
}

export function hubTeamAccess(team: Pick<HubTeam, 'name' | 'status' | 'permission'>): TeamAccess {
  const permission = team.status === 'member' ? team.permission : null;
  return {
    canEdit: !!permission && allows(permission, 'write'),
    canDelete: !!permission && allows(permission, 'delete'),
    teamName: team.name,
  };
}

/** Team server teams by id; device sync folders are left out (no limits). */
export async function teamAccessMap(db: Kysely<Database>, crypto: MasterCrypto): Promise<Record<string, TeamAccess>> {
  return Object.fromEntries((await listHubTeams(db, crypto)).map((team) => [team.id, hubTeamAccess(team)]));
}

// Shared field names as the update payloads carry them: plain (`password`) or stored (`password_encrypted`).
const SHARED = Object.fromEntries(
  Object.entries(fieldSchemas).map(([kind, schema]) => [kind, new Set(Object.keys(schema.shape).flatMap((name) => [name, `${name}_encrypted`]))])
) as Record<TeamItemKind, Set<string>>;

/** True when the update changes something the team shares (not favorite, folder, host key, ...). */
export function touchesSharedFields(kind: TeamItemKind, update: Record<string, unknown>): boolean {
  return Object.entries(update).some(([name, value]) => value !== undefined && SHARED[kind].has(name));
}

/** Throws `team:read-only` when this Mac may not make this change to a team server item. */
export async function assertTeamItemChange(
  db: Kysely<Database>,
  crypto: MasterCrypto,
  kind: TeamItemKind,
  id: string,
  change: 'edit' | 'delete',
  update?: Record<string, unknown>
): Promise<void> {
  if (change === 'edit' && update && !touchesSharedFields(kind, update)) return;
  const row = await db.selectFrom(TABLE[kind] as 'hosts').select('team_vault_id').where('id', '=', id).executeTakeFirst();
  if (!row?.team_vault_id) return;
  const access = (await teamAccessMap(db, crypto))[row.team_vault_id];
  if (access && !(change === 'edit' ? access.canEdit : access.canDelete)) throw new Error('team:read-only');
}
