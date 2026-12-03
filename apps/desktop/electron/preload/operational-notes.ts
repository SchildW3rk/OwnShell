import type { IpcRenderer } from 'electron';

export type NoteOwnerKind = 'host' | 'project';

export interface OrphanNote {
  id: string;
  ownerKind: NoteOwnerKind;
  ownerName: string;
  markdown: string;
  updatedAt: number;
}

export function createOperationalNotesApi(ipcRenderer: IpcRenderer) {
  return {
    get: (kind: NoteOwnerKind, id: string) =>
      ipcRenderer.invoke('notes:get', { kind, id }) as Promise<{ markdown: string; updatedAt: number } | null>,
    save: (kind: NoteOwnerKind, id: string, markdown: string) =>
      ipcRenderer.invoke('notes:save', { kind, id, markdown }) as Promise<{ updatedAt: number }>,
    listOwners: () =>
      ipcRenderer.invoke('notes:listOwners') as Promise<Array<{ kind: NoteOwnerKind; id: string }>>,
    listOrphans: () => ipcRenderer.invoke('notes:listOrphans') as Promise<OrphanNote[]>,
    deleteOrphan: (id: string) => ipcRenderer.invoke('notes:deleteOrphan', id) as Promise<void>,
    reassignOrphan: (noteId: string, ownerId: string) =>
      ipcRenderer.invoke('notes:reassignOrphan', { noteId, ownerId }) as Promise<void>,
  };
}
