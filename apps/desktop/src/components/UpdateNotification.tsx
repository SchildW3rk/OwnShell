import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { Button } from '@ownshell/ui';
import { useTranslation } from 'react-i18next';
import { WhatsNewModal } from './changelog/WhatsNewModal';
import { useUpdaterState } from '../hooks/useUpdaterState';

interface UpdateNotificationProps {
  suppress?: boolean;
}

export function UpdateNotification({ suppress = false }: UpdateNotificationProps) {
  const { t, i18n } = useTranslation();
  const { status, setStatus, updateInfo, progress, error, setError } = useUpdaterState();
  const [dismissed, setDismissed] = useState(false);
  const [showWhatsNew, setShowWhatsNew] = useState(false);

  useEffect(() => {
    setDismissed(false);
  }, [status, updateInfo?.version, error]);

  const handleDownload = async () => {
    setStatus('downloading');
    setError(null);
    try {
      await window.electronAPI.updater.downloadUpdate();
    } catch (err) {
      setStatus('error');
      setError(err instanceof Error ? err.message : t('common.unknownError'));
    }
  };

  const visible = !suppress && !dismissed && status !== 'idle' && status !== 'checking';
  const downloading = status === 'downloading';
  const percent = progress ? Math.max(0, Math.min(100, Math.round(progress.percent))) : 0;
  const formatSize = (bytes: number) =>
    (bytes / 1024 / 1024).toLocaleString(i18n.language, { maximumFractionDigits: 1 });

  return (
    <>
      {visible && (
        <section
          aria-labelledby="update-heading"
          className="fixed bottom-4 right-4 z-50 w-[21rem] max-w-[calc(100%-2rem)] rounded-lg border border-border bg-popover p-4 text-popover-foreground shadow-lg"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0 flex-1">
              <h4 id="update-heading" aria-live="polite" className="text-sm font-bold">
                {t(`update.${status}`)}
              </h4>
              {status === 'error' ? (
                <p role="alert" className="mt-1 max-h-40 overflow-auto text-xs break-words">
                  {error || t('common.unknownError')}
                </p>
              ) : (
                <p className="mt-0.5 h-4 truncate text-xs text-muted-foreground tabular-nums">
                  {updateInfo && t('changelog.version', { version: updateInfo.version })}
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={() => setDismissed(true)}
              aria-label={t('common.close')}
              className="-mr-1 -mt-1 flex size-7 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-secondary hover:text-foreground"
            >
              <X aria-hidden className="size-4" />
            </button>
          </div>

          {status !== 'error' && (
            <>
              <div className="my-3 h-0.5 overflow-hidden bg-border">
                {downloading && (
                  <div
                    role="progressbar"
                    aria-labelledby="update-heading"
                    aria-valuenow={progress ? percent : undefined}
                    className="h-full bg-primary motion-safe:transition-[width]"
                    style={{ width: `${percent}%` }}
                  />
                )}
              </div>
              <div className="flex h-8 items-center justify-between gap-2 text-xs">
                {updateInfo && (
                  <button
                    type="button"
                    className="h-full font-semibold whitespace-nowrap hover:underline underline-offset-4"
                    onClick={() => setShowWhatsNew(true)}
                  >
                    {t('update.whatsNew')}
                  </button>
                )}
                {downloading ? (
                  <div className="ml-auto flex items-center gap-2 whitespace-nowrap tabular-nums">
                    {progress && progress.total > 0 && (
                      <span className="text-muted-foreground">
                        {formatSize(progress.transferred)} / {formatSize(progress.total)} MB
                      </span>
                    )}
                    <strong>{progress ? `${percent}%` : '…'}</strong>
                  </div>
                ) : (
                  <Button
                    size="sm"
                    variant="primary"
                    className="ml-auto w-36 whitespace-nowrap text-xs"
                    onClick={
                      status === 'ready'
                        ? () => window.electronAPI.updater.installUpdate()
                        : handleDownload
                    }
                  >
                    {t(status === 'ready' ? 'update.installNow' : 'update.download')}
                  </Button>
                )}
              </div>
            </>
          )}
        </section>
      )}

      {showWhatsNew && updateInfo && (
        <WhatsNewModal
          version={updateInfo.version}
          isOpen={showWhatsNew}
          onClose={() => setShowWhatsNew(false)}
        />
      )}
    </>
  );
}

export default UpdateNotification;
