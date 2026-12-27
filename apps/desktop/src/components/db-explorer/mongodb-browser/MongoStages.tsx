import { useLayoutEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AppCheckbox, Button, FormInput, Select, Textarea, cn } from '@ownshell/ui';
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, Plus, Trash2, X } from 'lucide-react';
import { MAX_PIPELINE_STAGES } from '../../../../electron/db-explorer/mongo-pipeline';
import { accumulators, kinds, stage, type Stage } from './mongo-query';
import { Choice, MongoFilters, compact, dropdown, smallAction, iconAction } from './MongoFilters';

interface StageProps {
  collections: string[];
  fields?: string;
  item: Stage;
  update: (item: Stage) => void;
}

function StageInputs({ collections, fields, item: s, update }: StageProps) {
  const { t } = useTranslation('common', { keyPrefix: 'db.mongoBuilder' });
  switch (s.kind) {
    case 'match':
      return (
        <MongoFilters
          filter={s.filter}
          fields={fields}
          onChange={(filter) => update({ ...s, filter })}
        />
      );
    case 'limit':
    case 'skip':
      return (
        <FormInput
          type="number"
          step={1}
          min={s.kind === 'skip' ? 0 : 1}
          className={compact}
          aria-label={t('stage.' + s.kind)}
          value={s.amount}
          onChange={(event) => update({ ...s, amount: event.target.value })}
        />
      );
    case 'sort':
      return (
        <>
          {s.fields.map((field, i) => (
            <div
              key={field.id}
              className="flex items-center gap-1.5"
              data-help={field.direction === 1 ? 'asc' : 'desc'}
              data-field={field.field}
            >
              <div className="min-w-0 flex-1">
                <FormInput
                  list={fields}
                  className={compact}
                  aria-label={t('sortField')}
                  placeholder={t('field')}
                  data-field-input
                  value={field.field}
                  onChange={(e) =>
                    update({
                      ...s,
                      fields: s.fields.map((f) =>
                        f === field ? { ...f, field: e.target.value } : f
                      ),
                    })
                  }
                />
              </div>
              <Choice
                items={['asc', 'desc']}
                explain
                label={t('direction')}
                value={field.direction === 1 ? 'asc' : 'desc'}
                describe={(key) => t(key)}
                onChange={(key) =>
                  update({
                    ...s,
                    fields: s.fields.map((f) =>
                      f === field ? { ...f, direction: key === 'asc' ? 1 : -1 } : f
                    ),
                  })
                }
              />
              {s.fields.length > 1 && (
                <Button
                  size="sm"
                  variant="ghost"
                  className={iconAction}
                  aria-label={t('removeField')}
                  onClick={() =>
                    update({ ...s, fields: s.fields.filter((_, index) => index !== i) })
                  }
                >
                  <X className="size-4" />
                </Button>
              )}
            </div>
          ))}
          <Button
            size="sm"
            variant="ghost"
            className={smallAction}
            disabled={s.fields.length >= 32}
            onClick={() =>
              update({
                ...s,
                fields: [...s.fields, { id: crypto.randomUUID(), field: '', direction: 1 }],
              })
            }
          >
            <Plus className="size-3.5" />
            {t('sortField')}
          </Button>
        </>
      );
    case 'project':
      return (
        <div className="flex flex-wrap gap-2">
          <Choice
            items={['include', 'exclude']}
            label={t('projection')}
            value={s.exclude ? 'exclude' : 'include'}
            describe={(key) => t(key)}
            onChange={(key) => update({ ...s, exclude: key === 'exclude' })}
          />
          <div className="min-w-32 flex-1">
            <FormInput
              className={compact}
              list={fields}
              aria-label={t('fieldList')}
              placeholder={t('fieldList')}
              value={s.fields}
              onChange={(e) => update({ ...s, fields: e.target.value })}
            />
          </div>
        </div>
      );
    case 'lookup':
    case 'unionWith':
      return (
        <>
          <label className="grid gap-1 text-xs text-muted-foreground">
            {t('collection')}
            <Select
              aria-label={t('collection')}
              className={dropdown}
              value={s.from}
              options={[
                { value: '', label: t('choose') },
                ...collections.map((name) => ({ label: name, value: name })),
              ]}
              onChange={(e) => {
                const from = e.target.value;
                if (s.kind === 'lookup')
                  update({ ...s, from, alias: !s.alias || s.alias === s.from ? from : s.alias });
                else update({ ...s, from });
              }}
            />
          </label>
          {s.kind === 'lookup' && (
            <>
              <div className="grid grid-cols-2 gap-2">
                <label className="grid gap-1 text-xs text-muted-foreground">
                  {t('local')}
                  <FormInput
                    className={compact}
                    list={fields}
                    value={s.local}
                    placeholder="categoryId"
                    onChange={(e) => update({ ...s, local: e.target.value })}
                  />
                </label>
                <label className="grid gap-1 text-xs text-muted-foreground">
                  {t('foreign')}
                  <FormInput
                    className={compact}
                    value={s.foreign}
                    placeholder="_id"
                    onChange={(e) => update({ ...s, foreign: e.target.value })}
                  />
                </label>
              </div>
              <label className="grid gap-1 text-xs text-muted-foreground">
                {t('alias')}
                <FormInput
                  className={compact}
                  value={s.alias}
                  onChange={(e) => update({ ...s, alias: e.target.value })}
                />
              </label>
            </>
          )}
          <div className="border-l-2 border-primary/30 pl-2">
            <MongoStages
              items={s.pipeline}
              collections={collections}
              onChange={(pipeline) => update({ ...s, pipeline })}
              nested
            />
          </div>
        </>
      );
    case 'unwind':
      return (
        <>
          <FormInput
            className={compact}
            list={fields}
            value={s.field}
            aria-label={t('arrayField')}
            placeholder={t('arrayField')}
            onChange={(e) => update({ ...s, field: e.target.value })}
          />
          <AppCheckbox
            label={t('keepEmpty')}
            checked={s.keep}
            onCheckedChange={(keep) => update({ ...s, keep })}
          />
        </>
      );
    case 'group':
      return (
        <>
          <FormInput
            className={compact}
            list={fields}
            value={s.field}
            aria-label={t('groupField')}
            placeholder={t('groupField')}
            onChange={(e) => update({ ...s, field: e.target.value })}
          />
          {s.metrics.map((metric) => {
            const change = (value: typeof metric) =>
              update({ ...s, metrics: s.metrics.map((m) => (m === metric ? value : m)) });
            return (
              <div
                key={metric.id}
                data-help={metric.op === 'count' ? 'sumOne' : metric.op}
                className="flex items-center gap-1.5"
              >
                <div className="flex-1 min-w-0">
                  <FormInput
                    className={compact}
                    value={metric.name}
                    aria-label={t('output')}
                    placeholder={t('output')}
                    onChange={(e) => change({ ...metric, name: e.target.value })}
                  />
                </div>
                <Choice
                  items={accumulators}
                  explain
                  value={metric.op}
                  describe={(op) => (op === 'count' ? t('stage.count') : op)}
                  label={t('metric')}
                  onChange={(op) => change({ ...metric, op })}
                />
                {metric.op !== 'count' && (
                  <div className="flex-1 min-w-0">
                    <FormInput
                      className={compact}
                      list={fields}
                      value={metric.field}
                      aria-label={t('field')}
                      placeholder={t('field')}
                      onChange={(e) => change({ ...metric, field: e.target.value })}
                    />
                  </div>
                )}
                <Button
                  size="sm"
                  variant="ghost"
                  className={iconAction}
                  aria-label={t('removeField')}
                  onClick={() => update({ ...s, metrics: s.metrics.filter((m) => m !== metric) })}
                >
                  <X className="size-4" />
                </Button>
              </div>
            );
          })}
          <Button
            size="sm"
            variant="ghost"
            className={smallAction}
            onClick={() =>
              update({
                ...s,
                metrics: [
                  ...s.metrics,
                  { id: crypto.randomUUID(), op: '$sum', name: '', field: '' },
                ],
              })
            }
          >
            <Plus className="size-3.5" />
            {t('metric')}
          </Button>
        </>
      );
    case 'count':
      return (
        <FormInput
          className={compact}
          value={s.name}
          aria-label={t('output')}
          placeholder={t('output')}
          onChange={(e) => update({ ...s, name: e.target.value })}
        />
      );
    case 'raw':
      return (
        <Textarea
          rows={4}
          spellCheck={false}
          aria-label={t('stage.raw')}
          className="font-mono text-xs!"
          value={s.text}
          placeholder='{"$set":{"total":{"$multiply":["$price","$qty"]}}}'
          onChange={(e) => update({ ...s, text: e.target.value })}
        />
      );
  }
}

