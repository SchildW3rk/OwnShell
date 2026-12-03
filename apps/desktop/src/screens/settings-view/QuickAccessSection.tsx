import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Command } from 'lucide-react';
import toast from 'react-hot-toast';
import { cn } from '@ownshell/ui';

import type { QuickAccessState } from '../../../electron/preload/quick-access';

const Switch: React.FC<{ checked: boolean; label: string; onChange: (checked: boolean) => void }> = ({
  checked,
  label,
  onChange,
}) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={label}
    onClick={() => onChange(!checked)}
    className={cn(
      'relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors',
      checked ? 'bg-primary' : 'bg-muted'
    )}
  >
    <span
      className={cn(
        'inline-block h-4 w-4 transform rounded-full bg-white transition-transform',
        checked ? 'translate-x-6' : 'translate-x-1'
      )}
    />
  </button>
);

export const QuickAccessSection: React.FC = () => {
  const { t } = useTranslation();
  const [state, setState] = useState<QuickAccessState | null>(null);

  useEffect(() => {
    void window.electronAPI.quickAccess.getState().then(setState, () => setState(null));
  }, []);

  const update = async (request: Promise<QuickAccessState>) => {
    try {
      setState(await request);
    } catch {
      toast.error(t('settings.quickAccess.saveFailed'));
    }
  };

  if (!state) return null;
  const shortcutTaken = state.shortcutEnabled && !state.shortcutRegistered;

  return (
    <section className="space-y-5 rounded border border-border bg-secondary p-5">
      <div className="flex min-w-0 items-center gap-3">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded border border-border bg-background">
          <Command className="h-5 w-5 text-muted-foreground" />
        </div>
        <div className="min-w-0">
          <h4 className="text-sm font-semibold text-foreground">{t('settings.quickAccess.title')}</h4>
          <p className="text-xs text-muted-foreground">{t('settings.quickAccess.description')}</p>
        </div>
      </div>

      <div className="flex items-center justify-between gap-4 border-t border-border pt-4">
        <div>
          <p className="text-sm font-medium text-foreground">{t('settings.quickAccess.shortcut')}</p>
          <p className="text-xs text-muted-foreground">
            {t('settings.quickAccess.shortcutDescription')}
          </p>
          {shortcutTaken && (
            <p className="mt-1 text-xs text-destructive">{t('settings.quickAccess.shortcutTaken')}</p>
          )}
        </div>
        <Switch
          checked={state.shortcutEnabled}
          label={t('settings.quickAccess.shortcut')}
          onChange={(enabled) => void update(window.electronAPI.quickAccess.setShortcutEnabled(enabled))}
        />
      </div>

      <div className="flex items-center justify-between gap-4 border-t border-border pt-4">
        <div>
          <p className="text-sm font-medium text-foreground">{t('settings.quickAccess.menuBar')}</p>
          <p className="text-xs text-muted-foreground">{t('settings.quickAccess.menuBarDescription')}</p>
        </div>
        <Switch
          checked={state.menuBarEnabled}
          label={t('settings.quickAccess.menuBar')}
          onChange={(enabled) => void update(window.electronAPI.quickAccess.setMenuBarEnabled(enabled))}
        />
      </div>
    </section>
  );
};
