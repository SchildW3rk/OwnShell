import React, { useState, useCallback, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '@ownshell/ui';
import { SFTPPaneFileTable } from '../pane/SFTPPaneFileTable';
import { SFTPPaneHeader } from '../pane/SFTPPaneHeader';
import type { SelectionProps } from '../pane/types';
import toast from 'react-hot-toast';
import { type LocalFileEntry } from './utils';

/**
 * Local Filesystem Pane
 */
export const LocalPane: React.FC<
  {
    onFileDragStart: (file: LocalFileEntry, path: string) => void;
    onDirectoryDragStart: (path: string) => void;
    isDropTarget: boolean;
    onDrop: (remotePath: string) => void;
    currentPath: string;
    onPathChange: (path: string) => void;
    refreshToken?: number;
  } & SelectionProps
> = ({
  onFileDragStart,
  onDirectoryDragStart,
  isDropTarget,
  onDrop,
  currentPath,
  onPathChange,
  refreshToken,
  selectedFiles,
  onSelectionChange,
}) => {
  const { t } = useTranslation();
  const [files, setFiles] = useState<LocalFileEntry[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);

  const [reload, setReload] = useState(0);
  useEffect(() => {
    let active = true;
    const loadDirectory = async () => {
      setIsLoading(true);
      setError(null);
      try {
        const result = await window.electronAPI.sftpStandalone.listLocalDirectory(currentPath);
        if (!active) return;
        if (!result.success || !result.files) throw new Error(result.error?.message);
        setFiles(
          result.files.map((file) => ({
            name: file.name,
            path: file.path,
            type: file.isDirectory ? 'directory' : 'file',
            size: file.size || 0,
            modifiedAt: new Date(file.modifiedAt || 0),
          }))
        );
      } catch (error) {
        if (active) setError((error instanceof Error && error.message) || t('files.failedToLoad'));
      } finally {
        if (active) setIsLoading(false);
      }
    };
    void loadDirectory();
    return () => {
      active = false;
    };
  }, [currentPath, reload, refreshToken, t]);

  const chooseTransferFolder = async () => {
    try {
      const result = await window.electronAPI.sftpStandalone.showOpenDialog({
        transferFolder: true,
      });
      if (!result.success) throw new Error(result.error?.message);
      if (!result.canceled && result.filePaths?.[0]) onPathChange(result.filePaths[0]);
    } catch {
      toast.error(t('transfers.chooseLocalFolderFailed'));
    }
  };

  const navigateUp = useCallback(() => {
    const parts = currentPath.split('/').filter(Boolean);
    if (parts.length > 0) {
      parts.pop();
      onPathChange('/' + parts.join('/') || '/');
    }
  }, [currentPath, onPathChange]);

  const navigateInto = useCallback(
    (dirName: string) => {
      const newPath = currentPath.endsWith('/')
        ? `${currentPath}${dirName}`
        : `${currentPath}/${dirName}`;
      onPathChange(newPath);
    },
    [currentPath, onPathChange]
  );

  const handleDoubleClick = useCallback(
    (file: LocalFileEntry) => {
      if (file.type === 'directory') {
        navigateInto(file.name);
      }
    },
    [navigateInto]
  );

  const handleDragStart = useCallback(
    (e: React.DragEvent, file: LocalFileEntry) => {
      e.dataTransfer.setData(
        'application/json',
        JSON.stringify({
          type: 'local',
          file,
          sourcePath: currentPath,
        })
      );
      e.dataTransfer.effectAllowed = 'copy';
      if (file.type === 'directory') {
        onDirectoryDragStart(file.path);
      } else {
        onFileDragStart(file, currentPath);
      }
    },
    [currentPath, onFileDragStart, onDirectoryDragStart]
  );

  const handleDragOver = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      if (isDropTarget) {
        e.dataTransfer.dropEffect = 'copy';
        setIsDragOver(true);
      }
    },
    [isDropTarget]
  );

  const handleDragLeave = useCallback(() => {
    setIsDragOver(false);
  }, []);

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      setIsDragOver(false);
      if (!isDropTarget) return;

      try {
        const data = JSON.parse(e.dataTransfer.getData('application/json'));
        if (data.type === 'remote') {
          onDrop(data.file.path);
        }
      } catch (err) {
        console.error('Drop parse error:', err);
      }
    },
    [isDropTarget, onDrop]
  );

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents lint/a11y/noStaticElementInteractions: drag-drop zone for local files
    <div
      className={cn(
        'flex flex-col h-full bg-background',
        isDragOver && 'ring-2 ring-primary ring-inset'
      )}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <SFTPPaneHeader
        local
        currentPath={currentPath}
        isLoading={isLoading}
        onChooseFolder={chooseTransferFolder}
        onNavigateUp={navigateUp}
        onNavigateToPath={onPathChange}
        onRefresh={() => setReload((value) => value + 1)}
      />
      <div className="min-h-0 flex-1 overflow-auto">
        <SFTPPaneFileTable
          files={files}
          currentPath={currentPath}
          compact
          dualPaneMode
          isLoading={isLoading}
          isInitialized={!isLoading}
          error={error ?? undefined}
          onRetry={() => setReload((value) => value + 1)}
          onNavigateUp={navigateUp}
          onFileDoubleClick={handleDoubleClick}
          onDragStart={handleDragStart}
          selectedFiles={selectedFiles}
          onSelectionChange={onSelectionChange}
        />
      </div>
    </div>
  );
};
