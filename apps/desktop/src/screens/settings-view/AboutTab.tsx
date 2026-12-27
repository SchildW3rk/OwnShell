import { useTranslation } from 'react-i18next';
import { ChevronRight, Mail } from 'lucide-react';
import logoUrl from '../../assets/logo.svg';
import { LicensesTab } from './LicensesTab';

export function AboutTab({ appVersion }: { appVersion: string }) {
  const { t } = useTranslation();
  return (
    <div className="divide-y divide-border">
      <section className="space-y-4 pb-5">
        <div className="flex items-center gap-3">
          <img src={logoUrl} alt="" className="size-12 rounded-lg" />
          <div>
            <h2 className="text-base font-semibold">{t('app.name')}</h2>
            <p className="text-xs text-muted-foreground">{t('app.tagline')}</p>
          </div>
        </div>
        <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm">
          <dt className="text-muted-foreground">{t('settings.version')}</dt>
          <dd className="font-mono">{appVersion}</dd>
          <dt className="text-muted-foreground">{t('settings.platform')}</dt>
          <dd>Electron + React</dd>
          <dt className="text-muted-foreground">{t('settings.database')}</dt>
          <dd>SQLite (AES-256-GCM)</dd>
        </dl>
        <p className="text-xs leading-relaxed text-muted-foreground">
          {t('settings.securityNote')}
        </p>
      </section>
      <section className="space-y-2 py-5">
        <h2 className="text-sm font-semibold">{t('settings.supportTitle')}</h2>
        <p className="text-xs leading-relaxed text-muted-foreground">
          {t('settings.supportDescription')}
        </p>
        <a
          href="mailto:support@ownshell.app?subject=OwnShell%20Feedback"
          className="inline-flex items-center gap-2 text-sm text-primary hover:underline"
        >
          <Mail className="size-4" />
          support@ownshell.app
        </a>
        <p className="text-xs leading-relaxed text-muted-foreground">
          {t('settings.supportPrivacyNote')}
        </p>
      </section>
      <details className="group/licenses">
        <summary className="flex cursor-pointer items-center justify-between gap-2 py-4 text-sm font-medium">
          {t('settings.licenses.title')}
          <ChevronRight className="size-4 text-muted-foreground group-open/licenses:rotate-90" />
        </summary>
        <LicensesTab />
      </details>
    </div>
  );
}
