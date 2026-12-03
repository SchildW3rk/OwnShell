import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import toast from 'react-hot-toast';
import { FolderGit2, NotebookPen, Server, Trash2 } from 'lucide-react';
import { Button, ConfirmDialog, Select } from '@ownshell/ui';

import type { OrphanNote } from '../../../electron/preload/operational-notes';
import { useHostStore } from '../../stores/useHostStore';
import { useProjects } from '../../features/projects/useProjectQueries';

/** Notes whose host or project was deleted: view, give them a new owner, or delete them. */
export const OrphanNotesTab: React.FC = () => {
  const { t, i18n } = useTranslation();
  const [orphans, setOrphans] = useState<OrphanNote[] | null>(null);
  const [owners, setOwners] = useState<Set<string>>(new Set());
  const [expanded, setExpanded] = useState<string | null>(null);
  const [targets, setTargets] = useState<Record<string, string>>({});
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const hosts = useHostStore((state) => state.hosts);
  const { data: projects = [] } = useProjects();

  const reload = useCallback(async () => {
    try {
      const [list, withNotes] = await Promise.all([
        window.electronAPI.notes.listOrphans(),
        window.electronAPI.notes.listOwners(),
      ]);
      setOrphans(list);
      setOwners(new Set(withNotes.map((owner) => `${owner.kind}:${owner.id}`)));
    } catch {
      setOrphans([]);
      toast.error(t('notes.loadFailed'));
    }
  }, [t]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const reassign = async (note: OrphanNote) => {
    const ownerId = targets[note.id];
    if (!ownerId) return;
    try {
      await window.electronAPI.notes.reassignOrphan(note.id, ownerId);
      toast.success(t('notes.orphans.reassigned'));
      await reload();
    } catch {
      toast.error(t('notes.orphans.reassignFailed'));
    }
  };

  const confirmDelete = async () => {
    if (!deleteId) return;
    try {
      await window.electronAPI.notes.deleteOrphan(deleteId);
      await reload();
    } catch {
      toast.error(t('notes.orphans.deleteFailed'));
    } finally {
      setDeleteId(null);
    }
  };

  if (orphans === null) return null;

  return (
    <div className="h-full overflow-y-auto p-4">
      <p className="mb-4 max-w-2xl text-sm text-muted-foreground">{t('notes.orphans.description')}</p>
      {orphans.length === 0 ? (
        <div className="flex flex-col items-center gap-2 py-16 text-sm text-muted-foreground">
          <NotebookPen className="h-6 w-6" />
          {t('notes.orphans.empty')}
        </div>
      ) : (
        <ul className="space-y-3">
          {orphans.map((note) => {
            const candidates =
              note.ownerKind === 'host'
                ? hosts.map((host) => ({ value: host.id, label: host.label }))
                : projects.map((project) => ({ value: project.id, label: project.name }));
            const free = candidates.filter((option) => !owners.has(`${note.ownerKind}:${option.value}`));
            const Icon = note.ownerKind === 'host' ? Server : FolderGit2;
            return (
              <li key={note.id} className="rounded border border-border bg-secondary p-4">
                <div className="flex flex-wrap items-center gap-3">
                  <Icon className="h-4 w-4 text-muted-foreground" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-foreground">{note.ownerName}</p>
                    <p className="text-xs text-muted-foreground">
                      {t(`notes.orphans.kind.${note.ownerKind}`)} ·{' '}
                      {new Date(note.updatedAt).toLocaleString(i18n.language)}
                    </p>
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setExpanded(expanded === note.id ? null : note.id)}
                  >
                    {expanded === note.id ? t('notes.orphans.hide') : t('notes.orphans.show')}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={t('common.delete')}
                    onClick={() => setDeleteId(note.id)}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
                {expanded === note.id && (
                  <pre className="mt-3 max-h-80 overflow-auto whitespace-pre-wrap rounded border border-border bg-background p-3 text-xs text-foreground">
                    {note.markdown || t('notes.orphans.emptyNote')}
                  </pre>
                )}
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <Select
                    className="w-64"
                    aria-label={t('notes.orphans.reassignTo')}
                    value={targets[note.id] ?? ''}
                    onChange={(event) => setTargets({ ...targets, [note.id]: event.target.value })}
                    options={[{ value: '', label: t('notes.orphans.reassignTo') }, ...free]}
                    disabled={free.length === 0}
                  />
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={!targets[note.id]}
                    onClick={() => void reassign(note)}
                  >
                    {t('notes.orphans.reassign')}
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <ConfirmDialog
        isOpen={deleteId !== null}
        title={t('notes.orphans.deleteTitle')}
        message={t('notes.orphans.deleteMessage')}
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.cancel')}
        variant="danger"
        onConfirm={() => void confirmDelete()}
        onCancel={() => setDeleteId(null)}
      />
    </div>
  );
};
