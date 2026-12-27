import type { SettingsQueries } from '@ownshell/core';
import { BrowserWindow, dialog, type MessageBoxOptions } from 'electron';
import { nativeDialogLanguage } from '../dialog-language';
import { showMongoDestination } from '../database-explorer/mongo-destination';
import { privateDestination as en } from '../../../src/i18n/locales/en/common.json';
import { privateDestination as de } from '../../../src/i18n/locales/de/common.json';

export async function confirmPrivateDestination(
  service: 's3' | 'mongodb',
  destination: string,
  settings?: Pick<SettingsQueries, 'get'>,
  parent?: BrowserWindow | null
): Promise<boolean> {
  const language = await nativeDialogLanguage(settings);
  const window = parent ?? BrowserWindow.getFocusedWindow?.() ?? BrowserWindow.getAllWindows?.()[0];
  if (service === 'mongodb' && window?.webContents) {
    return showMongoDestination(window, destination, language);
  }
  const labels = language === 'de' ? de : en;
  const options: MessageBoxOptions = {
    type: 'warning',
    message: labels[service],
    detail: destination,
    buttons: [labels.cancel, labels.allow],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  };
  const { response } = window ? await dialog.showMessageBox(window, options) : await dialog.showMessageBox(options);
  return response === 1;
}

export const s3ApprovalKey = (id: string) => `s3.privateDestination.${id}`;
