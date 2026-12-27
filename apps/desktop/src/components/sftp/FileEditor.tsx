/**
 * File Editor Modal (CodeMirror 6)
 *
 * A full-featured code editor modal for editing remote files via SFTP.
 * Supports syntax highlighting for various languages.
 */

import React, { useEffect, useState, useRef, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@ownshell/ui';
import { SFTPFileEntry } from '@ownshell/core';
import { X, Save, Loader2, AlertCircle, FileCode } from 'lucide-react';

// CodeMirror imports
import { EditorView, basicSetup } from 'codemirror';
import { EditorState, Compartment } from '@codemirror/state';
import { getLanguageExtension, hasLanguageSupport } from '../../lib/codemirror-languages';
import { useAppearanceStore } from '../../stores/useAppearanceStore';
import { useThemeStore } from '../../stores/useThemeStore';
import { useConfirmation } from '../../hooks/useConfirmation';
import { displayRemotePath } from './pane/utils';
import { getCodeMirrorTheme } from '../../utils/codemirror-theme';

interface FileEditorProps {
  host: string;
  file: SFTPFileEntry;
  isOpen: boolean;
  onClose: () => void;
  onSave: (content: string) => void;
  initialContent?: string;
  encoding: 'utf-8' | 'latin1';
  isLoading?: boolean;
  isSaving?: boolean;
  loadError?: string | null;
}

function getFileLanguageLabel(filename: string): string | null {
  const ext = filename.split('.').pop()?.toLowerCase() || '';
  const baseName = filename.toLowerCase();

  if (baseName === 'caddyfile') return 'Caddyfile';
  if (!ext || ext === filename.toLowerCase()) return null;
  return hasLanguageSupport(filename) ? ext.toUpperCase() : null;
}

export const FileEditor: React.FC<FileEditorProps> = ({
  host,
  file,
  isOpen,
  onClose,
  onSave,
  initialContent = '',
  encoding,
  isLoading = false,
  isSaving = false,
  loadError = null,
}) => {
  const { ask, confirmation } = useConfirmation();
  const { t } = useTranslation();
  const displayPath = displayRemotePath(file.path);
  const target = host + ' · ' + displayPath;
  const editorRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const themeCompartment = useRef(new Compartment());
  const resolvedTheme = useThemeStore((state) => state.getResolvedTheme());
  const editorFontFamily = useAppearanceStore((state) => state.editorFontFamily);
  const editorFontSize = useAppearanceStore((state) => state.editorFontSize);

  const [isModified, setIsModified] = useState(false);

  // Initialize editor when content is loaded
  useEffect(() => {
    if (!editorRef.current || isLoading || loadError) return;

    // Destroy existing editor
    if (viewRef.current) {
      viewRef.current.destroy();
      viewRef.current = null;
    }

    // Get current theme
    const currentTheme = useThemeStore.getState().getResolvedTheme();
    const initialAppearance = useAppearanceStore.getState();

    const languageExtension = getLanguageExtension(file.name);
    const extensions = [
      basicSetup,
      themeCompartment.current.of(
        getCodeMirrorTheme(currentTheme, {
          editorFontFamily: initialAppearance.editorFontFamily,
          editorFontSize: initialAppearance.editorFontSize,
        })
      ),
      EditorView.updateListener.of((update) => {
        if (update.docChanged) {
          // Compare the persistent document trees without serializing the whole file per key.
          // Shared unchanged branches are skipped; undo or manual restoration still clears dirty.
          setIsModified(!update.state.doc.eq(state.doc));
        }
      }),
      EditorView.theme({
        '&': {
          height: '100%',
        },
      }),
    ];

    if (languageExtension) {
      extensions.push(languageExtension);
    }

    const state = EditorState.create({
      doc: initialContent,
      extensions,
    });

    viewRef.current = new EditorView({
      state,
      parent: editorRef.current,
    });

    // Focus editor
    viewRef.current.focus();

    return () => {
      if (viewRef.current) {
        viewRef.current.destroy();
        viewRef.current = null;
      }
    };
  }, [initialContent, isLoading, loadError, file.name]);

  // Update theme when app theme changes
  useEffect(() => {
    if (viewRef.current) {
      viewRef.current.dispatch({
        effects: themeCompartment.current.reconfigure(
          getCodeMirrorTheme(resolvedTheme, {
            editorFontFamily,
            editorFontSize,
          })
        ),
      });
    }
  }, [resolvedTheme, editorFontFamily, editorFontSize]);

  // Reset modified state when initial content changes
  useEffect(() => {
    setIsModified(false);
  }, [initialContent]);

  const handleSave = useCallback(() => {
    const view = viewRef.current;
    if (view) onSave(view.state.doc.toString());
  }, [onSave]);

  const handleClose = useCallback(async () => {
    if (isModified) {
      const confirmed = await ask(t('editor.unsavedChanges'), t('common.discardChanges'));
      if (!confirmed) return;
    }
    onClose();
  }, [isModified, onClose, t, ask]);

  // Keyboard shortcuts
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      // Cmd/Ctrl + S to save
      if ((e.metaKey || e.ctrlKey) && e.key === 's') {
        e.preventDefault();
        if (!isSaving && !isLoading && !loadError && isModified) {
          handleSave();
        }
      }
      // Escape to close
      if (e.key === 'Escape') {
        handleClose();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, isSaving, isLoading, loadError, isModified, handleSave, handleClose]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 bg-black/70 flex items-center justify-center z-50">
      {confirmation}
      <div
        role="dialog"
        aria-modal="true"
        className="shell-dialog bg-background border border-border rounded-lg shadow-2xl w-[90vw] h-[85vh] max-w-6xl flex flex-col"
      >
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-border bg-surface">
          <div className="flex min-w-0 items-center gap-3 pr-4">
            <FileCode className="size-5 shrink-0 text-primary" />
            <div className="min-w-0">
              <h3 className="flex items-center gap-2 text-sm font-medium">
                <span className="truncate" title={file.name}>
                  {file.name}
                </span>
                {isModified && (
                  <span className="shrink-0 text-xs text-primary">{t('editor.modified')}</span>
                )}
              </h3>
              <p title={target} className="truncate font-mono text-xs text-muted-foreground">
                {target}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="primary"
              size="sm"
              title={t('editor.saveTo', { host }) + ' · ' + displayPath}
              onClick={handleSave}
              disabled={isSaving || !isModified || isLoading || !!loadError}
              className="no-drag"
            >
              {isSaving ? (
                <>
                  <Loader2 className="w-4 h-4 mr-1.5 animate-spin" />
                  {t('editor.saving')}
                </>
              ) : (
                <>
                  <Save className="w-4 h-4 mr-1.5" />
                  {t('editor.save')}
                </>
              )}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              aria-label={t('common.close')}
              onClick={handleClose}
              className="no-drag"
            >
              <X className="w-4 h-4" />
            </Button>
          </div>
        </div>

        {/* Editor Content */}
        <div className="flex-1 overflow-hidden">
          {isLoading ? (
            <div className="flex items-center justify-center h-full">
              <div className="text-center">
                <Loader2 className="w-8 h-8 animate-spin text-primary mx-auto mb-2" />
                <p className="text-sm text-muted-foreground">{t('editor.loading')}</p>
              </div>
            </div>
          ) : loadError ? (
            <div className="flex items-center justify-center h-full">
              <div className="text-center max-w-md">
                <AlertCircle className="w-8 h-8 text-destructive mx-auto mb-2" />
                <p className="text-sm text-destructive mb-2">{t('editor.loadFailed')}</p>
                <p className="text-xs text-muted-foreground">{loadError}</p>
              </div>
            </div>
          ) : (
            <div ref={editorRef} className="h-full w-full" />
          )}
        </div>

        {/* Footer Status Bar */}
        <div className="flex items-center justify-between px-4 py-2 border-t border-border bg-surface text-xs text-muted-foreground">
          <div className="flex items-center gap-4">
            <span>{getFileLanguageLabel(file.name) ?? t('editor.plainText')}</span>
            <span>{encoding === 'latin1' ? 'ISO-8859-1' : 'UTF-8'}</span>
          </div>
          <div className="flex items-center gap-4">
            <span>⌘S · {t('editor.save')}</span>
            <span>Esc · {t('common.close')}</span>
          </div>
        </div>
      </div>
    </div>
  );
};
