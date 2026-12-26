import React, { useState, useCallback, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { SFTPFileEntry } from '@ownshell/core';
import { useSFTPStandaloneFiles, useSFTPStandaloneMutations } from '../../../hooks/sftp';
import { AlertCircle, Loader2, Server } from 'lucide-react';
import { cn } from '@ownshell/ui';
import { SFTPPaneHeader } from '../pane/SFTPPaneHeader';
import type { SelectionProps } from '../pane/types';
import toast from 'react-hot-toast';
import { RemotePaneOverlays } from './RemotePaneOverlays';
import { isTextFile, joinRemotePath } from './utils';
import { SFTPPaneFileTable } from '../pane/SFTPPaneFileTable';

/**
 * Remote SFTP Pane
 */
export const RemotePane: React.FC<
  {
    connectionId: string | null;
    isConnecting: boolean;
    connectionError: string | null;
    onFileDragStart: (file: SFTPFileEntry, path: string) => void;
    onDirectoryDragStart: (path: string, file: SFTPFileEntry) => void;
    isDropTarget: boolean;
    onDrop: (localPath: string, isDirectory: boolean) => void;
    currentPath: string;
    onPathChange: (path: string) => void;
    host: string;
  } & SelectionProps
> = ({
  host,
  connectionId,
  isConnecting,
  connectionError,
  onFileDragStart,
  onDirectoryDragStart,
  isDropTarget,
  onDrop,
  currentPath,
  onPathChange,
  selectedFiles,
  onSelectionChange,
}) => {
  const { t } = useTranslation();
  const filesQuery = useSFTPStandaloneFiles(connectionId, currentPath);
  const mutations = useSFTPStandaloneMutations(connectionId);
  const [isDragOver, setIsDragOver] = useState(false);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    file: SFTPFileEntry;
  } | null>(null);
  const [renameDialog, setRenameDialog] = useState<{ file: SFTPFileEntry; newName: string } | null>(
    null
  );
  const [showMkdirDialog, setShowMkdirDialog] = useState(false);
  const [mkdirName, setMkdirName] = useState(t('files.newFolder'));
  const [showCreateFileDialog, setShowCreateFileDialog] = useState(false);
  const [newFileName, setNewFileName] = useState(t('files.newFileName'));
  const [deleteConfirm, setDeleteConfirm] = useState<SFTPFileEntry | null>(null);
  const [permissionsFile, setPermissionsFile] = useState<SFTPFileEntry | null>(null);
  const [editorFile, setEditorFile] = useState<SFTPFileEntry | null>(null);
  const [editorContent, setEditorContent] = useState<string>('');
  const [editorEncoding, setEditorEncoding] = useState<'utf-8' | 'latin1'>('utf-8');
  const [editorLoadError, setEditorLoadError] = useState<string | null>(null);

  const files = filesQuery.data || [];
  const isLoading = filesQuery.isFetching;
  const error = filesQuery.error?.message;

  // Close context menu on click outside
  useEffect(() => {
    const handleClick = () => setContextMenu(null);
    document.addEventListener('click', handleClick);
    return () => document.removeEventListener('click', handleClick);
  }, []);

  const navigateUp = useCallback(() => {
    if (currentPath === '/' || currentPath === '.') return;
    const parts = currentPath.split('/').filter((p) => p);
    parts.pop();
    const parentPath = currentPath.startsWith('/')
      ? parts.length > 0
        ? '/' + parts.join('/')
        : '/'
      : parts.length > 0
        ? parts.join('/')
        : '.';
    onPathChange(parentPath);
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

  const openFileEditor = useCallback(
    (file: SFTPFileEntry) => {
      const maxSize = 10 * 1024 * 1024;
      if (file.size > maxSize) {
        setEditorLoadError(t('editor.fileTooLarge'));
        setEditorFile(file);
        return;
      }
      setEditorFile(file);
      setEditorContent('');
      setEditorLoadError(null);
      mutations.readFile.mutate(
        { path: file.path, maxSize },
        {
          onSuccess: ({ content, encoding }) => {
            setEditorContent(content);
            setEditorEncoding(encoding);
          },
          onError: (err) => setEditorLoadError(err.message),
        }
      );
    },
    [mutations.readFile, t]
  );

  const handleDoubleClick = useCallback(
    (file: SFTPFileEntry) => {
      if (file.type === 'directory') {
        navigateInto(file.name);
      } else if (isTextFile(file.name)) {
        openFileEditor(file);
      }
    },
    [navigateInto, openFileEditor]
  );

  const handleContextMenu = useCallback((e: React.MouseEvent, file: SFTPFileEntry) => {
    e.preventDefault();
    const menuWidth = 180;
    const menuHeight = 200;
    let x = e.clientX;
    let y = e.clientY;
    if (x + menuWidth > window.innerWidth) x = window.innerWidth - menuWidth - 10;
    if (y + menuHeight > window.innerHeight) y = window.innerHeight - menuHeight - 10;
    setContextMenu({ x, y, file });
  }, []);

  const handleDragStart = useCallback(
    (e: React.DragEvent, file: SFTPFileEntry) => {
      e.dataTransfer.setData(
        'application/json',
        JSON.stringify({
          type: 'remote',
          file,
          sourcePath: currentPath,
        })
      );
      e.dataTransfer.effectAllowed = 'copy';
      if (file.type === 'directory') {
        onDirectoryDragStart(file.path, file);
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
    async (e: React.DragEvent) => {
      e.preventDefault();
      setIsDragOver(false);
      if (!isDropTarget) return;

      try {
        const files = Array.from(e.dataTransfer.files);
        if (files.length) {
          const result = await window.electronAPI.sftpStandalone.grantDroppedFiles(files);
          if (!result.success) throw new Error(result.error?.message);
          result.files?.forEach((file) => onDrop(file.path, file.isDirectory));
          return;
        }
        const data = JSON.parse(e.dataTransfer.getData('application/json'));
        if (data.type === 'local') {
          onDrop(data.file.path, data.file.type === 'directory');
        }
      } catch {
        toast.error(t('transfers.queueFailed'));
      }
    },
    [isDropTarget, onDrop, t]
  );

  const createFile = useCallback(() => {
    const fileName = newFileName.trim();
    if (!fileName) return;

    if (files.some((file) => file.name === fileName)) {
      toast.error(t('files.alreadyExists', { name: fileName }));
      return;
    }

    mutations.writeFile.mutate(
      { path: joinRemotePath(currentPath, fileName), content: '', encoding: 'utf-8' },
      {
        onSuccess: () => {
          setShowCreateFileDialog(false);
          setNewFileName(t('files.newFileName'));
        },
      }
    );
  }, [currentPath, files, mutations.writeFile, newFileName, t]);

  // Connecting state
  if (isConnecting) {
    return (
      <div className="flex items-center justify-center h-full bg-background">
        <div className="text-center">
          <Loader2 className="w-6 h-6 animate-spin text-primary mx-auto mb-2" />
          <p className="text-sm text-muted-foreground">{t('files.establishingConnection')}</p>
        </div>
      </div>
    );
  }

  // Connection error
  if (connectionError) {
    return (
      <div className="flex items-center justify-center h-full bg-background">
        <div className="text-center">
          <AlertCircle className="w-6 h-6 text-destructive mx-auto mb-2" />
          <p className="text-sm text-destructive">{connectionError}</p>
        </div>
      </div>
    );
  }

  // Not connected yet
  if (!connectionId) {
    return (
      <div className="flex items-center justify-center h-full bg-background">
        <div className="text-center">
          <Server className="w-12 h-12 text-muted-foreground mx-auto mb-4" />
          <p className="text-sm text-muted-foreground">{t('files.establishingConnection')}</p>
        </div>
      </div>
    );
  }

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents lint/a11y/noStaticElementInteractions: drag-drop zone for remote files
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
        currentPath={currentPath}
        host={host}
        isLoading={isLoading}
        onNavigateUp={navigateUp}
        onNavigateToPath={onPathChange}
        onRefresh={() => filesQuery.refetch()}
        onOpenCreateFileDialog={() => {
          setNewFileName(t('files.newFileName'));
          setShowCreateFileDialog(true);
        }}
        onOpenMkdirDialog={() => {
          setMkdirName(t('files.newFolder'));
          setShowMkdirDialog(true);
        }}
      />
      <div className="flex-1 min-h-0 overflow-auto">
        <SFTPPaneFileTable
          files={files}
          currentPath={currentPath}
          compact
          dualPaneMode
          isLoading={isLoading}
          isInitialized={filesQuery.isSuccess || filesQuery.isError}
          error={error}
          onRetry={() => filesQuery.refetch()}
          onNavigateUp={navigateUp}
          onFileDoubleClick={handleDoubleClick}
          onContextMenu={handleContextMenu}
          onDragStart={handleDragStart}
          selectedFiles={selectedFiles}
          onSelectionChange={onSelectionChange}
        />
      </div>

      <RemotePaneOverlays
        host={host}
        contextMenu={contextMenu}
        setContextMenu={setContextMenu}
        openFileEditor={openFileEditor}
        renameDialog={renameDialog}
        setRenameDialog={setRenameDialog}
        showMkdirDialog={showMkdirDialog}
        setShowMkdirDialog={setShowMkdirDialog}
        mkdirName={mkdirName}
        setMkdirName={setMkdirName}
        showCreateFileDialog={showCreateFileDialog}
        setShowCreateFileDialog={setShowCreateFileDialog}
        newFileName={newFileName}
        setNewFileName={setNewFileName}
        onCreateFile={createFile}
        deleteConfirm={deleteConfirm}
        setDeleteConfirm={setDeleteConfirm}
        permissionsFile={permissionsFile}
        setPermissionsFile={setPermissionsFile}
        editorFile={editorFile}
        setEditorFile={setEditorFile}
        editorContent={editorContent}
        editorEncoding={editorEncoding}
        setEditorContent={setEditorContent}
        editorLoadError={editorLoadError}
        setEditorLoadError={setEditorLoadError}
        currentPath={currentPath}
        mutations={mutations}
      />
    </div>
  );
};
