import { z } from 'zod';

export const themeVariants = ['light', 'dark'] as const;
export type ResolvedTheme = (typeof themeVariants)[number];

export const uiTokens = [
  'background',
  'foreground',
  'surface',
  'surface-foreground',
  'card',
  'card-foreground',
  'popover',
  'popover-foreground',
  'primary',
  'primary-foreground',
  'secondary',
  'secondary-foreground',
  'muted',
  'muted-foreground',
  'accent',
  'accent-foreground',
  'destructive',
  'destructive-foreground',
  'success',
  'success-foreground',
  'warning',
  'warning-foreground',
  'info',
  'info-foreground',
  'border',
  'input',
  'ring',
  'sidebar',
  'sidebar-foreground',
  'sidebar-muted',
  'sidebar-accent',
  'sidebar-border',
  'shell-rail',
  'shell-rail-foreground',
  'shell-rail-muted',
  'shell-rail-hover',
  'shell-rail-active',
  'shell-rail-active-foreground',
  'shell-rail-border',
  'shell-panel',
  'shell-panel-foreground',
  'shell-panel-muted',
  'shell-panel-hover',
  'shell-panel-active',
  'shell-panel-border',
  'shell-control',
  'shell-control-foreground',
  'shell-control-hover',
  'shell-control-active',
  'shell-control-active-foreground',
  'shell-control-border',
  'shell-focus-soft',
  'chart-1',
  'chart-2',
  'chart-3',
  'chart-4',
  'chart-5',
  'editor-background',
  'syntax-keyword',
  'syntax-string',
  'syntax-number',
  'syntax-function',
  'syntax-property',
  'syntax-operator',
  'syntax-comment',
] as const;

export const ansiColors = [
  'black',
  'red',
  'green',
  'yellow',
  'blue',
  'magenta',
  'cyan',
  'white',
  'brightBlack',
  'brightRed',
  'brightGreen',
  'brightYellow',
  'brightBlue',
  'brightMagenta',
  'brightCyan',
  'brightWhite',
] as const;
export const terminalTokens = [
  'background',
  'foreground',
  'cursor',
  'cursorAccent',
  'selectionBackground',
  ...ansiColors,
] as const;

export const MAX_THEME_BYTES = 32 * 1024;
export const MAX_THEME_NAME = 80;
export const hexColor = z.string().length(7).regex(/^#[0-9a-f]{6}$/i);

function colors<Key extends string>(keys: readonly Key[]) {
  const shape = Object.fromEntries(keys.map((key) => [key, hexColor])) as Record<
    Key,
    typeof hexColor
  >;
  return z.object(shape).strict();
}

const variantSchema = z.object({ ui: colors(uiTokens), terminal: colors(terminalTokens) }).strict();
export const variantsSchema = z.object({ light: variantSchema, dark: variantSchema }).strict();

export const themeSchema = z
  .object({
    id: z
      .string()
      .min(1)
      .max(80)
      .regex(/^[a-z0-9][a-z0-9-]*$/),
    name: z.string().trim().min(1).max(MAX_THEME_NAME),
    author: z.string().trim().min(1).max(120).optional(),
    license: z.string().trim().min(1).max(80).optional(),
    sourceUrl: z.string().max(512).url().startsWith('https://').optional(),
    variants: variantsSchema,
  })
  .strict();

export type ThemeVariant = z.infer<typeof variantSchema>;
export type Theme = z.infer<typeof themeSchema>;
export type UiToken = (typeof uiTokens)[number];
export type TerminalToken = (typeof terminalTokens)[number];

export function parseThemeFile(text: string): Theme {
  if (new TextEncoder().encode(text).byteLength > MAX_THEME_BYTES) {
    throw new Error('Theme file exceeds size limit');
  }
  return themeSchema.parse(JSON.parse(text));
}
