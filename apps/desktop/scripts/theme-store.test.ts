import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BUILTIN_THEMES, DEFAULT_THEME } from '../src/themes/builtins';
import { hexToHsl } from '../src/themes/colors';

test('theme startup, preview and reset retain only confirmed appearance choices', async (t) => {
  const savedTheme = BUILTIN_THEMES[1];
  const storage = new Map([
    [
      'ownshell-theme',
      JSON.stringify({ state: { mode: 'dark', themeId: savedTheme.id }, version: 0 }),
    ],
  ]);
  const variables = new Map<string, string>();
  const root = {
    dataset: { theme: '' },
    style: { colorScheme: '', setProperty: variables.set.bind(variables) },
  };
  const globals = {
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    },
    document: { documentElement: root },
    window: { matchMedia: () => ({ matches: false, addEventListener() {} }) },
  };
  for (const [name, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });

  const { initializeTheme, selectAppTheme, useThemeStore } = await import(
    '../src/stores/useThemeStore'
  );
  const state = useThemeStore.getState;
  const persisted = () => JSON.parse(storage.get('ownshell-theme')!).state;
  const applyBackground = () => variables.get('--background');

  initializeTheme();
  assert.equal(root.dataset.theme, 'dark');
  assert.equal(root.style.colorScheme, 'dark');
  assert.equal(applyBackground(), hexToHsl(savedTheme.variants.dark.ui.background));

  const unreadable = structuredClone(DEFAULT_THEME);
  unreadable.name = 'Low contrast in light mode';
  unreadable.variants.light.ui.foreground = unreadable.variants.light.ui.background;
  const customId = state().addTheme(unreadable);
  assert.equal(state().themeId, savedTheme.id);
  assert.equal(persisted().customThemes[0].theme.id, customId);

  state().setThemeId(customId);
  assert.equal(selectAppTheme(state()).id, customId);
  assert.equal(applyBackground(), hexToHsl(unreadable.variants.dark.ui.background));
  assert.equal(persisted().themeId, savedTheme.id);
  assert.equal(persisted().preview, undefined);
  t.mock.timers.tick(14_999);
  assert.ok(state().preview);
  t.mock.timers.tick(1);
  assert.equal(state().preview, null);
  assert.equal(selectAppTheme(state()).id, savedTheme.id);
  assert.equal(applyBackground(), hexToHsl(savedTheme.variants.dark.ui.background));

  state().setThemeId(customId);
  state().keepPreview();
  assert.equal(persisted().themeId, customId);

  const edit = structuredClone(selectAppTheme(state()));
  edit.name = 'Edited';
  edit.variants.dark.ui['primary-foreground'] = edit.variants.dark.ui.primary;
  state().saveTheme(edit);
  assert.equal(selectAppTheme(state()).name, edit.name);
  assert.equal(persisted().customThemes[0].theme.name, unreadable.name);
  state().cancelPreview();
  assert.equal(selectAppTheme(state()).name, unreadable.name);

  state().saveTheme(edit);
  state().keepPreview();
  assert.equal(persisted().customThemes[0].theme.name, edit.name);
  assert.deepEqual(persisted().customThemes[0].source, unreadable.variants);

  state().saveTheme({ ...edit, name: 'Pending edit' });
  t.mock.timers.setTime(state().preview!.expiresAt);
  state().keepPreview();
  assert.equal(selectAppTheme(state()).name, edit.name);

  state().saveTheme({ ...edit, name: 'Another pending edit' });
  state().setTerminalThemeId(customId);
  state().resetAppearance();
  assert.equal(state().preview, null);
  assert.equal(persisted().mode, 'system');
  assert.equal(persisted().themeId, DEFAULT_THEME.id);
  assert.equal(persisted().terminalThemeId, null);
  assert.equal(persisted().customThemes[0].theme.name, edit.name);
  assert.equal(root.dataset.theme, 'light');

  const readableId = state().addTheme(DEFAULT_THEME);
  state().setThemeId(readableId);
  assert.equal(state().preview, null);
  assert.equal(persisted().themeId, readableId);
});
