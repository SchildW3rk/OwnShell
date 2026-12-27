/**
 * Preload Script
 *
 * Secure bridge between Main and Renderer processes.
 * Domain APIs live in ./preload/* so this root stays as a small registry.
 */

import { contextBridge, ipcRenderer } from 'electron';
import { createLocalPtyApi } from './preload/local-pty';
import { createNativeSshApi } from './preload/native-ssh';
import { createCryptoApi, createHostsApi, createKeysApi, createFilePickerApi, createSettingsApi, createSnippetsApi, createBackupApi, createSidebarFoldersApi } from './preload/core';
import { createSSHApi, createSftpApi, createTunnelApi } from './preload/ssh';
import { createSftpStandaloneApi, createSftpTransferApi } from './preload/sftp';
import { createDockerApi } from './preload/docker';
import { createS3Api, createS3ConnectionsApi } from './preload/s3';
import { createDbConnectionsApi, createDbExplorerApi } from './preload/database';
import { createRedisApi, createMongodbApi } from './preload/database-engines';
import { createVaultApi } from './preload/vault';
import { createApiClientApi } from './preload/api-client';
import { createReleasesApi, createUpdaterApi } from './preload/updates';
import { createProjectsApi } from './preload/projects';
import { createQuickAccessApi } from './preload/quick-access';
import { createOperationalNotesApi } from './preload/operational-notes';
import { createSshConfigApi } from './preload/ssh-config';
import { createTeamVaultsApi } from './preload/team-vaults';
import { createTeamHubApi } from './preload/team-hub';

const api = {
  appearance: {
    setMenuLanguage: (language: 'de' | 'en') =>
      ipcRenderer.invoke('appearance:setMenuLanguage', language) as Promise<void>,
    onReset: (callback: () => void) => {
      const handler = () => callback();
      ipcRenderer.on('appearance:reset', handler);
      return () => ipcRenderer.removeListener('appearance:reset', handler);
    },
  },
  localPty: createLocalPtyApi(ipcRenderer),
  nativeSsh: createNativeSshApi(ipcRenderer),
  crypto: createCryptoApi(ipcRenderer),
  hosts: createHostsApi(ipcRenderer),
  sidebarFolders: createSidebarFoldersApi(ipcRenderer),
  keys: createKeysApi(ipcRenderer),
  filePicker: createFilePickerApi(ipcRenderer),
  settings: createSettingsApi(ipcRenderer),
  ssh: createSSHApi(ipcRenderer),
  sftp: createSftpApi(ipcRenderer),
  sftpStandalone: createSftpStandaloneApi(ipcRenderer),
  sftpTransfer: createSftpTransferApi(ipcRenderer),
  tunnel: createTunnelApi(ipcRenderer),
  snippets: createSnippetsApi(ipcRenderer),
  docker: createDockerApi(ipcRenderer),
  s3Connections: createS3ConnectionsApi(ipcRenderer),
  s3: createS3Api(ipcRenderer),
  backup: createBackupApi(ipcRenderer),
  dbConnections: createDbConnectionsApi(ipcRenderer),
  dbExplorer: createDbExplorerApi(ipcRenderer),
  redis: createRedisApi(ipcRenderer),
  mongodb: createMongodbApi(ipcRenderer),
  vault: createVaultApi(ipcRenderer),
  apiClient: createApiClientApi(ipcRenderer),
  releases: createReleasesApi(ipcRenderer),
  updater: createUpdaterApi(ipcRenderer),
  projects: createProjectsApi(ipcRenderer),
  quickAccess: createQuickAccessApi(ipcRenderer),
  notes: createOperationalNotesApi(ipcRenderer),
  sshConfig: createSshConfigApi(ipcRenderer),
  teamVaults: createTeamVaultsApi(ipcRenderer),
  teamHub: createTeamHubApi(ipcRenderer),
};

const mongoPrompt = {
  request: (): Promise<{ destination: string; language: 'de' | 'en' }> =>
    ipcRenderer.invoke('mongodb:destination'),
  ready: (height: number) => ipcRenderer.send('mongodb:destination-ready', height),
  answer: (allow: boolean) => ipcRenderer.send('mongodb:destination-answer', allow),
};

if (process.argv.includes('--ownshell-mongo-prompt')) {
  contextBridge.exposeInMainWorld('mongoPrompt', mongoPrompt);
} else {
  contextBridge.exposeInMainWorld('electronAPI', api);
}

export type ElectronAPI = typeof api;
export type MongoPrompt = typeof mongoPrompt;
