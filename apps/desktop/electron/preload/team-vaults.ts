import type { IpcRenderer } from 'electron';

export type TeamItemKind = 'host' | 'key' | 'snippet' | 'credential';

export interface TeamVault {
  id: string;
  name: string;
  folder_path: string;
  last_synced_at: number | null;
  last_error: string | null;
  needsPassword: boolean;
}

export interface TeamIssue {
  reason: 'remote-won' | 'local-won' | 'restored' | 'kept' | 'id-taken' | 'personal-key' | 'missing-ref' | 'invalid-file' | 'conflict-copy' | 'read-only';
  kind?: TeamItemKind;
  id?: string;
  label?: string;
  file?: string;
}

export interface TeamSyncResult {
  received: number;
  sent: number;
  deleted: number;
  ignoredFiles: number;
  issues: TeamIssue[];
}

export function createTeamVaultsApi(ipcRenderer: IpcRenderer) {
  return {
    list: () => ipcRenderer.invoke('team-vaults:list') as Promise<TeamVault[]>,
    pickFolder: () => ipcRenderer.invoke('team-vaults:pickFolder') as Promise<string | null>,
    create: (input: { name: string; folder: string; password: string }) =>
      ipcRenderer.invoke('team-vaults:create', input) as Promise<{ id: string }>,
    join: (input: { folder: string; password: string }) =>
      ipcRenderer.invoke('team-vaults:join', input) as Promise<{ id: string; result: TeamSyncResult }>,
    items: () =>
      ipcRenderer.invoke('team-vaults:items') as Promise<
        Record<TeamItemKind, Array<{ id: string; label: string; team_vault_id: string | null; key_id?: string | null }>>
      >,
    sync: (id: string) => ipcRenderer.invoke('team-vaults:sync', id) as Promise<TeamSyncResult>,
    setPassword: (id: string, password: string) =>
      ipcRenderer.invoke('team-vaults:setPassword', { id, password }) as Promise<void>,
    leave: (id: string, removeCopies: boolean) =>
      ipcRenderer.invoke('team-vaults:leave', { id, removeCopies }) as Promise<void>,
    share: (kind: TeamItemKind, id: string, teamId: string | null) =>
      ipcRenderer.invoke('team-vaults:share', { kind, id, teamId }) as Promise<void>,
    onChanged: (callback: () => void) => {
      const subscription = () => callback();
      ipcRenderer.on('team-vaults:changed', subscription);
      return () => {
        ipcRenderer.removeListener('team-vaults:changed', subscription);
      };
    },
  };
}
