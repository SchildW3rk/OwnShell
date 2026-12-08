import { Monitor, Moon, Sun } from 'lucide-react';
import { SegmentedChoice } from '@ownshell/ui';
import { useTranslation } from 'react-i18next';
import { useThemeStore, type ThemeMode } from '../../stores/useThemeStore';

export function ThemeToggle() {
  const { t } = useTranslation();
  const mode = useThemeStore((state) => state.mode);
  const setMode = useThemeStore((state) => state.setMode);

  return (
    <SegmentedChoice<ThemeMode>
      name={t('settings.themeEditor.mode')}
      value={mode}
      onChange={setMode}
      options={[
        {
          value: 'system',
          label: t('settings.themeEditor.system'),
          icon: <Monitor className="size-4" />,
        },
        {
          value: 'light',
          label: t('settings.themeEditor.light'),
          icon: <Sun className="size-4" />,
        },
        { value: 'dark', label: t('settings.themeEditor.dark'), icon: <Moon className="size-4" /> },
      ]}
    />
  );
}
