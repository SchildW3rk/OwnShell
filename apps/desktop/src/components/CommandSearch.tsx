import { Search } from 'lucide-react';
import { useTranslation } from 'react-i18next';

export function CommandSearch({ onOpen }: { onOpen?: () => void }) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      className="command-search no-drag"
      onClick={onOpen}
      disabled={!onOpen}
      aria-label={t('commandPalette.search')}
      aria-haspopup="dialog"
      aria-keyshortcuts="Meta+K"
      title={t('commandPalette.title')}
    >
      <Search aria-hidden className="size-[1.15em] shrink-0" />
      <span className="truncate">{t('commandPalette.search')}</span>
      <span className="compact-label">{t('common.search')}</span>
      {navigator.platform.includes('Mac') && <kbd aria-hidden>⌘ K</kbd>}
    </button>
  );
}
