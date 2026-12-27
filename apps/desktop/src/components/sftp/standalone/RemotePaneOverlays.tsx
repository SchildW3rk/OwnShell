import type { useSFTPStandaloneMutations } from '../../../hooks/sftp';
import { useTranslation } from 'react-i18next';
import { SFTPFileEntry } from '@ownshell/core';
import { Edit3, FileCode, Shield, Trash2 } from 'lucide-react';
import { FileEditor } from '../FileEditor';
import { PermissionsModal } from '../PermissionsModal';
import { isTextFile } from './utils';
import { joinRemotePath } from '../pane/utils';
import { CreateFileDialog, DeleteDialog, MkdirDialog, RenameDialog } from '../pane/SFTPPaneDialogs';

type Mutations = ReturnType<typeof useSFTPStandaloneMutations>;

interface ContextMenuState {
  x: number;
  y: number;
  file: SFTPFileEntry;
}

interface RenameDialogState {
  file: SFTPFileEntry;
  newName: string;
}

export interface RemotePaneOverlaysProps {
  host: string;
  contextMenu: ContextMenuState | null;
  setContextMenu: (value: ContextMenuState | null) => void;
  openFileEditor: (file: SFTPFileEntry) => void;
  renameDialog: RenameDialogState | null;
  setRenameDialog: (value: RenameDialogState | null) => void;
  showMkdirDialog: boolean;
  setShowMkdirDialog: (value: boolean) => void;
  mkdirName: string;
  setMkdirName: (value: string) => void;
  showCreateFileDialog: boolean;
  setShowCreateFileDialog: (value: boolean) => void;
  newFileName: string;
  setNewFileName: (value: string) => void;
  onCreateFile: () => void;
  deleteConfirm: SFTPFileEntry | null;
  setDeleteConfirm: (value: SFTPFileEntry | null) => void;
  permissionsFile: SFTPFileEntry | null;
  setPermissionsFile: (value: SFTPFileEntry | null) => void;
  editorFile: SFTPFileEntry | null;
  setEditorFile: (value: SFTPFileEntry | null) => void;
  editorContent: string;
  editorEncoding: 'utf-8' | 'latin1';
  setEditorContent: (value: string) => void;
  editorLoadError: string | null;
  setEditorLoadError: (value: string | null) => void;
  currentPath: string;
  mutations: Mutations;
}

