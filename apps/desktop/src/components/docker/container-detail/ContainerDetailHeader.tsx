import React from 'react';
import type { DockerContainerExtended } from '@ownshell/core';
import { Play, RotateCcw, Square, X } from 'lucide-react';
import { Button, StatusDot } from '@ownshell/ui';
import { useTranslation } from 'react-i18next';

import { formatName } from '../utils';

interface ContainerDetailHeaderProps {
  container: DockerContainerExtended;
  isRunning: boolean;
  onClose: () => void;
  onStart?: () => void;
  onStop?: () => void;
  onRestart?: () => void;
}

export const ContainerDetailHeader: React.FC<ContainerDetailHeaderProps> = ({
  container,
  isRunning,
  onClose,
  onStart,
  onStop,
  onRestart,
}) => {
  const { t } = useTranslation();

  return (
    <div className="flex items-center justify-between shrink-0 gap-2 px-3 py-2 bg-surface border-b border-border">
      <div className="flex min-w-0 items-center gap-2">
        <StatusDot variant={isRunning ? 'success' : 'error'} size="lg" title={container.state} />
        <div className="min-w-0">
          <h2
            title={formatName(container.names)}
            className="truncate text-sm font-semibold text-foreground"
          >
            {formatName(container.names)}
          </h2>
          <p title={container.image} className="truncate text-xs text-muted-foreground font-mono">
            {container.image}
          </p>
        </div>
        <span
          className={`px-2 py-0.5 text-xs rounded ${
            isRunning ? 'bg-success/20 text-success' : 'bg-destructive/20 text-destructive'
          }`}
        >
          {container.state}
        </span>
      </div>

      <div className="flex shrink-0 items-center gap-1 [&>button]:size-7 [&>button]:p-0">
        {!isRunning && onStart && (
          <Button variant="ghost" size="sm" onClick={onStart} title={t('docker.start')}>
            <Play className="w-4 h-4 text-success" />
          </Button>
        )}
        {isRunning && onStop && (
          <Button variant="ghost" size="sm" onClick={onStop} title={t('docker.stop')}>
            <Square className="w-4 h-4 text-destructive" />
          </Button>
        )}
        {isRunning && onRestart && (
          <Button variant="ghost" size="sm" onClick={onRestart} title={t('docker.restart')}>
            <RotateCcw className="w-4 h-4 text-warning" />
          </Button>
        )}
        <Button
          variant="ghost"
          size="sm"
          onClick={onClose}
          aria-label={t('common.close')}
          title={t('common.close')}
        >
          <X className="w-4 h-4" />
        </Button>
      </div>
    </div>
  );
};
