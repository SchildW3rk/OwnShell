import { useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { Button, Input, Modal, SegmentedChoice } from '@ownshell/ui';
import { useTranslation } from 'react-i18next';
import { MIN_TEXT_CONTRAST, themeTextContrasts } from '../../themes/colors';
import {
  hexColor,
  MAX_THEME_NAME,
  terminalTokens,
  themeSchema,
  themeVariants,
  uiTokens,
  type ResolvedTheme,
  type Theme,
  type ThemeVariant,
} from '../../themes/model';
import { ThemePreview } from './ThemePreview';

interface ThemeEditorProps {
  theme: Theme;
  source: Theme['variants'];
  initialVariant: ResolvedTheme;
  onClose: () => void;
  onSave: (theme: Theme) => void;
}

function ColorField({
  label,
  value,
  preview,
  onChange,
}: {
  label: string;
  value: string;
  preview: string;
  onChange: (value: string) => void;
}) {
  const { t } = useTranslation();
  const valid = hexColor.safeParse(value).success;
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_2rem_6rem] items-center gap-2">
      <span className="break-words text-xs text-foreground">{label}</span>
      <input
        type="color"
        value={preview.toLowerCase()}
        onChange={(event) => onChange(event.target.value)}
        aria-label={t('settings.themeEditor.pickColor', { label })}
        className="h-8 w-8 cursor-pointer rounded border border-border bg-background p-0.5"
      />
      <Input
        value={value}
        onChange={(event) => onChange(event.target.value)}
        maxLength={7}
        spellCheck={false}
        autoComplete="off"
        className="h-8 px-1.5 font-mono"
        aria-invalid={!valid}
        aria-label={t('settings.themeEditor.hexColor', { label })}
        error={!valid ? t('settings.themeEditor.hexError') : undefined}
      />
    </div>
  );
}

function previewColors<Key extends string>(
  keys: readonly Key[],
  draft: Record<Key, string>,
  original: Record<Key, string>
) {
  const preview = { ...original };
  for (const key of keys) {
    if (hexColor.safeParse(draft[key]).success) preview[key] = draft[key];
  }
  return preview;
}

export function ThemeEditor({ theme, source, initialVariant, onClose, onSave }: ThemeEditorProps) {
  const { t, i18n } = useTranslation();
  const [draft, setDraft] = useState(theme);
  const [mode, setMode] = useState(initialVariant);
  const current = draft.variants[mode];
  const preview = {
    ui: previewColors(uiTokens, current.ui, theme.variants[mode].ui),
    terminal: previewColors(terminalTokens, current.terminal, theme.variants[mode].terminal),
  };

  function updateColor<Group extends keyof ThemeVariant>(
    group: Group,
    token: keyof ThemeVariant[Group],
    value: string
  ) {
    setDraft((previous) => ({
      ...previous,
      variants: {
        ...previous.variants,
        [mode]: {
          ...previous.variants[mode],
          [group]: { ...previous.variants[mode][group], [token]: value },
        },
      },
    }));
  }

  const warnings = themeTextContrasts(preview).filter(({ ratio }) => ratio < MIN_TEXT_CONTRAST);
  const validation = themeSchema.safeParse(draft);

  return (
    <Modal
      isOpen
      size="xl"
      title={t('settings.themeEditor.edit')}
      onClose={onClose}
      closeOnBackdrop={false}
      showCloseButton={false}
      footer={
        <div className="flex w-full flex-wrap justify-between gap-2">
          <Button
            variant="secondary"
            onClick={() => setDraft((previous) => ({ ...previous, variants: source }))}
          >
            {t('settings.themeEditor.resetColors')}
          </Button>
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button
              disabled={!validation.success}
              onClick={() => validation.success && onSave(validation.data)}
            >
              {t('settings.save')}
            </Button>
          </div>
        </div>
      }
    >
      <div className="grid items-start gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="space-y-3 sm:sticky sm:top-0">
          <h3 className="text-sm font-semibold">{t('settings.themeEditor.preview')}</h3>
          <ThemePreview variant={preview} />
          {warnings.length > 0 && (
            <details className="rounded border border-warning/40 bg-background p-2 text-xs">
              <summary className="cursor-pointer font-medium">
                <AlertTriangle className="mr-1 inline size-4 text-warning" aria-hidden />
                {t('settings.themeEditor.contrastWarning', { count: warnings.length })}
              </summary>
              <ul className="mt-2 max-h-36 space-y-1 overflow-y-auto text-muted-foreground">
                {warnings.map(({ group, text, background, ratio }) => (
                  <li key={`${group}-${text}-${background}`}>
                    {t('settings.themeEditor.contrastPair', {
                      text: t(`settings.themeEditor.${group}Tokens.${text}`),
                      background: t(`settings.themeEditor.${group}Tokens.${background}`),
                      ratio: new Intl.NumberFormat(i18n.resolvedLanguage, {
                        maximumFractionDigits: 2,
                      }).format(ratio),
                    })}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
        <div className="space-y-4">
          <div className="space-y-2">
            <div className="min-w-0">
              <label htmlFor="custom-theme-name" className="mb-1 block text-sm font-medium">
                {t('settings.themeEditor.name')}
              </label>
              <Input
                id="custom-theme-name"
                autoFocus
                maxLength={MAX_THEME_NAME}
                value={draft.name}
                onChange={(event) => setDraft({ ...draft, name: event.target.value })}
              />
            </div>
            <SegmentedChoice<ResolvedTheme>
              name={t('settings.themeEditor.variant')}
              value={mode}
              onChange={setMode}
              options={themeVariants.map((value) => ({
                value,
                label: t(`settings.themeEditor.${value}`),
              }))}
            />
          </div>
          {!validation.success && (
            <p role="status" className="text-sm text-muted-foreground">
              {t('settings.themeEditor.invalidDraft')}
            </p>
          )}
          <fieldset className="min-w-0 space-y-1.5">
            <legend className="mb-2 text-sm font-semibold">
              {t('settings.themeEditor.uiColors')}
            </legend>
            {uiTokens.map((token) => (
              <ColorField
                key={token}
                label={t(`settings.themeEditor.uiTokens.${token}`)}
                value={current.ui[token]}
                preview={preview.ui[token]}
                onChange={(value) => updateColor('ui', token, value)}
              />
            ))}
          </fieldset>
          <fieldset className="min-w-0 space-y-1.5">
            <legend className="mb-2 text-sm font-semibold">
              {t('settings.themeEditor.terminalColors')}
            </legend>
            {terminalTokens.map((token) => (
              <ColorField
                key={token}
                label={t(`settings.themeEditor.terminalTokens.${token}`)}
                value={current.terminal[token]}
                preview={preview.terminal[token]}
                onChange={(value) => updateColor('terminal', token, value)}
              />
            ))}
          </fieldset>
        </div>
      </div>
    </Modal>
  );
}
