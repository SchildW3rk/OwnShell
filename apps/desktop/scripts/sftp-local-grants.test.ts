import assert from 'node:assert/strict';
import { link, mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { __testIpcMainHandlers, dialog, webUtils } from 'electron';
import type { ISSHSFTP, TransferQueueTable } from '@ownshell/core';
import { registerSFTPDialogHandlers } from '../electron/ipc/sftp-standalone/dialogs';
import { createSftpStandaloneApi } from '../electron/preload/sftp';
import { requireLocalTransferGrant } from '../electron/sftp/bulk-transfer/local-grants';
import { executeDownload, executeUpload } from '../electron/sftp/bulk-transfer/executor';

test('SFTP file grants originate in native selections or Electron-backed preload files', async (t) => {
  const temp = await mkdtemp(path.join(tmpdir(), 'ownshell-sftp-grants-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const mainFrame = { url: 'ownshell://app/index.html' };
  const sender = { mainFrame };
  const event = { senderFrame: mainFrame, sender };
  registerSFTPDialogHandlers();
  const ipc = {
    invoke(channel: string, ...args: unknown[]) {
      return __testIpcMainHandlers.get(channel)!(event, ...args);
    },
  };
  const api = createSftpStandaloneApi(ipc as never);
  const picked = path.join(temp, 'picked.txt');
  const sibling = path.join(temp, 'sibling.txt');
  const dropped = path.join(temp, 'dropped.txt');
  for (const file of [picked, sibling, dropped]) await writeFile(file, 'fixture');
  await assert.rejects(requireLocalTransferGrant(sender, picked, 'upload'));

  t.mock.method(dialog, 'showOpenDialog', async () => ({ canceled: false, filePaths: [picked] }));
  assert.equal((await api.showOpenDialog()).success, true);
  await requireLocalTransferGrant(sender, picked, 'upload');
  await assert.rejects(requireLocalTransferGrant({}, picked, 'upload'));
  await assert.rejects(requireLocalTransferGrant(sender, picked, 'download'));
  await assert.rejects(requireLocalTransferGrant(sender, sibling, 'upload'));

  const dropFile = new File([], 'dropped.txt');
  t.mock.method(webUtils, 'getPathForFile', (file: unknown) => {
    if (!(file instanceof File)) throw new TypeError('Expected an Electron File');
    return file === dropFile ? dropped : '';
  });
  await assert.rejects(api.grantDroppedFiles([sibling as unknown as File]), TypeError);
  assert.equal((await api.grantDroppedFiles([new File([], 'synthetic.txt')])).success, false);
  assert.equal((await api.grantDroppedFiles([dropFile])).success, true);
  await requireLocalTransferGrant(sender, dropped, 'upload');
  await assert.rejects(requireLocalTransferGrant(sender, sibling, 'upload'));

  const saved = path.join(temp, 'save.txt');
  t.mock.method(dialog, 'showSaveDialog', async () => ({ canceled: false, filePath: saved }));
  assert.equal((await api.showSaveDialog()).success, true);
  await requireLocalTransferGrant(sender, saved, 'download');
  await assert.rejects(requireLocalTransferGrant(sender, sibling, 'download'));
});

test('queued SFTP transfers recheck directory, symlink and hard-link boundaries before local I/O', async (t) => {
  const temp = await mkdtemp(path.join(tmpdir(), 'ownshell-sftp-grants-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const folder = path.join(temp, 'selected');
  const sibling = path.join(temp, 'selected-other');
  await mkdir(folder);
  await mkdir(sibling);
  const outside = path.join(sibling, 'outside.txt');
  await writeFile(outside, 'fixture');
  const mainFrame = { url: 'ownshell://app/index.html' };
  const sender = { mainFrame };
  registerSFTPDialogHandlers();
  const select = __testIpcMainHandlers.get('sftp:show-open-dialog')!;
  t.mock.method(dialog, 'showOpenDialog', async () => ({ canceled: false, filePaths: [folder] }));
  assert.equal((await select({ senderFrame: mainFrame, sender }, { transferFolder: true })).success, true);
  await assert.rejects(requireLocalTransferGrant(sender, outside, 'download'));
  const signal = new AbortController().signal;
  const calls: string[] = [];
  const sftp = {
    mkdir: async () => {},
    uploadFile: async (target: string) => { calls.push(target); },
    downloadFile: async (_remote: string, target: string) => { calls.push(target); },
  } as unknown as ISSHSFTP;

  const input = (local_path: string) => ({ local_path, remote_path: '/remote/file' }) as TransferQueueTable;
  const upload = path.join(folder, 'upload.txt');
  await writeFile(upload, 'fixture');
  const uploadGrant = await requireLocalTransferGrant(sender, upload, 'upload');
  await executeUpload(input(upload), sftp, signal, () => {}, uploadGrant);
  assert.deepEqual(calls.splice(0), [await realpath(upload)]);
  await rm(upload);
  await symlink(outside, upload);
  await assert.rejects(executeUpload(input(upload), sftp, signal, () => {}, uploadGrant));

  const download = path.join(folder, 'nested', 'download.txt');
  const downloadGrant = await requireLocalTransferGrant(sender, download, 'download');
  await symlink(sibling, path.dirname(download), 'dir');
  await assert.rejects(executeDownload(input(download), sftp, signal, () => {}, downloadGrant));
  await rm(path.dirname(download));
  await executeDownload(input(download), sftp, signal, () => {}, downloadGrant);
  assert.deepEqual(calls.splice(0), [path.join(await realpath(folder), 'nested', 'download.txt')]);
  await link(outside, download);
  await assert.rejects(executeDownload(input(download), sftp, signal, () => {}, downloadGrant));

  await rename(folder, path.join(temp, 'moved'));
  await symlink(sibling, folder, 'dir');
  await assert.rejects(executeDownload(input(download), sftp, signal, () => {}, downloadGrant));
  assert.deepEqual(calls, []);
});
