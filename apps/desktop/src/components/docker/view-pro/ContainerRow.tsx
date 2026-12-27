import React from 'react';
import type { DockerContainerExtended } from '@ownshell/core';
import { Activity, Play, RotateCcw, Square, Trash2 } from 'lucide-react';
import { Button } from '@ownshell/ui';
import { useTranslation } from 'react-i18next';

import { formatName } from '../utils';

interface ContainerRowProps {
  container: DockerContainerExtended;
  compact?: boolean;
  onSelect: () => void;
  onStart: () => void;
  onStop: () => void;
  onRestart: () => void;
  onRemove: () => void;
  isMutating: boolean;
}

export const ContainerRow = React.memo<ContainerRowProps>(function ContainerRow({
  container,
  compact = false,
  onSelect,
  onStart,
  onStop,
  onRestart,
  onRemove,
  isMutating,
}) {
  const { t } = useTranslation();
  const isRunning = container.state === 'running';

  const name = formatName(container.names);
  return (
    <div className="@container flex items-center gap-3 border-b border-border/60 px-3 py-1.5 hover:bg-surface focus-within:bg-surface group">
      <button
        type="button"
        className="grid min-w-0 flex-1 items-center gap-x-3 gap-y-0.5 text-left @xl:grid-cols-[1.4fr_1fr]"
        onClick={onSelect}
      >
        <span className="flex min-w-0 items-baseline gap-2">
          {container.composeService && (
            <span className="max-w-[45%] truncate text-sm font-medium">
              {container.composeService}
            </span>
          )}
          <span
            title={name}
            className={
              container.composeService || compact
                ? 'truncate text-xs text-muted-foreground'
                : 'truncate text-sm font-medium'
            }
          >
            {name}
          </span>
        </span>
        <span className="truncate font-mono text-xs text-muted-foreground" title={container.image}>
          {container.image}
        </span>
      </button>
      <div className="flex shrink-0 items-center gap-3">
        <span
          className={`px-1.5 py-0.5 text-[10px] rounded ${
            isRunning
              ? 'bg-success/10 text-success'
              : container.state === 'paused'
                ? 'bg-warning/10 text-warning'
                : 'bg-secondary text-muted-foreground'
          }`}
        >
          {container.state}
        </span>

        <div className="flex items-center w-[5.5rem] justify-end gap-0.5 opacity-70 group-hover:opacity-100 focus-within:opacity-100 [&>button]:size-7 [&>button]:p-0">
          {!isRunning && (
            <Button
              title={t('docker.start')}
              type="button"
              variant="ghost"
              size="sm"
              onClick={(e) => {
                e.stopPropagation();
                onStart();
              }}
              disabled={isMutating}
              className="!p-1"
            >
              <Play className="w-3.5 h-3.5 text-success" />
            </Button>
          )}
          {isRunning && (
            <>
              <Button
                title={t('docker.stop')}
                type="button"
                variant="ghost"
                size="sm"
                onClick={(e) => {
                  e.stopPropagation();
                  onStop();
                }}
                disabled={isMutating}
                className="!p-1"
              >
                <Square className="w-3.5 h-3.5 text-destructive" />
              </Button>
              <Button
                title={t('docker.restart')}
                type="button"
                variant="ghost"
                size="sm"
                onClick={(e) => {
                  e.stopPropagation();
                  onRestart();
                }}
                disabled={isMutating}
                className="!p-1"
              >
                <RotateCcw className="w-3.5 h-3.5 text-warning" />
              </Button>
            </>
          )}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={(e) => {
              e.stopPropagation();
              onSelect();
            }}
            className="!p-1"
            title={t('docker.viewDetails', 'View details')}
          >
            <Activity className="w-3.5 h-3.5 text-primary" />
          </Button>
          {!isRunning && (
            <Button
              title={t('docker.removeContainer')}
              type="button"
              variant="ghost"
              size="sm"
              onClick={(e) => {
                e.stopPropagation();
                onRemove();
              }}
              disabled={isMutating}
              className="!p-1"
            >
              <Trash2 className="w-3.5 h-3.5 text-destructive" />
            </Button>
          )}
        </div>
      </div>
    </div>
  );
});
