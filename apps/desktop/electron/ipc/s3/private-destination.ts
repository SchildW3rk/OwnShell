import { SETTINGS_KEYS, type SettingsQueries } from '@ownshell/core';
import { app, dialog } from 'electron';
import { privateDestination as en } from '../../../src/i18n/locales/en/common.json';
import { privateDestination as de } from '../../../src/i18n/locales/de/common.json';

export async function confirmPrivateDestination(
  service: 's3' | 'mongodb',
  destination: string,
  settings?: Pick<SettingsQueries, 'get'>
): Promise<boolean> {
  const locale = (await settings?.get(SETTINGS_KEYS.LANGUAGE)) ?? app.getLocale?.() ?? 'en';
  const labels = locale.toLowerCase().startsWith('de') ? de : en;
  const { response } = await dialog.showMessageBox({
    type: 'warning',
    message: labels[service],
    detail: destination,
    buttons: [labels.cancel, labels.allow],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  });
  return response === 1;
}

export const s3ApprovalKey = (id: string) => `s3.privateDestination.${id}`;
