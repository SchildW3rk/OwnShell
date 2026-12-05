import type { ITheme } from '@xterm/xterm';
import { selectTerminalColors, useThemeStore } from '../../stores/useThemeStore';
import type { ThemeVariant } from '../../themes/model';

export function xtermTheme(colors: ThemeVariant['terminal']): ITheme {
  return { ...colors, selectionBackground: `${colors.selectionBackground}4d` };
}

export function getTerminalTheme(): ITheme {
  return xtermTheme(selectTerminalColors(useThemeStore.getState()));
}
