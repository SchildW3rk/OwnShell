import { useEffect, useState } from 'react';
import { useTerminalStore } from '../../stores/useTerminalStore';
import { useTunnelStore } from '../../stores/useTunnelStore';
import { connectionPromises } from './runtime';

type FeatureSshStatus = 'idle' | 'connecting' | 'connected' | 'error';

export function useFeatureSshSession(termSessionId: string, enabled: boolean): {
  status: FeatureSshStatus;
  error: string | null;
} {
  const [status, setStatus] = useState<FeatureSshStatus>('idle');
  const [error, setError] = useState<string | null>(null);
  const session = useTerminalStore((state) => state.sessions.find((s) => s.id === termSessionId));
  const setSessionId = useTerminalStore((state) => state.setSessionId);

  useEffect(() => {
    if (!enabled || !session || session.kind !== 'ssh' || !session.host) {
      setStatus('idle');
      setError(null);
      return;
    }

    if (session.sessionId) {
      setStatus('connected');
      setError(null);
      return;
    }

    let cancelled = false;
    const host = session.host;

    async function connectFeatureSession(): Promise<void> {
      setStatus('connecting');
      setError(null);

      try {
        const existingConnection = connectionPromises.get(termSessionId);
        const connectionPromise =
          existingConnection ||
          (async () => {
            const result = await window.electronAPI.ssh.connect({ hostId: host.id });

            if (!result.success) {
              throw new Error(result.error?.message || 'Connection failed');
            }

            return result.sessionId;
          })().finally(() => {
            connectionPromises.delete(termSessionId);
          });

        if (!existingConnection) {
          connectionPromises.set(termSessionId, connectionPromise);
        }

        const sshSessionId = await connectionPromise;
        if (cancelled) return;

        setSessionId(termSessionId, sshSessionId);
        setStatus('connected');
        setError(null);
        useTunnelStore.getState().autoStartTunnels(sshSessionId, host.id);
      } catch (connectError) {
        if (cancelled) return;
        const message = connectError instanceof Error ? connectError.message : 'Connection failed';
        setStatus('error');
        setError(message);
      }
    }

    void connectFeatureSession();

    return () => {
      cancelled = true;
    };
  }, [
    enabled,
    session,
    session?.host,
    session?.sessionId,
    setSessionId,
    termSessionId,
  ]);

  return { status, error };
}
