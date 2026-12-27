import type { TFunction } from 'i18next';
import React from 'react';
import type { RedisDataType } from '@ownshell/core';
import { BarChart3, Hash, Key, Layers, List } from 'lucide-react';

export const TYPE_ICONS: Record<RedisDataType, React.ReactNode> = {
  string: <Key className="w-4 h-4 text-success" />,
  hash: <Hash className="w-4 h-4 text-primary" />,
  list: <List className="w-4 h-4 text-purple-400" />,
  set: <Layers className="w-4 h-4 text-accent" />,
  zset: <BarChart3 className="w-4 h-4 text-accent" />,
  stream: <Key className="w-4 h-4 text-cyan-400" />,
  none: <Key className="w-4 h-4 text-muted-foreground" />,
};

export const TYPE_LABELS: Record<RedisDataType, string> = {
  string: 'String',
  hash: 'Hash',
  list: 'List',
  set: 'Set',
  zset: 'Sorted Set',
  stream: 'Stream',
  none: 'None',
};

export function formatTTL(ttl: number, t: TFunction, language: string) {
  if (ttl === -1) return t('db.redisNoExpiry');
  if (ttl < 0) return t('db.redisExpired');
  const units = [
    ['day', 86400],
    ['hour', 3600],
    ['minute', 60],
    ['second', 1],
  ] as const;
  const parts: string[] = [];
  for (const [unit, seconds] of units) {
    const value = Math.floor(ttl / seconds);
    if (value || (unit === 'second' && !parts.length)) {
      parts.push(
        new Intl.NumberFormat(language, { style: 'unit', unit, unitDisplay: 'short' }).format(value)
      );
      if (parts.length === 2) break;
    }
    ttl %= seconds;
  }
  return t('db.redisExpires', { time: parts.join(' ') });
}
