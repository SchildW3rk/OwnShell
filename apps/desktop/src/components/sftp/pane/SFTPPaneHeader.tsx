import {
  ChevronLeft,
  ChevronRight,
  FilePlus2,
  FolderOpen,
  FolderPlus,
  HardDrive,
  Home,
  RefreshCw,
  Server,
  Upload,
} from 'lucide-react';
import { Button, cn } from '@ownshell/ui';
import { useTranslation } from 'react-i18next';

import { displayRemotePath } from './utils';

interface Navigation {
  currentPath: string;
  isLoading: boolean;
  onNavigateToPath: (path: string) => void;
  onNavigateUp: () => void;
  onRefresh: () => void;
}

type SFTPPaneHeaderProps = Navigation &
  (
    | { local: true; onChooseFolder: () => void }
    | {
        local?: false;
        host: string;
        onUpload?: () => void;
        isUploading?: boolean;
        onOpenCreateFileDialog: () => void;
        onOpenMkdirDialog: () => void;
      }
  );

export function SFTPPaneHeader(props: SFTPPaneHeaderProps) {
  const { t } = useTranslation();
  const { currentPath, isLoading, onNavigateToPath, onNavigateUp, onRefresh } = props;
  const parts = currentPath.split('/').filter((part) => part && part !== '.');
  const prefix = currentPath.startsWith('/') ? '/' : './';
  const label = props.local ? t('files.localPane') : props.host;
  const iconButton = 'no-drag size-7 shrink-0 p-0';
  return (
    <div className="@container flex h-11 shrink-0 items-center gap-1 border-b border-border bg-surface px-2">
      <div
        className="flex min-w-0 flex-1 items-center gap-1"
        title={label + ' · ' + (props.local ? currentPath : displayRemotePath(currentPath))}
      >
        {props.local ? (
          <HardDrive className="size-4 shrink-0 text-primary" />
        ) : (
          <Server className="size-4 shrink-0 text-primary" />
        )}
        <span className="sr-only">{label}</span>
        <Button
          variant="ghost"
          size="sm"
          onClick={onNavigateUp}
          disabled={isLoading || currentPath === '/' || currentPath === '.'}
          className={iconButton}
          title={t('files.up')}
          aria-label={t('files.up')}
        >
          <ChevronLeft className="size-4" />
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => onNavigateToPath('/')}
          disabled={isLoading}
          className={iconButton}
          title={t('files.root')}
          aria-label={t('files.root')}
        >
          <Home className="size-3.5" />
        </Button>
        {!parts.length && (
          <span className="truncate font-mono text-xs">{currentPath === '.' ? '~' : '/'}</span>
        )}
        {parts.length > 2 && (
          <span className="hidden text-xs text-muted-foreground @sm:inline">…</span>
        )}
        {parts.slice(-2).map((part, i) => {
          const index = Math.max(0, parts.length - 2) + i;
          const path = prefix + parts.slice(0, index + 1).join('/');
          const last = index === parts.length - 1;
          return (
            <div
              key={path}
              className={cn(
                'min-w-0 items-center gap-1',
                last ? 'flex' : 'hidden max-w-[35%] @md:flex'
              )}
            >
              <ChevronRight className="size-3 shrink-0 text-muted-foreground" />
              <button
                type="button"
                className="no-drag truncate text-xs hover:text-primary"
                title={label + ' · ' + path}
                onClick={() => onNavigateToPath(path)}
                disabled={isLoading}
              >
                {part}
              </button>
            </div>
          );
        })}
      </div>
      {props.local && (
        <Button
          variant="ghost"
          size="sm"
          onClick={props.onChooseFolder}
          className="no-drag h-7 shrink-0 gap-1.5 whitespace-nowrap px-1.5 text-xs text-primary"
          title={t('transfers.chooseLocalFolder')}
          aria-label={t('transfers.chooseLocalFolder')}
        >
          <FolderOpen className="size-4" />
          <span className="hidden @xs:inline">{t('files.chooseFolder')}</span>
        </Button>
      )}
      <Button
        variant="ghost"
        size="sm"
        className={iconButton}
        disabled={isLoading}
        onClick={onRefresh}
        title={t('files.refresh')}
        aria-label={t('files.refresh')}
      >
        <RefreshCw className={cn('size-4', isLoading && 'animate-spin')} />
      </Button>
      {!props.local && (
        <>
          {props.onUpload && (
            <Button
              variant="ghost"
              size="sm"
              className={iconButton}
              onClick={props.onUpload}
              disabled={isLoading || props.isUploading}
              title={t('files.upload')}
              aria-label={t('files.upload')}
            >
              <Upload className="size-4" />
            </Button>
          )}
          <Button
            variant="ghost"
            size="sm"
            className={iconButton}
            onClick={props.onOpenCreateFileDialog}
            disabled={isLoading}
            title={t('files.newFile')}
            aria-label={t('files.newFile')}
          >
            <FilePlus2 className="size-4" />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className={iconButton}
            onClick={props.onOpenMkdirDialog}
            disabled={isLoading}
            title={t('files.newFolder')}
            aria-label={t('files.newFolder')}
          >
            <FolderPlus className="size-4" />
          </Button>
        </>
      )}
    </div>
  );
}
