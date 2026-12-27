/**
 * Redis Key Browser Component
 *
 * Main interface for browsing and managing Redis keys.
 * Supports pattern matching, TTL display, and type filtering.
 */

import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useVirtualizer } from '@tanstack/react-virtual';
import { Button, Input, Select, cn } from '@ownshell/ui';
import {
  Search,
  RefreshCw,
  Clock,
  Key,
  Loader2,
  AlertCircle,
  Server,
  Database,
} from 'lucide-react';
import { TYPE_ICONS, TYPE_LABELS, formatTTL } from './redis-value-viewer/meta';
import { RedisKeyInfo } from '@ownshell/core';
import { RedisValueViewer } from './RedisValueViewer';

/** Type filter for scanKeys API (excludes stream/none which are display-only) */
type RedisScanType = 'string' | 'hash' | 'list' | 'set' | 'zset';

interface RedisKeyBrowserProps {
  connectionId: string;
  readOnly: boolean;
}

const filterTypes: RedisScanType[] = ['string', 'hash', 'list', 'set', 'zset'];

export const RedisKeyBrowser: React.FC<RedisKeyBrowserProps> = ({ connectionId, readOnly }) => {
  const { t, i18n } = useTranslation();
  // State
  const [pattern, setPattern] = useState('*');
  const [typeFilter, setTypeFilter] = useState<RedisScanType | 'all'>('all');
  const [keys, setKeys] = useState<RedisKeyInfo[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Selected key state
  const [selectedKey, setSelectedKey] = useState<string | null>(null);

  // Server stats
  const [serverStats, setServerStats] = useState<{
    keys: number;
    memoryUsed: number;
  } | null>(null);

  const patternRef = useRef(pattern);
  const typeFilterRef = useRef(typeFilter);
  patternRef.current = pattern;
  typeFilterRef.current = typeFilter;
  const submittedPatternRef = useRef('*');
  const submittedTypeRef = useRef<RedisScanType | 'all'>('all');
  const cursorRef = useRef('0');
  const scanGenerationRef = useRef(0);
  const pendingScanRef = useRef<number | null>(null);
  const statsRequestRef = useRef(0);
  const connectionRef = useRef(connectionId);
  connectionRef.current = connectionId;
  const keyListRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: keys.length,
    getScrollElement: () => keyListRef.current,
    estimateSize: () => 57,
    overscan: 20,
  });

  /**
   * Load server stats
   */
  const loadServerStats = useCallback(async () => {
    const request = ++statsRequestRef.current;
    try {
      const result = await window.electronAPI.redis.serverInfo(connectionId);
      if (request !== statsRequestRef.current || connectionId !== connectionRef.current) return;
      if (result.success && result.dbStats) {
        setServerStats({
          keys: result.dbStats.keys,
          memoryUsed: result.dbStats.memoryUsed,
        });
      }
    } catch (err) {
      console.error('Failed to load server stats:', err);
    }
  }, [connectionId]);

  /**
   * Scan keys with pattern
   */
  const scanKeys = useCallback(
    async (reset = false) => {
      if (reset) {
        scanGenerationRef.current++;
        submittedPatternRef.current = patternRef.current;
        submittedTypeRef.current = typeFilterRef.current;
        cursorRef.current = '0';
        setKeys([]);
        setHasMore(false);
        keyListRef.current?.scrollTo({ top: 0 });
      } else if (
        pendingScanRef.current === scanGenerationRef.current ||
        cursorRef.current === '0'
      ) {
        return;
      }
      const generation = scanGenerationRef.current;
      pendingScanRef.current = generation;
      setIsLoading(true);
      setError(null);

      try {
        const scanCursor = cursorRef.current;
        const currentPattern = submittedPatternRef.current;
        const currentTypeFilter = submittedTypeRef.current;

        const apiType = currentTypeFilter === 'all' ? undefined : currentTypeFilter;
        const result = await window.electronAPI.redis.scanKeys({
          connectionId,
          pattern: currentPattern,
          cursor: scanCursor,
          count: 100,
          type: apiType,
        });
        if (generation !== scanGenerationRef.current || connectionId !== connectionRef.current)
          return;

        if (result.success && result.result) {
          if (reset) {
            setKeys(result.result.keys);
          } else {
            setKeys((prev) => [...prev, ...result.result.keys]);
          }
          cursorRef.current = result.result.nextCursor;
          setHasMore(result.result.nextCursor !== '0');
        } else {
          setError(result.error || 'Failed to scan keys');
        }
      } catch (err) {
        if (generation !== scanGenerationRef.current || connectionId !== connectionRef.current)
          return;
        setError(err instanceof Error ? err.message : 'Failed to scan keys');
      } finally {
        if (generation === scanGenerationRef.current) {
          pendingScanRef.current = null;
          setIsLoading(false);
        }
      }
    },
    [connectionId]
  );

  // Scan/loading updates must not rebuild the retained value's collection rows.
  const handleKeyDeleted = useCallback(() => {
    setKeys((prev) => prev.filter((key) => key.key !== selectedKey));
    setSelectedKey((current) => (current === selectedKey ? null : current));
    loadServerStats();
  }, [selectedKey, loadServerStats]);

  const handleKeyRenamed = useCallback(
    (newKey: string) => {
      setKeys((prev) =>
        prev.map((key) => (key.key === selectedKey ? { ...key, key: newKey } : key))
      );
      setSelectedKey((current) => (current === selectedKey ? newKey : current));
    },
    [selectedKey]
  );

  // Load initial data on mount or connection change
  useEffect(() => {
    setSelectedKey(null);
    loadServerStats();
    scanKeys(true);
    return () => {
      scanGenerationRef.current++;
      statsRequestRef.current++;
      pendingScanRef.current = null;
    };
  }, [loadServerStats, scanKeys]);

  // Reset and scan when pattern or filter changes
  const handleSearch = () => {
    scanKeys(true);
  };

  /**
   * Format memory size
   */
  const formatMemory = (bytes: number): string => {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  };

  return (
    <div className="flex h-full">
      {/* Left Panel - Key List */}
      <div className="w-[36%] min-w-[225px] max-w-80 flex-shrink-0 border-r border-border flex flex-col">
        {/* Server Stats Header */}
        {serverStats && (
          <div className="px-3 py-2 bg-surface/50 border-b border-border flex items-center gap-4 text-xs">
            <div className="flex items-center gap-1 text-muted-foreground">
              <Database className="w-3.5 h-3.5" />
              <span>
                {serverStats.keys.toLocaleString()} {t('db.redisKeys')}
              </span>
            </div>
            <div className="flex items-center gap-1 text-muted-foreground">
              <Server className="w-3.5 h-3.5" />
              <span>{formatMemory(serverStats.memoryUsed)}</span>
            </div>
          </div>
        )}

        {/* Search Bar */}
        <div className="p-3 border-b border-border space-y-2">
          <div className="flex gap-2">
            <Input
              value={pattern}
              onChange={(e) => setPattern(e.target.value)}
              placeholder={t('db.redis.patternPlaceholder')}
              className="flex-1 text-sm"
              onKeyDown={(e) => e.key === 'Enter' && handleSearch()}
            />
            <Button
              variant="ghost"
              size="sm"
              aria-label={t('common.search')}
              onClick={handleSearch}
              disabled={isLoading}
            >
              <Search className="w-4 h-4" />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              aria-label={t('common.refresh')}
              onClick={() => {
                loadServerStats();
                scanKeys(true);
              }}
              disabled={isLoading}
            >
              <RefreshCw className={cn('w-4 h-4', isLoading && 'animate-spin')} />
            </Button>
          </div>

          <Select
            aria-label={t('db.redisFilterType')}
            className="h-8 py-1! text-xs!"
            value={typeFilter}
            onChange={(event) => {
              const next = filterTypes.find((item) => item === event.target.value) ?? 'all';
              setTypeFilter(next);
              typeFilterRef.current = next;
              scanKeys(true);
            }}
            options={['all' as const, ...filterTypes].map((value) => ({
              value,
              label:
                t('db.redisFilterType') +
                ' · ' +
                (value === 'all' ? t('common.all') : TYPE_LABELS[value]),
            }))}
          />
        </div>
        {/* Key List */}
        <div ref={keyListRef} className="flex-1 overflow-y-auto">
          {error ? (
            <div className="flex items-center justify-center p-4 text-destructive">
              <AlertCircle className="w-4 h-4 mr-2" />
              {error}
            </div>
          ) : keys.length === 0 && !isLoading && !hasMore ? (
            <div className="flex flex-col items-center justify-center p-8 text-muted-foreground">
              <Key className="w-8 h-8 mb-2 opacity-50" />
              <p className="text-sm">{t('db.redis.noKeys')}</p>
              <p className="text-xs mt-1">{t('db.redis.tryDifferentPattern')}</p>
            </div>
          ) : (
            <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
              {virtualizer.getVirtualItems().map((row) => {
                const keyInfo = keys[row.index];
                return (
                  <button
                    key={row.key}
                    type="button"
                    onClick={() => setSelectedKey(keyInfo.key)}
                    className={cn(
                      'absolute top-0 left-0 w-full px-3 py-2 text-left border-b border-border/50 hover:bg-secondary/50 transition-colors',
                      selectedKey === keyInfo.key && 'bg-secondary/70'
                    )}
                    style={{ height: row.size, transform: `translateY(${row.start}px)` }}
                  >
                    <div className="flex items-center gap-2">
                      {TYPE_ICONS[keyInfo.type]}
                      <span className="flex-1 font-mono text-sm truncate text-foreground">
                        {keyInfo.key}
                      </span>
                    </div>
                    <div className="flex items-center gap-3 mt-1 text-xs text-muted-foreground">
                      <span>{TYPE_LABELS[keyInfo.type]}</span>
                      {keyInfo.ttl !== -1 && (
                        <span className="flex items-center gap-1">
                          <Clock className="w-3 h-3" />
                          {formatTTL(keyInfo.ttl, t, i18n.language)}
                        </span>
                      )}
                      {keyInfo.length !== undefined && <span>{keyInfo.length}</span>}
                    </div>
                  </button>
                );
              })}
            </div>
          )}

          {/* Load More */}
          {hasMore && (
            <div className="p-3">
              <Button
                variant="ghost"
                size="sm"
                className="w-full"
                onClick={() => scanKeys(false)}
                disabled={isLoading}
              >
                {isLoading ? <Loader2 className="w-4 h-4 animate-spin mr-2" /> : null}
                {t('s3.loadMore')}
              </Button>
            </div>
          )}
        </div>
      </div>
      {/* Right Panel - Value Viewer */}
      <div className="flex-1 overflow-hidden">
        {selectedKey ? (
          <RedisValueViewer
            key={`${connectionId}:${selectedKey}`}
            connectionId={connectionId}
            keyName={selectedKey}
            readOnly={readOnly}
            onKeyDeleted={handleKeyDeleted}
            onKeyRenamed={handleKeyRenamed}
          />
        ) : (
          <div className="flex flex-col items-center justify-center h-full text-muted-foreground">
            <Key className="w-12 h-12 mb-3 opacity-30" />
            <p className="text-sm">{t('db.redis.selectKey')}</p>
          </div>
        )}
      </div>
    </div>
  );
};

export default RedisKeyBrowser;
