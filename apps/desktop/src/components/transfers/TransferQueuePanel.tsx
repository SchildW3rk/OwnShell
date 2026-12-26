import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { cn, formatBytes } from '@ownshell/ui';
import { useHostStore } from '../../stores/useHostStore';
import {
  ChevronDown,
  ChevronUp,
  History,
  Upload,
  Download,
  Pause,
  Play,
  X,
  CheckCircle,
  XCircle,
  Clock,
  Loader2,
} from 'lucide-react';
import {
  useTransferQueue,
  useTransferHistory,
  useTransferMutations,
  useTransferEvents,
  type TransferItem,
  type TransferHistoryItem,
  type TransferProgressEvent,
} from '../../hooks/sftp';

export type TransferPanelMode = 'queue' | 'history' | null;

interface TransferQueuePanelProps {
  mode: TransferPanelMode;
  onModeChange: (mode: TransferPanelMode) => void;
  hidden: boolean;
}

type TransferRow = Pick<
  TransferItem,
  | 'id'
  | 'type'
  | 'status'
  | 'file_name'
  | 'file_size'
  | 'local_path'
  | 'remote_path'
  | 'transferred'
  | 'error'
  | 'completed_at'
>;

export const TransferQueuePanel: React.FC<TransferQueuePanelProps> = ({
  mode,
  onModeChange,
  hidden,
}) => {
  const { t, i18n } = useTranslation();
  const showHistory = mode === 'history';
  const hosts = useHostStore((state) => state.hosts);
  const queue = useTransferQueue();
  const history = useTransferHistory(100, showHistory && !hidden);
  const { pauseTransfer, resumeTransfer, cancelTransfer } = useTransferMutations();

  // Failed jobs leave the queue immediately. Dismiss only their local notices.
  const [failures, setFailures] = useState<TransferRow[]>([]);
  useTransferEvents(
    useCallback((event: TransferProgressEvent) => {
      if (event.status !== 'failed') return;
      const failure: TransferRow = {
        id: event.transferId,
        type: event.type,
        status: 'failed',
        file_name: event.fileName,
        file_size: event.fileSize,
        local_path: event.localPath,
        remote_path: event.remotePath,
        transferred: event.transferred,
        error: event.error ?? null,
        completed_at: null,
      };
      setFailures((previous) => [failure, ...previous]);
    }, [])
  );

  const transfers = queue.data ?? [];
  const empty = transfers.length === 0 && failures.length === 0 && !queue.isError;
  useEffect(() => {
    if (mode === 'queue' && empty) onModeChange(null);
  }, [empty, mode, onModeChange]);

  if (hidden || (!showHistory && empty)) return null;

  const rows: (TransferRow | TransferHistoryItem)[] = showHistory
    ? (history.data ?? [])
    : [...failures, ...transfers];
  const query = showHistory ? history : queue;
  const isOpen = mode !== null;
  const active = transfers.filter(({ status }) => status === 'active').length;
  const pending = transfers.filter(({ status }) => status === 'pending').length;
  const dismissLabel = t('transfers.dismissFailures');

  function historyHost(transfer: TransferHistoryItem) {
    // Transfers started outside a standalone SFTP pane may lack a cached label.
    if (transfer.host_label && transfer.host_label !== 'Unknown Host') return transfer.host_label;
    const host = hosts.find((item) => item.id === transfer.host_id);
    return host?.label || host?.hostname || t('transfers.unknownHost');
  }

  const getStatusIcon = (status: TransferItem['status']) => {
    switch (status) {
      case 'active':
        return <Loader2 className="w-4 h-4 animate-spin text-primary" />;
      case 'pending':
        return <Clock className="w-4 h-4 text-muted-foreground" />;
      case 'paused':
        return <Pause className="w-4 h-4 text-warning" />;
      case 'completed':
        return <CheckCircle className="w-4 h-4 text-success" />;
      case 'failed':
        return <XCircle className="w-4 h-4 text-destructive" />;
      default:
        return null;
    }
  };

  return (
    <div
      className={cn(
        'flex shrink-0 flex-col border-t border-border bg-background text-sm',
        isOpen && 'h-64 max-h-[50%]'
      )}
    >
      <div className="flex h-8 shrink-0 items-center gap-1 pr-2 text-muted-foreground">
        <button
          type="button"
          aria-expanded={isOpen}
          onClick={() => onModeChange(isOpen ? null : 'queue')}
          className="flex h-full min-w-0 items-center gap-2 px-3 font-medium hover:text-foreground"
        >
          {isOpen ? <ChevronDown className="size-4" /> : <ChevronUp className="size-4" />}
          <span className="truncate">
            {t(showHistory ? 'transfers.history' : 'transfers.title')}
          </span>
          {!showHistory && transfers.length > 0 && (
            <span className="rounded bg-primary/15 px-1.5 text-xs text-primary">
              {transfers.length}
            </span>
          )}
        </button>
        {failures.length > 0 && (
          <div className="flex items-center gap-1 text-foreground">
            <button
              type="button"
              className="flex items-center gap-1 text-xs hover:underline"
              onClick={() => onModeChange('queue')}
            >
              <XCircle className="size-3.5 text-destructive" />
              <span role="status">{t('transfers.failedCount', { count: failures.length })}</span>
            </button>
            <button
              type="button"
              className="rounded p-1 hover:bg-secondary"
              title={dismissLabel}
              aria-label={dismissLabel}
              onClick={() => setFailures([])}
            >
              <X className="size-3.5" />
            </button>
          </div>
        )}
        {query.isError && (
          <span role="alert" className="truncate text-xs">
            {t('transfers.loadFailed')}
          </span>
        )}
        <div className="ml-auto flex items-center gap-2 text-xs">
          {!showHistory && active > 0 && (
            <span>
              {active} {t('transfers.active')}
            </span>
          )}
          {!showHistory && pending > 0 && (
            <span>
              {pending} {t('transfers.pending')}
            </span>
          )}
          {showHistory ? (
            <>
              {transfers.length > 0 && (
                <button
                  type="button"
                  onClick={() => onModeChange('queue')}
                  className="hover:text-foreground"
                >
                  {t('transfers.title')} ({transfers.length})
                </button>
              )}
              <button
                type="button"
                className="rounded p-1 hover:bg-secondary"
                aria-label={t('common.close')}
                onClick={() => onModeChange(null)}
              >
                <X className="size-4" />
              </button>
            </>
          ) : (
            <button
              type="button"
              className="rounded p-1 hover:bg-secondary"
              title={t('transfers.history')}
              aria-label={t('transfers.history')}
              onClick={() => onModeChange('history')}
            >
              <History className="size-4" />
            </button>
          )}
        </div>
      </div>
      {isOpen && (
        <div className="flex-1 overflow-auto">
          {query.isLoading ? (
            <div className="flex items-center justify-center h-full text-muted-foreground">
              <Loader2 className="w-5 h-5 animate-spin mr-2" />
              {t('common.loading')}
            </div>
          ) : query.isError && !rows.length ? (
            <div className="flex items-center justify-center h-full text-muted-foreground">
              <button type="button" className="underline" onClick={() => void query.refetch()}>
                {t('common.retry')}
              </button>
            </div>
          ) : rows.length === 0 ? (
            <div className="flex items-center justify-center h-full text-muted-foreground">
              {t(showHistory ? 'transfers.noHistory' : 'transfers.noTransfers')}
            </div>
          ) : (
            <table className="w-full text-sm">
              <thead className="bg-secondary sticky top-0">
                <tr className="text-left text-muted-foreground">
                  <th className="px-3 py-2 w-8"></th>
                  <th className="px-3 py-2">{t('common.file')}</th>
                  <th className="px-3 py-2 w-24">{t('common.size')}</th>
                  <th className="px-3 py-2 w-28">
                    {t(showHistory ? 'transfers.host' : 'common.progress')}
                  </th>
                  <th className="px-3 py-2 w-48">{t('common.status')}</th>
                  <th className="px-3 py-2 w-24">
                    {t(showHistory ? 'transfers.time' : 'common.actions')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((transfer) => {
                  const hostLabel = 'host_label' in transfer ? historyHost(transfer) : null;
                  const percentage =
                    transfer.file_size && transfer.file_size > 0
                      ? Math.round((transfer.transferred / transfer.file_size) * 100)
                      : 0;

                  return (
                    <tr
                      key={`${transfer.id}-${transfer.status}`}
                      className="border-t border-border hover:bg-secondary/50"
                    >
                      {/* Type Icon */}
                      <td className="px-3 py-2">
                        {transfer.type === 'upload' ? (
                          <Upload className="w-4 h-4 text-primary" />
                        ) : (
                          <Download className="w-4 h-4 text-primary" />
                        )}
                      </td>

                      {/* File Name */}
                      <td className="px-3 py-2">
                        <div className="truncate max-w-56" title={transfer.file_name}>
                          {transfer.file_name}
                        </div>
                        <div
                          className="text-xs text-muted-foreground truncate max-w-56"
                          title={
                            transfer.type === 'upload' ? transfer.remote_path : transfer.local_path
                          }
                        >
                          {transfer.type === 'upload' ? transfer.remote_path : transfer.local_path}
                        </div>
                      </td>

                      {/* Size */}
                      <td className="px-3 py-2 text-muted-foreground">
                        {transfer.file_size !== null ? formatBytes(transfer.file_size) : '–'}
                      </td>

                      {/* Progress Bar */}
                      <td className="px-3 py-2">
                        {hostLabel !== null ? (
                          <span className="block max-w-40 truncate" title={hostLabel}>
                            {hostLabel}
                          </span>
                        ) : transfer.status === 'active' || transfer.status === 'paused' ? (
                          <div className="flex items-center gap-2">
                            <div className="flex-1 h-2 bg-secondary rounded-full overflow-hidden">
                              <div
                                className={cn(
                                  'h-full transition-all duration-300',
                                  transfer.status === 'paused' ? 'bg-warning' : 'bg-primary'
                                )}
                                style={{ width: `${percentage}%` }}
                              />
                            </div>
                            <span className="text-xs text-muted-foreground w-10 text-right">
                              {percentage}%
                            </span>
                          </div>
                        ) : (
                          <span className="text-muted-foreground">-</span>
                        )}
                      </td>

                      {/* Status */}
                      <td className="px-3 py-2">
                        <div className="flex items-center gap-1">
                          {getStatusIcon(transfer.status)}
                          <span className="whitespace-nowrap text-xs">
                            {t(`transfers.status.${transfer.status}`)}
                          </span>
                        </div>
                        {transfer.error && (
                          <div
                            className="mt-1 text-xs text-muted-foreground [overflow-wrap:anywhere]"
                            title={transfer.error}
                          >
                            {transfer.error}
                          </div>
                        )}
                      </td>

                      {/* Actions */}
                      <td className="px-3 py-2">
                        {showHistory && transfer.completed_at !== null ? (
                          <span className="whitespace-nowrap text-xs text-muted-foreground">
                            {new Date(transfer.completed_at).toLocaleString(i18n.language)}
                          </span>
                        ) : (
                          <div className="flex items-center gap-1">
                            {transfer.status === 'active' && (
                              <button
                                type="button"
                                onClick={() => pauseTransfer.mutate(transfer.id)}
                                className="p-1 hover:bg-secondary rounded"
                                title={t('transfers.pause')}
                              >
                                <Pause className="w-4 h-4" />
                              </button>
                            )}
                            {transfer.status === 'paused' && (
                              <button
                                type="button"
                                onClick={() => resumeTransfer.mutate(transfer.id)}
                                className="p-1 hover:bg-secondary rounded"
                                title={t('transfers.resume')}
                              >
                                <Play className="w-4 h-4" />
                              </button>
                            )}
                            {(transfer.status === 'active' ||
                              transfer.status === 'pending' ||
                              transfer.status === 'paused') && (
                              <button
                                type="button"
                                onClick={() => cancelTransfer.mutate(transfer.id)}
                                className="p-1 hover:bg-secondary rounded text-destructive"
                                title={t('transfers.cancel')}
                              >
                                <X className="w-4 h-4" />
                              </button>
                            )}
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      )}
    </div>
  );
};

export default TransferQueuePanel;