export function RemotePaneOverlays({
  host,
  contextMenu,
  setContextMenu,
  openFileEditor,
  renameDialog,
  setRenameDialog,
  showMkdirDialog,
  setShowMkdirDialog,
  mkdirName,
  setMkdirName,
  showCreateFileDialog,
  setShowCreateFileDialog,
  newFileName,
  setNewFileName,
  onCreateFile,
  deleteConfirm,
  setDeleteConfirm,
  permissionsFile,
  setPermissionsFile,
  editorFile,
  setEditorFile,
  editorContent,
  editorEncoding,
  setEditorContent,
  editorLoadError,
  setEditorLoadError,
  currentPath,
  mutations,
}: RemotePaneOverlaysProps) {
  const { t } = useTranslation();

  return (
    <>
      {/* Context Menu */}
      {contextMenu && (
        <div
          className="fixed bg-surface border border-border rounded shadow-lg py-1 z-50"
          style={{ top: contextMenu.y, left: contextMenu.x }}
          role="menu"
        >
          {contextMenu.file.type === 'file' && isTextFile(contextMenu.file.name) && (
            <button
              type="button"
              onClick={() => {
                openFileEditor(contextMenu.file);
                setContextMenu(null);
              }}
              className="w-full px-3 py-1.5 text-sm text-left text-foreground hover:bg-secondary flex items-center gap-2"
            >
              <FileCode className="w-4 h-4" />
              {t('files.edit')}
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setRenameDialog({ file: contextMenu.file, newName: contextMenu.file.name });
              setContextMenu(null);
            }}
            className="w-full px-3 py-1.5 text-sm text-left text-foreground hover:bg-secondary flex items-center gap-2"
          >
            <Edit3 className="w-4 h-4" />
            {t('files.rename')}
          </button>
          <button
            type="button"
            onClick={() => {
              setPermissionsFile(contextMenu.file);
              setContextMenu(null);
            }}
            className="w-full px-3 py-1.5 text-sm text-left text-foreground hover:bg-secondary flex items-center gap-2"
          >
            <Shield className="w-4 h-4" />
            {t('permissions.editPermissions')}
          </button>
          <div className="border-t border-border my-1" />
          <button
            type="button"
            onClick={() => {
              setDeleteConfirm(contextMenu.file);
              setContextMenu(null);
            }}
            className="w-full px-3 py-1.5 text-sm text-left text-destructive hover:bg-destructive/10 flex items-center gap-2"
          >
            <Trash2 className="w-4 h-4" />
            {t('files.delete')}
          </button>
        </div>
      )}

      <RenameDialog
        renameDialog={renameDialog}
        isPending={mutations.rename.isPending}
        onClose={() => setRenameDialog(null)}
        onNameChange={(newName) => renameDialog && setRenameDialog({ ...renameDialog, newName })}
        onSave={() => {
          if (!renameDialog) return;
          const oldPath = renameDialog.file.path;
          const newPath =
            oldPath.slice(0, oldPath.lastIndexOf('/') + 1) + renameDialog.newName.trim();
          mutations.rename.mutate({ oldPath, newPath }, { onSuccess: () => setRenameDialog(null) });
        }}
      />

      <MkdirDialog
        isOpen={showMkdirDialog}
        mkdirName={mkdirName}
        isPending={mutations.mkdir.isPending}
        onClose={() => setShowMkdirDialog(false)}
        onNameChange={setMkdirName}
        onCreate={() =>
          mutations.mkdir.mutate(joinRemotePath(currentPath, mkdirName.trim()), {
            onSuccess: () => setShowMkdirDialog(false),
          })
        }
      />

      <CreateFileDialog
        isOpen={showCreateFileDialog}
        fileName={newFileName}
        isPending={mutations.writeFile.isPending}
        onClose={() => {
          setShowCreateFileDialog(false);
          setNewFileName(t('files.newFileName'));
        }}
        onNameChange={setNewFileName}
        onCreate={onCreateFile}
      />

      <DeleteDialog
        host={host}
        file={deleteConfirm}
        isPending={mutations.deleteFile.isPending}
        onClose={() => setDeleteConfirm(null)}
        onDelete={() => {
          if (deleteConfirm)
            mutations.deleteFile.mutate(deleteConfirm.path, {
              onSuccess: () => setDeleteConfirm(null),
            });
        }}
      />

      {/* Permissions Modal */}
      {permissionsFile && (
        <PermissionsModal
          file={permissionsFile}
          isOpen={!!permissionsFile}
          onClose={() => setPermissionsFile(null)}
          onSave={(mode) => {
            mutations.chmod.mutate(
              { path: permissionsFile.path, mode },
              { onSuccess: () => setPermissionsFile(null) }
            );
          }}
          isPending={mutations.chmod.isPending}
        />
      )}

      {/* File Editor */}
      {editorFile && (
        <FileEditor
          host={host}
          file={editorFile}
          isOpen={!!editorFile}
          onClose={() => {
            setEditorFile(null);
            setEditorContent('');
            setEditorLoadError(null);
          }}
          onSave={(content) => {
            mutations.writeFile.mutate(
              { path: editorFile.path, content, encoding: editorEncoding },
              {
                onSuccess: () => {
                  setEditorFile(null);
                  setEditorContent('');
                  setEditorLoadError(null);
                },
              }
            );
          }}
          initialContent={editorContent}
          encoding={editorEncoding}
          isLoading={mutations.readFile.isPending}
          isSaving={mutations.writeFile.isPending}
          loadError={editorLoadError}
        />
      )}
    </>
  );
}
