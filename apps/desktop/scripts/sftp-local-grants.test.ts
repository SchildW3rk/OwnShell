import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fsPromises from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { link, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { Readable, Writable } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { __testIpcMainHandlers, dialog, webUtils } from 'electron';
import type { Database, TransferQueueTable } from '@ownshell/core';
import { Kysely, SqliteDialect } from 'kysely';
import { setupSSHSftpHandlers } from '../electron/ipc/ssh/sftp';
import { registerSFTPDialogHandlers } from '../electron/ipc/sftp-standalone/dialogs';
import { createSftpStandaloneApi } from '../electron/preload/sftp';
import { grantLocalTransferPath, requireLocalTransferGrant } from '../electron/sftp/bulk-transfer/local-grants';
import { executeDownload, executeUpload } from '../electron/sftp/bulk-transfer/executor';
import { SSH2SFTP } from '../electron/ssh/ssh2-sftp';
import { bulkTransferEngine } from '../electron/sftp/bulk-transfer-engine';
import { insertTransfer } from '../electron/sftp/bulk-transfer/queue-store';

const input = (local_path: string) => ({ local_path, remote_path: '/remote/file' }) as TransferQueueTable;
const signal = new AbortController().signal;
const progress = () => {};

function transferFixture() {
  const downloaded = Buffer.from('download fixture');
  const uploaded: Buffer[] = [];
  const remote = Object.assign(new EventEmitter(), {
    mkdir: (_path: string, callback: () => void) => callback(),
    stat: (_path: string, callback: (error: Error | null, stats: { size: number }) => void) => {
      callback(null, { size: downloaded.length });
    },
    createReadStream: () => Readable.from([downloaded]),
    createWriteStream: () => new Writable({
      write(chunk, _encoding, callback) {
        uploaded.push(chunk);
        callback();
      },
    }),
  });
  return { client: new SSH2SFTP(remote as never), remote, uploaded, downloaded };
}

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
  const { client: sftp, uploaded, downloaded } = transferFixture();
  const upload = path.join(folder, 'upload.txt');
  await writeFile(upload, 'fixture');
  const uploadGrant = await requireLocalTransferGrant(sender, upload, 'upload');
  await executeUpload(input(upload), sftp, signal, progress, uploadGrant);
  assert.equal(Buffer.concat(uploaded.splice(0)).toString(), 'fixture');
  await rm(upload);
  await symlink(outside, upload);
  await assert.rejects(executeUpload(input(upload), sftp, signal, progress, uploadGrant));

  const download = path.join(folder, 'nested', 'download.txt');
  const downloadGrant = await requireLocalTransferGrant(sender, download, 'download');
  await symlink(sibling, path.dirname(download), 'dir');
  await assert.rejects(executeDownload(input(download), sftp, signal, progress, downloadGrant));
  await rm(path.dirname(download));
  await executeDownload(input(download), sftp, signal, progress, downloadGrant);
  assert.deepEqual(await readFile(download), downloaded);
  await rm(download);
  await link(outside, download);
  await assert.rejects(executeDownload(input(download), sftp, signal, progress, downloadGrant));

  await rename(folder, path.join(temp, 'moved'));
  await symlink(sibling, folder, 'dir');
  await assert.rejects(executeDownload(input(download), sftp, signal, progress, downloadGrant));
  assert.deepEqual(uploaded, []);
});

