import { Button, FormInput, Select, Textarea, cn } from '@ownshell/ui';
import { Braces, ListTree, Plus, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  condition,
  formats,
  globalOperators,
  group,
  joins,
  listOperators,
  operandFormat,
  operators,
  type Condition,
  type Filter,
  type FilterGroup,
} from './mongo-query';

export const compact = 'h-8 min-w-0 px-2! py-1! text-xs!';
export const dropdown = compact + ' pr-8!';
export const smallAction = 'h-7 px-2 text-xs gap-1';
export const iconAction = 'size-7 shrink-0 p-0 text-muted-foreground';

export function Choice<T extends string>({
  items,
  value,
  label,
  explain,
  describe,
  onChange,
}: {
  items: readonly T[];
  value: T;
  label: string;
  explain?: boolean;
  describe?: (key: T) => string;
  onChange: (value: T) => void;
}) {
  return (
    <Select
      aria-label={label}
      data-explain={explain}
      className={dropdown}
      value={value}
      options={items.map((key) => ({ value: key, label: describe ? describe(key) : key }))}
      onChange={(event) => {
        const choice = items.find((key) => key === event.target.value);
        if (choice) onChange(choice);
      }}
    />
  );
}

const symbols: Record<string, string> = {
  $eq: '=',
  $ne: '≠',
  $gt: '>',
  $gte: '≥',
  $lt: '<',
  $lte: '≤',
};
function Rule({
  rule,
  fields,
  onChange,
}: {
  rule: Condition;
  fields?: string;
  onChange: (value: Condition) => void;
}) {
  const { t } = useTranslation('common', { keyPrefix: 'db.mongoBuilder' });
  const { op, value, format, field, flags, negate } = rule;
  const global = globalOperators.has(op);
  const forced = operandFormat(op);
  const type = forced ?? format;
  const placeholder = listOperators.has(op)
    ? '[1, 2]'
    : type === 'date'
      ? '2026-01-31'
      : type === 'objectId'
        ? 'ObjectId'
        : type === 'json'
          ? 'JSON'
          : t('value');
  return (
    <div
      className="@container flex-1 min-w-0 space-y-1.5"
      data-help={op}
      data-field={global ? '' : field}
    >
      <div className="grid gap-1.5 grid-cols-2 @[21rem]:grid-cols-[minmax(0,1.15fr)_minmax(7rem,0.9fr)_minmax(0,1fr)]">
        {!global && (
          <FormInput
            className={compact}
            list={fields}
            aria-label={t('field')}
            placeholder={t('field')}
            data-field-input
            value={field}
            onChange={(e) => onChange({ ...rule, field: e.target.value })}
          />
        )}
        <Choice
          label={t('operator')}
          items={operators}
          explain
          value={op}
          describe={(key) => (symbols[key] ? symbols[key] + '  ' + key : key)}
          onChange={(next) =>
            onChange({
              ...rule,
              op: next,
              negate: !globalOperators.has(next) && negate,
              value:
                (operandFormat(next) ?? format) === 'boolean' && value !== 'false' ? 'true' : value,
            })
          }
        />
        <div
          className={cn(
            !global && 'col-span-2 @[21rem]:col-span-1',
            global && '@[21rem]:col-span-2'
          )}
        >
          {type === 'boolean' ? (
            <Choice
              label={t('value')}
              value={value === 'false' ? 'false' : 'true'}
              items={['true', 'false']}
              onChange={(v) => onChange({ ...rule, value: v })}
            />
          ) : (
            <FormInput
              className={compact}
              aria-label={t('value')}
              placeholder={placeholder}
              spellCheck={false}
              disabled={type === 'null'}
              value={type === 'null' ? 'null' : value}
              onChange={(e) => onChange({ ...rule, value: e.target.value })}
            />
          )}
        </div>
      </div>
      <div className="flex items-center flex-wrap gap-1.5">
        {!forced && (
          <Choice
            items={formats}
            label={t('format')}
            value={format}
            describe={(key) => t('types.' + key)}
            onChange={(next) =>
              onChange({
                ...rule,
                format: next,
                value: next === 'boolean' && value !== 'false' ? 'true' : value,
              })
            }
          />
        )}
        {op === '$regex' && (
          <div className="w-28">
            <FormInput
              className={compact}
              aria-label={t('flags')}
              placeholder="imsxu"
              value={flags}
              onChange={(e) => onChange({ ...rule, flags: e.target.value })}
            />
          </div>
        )}
        {!global && (
          <Button
            size="sm"
            variant={negate ? 'secondary' : 'ghost'}
            className={cn(smallAction, negate ? 'text-primary' : 'text-muted-foreground')}
            data-help="$not"
            aria-pressed={negate}
            onClick={() => onChange({ ...rule, negate: !negate })}
          >
            $not
          </Button>
        )}
      </div>
    </div>
  );
}

