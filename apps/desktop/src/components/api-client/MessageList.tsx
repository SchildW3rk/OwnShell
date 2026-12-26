import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowDown } from 'lucide-react';

interface Props<T> {
  items: T[];
  dropped: number;
  empty: string;
  text: (item: T) => string;
  children: (item: T) => ReactNode;
}

export function MessageList<T>({ items, dropped, empty, text, children }: Props<T>) {
  const { t } = useTranslation();
  const list = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState('');
  // Keep the rows under the reader fixed even when the live buffer evicts old messages.
  const [paused, setPaused] = useState<{ items: T[]; total: number }>();
  const total = items.length + dropped;
  const source = paused?.items ?? items;
  const needle = query.trim().toLowerCase();
  const visible = needle
    ? source.filter((item) => text(item).toLowerCase().includes(needle))
    : source;
  useLayoutEffect(() => {
    if (list.current && !paused) list.current.scrollTop = list.current.scrollHeight;
  }, [items, paused, query]);
  return (
    <>
      <div className="flex items-center gap-2 shrink-0 border-b border-border bg-surface/40 px-3 py-1.5 text-xs">
        <input
          type="search"
          aria-label={t('api.searchMessages')}
          placeholder={t('api.searchMessages')}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          className="h-7 min-w-0 flex-1 rounded border border-border bg-background px-2 focus:border-primary focus:outline-none"
        />
        <span className="tabular-nums text-muted-foreground">{visible.length}</span>
        {paused && (
          <button
            type="button"
            className="flex items-center gap-1 text-primary cursor-pointer"
            onClick={() => setPaused(undefined)}
          >
            <ArrowDown className="size-3" />
            {t('api.followMessages')}
            {total > paused.total && ' (+' + (total - paused.total) + ')'}
          </button>
        )}
      </div>
      <div
        ref={list}
        onScroll={(event) => {
          const node = event.currentTarget;
          const atEnd = node.scrollHeight - node.scrollTop - node.clientHeight < 24;
          if (!atEnd && !paused) setPaused({ items, total });
          if (atEnd && paused) setPaused(undefined);
        }}
        className="flex-1 min-h-0 overflow-auto font-mono text-xs"
      >
        {visible.length === 0 ? (
          <p className="p-4 font-sans text-sm text-muted-foreground">
            {needle ? t('api.noMessage') : empty}
          </p>
        ) : (
          visible.map((item, index) => (
            <div key={index} className="flex gap-3 px-3 py-1.5 border-b border-border/50">
              {children(item)}
            </div>
          ))
        )}
      </div>
    </>
  );
}
