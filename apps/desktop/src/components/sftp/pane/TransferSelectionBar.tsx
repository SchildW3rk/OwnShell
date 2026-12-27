import { useState } from 'react';
import { ArrowLeft, ArrowRight, Trash2, X } from 'lucide-react';
import { Button } from '@ownshell/ui';
import { useTranslation } from 'react-i18next';
import toast from 'react-hot-toast';
import type { FileSelection } from './types';
import { displayRemotePath, joinRemotePath } from './utils';
import {
  useAddTransfer,
  useSFTPConnect,
  useSFTPDisconnect,
  useSFTPStandaloneMutations,
} from '../../../hooks/sftp';

interface Props {
  hostId: string;
  host: string;
  connection: { kind: 'ssh' | 'sftp'; id: string };
  localPath: string;
  remotePath: string;
  local: FileSelection;
  remote: FileSelection;
  setLocal: React.Dispatch<React.SetStateAction<FileSelection>>;
  setRemote: React.Dispatch<React.SetStateAction<FileSelection>>;
  onQueued?: () => void;
}

export function TransferSelectionBar({
  hostId,
  host,
  connection,
  localPath,
  remotePath,
  local,
  remote,
  setLocal,
  setRemote,
  onQueued,
}: Props) {
  const { t } = useTranslation();
  const { addBulk, addDirectory } = useAddTransfer();
  const connect = useSFTPConnect();
  const disconnect = useSFTPDisconnect();
  const { deleteFile } = useSFTPStandaloneMutations(
    connection.kind === 'sftp' ? connection.id : null
  );
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<FileSelection | null>(null);

  async function queue(type: 'upload' | 'download') {
    const upload = type === 'upload';
    const selection = upload ? local : remote;
    const setSelection = upload ? setLocal : setRemote;
    const entries = Array.from(selection, ([path, kind]) => {
      const name = path.split('/').pop() || '';
      return {
        kind,
        name,
        item: {
          hostId,
          type,
          localPath: upload ? path : joinRemotePath(localPath, name),
          remotePath: upload ? joinRemotePath(remotePath, name) : path,
        },
      };
    });
    const files = entries.filter((entry) => entry.kind !== 'directory');
    const folders = entries.filter((entry) => entry.kind === 'directory');
    if (files.length > 500) {
      toast.error(t('files.limit'));
      return;
    }

    setBusy(true);
    setConfirmDelete(null);
    const queued = new Set<string>();
    let folderConnection: string | undefined;
    try {
      // The directory collector needs an independent SFTP client to enumerate remote children.
      if (!upload && folders.length && connection.kind === 'ssh') {
        folderConnection = await connect.mutateAsync({ hostId });
      }
      for (const { item, name } of folders) {
        const ids = await addDirectory.mutateAsync({
          ...item,
          connectionId: folderConnection ?? connection.id,
        });
        if (!ids?.length) toast(t('files.emptyFolder', { name }));
        queued.add(upload ? item.localPath : item.remotePath);
      }
      if (files.length) {
        await addBulk.mutateAsync(files.map((entry) => entry.item));
        for (const { item } of files) queued.add(upload ? item.localPath : item.remotePath);
      }
      if (files.length) toast.success(t('transfers.bulkQueued', { count: files.length }));
      onQueued?.();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('transfers.queueFailed'));
    } finally {
      if (folderConnection)
        disconnect.mutate(folderConnection, { onError: (error) => toast.error(error.message) });
      setSelection((current) => {
        if (current !== selection) return current;
        const remaining = new Map(current);
        for (const path of queued) remaining.delete(path);
        return remaining;
      });
      setBusy(false);
    }
  }

  async function remove() {
    if (confirmDelete !== remote || connection.kind !== 'sftp') return;
    setBusy(true);
    const remaining = new Map(remote);
    try {
      for (const path of remote.keys()) {
        await deleteFile.mutateAsync(path);
        remaining.delete(path);
      }
      toast.success(t('files.filesDeleted', { count: remote.size }));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('transfers.deleteFailed'));
    } finally {
      setRemote((current) => (current === remote ? remaining : current));
      setConfirmDelete(null);
      setBusy(false);
    }
  }

  const row = (upload: boolean) => {
    const count = upload ? local.size : remote.size;
    if (!count) return null;
    const target = upload
      ? host + ' · ' + displayRemotePath(remotePath)
      : t('files.localPane') + ' · ' + localPath;
    const action = upload ? t('files.uploadSelected') : t('files.downloadSelected');
    const Icon = upload ? ArrowRight : ArrowLeft;
    return (
      <div className="@container flex min-w-0 items-center gap-2 border-b border-border bg-surface px-2 py-1">
        <span className="min-w-0 flex-1 truncate text-xs" title={target}>
          {t('files.toTarget', { count, target })}
        </span>
        <Button
          variant="primary"
          size="sm"
          disabled={busy}
          onClick={() => queue(upload ? 'upload' : 'download')}
          className="h-7 shrink-0 gap-1.5 whitespace-nowrap px-2 text-xs"
          aria-label={action + ' (' + count + ')'}
          title={action}
        >
          <Icon className="size-4" />
          <span className="hidden @sm:inline">
            {upload ? t('files.upload') : t('files.download')}
          </span>
          ({count})
        </Button>
        {!upload &&
          connection.kind === 'sftp' &&
          (confirmDelete === remote ? (
            <div className="flex items-center gap-1">
              <Button
                size="sm"
                variant="danger"
                disabled={busy}
                onClick={remove}
                className="h-7 px-2 text-xs"
              >
                {t('files.confirmDelete')} ({count})?
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => setConfirmDelete(null)}
                className="h-7 px-2 text-xs"
              >
                {t('common.cancel')}
              </Button>
            </div>
          ) : (
            <Button
              size="sm"
              variant="ghost"
              title={t('files.deleteSelected')}
              aria-label={t('files.deleteSelected')}
              className="size-7 shrink-0 p-0 text-destructive"
              disabled={busy}
              onClick={() => setConfirmDelete(remote)}
            >
              <Trash2 className="size-4" />
            </Button>
          ))}
        <Button
          variant="ghost"
          size="sm"
          className="size-7 shrink-0 p-0"
          title={t('common.clearSelection')}
          aria-label={t('common.clearSelection')}
          disabled={busy}
          onClick={() => {
            setConfirmDelete(null);
            (upload ? setLocal : setRemote)(new Map());
          }}
        >
          <X className="size-4" />
        </Button>
      </div>
    );
  };

  return (
    <div className="shrink-0">
      {row(true)}
      {row(false)}
    </div>
  );
}
