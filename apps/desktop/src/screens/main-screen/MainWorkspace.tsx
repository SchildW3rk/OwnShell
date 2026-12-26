import React from 'react';
import { useTranslation } from 'react-i18next';
import { Cloud, LayoutDashboard, Server, Terminal as TerminalIcon, X } from 'lucide-react';
import { Button, Select } from '@ownshell/ui';
import { useSidebar } from '../../components/sidebar';
import { settingsPages, vaultPages, type OverlayPage } from './overlayPages';

import { TransferQueuePanel, type TransferPanelMode } from '../../components/transfers';
import { LayoutSwitcher, WorkspaceView } from '../../components/workspace';
import type { WorkspacePane } from './types';

interface MainWorkspaceProps {
  overlay: OverlayPage | null;
  onPageChange: (page: OverlayPage | null) => void;
  panes: WorkspacePane[];
  transferPanel: TransferPanelMode;
  onOpenLocalTerminal: () => void;
  onAddHost: () => void;
  onAddStorage: () => void;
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
  onOpenLocalTerminal,
  onAddHost,
  onAddStorage,
  onTransferPanelChange,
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
            <div className="flex h-9 items-center justify-between border-b border-border bg-surface/80 px-3">
              <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
                <LayoutDashboard className="h-4 w-4 shrink-0 text-primary" />
                <span className="truncate font-medium text-foreground">Workspace</span>
                <span className="shrink-0 text-muted-foreground/70">
                  {panes.length} {panes.length === 1 ? 'pane' : 'panes'}
                </span>
              </div>

              <div className="flex items-center gap-2">
                <Button variant="ghost" size="sm" onClick={onOpenLocalTerminal} className="no-drag">
                  <TerminalIcon className="w-4 h-4 mr-2" />
                  Local
                </Button>

                <LayoutSwitcher />
              </div>
            </div>

            <div className="flex-1 min-w-0 min-h-0 overflow-hidden">
              <WorkspaceView isVisible={!overlay} />
            </div>
          </>
        ) : (
          <div className="flex-1 flex items-center justify-center">
            <div className="text-center">
              <div className="w-24 h-24 bg-background-secondary rounded-full flex items-center justify-center mx-auto mb-6">
                <Server className="w-12 h-12 text-muted-foreground" />
              </div>
              <h2 className="text-2xl font-bold text-foreground mb-2">{t('welcome.title')}</h2>
              <p className="text-muted-foreground mb-6 max-w-md">{t('welcome.description')}</p>
              <div className="flex justify-center gap-3">
                <Button variant="primary" onClick={onAddHost} className="no-drag">
                  <Server className="w-4 h-4 mr-2" />
                  {t('welcome.addHost')}
                </Button>
                <Button variant="secondary" onClick={onOpenLocalTerminal} className="no-drag">
                  <TerminalIcon className="w-4 h-4 mr-2" />
                  Local Terminal
                </Button>
                <Button variant="secondary" onClick={onAddStorage} className="no-drag">
                  <Cloud className="w-4 h-4 mr-2" />
                  {t('welcome.addStorage')}
                </Button>
              </div>
            </div>
          </div>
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
