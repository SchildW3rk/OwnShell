import { useId, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import toast from 'react-hot-toast';
import {
  ArrowLeft,
  Code2,
  Copy,
  Database,
  FolderOpen,
  Lightbulb,
  Loader2,
  Play,
  Save,
  Workflow,
} from 'lucide-react';
import { Group, Panel, Separator } from 'react-resizable-panels';
import { Button, cn } from '@ownshell/ui';
import type { MongoDocumentSnapshot } from '../../../../electron/db-explorer/adapters/mongodb-adapter-types';
import { MAX_AGGREGATION_RESULTS } from '../../../../electron/db-explorer/mongo-pipeline';
import type { CollectionInfo } from './types';
import type { SavedQuery } from '../../../../electron/ipc/database-explorer/mongo-queries';
import { buildQuery, fieldSuggestions, initialQuery, type QueryDraft } from './mongo-query';
import { MongoQueryDialog } from './MongoQueryDialog';
import { MongoStages } from './MongoStages';
import { MongoQueryCode } from './MongoQueryCode';
import { MongoQueryResults, type QueryResults } from './MongoQueryResults';
import { iconAction, smallAction } from './MongoFilters';

export interface BuilderDraft {
  query: QueryDraft;
  entry?: SavedQuery;
  dirty: boolean;
}
interface Props {
  database?: string | null;
  connectionId: string;
  collection: string;
  collections: CollectionInfo[];
  documents: MongoDocumentSnapshot[];
  filterJson: string;
  draft?: BuilderDraft;
  onClose: (draft: BuilderDraft) => void;
}

export function MongoQueryBuilder({
  database,
  connectionId,
  collection,
  collections,
  documents,
  filterJson,
  draft,
  onClose,
}: Props) {
  const { t } = useTranslation();
  const [session, setSession] = useState<BuilderDraft>(
    () => draft ?? { query: { stages: initialQuery(filterJson), preferFind: true }, dirty: false }
  );
  const { query, entry, dirty } = session;
  const [editorKey, setEditorKey] = useState(0);
  const [dialog, setDialog] = useState<'save' | 'open'>();
  const edit = (query: QueryDraft) => setSession({ query, entry, dirty: true });
  const [selection, setSelection] = useState<{ id: string; help: string; field?: string }>({
    id: query.stages[0]?.id,
    help: query.stages[0]?.kind ?? 'match',
  });
  const [reveal, setReveal] = useState<{ id: string }>();
  function revealStep(offset: number) {
    for (const part of plan.parts) {
      if (offset <= part.text.length) {
        const step = stages.find((item) => item.id === part.id);
        if (step) {
          setSelection({ id: step.id, help: step.kind });
          setReveal({ id: step.id });
        }
        return;
      }
      offset -= part.text.length + 1;
    }
  }
  const [running, setRunning] = useState(false);
  const [response, setResponse] = useState<{
    query: QueryDraft;
    results?: QueryResults;
    error?: string;
  }>();
  const current = response?.query === query ? response : undefined;
  const list = useId();
  const fields = useMemo(() => fieldSuggestions(documents), [documents]);
  const { stages, preferFind } = query;
  const plan = useMemo(
    () => buildQuery(collection, stages, preferFind),
    [collection, stages, preferFind]
  );
  const find = preferFind && plan.find;
  const code = plan.parts.map((p) => p.text).join('\n');
  const index = plan.parts.findIndex((p) => p.id === selection.id);
  const start =
    index < 0 ? -1 : plan.parts.slice(0, index).reduce((n, p) => n + p.text.length + 1, 0);
  const block = plan.parts[index]?.text ?? '';
  // Focus the exact field in a large block. Repeated fields are ambiguous, so show the stage.
  const key = selection.field || (selection.help.startsWith('$') ? selection.help : undefined);
  const token = JSON.stringify(key) + ':';
  const position = key ? block.indexOf(token) : -1;
  const precise = position >= 0 && position === block.lastIndexOf(token);
  const from = precise ? start + position : start;
  const to = precise ? from + token.length : start + block.length;
  const valid = !plan.errors.size;
  const selected = stages.find((s) => s.id === selection.id);
  const help = !selected ? 'start' : !selected.enabled ? 'disabled' : selection.help;
  const generalError = plan.errors.get('query');
  const names = collections.map((c) => c.name);

  async function run() {
    if (!valid || running) return;
    setResponse(undefined);
    setRunning(true);
    try {
      if (find) {
        const result = await window.electronAPI.mongodb.findDocuments(connectionId, collection, {
          ...find,
          limit: Math.min(find.limit ?? Infinity, MAX_AGGREGATION_RESULTS + 1),
        });
        if (!result.success || !result.documents)
          throw new Error(result.error || t('db.queryFailed'));
        setResponse({
          query,
          results: {
            items: result.documents
              .slice(0, MAX_AGGREGATION_RESULTS)
              .map((doc) => JSON.parse(doc.json)),
            truncated: result.documents.length > MAX_AGGREGATION_RESULTS,
          },
        });
      } else {
        const result = await window.electronAPI.mongodb.aggregate(
          connectionId,
          collection,
          plan.pipeline
        );
        if (!result.success || !result.results)
          throw new Error(result.error || t('db.mongoAggregation.failed'));
        setResponse({ query, results: { items: result.results, truncated: !!result.truncated } });
      }
    } catch (error) {
      setResponse({ query, error: error instanceof Error ? error.message : t('db.queryFailed') });
    } finally {
      setRunning(false);
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      toast.success(t('db.mongoBuilder.copied'));
    } catch {
      toast.error(t('db.mongoBuilder.copyFailed'));
    }
  }

  return (
    <section
      className="@container flex flex-col w-full h-full min-w-0 bg-background text-foreground"
      inert={!!dialog}
      aria-label={t('db.mongoBuilder.open')}
      onKeyDown={(e) => {
        if (dialog || !(e.ctrlKey || e.metaKey)) return;
        if (e.key.toLowerCase() === 's') {
          e.preventDefault();
          setDialog('save');
        } else if (e.key === 'Enter') {
          e.preventDefault();
          void run();
        }
      }}
    >
      {dialog &&
        createPortal(
          <MongoQueryDialog
            database={database}
            mode={dialog}
            connectionId={connectionId}
            collection={collection}
            session={session}
            onClose={() => setDialog(undefined)}
            onSave={(entry) => {
              setSession({ query, entry, dirty: false });
              setDialog(undefined);
              toast.success(t('db.mongoBuilder.library.saved'));
            }}
            onOpen={(query, entry) => {
              setSession({ query, entry, dirty: false });
              // Reset both scroll positions and folded steps, even when reopening the same draft.
              setEditorKey((key) => key + 1);
              setSelection({ id: query.stages[0]?.id, help: query.stages[0]?.kind ?? 'match' });
              setResponse(undefined);
              setDialog(undefined);
            }}
          />,
          document.body
        )}
      <datalist id={list}>
        {fields.map((name) => (
          <option key={name} value={name} />
        ))}
        {stages.map(
          (s) =>
            s.kind === 'lookup' && s.enabled && s.alias && <option key={s.id} value={s.alias} />
        )}
      </datalist>
      <header className="flex h-12 items-center shrink-0 gap-2 border-b border-border bg-surface/50 px-3 text-sm">
        <Button
          variant="ghost"
          size="sm"
          className={iconAction}
          aria-label={t('common.back')}
          title={t('common.back')}
          onClick={() => onClose(session)}
        >
          <ArrowLeft className="size-4" />
        </Button>
        <Database className="size-4 shrink-0 text-primary" />
        <span className="font-mono truncate max-w-[25%]" title={collection}>
          {collection}
        </span>
        <span className="text-muted-foreground">/</span>
        <h2 className="font-medium truncate" title={entry?.name}>
          {entry?.name ?? t('db.mongoBuilder.open')}
        </h2>
        {dirty && (
          <span
            className="shrink-0 size-2 rounded-full bg-primary"
            role="img"
            aria-label={t('db.mongoBuilder.library.dirty')}
            title={t('db.mongoBuilder.library.dirty')}
          />
        )}
        <Button
          size="sm"
          variant="ghost"
          className="ml-auto gap-2 shrink-0"
          title={t('db.mongoBuilder.library.openTitle')}
          aria-label={t('db.mongoBuilder.library.openTitle')}
          onClick={() => setDialog('open')}
        >
          <FolderOpen className="size-4" />
          <span className="hidden @2xl:inline">{t('db.mongoBuilder.library.open')}</span>
        </Button>
        <Button
          size="sm"
          variant="secondary"
          className="gap-2 shrink-0"
          title={t('db.mongoBuilder.library.saveTitle')}
          aria-label={t('db.mongoBuilder.library.saveTitle')}
          onClick={() => setDialog('save')}
        >
          <Save className="size-4" />
          <span className="hidden @2xl:inline">{t('common.save')}</span>
        </Button>
        <Button
          variant="primary"
          size="sm"
          className="gap-2 shrink-0"
          disabled={running || !valid}
          title={t('db.mongoBuilder.shortcut')}
          onClick={run}
        >
          {running ? <Loader2 className="size-4 animate-spin" /> : <Play className="size-4" />}
          {t('db.mongoAggregation.run')}
        </Button>
      </header>
      <Group orientation="vertical" className="min-h-0 flex-1">
        <Panel minSize="28%" className="flex flex-col">
          <Group orientation="horizontal" className="min-h-0 flex-1">
            <Panel defaultSize="47%" minSize="32%" className="flex flex-col">
              <div className="flex items-center shrink-0 h-11 gap-2 border-b border-border px-3">
                <Workflow className="size-4 text-muted-foreground" />
                <h3 className="font-medium text-sm">{t('db.mongoBuilder.build')}</h3>
                <span className="ml-auto text-xs text-muted-foreground tabular-nums">
                  {t('db.mongoBuilder.steps', { count: plan.pipeline.length })}
                </span>
              </div>
              <div key={editorKey} className="min-h-0 flex-1 overflow-auto">
                <MongoStages
                  items={stages}
                  fields={list}
                  collections={names}
                  active={selection.id}
                  reveal={reveal}
                  errors={plan.errors}
                  onSelect={(id, help, field) => setSelection({ id, help, field })}
                  onChange={(next) => edit({ ...query, stages: next })}
                />
              </div>
            </Panel>
            <Separator className="w-px bg-border hover:bg-primary" />
            <Panel minSize="28%" className="flex flex-col">
              <div className="flex items-center shrink-0 h-11 gap-1 border-b border-border px-3">
                <Code2 className="size-4 shrink-0 text-muted-foreground" />
                <h3 className="font-medium text-sm truncate mr-auto">mongosh</h3>
                {(['find', 'aggregate'] as const).map((mode) => {
                  const active = mode === (find ? 'find' : 'aggregate');
                  return (
                    <Button
                      key={mode}
                      size="sm"
                      variant={active ? 'secondary' : 'ghost'}
                      aria-pressed={active}
                      disabled={mode === 'find' && !plan.find}
                      className={cn(
                        smallAction,
                        'font-mono',
                        active ? 'text-primary' : 'text-muted-foreground'
                      )}
                      onClick={() => {
                        if (!active) edit({ ...query, preferFind: mode === 'find' });
                      }}
                    >
                      {mode}
                    </Button>
                  );
                })}
                <Button
                  size="sm"
                  variant="ghost"
                  className={iconAction}
                  title={t('db.mongoBuilder.copy')}
                  aria-label={t('db.mongoBuilder.copy')}
                  disabled={!valid}
                  onClick={copy}
                >
                  <Copy className="size-4" />
                </Button>
              </div>
              <MongoQueryCode
                onReveal={revealStep}
                key={editorKey}
                code={code}
                from={from}
                to={to}
              />
              <div
                aria-live="polite"
                className="shrink-0 max-h-[36%] overflow-auto flex items-start gap-2 border-t border-border bg-surface/50 p-3 text-sm"
              >
                <Lightbulb className="size-4 text-primary shrink-0 mt-0.5" />
                <div>
                  <p>{t('db.mongoBuilder.help.' + help)}</p>
                  {valid && !plan.find && (
                    <p className="mt-1 text-xs text-muted-foreground">
                      {t('db.mongoBuilder.autoAggregate')}
                    </p>
                  )}
                </div>
              </div>
            </Panel>
          </Group>
        </Panel>
        {current?.results && (
          <>
            <Separator className="h-px bg-border hover:bg-primary" />
            <Panel defaultSize="37%" minSize="15%" className="bg-background">
              <MongoQueryResults results={current.results} field={selection.field?.split('.')[0]} />
            </Panel>
          </>
        )}
      </Group>
      {!current?.results && (
        <footer className="border-t border-border bg-surface/50 text-xs px-3 py-3 text-muted-foreground max-h-28 overflow-auto">
          {current?.error ? (
            <p role="alert" className="text-destructive break-words">
              {current.error}
            </p>
          ) : (
            <p className={cn(!valid && 'text-destructive')}>
              {generalError
                ? t('db.mongoBuilder.error.' + generalError)
                : !valid
                  ? t('db.mongoBuilder.invalid')
                  : running
                    ? t('db.mongoBuilder.running')
                    : t('db.mongoBuilder.hint', { limit: MAX_AGGREGATION_RESULTS })}
            </p>
          )}
        </footer>
      )}
    </section>
  );
}
