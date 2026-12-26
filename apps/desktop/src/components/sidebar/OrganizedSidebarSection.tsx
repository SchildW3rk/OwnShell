import React from 'react';
import { useTranslation } from 'react-i18next';
import type { DropdownMenuItem } from '@ownshell/ui';
import { Button, DropdownMenu, cn } from '@ownshell/ui';
import {
  BookmarkPlus,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderOpen,
  FolderPlus,
  FolderX,
  MoreHorizontal,
  Pencil,
  Plus,
  Star,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type { SidebarFolderResourceType, SidebarFoldersTable } from '@ownshell/core';
import {
  useCreateSidebarFolder,
  useDeleteSidebarFolder,
  useSidebarFolders,
  useUpdateSidebarFolder,
} from '../../hooks/useSidebarFolders';
import { useSavedViews } from '../../hooks/useSavedViews';
import { ResourceFolderDialog } from './ResourceFolderDialog';
import { addSavedView, matchesQuery, type SavedViewSection } from './savedViews';
import { SidebarSection } from './SidebarSection';

export interface SidebarItemOrganizationActions {
  isFavorite: boolean;
  favoriteFolder?: string;
  onToggleFavorite: () => void;
  folderMenuItems: DropdownMenuItem[];
}

interface OrganizedItemMeta {
  id: string;
  label: string;
  favorite: number;
  folder_id: string | null;
  sort_order: number;
  created_at: number;
}

interface OrganizedSidebarSectionProps<TItem> {
  title: string;
  resourceType: SidebarFolderResourceType;
  /** Where saved filter views for this section are stored. */
  viewSection: SavedViewSection;
  items: TItem[];
  isLoading?: boolean;
  emptyMessage?: string;
  addTitle: string;
  /** Extra header buttons shown before "New folder". */
  extraHeaderActions?: React.ReactNode;
  onAddItem: () => void;
  onRefreshItems?: () => void | Promise<void>;
  getItemMeta: (item: TItem) => OrganizedItemMeta;
  /** Extra text the filter matches besides the label and folder name (hostname, user...). */
  getSearchText?: (item: TItem) => string;
  onUpdateItemOrganization: (
    item: TItem,
    update: { favorite?: number; folder_id?: string | null }
  ) => void | Promise<void>;
  renderItem: (item: TItem, actions: SidebarItemOrganizationActions) => React.ReactNode;
}

function sortItems<TItem>(items: TItem[], getItemMeta: (item: TItem) => OrganizedItemMeta) {
  return [...items].sort((a, b) => {
    const aMeta = getItemMeta(a);
    const bMeta = getItemMeta(b);

    if (aMeta.sort_order !== bMeta.sort_order) {
      return aMeta.sort_order - bMeta.sort_order;
    }

    if (aMeta.created_at !== bMeta.created_at) {
      return bMeta.created_at - aMeta.created_at;
    }

    return aMeta.label.localeCompare(bMeta.label);
  });
}

export function OrganizedSidebarSection<TItem>({
  title,
  resourceType,
  viewSection,
  items,
  isLoading,
  emptyMessage,
  addTitle,
  extraHeaderActions,
  onAddItem,
  onRefreshItems,
  getItemMeta,
  getSearchText,
  onUpdateItemOrganization,
  renderItem,
}: OrganizedSidebarSectionProps<TItem>) {
  const { t } = useTranslation();
  const { data: folders = [], isLoading: isLoadingFolders } = useSidebarFolders(resourceType);
  const createFolder = useCreateSidebarFolder(resourceType);
  const updateFolder = useUpdateSidebarFolder(resourceType);
  const deleteFolder = useDeleteSidebarFolder(resourceType);

  const [dialogState, setDialogState] = React.useState<
    { mode: 'create'; folder?: undefined } | { mode: 'rename'; folder: SidebarFoldersTable } | null
  >(null);
  const [collapsedFolderIds, setCollapsedFolderIds] = React.useState<Set<string>>(new Set());
  const [query, setQuery] = React.useState('');
  const [isSavingView, setIsSavingView] = React.useState(false);
  const { views, setViews } = useSavedViews(viewSection);
  const trimmedQuery = query.trim();
  const activeView = views.find((view) => view.query === trimmedQuery);

  const favorites = sortItems(
    items.filter((item) => getItemMeta(item).favorite === 1),
    getItemMeta
  );
  const regularItems = items.filter((item) => getItemMeta(item).favorite !== 1);
  const ungroupedItems = sortItems(
    regularItems.filter((item) => !getItemMeta(item).folder_id),
    getItemMeta
  );

  const sortedFolders = [...folders].sort((a, b) => {
    if (a.sort_order !== b.sort_order) return a.sort_order - b.sort_order;
    return a.name.localeCompare(b.name);
  });

  const folderItems = sortedFolders.map((folder) => ({
    folder,
    items: sortItems(
      regularItems.filter((item) => getItemMeta(item).folder_id === folder.id),
      getItemMeta
    ),
  }));

  const folderNames = new Map(folders.map((folder) => [folder.id, folder.name]));
  const filteredItems = trimmedQuery
    ? sortItems(
        items.filter((item) => {
          const meta = getItemMeta(item);
          const text = [
            meta.label,
            meta.folder_id ? folderNames.get(meta.folder_id) : '',
            getSearchText?.(item) ?? '',
          ].join(' ');
          return matchesQuery(text, trimmedQuery);
        }),
        getItemMeta
      )
    : null;

  const hasContent = items.length > 0 || folders.length > 0;
  const isBusy = isLoading || isLoadingFolders;

  const handleFolderSubmit = async (name: string) => {
    if (!dialogState) return;

    if (dialogState.mode === 'create') {
      await createFolder.mutateAsync(name);
    } else {
      await updateFolder.mutateAsync({
        id: dialogState.folder.id,
        update: { name },
      });
    }

    setDialogState(null);
  };

  const handleDeleteFolder = async (folder: SidebarFoldersTable) => {
    await deleteFolder.mutateAsync(folder.id);
    await onRefreshItems?.();
  };

  const handleSaveView = async (name: string) => {
    try {
      await setViews(addSavedView(views, name, trimmedQuery, crypto.randomUUID()));
      setIsSavingView(false);
    } catch {
      // useSavedViews already shows the error toast.
    }
  };

  const toggleFolder = (folderId: string) => {
    setCollapsedFolderIds((current) => {
      const next = new Set(current);
      if (next.has(folderId)) {
        next.delete(folderId);
      } else {
        next.add(folderId);
      }
      return next;
    });
  };

  const runOrganizationUpdate = (
    item: TItem,
    update: { favorite?: number; folder_id?: string | null }
  ) => {
    Promise.resolve(onUpdateItemOrganization(item, update)).catch((error) => {
      console.error('Failed to update sidebar item organization:', error);
    });
  };

  const createItemActions = (item: TItem): SidebarItemOrganizationActions => {
    const itemMeta = getItemMeta(item);
    const isFavorite = itemMeta.favorite === 1;

    const folderMenuItems: DropdownMenuItem[] = [
      {
        id: 'no-folder',
        label: t('sidebar.noFolder', 'No folder'),
        icon: <FolderX className="w-4 h-4" />,
        onClick: () => runOrganizationUpdate(item, { folder_id: null }),
      },
      ...sortedFolders.map((folder) => ({
        id: folder.id,
        label: folder.name,
        icon: <Folder className="w-4 h-4" />,
        onClick: () => runOrganizationUpdate(item, { folder_id: folder.id }),
      })),
    ];

    return {
      isFavorite,
      favoriteFolder: isFavorite && itemMeta.folder_id ? folderNames.get(itemMeta.folder_id) : undefined,
      onToggleFavorite: () => runOrganizationUpdate(item, { favorite: isFavorite ? 0 : 1 }),
      folderMenuItems,
    };
  };

  const renderGroupItems = (groupItems: TItem[]) =>
    groupItems.map((item) => (
      <React.Fragment key={getItemMeta(item).id}>
        {renderItem(item, createItemActions(item))}
      </React.Fragment>
    ));

  const headerActions = (
    <div className="flex items-center gap-1">
      {extraHeaderActions}
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={() => setDialogState({ mode: 'create' })}
        className="no-drag h-6 w-6 p-0 text-shell-panel-muted hover:text-shell-panel-foreground"
        title={t('sidebar.newFolder', 'New folder')}
        aria-label={t('sidebar.newFolder', 'New folder')}
      >
        <FolderPlus className="w-3.5 h-3.5" />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={onAddItem}
        className="no-drag h-6 gap-1 px-1 text-xs text-shell-panel-muted hover:text-shell-panel-foreground"
        title={addTitle}
        aria-label={addTitle}
      >
        <Plus className="w-3.5 h-3.5" />
        {viewSection === 'hosts' && <span className="hidden @[17rem]:inline">{addTitle}</span>}
      </Button>
    </div>
  );

  return (
    <>
      <SidebarSection
        title={title}
        emptyMessage={emptyMessage}
        isLoading={isBusy}
        headerActions={headerActions}
      >
        {!isBusy && !hasContent ? null : (
          <>
            {items.length > 0 && (
              <div className="space-y-2 pb-2">
                <div className="flex items-center gap-1 rounded border border-shell-panel-border px-1.5">
                  <Search aria-hidden className="h-3 w-3 flex-shrink-0 text-shell-panel-muted" />
                  <input
                    type="search"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Escape') setQuery('');
                    }}
                    placeholder={t('sidebar.views.filterPlaceholder')}
                    aria-label={t('sidebar.views.filterPlaceholder')}
                    className="no-drag h-6 min-w-0 flex-1 bg-transparent text-xs text-shell-panel-foreground outline-none placeholder:text-shell-panel-muted"
                  />
                  {trimmedQuery && !activeView && (
                    <button
                      type="button"
                      onClick={() => setIsSavingView(true)}
                      className="no-drag flex h-5 w-5 items-center justify-center rounded text-shell-panel-muted hover:text-shell-panel-foreground"
                      title={t('sidebar.views.save')}
                      aria-label={t('sidebar.views.save')}
                    >
                      <BookmarkPlus className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
                {views.length > 0 && (
                  <div className="flex flex-wrap gap-1">
                    {views.map((view) => {
                      const isActive = view.id === activeView?.id;
                      return (
                        <span
                          key={view.id}
                          className={cn(
                            'group inline-flex max-w-full items-center rounded-full border text-[11px]',
                            isActive
                              ? 'border-primary bg-primary/15 text-shell-panel-foreground'
                              : 'border-shell-panel-border text-shell-panel-muted hover:text-shell-panel-foreground'
                          )}
                        >
                          <button
                            type="button"
                            onClick={() => setQuery(isActive ? '' : view.query)}
                            aria-pressed={isActive}
                            title={view.query}
                            className="no-drag truncate py-0.5 pl-2 pr-1"
                          >
                            {view.name}
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setViews(views.filter((v) => v.id !== view.id)).catch(() => {})
                            }
                            title={t('sidebar.views.delete', { name: view.name })}
                            aria-label={t('sidebar.views.delete', { name: view.name })}
                            className="no-drag pr-1.5 opacity-0 group-hover:opacity-80 group-focus-within:opacity-100 hover:opacity-100"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </span>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {filteredItems ? (
              filteredItems.length > 0 ? (
                renderGroupItems(filteredItems)
              ) : (
                <p className="py-4 text-center text-xs text-shell-panel-muted">
                  {t('sidebar.views.noMatches')}
                </p>
              )
            ) : (
              <>
                {favorites.length > 0 && (
                  <div className="space-y-1 pb-2">
                    <div className="flex items-center gap-1.5 px-1 py-1 text-[10px] font-semibold uppercase tracking-wider text-shell-panel-muted">
                      <Star className="w-3 h-3 fill-yellow-400 text-yellow-400" />
                      {t('sidebar.favorites', 'Favorites')}
                    </div>
                    {renderGroupItems(favorites)}
                  </div>
                )}

                {folderItems.map(({ folder, items: itemsInFolder }) => {
                  const isCollapsed = collapsedFolderIds.has(folder.id);
                  const folderMenuItems: DropdownMenuItem[] = [
                    {
                      id: 'rename',
                      label: t('sidebar.renameFolder', 'Rename folder'),
                      icon: <Pencil className="w-4 h-4" />,
                      onClick: () => setDialogState({ mode: 'rename', folder }),
                    },
                    {
                      id: 'delete',
                      label: t('sidebar.deleteFolder', 'Delete folder'),
                      icon: <Trash2 className="w-4 h-4" />,
                      variant: 'danger',
                      onClick: () => void handleDeleteFolder(folder),
                    },
                  ];

                  return (
                    <div key={folder.id} className="space-y-1 pt-1">
                      <div className="group flex items-center gap-1 rounded px-1 py-1 text-shell-panel-muted hover:bg-shell-panel-hover">
                        <button
                          type="button"
                          onClick={() => toggleFolder(folder.id)}
                          className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                        >
                          {isCollapsed ? (
                            <ChevronRight className="h-3.5 w-3.5 flex-shrink-0" />
                          ) : (
                            <ChevronDown className="h-3.5 w-3.5 flex-shrink-0" />
                          )}
                          {isCollapsed ? (
                            <Folder className="h-3.5 w-3.5 flex-shrink-0" />
                          ) : (
                            <FolderOpen className="h-3.5 w-3.5 flex-shrink-0" />
                          )}
                          <span className="truncate text-xs font-medium text-shell-panel-foreground">
                            {folder.name}
                          </span>
                          <span className="text-[10px] text-shell-panel-muted">
                            {itemsInFolder.length}
                          </span>
                        </button>
                        <div className="opacity-0 transition-opacity group-hover:opacity-100">
                          <DropdownMenu
                            items={folderMenuItems}
                            align="right"
                            trigger={<MoreHorizontal className="h-3.5 w-3.5" />}
                            triggerClassName="no-drag flex h-6 w-6 items-center justify-center rounded text-shell-panel-muted hover:bg-shell-panel-hover hover:text-shell-panel-foreground"
                          />
                        </div>
                      </div>
                      {!isCollapsed && itemsInFolder.length > 0 && (
                        <div className="space-y-1">{renderGroupItems(itemsInFolder)}</div>
                      )}
                    </div>
                  );
                })}

                {ungroupedItems.length > 0 && (
                  <div
                    className={cn(
                      'space-y-1',
                      favorites.length > 0 || folderItems.length > 0 ? 'pt-1' : ''
                    )}
                  >
                    {(favorites.length > 0 || folderItems.length > 0) && (
                      <div className="px-1 py-1 text-[10px] font-semibold uppercase tracking-wider text-shell-panel-muted">
                        {t('sidebar.noFolder', 'No folder')}
                      </div>
                    )}
                    {renderGroupItems(ungroupedItems)}
                  </div>
                )}
              </>
            )}
          </>
        )}
      </SidebarSection>

      <ResourceFolderDialog
        isOpen={dialogState !== null}
        title={
          dialogState?.mode === 'rename'
            ? t('sidebar.renameFolder', 'Rename folder')
            : t('sidebar.newFolder', 'New folder')
        }
        initialName={dialogState?.mode === 'rename' ? dialogState.folder.name : ''}
        isSaving={createFolder.isPending || updateFolder.isPending}
        onClose={() => setDialogState(null)}
        onSubmit={handleFolderSubmit}
      />

      <ResourceFolderDialog
        isOpen={isSavingView}
        title={t('sidebar.views.save')}
        label={t('sidebar.views.name')}
        placeholder={t('sidebar.views.namePlaceholder')}
        initialName={trimmedQuery}
        onClose={() => setIsSavingView(false)}
        onSubmit={(name) => void handleSaveView(name)}
      />
    </>
  );
}