const comparisons: Record<string, string> = {
  $eq: '=',
  $ne: '≠',
  $gt: '>',
  $gte: '≥',
  $lt: '<',
  $lte: '≤',
};
function summary(s: Stage) {
  switch (s.kind) {
    case 'match': {
      const [first, ...rest] = s.filter.children;
      if (!first) return '{}';
      if (first.kind === 'json') return first.text;
      if (first.kind === 'group') return first.field || first.join;
      const op = comparisons[first.op] ?? first.op;
      const value = first.format === 'null' ? 'null' : first.value;
      return [
        first.negate ? '$not' : '',
        first.field,
        op,
        value,
        rest.length ? '+' + rest.length : '',
      ]
        .filter(Boolean)
        .join(' ');
    }
    case 'lookup':
      return [s.from, s.local && s.local + ' → ' + s.foreign].filter(Boolean).join(' · ');
    case 'unionWith':
      return s.from;
    case 'sort':
      return s.fields.map((item) => item.field + (item.direction === 1 ? ' ↑' : ' ↓')).join(', ');
    case 'project':
      return (s.exclude ? '− ' : '') + s.fields;
    case 'limit':
      return 'Top ' + s.amount;
    case 'skip':
      return s.amount;
    case 'unwind':
      return s.field;
    case 'group':
      return [s.field, ...s.metrics.map((item) => item.name)].filter(Boolean).join(', ');
    case 'count':
      return s.name;
    case 'raw':
      return s.text;
  }
}

