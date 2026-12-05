import { useState } from 'react';
import { Badge, Input } from '@ownshell/ui';
import { ExternalLink } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import metadata from '../../generated/licenses.json';
import { BUILTIN_THEMES, DEFAULT_THEME } from '../../themes/builtins';
import notices from '../../themes/THIRD_PARTY_NOTICES.txt?raw';

interface LicenseItem {
  name: string;
  description?: string;
  license?: string;
  url?: string;
}

const groups: { title: string; entries: LicenseItem[] }[] = [
  {
    title: 'app',
    entries: [{ ...metadata.application, description: metadata.application.version }],
  },
  {
    title: 'palettes',
    entries: BUILTIN_THEMES.filter(({ id }) => id !== DEFAULT_THEME.id).map((theme) => ({
      name: theme.name,
      description: theme.author,
      license: theme.license,
      url: theme.sourceUrl,
    })),
  },
  {
    title: 'libraries',
    entries: metadata.libraries.map((entry) => ({ ...entry, description: entry.version })),
  },
];

export function LicensesTab() {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const search = query.trim().toLocaleLowerCase();
  const results = groups
    .map(({ title, entries }) => ({
      title,
      entries: entries.filter(({ name, description, license }) =>
        [name, description, license].some((value) => value?.toLocaleLowerCase().includes(search))
      ),
    }))
    .filter(({ entries }) => entries.length > 0);

  return (
    <div className="max-w-3xl space-y-4">
      <div className="space-y-2">
        <p className="text-sm text-muted-foreground">{t('settings.licenses.description')}</p>
        <Input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          aria-label={t('settings.licenses.search')}
          placeholder={t('settings.licenses.search')}
        />
      </div>
      {results.length === 0 && (
        <p className="text-sm text-muted-foreground">{t('settings.licenses.empty')}</p>
      )}
      {results.map(({ title, entries }) => (
        <section key={title} className="overflow-hidden rounded border border-border">
          <h3 className="bg-secondary px-3 py-2 text-sm font-semibold">
            {t(`settings.licenses.${title}`)}
          </h3>
          <ul className="divide-y divide-border">
            {entries.map(({ name, description, license, url }) => (
              <li
                key={`${name}-${description}`}
                className="flex flex-wrap items-center justify-between gap-2 bg-card px-3 py-2"
              >
                <div className="min-w-0">
                  {url ? (
                    <a
                      href={url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex max-w-full items-center gap-1.5 text-sm font-medium hover:underline"
                    >
                      <span className="min-w-0 break-words">{name}</span>
                      <ExternalLink className="size-3 shrink-0" aria-hidden />
                    </a>
                  ) : (
                    <span className="text-sm font-medium">{name}</span>
                  )}
                  <p className="break-words text-xs text-muted-foreground">{description}</p>
                </div>
                {license && <Badge>{license}</Badge>}
              </li>
            ))}
          </ul>
          {title === 'palettes' && (
            <details className="border-t border-border bg-card px-3 py-2 text-xs text-muted-foreground">
              <summary className="cursor-pointer font-medium text-foreground">
                {t('settings.licenses.paletteNotice')}
              </summary>
              <pre className="mt-2 whitespace-pre-wrap break-words">{notices}</pre>
            </details>
          )}
        </section>
      ))}
    </div>
  );
}
