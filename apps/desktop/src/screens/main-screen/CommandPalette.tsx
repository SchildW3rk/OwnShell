import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Cloud,
  Code2,
  Database,
  FolderGit2,
  FolderSync,
  NotebookPen,
  Search,
  Send,
  Terminal,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import { cn } from '@ownshell/ui';

import {
  isCommandPaletteShortcut,
  rankPaletteItems,
  type PaletteItem,
  type PaletteKind,
} from '../../lib/command-palette';

export interface PaletteEntry extends PaletteItem {
  actionLabel?: string;
  run: () => void;
}

const KIND_ICONS: Record<PaletteKind, LucideIcon> = {
  action: Zap,
  project: FolderGit2,
  ssh: Terminal,
  sftp: FolderSync,
  database: Database,
  storage: Cloud,
  api: Send,
  snippet: Code2,
  note: NotebookPen,
};

/** Opens on Cmd+K in the capture phase, so the terminal never sees the key. */
export function useCommandPaletteShortcut(enabled: boolean, open: () => void) {
  useEffect(() => {
    if (!enabled) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!isCommandPaletteShortcut(event)) return;
      event.preventDefault();
      event.stopPropagation();
      open();
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [enabled, open]);
}

interface CommandPaletteProps {
  entries: PaletteEntry[];
  /** Extra first entry derived from the raw query (quick-add). */
  entryForQuery?: (query: string) => PaletteEntry | null;
  onClose: () => void;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  entries,
  entryForQuery,
  onClose,
}) => {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const returnFocusRef = useRef<Element | null>(document.activeElement);

  const results = useMemo(() => {
    const labels: Partial<Record<PaletteKind, string>> = {
      ssh: t('commandPalette.openTerminal'),
      sftp: t('commandPalette.openFiles'),
      note: t('commandPalette.openNote'),
    };
    const ranked = rankPaletteItems(
      entries.map((entry) => ({
        ...entry,
        actionLabel: labels[entry.kind],
        keywords: [t(`commandPalette.kinds.${entry.kind}`), labels[entry.kind]].join(' '),
      })),
      query
    );
    const extra = entryForQuery?.(query);
    return extra ? [extra, ...ranked] : ranked;
  }, [entries, entryForQuery, query, t]);
  const active = results[Math.min(activeIndex, results.length - 1)];

  useEffect(() => setActiveIndex(0), [query]);

  useEffect(() => {
    listRef.current
      ?.querySelector(`[data-index="${activeIndex}"]`)
      ?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex]);

  const close = (restoreFocus: boolean) => {
    onClose();
    const previous = returnFocusRef.current;
    if (restoreFocus && previous instanceof HTMLElement && previous.isConnected) {
      requestAnimationFrame(() => previous.focus());
    }
  };

  // While open, Cmd+K closes like Escape (with focus return); the opener hook is disabled meanwhile.
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!isCommandPaletteShortcut(event)) return;
      event.preventDefault();
      event.stopPropagation();
      closeRef.current(true);
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, []);

  const runEntry = (entry: PaletteEntry | undefined) => {
    if (!entry) return;
    close(false);
    entry.run();
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    // Tab stays inside the palette even during IME composition; other keys belong to the IME then.
    if (event.key !== 'Tab' && event.nativeEvent.isComposing) return;
    if (event.key === 'ArrowDown' || (event.key === 'Tab' && !event.shiftKey)) {
      event.preventDefault();
      setActiveIndex((index) => (results.length ? (index + 1) % results.length : 0));
    } else if (event.key === 'ArrowUp' || (event.key === 'Tab' && event.shiftKey)) {
      event.preventDefault();
      setActiveIndex((index) =>
        results.length ? (index - 1 + results.length) % results.length : 0
      );
    } else if (event.key === 'Enter') {
      event.preventDefault();
      runEntry(active);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close(true);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center px-4 pt-[12vh]">
      <div className="absolute inset-0 bg-black/50" onMouseDown={() => close(true)} />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t('commandPalette.title')}
        className="shell-dialog relative flex max-h-[60vh] w-full max-w-xl flex-col overflow-hidden rounded-lg border border-border bg-card shadow-2xl"
      >
        <div className="flex items-center gap-2 border-b border-border px-3 focus-within:border-primary">
          <Search className="h-4 w-4 flex-shrink-0 text-muted-foreground" />
          <input
            autoFocus
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={t('commandPalette.placeholder')}
            role="combobox"
            aria-expanded="true"
            aria-controls="command-palette-list"
            aria-activedescendant={
              active ? `command-palette-${active.kind}-${active.id}` : undefined
            }
            spellCheck={false}
            className="h-11 w-full bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
          />
        </div>

        <div id="command-palette-list" ref={listRef} role="listbox" className="overflow-y-auto p-1">
          {results.length === 0 ? (
            <div className="px-3 py-6 text-center text-sm text-muted-foreground">
              {t('commandPalette.empty')}
            </div>
          ) : (
            results.map((entry, index) => {
              const Icon = KIND_ICONS[entry.kind];
              const isActive = entry === active;
              return (
                <div
                  key={`${entry.kind}-${entry.id}`}
                  id={`command-palette-${entry.kind}-${entry.id}`}
                  data-index={index}
                  role="option"
                  aria-selected={isActive}
                  onMouseMove={() => setActiveIndex(index)}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => runEntry(entry)}
                  className={cn(
                    'flex cursor-pointer items-center gap-3 rounded-md px-3 py-2 text-sm',
                    isActive ? 'bg-secondary text-foreground' : 'text-foreground/90'
                  )}
                >
                  <Icon className="h-4 w-4 flex-shrink-0 text-muted-foreground" />
                  {entry.actionLabel && (
                    <span className="w-28 shrink-0 text-xs font-medium text-primary">
                      {entry.actionLabel}
                    </span>
                  )}
                  <span className="min-w-0 flex-1 truncate" title={entry.title}>
                    {entry.title}
                    {entry.detail && (
                      <span className="ml-2 text-xs text-muted-foreground">{entry.detail}</span>
                    )}
                  </span>
                  <span className="flex-shrink-0 text-xs text-muted-foreground">
                    {t(`commandPalette.kinds.${entry.kind}`)}
                  </span>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
