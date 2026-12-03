/**
 * Quick access from outside the window: a global shortcut (⌥Space) and a menu bar icon.
 * Both only show the window and hand the request to the renderer, which uses the same
 * command palette / open handlers as the UI. Nothing here runs commands or touches secrets.
 */
import { BrowserWindow, Menu, Tray, app, globalShortcut, nativeImage } from 'electron';
import type { Kysely } from 'kysely';
import { z } from 'zod';
import { SETTINGS_KEYS, SettingsQueries, type Database } from '@ownshell/core';
import { logger } from './logger';
import { safeHandle } from './ipc/safe-ipc';
import { noPayloadSchema } from './ipc/schemas/common';

export const QUICK_ACCESS_SHORTCUT = 'Alt+Space';
const SHORTCUT_SETTING = 'quickAccess.globalShortcut';
const MENU_BAR_SETTING = 'quickAccess.menuBar';
export const MAX_TRAY_FAVORITES = 15;

// 18pt template image (36px @2x), generated ">_" glyph; macOS tints it for light/dark menu bars.
const TRAY_ICON_2X =
  'iVBORw0KGgoAAAANSUhEUgAAACQAAAAkCAYAAADhAJiYAAABRUlEQVR4nO2YMQ6CMBSG/4GRgdHR0YEjMHTwCBzDAzg28QAewMHB0WN4AEcHRgYHR0YHtUlJni+U1KYNL4Y/KSGUPj7eo32vALP+UCUAFamVoRDF56ABtABekVtrbRe+MFUikCGwygemI4Ma+zZ1hHDV1lZD7HdjUAXzzA5A5uvWH5RZ29RTg+HTDCa1KJQeuqElYUrhGa6MhK/lneUIbW6vaXseUzQqX0uCIh31yKBLZKia2FYuIMUGaTZdrwAWkYCczx0DMh45M6gbgOVUQLAf4IlB3QGspgLqtWdQD5/VNiWQ0ZZBmdV2PSWQ0QbAk0GFzL7/BBIVMjEftahp77swmnEHAEdHG8qFQUA+qSNnhZ2r8cTtBRSSXEOBnMk1RvkREjJn+QFpBRqnFVHCiivyIW0bRKHEbBR7idpKc4n42TBLrN6ER1nMSUj/EwAAAABJRU5ErkJggg==';

const favoriteSchema = z.object({
  kind: z.enum(['ssh', 'sftp', 'database']),
  id: z.string().min(1).max(200),
  label: z.string().min(1).max(200),
});
export const favoritesSchema = z.array(favoriteSchema).max(100);
export type QuickAccessFavorite = z.infer<typeof favoriteSchema>;

type Language = 'de' | 'en';
const LABELS: Record<Language, Record<'open' | 'palette' | 'favorites' | 'noFavorites' | 'quit', string>> = {
  en: {
    open: 'Open OwnShell',
    palette: 'Command Palette',
    favorites: 'Favorites',
    noFavorites: 'Unlock OwnShell to see favorites',
    quit: 'Quit OwnShell',
  },
  de: {
    open: 'OwnShell öffnen',
    palette: 'Befehlspalette',
    favorites: 'Favoriten',
    noFavorites: 'OwnShell entsperren, um Favoriten zu sehen',
    quit: 'OwnShell beenden',
  },
};

export function buildTrayTemplate(
  language: Language,
  favorites: QuickAccessFavorite[],
  shortcutActive: boolean,
  actions: {
    open: () => void;
    palette: () => void;
    openFavorite: (favorite: QuickAccessFavorite) => void;
    quit: () => void;
  }
): Electron.MenuItemConstructorOptions[] {
  const labels = LABELS[language];
  const shown = favorites.slice(0, MAX_TRAY_FAVORITES);
  return [
    { label: labels.open, click: actions.open },
    {
      label: labels.palette,
      accelerator: shortcutActive ? QUICK_ACCESS_SHORTCUT : undefined,
      registerAccelerator: false,
      click: actions.palette,
    },
    { type: 'separator' },
    shown.length
      ? { label: labels.favorites, enabled: false }
      : { label: labels.noFavorites, enabled: false },
    ...shown.map((favorite) => ({
      label: `${favorite.label}  ·  ${favorite.kind === 'database' ? 'DB' : favorite.kind.toUpperCase()}`,
      click: () => actions.openFavorite(favorite),
    })),
    { type: 'separator' },
    { label: labels.quit, click: actions.quit },
  ];
}

