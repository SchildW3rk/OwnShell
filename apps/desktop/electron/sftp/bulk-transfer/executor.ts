import type { ISSHSFTP, TransferQueueTable } from '@ownshell/core';
import * as fs from 'fs';
import * as path from 'path';
import { resolveLocalTransferPath, type LocalTransferGrant } from './local-grants';

export async function executeUpload(
  transfer: TransferQueueTable,
  sftp: ISSHSFTP,
  signal: AbortSignal,
  onProgress: (transferred: number, percentage: number, total: number) => void,
  grant: LocalTransferGrant
): Promise<void> {
  const remoteDir = path.posix.dirname(transfer.remote_path);
  try {
    await sftp.mkdir(remoteDir);
  } catch {
    // Directory might already exist.
  }

  const localPath = await resolveLocalTransferPath(grant, transfer.local_path);
  signal.throwIfAborted();
  await sftp.uploadFile(localPath, transfer.remote_path, (progress) => {
    if (signal.aborted) {
      throw new Error('Transfer aborted');
    }

    onProgress(progress.transferred, progress.percentage, progress.total);
  });
}

export async function executeDownload(
  transfer: TransferQueueTable,
  sftp: ISSHSFTP,
  signal: AbortSignal,
  onProgress: (transferred: number, percentage: number, total: number) => void,
  grant: LocalTransferGrant
): Promise<void> {
  const localPath = await resolveLocalTransferPath(grant, transfer.local_path);
  signal.throwIfAborted();
  await fs.promises.mkdir(path.dirname(localPath), { recursive: true });
  await resolveLocalTransferPath(grant, transfer.local_path);
  signal.throwIfAborted();
  await sftp.downloadFile(transfer.remote_path, localPath, (progress) => {
    if (signal.aborted) {
      throw new Error('Transfer aborted');
    }

    onProgress(progress.transferred, progress.percentage, progress.total);
  });
}
