import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { create } from 'zustand';
import { AlertTriangle, CheckCircle2, Loader2, XCircle } from 'lucide-react';
import { Button, Modal, cn } from '@ownshell/ui';

import type { BroadcastHostResult } from '../../../electron/ipc/ssh/broadcast';
import { matchesQuery } from '../../components/sidebar/savedViews';
import { useSavedViews } from '../../hooks/useSavedViews';
import { useHostStore } from '../../stores/useHostStore';

// Mirrors BROADCAST_MAX_HOSTS in electron/ipc/ssh/broadcast.ts.
const MAX_HOSTS = 50;

export const useBroadcastStore = create<{ isOpen: boolean; open: () => void; close: () => void }>(
  (set) => ({
    isOpen: false,
    open: () => set({ isOpen: true }),
    close: () => set({ isOpen: false }),
  })
);

export const BroadcastDialogHost: React.FC = () => {
  const isOpen = useBroadcastStore((state) => state.isOpen);
  const close = useBroadcastStore((state) => state.close);
  // Leaving the main screen (lock) closes the dialog and drops its output.
  useEffect(() => () => useBroadcastStore.getState().close(), []);
  return isOpen ? <BroadcastDialog onClose={close} /> : null;
};

const BroadcastDialog: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const { t } = useTranslation();
  const allHosts = useHostStore((state) => state.hosts);
  const hosts = useMemo(
    () =>
      allHosts
        .filter((host) => (host.connection_type ?? 'ssh') === 'ssh')
        .sort((a, b) => a.label.localeCompare(b.label)),
    [allHosts]
  );
  const { views } = useSavedViews('hosts');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [command, setCommand] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [running, setRunning] = useState(false);
  const [results, setResults] = useState<BroadcastHostResult[] | null>(null);
  const [ranCommand, setRanCommand] = useState('');

  const shown = hosts.filter((host) =>
    matchesQuery(`${host.label} ${host.hostname} ${host.username}`, query.trim())
  );
  const selectedHosts = hosts.filter((host) => selected.has(host.id));
  const canRun =
    selectedHosts.length > 0 && selectedHosts.length <= MAX_HOSTS && command.trim() !== '';

  const changeSelection = (value: React.SetStateAction<Set<string>>) => {
    setConfirming(false);
    setSelected(value);
  };

  const toggle = (id: string) =>
    changeSelection((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const run = async () => {
    if (!confirming || !canRun || running) return;
    setConfirming(false);
    setRunning(true);
    setResults(null);
    const text = command.trim();
    setRanCommand(text);
    try {
      setResults(
        await window.electronAPI.ssh.broadcast(
          selectedHosts.map((host) => host.id),
          text
        )
      );
    } catch (error) {
      setResults(
        selectedHosts.map((host) => ({
          hostId: host.id,
          exitCode: null,
          stdout: '',
          stderr: '',
          truncated: false,
          error: error instanceof Error ? error.message : t('broadcast.failed'),
        }))
      );
    } finally {
      setRunning(false);
    }
  };

  const labelOf = (hostId: string) => hosts.find((host) => host.id === hostId)?.label ?? hostId;

  return (
    <Modal isOpen onClose={running ? () => {} : onClose} title={t('broadcast.title')} size="xl">
      <div className="space-y-4">
        <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-medium text-foreground">
                {t('broadcast.hosts', { count: selected.size })}
              </span>
              <div className="flex gap-1">
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    changeSelection(new Set([...selected, ...shown.map((host) => host.id)]))
                  }
                  disabled={shown.length === 0}
                >
                  {t('broadcast.selectShown')}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => changeSelection(new Set())}
                  disabled={selected.size === 0}
                >
                  {t('broadcast.clear')}
                </Button>
              </div>
            </div>
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t('sidebar.views.filterPlaceholder')}
              aria-label={t('sidebar.views.filterPlaceholder')}
              className="h-8 w-full rounded border border-border bg-background px-2 text-sm"
            />
            {views.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {views.map((view) => (
                  <button
                    key={view.id}
                    type="button"
                    onClick={() => setQuery(query.trim() === view.query ? '' : view.query)}
                    aria-pressed={query.trim() === view.query}
                    className={cn(
                      'rounded-full border px-2 py-0.5 text-xs',
                      query.trim() === view.query
                        ? 'border-primary bg-primary/15 text-foreground'
                        : 'border-border text-muted-foreground hover:text-foreground'
                    )}
                  >
                    {view.name}
                  </button>
                ))}
              </div>
            )}
            <ul className="max-h-60 divide-y divide-border overflow-y-auto rounded border border-border">
              {shown.length === 0 ? (
                <li className="px-3 py-4 text-center text-xs text-muted-foreground">
                  {t('sidebar.views.noMatches')}
                </li>
              ) : (
                shown.map((host) => (
                  <li key={host.id}>
                    <label className="flex cursor-pointer items-center gap-2 px-3 py-1.5 text-sm hover:bg-muted/40">
                      <input
                        type="checkbox"
                        checked={selected.has(host.id)}
                        onChange={() => toggle(host.id)}
                      />
                      <span className="truncate text-foreground">{host.label}</span>
                      <span className="ml-auto truncate font-mono text-xs text-muted-foreground">
                        {host.username}@{host.hostname}
                      </span>
                    </label>
                  </li>
                ))
              )}
            </ul>
            {selected.size > MAX_HOSTS && (
              <p className="text-xs text-destructive">
                {t('broadcast.tooMany', { max: MAX_HOSTS })}
              </p>
            )}
          </div>

          <div className="flex flex-col gap-2">
            <label htmlFor="broadcast-command" className="text-sm font-medium text-foreground">
              {t('broadcast.command')}
            </label>
            <textarea
              id="broadcast-command"
              value={command}
              onChange={(event) => {
                setCommand(event.target.value);
                setConfirming(false);
              }}
              onKeyDown={(event) => {
                if (
                  (event.metaKey || event.ctrlKey) &&
                  event.key === 'Enter' &&
                  canRun &&
                  !running
                ) {
                  event.preventDefault();
                  setConfirming(true);
                }
              }}
              placeholder="uptime && df -h /"
              spellCheck={false}
              className="min-h-32 flex-1 rounded border border-border bg-background p-2 font-mono text-sm"
            />
            <p className="text-xs text-muted-foreground">{t('broadcast.hint')}</p>
            {confirming ? (
              <div
                className="space-y-2 rounded border border-warning/60 bg-warning/10 p-3"
                role="alert"
              >
                <p className="flex items-start gap-2 text-sm text-foreground">
                  <AlertTriangle
                    aria-hidden
                    className="mt-0.5 h-4 w-4 flex-shrink-0 text-warning"
                  />
                  <span>{t('broadcast.confirm', { count: selectedHosts.length })}</span>
                </p>
                <ul className="max-h-28 overflow-y-auto divide-y divide-border text-xs">
                  {selectedHosts.map((host) => (
                    <li
                      key={host.id}
                      className="flex flex-wrap justify-between gap-x-3 py-1 [overflow-wrap:anywhere]"
                    >
                      <strong>{host.label}</strong>
                      <span className="font-mono text-muted-foreground">
                        {host.username}@{host.hostname}:{host.port}
                      </span>
                    </li>
                  ))}
                </ul>
                <pre className="max-h-24 overflow-auto rounded bg-background p-2 font-mono text-xs text-foreground">
                  {command.trim()}
                </pre>
                <div className="flex justify-end gap-2">
                  <Button size="sm" variant="secondary" onClick={() => setConfirming(false)}>
                    {t('common.cancel')}
                  </Button>
                  <Button size="sm" variant="danger" onClick={() => void run()}>
                    {t('broadcast.runNow')}
                  </Button>
                </div>
              </div>
            ) : (
              <div className="flex justify-end">
                <Button onClick={() => setConfirming(true)} disabled={!canRun || running}>
                  {running ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                  {t('broadcast.run', { count: selectedHosts.length })}
                </Button>
              </div>
            )}
          </div>
        </div>

        {(running || results) && (
          <section aria-live="polite" className="space-y-2">
            <h3 className="text-sm font-medium text-foreground">
              {running ? t('broadcast.running') : t('broadcast.results', { command: ranCommand })}
            </h3>
            {results && (
              <div className="grid gap-3 md:grid-cols-2">
                {results.map((result) => {
                  const ok = result.exitCode === 0 && !result.error;
                  return (
                    <article key={result.hostId} className="min-w-0 rounded border border-border">
                      <header className="flex items-center gap-2 border-b border-border px-3 py-1.5 text-sm">
                        {ok ? (
                          <CheckCircle2 aria-hidden className="h-4 w-4 text-success" />
                        ) : (
                          <XCircle aria-hidden className="h-4 w-4 text-destructive" />
                        )}
                        <span className="truncate font-medium text-foreground">
                          {labelOf(result.hostId)}
                        </span>
                        <span className="ml-auto text-xs text-muted-foreground">
                          {result.error
                            ? t('broadcast.error')
                            : t('broadcast.exitCode', { code: result.exitCode })}
                        </span>
                      </header>
                      <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-all p-3 font-mono text-xs">
                        {result.truncated && (
                          <span className="block text-muted-foreground">
                            {t('broadcast.truncated')}
                          </span>
                        )}
                        <span className="text-foreground">{result.stdout}</span>
                        <span className="text-warning">{result.stderr}</span>
                        {result.error && <span className="text-destructive">{result.error}</span>}
                        {result.timedOut && (
                          <span className="mt-1 block text-warning">{t('broadcast.timedOut')}</span>
                        )}
                        {!result.stdout && !result.stderr && !result.error && (
                          <span className="text-muted-foreground">{t('broadcast.noOutput')}</span>
                        )}
                      </pre>
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        )}
      </div>
    </Modal>
  );
};
