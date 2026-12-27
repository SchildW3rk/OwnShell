import { useConfirmation } from '../../hooks/useConfirmation';
import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import toast from 'react-hot-toast';
import { Loader2, NotebookPen } from 'lucide-react';
import { EditorView, basicSetup } from 'codemirror';
import { Compartment, EditorState } from '@codemirror/state';
import { markdown } from '@codemirror/lang-markdown';
import { Button } from '@ownshell/ui';

import { useAppearanceStore } from '../../stores/useAppearanceStore';
import { useThemeStore } from '../../stores/useThemeStore';
import { getCodeMirrorTheme } from '../../utils/codemirror-theme';
import { useNoteStore, type NoteTarget } from './useNoteStore';

/** Renders the note dialog for the note chosen in useNoteStore (mounted only while unlocked). */
export const NoteDialogHost: React.FC = () => {
  const target = useNoteStore((state) => state.target);
  const close = useNoteStore((state) => state.close);
  // Leaving the main screen (lock) must drop the open note.
  useEffect(() => () => useNoteStore.getState().close(), []);
  if (!target) return null;
  return <NoteDialog key={`${target.kind}:${target.id}`} target={target} onClose={close} />;
};

const NoteDialog: React.FC<{ target: NoteTarget; onClose: () => void }> = ({ target, onClose }) => {
  const { ask, confirmation } = useConfirmation();
  const { t } = useTranslation();
  const panel = useRef<HTMLDivElement>(null);
  const editorRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const savedRef = useRef('');
  const [loaded, setLoaded] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const resolvedTheme = useThemeStore((state) => state.getResolvedTheme());
  const editorFontFamily = useAppearanceStore((state) => state.editorFontFamily);
  const editorFontSize = useAppearanceStore((state) => state.editorFontSize);

  useEffect(() => {
    let active = true;
    window.electronAPI.notes.get(target.kind, target.id).then(
      (note) => {
        if (!active) return;
        savedRef.current = note?.markdown ?? '';
        setLoaded(savedRef.current);
      },
      () => {
        if (!active) return;
        toast.error(t('notes.loadFailed'));
        onClose();
      }
    );
    return () => {
      active = false;
    };
  }, [target.kind, target.id, onClose, t]);

  const save = async () => {
    const view = viewRef.current;
    if (!view || saving) return;
    const text = view.state.doc.toString();
    setSaving(true);
    try {
      await window.electronAPI.notes.save(target.kind, target.id, text);
      savedRef.current = text;
      setDirty(view.state.doc.toString() !== text);
      toast.success(t('notes.saved'));
    } catch {
      toast.error(t('notes.saveFailed'));
    } finally {
      setSaving(false);
    }
  };
  const saveRef = useRef(save);
  saveRef.current = save;

  const requestClose = async () => {
    if (dirty && !(await ask(t('notes.discardChanges'), t('common.discardChanges')))) return;
    onClose();
  };
  const requestCloseRef = useRef(requestClose);
  requestCloseRef.current = requestClose;

  // Theme/font changes reconfigure the live editor; rebuilding it would drop unsaved text.
  const [appearance] = useState(() => new Compartment());
  const appearanceExtension = () =>
    getCodeMirrorTheme(resolvedTheme, { editorFontFamily, editorFontSize });
  const appearanceRef = useRef(appearanceExtension);
  appearanceRef.current = appearanceExtension;

  useEffect(() => {
    if (loaded === null || !editorRef.current) return;
    const view = new EditorView({
      state: EditorState.create({
        doc: loaded,
        extensions: [
          basicSetup,
          markdown(),
          EditorView.lineWrapping,
          appearance.of(appearanceRef.current()),
          EditorView.theme({ '&': { height: '100%' }, '.cm-scroller': { overflow: 'auto' } }),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) setDirty(update.state.doc.toString() !== savedRef.current);
          }),
          EditorView.domEventHandlers({
            keydown: (event) => {
              if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
                event.preventDefault();
                void saveRef.current();
                return true;
              }
              return false;
            },
          }),
        ],
      }),
      parent: editorRef.current,
    });
    viewRef.current = view;
    view.focus();
    // Destroying the view drops the text and its undo history (e.g. on lock).
    return () => {
      view.destroy();
      if (viewRef.current === view) viewRef.current = null;
    };
  }, [loaded, appearance]);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: appearance.reconfigure(
        getCodeMirrorTheme(resolvedTheme, { editorFontFamily, editorFontSize })
      ),
    });
  }, [appearance, resolvedTheme, editorFontFamily, editorFontSize]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        target.docked &&
        (!(event.target instanceof Node) || !panel.current?.contains(event.target))
      )
        return;
      if (event.key === 'Escape') {
        event.preventDefault();
        requestCloseRef.current();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [target.docked]);

  return (
    <div
      className={
        target.docked
          ? 'w-[clamp(18rem,32vw,32rem)] shrink-0 border-l border-border'
          : 'fixed inset-0 z-50 flex items-center justify-center p-6'
      }
    >
      {confirmation}
      {!target.docked && (
        <div className="absolute inset-0 bg-black/60" onMouseDown={requestClose} />
      )}
      <div
        ref={panel}
        role={target.docked ? 'complementary' : 'dialog'}
        aria-modal={target.docked ? undefined : true}
        aria-label={t('notes.dialogTitle', { name: target.name })}
        className={
          target.docked
            ? 'flex h-full flex-col overflow-hidden bg-surface'
            : 'shell-dialog relative flex h-[80vh] w-full max-w-4xl flex-col overflow-hidden bg-card'
        }
      >
        <header className="flex items-center gap-3 border-b border-border px-4 py-3">
          <NotebookPen aria-hidden className="h-5 w-5 text-primary" />
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-sm font-semibold text-foreground">
              {t('notes.dialogTitle', { name: target.name })}
            </h2>
            <p className="text-xs text-muted-foreground">{t('notes.encryptedHint')}</p>
          </div>
          {dirty && <span className="text-xs text-warning">{t('notes.unsaved')}</span>}
        </header>
        <div className="min-h-0 flex-1">
          {loaded === null ? (
            <div className="flex h-full items-center justify-center text-muted-foreground">
              <Loader2 className="h-5 w-5 animate-spin" />
            </div>
          ) : (
            <div ref={editorRef} className="h-full" />
          )}
        </div>
        <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-3">
          <span className="text-xs text-muted-foreground">{t('notes.markdownHint')}</span>
          <div className="ml-auto flex gap-2">
            <Button variant="ghost" size="sm" onClick={requestClose}>
              {t('common.close')}
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={() => void save()}
              disabled={!dirty || saving}
            >
              {t('notes.save')}
            </Button>
          </div>
        </footer>
      </div>
    </div>
  );
};
