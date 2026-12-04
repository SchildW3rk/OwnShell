import type { IpcRenderer } from 'electron';
import type { SshConfigEntry } from '../ssh-config/parse';

export type { SshConfigEntry };

export interface SshKeyFileInfo {
  path: string;
  status: 'ok' | 'encrypted' | 'missing' | 'invalid';
}

export type SshConfigPreview =
  | { found: false; path: string }
  | {
      found: true;
      path: string;
      entries: SshConfigEntry[];
      skippedIncludes: number;
      skippedMatchBlocks: number;
      keyFiles: SshKeyFileInfo[];
      /** Default keys (~/.ssh/id_*) that exist, for hosts without an IdentityFile. */
      defaultKeys: SshKeyFileInfo[];
    };

export type SshKeyChoice =
  | { mode: 'file'; path: string; passphrase?: string }
  | { mode: 'vault'; keyId: string }
  | { mode: 'none' };

export interface SshConfigImportResult {
  hosts: number;
  keys: number;
  withoutKey: number;
  unresolvedJumps: number;
  keyErrors: string[];
}

export function createSshConfigApi(ipcRenderer: IpcRenderer) {
  return {
    preview: () => ipcRenderer.invoke('ssh-config:preview') as Promise<SshConfigPreview>,
    import: (aliases: string[], keyChoices: Record<string, SshKeyChoice>) =>
      ipcRenderer.invoke('ssh-config:import', {
        aliases,
        keyChoices,
      }) as Promise<SshConfigImportResult>,
  };
}
