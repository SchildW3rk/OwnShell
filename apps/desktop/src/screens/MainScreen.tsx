import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import toast from 'react-hot-toast';

import { useHostStore } from '../stores/useHostStore';
import { useTerminalStore } from '../stores/useTerminalStore';
import { useShallow } from 'zustand/react/shallow';
import { useS3Connections } from '../hooks/s3/useS3Queries';
import { useDeleteS3Connection } from '../hooks/s3/useS3Mutations';
import { useDBConnections, useDeleteDBConnection } from '../hooks/db-explorer';
import { HostsTable, DBConnectionsTable, ProjectsTable } from '@ownshell/core';
import { useSidebar, type SidebarSectionId } from '../components/sidebar';
import { AppHeader } from '../components/AppHeader';
import { useWorkspaceStore } from '../stores/useWorkspaceStore';
import { MainSidebar } from './main-screen/MainSidebar';
import { MainWorkspace } from './main-screen/MainWorkspace';
import { settingsPages, vaultPages, type OverlayPage } from './main-screen/overlayPages';
import type { TransferPanelMode } from '../components/transfers';
import type { EditingS3Connection } from './main-screen/types';
import { useMainApiActions } from './main-screen/useMainApiActions';
import { useMainNavItems } from './main-screen/useMainNavItems';
import { useCloseActiveTerminalPaneShortcut } from './main-screen/useCloseActiveTerminalPaneShortcut';
import { useMainWorkspaceActions } from './main-screen/useMainWorkspaceActions';
import { queryKeys } from '../lib/queryClient';
import { UpdateNotification } from '../components/UpdateNotification';
import { useProjects } from '../features/projects/useProjectQueries';
import { useApiRequests } from '../hooks/api/useApiQueries';
import { useSnippetStore } from '../stores/useSnippetStore';
import { readOnlyErrorText, useTeamAccessStore } from '../stores/useTeamAccessStore';
import {
  CommandPalette,
  useCommandPaletteShortcut,
  type PaletteEntry,
} from './main-screen/CommandPalette';
import type { QuickAccessFavorite } from '../../electron/preload/quick-access';
import { parseQuickAddHost, type QuickAddHost } from '../lib/command-palette';
import { NoteDialogHost } from '../features/operational-notes/NoteDialog';
import {
  SshConfigImportDialogHost,
  useSshImportStore,
} from '../features/servers/SshConfigImportDialog';
import { BroadcastDialogHost, useBroadcastStore } from '../features/servers/BroadcastDialog';
import {
  MobileExportDialogHost,
  useMobileExportStore,
} from '../features/servers/MobileExportDialog';
import { useNoteStore } from '../features/operational-notes/useNoteStore';

const MainDialogs = React.lazy(() =>
  import('./main-screen/MainDialogs').then((module) => ({ default: module.MainDialogs }))
);

