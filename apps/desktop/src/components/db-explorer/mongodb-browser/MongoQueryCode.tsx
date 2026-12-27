import { useLayoutEffect, useRef } from 'react';
import { javascript } from '@codemirror/lang-javascript';
import { Compartment, EditorState, Text } from '@codemirror/state';
import { Decoration, EditorView, lineNumbers } from '@codemirror/view';
import { useAppearanceStore } from '../../../stores/useAppearanceStore';
import { useThemeStore } from '../../../stores/useThemeStore';
import { getCodeMirrorTheme } from '../../../utils/codemirror-theme';

const highlight = new Compartment();
const activeLine = Decoration.line({ class: 'bg-primary/10' });

export function MongoQueryCode({
  code,
  from,
  to,
  onReveal,
}: {
  onReveal: (offset: number) => void;
  code: string;
  from: number;
  to: number;
}) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorView | null>(null);
  const theme = useThemeStore((s) => s.getResolvedTheme());
  const editorFontFamily = useAppearanceStore((s) => s.editorFontFamily);
  const editorFontSize = useAppearanceStore((s) => s.editorFontSize);

  useLayoutEffect(() => {
    if (!host.current) return;
    const view = new EditorView({
      parent: host.current,
      extensions: [
        javascript(),
        lineNumbers(),
        EditorView.lineWrapping,
        EditorState.readOnly.of(true),
        EditorView.editable.of(false),
        EditorView.contentAttributes.of({ 'aria-label': 'mongosh', tabindex: '0' }),
        ...getCodeMirrorTheme(theme, { editorFontFamily, editorFontSize }),
        EditorView.theme({
          '&': { height: '100%' },
          '.cm-scroller': { overflow: 'auto' },
          '.cm-line': { cursor: 'pointer' },
          '.cm-content': { padding: '12px 0' },
        }),
        highlight.of([]),
      ],
    });
    editor.current = view;
    return () => {
      view.destroy();
      editor.current = null;
    };
  }, [theme, editorFontFamily, editorFontSize]);

  useLayoutEffect(() => {
    const view = editor.current;
    if (!view) return;
    const doc = Text.of(code.split('\n'));
    const marks = [];
    if (from >= 0) {
      const start = doc.lineAt(from).number;
      const end = doc.lineAt(to).number;
      for (let i = start; i <= end; i++) marks.push(activeLine.range(doc.line(i).from));
    }
    const effects = [highlight.reconfigure(EditorView.decorations.of(Decoration.set(marks)))];
    if (from >= 0) effects.push(EditorView.scrollIntoView(from, { y: 'nearest' }));
    view.dispatch({
      changes: doc.eq(view.state.doc)
        ? undefined
        : { from: 0, to: view.state.doc.length, insert: doc },
      effects,
    });
  }, [code, from, to, theme, editorFontFamily, editorFontSize]);

  return (
    <div
      ref={host}
      onClick={(event) => {
        const view = editor.current;
        if (
          !view ||
          !window.getSelection()?.isCollapsed ||
          !(event.target instanceof Element) ||
          !event.target.closest('.cm-line')
        )
          return;
        const offset = view.posAtCoords({ x: event.clientX, y: event.clientY });
        if (offset != null) onReveal(offset);
      }}
      className="min-h-0 flex-1 overflow-hidden"
    />
  );
}
