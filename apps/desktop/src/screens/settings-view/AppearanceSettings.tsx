import { useRef, useState, type ChangeEvent } from 'react';
import { Button, ConfirmDialog, Select, cn } from '@ownshell/ui';
import { Check, Copy, Download, Pencil, Trash2, Upload } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import toast from 'react-hot-toast';
import {
  UI_SCALE_OPTIONS,
  useAppearanceStore,
  type UiScale,
} from '../../stores/useAppearanceStore';
import { selectAppTheme, useThemeStore } from '../../stores/useThemeStore';
import { BUILTIN_THEMES } from '../../themes/builtins';
import { MAX_THEME_BYTES, MAX_THEME_NAME, parseThemeFile, type Theme } from '../../themes/model';
import { FontSettings } from './FontSettings';
import { ThemeEditor } from './ThemeEditor';
import { ThemeSwatch } from './ThemePreview';
import { ThemeToggle } from './ThemeToggle';

export function AppearanceSettings() {
  const { t, i18n } = useTranslation();
  const selected = useThemeStore(selectAppTheme);
  const resolved = useThemeStore((state) => state.getResolvedTheme());
  const custom = useThemeStore((state) => state.customThemes);
  const terminalId = useThemeStore((state) => state.terminalThemeId);
  const scale = useAppearanceStore((state) => state.uiScale);
  const setScale = useAppearanceStore((state) => state.setUiScale);
  const [editing, setEditing] = useState<'new' | 'existing' | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const importInput = useRef<HTMLInputElement>(null);
  const themes = [...BUILTIN_THEMES, ...custom.map(({ theme }) => theme)];
  const selectedCustom = custom.find(({ theme }) => theme.id === selected.id);

  async function importTheme(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file) return;
    if (file.size > MAX_THEME_BYTES) {
      toast.error(t('settings.themeEditor.fileTooLarge'));
      return;
    }
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
      useThemeStore.getState().addTheme(parseThemeFile(text));
      toast.success(t('settings.themeEditor.imported'));
    } catch {
      toast.error(t('settings.themeEditor.importError'));
    }
  }

  function exportTheme() {
    const file = new Blob([JSON.stringify(selected, null, 2) + '\n'], { type: 'application/json' });
    const url = URL.createObjectURL(file);
    const link = document.createElement('a');
    link.href = url;
    const filename = selected.name
      .replace(/[^\p{L}\p{N}]+/gu, '-')
      .replace(/^-|-$/g, '')
      .toLowerCase();
    link.download = `${filename || selected.id}.json`;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function saveTheme(theme: Theme) {
    try {
      const store = useThemeStore.getState();
      if (editing === 'new') store.setThemeId(store.addTheme(theme, selected.variants));
      else store.saveTheme(theme);
      setEditing(null);
      if (!useThemeStore.getState().preview) toast.success(t('settings.saved'));
    } catch {
      toast.error(t('settings.saveFailed'));
    }
  }

  function renderCards(items: readonly Theme[]) {
    return (
      <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,7.25rem),1fr))] gap-2">
        {items.map((theme) => (
          <button
            type="button"
            key={theme.id}
            aria-pressed={selected.id === theme.id}
            onClick={() => useThemeStore.getState().setThemeId(theme.id)}
            className={cn(
              'group min-w-0 space-y-2 rounded-lg border p-2 text-left hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring',
              selected.id === theme.id ? 'border-primary bg-primary/10' : 'border-border bg-card'
            )}
          >
            <ThemeSwatch variant={theme.variants[resolved]} />
            <span className="flex items-start justify-between gap-1 text-xs font-medium">
              <span className="min-w-0 break-words">{theme.name}</span>
              {selected.id === theme.id && <Check className="size-4 shrink-0" aria-hidden />}
            </span>
          </button>
        ))}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <section className="space-y-4 rounded border border-border bg-secondary p-4 sm:p-5">
        <div className="space-y-2">
          <h3 className="text-sm font-semibold">{t('settings.themeEditor.mode')}</h3>
          <ThemeToggle />
        </div>

        <div className="space-y-2 border-t border-border pt-4">
          <h3 className="text-sm font-semibold">{t('settings.themeEditor.builtIn')}</h3>
          {renderCards(BUILTIN_THEMES)}
        </div>

        {custom.length > 0 && (
          <div className="space-y-2">
            <h3 className="text-sm font-semibold">{t('settings.themeEditor.customThemes')}</h3>
            {renderCards(custom.map(({ theme }) => theme))}
          </div>
        )}

        <div className="space-y-2">
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" size="sm" onClick={() => setEditing('new')}>
              <Copy className="mr-1.5 size-4" aria-hidden />
              {t('settings.themeEditor.duplicate')}
            </Button>
            {selectedCustom && (
              <>
                <Button variant="secondary" size="sm" onClick={() => setEditing('existing')}>
                  <Pencil className="mr-1.5 size-4" aria-hidden />
                  {t('settings.themeEditor.edit')}
                </Button>
                <Button variant="secondary" size="sm" onClick={() => setConfirmDelete(true)}>
                  <Trash2 className="mr-1.5 size-4" aria-hidden />
                  {t('settings.themeEditor.delete')}
                </Button>
              </>
            )}
            <Button variant="secondary" size="sm" onClick={exportTheme}>
              <Download className="mr-1.5 size-4" aria-hidden />
              {t('settings.themeEditor.export')}
            </Button>
            <Button variant="secondary" size="sm" onClick={() => importInput.current?.click()}>
              <Upload className="mr-1.5 size-4" aria-hidden />
              {t('settings.themeEditor.import')}
            </Button>
            <input
              ref={importInput}
              type="file"
              accept=".json,application/json"
              hidden
              onChange={importTheme}
            />
          </div>
        </div>

        <div className="grid gap-3 border-t border-border pt-4 sm:grid-cols-2">
          <div className="min-w-0 space-y-1">
            <label htmlFor="ui-scale" className="block text-sm font-medium">
              {t('settings.themeEditor.scale')}
            </label>
            <Select
              id="ui-scale"
              value={String(scale)}
              options={UI_SCALE_OPTIONS.map((value) => ({
                value: String(value),
                label: new Intl.NumberFormat(i18n.resolvedLanguage, { style: 'percent' }).format(
                  value / 100
                ),
              }))}
              onChange={(event) => setScale(Number(event.target.value) as UiScale)}
            />
          </div>
          <div className="min-w-0 space-y-1">
            <label htmlFor="terminal-theme" className="block text-sm font-medium">
              {t('settings.themeEditor.terminalTheme')}
            </label>
            <Select
              id="terminal-theme"
              value={terminalId ?? ''}
              options={[
                { value: '', label: t('settings.themeEditor.sameAsApp') },
                ...themes.map(({ id, name }) => ({ value: id, label: name })),
              ]}
              onChange={(event) =>
                useThemeStore.getState().setTerminalThemeId(event.target.value || null)
              }
            />
          </div>
        </div>
      </section>

      <FontSettings />

      {editing && (
        <ThemeEditor
          key={selected.id}
          theme={
            editing === 'new'
              ? {
                  ...selected,
                  name: t('settings.themeEditor.copyName', { name: selected.name }).slice(
                    0,
                    MAX_THEME_NAME
                  ),
                }
              : selected
          }
          source={
            editing === 'existing' && selectedCustom ? selectedCustom.source : selected.variants
          }
          initialVariant={resolved}
          onSave={saveTheme}
          onClose={() => setEditing(null)}
        />
      )}
      <ConfirmDialog
        isOpen={confirmDelete}
        variant="danger"
        title={t('settings.themeEditor.delete')}
        message={t('settings.themeEditor.confirmDelete', { name: selected.name })}
        confirmLabel={t('settings.themeEditor.delete')}
        cancelLabel={t('common.cancel')}
        onConfirm={() => {
          useThemeStore.getState().deleteTheme(selected.id);
          setConfirmDelete(false);
        }}
        onCancel={() => setConfirmDelete(false)}
      />
    </div>
  );
}
