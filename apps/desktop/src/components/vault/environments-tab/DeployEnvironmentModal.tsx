import React from 'react';
import { Loader2 } from 'lucide-react';
import { Button } from '@ownshell/ui';
import { VaultEnvironmentsTable } from '@ownshell/core';
import { useTranslation } from 'react-i18next';

interface DeployEnvironmentModalProps {
  environment: VaultEnvironmentsTable;
  hostLabel: string | undefined;
  deployPath: string;
  isDeploying: boolean;
  onDeployPathChange: (deployPath: string) => void;
  onDeploy: () => void;
  onClose: () => void;
}

export const DeployEnvironmentModal: React.FC<DeployEnvironmentModalProps> = ({
  environment,
  hostLabel,
  deployPath,
  isDeploying,
  onDeployPathChange,
  onDeploy,
  onClose,
}) => {
  const { t } = useTranslation();

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      <div
        className="absolute inset-0 bg-black/60 backdrop-blur-sm"
        onClick={isDeploying ? undefined : onClose}
      />

      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="deploy-title"
        className="shell-dialog relative w-full max-w-md rounded-lg border border-border bg-card p-6 shadow-2xl transition-colors duration-200"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id="deploy-title" className="mb-4 text-xl font-semibold text-foreground">
          {t('vault.deployModalTitle')}
        </h2>
        <dl className="mb-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 border-y border-border py-3 text-sm [overflow-wrap:anywhere]">
          <dt className="text-muted-foreground">{t('vault.project')}</dt>
          <dd>
            {environment.project} / {environment.name}
          </dd>
          <dt className="text-muted-foreground">{t('vault.deployHost')}</dt>
          <dd className="font-mono">{hostLabel ?? t('vault.hostNotFound')}</dd>
        </dl>
        <div className="mb-4">
          <label htmlFor="deploy-path" className="mb-1 block text-sm text-muted-foreground">
            {t('vault.remotePath')}
          </label>
          <input
            id="deploy-path"
            disabled={isDeploying}
            type="text"
            value={deployPath}
            onChange={(e) => onDeployPathChange(e.target.value)}
            className="w-full rounded-md border border-border bg-secondary px-3 py-2 text-foreground transition-colors duration-200"
            placeholder={t('vault.remotePathPlaceholder')}
          />
          <p className="mt-1 text-xs text-muted-foreground">{t('vault.remotePathHint')}</p>
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" disabled={isDeploying} onClick={onClose}>
            {t('vault.cancel')}
          </Button>
          <Button onClick={onDeploy} disabled={isDeploying || !deployPath.trim() || !hostLabel}>
            {isDeploying ? <Loader2 className="h-4 w-4 animate-spin" /> : t('vault.deploy')}
          </Button>
        </div>
      </div>
    </div>
  );
};
