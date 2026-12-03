import type { IpcRenderer, IpcRendererEvent } from 'electron';

export interface QuickAccessState {
  shortcut: string;
  shortcutEnabled: boolean;
  shortcutRegistered: boolean;
  menuBarEnabled: boolean;
}

export interface QuickAccessFavorite {
  kind: 'ssh' | 'sftp' | 'database';
  id: string;
  label: string;
}

export function createQuickAccessApi(ipcRenderer: IpcRenderer) {
  return {
    getState: () => ipcRenderer.invoke('quickAccess:getState') as Promise<QuickAccessState>,
    setShortcutEnabled: (enabled: boolean) =>
      ipcRenderer.invoke('quickAccess:setShortcutEnabled', enabled) as Promise<QuickAccessState>,
    setMenuBarEnabled: (enabled: boolean) =>
      ipcRenderer.invoke('quickAccess:setMenuBarEnabled', enabled) as Promise<QuickAccessState>,
    setFavorites: (favorites: QuickAccessFavorite[]) =>
      ipcRenderer.invoke('quickAccess:setFavorites', favorites) as Promise<void>,
    onOpenPalette: (callback: () => void) => {
      const handler = () => callback();
      ipcRenderer.on('quickAccess:openPalette', handler);
      return () => ipcRenderer.removeListener('quickAccess:openPalette', handler);
    },
    onOpenItem: (callback: (favorite: QuickAccessFavorite) => void) => {
      const handler = (_event: IpcRendererEvent, favorite: QuickAccessFavorite) => callback(favorite);
      ipcRenderer.on('quickAccess:openItem', handler);
      return () => ipcRenderer.removeListener('quickAccess:openItem', handler);
    },
  };
}
