import React, { useState } from 'react';
import {
  AlertCircle,
  CheckCircle,
  ChevronRight,
  Download,
  LockKeyhole,
  Upload,
} from 'lucide-react';
import { Button, ConfirmDialog, FormInput } from '@ownshell/ui';
import { useTranslation } from 'react-i18next';
import { SettingSwitch } from './SettingSwitch';
import type { BackupMode } from './types';

const BACKUP_INCLUDES = [
  'settings.backupIncludesHosts',
  'settings.backupIncludesKeys',
  'settings.backupIncludesTunnels',
  'settings.backupIncludesSnippets',
  'settings.backupIncludesS3',
  'settings.backupIncludesVault',
  'settings.backupIncludesDatabases',
  'settings.backupIncludesMongo',
  'settings.backupIncludesProjects',
  'settings.backupIncludesFolders',
  'settings.backupIncludesNotes',
  'settings.backupIncludesApi',
] as const;

interface DataTabProps {
  backupMode: BackupMode;
  backupPassword: string;
  backupPasswordConfirm: string;
  backupLoading: boolean;
  backupError: string;
  backupSuccess: string;
  queryHistoryEnabled: boolean;
  onBackupModeChange: (mode: BackupMode) => void;
  onBackupPasswordChange: (password: string) => void;
  onBackupPasswordConfirmChange: (password: string) => void;
  onResetBackupState: () => void;
  onExportBackup: () => void;
  onImportBackup: () => void;
  onToggleQueryHistory: (enabled: boolean) => void;
}

export const DataTab: React.FC<DataTabProps> = ({
  backupMode,
  backupPassword,
  backupPasswordConfirm,
  backupLoading,
  backupError,
  backupSuccess,
  queryHistoryEnabled,
  onBackupModeChange,
  onBackupPasswordChange,
  onBackupPasswordConfirmChange,
  onResetBackupState,
  onExportBackup,
  onImportBackup,
  onToggleQueryHistory,
}) => {
  const { t } = useTranslation();

  const [confirmRestore, setConfirmRestore] = useState(false);
  const exporting = backupMode === 'export';
  function start(mode: 'export' | 'import') {
    onResetBackupState();
    onBackupModeChange(mode);
  }

  return (
    <div className="space-y-6">
      <section className="overflow-hidden rounded-lg border border-border bg-card">
        <div className="space-y-4 p-5">
          <div className="space-y-1.5">
            <h2 className="flex items-center gap-2 text-sm font-semibold">
              <LockKeyhole className="size-4 text-primary" />
              {t('settings.encryptedBackup')}
            </h2>
            <p className="text-sm leading-relaxed text-muted-foreground">
              {t('settings.backupDescription')}
            </p>
          </div>
          {backupMode === 'none' ? (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" className="gap-2" onClick={() => start('export')}>
                <Download className="size-4" />
                {t('settings.exportBackup')}
              </Button>
              <Button
                size="sm"
                className="gap-2"
                variant="secondary"
                onClick={() => start('import')}
              >
                <Upload className="size-4" />
                {t('settings.importBackup')}
              </Button>
            </div>
          ) : (
            <form
              key={backupMode}
              className="space-y-4 border-t border-border pt-4"
              onSubmit={(event) => {
                event.preventDefault();
                if (backupLoading || confirmRestore) return;
                if (exporting) onExportBackup();
                else setConfirmRestore(true);
              }}
            >
              <p className="text-sm font-medium">
                {t(exporting ? 'settings.exportDescription' : 'settings.importDescription')}
              </p>
              <div className="grid gap-3 @xl:grid-cols-2">
                <div className="space-y-1">
                  <label htmlFor="backup-password" className="block text-xs font-medium">
                    {t('settings.backupPassword')}
                  </label>
                  <FormInput
                    id="backup-password"
                    type="password"
                    autoComplete={exporting ? 'new-password' : 'current-password'}
                    value={backupPassword}
                    autoFocus
                    disabled={backupLoading}
                    required
                    maxLength={1024}
                    onChange={(e) => onBackupPasswordChange(e.target.value)}
                  />
                </div>
                {exporting && (
                  <div className="space-y-1">
                    <label htmlFor="backup-repeat" className="block text-xs font-medium">
                      {t('settings.confirmPassword')}
                    </label>
                    <FormInput
                      id="backup-repeat"
                      type="password"
                      autoComplete="new-password"
                      value={backupPasswordConfirm}
                      disabled={backupLoading}
                      required
                      maxLength={1024}
                      onChange={(e) => onBackupPasswordConfirmChange(e.target.value)}
                    />
                  </div>
                )}
              </div>
              {!exporting && (
                <p className="flex items-start gap-2 text-xs leading-relaxed text-destructive">
                  <AlertCircle className="size-4 shrink-0" />
                  {t('settings.importOverwriteWarning')}
                </p>
              )}
              <div className="flex flex-wrap justify-end gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={backupLoading}
                  onClick={onResetBackupState}
                >
                  {t('common.cancel')}
                </Button>
                <Button type="submit" size="sm" isLoading={backupLoading}>
                  {t(exporting ? 'settings.exportToFile' : 'settings.importFromFile')}
                </Button>
              </div>
            </form>
          )}
          {backupError && (
            <p
              role="alert"
              className="flex gap-2 text-sm text-destructive [overflow-wrap:anywhere]"
            >
              <AlertCircle className="mt-0.5 size-4 shrink-0" />
              {backupError}
            </p>
          )}
          {backupSuccess && (
            <p
              role="status"
              className="flex gap-2 text-sm leading-relaxed [overflow-wrap:anywhere]"
            >
              <CheckCircle className="mt-0.5 size-4 shrink-0 text-success" />
              {backupSuccess}
            </p>
          )}
        </div>
        <details className="group/details border-t border-border">
          <summary className="flex cursor-pointer items-center justify-between gap-3 px-5 py-3 text-xs font-medium text-muted-foreground hover:bg-secondary/50 hover:text-foreground">
            {t('settings.backupIncludesTitle')}
            <ChevronRight className="size-4 transition-transform group-open/details:rotate-90" />
          </summary>
          <div className="space-y-3 px-5 pb-4 text-xs leading-relaxed text-muted-foreground">
            <ul className="grid list-disc gap-x-6 gap-y-1 pl-4 @xl:grid-cols-2">
              {BACKUP_INCLUDES.map((key) => (
                <li key={key}>{t(key)}</li>
              ))}
            </ul>
            <p>{t('settings.backupExcludesMaster')}</p>
          </div>
        </details>
      </section>
      <SettingSwitch
        checked={queryHistoryEnabled}
        title={t('settings.storeQueryHistory')}
        description={t('settings.storeQueryHistoryDescription')}
        onChange={onToggleQueryHistory}
      />
      <ConfirmDialog
        isOpen={confirmRestore}
        variant="danger"
        title={t('settings.confirmRestore')}
        message={t('backup.importWarning')}
        cancelLabel={t('common.cancel')}
        confirmLabel={t('settings.importFromFile')}
        onCancel={() => setConfirmRestore(false)}
        onConfirm={() => {
          setConfirmRestore(false);
          onImportBackup();
        }}
      />
    </div>
  );
};
