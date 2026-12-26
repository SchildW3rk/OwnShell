import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useHostStore } from '../stores/useHostStore';
import { useSnippetStore } from '../stores/useSnippetStore';
import { useQueryClient } from '@tanstack/react-query';
import { useUpdaterState } from '../hooks/useUpdaterState';
import toast from 'react-hot-toast';

import { AboutTab } from './settings-view/AboutTab';
import { DataTab } from './settings-view/DataTab';
import { GeneralTab } from './settings-view/GeneralTab';
import { UpdatesTab } from './settings-view/UpdatesTab';
import { AppearanceSettings } from './settings-view/AppearanceSettings';
import { WhatsNewModal } from '../components/changelog/WhatsNewModal';
import type { BackupMode, SettingsTab } from './settings-view/types';

interface SettingsViewProps {
  activeTab: SettingsTab;
}

const QUERY_HISTORY_ENABLED_SETTING = 'dbExplorer.queryHistory.enabled';

export const SettingsView: React.FC<SettingsViewProps> = ({ activeTab }) => {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [autoLockTimeout, setAutoLockTimeout] = useState('5');
  const [savedTimeout, setSavedTimeout] = useState('5');

  const [lockSaved, setLockSaved] = useState(false);
  const [backupMode, setBackupMode] = useState<BackupMode>('none');
  const [backupPassword, setBackupPassword] = useState('');
  const [backupPasswordConfirm, setBackupPasswordConfirm] = useState('');
  const [backupLoading, setBackupLoading] = useState(false);
  const [backupError, setBackupError] = useState('');
  const [backupSuccess, setBackupSuccess] = useState('');
  const [queryHistoryEnabled, setQueryHistoryEnabled] = useState(true);

  const [appVersion, setAppVersion] = useState<string>('...');
  const {
    status: updateStatus,
    lastChecked,
    setStatus: setUpdateStatus,
    updateInfo,
    progress,
    error: updateError,
    setError: setUpdateError,
    autoUpdateEnabled,
    setAutoUpdateEnabled,
  } = useUpdaterState();
  const availableVersion = updateInfo?.version ?? null;
  const downloadProgress =
    updateStatus === 'ready' ? 100 : progress ? Math.round(progress.percent) : 0;
  const [showUpdateDetails, setShowUpdateDetails] = useState(false);

  useEffect(() => {
    window.electronAPI.updater
      .getVersion()
      .then(setAppVersion)
      .catch(() => setAppVersion('?'));

    window.electronAPI.settings
      .get(QUERY_HISTORY_ENABLED_SETTING)
      .then((value) => setQueryHistoryEnabled(value !== 'false'))
      .catch(() => setQueryHistoryEnabled(true));

    window.electronAPI.crypto
      .getAutoLockTimeout()
      .then((minutes) => {
        setAutoLockTimeout(String(minutes));
        setSavedTimeout(String(minutes));
      })
      .catch(() => {
        // Keep the default shown; the main process still enforces its stored value.
      });
  }, []);

  const handleSaveAutoLock = async () => {
    const minutes = Number(autoLockTimeout);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 60) {
      toast.error(t('settings.autoLockInvalid'));
      return;
    }
    try {
      const result = await window.electronAPI.crypto.setAutoLockTimeout(minutes);
      if (result.success) {
        setSavedTimeout(autoLockTimeout);
        setLockSaved(true);
      } else {
        toast.error(result.error || t('settings.autoLockSaveFailed'));
      }
    } catch {
      toast.error(t('settings.autoLockSaveFailed'));
    }
  };

  const handleToggleAutoUpdate = async (enabled: boolean) => {
    try {
      const result = await window.electronAPI.updater.setAutoUpdate(enabled);
      if (result.success) {
        setAutoUpdateEnabled(enabled);
        toast.success(t('settings.saved'));
      } else {
        toast.error(result.error || t('settings.saveFailed'));
      }
    } catch {
      toast.error(t('settings.saveFailed'));
    }
  };

  const handleCheckForUpdates = async () => {
    setUpdateStatus('checking');
    setUpdateError(null);
    try {
      const result: unknown = await window.electronAPI.updater.checkForUpdates();
      if (result && typeof result === 'object' && 'success' in result && result.success === false) {
        setUpdateStatus('error');
        setUpdateError(
          'error' in result && typeof result.error === 'string' ? result.error : t('update.error')
        );
      }
    } catch (error) {
      setUpdateStatus('error');
      setUpdateError(error instanceof Error ? error.message : t('update.error'));
    }
  };

  const handleDownloadUpdate = async () => {
    try {
      await window.electronAPI.updater.downloadUpdate();
    } catch (error) {
      setUpdateStatus('error');
      setUpdateError(error instanceof Error ? error.message : t('update.error'));
    }
  };

  const handleToggleQueryHistory = async (enabled: boolean) => {
    try {
      await window.electronAPI.settings.set(
        QUERY_HISTORY_ENABLED_SETTING,
        enabled ? 'true' : 'false'
      );
      setQueryHistoryEnabled(enabled);
      toast.success(t('settings.saved'));
    } catch {
      toast.error(t('settings.saveFailed'));
    }
  };

  const resetBackupState = () => {
    setBackupMode('none');
    setBackupPassword('');
    setBackupPasswordConfirm('');
    setBackupError('');
    setBackupSuccess('');
  };

  // Leave neither passwords nor old status messages in a hidden form.
  useEffect(() => {
    if (activeTab !== 'data' && !backupLoading) resetBackupState();
  }, [activeTab, backupLoading]);

  const handleExportBackup = async () => {
    if (backupPassword.length < 4) {
      setBackupError(t('backup.passwordLength'));
      return;
    }
    if (backupPassword !== backupPasswordConfirm) {
      setBackupError(t('backup.passwordMismatch'));
      return;
    }

    setBackupLoading(true);
    setBackupError('');
    setBackupSuccess('');

    try {
      const result = await window.electronAPI.backup.export(backupPassword);
      if (result.success) {
        setBackupSuccess(t('backup.savedTo', { path: result.filePath }));
        setBackupMode('none');
        setBackupPassword('');
        setBackupPasswordConfirm('');
      } else if (result.error !== 'Export canceled') {
        setBackupError(
          result.i18nKey
            ? t(result.i18nKey, result.i18nParams)
            : result.error || t('backup.exportFailed')
        );
      }
    } catch (err) {
      setBackupError(err instanceof Error ? err.message : t('backup.exportFailed'));
    } finally {
      setBackupLoading(false);
    }
  };

  const handleImportBackup = async () => {
    if (!backupPassword) {
      setBackupError(t('backup.passwordRequired'));
      return;
    }

    setBackupLoading(true);
    setBackupError('');
    setBackupSuccess('');

    try {
      const result = await window.electronAPI.backup.import(backupPassword);
      if (result.success && result.counts) {
        // Backups now also restore vault, DB, project and API data, so refetch every query.
        await Promise.all([
          useHostStore.getState().loadHosts(),
          useSnippetStore.getState().loadSnippets(),
          queryClient.invalidateQueries(),
        ]);

        setBackupSuccess(t('backup.importSuccess', { ...result.counts }));
        setBackupMode('none');
        setBackupPassword('');
      } else if (result.error !== 'Import canceled') {
        setBackupError(
          result.i18nKey
            ? t(result.i18nKey, result.i18nParams)
            : result.error || t('backup.importFailed')
        );
      }
    } catch (err) {
      setBackupError(err instanceof Error ? err.message : t('backup.importFailed'));
    } finally {
      setBackupLoading(false);
    }
  };

  return (
    <>
      <div key={activeTab} className="h-full overflow-y-auto">
        <div className="@container w-full max-w-[52rem] px-5 py-5 sm:px-7">
          {activeTab === 'general' && (
            <GeneralTab
              autoLockTimeout={autoLockTimeout}
              saved={lockSaved}
              onAutoLockTimeoutChange={(value) => {
                setLockSaved(false);
                setAutoLockTimeout(value);
              }}
              changed={autoLockTimeout !== savedTimeout}
              onSave={handleSaveAutoLock}
            />
          )}
          {activeTab === 'appearance' && <AppearanceSettings />}
          {activeTab === 'updates' && (
            <UpdatesTab
              appVersion={appVersion}
              autoUpdateEnabled={autoUpdateEnabled}
              updateStatus={updateStatus}
              lastChecked={lastChecked}
              availableVersion={availableVersion}
              downloadProgress={downloadProgress}
              updateError={updateError}
              onToggleAutoUpdate={handleToggleAutoUpdate}
              onCheckForUpdates={handleCheckForUpdates}
              onDownloadUpdate={handleDownloadUpdate}
              onInstallUpdate={() => window.electronAPI.updater.installUpdate()}
              onShowUpdateDetails={() => setShowUpdateDetails(true)}
            />
          )}

          {activeTab === 'data' && (
            <DataTab
              backupMode={backupMode}
              backupPassword={backupPassword}
              backupPasswordConfirm={backupPasswordConfirm}
              backupLoading={backupLoading}
              backupError={backupError}
              backupSuccess={backupSuccess}
              queryHistoryEnabled={queryHistoryEnabled}
              onBackupModeChange={setBackupMode}
              onBackupPasswordChange={setBackupPassword}
              onBackupPasswordConfirmChange={setBackupPasswordConfirm}
              onResetBackupState={resetBackupState}
              onExportBackup={handleExportBackup}
              onImportBackup={handleImportBackup}
              onToggleQueryHistory={handleToggleQueryHistory}
            />
          )}

          {activeTab === 'about' && <AboutTab appVersion={appVersion} />}
        </div>
      </div>

      {showUpdateDetails && availableVersion && (
        <WhatsNewModal
          version={availableVersion}
          isOpen={showUpdateDetails}
          onClose={() => setShowUpdateDetails(false)}
        />
      )}
    </>
  );
};
