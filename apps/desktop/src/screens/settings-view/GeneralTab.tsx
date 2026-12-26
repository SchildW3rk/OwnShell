import { Button, FormInput, SegmentedChoice } from '@ownshell/ui';
import { useTranslation } from 'react-i18next';
import {
  LANGUAGES,
  changeLanguage,
  getCurrentLanguage,
  type LanguageCode,
} from '../../i18n/config';
import { QuickAccessSection } from './QuickAccessSection';

interface GeneralTabProps {
  autoLockTimeout: string;
  onAutoLockTimeoutChange: (value: string) => void;
  changed: boolean;
  saved: boolean;
  onSave: () => void;
}

export function GeneralTab({
  autoLockTimeout,
  onAutoLockTimeoutChange,
  changed,
  saved,
  onSave,
}: GeneralTabProps) {
  const { t } = useTranslation();
  return (
    <div className="space-y-6">
      <section className="divide-y divide-border">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-4">
          <h2 className="text-sm font-medium">{t('settings.language')}</h2>
          <SegmentedChoice<LanguageCode>
            name={t('settings.language')}
            value={getCurrentLanguage()}
            options={Object.values(LANGUAGES).map((lang) => ({
              value: lang.code,
              label: lang.nativeName,
            }))}
            onChange={changeLanguage}
          />
        </div>
        <form
          className="flex flex-col gap-3 py-4 @lg:flex-row @lg:items-center @lg:justify-between"
          onSubmit={(event) => {
            event.preventDefault();
            if (changed) onSave();
          }}
          noValidate
        >
          <div>
            <label htmlFor="lock-minutes" className="text-sm font-medium">
              {t('settings.autoLock')}
            </label>
            <p id="lock-description" className="mt-1 text-xs leading-relaxed text-muted-foreground">
              {t('settings.autoLockDescription')}
            </p>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <div className="w-16">
              <FormInput
                id="lock-minutes"
                aria-describedby="lock-unit lock-description"
                type="number"
                min={1}
                max={60}
                value={autoLockTimeout}
                onChange={(e) => onAutoLockTimeoutChange(e.target.value)}
                className="h-8 px-2! py-1! tabular-nums"
              />
            </div>
            <span id="lock-unit" className="text-sm text-muted-foreground">
              {t('settings.minutes')}
            </span>
            <Button
              type="submit"
              className="min-w-24"
              size="sm"
              disabled={!changed}
              variant={changed ? 'primary' : 'secondary'}
            >
              <span aria-live="polite">
                {t(saved && !changed ? 'settings.lockSaved' : 'common.save')}
              </span>
            </Button>
          </div>
        </form>
      </section>
      <QuickAccessSection />
    </div>
  );
}
