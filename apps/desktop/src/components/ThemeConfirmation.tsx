import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { Button } from '@ownshell/ui';
import { useTranslation } from 'react-i18next';
import { useThemeStore } from '../stores/useThemeStore';
import { DEFAULT_THEME } from '../themes/builtins';
import { themeCssVariables } from '../themes/colors';

export function ThemeConfirmation() {
  const preview = useThemeStore((state) => state.preview);
  return preview && <Countdown key={preview.expiresAt} expiresAt={preview.expiresAt} />;
}

function Countdown({ expiresAt }: { expiresAt: number }) {
  const { t } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const mode = useThemeStore((state) => state.getResolvedTheme());
  const { cancelPreview, keepPreview } = useThemeStore.getState();
  const getSeconds = () => Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000));
  const [seconds, setSeconds] = useState(getSeconds);

  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    const interval = window.setInterval(() => {
      setSeconds(Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000)));
    }, 250);
    return () => {
      window.clearInterval(interval);
      element.close();
    };
  }, [expiresAt]);

  return (
    <dialog
      ref={dialog}
      aria-labelledby="keep-theme-title"
      aria-describedby="keep-theme-countdown"
      onCancel={(event) => {
        event.preventDefault();
        cancelPreview();
      }}
      style={
        {
          ...themeCssVariables(DEFAULT_THEME.variants[mode].ui),
          colorScheme: mode,
        } as CSSProperties
      }
      className="shell-dialog fixed inset-0 m-auto w-11/12 max-w-md rounded-lg border border-border bg-card p-5 text-card-foreground shadow-xl backdrop:bg-black/40"
    >
      <h2 id="keep-theme-title" className="text-base font-semibold">
        {t('settings.themeEditor.keepThemeTitle')}
      </h2>
      <p id="keep-theme-countdown" className="mt-2 text-sm text-muted-foreground">
        {t('settings.themeEditor.revertCountdown', { count: seconds })}
      </p>
      <div className="mt-4 flex flex-wrap justify-end gap-2">
        <Button autoFocus variant="secondary" onClick={cancelPreview}>
          {t('settings.themeEditor.revertTheme')}
        </Button>
        <Button onClick={keepPreview}>{t('settings.themeEditor.keepTheme')}</Button>
      </div>
    </dialog>
  );
}
