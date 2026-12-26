import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { z } from 'zod';
import { BUILTIN_THEMES, DEFAULT_THEME } from '../themes/builtins';
import { themeCssVariables, themeTextContrasts } from '../themes/colors';
import {
  themeSchema,
  themeVariants,
  variantsSchema,
  type Theme,
  type ResolvedTheme,
} from '../themes/model';
import { useAppearanceStore } from './useAppearanceStore';

export type ThemeMode = 'system' | 'dark' | 'light';
export type { ResolvedTheme } from '../themes/model';

const systemQuery = '(prefers-color-scheme: dark)';
const customThemeSchema = z.object({ theme: themeSchema, source: variantsSchema }).strict();
type CustomTheme = z.infer<typeof customThemeSchema>;

interface ThemePreferences {
  mode: ThemeMode;
  themeId: string;
  terminalThemeId: string | null;
  customThemes: CustomTheme[];
}

interface ThemePreview {
  theme: Theme;
  edited: boolean;
  expiresAt: number;
}

const PREVIEW_DURATION_MS = 15_000;

interface ThemeState extends ThemePreferences {
  systemTheme: ResolvedTheme;
  preview: ThemePreview | null;
  setMode: (mode: ThemeMode) => void;
  cycleTheme: () => void;
  getResolvedTheme: () => ResolvedTheme;
  setThemeId: (id: string) => void;
  setTerminalThemeId: (id: string | null) => void;
  addTheme: (theme: Theme, source?: Theme['variants']) => string;
  saveTheme: (theme: Theme) => void;
  deleteTheme: (id: string) => void;
  keepPreview: () => void;
  cancelPreview: () => void;
  resetAppearance: () => void;
}

const preferencesSchema = z.object({
  mode: z.enum(['system', 'dark', 'light']).optional(),
  themeId: z.string().optional(),
  terminalThemeId: z.string().nullable().optional(),
  customThemes: z.array(z.unknown()).optional(),
});

function systemTheme(): ResolvedTheme {
  return typeof window !== 'undefined' && !window.matchMedia(systemQuery).matches
    ? 'light'
    : 'dark';
}

function findTheme(state: ThemePreferences, id: string | null): Theme | undefined {
  return (
    BUILTIN_THEMES.find((theme) => theme.id === id) ??
    state.customThemes.find(({ theme }) => theme.id === id)?.theme
  );
}

export function selectAppTheme(state: ThemeState): Theme {
  return state.preview?.theme ?? findTheme(state, state.themeId) ?? DEFAULT_THEME;
}

export function selectTerminalColors(state: ThemeState) {
  const theme = findTheme(state, state.terminalThemeId) ?? selectAppTheme(state);
  return theme.variants[state.getResolvedTheme()].terminal;
}

