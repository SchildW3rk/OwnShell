import { useLayoutEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Database, ShieldQuestion, X } from 'lucide-react';
import { Button } from '@ownshell/ui';
import type { MongoPrompt } from '../../../electron/preload';

interface Props {
  destination: string;
  language: 'de' | 'en';
  prompt: MongoPrompt;
}

export function MongoDestinationDialog({ destination, language, prompt }: Props) {
  const { t } = useTranslation('common', { lng: language });
  const panel = useRef<HTMLDivElement>(null);
  const cancel = () => prompt.answer(false);

  useLayoutEffect(() => {
    document.title = t('privateDestination.mongoTitle');
    if (panel.current) prompt.ready(panel.current.offsetHeight);
  }, [prompt, t]);

  return (
    <div
      ref={panel}
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="mongo-title"
      aria-describedby="mongo-question mongo-target"
      className="shell-dialog overflow-y-auto bg-card text-card-foreground border border-border rounded-lg"
    >
      <header className="flex items-center gap-3 px-5 py-4 border-b border-border">
        <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-primary/15 text-primary">
          <ShieldQuestion className="size-5" aria-hidden />
        </span>
        <h1 id="mongo-title" className="flex-1 text-lg font-semibold">
          {t('privateDestination.mongoTitle')}
        </h1>
        <button
          type="button"
          aria-label={t('common.close')}
          onClick={cancel}
          className="rounded p-1 text-muted-foreground hover:bg-secondary hover:text-foreground cursor-pointer"
        >
          <X className="size-5" aria-hidden />
        </button>
      </header>
      <div className="px-5 py-4">
        <p id="mongo-question" className="text-sm text-muted-foreground">
          {t('privateDestination.mongodb')}
        </p>
        <div className="mt-3 flex items-start gap-2 rounded-md border border-border bg-secondary/60 px-3 py-2.5">
          <Database className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
          <code
            id="mongo-target"
            dir="ltr"
            className="max-h-28 min-w-0 overflow-y-auto whitespace-pre-wrap break-all text-sm"
          >
            {destination}
          </code>
        </div>
      </div>
      <footer className="flex justify-end gap-2 border-t border-border px-5 py-3">
        <Button size="sm" variant="secondary" autoFocus onClick={cancel}>
          {t('privateDestination.cancel')}
        </Button>
        <Button size="sm" onClick={() => prompt.answer(true)}>
          {t('privateDestination.allow')}
        </Button>
      </footer>
    </div>
  );
}
