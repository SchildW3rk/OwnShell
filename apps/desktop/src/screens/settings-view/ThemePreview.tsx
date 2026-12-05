import type { CSSProperties } from 'react';
import { CheckCircle2, PanelLeft, Terminal, XCircle } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { themeCssVariables } from '../../themes/colors';
import { ansiColors, type ThemeVariant } from '../../themes/model';

export function ThemeSwatch({ variant }: { variant: ThemeVariant }) {
  const { ui, terminal } = variant;
  return (
    <div aria-hidden className="overflow-hidden rounded border" style={{ borderColor: ui.border }}>
      <div className="flex h-8 gap-1 p-1.5" style={{ backgroundColor: ui.background }}>
        <span
          className="w-5 rounded-sm border"
          style={{ backgroundColor: ui['shell-panel'], borderColor: ui.border }}
        />
        <span className="flex-1 rounded-sm" style={{ backgroundColor: ui.primary }} />
        <span className="flex-1 rounded-sm" style={{ backgroundColor: ui.accent }} />
        <span className="flex-1 rounded-sm" style={{ backgroundColor: ui.destructive }} />
      </div>
      <div
        className="grid grid-cols-8 gap-1 p-1.5"
        style={{ backgroundColor: terminal.background }}
      >
        {ansiColors.slice(0, 8).map((token) => (
          <span
            key={token}
            className="h-1.5 rounded-xs"
            style={{ backgroundColor: terminal[token] }}
          />
        ))}
      </div>
    </div>
  );
}

export function ThemePreview({ variant }: { variant: ThemeVariant }) {
  const { t } = useTranslation();
  const colors = variant.terminal;
  return (
    <div
      className="overflow-hidden rounded-lg border border-border bg-background text-foreground"
      style={themeCssVariables(variant.ui) as CSSProperties}
    >
      <div className="grid grid-cols-[2.4rem_minmax(0,1fr)]">
        <div className="flex justify-center border-r border-shell-rail-border bg-shell-rail p-2 text-shell-rail-foreground">
          <PanelLeft className="size-4" aria-hidden />
        </div>
        <div className="space-y-2 bg-surface px-3 py-2 text-xs text-surface-foreground">
          <div className="flex flex-wrap gap-1.5">
            <span className="rounded bg-primary px-2 py-1 text-primary-foreground">
              {t('settings.themeEditor.samplePrimary')}
            </span>
            <span className="rounded bg-secondary px-2 py-1 text-secondary-foreground">
              {t('settings.themeEditor.sampleSecondary')}
            </span>
          </div>
          <div className="rounded border border-input bg-background px-2 py-1 text-muted-foreground">
            {t('settings.themeEditor.sampleInput')}
          </div>
          <div className="flex flex-wrap gap-1.5">
            <span className="flex items-center gap-1 rounded bg-success px-2 py-1 text-success-foreground">
              <CheckCircle2 className="size-3" aria-hidden />{' '}
              {t('settings.themeEditor.sampleSuccess')}
            </span>
            <span className="flex items-center gap-1 rounded bg-destructive px-2 py-1 text-destructive-foreground">
              <XCircle className="size-3" aria-hidden /> {t('settings.themeEditor.sampleError')}
            </span>
          </div>
        </div>
      </div>
      <div
        className="space-y-2 border-t border-border p-3 font-mono text-xs"
        style={{ color: colors.foreground, backgroundColor: colors.background }}
      >
        <div className="flex items-center gap-2">
          <Terminal className="size-4 shrink-0" aria-hidden />
          <span style={{ backgroundColor: `${colors.selectionBackground}4d` }}>
            {t('settings.terminalPreview')}
          </span>
          <span
            className="inline-block px-0.5"
            style={{ color: colors.cursorAccent, backgroundColor: colors.cursor }}
          >
            ▏
          </span>
        </div>
        <div className="grid grid-cols-8 gap-1" aria-label={t('settings.themeEditor.ansiPreview')}>
          {ansiColors.map((token, index) => (
            <span
              key={token}
              className="text-center"
              title={t(`settings.themeEditor.terminalTokens.${token}`)}
              style={{ color: colors[token] }}
            >
              {index.toString(16).toUpperCase()}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}
