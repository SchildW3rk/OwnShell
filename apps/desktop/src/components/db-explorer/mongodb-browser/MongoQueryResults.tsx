import { Fragment, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, cn } from '@ownshell/ui';
import { ChevronLeft, ChevronRight, ChevronDown, Table2 } from 'lucide-react';
import { MAX_AGGREGATION_RESULTS } from '../../../../electron/db-explorer/mongo-pipeline';
import { isDocument } from './mongo-query';
import { iconAction } from './MongoFilters';

export interface QueryResults {
  items: unknown[];
  truncated: boolean;
}
const pageSize = 25;

export function MongoQueryResults({ results, field }: { results: QueryResults; field?: string }) {
  const { t } = useTranslation();
  const [offset, setOffset] = useState(0);
  const [expanded, setExpanded] = useState<number | null>(null);
  const rows = results.items.slice(offset, offset + pageSize);
  const columns = [...new Set(rows.flatMap((row) => (isDocument(row) ? Object.keys(row) : [])))];
  const visible = columns.slice(0, 40);
  return (
    <div className="flex h-full flex-col">
      <header className="flex h-10 items-center shrink-0 gap-2 border-b border-border bg-surface/50 px-3 text-xs">
        <Table2 className="size-4 text-muted-foreground" />
        <span className="font-medium">
          {t('db.mongoAggregation.resultCount', { count: results.items.length })}
        </span>
        {results.truncated && (
          <span className="text-muted-foreground">
            {t('db.mongoAggregation.truncated', { limit: MAX_AGGREGATION_RESULTS })}
          </span>
        )}
        {columns.length > visible.length && (
          <span>{t('db.mongoBuilder.moreFields', { n: columns.length - visible.length })}</span>
        )}
        {results.items.length > pageSize && (
          <div className="ml-auto flex items-center gap-1">
            <Button
              size="sm"
              variant="ghost"
              className={iconAction}
              aria-label={t('common.back')}
              disabled={!offset}
              onClick={() => setOffset(offset - pageSize)}
            >
              <ChevronLeft className="size-4" />
            </Button>
            <span className="tabular-nums">
              {offset + 1}–{offset + rows.length}
            </span>
            <Button
              size="sm"
              variant="ghost"
              className={iconAction}
              aria-label={t('common.next')}
              disabled={offset + rows.length >= results.items.length}
              onClick={() => setOffset(offset + pageSize)}
            >
              <ChevronRight className="size-4" />
            </Button>
          </div>
        )}
      </header>
      {!rows.length ? (
        <p className="m-auto text-sm text-muted-foreground">{t('db.mongoBuilder.noResults')}</p>
      ) : (
        <div className="flex-1 min-h-0 overflow-auto" key={offset}>
          <table className="w-full border-separate border-spacing-0 text-left font-mono text-xs">
            <thead className="sticky top-0 bg-background">
              <tr>
                <th className="border-b border-border w-10"> </th>
                {visible.map((key) => (
                  <th
                    key={key}
                    className={cn(
                      'px-3 py-2 font-medium border-b border-border whitespace-nowrap',
                      key === field && 'bg-primary/10 text-primary'
                    )}
                  >
                    {key}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, i) => {
                const index = i + offset;
                return (
                  <Fragment key={index}>
                    <tr className="hover:bg-secondary/40">
                      <td className="border-b border-border/60 px-1">
                        <Button
                          size="sm"
                          variant="ghost"
                          className={iconAction}
                          aria-label={t('db.mongoBuilder.showJson', { index: index + 1 })}
                          aria-expanded={expanded === index}
                          onClick={() => setExpanded(expanded === index ? null : index)}
                        >
                          {expanded === index ? (
                            <ChevronDown className="size-4" />
                          ) : (
                            <ChevronRight className="size-4" />
                          )}
                        </Button>
                      </td>
                      {visible.map((key) => {
                        const value =
                          isDocument(row) && Object.prototype.hasOwnProperty.call(row, key)
                            ? row[key]
                            : undefined;
                        return (
                          <td
                            key={key}
                            className={cn(
                              'max-w-60 truncate px-3 py-1.5 border-b border-border/60',
                              key === field && 'bg-primary/10',
                              value === undefined && 'text-muted-foreground'
                            )}
                          >
                            {value === undefined ? '—' : JSON.stringify(value)}
                          </td>
                        );
                      })}
                    </tr>
                    {expanded === index && (
                      <tr>
                        <td
                          colSpan={visible.length + 1}
                          className="bg-secondary/40 p-3 border-b border-border"
                        >
                          <pre className="whitespace-pre-wrap break-all">
                            {JSON.stringify(row, null, 2)}
                          </pre>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
