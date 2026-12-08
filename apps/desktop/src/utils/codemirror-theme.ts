import type { Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { tags } from '@lezer/highlight';
import type { ResolvedTheme, UiToken } from '../themes/model';
import { DEFAULT_EDITOR_FONT_FAMILY, DEFAULT_EDITOR_FONT_SIZE } from './appearance';

export interface CodeMirrorAppearance {
  editorFontFamily?: string;
  editorFontSize?: number;
}

const color = (token: UiToken, alpha = 1) => `hsl(var(--${token}) / ${alpha})`;

const rules = {
  '&': { backgroundColor: color('editor-background'), color: color('foreground') },
  '.cm-content': { caretColor: color('foreground') },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: color('foreground') },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection':
    {
      backgroundColor: color('primary', 0.22),
    },
  '.cm-panels': { backgroundColor: color('surface'), color: color('muted-foreground') },
  '.cm-panels.cm-panels-top': { borderBottom: `1px solid ${color('border')}` },
  '.cm-panels.cm-panels-bottom': { borderTop: `1px solid ${color('border')}` },
  '.cm-searchMatch': {
    backgroundColor: color('warning', 0.3),
    outline: `1px solid ${color('warning')}`,
  },
  '.cm-searchMatch.cm-searchMatch-selected': { backgroundColor: color('warning', 0.55) },
  '.cm-activeLine': { backgroundColor: color('foreground', 0.04) },
  '.cm-selectionMatch': { backgroundColor: color('primary', 0.15) },
  '&.cm-focused .cm-matchingBracket, &.cm-focused .cm-nonmatchingBracket': {
    backgroundColor: color('info', 0.17),
    outline: `1px solid ${color('info', 0.4)}`,
  },
  '.cm-gutters': {
    backgroundColor: color('surface'),
    color: color('muted-foreground'),
    borderRight: `1px solid ${color('border')}`,
  },
  '.cm-activeLineGutter': { backgroundColor: color('muted'), color: color('foreground') },
  '.cm-foldPlaceholder': {
    backgroundColor: 'transparent',
    border: 'none',
    color: color('muted-foreground'),
  },
  '.cm-tooltip': {
    border: `1px solid ${color('border')}`,
    backgroundColor: color('popover'),
    color: color('popover-foreground'),
  },
  '.cm-tooltip .cm-tooltip-arrow:before, .cm-tooltip .cm-tooltip-arrow:after': {
    borderTopColor: color('popover'),
    borderBottomColor: color('popover'),
  },
  '.cm-tooltip-autocomplete > ul > li[aria-selected]': {
    backgroundColor: color('primary'),
    color: color('primary-foreground'),
  },
};

const editorThemes = {
  light: EditorView.theme(rules),
  dark: EditorView.theme(rules, { dark: true }),
};

const highlighting = syntaxHighlighting(
  HighlightStyle.define([
    { tag: tags.keyword, color: color('syntax-keyword') },
    {
      tag: [tags.string, tags.processingInstruction, tags.inserted],
      color: color('syntax-string'),
    },
    {
      tag: [tags.color, tags.number, tags.atom, tags.bool, tags.constant(tags.name)],
      color: color('syntax-number'),
    },
    {
      tag: [tags.function(tags.variableName), tags.labelName, tags.typeName, tags.className],
      color: color('syntax-function'),
    },
    { tag: [tags.propertyName, tags.deleted, tags.macroName], color: color('syntax-property') },
    {
      tag: [tags.operator, tags.operatorKeyword, tags.url, tags.escape, tags.regexp],
      color: color('syntax-operator'),
    },
    { tag: [tags.meta, tags.comment], color: color('syntax-comment'), fontStyle: 'italic' },
    { tag: tags.link, color: color('syntax-operator'), textDecoration: 'underline' },
    { tag: [tags.strong, tags.heading], fontWeight: 'bold' },
    { tag: tags.emphasis, fontStyle: 'italic' },
    { tag: tags.strikethrough, textDecoration: 'line-through' },
    { tag: tags.invalid, color: color('destructive') },
  ])
);

export function getCodeMirrorTheme(
  theme: ResolvedTheme,
  appearance?: CodeMirrorAppearance
): Extension[] {
  return [
    editorThemes[theme],
    highlighting,
    EditorView.theme({
      '&': { fontSize: `${appearance?.editorFontSize ?? DEFAULT_EDITOR_FONT_SIZE}px` },
      '.cm-scroller': { fontFamily: appearance?.editorFontFamily || DEFAULT_EDITOR_FONT_FAMILY },
    }),
  ];
}
