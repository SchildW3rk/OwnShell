import React from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown, FileInput, SquareTerminal } from 'lucide-react';
import { DropdownMenu } from '@ownshell/ui';

import { HostItem } from '../../components/HostItem';
import { useNoteStore } from '../operational-notes/useNoteStore';
import { useSshImportStore } from './SshConfigImportDialog';
import { useBroadcastStore } from './BroadcastDialog';
import { useMobileExportStore } from './MobileExportDialog';
import { OrganizedSidebarSection } from '../../components/sidebar/OrganizedSidebarSection';
import type { HostsTable, TerminalSession, WorkspacePane } from '../../screens/main-screen/types';

export interface ServersSidebarSectionProps {
  hosts: HostsTable[];
  sshHosts: HostsTable[];
  panes: WorkspacePane[];
  sessions: TerminalSession[];
  isSlim: boolean;
  isLoadingHosts: boolean;
  onAddHost: (connectionType: 'ssh' | 'sftp_only') => void;
  onHostSelect: (hostId: string) => void;
  onEditHost: (host: HostsTable) => void;
  onDeleteHost: (host: HostsTable) => void;
  onUpdateHostOrganization: (
    host: HostsTable,
    update: { favorite?: number; folder_id?: string | null }
  ) => void | Promise<void>;
}

export const ServersSidebarSection: React.FC<ServersSidebarSectionProps> = ({
  hosts,
  sshHosts,
  panes,
  sessions,
  isSlim,
  isLoadingHosts,
  onAddHost,
  onHostSelect,
  onEditHost,
  onDeleteHost,
  onUpdateHostOrganization,
}) => {
  const { t } = useTranslation();

  return (
    <OrganizedSidebarSection
      title={t('sidebar.servers')}
      resourceType="hosts"
      viewSection="hosts"
      getSearchText={(host) => `${host.hostname} ${host.username}`}
      items={sshHosts}
      isLoading={isLoadingHosts}
      emptyMessage={t('sidebar.noHosts')}
      addTitle={t('sidebar.addHost', 'New host')}
      onAddItem={() => onAddHost('ssh')}
      extraHeaderActions={
        <DropdownMenu
          triggerClassName="no-drag flex h-6 items-center gap-1 rounded px-1 text-xs text-shell-panel-muted hover:bg-shell-panel-hover hover:text-shell-panel-foreground"
          trigger={
            <>
              {t('sidebar.tools')}
              <ChevronDown className="size-3" aria-hidden />
            </>
          }
          items={[
            {
              id: 'import',
              label: t('sshImport.open'),
              icon: <FileInput className="size-4" />,
              onClick: () => useSshImportStore.getState().open(),
            },
            {
              id: 'broadcast',
              label: t('broadcast.open'),
              icon: <SquareTerminal className="size-4" />,
              onClick: () => useBroadcastStore.getState().open(),
            },
          ]}
        />
      }
      onUpdateItemOrganization={onUpdateHostOrganization}
      getItemMeta={(host) => ({
        id: host.id,
        label: host.label,
        favorite: host.favorite ?? 0,
        folder_id: host.folder_id ?? null,
        sort_order: host.sort_order ?? 0,
        created_at: host.created_at,
      })}
      renderItem={(host, organizationActions) => (
        <HostItem
          host={host}
          hosts={hosts}
          isActive={panes.some(
            (pane) =>
              pane.type === 'terminal' &&
              sessions.find(
                (session) => session.id === pane.contentId && session.host?.id === host.id
              )
          )}
          onClick={() => onHostSelect(host.id)}
          onEdit={() => onEditHost(host)}
          onDelete={() => onDeleteHost(host)}
          onOpenNote={() =>
            useNoteStore.getState().open({ kind: 'host', id: host.id, name: host.label })
          }
          onShare={() => useMobileExportStore.getState().open([host.id])}
          isSlim={isSlim}
          {...organizationActions}
        />
      )}
    />
  );
};