interface FiltersProps {
  filter: FilterGroup;
  fields?: string;
  onChange: (filter: FilterGroup) => void;
}
export function MongoFilters({ filter, fields, onChange }: FiltersProps) {
  const { t } = useTranslation('common', { keyPrefix: 'db.mongoBuilder' });
  const { join, children } = filter;
  const add = (item: Filter) => onChange({ ...filter, children: [...children, item] });
  return (
    <div className="min-w-0 flex-1 space-y-2" data-help={join}>
      <div className="flex flex-wrap gap-1.5 items-center">
        <Choice
          label={t('join')}
          items={joins}
          explain
          value={join}
          describe={(key) => t('joins.' + key)}
          onChange={(next) => onChange({ ...filter, join: next })}
        />
        {join === '$elemMatch' && (
          <div className="min-w-28 flex-1">
            <FormInput
              list={fields}
              aria-label={t('arrayField')}
              className={compact}
              value={filter.field}
              placeholder={t('arrayField')}
              onChange={(event) => onChange({ ...filter, field: event.target.value })}
            />
          </div>
        )}
        {children.length === 0 && join === '$and' && (
          <span className="text-xs text-muted-foreground">{t('all')}</span>
        )}
      </div>
      {children.map((item) => {
        const update = (value: Filter) =>
          onChange({
            ...filter,
            children: children.map((child) => (child.id === item.id ? value : child)),
          });
        return (
          <div
            key={item.id}
            className={cn(
              'flex gap-1 items-start',
              item.kind === 'group' && 'border-l-2 border-primary/40 pl-2'
            )}
          >
            {item.kind === 'group' ? (
              <MongoFilters
                filter={item}
                fields={join === '$elemMatch' ? undefined : fields}
                onChange={update}
              />
            ) : item.kind === 'condition' ? (
              <Rule
                rule={item}
                fields={join === '$elemMatch' ? undefined : fields}
                onChange={update}
              />
            ) : (
              <Textarea
                data-help="filterJson"
                className="flex-1 min-w-0 font-mono text-xs!"
                rows={3}
                spellCheck={false}
                aria-label={t('filterJson')}
                placeholder='{"rating":{"$gte":4}}'
                value={item.text}
                onChange={(e) => update({ ...item, text: e.target.value })}
              />
            )}
            <Button
              size="sm"
              variant="ghost"
              className={iconAction}
              aria-label={t('removeRule')}
              title={t('removeRule')}
              onClick={() =>
                onChange({ ...filter, children: children.filter((child) => child.id !== item.id) })
              }
            >
              <X className="size-4" />
            </Button>
          </div>
        );
      })}
      <div className="flex flex-wrap gap-1">
        <Button
          variant="secondary"
          size="sm"
          className={smallAction}
          onClick={() => add(condition())}
        >
          <Plus className="size-3.5" />
          {t('rule')}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className={smallAction}
          onClick={() => add({ ...group(), join: '$or', children: [condition()] })}
        >
          <ListTree className="size-3.5" />
          {t('subgroup')}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          data-help="filterJson"
          aria-label={t('filterJson')}
          className={smallAction}
          onClick={() => add({ id: crypto.randomUUID(), kind: 'json', text: '' })}
        >
          <Braces className="size-3.5" />
          JSON
        </Button>
      </div>
    </div>
  );
}
