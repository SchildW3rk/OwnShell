import { SettingsQueries, type Database, type TeamItemKind } from '@ownshell/core';
import { BrowserWindow, dialog, type IpcMainInvokeEvent, type OpenDialogOptions } from 'electron';
import type { Kysely } from 'kysely';
import { DEFAULT_PORT, type Permission } from '@ownshell/sync-protocol';
import { common as enCommon, teamShareConfirmation as en } from '../../src/i18n/locales/en/common.json';
import { common as deCommon, teamShareConfirmation as de } from '../../src/i18n/locales/de/common.json';
import { nativeDialogLanguage } from './dialog-language';

type Sender = IpcMainInvokeEvent['sender'];
export type ShareItem = {
  kind: TeamItemKind;
  name: string;
  risk: 'password' | 'privateKey' | 'privateKeyWithPassphrase' | 'command' | 'noStoredSecret';
};
export type AccessChange =
  | { type: 'approve'; device: string; name: string; code: string; permission: Permission }
  | { type: 'permission'; device: string; name: string; permission: Permission }
  | { type: 'remove' | 'reject'; device: string; name: string }
  | { type: 'recovery'; device: string };
type Confirmation =
  | { type: 'share'; target: { name: string; address: string; via: 'folder' | 'server' }; item: ShareItem }
  | { type: 'access'; target: { name: string; address: string; via: 'server' }; change: AccessChange; items: ShareItem[]; additionalItems: number };

// Keep names and paths on their own lines, including when a label comes from another device.
const display = (value: string) => JSON.stringify(value).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu,
  (char) => `\\u{${char.codePointAt(0)!.toString(16)}}`);

export function displayTeamServer(url: string): string {
  const { hostname, port } = new URL(url);
  return `https://${hostname}:${port || DEFAULT_PORT}`;
}

function usable(window: BrowserWindow, sender: Sender): boolean {
  return !window.isDestroyed() && !sender.isDestroyed() && window.webContents === sender && window.isVisible() && !window.isMinimized();
}

const activeDialogs = new WeakSet<BrowserWindow>();

async function withTeamDialog<T>(
  db: Kysely<Database>,
  sender: Sender,
  show: (window: BrowserWindow, labels: typeof en, cancel: string) => Promise<T>
): Promise<T | null> {
  if (sender.isDestroyed()) return null;
  const window = BrowserWindow.fromWebContents(sender);
  if (!window || !usable(window, sender) || activeDialogs.has(window)) return null;
  activeDialogs.add(window);
  try {
    const german = (await nativeDialogLanguage(new SettingsQueries(db))) === 'de';
    if (!usable(window, sender)) return null;
    window.focus();
    if (!usable(window, sender)) return null;
    const result = await show(window, german ? de : en, (german ? deCommon : enCommon).cancel);
    return usable(window, sender) ? result : null;
  } finally {
    activeDialogs.delete(window);
  }
}

export async function pickDeviceSyncFolder(db: Kysely<Database>, sender: Sender, mode: 'create' | 'join'): Promise<string | null> {
  return withTeamDialog(db, sender, async (window, labels) => {
    const options: OpenDialogOptions = {
      title: mode === 'create' ? labels.pickCreate : labels.pickJoin,
      properties: mode === 'create' ? ['openDirectory', 'createDirectory'] : ['openDirectory'],
    };
    const result = await dialog.showOpenDialog(window, options);
    return result.canceled ? null : (result.filePaths[0] ?? null);
  });
}

export async function confirmTeamShare(db: Kysely<Database>, sender: Sender, request: Confirmation): Promise<boolean> {
  const confirmed = await withTeamDialog(db, sender, async (window, labels, cancel) => {
    const { target } = request;
    const itemText = ({ kind, name, risk }: ShareItem) => `${labels.kinds[kind]} ${display(name)}. ${labels.risks[risk]}`;
    const detail = [
      `${labels.team} ${display(target.name)}`,
      `${labels[target.via]} ${display(target.address)}`,
      '',
    ];
    let message: string;
    let button: string;
    if (request.type === 'share') {
      message = labels.shareTitle;
      button = labels.share;
      detail.push(itemText(request.item), '', target.via === 'folder' ? labels.folderAccess : labels.serverAccess);
    } else {
      const { change } = request;
      message = labels.titles[change.type];
      button = labels.actions[change.type];
      if (change.type === 'recovery') {
        detail.push(`${labels.recoveryDevice} ${change.device}`);
      } else {
        detail.push(`${labels.device} ${display(change.name)} (${change.device})`);
        if ('permission' in change) detail.push(`${labels.permission} ${labels.permissions[change.permission]}`);
        if (change.type === 'approve') detail.push(`${labels.code} ${change.code}`, labels.compareCode);
      }
      if (change.type === 'remove' || change.type === 'reject') {
        detail.push('', labels.accessEffects[change.type]);
      } else {
        detail.push('', labels.entireTeam);
        if (request.items.length) detail.push('', labels.itemPreview, ...request.items.map(itemText));
        if (request.additionalItems) detail.push(labels.additionalItems.replace('{{count}}', String(request.additionalItems)));
      }
    }

    const { response } = await dialog.showMessageBox(window, {
      type: 'warning',
      message,
      detail: detail.join('\n'),
      buttons: [cancel, button],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    return response === 1;
  });
  return confirmed === true;
}
