import toast from 'react-hot-toast';
import { i18n } from '../../i18n';
import { create } from 'zustand';
import type { NoteOwnerKind } from '../../../electron/preload/operational-notes';

export interface NoteTarget {
  kind: NoteOwnerKind;
  id: string;
  name: string;
  docked?: boolean;
}

interface NoteStore {
  target: NoteTarget | null;
  open: (target: NoteTarget) => void;
  close: () => void;
}

/** Which note the note dialog shows. Holds no content: the text lives only in the open editor. */
export const useNoteStore = create<NoteStore>((set, get) => ({
  target: null,
  open: (target) => {
    const current = get().target;
    if (current) {
      toast(i18n.t('notes.closeFirst', { name: current.name }));
      return;
    }
    set({ target });
  },
  close: () => set({ target: null }),
}));
