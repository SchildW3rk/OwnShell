import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import toast from 'react-hot-toast';
import { SettingSwitch } from './SettingSwitch';

import type { QuickAccessState } from '../../../electron/preload/quick-access';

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
    <section>
      <h2 className="border-b border-border pb-2 text-sm font-semibold">
        {t('settings.quickAccess.title')}
      </h2>
      <div className="divide-y divide-border">
        <SettingSwitch
          checked={state.shortcutEnabled}
          title={t('settings.quickAccess.shortcut')}
          description={
            <>
              {t('settings.quickAccess.shortcutDescription')}
              {shortcutTaken && (
                <p className="mt-1 text-destructive">{t('settings.quickAccess.shortcutTaken')}</p>
              )}
            </>
          }
          onChange={(enabled) =>
            void update(window.electronAPI.quickAccess.setShortcutEnabled(enabled))
          }
        />
        <SettingSwitch
          checked={state.menuBarEnabled}
          title={t('settings.quickAccess.menuBar')}
          description={t('settings.quickAccess.menuBarDescription')}
          onChange={(enabled) =>
            void update(window.electronAPI.quickAccess.setMenuBarEnabled(enabled))
          }
        />
      </div>
    </section>
  );
};
