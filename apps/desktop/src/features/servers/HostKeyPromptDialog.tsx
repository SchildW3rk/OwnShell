import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Modal } from '@ownshell/ui';

import type { HostKeyPrompt } from '../../../electron/preload/core';

/** Shows unknown SSH host keys one at a time; the connection waits until the user decides. */
export const HostKeyPromptHost: React.FC = () => {
  const { t } = useTranslation();
  const [queue, setQueue] = useState<HostKeyPrompt[]>([]);
  const queueRef = useRef(queue);
  queueRef.current = queue;

  useEffect(() => {
    const unsubscribe = window.electronAPI.hosts.onHostKeyPrompt((request) =>
      setQueue((current) => [...current, request])
    );
    // The connection ended or the prompt timed out: a late click must not trust anything.
    const unsubscribeClosed = window.electronAPI.hosts.onHostKeyPromptClosed((requestId) =>
      setQueue((current) => current.filter((request) => request.requestId !== requestId))
    );
    // Leaving the main screen (lock) refuses whatever is still waiting.
    return () => {
      unsubscribe();
      unsubscribeClosed();
      for (const request of queueRef.current) {
        void window.electronAPI.hosts.answerHostKeyPrompt(request.requestId, false);
      }
    };
  }, []);

  const current = queue[0];
  if (!current) return null;

  const answer = (trust: boolean) => {
    void window.electronAPI.hosts.answerHostKeyPrompt(current.requestId, trust);
    setQueue((pending) => pending.filter((request) => request.requestId !== current.requestId));
  };

  return (
    <Modal
      isOpen
      onClose={() => answer(false)}
      title={t('hosts.hostKeyPrompt.title')}
      size="md"
      closeOnBackdrop={false}
      footer={
        <>
          <Button variant="secondary" size="sm" onClick={() => answer(false)}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" size="sm" onClick={() => answer(true)}>
            {t('hosts.hostKeyPrompt.trust')}
          </Button>
        </>
      }
    >
      <div className="space-y-3 text-sm text-muted-foreground">
        <p>
          {t('hosts.hostKeyPrompt.unknown', { label: current.label, address: current.address })}
        </p>
        <div>
          <span className="block text-xs font-medium text-foreground mb-1">
            {t('hosts.hostKeyPrompt.fingerprint')}
          </span>
          <code className="block break-all select-text rounded bg-secondary px-2 py-1.5 text-xs text-foreground">
            {current.fingerprint}
          </code>
        </div>
        <p>{t('hosts.hostKeyPrompt.compare')}</p>
      </div>
    </Modal>
  );
};
