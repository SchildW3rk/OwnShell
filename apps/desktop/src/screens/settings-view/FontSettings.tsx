import { useEffect } from 'react';
import { RotateCcw, Type } from 'lucide-react';
import { Button, Input, Select } from '@ownshell/ui';
import { useTranslation } from 'react-i18next';
import { useAppearanceStore } from '../../stores/useAppearanceStore';
import {
  EDITOR_FONT_PRESETS,
  MAX_EDITOR_FONT_SIZE,
  MAX_TERMINAL_FONT_SIZE,
  MIN_EDITOR_FONT_SIZE,
  MIN_TERMINAL_FONT_SIZE,
  TERMINAL_FONT_PRESETS,
  clampEditorFontSize,
  clampTerminalFontSize,
  normalizeTerminalFontFamily,
} from '../../utils/appearance';

export function FontSettings() {
  const { t } = useTranslation();
  const terminalFontFamily = useAppearanceStore((state) => state.terminalFontFamily);
  const terminalFontSize = useAppearanceStore((state) => state.terminalFontSize);
  const editorFontFamily = useAppearanceStore((state) => state.editorFontFamily);
  const editorFontSize = useAppearanceStore((state) => state.editorFontSize);
  const setTerminalFontFamily = useAppearanceStore((state) => state.setTerminalFontFamily);
  const setTerminalFontSize = useAppearanceStore((state) => state.setTerminalFontSize);
  const setEditorFontFamily = useAppearanceStore((state) => state.setEditorFontFamily);
  const setEditorFontSize = useAppearanceStore((state) => state.setEditorFontSize);
  const resetAppearance = useAppearanceStore((state) => state.resetAppearance);

  const selectedTerminalPreset =
    TERMINAL_FONT_PRESETS.find((preset) => preset.value === terminalFontFamily)?.value ?? 'custom';
  const selectedEditorPreset =
    EDITOR_FONT_PRESETS.find((preset) => preset.value === editorFontFamily)?.value ?? 'custom';

  useEffect(() => {
    const normalized = normalizeTerminalFontFamily(terminalFontFamily);
    if (normalized !== terminalFontFamily) {
      setTerminalFontFamily(normalized);
    }
  }, [terminalFontFamily, setTerminalFontFamily]);

  return (
    <section className="space-y-4 rounded border border-border bg-secondary p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded bg-primary/20">
            <Type className="h-5 w-5 text-primary" />
          </div>
          <div className="min-w-0">
            <h4 className="text-sm font-semibold text-foreground">{t('settings.fontsTab')}</h4>
            <p className="text-xs text-muted-foreground">{t('settings.appearanceDescription')}</p>
          </div>
        </div>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={resetAppearance}
          className="no-drag shrink-0"
        >
          <RotateCcw className="mr-2 h-4 w-4" />
          {t('settings.resetAppearance')}
        </Button>
      </div>

      <div className="space-y-4 border-t border-border pt-4">
        <div className="grid gap-4 md:grid-cols-[1fr_9rem]">
          <div className="space-y-2">
            <label htmlFor="editor-family" className="block text-sm font-medium text-foreground">
              {t('settings.editorFont')}
            </label>
            <Select
              id="editor-family"
              value={selectedEditorPreset}
              onChange={(event) => {
                if (event.target.value === 'custom') return;
                setEditorFontFamily(event.target.value);
              }}
              options={[
                ...EDITOR_FONT_PRESETS.map((preset) => ({
                  value: preset.value,
                  label: preset.label,
                })),
                ...(selectedEditorPreset === 'custom'
                  ? [{ value: 'custom', label: t('settings.customFont') }]
                  : []),
              ]}
              className="h-10"
            />
          </div>

          <div className="space-y-2">
            <label htmlFor="editor-size" className="block text-sm font-medium text-foreground">
              {t('settings.editorFontSize')}
            </label>
            <Input
              id="editor-size"
              type="number"
              min={MIN_EDITOR_FONT_SIZE}
              max={MAX_EDITOR_FONT_SIZE}
              value={editorFontSize}
              onChange={(event) => setEditorFontSize(Number(event.target.value))}
              className="h-10"
            />
          </div>
        </div>

        <div className="space-y-2">
          <Input
            value={editorFontFamily}
            onChange={(event) => setEditorFontFamily(event.target.value)}
            className="font-mono"
            aria-label={t('settings.editorFontCustom')}
          />
          <p className="text-xs text-muted-foreground">{t('settings.editorFontDescription')}</p>
        </div>

        <div
          className="rounded border border-border bg-background px-3 py-2 text-foreground"
          style={{
            fontFamily: editorFontFamily,
            fontSize: `${clampEditorFontSize(editorFontSize)}px`,
          }}
        >
          <span className="text-primary">SELECT</span>
          <span> * </span>
          <span className="text-primary">FROM</span>
          <span> sessions </span>
          <span className="text-primary">LIMIT</span>
          <span> 10;</span>
        </div>
      </div>

      <div className="grid gap-4 border-t border-border pt-4 md:grid-cols-[1fr_9rem]">
        <div className="space-y-2">
          <label htmlFor="terminal-family" className="block text-sm font-medium text-foreground">
            {t('settings.terminalFont')}
          </label>
          <Select
            id="terminal-family"
            value={selectedTerminalPreset}
            onChange={(event) => {
              if (event.target.value === 'custom') return;
              setTerminalFontFamily(event.target.value);
            }}
            options={[
              ...TERMINAL_FONT_PRESETS.map((preset) => ({
                value: preset.value,
                label: preset.label,
              })),
              ...(selectedTerminalPreset === 'custom'
                ? [{ value: 'custom', label: t('settings.customFont') }]
                : []),
            ]}
            className="h-10"
          />
        </div>

        <div className="space-y-2">
          <label htmlFor="terminal-size" className="block text-sm font-medium text-foreground">
            {t('settings.terminalFontSize')}
          </label>
          <Input
            id="terminal-size"
            type="number"
            min={MIN_TERMINAL_FONT_SIZE}
            max={MAX_TERMINAL_FONT_SIZE}
            value={terminalFontSize}
            onChange={(event) => setTerminalFontSize(Number(event.target.value))}
            className="h-10"
          />
        </div>
      </div>

      <div className="space-y-2">
        <Input
          value={terminalFontFamily}
          onChange={(event) => setTerminalFontFamily(event.target.value)}
          className="font-mono"
          aria-label={t('settings.terminalFontCustom')}
        />
        <p className="text-xs text-muted-foreground">{t('settings.terminalFontDescription')}</p>
      </div>

      <div
        className="rounded border border-border bg-background px-3 py-2 text-foreground"
        style={{
          fontFamily: terminalFontFamily,
          fontSize: `${clampTerminalFontSize(terminalFontSize)}px`,
        }}
      >
        <span className="text-success">~/ownshell</span>
        <span className="text-muted-foreground"> {t('settings.themeEditor.terminalOn')} </span>
        <span className="text-primary">main</span>
        <span className="text-muted-foreground"> ❯ </span>
        <span>{t('settings.terminalPreview')}</span>
      </div>
    </section>
  );
}
