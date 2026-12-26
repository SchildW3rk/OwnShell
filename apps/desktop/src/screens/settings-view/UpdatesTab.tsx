import { AlertCircle, CheckCircle, Download, Loader2, RefreshCw } from 'lucide-react';
import { Button, cn } from '@ownshell/ui';
import { useTranslation } from 'react-i18next';
import { SettingSwitch } from './SettingSwitch';
import type { UpdateStatus } from './types';

interface UpdateProps {
  appVersion: string;
  lastChecked: number | null;
  autoUpdateEnabled: boolean;
  updateStatus: UpdateStatus;
  availableVersion: string | null;
  downloadProgress: number;
  updateError: string | null;
  onToggleAutoUpdate: (enabled: boolean) => void;
  onCheckForUpdates: () => void;
  onDownloadUpdate: () => void;
  onInstallUpdate: () => void;
  onShowUpdateDetails: () => void;
}

export function UpdatesTab({
  appVersion,
  lastChecked,
  autoUpdateEnabled,
  updateStatus,
  availableVersion,
  downloadProgress,
  updateError,
  onToggleAutoUpdate,
  onCheckForUpdates,
  onDownloadUpdate,
  onInstallUpdate,
  onShowUpdateDetails,
}: UpdateProps) {
  const { t, i18n } = useTranslation();
  const hasKnownUpdate =
    Boolean(availableVersion) &&
    (updateStatus === 'available' || updateStatus === 'downloading' || updateStatus === 'ready');

  const updateStatusLabel =
    updateStatus === 'checking'
      ? t('settings.checking')
      : updateStatus === 'available'
        ? t('settings.updateAvailableStatus')
        : updateStatus === 'downloading'
          ? t('settings.downloadProgress', { progress: downloadProgress })
          : updateStatus === 'ready'
            ? t('settings.readyToInstall')
            : updateStatus === 'error'
              ? t('settings.updateError')
              : t(lastChecked ? 'settings.upToDate' : 'settings.neverChecked');

  return (
    <section className="space-y-4">
      <SettingSwitch
        title={t('settings.autoUpdate')}
        description={t('settings.autoUpdateDescription')}
        checked={autoUpdateEnabled}
        onChange={onToggleAutoUpdate}
      />
      <div className="grid gap-4 border-t border-border pt-4 @lg:grid-cols-3">
        <div className="min-w-0">
          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
            {t('settings.currentVersion')}
          </p>
          <p className="mt-1 font-mono text-sm font-medium text-foreground">{appVersion}</p>
        </div>
        <div className="min-w-0">
          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
            {t('settings.availableVersion')}
          </p>
          <p className="mt-1 font-mono text-sm font-medium text-foreground">
            {availableVersion ?? (lastChecked ? t('settings.noUpdateAvailable') : '—')}
          </p>
        </div>
        <div className="min-w-0">
          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
            {t('settings.updateStatus')}
          </p>
          <div className="mt-1 flex min-w-0 items-center gap-2">
            <span
              className={cn(
                'h-2 w-2 shrink-0 rounded-full',
                updateStatus === 'error'
                  ? 'bg-destructive'
                  : updateStatus === 'ready'
                    ? 'bg-success'
                    : updateStatus === 'available' ||
                        updateStatus === 'downloading' ||
                        updateStatus === 'checking'
                      ? 'bg-primary'
                      : 'bg-muted-foreground'
              )}
            />
            <span className="text-sm font-medium text-foreground">{updateStatusLabel}</span>
          </div>
        </div>
      </div>

      {lastChecked && (
        <p className="text-xs tabular-nums text-muted-foreground">
          {t('settings.lastChecked', {
            time: new Date(lastChecked).toLocaleString(i18n.language, {
              dateStyle: 'medium',
              timeStyle: 'short',
            }),
          })}
        </p>
      )}

      {updateStatus === 'downloading' && (
        <div className="space-y-2 border-t border-border pt-4">
          <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
            <div
              className="h-full rounded-full bg-primary transition-all duration-300"
              style={{ width: `${downloadProgress}%` }}
            />
          </div>
          <p className="text-xs text-muted-foreground">
            {t('settings.downloadProgress', { progress: downloadProgress })}
          </p>
        </div>
      )}

      {updateStatus === 'error' && updateError && (
        <div className="flex items-center gap-2 border-t border-border pt-4">
          <AlertCircle className="h-4 w-4 text-destructive" />
          <span className="text-sm text-destructive">{updateError}</span>
        </div>
      )}

      <div className="flex flex-col gap-2 border-t border-border pt-4 @lg:flex-row @lg:items-center @lg:justify-between">
        {updateStatus !== 'ready' ? (
          <Button
            variant="secondary"
            size="sm"
            onClick={onCheckForUpdates}
            disabled={updateStatus === 'checking' || updateStatus === 'downloading'}
            className="no-drag w-full @lg:w-auto"
          >
            {updateStatus === 'checking' ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                {t('settings.checking')}
              </>
            ) : (
              <>
                <RefreshCw className="mr-2 h-4 w-4" />
                {t(updateStatus === 'error' ? 'settings.retryCheck' : 'settings.checkForUpdates')}
              </>
            )}
          </Button>
        ) : (
          <div className="hidden @lg:block" />
        )}

        <div className="flex flex-col gap-2 @lg:flex-row @lg:justify-end">
          {hasKnownUpdate && (
            <Button
              variant="secondary"
              size="sm"
              onClick={onShowUpdateDetails}
              className="no-drag w-full @lg:w-auto"
            >
              {t('update.whatsNew')}
            </Button>
          )}
          {updateStatus === 'available' && (
            <Button
              variant="primary"
              size="sm"
              onClick={onDownloadUpdate}
              className="no-drag w-full @lg:w-auto"
            >
              <Download className="mr-2 h-4 w-4" />
              {t('settings.downloadUpdate')}
            </Button>
          )}
          {updateStatus === 'ready' && (
            <Button
              variant="primary"
              size="sm"
              onClick={onInstallUpdate}
              className="no-drag w-full @lg:w-auto"
            >
              <CheckCircle className="mr-2 h-4 w-4" />
              {t('settings.installNow')}
            </Button>
          )}
        </div>
      </div>
    </section>
  );
}
