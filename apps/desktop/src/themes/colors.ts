import { uiTokens, type ThemeVariant, type UiToken } from './model';

function rgb(hex: string): [number, number, number] {
  const value = Number.parseInt(hex.slice(1), 16);
  return [value >> 16, (value >> 8) & 255, value & 255];
}

function rgbToHex(channels: number[]): string {
  return `#${channels.map((channel) => Math.round(channel).toString(16).padStart(2, '0')).join('')}`;
}

export function hexToHsl(hex: string): string {
  const [r, g, b] = rgb(hex).map((channel) => channel / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  const lightness = (max + min) / 2;
  const saturation = delta ? delta / (1 - Math.abs(2 * lightness - 1)) : 0;
  let hue = 0;
  if (delta) {
    if (max === r) hue = (g - b) / delta;
    else if (max === g) hue = (b - r) / delta + 2;
    else hue = (r - g) / delta + 4;
  }
  return `${((hue * 60 + 360) % 360).toFixed(4)} ${(saturation * 100).toFixed(4)}% ${(lightness * 100).toFixed(4)}%`;
}

export function hslToHex(hsl: string): string {
  const [hue, saturation, lightness] = hsl.trim().split(/\s+/).map(Number.parseFloat);
  const s = saturation / 100;
  const l = lightness / 100;
  const amplitude = s * Math.min(l, 1 - l);
  return rgbToHex(
    [0, 8, 4].map((offset) => {
      const k = (((offset + hue / 30) % 12) + 12) % 12;
      return 255 * (l - amplitude * Math.max(-1, Math.min(k - 3, 9 - k, 1)));
    })
  );
}

function luminance(hex: string): number {
  const [r, g, b] = rgb(hex).map((component) => {
    const channel = component / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export const MIN_TEXT_CONTRAST = 4.5;

export function contrastRatio(first: string, second: string): number {
  const a = luminance(first) + 0.05;
  const b = luminance(second) + 0.05;
  return Math.max(a, b) / Math.min(a, b);
}

const uiTextPairs = [
  ['foreground', 'background'],
  ['muted-foreground', 'background'],
  ['muted-foreground', 'muted'],
  ['primary-foreground', 'primary'],
  ['surface-foreground', 'surface'],
  ['card-foreground', 'card'],
  ['popover-foreground', 'popover'],
  ['secondary-foreground', 'secondary'],
  ['accent-foreground', 'accent'],
  ['destructive-foreground', 'destructive'],
  ['success-foreground', 'success'],
  ['warning-foreground', 'warning'],
  ['info-foreground', 'info'],
  ['sidebar-foreground', 'sidebar'],
  ['shell-rail-foreground', 'shell-rail'],
  ['shell-rail-active-foreground', 'shell-rail-active'],
  ['shell-panel-foreground', 'shell-panel'],
  ['shell-control-foreground', 'shell-control'],
  ['shell-control-active-foreground', 'shell-control-active'],
  ['foreground', 'editor-background'],
  ['syntax-keyword', 'editor-background'],
  ['syntax-string', 'editor-background'],
  ['syntax-number', 'editor-background'],
  ['syntax-function', 'editor-background'],
  ['syntax-property', 'editor-background'],
  ['syntax-operator', 'editor-background'],
  ['syntax-comment', 'editor-background'],
] as const satisfies readonly (readonly [UiToken, UiToken])[];

export function themeTextContrasts({ ui, terminal }: ThemeVariant) {
  return [
    ...uiTextPairs.map(([text, background]) => ({
      group: 'ui' as const,
      text,
      background,
      ratio: contrastRatio(ui[text], ui[background]),
    })),
    {
      group: 'terminal' as const,
      text: 'foreground',
      background: 'background',
      ratio: contrastRatio(terminal.foreground, terminal.background),
    },
  ];
}

export function themeCssVariables(ui: ThemeVariant['ui']): Record<string, string> {
  return Object.fromEntries(uiTokens.map((token) => [`--${token}`, hexToHsl(ui[token])]));
}

export function readableText(color: string, ...backgrounds: string[]): string {
  const readable = (candidate: string) =>
    backgrounds.every((background) => contrastRatio(candidate, background) >= MIN_TEXT_CONTRAST);
  if (readable(color)) return color;

  const start = rgb(color);
  const target = readable('#000000') ? 0 : 255;
  for (let step = 1; step <= 20; step++) {
    const candidate = rgbToHex(start.map((channel) => channel + ((target - channel) * step) / 20));
    if (readable(candidate)) return candidate;
  }
  return target ? '#ffffff' : '#000000';
}

export function mixHex(color: string, tint: string, weight: number): string {
  const end = rgb(tint);
  return rgbToHex(rgb(color).map((channel, index) => channel + (end[index] - channel) * weight));
}
