import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronRight, FilePlus2, Workflow } from 'lucide-react';
import { Button, FormInput, Modal } from '@ownshell/ui';
import type { SavedQuery } from '../../../../electron/ipc/database-explorer/mongo-queries';
import type { BuilderDraft } from './MongoQueryBuilder';
import { initialQuery, type QueryDraft } from './mongo-query';

interface Props {
  mode: 'save' | 'open';
  database?: string | null;
  connectionId: string;
  collection: string;
  session: BuilderDraft;
  onClose: () => void;
  onSave: (entry: SavedQuery) => void;
  onOpen: (query: QueryDraft, entry?: SavedQuery) => void;
}

export function MongoQueryDialog({
  mode,
  database,
  connectionId,
  collection,
  session,
  onSave,
  onOpen,
  onClose,
}: Props) {
  const { t, i18n } = useTranslation();
  const formId = useId();
  const { entry, query, dirty } = session;
  const [name, setName] = useState(entry?.name ?? '');
  const [search, setSearch] = useState('');
  const [entries, setEntries] = useState<SavedQuery[]>();
  const filtered = entries?.filter((item) =>
    item.name.toLowerCase().includes(search.trim().toLowerCase())
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [pending, setPending] = useState<SavedQuery | 'new'>();
  const saving = mode === 'save';
  const copy = entry && name.trim().toLowerCase() !== entry.name.toLowerCase();
  const dates = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium', timeStyle: 'short' });

  useEffect(() => {
    if (saving) return;
    let active = true;
    window.electronAPI.mongodb
      .listQueries(connectionId, collection)
      .then((result) => {
        if (!active) return;
        if (result.success) setEntries(result.data);
        else setError('loadFailed');
      })
      .catch(() => {
        if (active) setError('loadFailed');
      });
    return () => {
      active = false;
    };
  }, [connectionId, collection, saving]);

  async function save() {
    if (busy || !name.trim()) return;
    setBusy(true);
    setError('');
    try {
      const result = await window.electronAPI.mongodb.saveQuery(
        connectionId,
        collection,
        name.trim(),
        query,
        copy ? undefined : entry
      );
      if (result.success) onSave(result.data);
      else
        setError(
          ['duplicate', 'conflict', 'tooLarge'].includes(result.error) ? result.error : 'saveFailed'
        );
    } catch {
      setError('saveFailed');
    } finally {
      setBusy(false);
    }
  }

  async function open(target: SavedQuery | 'new') {
    if (busy) return;
    if (dirty && !pending) {
      setPending(target);
      return;
    }
    if (target === 'new') {
      onOpen({ stages: initialQuery('{}'), preferFind: true });
      return;
    }
    setBusy(true);
    setError('');
    try {
      const result = await window.electronAPI.mongodb.openQuery(
        connectionId,
        collection,
        target.id
      );
      if (result.success) onOpen(result.data.draft, result.data.entry);
      else setError('loadFailed');
    } catch {
      setError('loadFailed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      isOpen
      size="sm"
      onClose={() => {
        if (!busy) onClose();
      }}
      title={
        pending
          ? t('db.mongoBuilder.library.discardTitle')
          : saving
            ? t('db.mongoBuilder.library.saveTitle')
            : t('db.mongoBuilder.library.openTitle')
      }
      footer={
        <>
          {!saving && !pending && (
            <Button
              variant="secondary"
              size="sm"
              className="mr-auto gap-2"
              disabled={busy}
              onClick={() => open('new')}
            >
              <FilePlus2 className="size-4" />
              {t('db.mongoBuilder.library.new')}
            </Button>
          )}
          <Button size="sm" variant="ghost" disabled={busy} onClick={onClose}>
            {t('common.cancel')}
          </Button>
          {saving && (
            <Button type="submit" form={formId} size="sm" disabled={!name.trim()} isLoading={busy}>
              {copy ? t('db.mongoBuilder.library.saveCopy') : t('common.save')}
            </Button>
          )}
          {pending && (
            <Button size="sm" variant="danger" isLoading={busy} onClick={() => open(pending)}>
              {t('db.mongoBuilder.library.discard')}
            </Button>
          )}
        </>
      }
    >
      {pending ? (
        <p className="text-sm break-words">
          {t('db.mongoBuilder.library.discardHint', {
            name: pending === 'new' ? t('db.mongoBuilder.library.new') : pending.name,
          })}
        </p>
      ) : saving ? (
        <form
          id={formId}
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
          className="space-y-3"
        >
          <label className="block space-y-1.5 text-sm">
            <span className="font-medium">{t('common.name')}</span>
            <FormInput
              autoFocus
              maxLength={100}
              value={name}
              disabled={busy}
              onFocus={(e) => e.target.select()}
              onChange={(e) => {
                setName(e.target.value);
                setError('');
              }}
            />
          </label>
          <p className="text-xs text-muted-foreground break-words">
            {entry
              ? t('db.mongoBuilder.library.copyHint', { name: entry.name })
              : t('db.mongoBuilder.library.location', {
                  collection: [database, collection].filter(Boolean).join(' / '),
                })}
          </p>
        </form>
      ) : (
        <>
          <p className="text-xs text-muted-foreground break-words mb-3">
            {t('db.mongoBuilder.library.location', {
              collection: [database, collection].filter(Boolean).join(' / '),
            })}
          </p>
          {!entries && !error && <p className="text-sm">{t('common.loading')}</p>}
          {entries?.length === 0 && <p className="text-sm">{t('db.mongoBuilder.library.empty')}</p>}
          {!!entries?.length && (
            <FormInput
              type="search"
              aria-label={t('db.searchQueries')}
              placeholder={t('db.searchQueries')}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              className="mb-2"
            />
          )}
          {!!entries?.length && filtered?.length === 0 && (
            <p className="p-3 text-sm text-muted-foreground">{t('db.noQueriesFound')}</p>
          )}
          {filtered?.map((item) => (
            <button
              type="button"
              className="flex items-center gap-3 text-left w-full rounded px-2 py-2 hover:bg-secondary focus-visible:ring-2 focus-visible:ring-primary cursor-pointer"
              key={item.id}
              disabled={busy}
              onClick={() => open(item)}
            >
              <Workflow className="size-4 text-primary shrink-0" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium" title={item.name}>
                  {item.name}
                </span>
                <span className="block text-xs text-muted-foreground">
                  {item.stepCount !== undefined && (
                    <>{t('db.mongoBuilder.steps', { count: item.stepCount })} · </>
                  )}
                  {dates.format(item.updatedAt)}
                </span>
              </span>
              <ChevronRight className="size-4 text-muted-foreground shrink-0" />
            </button>
          ))}
        </>
      )}
      {error && (
        <p role="alert" className="mt-3 text-sm text-destructive">
          {t('db.mongoBuilder.library.' + error)}
        </p>
      )}
    </Modal>
  );
}
