import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@ownshell/ui';

interface Question {
  message: string;
  action?: string;
  alternative?: string;
}

// Escape and unmount always cancel. A second explicit choice is used for Compose volumes.
export function useConfirmation() {
  const { t } = useTranslation();
  const [question, setQuestion] = useState<Question>();
  const element = useRef<HTMLDialogElement>(null);
  const resolve = useRef<((answer: boolean | null) => void) | undefined>(undefined);
  const ask = useCallback((message: string, action?: string, alternative?: string) => {
    if (resolve.current) return Promise.resolve(null);
    return new Promise<boolean | null>((finish) => {
      resolve.current = finish;
      setQuestion({ message, action, alternative });
    });
  }, []);
  const answer = (value: boolean | null) => {
    resolve.current?.(value);
    resolve.current = undefined;
    setQuestion(undefined);
  };
  useLayoutEffect(() => {
    const dialog = element.current;
    if (!dialog) return;
    dialog.showModal();
    return () => dialog.close();
  }, [question]);
  useLayoutEffect(
    () => () => {
      resolve.current?.(null);
      resolve.current = undefined;
    },
    []
  );
  const confirmation = question && (
    <dialog
      ref={element}
      className="shell-dialog m-auto w-full max-w-[26rem] bg-card text-foreground backdrop:bg-black/60 backdrop:backdrop-blur-sm"
      aria-label={t('common.confirmAction')}
      onCancel={(event) => {
        event.preventDefault();
        answer(null);
      }}
      onKeyDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
    >
      <header className="border-b border-border px-5 py-3.5">
        <h2 className="font-semibold">{t('common.confirmAction')}</h2>
      </header>
      <p className="max-h-[55vh] overflow-auto px-5 py-5 text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">
        {question.message}
      </p>
      <footer className="flex flex-wrap justify-end gap-2 border-t border-border px-5 py-3">
        <Button type="button" variant="secondary" size="sm" onClick={() => answer(null)}>
          {t('common.cancel')}
        </Button>
        {question.alternative && (
          <Button type="button" variant="secondary" size="sm" onClick={() => answer(false)}>
            {question.alternative}
          </Button>
        )}
        <Button
          type="button"
          variant={question.action && !question.alternative ? 'primary' : 'danger'}
          size="sm"
          onClick={() => answer(true)}
        >
          {question.action ?? t('common.delete')}
        </Button>
      </footer>
    </dialog>
  );
  return { ask, confirmation };
}
