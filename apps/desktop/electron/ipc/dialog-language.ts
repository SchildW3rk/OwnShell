import { SETTINGS_KEYS, type SettingsQueries } from '@ownshell/core';
import { app } from 'electron';

export async function nativeDialogLanguage(settings?: Pick<SettingsQueries, 'get'>): Promise<'de' | 'en'> {
  const saved = await settings?.get(SETTINGS_KEYS.LANGUAGE);
  if (saved === 'en' || saved === 'de') return saved;

  for (const locale of [...(app.getPreferredSystemLanguages?.() ?? []), app.getLocale?.()]) {
    const language = locale?.toLowerCase().split(/[-_]/)[0];
    if (language === 'en' || language === 'de') return language;
  }
  return 'en';
}
