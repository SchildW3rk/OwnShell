import { create } from 'zustand';
import type { NoteOwnerKind } from '../../../electron/preload/operational-notes';

export interface NoteTarget {
  kind: NoteOwnerKind;
  id: string;
  name: string;
}

interface NoteStore {
  target: NoteTarget | null;
  open: (target: NoteTarget) => void;
  close: () => void;
}

/** Which note the note dialog shows. Holds no content: the text lives only in the open editor. */
export const useNoteStore = create<NoteStore>((set) => ({
  target: null,
  open: (target) => set({ target }),
  close: () => set({ target: null }),
}));
