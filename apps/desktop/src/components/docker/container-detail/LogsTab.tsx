import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ChevronDown,
  ChevronUp,
  Copy,
  Search,
  Radio,
  RotateCcw,
  Square,
  WrapText,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { Button, cn } from '@ownshell/ui';
import { useTranslation } from 'react-i18next';
import { useVirtualizer } from '@tanstack/react-virtual';

const timestamp = /^(?:\d{4}-\d\d-\d\d[T ])?\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)?\s+/;
function logLevel(line: string) {
  const match = /^\[?(ERROR|FATAL|WARN(?:ING)?|INFO|DEBUG|TRACE)\b/i.exec(
    line.replace(timestamp, '')
  );
  const level = match?.[1].toUpperCase();
  if (level === 'FATAL') return 'ERROR';
  if (level === 'WARNING') return 'WARN';
  return level;
}

interface LogsTabProps {
  sessionId: string;
  containerId: string;
  logs: string;
  isLoading: boolean;
  tail: number;
  onTailChange: (tail: number) => void;
  onRefresh: () => void;
  allowStreaming?: boolean;
  isVisible: boolean;
}

interface LogStreamAttachment {
  id: string | null;
  closed: boolean;
  removeData?: () => void;
  removeEnd?: () => void;
}

export const LogsTab: React.FC<LogsTabProps> = ({
  sessionId,
  containerId,
  logs,
  isLoading,
  tail,
  onTailChange,
  onRefresh,
  allowStreaming = true,
  isVisible,
}) => {
  const { t } = useTranslation();
  const parentRef = useRef<HTMLDivElement>(null);
  // Hold a snapshot while reading. The bounded stream can continue rotating underneath.
  const hold = useRef(false);
  const completed = useRef(0);
  const displayed = useRef(0);
  const [unread, setUnread] = useState(0);
  const [search, setSearch] = useState('');
  const [level, setLevel] = useState('');
  const [hit, setHit] = useState(0);
  const [wrap, setWrap] = useState(false);
  const streamRef = useRef<LogStreamAttachment | null>(null);
  const bufferRef = useRef<string[]>([]);
  const partialLineRef = useRef('');
  const frameRef = useRef<number | null>(null);
  const visibleRef = useRef(isVisible);
  const [isStreaming, setIsStreaming] = useState(false);
  const [liveBuffer, setLiveBuffer] = useState<string[]>([]);
  const capacity = Math.max(1000, tail);
  const staticLines = useMemo(() => (logs ? logs.replace(/\n$/, '').split('\n') : []), [logs]);
  const logLines = isStreaming ? liveBuffer : staticLines;

  const needle = search.toLocaleLowerCase();
  const filtering = !!needle || !!level;
  const visibleLines = useMemo(
    () =>
      filtering
        ? logLines.filter(
            (line) =>
              (!needle || line.toLocaleLowerCase().includes(needle)) &&
              (!level || logLevel(line) === level)
          )
        : logLines,
    [logLines, filtering, needle, level]
  );

  const publishBuffer = useCallback(() => {
    frameRef.current = null;
    if (!visibleRef.current) return;
    if (hold.current) {
      setUnread(completed.current - displayed.current);
      return;
    }
    displayed.current = completed.current;
    const lines = bufferRef.current;
    setLiveBuffer(
      partialLineRef.current ? [...lines, partialLineRef.current].slice(-capacity) : lines.slice()
    );
  }, [capacity]);

  const scheduleBuffer = useCallback(() => {
    if (visibleRef.current && frameRef.current === null) {
      frameRef.current = requestAnimationFrame(publishBuffer);
    }
  }, [publishBuffer]);

  useLayoutEffect(() => {
    visibleRef.current = isVisible;
    if (frameRef.current !== null) {
      cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
    }
    if (isVisible && streamRef.current) publishBuffer();
  }, [isVisible, publishBuffer]);

  const virtualizer = useVirtualizer({
    count: visibleLines.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 18,
    overscan: 20,
  });

  useLayoutEffect(() => {
    virtualizer.measure();
  }, [wrap, filtering, virtualizer]);
  useLayoutEffect(() => {
    if (hit >= visibleLines.length && hit !== 0) setHit(0);
    if (!isVisible || hold.current || !visibleLines.length) return;
    virtualizer.scrollToIndex(
      filtering ? Math.min(hit, visibleLines.length - 1) : visibleLines.length - 1,
      {
        align: filtering ? 'auto' : 'end',
      }
    );
  }, [visibleLines, filtering, hit, isVisible, wrap, virtualizer]);

  const releaseStream = useCallback((stream: LogStreamAttachment, stop = true) => {
    if (stream.closed) return;
    stream.closed = true;
    stream.removeData?.();
    stream.removeEnd?.();
    if (frameRef.current !== null) {
      cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
    }
    if (streamRef.current === stream) streamRef.current = null;
    if (stop && stream.id) {
      return window.electronAPI.docker.logsStreamStop(stream.id).catch((error) => {
        console.error('[Logs] Error stopping stream:', error);
      });
    }
    return undefined;
  }, []);

  const startLiveStreaming = useCallback(async () => {
    if (streamRef.current) return;
    const stream: LogStreamAttachment = { id: null, closed: false };
    streamRef.current = stream;
    bufferRef.current = [];
    hold.current = false;
    completed.current = 0;
    displayed.current = 0;
    setUnread(0);
    setHit(0);
    partialLineRef.current = '';
    setIsStreaming(true);
    setLiveBuffer([]);

    try {
      const result = await window.electronAPI.docker.logsStreamStart(sessionId, containerId, tail);
      // The tab can close while the SSH channel is still opening.
      if (stream.closed) {
        if (result.streamId) {
          await window.electronAPI.docker.logsStreamStop(result.streamId);
        }
        return;
      }
      if (!result.success || !result.streamId) {
        toast.error(t('docker.logError'));
        hold.current = false;
        releaseStream(stream, false);
        setIsStreaming(false);
        return;
      }

      stream.id = result.streamId;
      stream.removeData = window.electronAPI.docker.onLogsStreamData?.((data) => {
        if (stream.closed || data.streamId !== stream.id) return;
        // SSH/IPC chunks are not line boundaries. Retain the unfinished line,
        // including a CR split from its LF, until the following chunk arrives.
        let offset = 0;
        let newline = data.data.indexOf('\n');
        while (newline !== -1) {
          const line = partialLineRef.current + data.data.slice(offset, newline);
          partialLineRef.current = '';
          if (line.length > 0) {
            bufferRef.current.push(line);
            completed.current++;
          }
          offset = newline + 1;
          newline = data.data.indexOf('\n', offset);
        }
        partialLineRef.current += data.data.slice(offset);
        if (bufferRef.current.length > capacity) {
          bufferRef.current.splice(0, bufferRef.current.length - capacity);
        }
        scheduleBuffer();
      });
      stream.removeEnd = window.electronAPI.docker.onLogsStreamEnd?.((data) => {
        if (stream.closed || data.streamId !== stream.id) return;
        hold.current = false;
        releaseStream(stream, false);
        setIsStreaming(false);
      });
    } catch {
      if (stream.closed) return;
      toast.error(t('docker.logError'));
      releaseStream(stream);
      setIsStreaming(false);
    }
  }, [sessionId, containerId, tail, capacity, releaseStream, scheduleBuffer, t]);

  const stopLiveStreaming = useCallback(async () => {
    const stream = streamRef.current;
    if (!stream) return;
    hold.current = false;
    await releaseStream(stream);
    if (!streamRef.current) setIsStreaming(false);
  }, [releaseStream]);

  useEffect(() => {
    return () => {
      const stream = streamRef.current;
      if (stream) releaseStream(stream);
    };
  }, [releaseStream]);

  function changeFilter(text: string, levelFilter: string) {
    setSearch(text);
    setLevel(levelFilter);
    setHit(0);
    if (!text && !levelFilter) {
      follow();
    } else {
      if (isStreaming && logLines.length) hold.current = true;
      parentRef.current?.scrollTo({ top: 0 });
    }
  }

  function goTo(delta: number) {
    if (!visibleLines.length) return;
    if (isStreaming) hold.current = true;
    const next = (hit + delta + visibleLines.length) % visibleLines.length;
    setHit(next);
    virtualizer.scrollToIndex(next, { align: 'center' });
  }

  function follow() {
    hold.current = false;
    setUnread(0);
    if (isStreaming) publishBuffer();
    if (visibleLines.length) virtualizer.scrollToIndex(visibleLines.length - 1, { align: 'end' });
  }

  async function copyLine(line: string) {
    try {
      await navigator.clipboard.writeText(line);
      toast.success(t('docker.logCopied'));
    } catch {
      toast.error(t('docker.logCopyFailed'));
    }
  }

  return (
    <div className="@container flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-border bg-surface px-3 py-1.5 text-xs">
        <select
          value={tail}
          onChange={(event) => onTailChange(Number(event.target.value))}
          className="h-7 rounded border border-border bg-background px-1.5 tabular-nums"
          aria-label={t('docker.tailLines')}
          title={t('docker.tailLines')}
          disabled={isStreaming}
        >
          {[100, 500, 1000, 5000].map((count) => (
            <option key={count} value={count}>
              {count}
            </option>
          ))}
        </select>
        <div className="flex h-7 min-w-32 flex-1 items-center gap-1 rounded border border-border bg-background px-2 focus-within:border-primary">
          <Search className="size-3.5 shrink-0 text-muted-foreground" />
          <input
            type="search"
            className="min-w-0 flex-1 bg-transparent outline-none"
            value={search}
            onChange={(event) => changeFilter(event.target.value, level)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && filtering) goTo(event.shiftKey ? -1 : 1);
              if (event.key === 'Escape') changeFilter('', '');
            }}
            aria-label={t('docker.searchLog')}
            placeholder={t('docker.searchLog')}
          />
          <span className="shrink-0 tabular-nums text-muted-foreground">
            {filtering
              ? (visibleLines.length ? hit + 1 : 0) + ' / ' + visibleLines.length
              : t('docker.logLines', { count: logLines.length })}
          </span>
        </div>
        {filtering && (
          <>
            <Button
              size="sm"
              variant="ghost"
              className="size-7 p-0"
              title={t('docker.prevHit')}
              aria-label={t('docker.prevHit')}
              disabled={!visibleLines.length}
              onClick={() => goTo(-1)}
            >
              <ChevronUp className="size-4" />
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className="size-7 p-0"
              title={t('docker.nextHit')}
              aria-label={t('docker.nextHit')}
              disabled={!visibleLines.length}
              onClick={() => goTo(1)}
            >
              <ChevronDown className="size-4" />
            </Button>
          </>
        )}
        <select
          value={level}
          className="h-7 rounded border border-border bg-background px-1.5"
          aria-label={t('docker.logLevel')}
          onChange={(event) => changeFilter(search, event.target.value)}
        >
          <option value="">{t('docker.filterAll')}</option>
          {['ERROR', 'WARN', 'INFO', 'DEBUG', 'TRACE'].map((name) => (
            <option key={name}>{name}</option>
          ))}
        </select>
        <Button
          size="sm"
          variant="ghost"
          aria-pressed={wrap}
          title={t('docker.wrapLog')}
          aria-label={t('docker.wrapLog')}
          className="size-7 p-0 aria-pressed:bg-primary/10 aria-pressed:text-primary"
          onClick={() => setWrap(!wrap)}
        >
          <WrapText className="size-4" />
        </Button>
        {allowStreaming && (
          <Button
            variant="ghost"
            size="sm"
            onClick={isStreaming ? stopLiveStreaming : startLiveStreaming}
            className="h-7 gap-1 px-2 text-xs aria-pressed:text-success"
            aria-pressed={isStreaming}
          >
            {isStreaming ? <Square className="size-3.5" /> : <Radio className="size-3.5" />}
            {t(isStreaming ? 'docker.stopLive' : 'docker.goLive')}
          </Button>
        )}
        <Button
          variant="ghost"
          size="sm"
          onClick={onRefresh}
          disabled={isLoading || isStreaming}
          className="size-7 p-0"
          title={t('files.refresh')}
          aria-label={t('files.refresh')}
        >
          <RotateCcw className={isLoading ? 'size-4 animate-spin' : 'size-4'} />
        </Button>
      </div>
      <div className="relative min-h-0 flex-1">
        <div
          ref={parentRef}
          className="h-full overflow-auto bg-background"
          onScroll={(event) => {
            if (!isStreaming || filtering) return;
            const el = event.currentTarget;
            const away = el.scrollHeight - el.scrollTop - el.clientHeight > 12;
            if (away) hold.current = true;
            else if (hold.current) follow();
          }}
        >
          {!visibleLines.length && (
            <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
              {t(
                filtering ? 'docker.noHit' : isStreaming ? 'docker.waitingForLogs' : 'docker.noLogs'
              )}
            </div>
          )}
          <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
            {virtualizer.getVirtualItems().map((row) => {
              const line = visibleLines[row.index];
              const time = timestamp.exec(line)?.[0];
              const severity = logLevel(line);
              return (
                <div
                  key={row.key}
                  data-index={row.index}
                  ref={wrap ? virtualizer.measureElement : undefined}
                  style={{ transform: 'translateY(' + row.start + 'px)' }}
                  className={cn(
                    'group absolute left-0 top-0 flex w-full items-start gap-1 pr-3 hover:bg-surface',
                    filtering &&
                      row.index === hit &&
                      'bg-primary/15 shadow-[inset_2px_0_var(--color-primary)]'
                  )}
                >
                  <button
                    type="button"
                    className="sticky left-0 grid h-[18px] w-7 shrink-0 place-items-center text-muted-foreground opacity-0 focus-visible:opacity-100 group-hover:opacity-100 hover:text-primary"
                    title={t('docker.copyLog')}
                    aria-label={t('docker.copyLog')}
                    onClick={() => copyLine(line)}
                  >
                    <Copy className="size-3" />
                  </button>
                  <span
                    className={cn(
                      'min-h-[18px] font-mono text-xs leading-[18px]',
                      wrap
                        ? 'min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]'
                        : 'whitespace-pre',
                      severity === 'WARN' && 'text-warning',
                      severity === 'ERROR' && 'text-destructive'
                    )}
                  >
                    {time && <span className="text-muted-foreground">{time}</span>}
                    {time ? line.slice(time.length) : line}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
        {isStreaming && unread > 0 && (
          <Button
            size="sm"
            className="absolute bottom-3 right-5 gap-2 text-xs shadow-lg"
            title={t('docker.followLog')}
            onClick={follow}
          >
            {t('docker.newLogs', { count: unread })}
            <ArrowDown className="size-3.5" />
          </Button>
        )}
      </div>
    </div>
  );
};
