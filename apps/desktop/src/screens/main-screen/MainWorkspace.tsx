import React from 'react';
import { useTranslation } from 'react-i18next';
import { LayoutDashboard, Terminal as TerminalIcon, X } from 'lucide-react';
import { Button, Select } from '@ownshell/ui';
import { useSidebar } from '../../components/sidebar';
import { settingsPages, vaultPages, type OverlayPage } from './overlayPages';

import { TransferQueuePanel, type TransferPanelMode } from '../../components/transfers';
import { LayoutSwitcher, WorkspaceView } from '../../components/workspace';
import type { WorkspacePane } from './types';
import { WorkspaceStart, type WorkspaceStartProps } from './WorkspaceStart';

interface MainWorkspaceProps extends WorkspaceStartProps {
  overlay: OverlayPage | null;
  onPageChange: (page: OverlayPage | null) => void;
  panes: WorkspacePane[];
  transferPanel: TransferPanelMode;
  onTransferPanelChange: (panel: TransferPanelMode) => void;
}

const SettingsView = React.lazy(() =>
  import('../SettingsView').then((module) => ({ default: module.SettingsView }))
);
const VaultView = React.lazy(() =>
  import('../../components/vault/VaultView').then((module) => ({ default: module.VaultView }))
);

const OverlayLoadingFallback: React.FC = () => (
  <div className="flex h-full items-center justify-center">
    <div className="h-5 w-5 animate-spin rounded-full border-2 border-border border-t-primary" />
  </div>
);

export const MainWorkspace: React.FC<MainWorkspaceProps> = ({
  overlay,
  onPageChange,
  panes,
  transferPanel,
  onTransferPanelChange,
  ...startActions
}) => {
  const { t } = useTranslation();
  const { isExpanded } = useSidebar();
  const settings = overlay?.kind === 'settings';
  const pages = settings ? settingsPages : vaultPages;

  return (
    <div className="flex-1 min-w-0 min-h-0 flex flex-col bg-background relative">
      {overlay && (
        <div className="absolute inset-0 z-50 flex flex-col bg-background">
          <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border pl-4 pr-2">
            {isExpanded ? (
              <h1 className="flex min-w-0 items-center gap-2 text-sm font-medium">
                <overlay.icon className="size-4 shrink-0 text-muted-foreground" />
                <span className="truncate">{t(overlay.label)}</span>
              </h1>
            ) : (
              <div className="min-w-0">
                <Select
                  aria-label={t(settings ? 'settings.title' : 'sidebar.security')}
                  className="h-8 py-1!"
                  value={overlay.id}
                  options={pages.map(({ id, label }) => ({ value: id, label: t(label) }))}
                  onChange={(event) => {
                    const page = pages.find(({ id }) => id === event.target.value);
                    if (page) onPageChange(page);
                  }}
                />
              </div>
            )}
            <Button
              size="sm"
              variant="ghost"
              className="ml-auto size-7 shrink-0 p-0 text-muted-foreground"
              onClick={() => onPageChange(null)}
              aria-label={t(settings ? 'settings.close' : 'common.close')}
            >
              <X className="size-4" />
            </Button>
          </div>
          <div className="min-h-0 flex-1">
            <React.Suspense fallback={<OverlayLoadingFallback />}>
              {settings ? <SettingsView activeTab={overlay.id} /> : <VaultView page={overlay} />}
            </React.Suspense>
          </div>
        </div>
      )}

      <div className="flex-1 min-h-0 flex flex-col" inert={!!overlay}>
        {panes.length > 0 ? (
          <>
            <div className="@container flex h-10 shrink-0 items-center justify-between gap-2 border-b border-shell-panel-border bg-shell-panel px-3">
              <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
                <LayoutDashboard className="h-4 w-4 shrink-0 text-primary" />
                <span className="truncate font-medium text-foreground">{t('workspace.title')}</span>
                <span className="hidden shrink-0 text-muted-foreground @xl:inline">
                  {t('workspace.panes', { count: panes.length })}
                </span>
              </div>

              <div className="flex items-center gap-2">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={startActions.onOpenLocalTerminal}
                  aria-label={t('commandPalette.actions.localTerminal')}
                  title={t('commandPalette.actions.localTerminal')}
                  className="no-drag"
                >
                  <TerminalIcon className="size-4" />
                  <span className="ml-2 hidden @sm:inline">{t('welcome.terminal')}</span>
                </Button>

                <LayoutSwitcher />
              </div>
            </div>

            <div className="flex-1 min-w-0 min-h-0 overflow-hidden">
              <WorkspaceView isVisible={!overlay} />
            </div>
          </>
        ) : (
          <WorkspaceStart {...startActions} />
        )}
      </div>

      <TransferQueuePanel
        mode={transferPanel}
        onModeChange={onTransferPanelChange}
        hidden={!!overlay}
      />
    </div>
  );
};