interface ListProps {
  collections: string[];
  fields?: string;
  items: Stage[];
  onChange: (items: Stage[]) => void;
  nested?: boolean;
  active?: string;
  reveal?: { id: string };
  errors?: Map<string, string>;
  onSelect?: (id: string, help: string, field?: string) => void;
}

export function MongoStages({
  items,
  collections,
  fields,
  onChange,
  nested = false,
  active,
  reveal,
  errors,
  onSelect,
}: ListProps) {
  const { t } = useTranslation('common', { keyPrefix: 'db.mongoBuilder' });
  const [collapsed, setCollapsed] = useState<string[]>([]);
  useLayoutEffect(() => {
    if (!reveal) return;
    setCollapsed((current) => current.filter((id) => id !== reveal.id));
    const frame = requestAnimationFrame(() =>
      document.getElementById(reveal.id)?.scrollIntoView({ block: 'nearest' })
    );
    return () => cancelAnimationFrame(frame);
  }, [reveal]);
  function add(value: string) {
    const kind = kinds.find((key) => key === value);
    if (!kind) return;
    const next = stage(kind);
    // Keep the default page limit at the end when extending a query.
    let index = items.length;
    if (kind !== 'limit' && items[index - 1]?.kind === 'limit') index--;
    if (!['sort', 'skip', 'limit'].includes(kind) && items[index - 1]?.kind === 'sort') index--;
    onChange([...items.slice(0, index), next, ...items.slice(index)]);
    onSelect?.(next.id, kind);
    requestAnimationFrame(() =>
      document.getElementById(next.id)?.scrollIntoView({ block: 'nearest' })
    );
  }
  function move(i: number, delta: number) {
    const next = items.slice();
    next.splice(i + delta, 0, ...next.splice(i, 1));
    onChange(next);
  }
  return (
    <>
      {items.map((s, i) => {
        const closed = collapsed.includes(s.id);
        const update = (value: Stage) => onChange(items.map((item) => (item === s ? value : item)));
        const select = (target: EventTarget) => {
          if (!(target instanceof Element) || !onSelect) return;
          const el = target.closest<HTMLElement>('[data-help]');
          const option =
            target instanceof HTMLSelectElement && target.dataset.explain
              ? target.value
              : undefined;
          const field =
            target instanceof HTMLInputElement && target.dataset.fieldInput
              ? target.value
              : el?.dataset.field;
          onSelect(
            s.id,
            option === 'count' ? 'sumOne' : (option ?? el?.dataset.help ?? s.kind),
            field
          );
        };
        const error = errors?.get(s.id);
        return (
          <section
            key={s.id}
            id={s.id}
            data-help={s.kind}
            onFocus={(e) => select(e.target)}
            onClick={(e) => select(e.target)}
            onChange={(e) => select(e.target)}
            className={cn(
              'border-b border-border px-3 py-2.5 space-y-2',
              nested && 'pr-0 pl-1',
              active === s.id && 'bg-primary/5 shadow-[inset_3px_0_0_var(--color-primary)]'
            )}
          >
            <div className="flex items-center gap-1">
              <Button
                size="sm"
                variant="ghost"
                className={iconAction}
                aria-expanded={!closed}
                aria-label={t('collapse')}
                onClick={() =>
                  setCollapsed(
                    closed ? collapsed.filter((id) => id !== s.id) : [...collapsed, s.id]
                  )
                }
              >
                {closed ? <ChevronRight className="size-4" /> : <ChevronDown className="size-4" />}
              </Button>
              <AppCheckbox
                label={t('stage.' + s.kind)}
                checked={s.enabled}
                onCheckedChange={(enabled) => update({ ...s, enabled })}
                className="gap-1.5!"
              />
              <span className="ml-auto truncate font-mono text-xs text-muted-foreground">
                {s.kind === 'raw' ? 'JSON' : '$' + s.kind}
              </span>
              <div className="flex shrink-0">
                <Button
                  size="sm"
                  variant="ghost"
                  className={iconAction}
                  disabled={!i}
                  aria-label={t('up')}
                  title={t('up')}
                  onClick={() => move(i, -1)}
                >
                  <ArrowUp className="size-3.5" />
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className={iconAction}
                  disabled={i === items.length - 1}
                  aria-label={t('down')}
                  title={t('down')}
                  onClick={() => move(i, 1)}
                >
                  <ArrowDown className="size-3.5" />
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className={cn(iconAction, 'hover:text-destructive')}
                  aria-label={t('removeStage')}
                  title={t('removeStage')}
                  onClick={() => onChange(items.filter((item) => item !== s))}
                >
                  <Trash2 className="size-3.5" />
                </Button>
              </div>
            </div>
            {closed && (
              <button
                type="button"
                className="block w-full truncate pl-8 text-left font-mono text-xs text-muted-foreground hover:text-primary cursor-pointer"
                onClick={() => setCollapsed(collapsed.filter((id) => id !== s.id))}
              >
                {summary(s)}
              </button>
            )}
            {!closed && s.enabled && (
              <div className="space-y-2">
                <StageInputs item={s} fields={fields} collections={collections} update={update} />
              </div>
            )}
            {error && (
              <p role="alert" className="text-xs text-destructive">
                {t('error.' + error)}
              </p>
            )}
          </section>
        );
      })}
      <div
        className={cn(
          'bg-background py-2',
          !nested && 'sticky bottom-0 px-3 border-t border-border'
        )}
      >
        <Select
          className={cn(dropdown, 'font-medium text-primary!')}
          value=""
          aria-label={nested ? t('addNested') : t('addStage')}
          disabled={items.length >= MAX_PIPELINE_STAGES}
          options={[
            { value: '', label: '+  ' + t(nested ? 'addNested' : 'addStage') },
            ...kinds.map((key) => ({
              value: key,
              label: t('stage.' + key) + (key === 'raw' ? '' : '   ·   $' + key),
            })),
          ]}
          onChange={(event) => add(event.target.value)}
        />
      </div>
    </>
  );
}
