import React from 'react';
import type { SFTPFileEntry } from '@ownshell/core';
import { Button, ConfirmDialog, FormInput, Modal } from '@ownshell/ui';
import { useTranslation } from 'react-i18next';

import { displayRemotePath } from './utils';
import type { SFTPRenameDialogState } from './types';

interface NamePromptProps {
  title: string;
  action: string;
  value: string;
  isPending: boolean;
  onClose: () => void;
  onNameChange: (value: string) => void;
  onSubmit: () => void;
}

function NamePrompt({
  title,
  action,
  value,
  isPending,
  onClose,
  onNameChange,
  onSubmit,
}: NamePromptProps) {
  const { t } = useTranslation();
  const formId = React.useId();
  return (
    <Modal
      isOpen
      title={title}
      size="sm"
      closeOnBackdrop={false}
      showCloseButton={!isPending}
      onClose={() => {
        if (!isPending) onClose();
      }}
      footer={
        <>
          <Button size="sm" variant="secondary" disabled={isPending} onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button
            size="sm"
            type="submit"
            form={formId}
            isLoading={isPending}
            disabled={!value.trim()}
          >
            {action}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        onSubmit={(event) => {
          event.preventDefault();
          if (!isPending && value.trim()) onSubmit();
        }}
      >
        <FormInput
          type="text"
          aria-label={t('files.name')}
          autoFocus
          value={value}
          onChange={(event) => onNameChange(event.target.value)}
          disabled={isPending}
        />
      </form>
    </Modal>
  );
}

interface RenameDialogProps {
  renameDialog: SFTPRenameDialogState | null;
  isPending: boolean;
  onClose: () => void;
  onNameChange: (newName: string) => void;
  onSave: () => void;
}

export const RenameDialog: React.FC<RenameDialogProps> = ({
  renameDialog,
  isPending,
  onClose,
  onNameChange,
  onSave,
}) => {
  const { t } = useTranslation();
  if (!renameDialog) return null;

  return (
    <NamePrompt
      title={t('files.rename')}
      action={t('common.save')}
      value={renameDialog.newName}
      isPending={isPending}
      onClose={onClose}
      onNameChange={onNameChange}
      onSubmit={onSave}
    />
  );
};

interface MkdirDialogProps {
  isOpen: boolean;
  mkdirName: string;
  isPending: boolean;
  onClose: () => void;
  onNameChange: (name: string) => void;
  onCreate: () => void;
}

export const MkdirDialog: React.FC<MkdirDialogProps> = ({
  isOpen,
  mkdirName,
  isPending,
  onClose,
  onNameChange,
  onCreate,
}) => {
  const { t } = useTranslation();
  if (!isOpen) return null;

  return (
    <NamePrompt
      title={t('files.newFolder')}
      action={t('files.create')}
      value={mkdirName}
      isPending={isPending}
      onClose={onClose}
      onNameChange={onNameChange}
      onSubmit={onCreate}
    />
  );
};

interface CreateFileDialogProps {
  isOpen: boolean;
  fileName: string;
  isPending: boolean;
  onClose: () => void;
  onNameChange: (name: string) => void;
  onCreate: () => void;
}

export const CreateFileDialog: React.FC<CreateFileDialogProps> = ({
  isOpen,
  fileName,
  isPending,
  onClose,
  onNameChange,
  onCreate,
}) => {
  const { t } = useTranslation();
  if (!isOpen) return null;

  return (
    <NamePrompt
      title={t('files.newFile')}
      action={t('files.create')}
      value={fileName}
      isPending={isPending}
      onClose={onClose}
      onNameChange={onNameChange}
      onSubmit={onCreate}
    />
  );
};

interface DeleteDialogProps {
  host: string;
  file: SFTPFileEntry | null;
  isPending: boolean;
  onClose: () => void;
  onDelete: () => void;
}

export const DeleteDialog: React.FC<DeleteDialogProps> = ({
  host,
  file,
  isPending,
  onClose,
  onDelete,
}) => {
  const { t } = useTranslation();
  if (!file) return null;

  return (
    <ConfirmDialog
      isOpen
      variant="danger"
      title={t('files.deleteTitle', {
        type: file.type === 'directory' ? t('files.deleteFolder') : t('files.deleteFile'),
      })}
      message={t('files.deletePath', { name: file.name, host, path: displayRemotePath(file.path) })}
      isLoading={isPending}
      cancelLabel={t('common.cancel')}
      confirmLabel={t('files.delete')}
      onCancel={onClose}
      onConfirm={onDelete}
    />
  );
};