test('upload rejects a changed file identity between local validation and open', async (t) => {
  const folder = await mkdtemp(path.join(tmpdir(), 'ownshell-sftp-upload-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const target = path.join(folder, 'upload.txt');
  await writeFile(target, 'original fixture');
  const sender = {};
  await grantLocalTransferPath(sender, folder, 'upload', true);
  const grant = await requireLocalTransferGrant(sender, target, 'upload');
  const { client, uploaded } = transferFixture();
  const open = fsPromises.open;
  const swap = t.mock.method(fsPromises, 'open', async (file, flags, mode) => {
    if (path.basename(String(file)) === 'upload.txt') {
      await rename(target, path.join(folder, 'original.txt'));
      await writeFile(target, 'replacement fixture');
    }
    return open(file, flags, mode);
  });

  await assert.rejects(executeUpload(input(target), client, signal, progress, grant));
  assert.equal(swap.mock.calls.filter(({ arguments: args }) => path.basename(String(args[0])) === 'upload.txt').length, 1);
  assert.deepEqual(uploaded, []);
});

test('download stays in the opened directory when the selected path changes before temp creation', async (t) => {
  const temp = await mkdtemp(path.join(tmpdir(), 'ownshell-sftp-download-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const folder = path.join(temp, 'selected');
  const moved = path.join(temp, 'moved');
  await mkdir(folder);
  const target = path.join(folder, 'download.txt');
  await writeFile(target, 'original fixture');
  const sender = {};
  await grantLocalTransferPath(sender, target, 'download');
  const grant = await requireLocalTransferGrant(sender, target, 'download');
  const { client } = transferFixture();
  const open = fsPromises.open;
  const swap = t.mock.method(fsPromises, 'open', async (file, flags, mode) => {
    if (String(file).endsWith('.part')) {
      await rename(folder, moved);
      await mkdir(folder);
      await writeFile(target, 'replacement fixture');
    }
    return open(file, flags, mode);
  });
  const transfer = t.mock.method(client, 'downloadFile');

  await assert.rejects(executeDownload(input(target), client, signal, progress, grant));
  assert.equal(swap.mock.calls.filter(({ arguments: args }) => String(args[0]).endsWith('.part')).length, 1);
  assert.equal(transfer.mock.callCount(), 1);
  assert.equal(await readFile(target, 'utf8'), 'replacement fixture');
  assert.equal(await readFile(path.join(moved, 'download.txt'), 'utf8'), 'original fixture');
  assert.deepEqual(await readdir(folder), ['download.txt']);
  assert.deepEqual(await readdir(moved), ['download.txt']);
});

test('successful upload reads the verified descriptor even if the filename changes before streaming', async (t) => {
  const folder = await mkdtemp(path.join(tmpdir(), 'ownshell-sftp-upload-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const target = path.join(folder, 'upload.txt');
  await writeFile(target, 'original fixture');
  const sender = {};
  await grantLocalTransferPath(sender, target, 'upload');
  const grant = await requireLocalTransferGrant(sender, target, 'upload');
  const { client, uploaded } = transferFixture();
  const upload = client.uploadFile.bind(client);
  t.mock.method(client, 'uploadFile', async (...args: Parameters<SSH2SFTP['uploadFile']>) => {
    await rename(target, path.join(folder, 'original.txt'));
    await writeFile(target, 'replacement fixture');
    return upload(...args);
  });

  await executeUpload(input(target), client, signal, progress, grant);
  assert.equal(Buffer.concat(uploaded).toString(), 'original fixture');
});

test('SSH tab applies the same file-handle transfer rules to native dialog selections', async (t) => {
  const temp = await mkdtemp(path.join(tmpdir(), 'ownshell-ssh-tab-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const file = path.join(temp, 'selected.txt');
  await writeFile(file, 'original fixture');
  const { client, remote, uploaded, downloaded } = transferFixture();
  const sessionId = 'a4d5e59d-2cfb-4ceb-b755-6afc368f23cc';
  const mainFrame = { url: 'ownshell://app/index.html' };
  const event = { senderFrame: mainFrame, sender: { mainFrame } };
  setupSSHSftpHandlers({
    activeSessions: new Map([[sessionId, { sftpClient: client }]]),
    ensureSftpClient: async () => client,
    mainWindow: { webContents: { send() {} } },
  } as never);
  t.mock.method(dialog, 'showOpenDialog', async () => ({ canceled: false, filePaths: [file] }));
  t.mock.method(dialog, 'showSaveDialog', async () => ({ canceled: false, filePath: file }));

  const upload = __testIpcMainHandlers.get('ssh:sftp:upload')!;
  const download = __testIpcMainHandlers.get('ssh:sftp:download')!;
  const result = await upload(event, { sessionId, remotePath: '/files' });
  assert.equal(result.success, true);
  assert.equal(Buffer.concat(uploaded).toString(), 'original fixture');

  const remoteStat = t.mock.method(remote, 'stat', (_path, callback) => {
    callback(new Error('Unavailable'), { size: 0 });
  });
  assert.equal((await download(event, { sessionId, remotePath: '/files/selected.txt' })).success, false);
  assert.equal(await readFile(file, 'utf8'), 'original fixture');
  assert.deepEqual(await readdir(temp), ['selected.txt']);
  remoteStat.mock.restore();

  assert.equal((await download(event, { sessionId, remotePath: '/files/selected.txt' })).success, true);
  assert.deepEqual(await readFile(file), downloaded);
});

test('persisted transfers without grants stay paused with a localized reselection notice', async (t) => {
  const sqlite = new DatabaseSync(':memory:');
  const source = readFileSync(path.join(__dirname, '../electron/db/init.ts'), 'utf8');
  const migration = /function getInlineMigration\(\): string \{\s*return `([\s\S]*?)`;/.exec(source);
  assert.ok(migration);
  sqlite.exec(migration[1].replace(/\$\{Date\.now\(\)\}/g, String(Date.now())));
  sqlite.exec(`
    INSERT INTO hosts (id, label, hostname, username, auth_type, created_at, updated_at)
    VALUES ('offline-host', 'Fixture', 'fixture.invalid', 'fixture', 'key', 0, 0)
  `);
  sqlite.exec("INSERT INTO app_settings (key, value, updated_at) VALUES ('language', 'de', 0)");
  const db = new Kysely<Database>({
    dialect: new SqliteDialect({
      database: {
        close: () => sqlite.close(),
        prepare(sql) {
          const statement = sqlite.prepare(sql);
          return {
            reader: statement.columns().length > 0,
            all: (params) => statement.all(...(params as never[])),
            run: (params) => statement.run(...(params as never[])),
            iterate: (params) => statement.iterate(...(params as never[])),
          };
        },
      },
    }),
  });
  t.after(() => db.destroy());
  const id = 'persisted-transfer';
  await insertTransfer(db, {
    hostId: 'offline-host', type: 'upload', localPath: '/fixture/file', remotePath: '/remote/file',
  }, id);
  await db.updateTable('transfer_queue').set({ status: 'active' }).where('id', '=', id).execute();
  bulkTransferEngine.setup(db, { isDestroyed: () => true } as never);

  await bulkTransferEngine.resumePendingTransfers();
  const [entry] = await bulkTransferEngine.getQueue();
  assert.equal(entry.status, 'paused');
  assert.match(entry.error ?? '', /Wähle die lokale Datei/);
  await assert.rejects(bulkTransferEngine.resumeTransfer(id), /Wähle die lokale Datei/);
  assert.equal((await db.selectFrom('transfer_queue').select('status').executeTakeFirst())?.status, 'paused');
  assert.deepEqual(await bulkTransferEngine.getHistory(), []);
});