export function setupQuickAccess(
  getWindow: () => BrowserWindow | null,
  db: Kysely<Database>,
  // Off in benchmark/screenshot runs so they never grab ⌥Space or add a menu bar icon.
  systemIntegration = true
): void {
  const settings = new SettingsQueries(db);
  let tray: Tray | null = null;
  let favorites: QuickAccessFavorite[] = [];
  let shortcutEnabled = false;
  let shortcutRegistered = false;
  let menuBarEnabled = true;

  const language = async (): Promise<Language> => {
    const stored = await settings.get(SETTINGS_KEYS.LANGUAGE).catch(() => undefined);
    const value = stored ?? app.getLocale();
    return value.toLowerCase().startsWith('de') ? 'de' : 'en';
  };

  const showWindow = (): BrowserWindow | null => {
    const window = getWindow();
    if (!window || window.isDestroyed()) return null;
    if (window.isMinimized()) window.restore();
    window.show();
    app.focus({ steal: true });
    window.focus();
    return window;
  };

  // The renderer only acts on these while unlocked (the main screen is mounted).
  const send = (channel: string, payload?: unknown) => {
    const window = showWindow();
    window?.webContents.send(channel, payload);
  };

  const rebuildTray = async () => {
    const lang = await language();
    // The tray may have been switched off while the language was loading.
    if (!tray) return;
    tray.setContextMenu(
      Menu.buildFromTemplate(
        buildTrayTemplate(lang, favorites, shortcutRegistered, {
          open: () => void showWindow(),
          palette: () => send('quickAccess:openPalette'),
          openFavorite: (favorite) => send('quickAccess:openItem', favorite),
          quit: () => app.quit(),
        })
      )
    );
  };

  const applyShortcut = () => {
    if (!systemIntegration) return;
    if (globalShortcut.isRegistered(QUICK_ACCESS_SHORTCUT)) {
      globalShortcut.unregister(QUICK_ACCESS_SHORTCUT);
    }
    shortcutRegistered = shortcutEnabled
      ? globalShortcut.register(QUICK_ACCESS_SHORTCUT, () => send('quickAccess:openPalette'))
      : false;
    if (shortcutEnabled && !shortcutRegistered) {
      logger.warn('Global shortcut is already used by another app', { shortcut: QUICK_ACCESS_SHORTCUT });
    }
  };

  const applyMenuBar = () => {
    if (!systemIntegration) return;
    if (menuBarEnabled && !tray) {
      const icon = nativeImage.createFromBuffer(Buffer.from(TRAY_ICON_2X, 'base64'), { scaleFactor: 2 });
      icon.setTemplateImage(true);
      tray = new Tray(icon);
      tray.setToolTip('OwnShell');
    } else if (!menuBarEnabled && tray) {
      tray.destroy();
      tray = null;
    }
  };

  const state = () => ({
    shortcut: QUICK_ACCESS_SHORTCUT,
    shortcutEnabled,
    shortcutRegistered,
    menuBarEnabled,
  });

  const apply = async () => {
    applyShortcut();
    applyMenuBar();
    await rebuildTray();
  };

  void (async () => {
    // Opt-in: ⌥Space types a non-breaking space on some layouts and is popular with launchers.
    shortcutEnabled = (await settings.get(SHORTCUT_SETTING).catch(() => undefined)) === 'true';
    menuBarEnabled = (await settings.get(MENU_BAR_SETTING).catch(() => undefined)) !== 'false';
    await apply();
  })().catch((error) => logger.error('Failed to set up quick access', error));

  safeHandle('quickAccess:getState', noPayloadSchema, () => state());

  safeHandle('quickAccess:setShortcutEnabled', z.boolean(), async (_event, enabled) => {
    shortcutEnabled = enabled;
    await settings.set({ key: SHORTCUT_SETTING, value: String(enabled), updated_at: Date.now() });
    await apply();
    return state();
  });

  safeHandle('quickAccess:setMenuBarEnabled', z.boolean(), async (_event, enabled) => {
    menuBarEnabled = enabled;
    await settings.set({ key: MENU_BAR_SETTING, value: String(enabled), updated_at: Date.now() });
    await apply();
    return state();
  });

  // Display labels and ids only (no users, ports or credentials); empty while locked.
  safeHandle('quickAccess:setFavorites', favoritesSchema, async (_event, next) => {
    favorites = next;
    await rebuildTray();
  });

  app.on('will-quit', () => globalShortcut.unregisterAll());
}