export const useThemeStore = create<ThemeState>()(
  persist(
    (set, get) => {
      let previewTimer: ReturnType<typeof setTimeout>;

      function startPreview(theme: Theme, edited: boolean): boolean {
        const requiresConfirmation = themeVariants.some((mode) =>
          themeTextContrasts(theme.variants[mode]).some(({ ratio }) => ratio < 3)
        );
        if (!requiresConfirmation) return false;

        clearTimeout(previewTimer);
        const preview = { theme, edited, expiresAt: Date.now() + PREVIEW_DURATION_MS };
        previewTimer = setTimeout(() => get().cancelPreview(), PREVIEW_DURATION_MS);
        set({ preview });
        return true;
      }

      function editedThemes(theme: Theme) {
        return get().customThemes.map((entry) =>
          entry.theme.id === theme.id ? { ...entry, theme } : entry
        );
      }

      return {
        mode: 'system',
        systemTheme: systemTheme(),
        themeId: DEFAULT_THEME.id,
        terminalThemeId: null,
        customThemes: [],
        preview: null,
        setMode: (mode) => set({ mode }),
        cycleTheme: () => {
          const { mode } = get();
          set({ mode: mode === 'system' ? 'light' : mode === 'light' ? 'dark' : 'system' });
        },
        getResolvedTheme: () => {
          const state = get();
          return state.mode === 'system' ? state.systemTheme : state.mode;
        },
        setThemeId: (themeId) => {
          if (themeId === get().themeId) {
            get().cancelPreview();
            return;
          }
          const custom = get().customThemes.find(({ theme }) => theme.id === themeId);
          if (custom && startPreview(custom.theme, false)) return;
          clearTimeout(previewTimer);
          set({ themeId, preview: null });
        },
        setTerminalThemeId: (terminalThemeId) => set({ terminalThemeId }),
        addTheme: (theme, source = theme.variants) => {
          const custom = themeSchema.parse({ ...theme, id: `custom-${crypto.randomUUID()}` });
          const baseline = variantsSchema.parse(source);
          set((state) => ({
            customThemes: [...state.customThemes, { theme: custom, source: baseline }],
          }));
          return custom.id;
        },
        saveTheme: (theme) => {
          const validated = themeSchema.parse(theme);
          const { customThemes, themeId } = get();
          if (!customThemes.some(({ theme }) => theme.id === validated.id)) return;
          if (themeId !== validated.id) {
            set({ customThemes: editedThemes(validated) });
          } else if (!startPreview(validated, true)) {
            clearTimeout(previewTimer);
            set({ customThemes: editedThemes(validated), preview: null });
          }
        },
        deleteTheme: (id) => {
          if (get().preview?.theme.id === id) clearTimeout(previewTimer);
          set((state) => ({
            customThemes: state.customThemes.filter(({ theme }) => theme.id !== id),
            themeId: state.themeId === id ? DEFAULT_THEME.id : state.themeId,
            terminalThemeId: state.terminalThemeId === id ? null : state.terminalThemeId,
            preview: state.preview?.theme.id === id ? null : state.preview,
          }));
        },
        keepPreview: () => {
          const { preview } = get();
          if (!preview) return;
          if (Date.now() >= preview.expiresAt) {
            get().cancelPreview();
            return;
          }
          clearTimeout(previewTimer);
          set({
            preview: null,
            themeId: preview.theme.id,
            customThemes: preview.edited ? editedThemes(preview.theme) : get().customThemes,
          });
        },
        cancelPreview: () => {
          clearTimeout(previewTimer);
          if (get().preview) set({ preview: null });
        },
        resetAppearance: () => {
          clearTimeout(previewTimer);
          set({ themeId: DEFAULT_THEME.id, mode: 'system', terminalThemeId: null, preview: null });
        },
      };
    },
    {
      name: 'ownshell-theme',
      partialize: ({ mode, themeId, terminalThemeId, customThemes }): ThemePreferences => ({
        mode,
        themeId,
        terminalThemeId,
        customThemes,
      }),
      merge: (persisted, current) => {
        const result = preferencesSchema.safeParse(persisted);
        if (!result.success) return current;
        const {
          mode = current.mode,
          themeId = current.themeId,
          terminalThemeId = null,
        } = result.data;
        const ids = new Set(BUILTIN_THEMES.map(({ id }) => id));
        const customThemes: CustomTheme[] = [];
        for (const candidate of result.data.customThemes ?? []) {
          const entry = customThemeSchema.safeParse(candidate);
          if (!entry.success || ids.has(entry.data.theme.id)) continue;
          ids.add(entry.data.theme.id);
          customThemes.push(entry.data);
        }
        return {
          ...current,
          mode,
          customThemes,
          themeId: ids.has(themeId) ? themeId : DEFAULT_THEME.id,
          terminalThemeId: terminalThemeId && ids.has(terminalThemeId) ? terminalThemeId : null,
        };
      },
    }
  )
);

function applyTheme(state: ThemeState): void {
  const root = document.documentElement;
  const mode = state.getResolvedTheme();
  const theme = selectAppTheme(state);
  root.dataset.theme = mode;
  root.dataset.themeId = theme.id;
  root.style.colorScheme = mode;
  for (const [property, value] of Object.entries(themeCssVariables(theme.variants[mode].ui))) {
    root.style.setProperty(property, value);
  }
  root.style.setProperty('--terminal-background', selectTerminalColors(state).background);
}

export function initializeTheme(): void {
  const mediaQuery = window.matchMedia(systemQuery);
  const updateSystemTheme = () =>
    useThemeStore.setState({
      systemTheme: mediaQuery.matches ? 'dark' : 'light',
    });
  const applyScale = () => {
    document.documentElement.style.fontSize = `${useAppearanceStore.getState().uiScale}%`;
  };

  applyTheme(useThemeStore.getState());
  applyScale();
  useThemeStore.subscribe(applyTheme);
  useAppearanceStore.subscribe((current, previous) => {
    if (current.uiScale !== previous.uiScale) applyScale();
  });
  mediaQuery.addEventListener('change', updateSystemTheme);
}
