import type { IpcRenderer } from 'electron';
import type { TeamSyncResult } from './team-vaults';

export type TeamPermission = 'read' | 'write' | 'delete' | 'admin';

export interface HubTeam {
  id: string;
  name: string;
  url: string;
  status: 'pending' | 'member' | 'removed' | 'needs-join';
  permission: TeamPermission | null;
  isAdmin: boolean;
  hasRecovery: boolean;
  joinCode: string;
  deviceName: string;
  last_synced_at: number | null;
  last_error: string | null;
}

export interface DiscoveredHub {
  url: string;
  name: string;
  fp: string;
  claimed: boolean;
  teamName: string | null;
}

export interface HubMembers {
  isAdmin: boolean;
  invite: string;
  hasRecovery: boolean;
  members: Array<{ device: string; name: string; permission: TeamPermission; self: boolean }>;
  requests: Array<{ device: string; name: string; code: string }>;
}

export type HubAdminAction =
  | { type: 'approve'; device: string; permission: TeamPermission; code: string }
  | { type: 'reject'; device: string }
  | { type: 'permission'; device: string; permission: TeamPermission }
  | { type: 'remove'; device: string };

export function createTeamHubApi(ipcRenderer: IpcRenderer) {
  return {
    list: () => ipcRenderer.invoke('team-hub:list') as Promise<HubTeam[]>,
    /** Edit / delete rights on team server items, by team id; device sync folders are not listed. */
    access: () =>
      ipcRenderer.invoke('team-hub:access') as Promise<Record<string, { canEdit: boolean; canDelete: boolean; teamName: string }>>,
    discover: () => ipcRenderer.invoke('team-hub:discover') as Promise<DiscoveredHub[]>,
    probe: (address: string) =>
      ipcRenderer.invoke('team-hub:probe', address) as Promise<{
        url: string;
        fp: string;
        info: { name: string; claimed: boolean; teamName: string | null };
      }>,
    claim: (input: { url: string; fp: string; setupCode: string; teamName: string; deviceName?: string }) =>
      ipcRenderer.invoke('team-hub:claim', input) as Promise<{ id: string }>,
    join: (input: { url: string; fp: string; deviceName?: string }) =>
      ipcRenderer.invoke('team-hub:join', input) as Promise<{ id: string; code: string }>,
    restore: (input: { url: string; fp: string; code: string; deviceName?: string }) =>
      ipcRenderer.invoke('team-hub:restore', input) as Promise<{ id: string }>,
    recoveryCode: (id: string) => ipcRenderer.invoke('team-hub:recovery-code', id) as Promise<{ code: string }>,
    activateRecoveryCode: (id: string, code: string) => ipcRenderer.invoke('team-hub:recovery-activate', { id, code }) as Promise<boolean>,
    members: (id: string) => ipcRenderer.invoke('team-hub:members', id) as Promise<HubMembers>,
    admin: (id: string, action: HubAdminAction) =>
      ipcRenderer.invoke('team-hub:admin', { id, action }) as Promise<TeamSyncResult | null>,
  };
}
