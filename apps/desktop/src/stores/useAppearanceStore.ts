import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import {
  DEFAULT_EDITOR_FONT_FAMILY,
  DEFAULT_EDITOR_FONT_SIZE,
  DEFAULT_TERMINAL_FONT_FAMILY,
  DEFAULT_TERMINAL_FONT_SIZE,
  clampEditorFontSize,
  clampTerminalFontSize,
  normalizeTerminalFontFamily,
} from '../utils/appearance';

export const UI_SCALE_OPTIONS = [90, 95, 100, 105, 110, 115, 120, 125] as const;
export type UiScale = (typeof UI_SCALE_OPTIONS)[number];

interface AppearanceState {
  uiScale: UiScale;
  setUiScale: (uiScale: UiScale) => void;
  terminalFontFamily: string;
  terminalFontSize: number;
  editorFontFamily: string;
  editorFontSize: number;
  setTerminalFontFamily: (fontFamily: string) => void;
  setTerminalFontSize: (fontSize: number) => void;
  setEditorFontFamily: (fontFamily: string) => void;
  setEditorFontSize: (fontSize: number) => void;
  resetAppearance: () => void;
}

export const useAppearanceStore = create<AppearanceState>()(
  persist(
    (set) => ({
      uiScale: 100,
      setUiScale: (uiScale) => set({ uiScale }),
      terminalFontFamily: DEFAULT_TERMINAL_FONT_FAMILY,
      terminalFontSize: DEFAULT_TERMINAL_FONT_SIZE,
      editorFontFamily: DEFAULT_EDITOR_FONT_FAMILY,
      editorFontSize: DEFAULT_EDITOR_FONT_SIZE,

      setTerminalFontFamily: (fontFamily) => {
        set({ terminalFontFamily: normalizeTerminalFontFamily(fontFamily) });
      },

      setTerminalFontSize: (fontSize) => {
        set({ terminalFontSize: clampTerminalFontSize(fontSize) });
      },

      setEditorFontFamily: (fontFamily) => {
        set({ editorFontFamily: fontFamily || DEFAULT_EDITOR_FONT_FAMILY });
      },

      setEditorFontSize: (fontSize) => {
        set({ editorFontSize: clampEditorFontSize(fontSize) });
      },

      resetAppearance: () => {
        set({
          terminalFontFamily: DEFAULT_TERMINAL_FONT_FAMILY,
          terminalFontSize: DEFAULT_TERMINAL_FONT_SIZE,
          editorFontFamily: DEFAULT_EDITOR_FONT_FAMILY,
          editorFontSize: DEFAULT_EDITOR_FONT_SIZE,
        });
      },
    }),
    {
      name: 'ownshell-appearance',
      version: 2,
      merge: (persisted, current) => {
        const state = persisted as Partial<AppearanceState> | undefined;
        return {
          ...current,
          ...state,
          uiScale: state?.uiScale && UI_SCALE_OPTIONS.includes(state.uiScale) ? state.uiScale : 100,
        };
      },
      migrate: (persistedState) => {
        if (!persistedState || typeof persistedState !== 'object') {
          return persistedState;
        }

        const state = persistedState as Partial<AppearanceState>;
        return {
          ...state,
          terminalFontFamily: normalizeTerminalFontFamily(state.terminalFontFamily),
          terminalFontSize: clampTerminalFontSize(
            state.terminalFontSize ?? DEFAULT_TERMINAL_FONT_SIZE
          ),
          editorFontFamily: state.editorFontFamily || DEFAULT_EDITOR_FONT_FAMILY,
          editorFontSize: clampEditorFontSize(state.editorFontSize ?? DEFAULT_EDITOR_FONT_SIZE),
        };
      },
    }
  )
);