export const MainScreen: React.FC = () => {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();

  const { hosts, loadHosts, deleteHost, isLoading: isLoadingHosts } = useHostStore();
  const { sessions, createSession, createLocalSession, setActiveSession } = useTerminalStore(
    useShallow((state) => ({
      sessions: state.sessions,
      createSession: state.createSession,
      createLocalSession: state.createLocalSession,
      setActiveSession: state.setActiveSession,
    }))
  );
  const { isSlim } = useSidebar();

  // Workspace store (v1.20.0 - Single Source of Truth)
  const { panes, addPane, removePane, setActivePane, updatePane } = useWorkspaceStore();

  // S3 connections via TanStack Query
  const { data: s3Connections = [], isLoading: isLoadingS3 } = useS3Connections();
  const deleteS3ConnectionMutation = useDeleteS3Connection();

  // Database connections via TanStack Query
  const { data: dbConnections = [], isLoading: isLoadingDB } = useDBConnections();
  const deleteDBConnectionMutation = useDeleteDBConnection();

  const { data: projects = [], isLoading: isLoadingProjects } = useProjects();
  const { data: apiRequests = [] } = useApiRequests();
  const snippets = useSnippetStore((state) => state.snippets);
  const [isPaletteOpen, setIsPaletteOpen] = useState(false);

  const [isHostFormOpen, setIsHostFormOpen] = useState(false);
  const [isS3ModalOpen, setIsS3ModalOpen] = useState(false);
  const [isDBModalOpen, setIsDBModalOpen] = useState(false);

  const [overlay, setOverlay] = useState<OverlayPage | null>(null);

  // Edit states
  const [editingHost, setEditingHost] = useState<HostsTable | undefined>();
  const [defaultConnectionType, setDefaultConnectionType] = useState<'ssh' | 'sftp_only'>('ssh');
  const [hostPrefill, setHostPrefill] = useState<QuickAddHost | undefined>();
  const [editingS3Connection, setEditingS3Connection] = useState<EditingS3Connection | undefined>();

  // Delete confirmation states
  const [deleteHostConfirm, setDeleteHostConfirm] = useState<HostsTable | null>(null);
  const [deleteS3Confirm, setDeleteS3Confirm] = useState<string | null>(null);
  const [deleteDBConfirm, setDeleteDBConfirm] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  // Editing states
  const [editingDBConnection, setEditingDBConnection] = useState<DBConnectionsTable | null>(null);

  // Filter hosts: SSH vs SFTP-only (v1.16.0)
  const sshHosts = useMemo(() => hosts.filter((h) => h.connection_type !== 'sftp_only'), [hosts]);
  const sftpTransferHosts = hosts;

  const [transferPanel, setTransferPanel] = useState<TransferPanelMode>(null);

  // Active sidebar section (v1.18.0 - VS Code style)
  const [activeSidebarSection, setActiveSidebarSection] = useState<SidebarSectionId>('servers');

  // Close overlay views (Settings & Vault)
  const closeOverlays = () => setOverlay(null);
  const openSettings = () => setOverlay(settingsPages[0]);

  const navItems = useMainNavItems({
    projectCount: projects.length,
    sshHostCount: sshHosts.length,
    databaseCount: dbConnections.length,
    sftpHostCount: sftpTransferHosts.length,
    s3ConnectionCount: s3Connections.length,
  });

  // Load hosts on mount (S3 connections are auto-loaded by TanStack Query)
  useEffect(() => {
    loadHosts();
    void useTeamAccessStore.getState().load();
  }, [loadHosts]);

  // A team vault sync added, changed or removed shared items: reload everything that lists them.
  useEffect(
    () =>
      window.electronAPI.teamVaults.onChanged(() => {
        void loadHosts();
        void useSnippetStore.getState().loadSnippets();
        void useTeamAccessStore.getState().load();
        void queryClient.invalidateQueries();
      }),
    [loadHosts, queryClient]
  );

  useEffect(() => {
    const terminalSessionIds = new Set(sessions.map((session) => session.id));
    const staleTerminalPanes = panes.filter(
      (pane) => pane.type === 'terminal' && !terminalSessionIds.has(pane.contentId)
    );

    for (const pane of staleTerminalPanes) {
      removePane(pane.id);
    }
  }, [panes, removePane, sessions]);

  useEffect(() => {
    if (isLoadingProjects) return;

    const projectsById = new Map(projects.map((project) => [project.id, project]));
    for (const pane of panes) {
      if (pane.type !== 'project') continue;

      const project = projectsById.get(pane.contentId);
      if (!project) {
        removePane(pane.id);
      } else if (pane.title !== project.name) {
        updatePane(pane.id, { title: project.name });
      }
    }
  }, [isLoadingProjects, panes, projects, removePane, updatePane]);

  const { ensureApiPane, openS3Pane, openDatabasePane, openProjectPane } = useMainWorkspaceActions({
    panes,
    addPane,
    setActivePane,
  });
  const apiActions = useMainApiActions({ ensureApiPane });
  useCloseActiveTerminalPaneShortcut();

  // === Event Handlers ===

  const handleSectionChange = (section: SidebarSectionId) => {
    setActiveSidebarSection(section);
    setOverlay(
      section === 'security' ? (overlay?.kind === 'vault' ? overlay : vaultPages[0]) : null
    );
  };

  const handleProjectSelect = (project: ProjectsTable) => {
    closeOverlays();
    openProjectPane(project.id, project.name);
  };

  const handleLocalTerminalOpen = () => {
    closeOverlays();
    const termSessionId = createLocalSession();
    addPane({
      type: 'terminal',
      contentId: termSessionId,
      title: t('welcome.terminal'),
    });
  };

  const handleHostSelect = (hostId: string) => {
    closeOverlays();
    const host = hosts.find((h) => h.id === hostId);
    if (!host) return;

    // Check if this is an SFTP-only host (v1.16.0)
    if (host.connection_type === 'sftp_only') {
      // SFTP is singleton per host - focus existing pane if it exists (v1.20.0 consistency)
      const existingSFTPPane = panes.find((p) => p.type === 'sftp' && p.contentId === hostId);

      if (existingSFTPPane) {
        // ✅ SFTP pane exists! Focus it instead of creating a new one
        setActivePane(existingSFTPPane.id);
      } else {
        // Create new SFTP pane
        addPane({
          type: 'sftp',
          contentId: hostId,
          title: `SFTP: ${host.label}`,
        });
      }

      return;
    }

    // Regular SSH host: every click opens an independent terminal pane.
    const existingHostSessions = sessions.filter(
      (session) => session.kind === 'ssh' && session.host?.id === hostId
    );
    const nextSessionNumber = existingHostSessions.length + 1;
    const termSessionId = createSession(host);

    addPane({
      type: 'terminal',
      contentId: termSessionId,
      title: `${host.label || `${host.username}@${host.hostname}`}${
        nextSessionNumber > 1 ? ` #${nextSessionNumber}` : ''
      }`,
    });
  };

  const handleSFTPHostSelect = (hostId: string) => {
    closeOverlays();
    const host = hosts.find((h) => h.id === hostId);
    if (!host) return;

    const existingSFTPPane = panes.find((p) => p.type === 'sftp' && p.contentId === hostId);

    if (existingSFTPPane) {
      setActivePane(existingSFTPPane.id);
      return;
    }

    addPane({
      type: 'sftp',
      contentId: hostId,
      title: `SFTP: ${host.label}`,
    });
  };

  const handleS3ConnectionSelect = (connectionId: string) => {
    closeOverlays();
    const conn = s3Connections.find((c) => c.id === connectionId);
    openS3Pane(connectionId, `S3: ${conn?.label || 'Browser'}`);
  };

  const handleDeleteS3Connection = (id: string) => {
    setDeleteS3Confirm(id);
  };

  const confirmDeleteS3 = () => {
    if (!deleteS3Confirm) return;
    setIsDeleting(true);
    deleteS3ConnectionMutation.mutate(deleteS3Confirm, {
      onSettled: () => {
        setIsDeleting(false);
        setDeleteS3Confirm(null);
      },
    });
  };

  const handleEditHost = (host: HostsTable) => {
    setEditingHost(host);
    setIsHostFormOpen(true);
  };

  const handleDeleteHost = (host: HostsTable) => {
    setDeleteHostConfirm(host);
  };

  const confirmDeleteHost = async () => {
    if (!deleteHostConfirm) return;
    setIsDeleting(true);
    try {
      await deleteHost(deleteHostConfirm.id);
    } catch (error) {
      const message = error instanceof Error ? error.message : t('hosts.deleteFailed');
      toast.error(
        readOnlyErrorText(error) ??
          (message.includes('team:jump-in-use') ? t('hosts.jumpInUse') : message)
      );
    } finally {
      setIsDeleting(false);
      setDeleteHostConfirm(null);
    }
  };

  const handleEditS3Connection = (conn: typeof editingS3Connection) => {
    setEditingS3Connection(conn);
    setIsS3ModalOpen(true);
  };

  const handleHostFormClose = () => {
    setIsHostFormOpen(false);
    setEditingHost(undefined);
    setHostPrefill(undefined);
  };

  const handleS3ModalClose = () => {
    setIsS3ModalOpen(false);
    setEditingS3Connection(undefined);
  };

  // Database connection handlers
  const handleDBConnectionSelect = (connectionId: string) => {
    closeOverlays();
    const connection = dbConnections.find((c: DBConnectionsTable) => c.id === connectionId);

    // Check if this is an SSH-mode connection that needs a session
    if (connection?.connection_mode === 'ssh' && connection?.ssh_host_id) {
      const existingSession = sessions.find(
        (s) => s.kind === 'ssh' && s.host?.id === connection.ssh_host_id && s.state !== 'error'
      );

      if (existingSession) {
        setActiveSession(existingSession.id);
      } else {
        const host = hosts.find((h) => h.id === connection.ssh_host_id);
        if (host) {
          createSession(host);
        }
      }
    }

    openDatabasePane(connectionId, `DB: ${connection?.name || 'Explorer'}`);
  };

  const handleEditDBConnection = (conn: DBConnectionsTable) => {
    setEditingDBConnection(conn);
    setIsDBModalOpen(true);
  };

  const handleDeleteDBConnection = (id: string) => {
    setDeleteDBConfirm(id);
  };

  const handleUpdateHostOrganization = async (
    host: HostsTable,
    update: { favorite?: number; folder_id?: string | null }
  ) => {
    await window.electronAPI.hosts.update(host.id, update);
    await loadHosts();
  };

  const handleUpdateS3Organization = async (
    connection: (typeof s3Connections)[number],
    update: { favorite?: number; folder_id?: string | null }
  ) => {
    await window.electronAPI.s3Connections.update(connection.id, update);
    await queryClient.invalidateQueries({ queryKey: queryKeys.s3.connections() });
  };

  const handleUpdateDatabaseOrganization = async (
    connection: DBConnectionsTable,
    update: { favorite?: number; folder_id?: string | null }
  ) => {
    await window.electronAPI.dbConnections.update(connection.id, {
      favorite: update.favorite,
      folderId: update.folder_id,
    });
    await queryClient.invalidateQueries({ queryKey: queryKeys.dbExplorer.connections() });
  };

  const confirmDeleteDB = () => {
    if (!deleteDBConfirm) return;
    setIsDeleting(true);
    deleteDBConnectionMutation.mutate(deleteDBConfirm, {
      onSettled: () => {
        setIsDeleting(false);
        setDeleteDBConfirm(null);
      },
    });
  };

  const handleDBModalClose = () => {
    setIsDBModalOpen(false);
    setEditingDBConnection(null);
  };

  const handleAddHost = (connectionType: 'ssh' | 'sftp_only', prefill?: QuickAddHost) => {
    setEditingHost(undefined);
    setHostPrefill(prefill);
    setDefaultConnectionType(connectionType);
    setIsHostFormOpen(true);
  };

  const hasOpenDialog =
    isHostFormOpen ||
    isS3ModalOpen ||
    isDBModalOpen ||
    !!deleteHostConfirm ||
    !!deleteS3Confirm ||
    !!deleteDBConfirm ||
    !!apiActions.deleteApiCollectionConfirm ||
    !!apiActions.deleteApiRequestConfirm ||
    !!apiActions.editingApiCollection ||
    !!apiActions.editingApiRequest;

  const [noteOwners, setNoteOwners] = useState<Array<{ kind: 'host' | 'project'; id: string }>>([]);
  const openPalette = useCallback(() => {
    void useSnippetStore.getState().loadSnippets();
    // Ids only: the palette never sees note contents.
    void window.electronAPI.notes.listOwners().then(setNoteOwners, () => setNoteOwners([]));
    setIsPaletteOpen(true);
  }, []);
  const noteOpen = useNoteStore((state) => state.target !== null);
  const sshImportOpen = useSshImportStore((state) => state.isOpen);
  const broadcastOpen = useBroadcastStore((state) => state.isOpen);
  const mobileExportOpen = useMobileExportStore((state) => state.hostIds !== null);
  const canOpenPalette =
    !hasOpenDialog &&
    !isPaletteOpen &&
    !noteOpen &&
    !sshImportOpen &&
    !broadcastOpen &&
    !mobileExportOpen;
  useCommandPaletteShortcut(canOpenPalette, openPalette);

  // Global shortcut (⌥Space) and menu bar: main shows the window, we open what was asked for.
  const quickAccessRef = useRef({
    openPalette: () => {},
    openItem: (_favorite: QuickAccessFavorite) => {},
  });
  quickAccessRef.current = {
    openPalette: () => {
      if (canOpenPalette) openPalette();
    },
    openItem: (favorite) => {
      if (favorite.kind === 'ssh') handleHostSelect(favorite.id);
      else if (favorite.kind === 'sftp') handleSFTPHostSelect(favorite.id);
      else handleDBConnectionSelect(favorite.id);
    },
  };
  useEffect(() => {
    const quickAccess = window.electronAPI.quickAccess;
    const offPalette = quickAccess.onOpenPalette(() => quickAccessRef.current.openPalette());
    const offItem = quickAccess.onOpenItem((favorite) => quickAccessRef.current.openItem(favorite));
    return () => {
      offPalette();
      offItem();
      // Unmounted means locked or logged out: the menu bar must not list anything then.
      void quickAccess.setFavorites([]).catch(() => {});
    };
  }, []);

  const menuBarFavorites = useMemo<QuickAccessFavorite[]>(
    () => [
      ...hosts
        .filter((host) => host.favorite === 1)
        .map((host) => ({
          kind: host.connection_type === 'sftp_only' ? ('sftp' as const) : ('ssh' as const),
          id: host.id,
          label: host.label || host.hostname,
        })),
      ...dbConnections
        .filter((connection: DBConnectionsTable) => connection.favorite === 1)
        .map((connection: DBConnectionsTable) => ({
          kind: 'database' as const,
          id: connection.id,
          label: connection.name,
        })),
    ],
    [hosts, dbConnections]
  );
  useEffect(() => {
    // Re-sent on language change too, so the menu bar picks up the new labels.
    // The menu bar shows at most 15; sending more would only risk the IPC size limit.
    void window.electronAPI.quickAccess.setFavorites(menuBarFavorites.slice(0, 15)).catch(() => {});
  }, [menuBarFavorites, i18n.language]);

  const buildPaletteEntries = (): PaletteEntry[] => {
    const action = (id: string, title: string, run: () => void): PaletteEntry => ({
      id,
      kind: 'action',
      title,
      run,
    });
    return [
      action('local-terminal', t('commandPalette.actions.localTerminal'), handleLocalTerminalOpen),
      action('new-host', t('commandPalette.actions.newHost'), () => handleAddHost('ssh')),
      action('broadcast', t('commandPalette.actions.broadcast'), () =>
        useBroadcastStore.getState().open()
      ),
      action('mobile-export', t('commandPalette.actions.mobileExport'), () =>
        useMobileExportStore.getState().open()
      ),
      action('import-ssh-config', t('commandPalette.actions.importSshConfig'), () =>
        useSshImportStore.getState().open()
      ),
      action('new-database', t('commandPalette.actions.newDatabase'), () => setIsDBModalOpen(true)),
      action('new-storage', t('commandPalette.actions.newStorage'), () => setIsS3ModalOpen(true)),
      action('new-api-request', t('commandPalette.actions.newApiRequest'), () =>
        apiActions.handleCreateApiRequest()
      ),
      action('settings', t('commandPalette.actions.settings'), openSettings),
      action('vault', t('commandPalette.actions.vault'), () => handleSectionChange('security')),
      action('transfer-history', t('transfers.history'), () => {
        closeOverlays();
        setTransferPanel('history');
      }),
      ...navItems
        .filter((item) => !item.disabled)
        .map((item) =>
          action(`section-${item.id}`, t('commandPalette.actions.goTo', { name: item.label }), () =>
            handleSectionChange(item.id)
          )
        ),
      ...projects.map((project) => ({
        id: project.id,
        kind: 'project' as const,
        title: project.name,
        run: () => handleProjectSelect(project),
      })),
      ...sshHosts.map((host) => ({
        id: host.id,
        kind: 'ssh' as const,
        title: host.label || host.hostname,
        detail: `${host.username}@${host.hostname}`,
        run: () => handleHostSelect(host.id),
      })),
      ...sftpTransferHosts.map((host) => ({
        id: host.id,
        kind: 'sftp' as const,
        title: host.label || host.hostname,
        detail: `${host.username}@${host.hostname}`,
        run: () => handleSFTPHostSelect(host.id),
      })),
      ...dbConnections.map((connection: DBConnectionsTable) => ({
        id: connection.id,
        kind: 'database' as const,
        title: connection.name,
        detail: connection.type,
        run: () => handleDBConnectionSelect(connection.id),
      })),
      ...s3Connections.map((connection) => ({
        id: connection.id,
        kind: 'storage' as const,
        title: connection.label,
        run: () => handleS3ConnectionSelect(connection.id),
      })),
      ...apiRequests.map((request) => ({
        id: request.id,
        kind: 'api' as const,
        title: request.name,
        detail: request.method,
        run: () => apiActions.handleSelectApiRequest(request.id),
      })),
      ...noteOwners.flatMap((owner) => {
        const name =
          owner.kind === 'host'
            ? hosts.find((host) => host.id === owner.id)?.label
            : projects.find((project) => project.id === owner.id)?.name;
        if (!name) return [];
        return [
          {
            id: `${owner.kind}-${owner.id}`,
            kind: 'note' as const,
            title: name,
            run: () => useNoteStore.getState().open({ kind: owner.kind, id: owner.id, name }),
          },
        ];
      }),
      // Snippets are only copied, never run: the palette has no target terminal to confirm.
      ...snippets.map((snippet) => ({
        id: snippet.id,
        kind: 'snippet' as const,
        title: snippet.label,
        detail: snippet.category ?? undefined,
        run: () => {
          void navigator.clipboard.writeText(snippet.command).then(
            () => toast.success(t('commandPalette.snippetCopied')),
            () => toast.error(t('commandPalette.copyFailed'))
          );
        },
      })),
    ];
  };

  return (
    <div className="desktop-shell flex flex-col h-screen bg-background">
      <AppHeader
        onOpenSettings={openSettings}
        settingsOpen={overlay?.kind === 'settings'}
        showSearch={panes.length > 0 || !!overlay}
        onOpenPalette={canOpenPalette ? openPalette : undefined}
      />

      <div className="flex flex-1 min-h-0">
        <MainSidebar
          navItems={navItems}
          activeSection={activeSidebarSection}
          onSectionChange={handleSectionChange}
          isSlim={isSlim}
          projects={projects}
          hosts={hosts}
          sshHosts={sshHosts}
          sftpHosts={sftpTransferHosts}
          dbConnections={dbConnections}
          s3Connections={s3Connections}
          panes={panes}
          sessions={sessions}
          isLoadingHosts={isLoadingHosts}
          isLoadingProjects={isLoadingProjects}
          isLoadingDB={isLoadingDB}
          isLoadingS3={isLoadingS3}
          overlay={overlay}
          onPageChange={setOverlay}
          onAddHost={handleAddHost}
          onProjectSelect={handleProjectSelect}
          onHostSelect={handleHostSelect}
          onSFTPHostSelect={handleSFTPHostSelect}
          onEditHost={handleEditHost}
          onDeleteHost={handleDeleteHost}
          onUpdateHostOrganization={handleUpdateHostOrganization}
          onAddDatabase={() => setIsDBModalOpen(true)}
          onDatabaseSelect={handleDBConnectionSelect}
          onEditDatabase={handleEditDBConnection}
          onDeleteDatabase={handleDeleteDBConnection}
          onUpdateDatabaseOrganization={handleUpdateDatabaseOrganization}
          onAddS3={() => setIsS3ModalOpen(true)}
          onS3Select={handleS3ConnectionSelect}
          onEditS3={handleEditS3Connection}
          onDeleteS3={handleDeleteS3Connection}
          onUpdateS3Organization={handleUpdateS3Organization}
          onSelectApiRequest={apiActions.handleSelectApiRequest}
          onCreateApiCollection={apiActions.handleCreateApiCollection}
          onCreateApiRequest={apiActions.handleCreateApiRequest}
          onEditApiCollection={apiActions.handleEditApiCollection}
          onDeleteApiCollection={apiActions.handleDeleteApiCollection}
          onEditApiRequest={apiActions.handleEditApiRequest}
          onDeleteApiRequest={apiActions.handleDeleteApiRequest}
          onDuplicateApiRequest={apiActions.handleDuplicateApiRequest}
        />

        <MainWorkspace
          overlay={overlay}
          onPageChange={setOverlay}
          panes={panes}
          transferPanel={transferPanel}
          onOpenPalette={canOpenPalette ? openPalette : undefined}
          onOpenLocalTerminal={handleLocalTerminalOpen}
          onAddHost={() => handleAddHost('ssh')}
          onAddDatabase={() => setIsDBModalOpen(true)}
          onAddStorage={() => setIsS3ModalOpen(true)}
          onTransferPanelChange={setTransferPanel}
        />
        <NoteDialogHost />
      </div>

      {hasOpenDialog && (
        <React.Suspense fallback={null}>
          <MainDialogs
            isHostFormOpen={isHostFormOpen}
            editingHost={editingHost}
            defaultConnectionType={defaultConnectionType}
            hostPrefill={hostPrefill}
            onHostFormClose={handleHostFormClose}
            isS3ModalOpen={isS3ModalOpen}
            editingS3Connection={editingS3Connection}
            onS3ModalClose={handleS3ModalClose}
            isDBModalOpen={isDBModalOpen}
            editingDBConnection={editingDBConnection}
            onDBModalClose={handleDBModalClose}
            onDBCreated={(id) => {
              handleDBConnectionSelect(id);
              setIsDBModalOpen(false);
              setEditingDBConnection(null);
            }}
            deleteHostConfirm={deleteHostConfirm}
            deleteS3Confirm={deleteS3Confirm}
            deleteDBConfirm={deleteDBConfirm}
            isDeleting={isDeleting}
            onConfirmDeleteHost={confirmDeleteHost}
            onCancelDeleteHost={() => setDeleteHostConfirm(null)}
            onConfirmDeleteS3={confirmDeleteS3}
            onCancelDeleteS3={() => setDeleteS3Confirm(null)}
            onConfirmDeleteDB={confirmDeleteDB}
            onCancelDeleteDB={() => setDeleteDBConfirm(null)}
            deleteApiCollectionConfirm={apiActions.deleteApiCollectionConfirm}
            deleteApiRequestConfirm={apiActions.deleteApiRequestConfirm}
            onConfirmDeleteApiCollection={apiActions.confirmDeleteApiCollection}
            onCancelDeleteApiCollection={apiActions.cancelDeleteApiCollection}
            onConfirmDeleteApiRequest={apiActions.confirmDeleteApiRequest}
            onCancelDeleteApiRequest={apiActions.cancelDeleteApiRequest}
            editingApiCollection={apiActions.editingApiCollection}
            editingApiRequest={apiActions.editingApiRequest}
            editApiName={apiActions.editApiName}
            onEditApiNameChange={apiActions.setEditApiName}
            onCancelEditApiCollection={apiActions.cancelEditApiCollection}
            onSaveApiCollection={apiActions.handleSaveApiCollection}
            isSavingApiCollection={apiActions.isSavingApiCollection}
            onCancelEditApiRequest={apiActions.cancelEditApiRequest}
            onSaveApiRequest={apiActions.handleSaveApiRequest}
            isSavingApiRequest={apiActions.isSavingApiRequest}
          />
        </React.Suspense>
      )}

      {isPaletteOpen && !hasOpenDialog && (
        <CommandPalette
          entries={buildPaletteEntries()}
          entryForQuery={(query) => {
            const host = parseQuickAddHost(query);
            if (!host) return null;
            const target = `${host.username ? `${host.username}@` : ''}${host.hostname}:${host.port}`;
            return {
              id: 'quick-add-host',
              kind: 'action',
              title: t(
                host.connectionType === 'sftp_only'
                  ? 'commandPalette.actions.quickAddSftp'
                  : 'commandPalette.actions.quickAddSsh',
                { target }
              ),
              detail: host.label,
              run: () => handleAddHost(host.connectionType, host),
            };
          }}
          onClose={() => setIsPaletteOpen(false)}
        />
      )}

      <SshConfigImportDialogHost />
      <BroadcastDialogHost />
      <MobileExportDialogHost />

      <UpdateNotification suppress={overlay !== null} />
    </div>
  );
};
