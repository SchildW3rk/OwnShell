import type { ISSHSFTP, SFTPTransferProgress, TransferQueueTable } from '@ownshell/core';
import * as path from 'path';
import { SSH2SFTP } from '../../ssh/ssh2-sftp';
import { withLocalDownload, withLocalUpload, type LocalTransferGrant } from './local-grants';

type OnProgress = (progress: SFTPTransferProgress) => void;

function fileHandleClient(sftp: ISSHSFTP): SSH2SFTP {
  if (!(sftp instanceof SSH2SFTP)) throw new Error('SFTP file handles are not supported');
  return sftp;
}

export async function uploadGrantedFile(
  sftp: ISSHSFTP, localPath: string, remotePath: string, grant: LocalTransferGrant, onProgress: OnProgress,
  signal?: AbortSignal
): Promise<void> {
  const client = fileHandleClient(sftp);
  await withLocalUpload(grant, localPath, async (file) => {
    signal?.throwIfAborted();
    await client.uploadFile(file, remotePath, onProgress);
  });
}

export async function downloadGrantedFile(
  sftp: ISSHSFTP, localPath: string, remotePath: string, grant: LocalTransferGrant, onProgress: OnProgress,
  signal?: AbortSignal
): Promise<void> {
  const client = fileHandleClient(sftp);
  await withLocalDownload(grant, localPath, async (file) => {
    signal?.throwIfAborted();
    await client.downloadFile(remotePath, file, onProgress);
  }, signal);
}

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

  signal.throwIfAborted();
  await uploadGrantedFile(sftp, transfer.local_path, transfer.remote_path, grant, (progress) => {
    signal.throwIfAborted();
    onProgress(progress.transferred, progress.percentage, progress.total);
  }, signal);
}

export async function executeDownload(
  transfer: TransferQueueTable,
  sftp: ISSHSFTP,
  signal: AbortSignal,
  onProgress: (transferred: number, percentage: number, total: number) => void,
  grant: LocalTransferGrant
): Promise<void> {
  signal.throwIfAborted();
  await downloadGrantedFile(sftp, transfer.local_path, transfer.remote_path, grant, (progress) => {
    signal.throwIfAborted();
    onProgress(progress.transferred, progress.percentage, progress.total);
  }, signal);
}
