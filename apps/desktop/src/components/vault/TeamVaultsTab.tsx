import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import toast from 'react-hot-toast';
import { AlertTriangle, RefreshCw, Share2, Users } from 'lucide-react';
import { Button, ConfirmDialog, FormField, FormInput, Modal } from '@ownshell/ui';
import { i18n } from '../../i18n';

import type { TeamItemKind, TeamSyncResult, TeamVault } from '../../../electron/preload/team-vaults';

type Items = Awaited<ReturnType<typeof window.electronAPI.teamVaults.items>>;
const KINDS: TeamItemKind[] = ['host', 'key', 'snippet', 'credential'];

/** Texts of device sync ('teamVaults') or the team server ('teamServer'). */
export type TeamTexts = 'teamVaults' | 'teamServer';

/** Main-process errors arrive as "…Error: team:<code>"; unknown codes are shown generically. */
export function teamErrorKey(error: unknown, ns: TeamTexts = 'teamVaults'): string {
  const code = /team:([a-z-]+)/.exec(error instanceof Error ? error.message : String(error ?? ''))?.[1];
  return code && i18n.exists(`${ns}.errors.${code}`) ? `${ns}.errors.${code}` : `${ns}.errors.failed`;
}

export function useResultToast(ns: TeamTexts = 'teamVaults') {
  const { t } = useTranslation();
  return (result: TeamSyncResult) => {
    toast.success(t(`${ns}.synced`, { received: result.received, sent: result.sent, deleted: result.deleted }));
    for (const issue of result.issues.slice(0, 5)) {
      toast(t(`${ns}.issues.${issue.reason}`, { name: issue.label ?? issue.file ?? '' }), { icon: '⚠️' });
    }
  };
}

const TeamForm: React.FC<{ mode: 'create' | 'join'; onClose: () => void; onDone: () => void }> = ({ mode, onClose, onDone }) => {
  const { t } = useTranslation();
  const showResult = useResultToast();
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [busy, setBusy] = useState(false);
  const tooShort = mode === 'create' && password.length > 0 && password.length < 8;
  const mismatch = mode === 'create' && repeat.length > 0 && repeat !== password;
  const ready = password && (mode === 'join' || (name.trim() && password.length >= 8 && repeat === password));

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    try {
      if (mode === 'create') {
        const created = await window.electronAPI.teamVaults.create({ name: name.trim(), password });
        if (!created) return;
        toast.success(t('teamVaults.created'));
      } else {
        const joined = await window.electronAPI.teamVaults.join({ password });
        if (!joined) return;
        showResult(joined.result);
      }
      onDone();
    } catch (error) {
      toast.error(t(teamErrorKey(error)));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal isOpen onClose={onClose} title={t(mode === 'create' ? 'teamVaults.createTitle' : 'teamVaults.joinTitle')} size="md">
      <form className="space-y-4" onSubmit={(event) => void submit(event)}>
        <p className="text-sm text-muted-foreground">{t(mode === 'create' ? 'teamVaults.createHint' : 'teamVaults.joinHint')}</p>
        {mode === 'create' && (
          <FormField label={t('teamVaults.name')}>
            <FormInput aria-label={t('teamVaults.name')} value={name} maxLength={100} placeholder={t('teamVaults.namePlaceholder')} onChange={(e) => setName(e.target.value)} autoFocus />
          </FormField>
        )}
        <FormField label={t('teamVaults.password')} error={tooShort ? t('teamVaults.passwordTooShort') : undefined} hint={mode === 'create' ? t('teamVaults.passwordHint') : undefined}>
          <FormInput type="password" aria-label={t('teamVaults.password')} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
        </FormField>
        {mode === 'create' && (
          <FormField label={t('teamVaults.passwordRepeat')} error={mismatch ? t('teamVaults.passwordMismatch') : undefined}>
            <FormInput type="password" aria-label={t('teamVaults.passwordRepeat')} value={repeat} onChange={(e) => setRepeat(e.target.value)} autoComplete="new-password" />
          </FormField>
        )}
        <p className="text-sm text-muted-foreground">{t('teamShareConfirmation.chooseOnSubmit')}</p>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>{t('common.cancel')}</Button>
          <Button type="submit" disabled={!ready || busy}>{t(mode === 'create' ? 'teamVaults.create' : 'teamVaults.join')}</Button>
        </div>
      </form>
    </Modal>
  );
};

interface TeamRef {
  id: string;
  name: string;
}

export const ShareDialog: React.FC<{
  team: TeamRef;
  teams: TeamRef[];
  onClose: () => void;
  ns?: TeamTexts;
  canAdd?: boolean;
  canRemove?: boolean;
}> = ({ team, teams, onClose, ns = 'teamVaults', canAdd = true, canRemove = true }) => {
  const { t } = useTranslation();
  const [items, setItems] = useState<Items | null>(null);
  const reload = useCallback(() => window.electronAPI.teamVaults.items().then(setItems).catch(() => toast.error(t('teamVaults.errors.failed'))), [t]);
  useEffect(() => void reload(), [reload]);

  const toggle = async (kind: TeamItemKind, id: string, shared: boolean) => {
    try {
      await window.electronAPI.teamVaults.share(kind, id, shared ? null : team.id);
      await reload();
    } catch (error) {
      toast.error(t(teamErrorKey(error, ns)));
    }
  };

  return (
    <Modal isOpen onClose={onClose} title={t(`${ns}.shareTitle`, { name: team.name })} size="xl">
      <div className="space-y-4">
        <p className="text-sm text-muted-foreground">{t(`${ns}.shareHint`)}</p>
        {items &&
          KINDS.map((kind) => (
            <section key={kind} className="space-y-1">
              <h3 className="text-sm font-medium text-foreground">{t(`teamVaults.kinds.${kind}`)}</h3>
              {kind === 'key' && (
                <p className="flex items-start gap-1.5 text-xs text-warning">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  {t(`${ns}.keyWarning`)}
                </p>
              )}
              {items[kind].length === 0 ? (
                <p className="text-xs text-muted-foreground">{t('teamVaults.nothingToShare')}</p>
              ) : (
                <ul className="max-h-48 divide-y divide-border overflow-y-auto rounded border border-border">
                  {items[kind].map((item) => {
                    const other = item.team_vault_id && item.team_vault_id !== team.id ? teams.find((x) => x.id === item.team_vault_id) : undefined;
                    const shared = item.team_vault_id === team.id;
                    return (
                      <li key={item.id}>
                        <label className="flex cursor-pointer items-center gap-2 px-3 py-1.5 text-sm hover:bg-muted/40">
                          <input type="checkbox" checked={shared} disabled={!!other || (shared ? !canRemove : !canAdd)} onChange={() => void toggle(kind, item.id, shared)} />
                          <span className="truncate text-foreground">{item.label}</span>
                          {other && <span className="ml-auto text-xs text-muted-foreground">{t(`${ns}.inOtherTeam`, { name: other.name })}</span>}
                        </label>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          ))}
        <div className="flex justify-end">
          <Button onClick={onClose}>{t('teamVaults.done')}</Button>
        </div>
      </div>
    </Modal>
  );
};

export const TeamVaultsTab: React.FC = () => {
  const { t, i18n } = useTranslation();
  const showResult = useResultToast();
  const [teams, setTeams] = useState<TeamVault[] | null>(null);
  const [form, setForm] = useState<'create' | 'join' | null>(null);
  const [sharing, setSharing] = useState<TeamVault | null>(null);
  const [leaving, setLeaving] = useState<TeamVault | null>(null);
  const [passwords, setPasswords] = useState<Record<string, string>>({});
  const [syncing, setSyncing] = useState<string | null>(null);

  const reload = useCallback(() => window.electronAPI.teamVaults.list().then(setTeams).catch(() => setTeams([])), []);
  useEffect(() => {
    void reload();
    return window.electronAPI.teamVaults.onChanged(() => void reload());
  }, [reload]);

  const sync = async (team: TeamVault) => {
    setSyncing(team.id);
    try {
      showResult(await window.electronAPI.teamVaults.sync(team.id));
    } catch (error) {
      toast.error(t(teamErrorKey(error)));
    } finally {
      setSyncing(null);
      void reload();
    }
  };

  const savePassword = async (team: TeamVault) => {
    try {
      await window.electronAPI.teamVaults.setPassword(team.id, passwords[team.id] ?? '');
      setPasswords({ ...passwords, [team.id]: '' });
      await sync(team);
    } catch (error) {
      toast.error(t(teamErrorKey(error)));
    }
  };

  const leave = async (removeCopies: boolean) => {
    if (!leaving) return;
    try {
      await window.electronAPI.teamVaults.leave(leaving.id, removeCopies);
      await reload();
    } catch (error) {
      toast.error(t(teamErrorKey(error)));
    } finally {
      setLeaving(null);
    }
  };

  if (teams === null) return null;

  return (
    <div className="h-full overflow-y-auto p-4">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <p className="max-w-2xl text-sm text-muted-foreground">{t('teamVaults.description')}</p>
        {teams.length > 0 && <div className="flex gap-2">
          <Button variant="secondary" onClick={() => setForm('join')}>{t('teamVaults.join')}</Button>
          <Button onClick={() => setForm('create')}>{t('teamVaults.create')}</Button>
        </div>}
      </div>

      {teams.length === 0 ? (
        <div className="max-w-3xl divide-y divide-border border-y border-border text-sm">
          <div className="flex flex-wrap items-center justify-between gap-4 py-4">
            <div className="min-w-52 flex-1">
              <h3 className="font-medium">{t('teamVaults.firstMac')}</h3>
              <p className="mt-1 text-xs text-muted-foreground">{t('teamVaults.createHint')}</p>
            </div>
            <Button size="sm" onClick={() => setForm('create')}>{t('teamVaults.setupFolder')}</Button>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-4 py-4">
            <div className="min-w-52 flex-1">
              <h3 className="font-medium">{t('teamVaults.nextMac')}</h3>
              <p className="mt-1 text-xs text-muted-foreground">{t('teamVaults.joinHint')}</p>
            </div>
            <Button size="sm" variant="secondary" onClick={() => setForm('join')}>{t('teamVaults.connectFolder')}</Button>
          </div>
        </div>
      ) : (
        <ul className="space-y-3">
          {teams.map((team) => (
            <li key={team.id} className="rounded border border-border bg-secondary p-4">
              <div className="flex flex-wrap items-center gap-3">
                <Users className="h-4 w-4 text-muted-foreground" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-foreground">{team.name}</p>
                  <p className="truncate font-mono text-xs text-muted-foreground" title={team.folder_path}>{team.folder_path}</p>
                  <p className="text-xs text-muted-foreground">
                    {team.last_synced_at
                      ? t('teamVaults.lastSync', { time: new Date(team.last_synced_at).toLocaleString(i18n.language) })
                      : t('teamVaults.neverSynced')}
                  </p>
                  {team.last_error && <p className="text-xs text-destructive" role="alert">{t(teamErrorKey(team.last_error))}</p>}
                </div>
                <Button variant="secondary" size="sm" className="gap-1.5" disabled={team.needsPassword} onClick={() => setSharing(team)}>
                  <Share2 className="h-4 w-4" />
                  {t('teamVaults.chooseItems')}
                </Button>
                <Button variant="secondary" size="sm" className="gap-1.5" disabled={team.needsPassword || syncing === team.id} onClick={() => void sync(team)}>
                  <RefreshCw className={`h-4 w-4 ${syncing === team.id ? 'animate-spin' : ''}`} />
                  {t('teamVaults.syncNow')}
                </Button>
                <Button variant="ghost" size="sm" onClick={() => setLeaving(team)}>{t('teamVaults.leave')}</Button>
              </div>
              {team.needsPassword && (
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <p className="w-full text-xs text-warning">{t('teamVaults.needsPassword')}</p>
                  <FormInput type="password" className="w-64" aria-label={t('teamVaults.password')} placeholder={t('teamVaults.password')} value={passwords[team.id] ?? ''} onChange={(e) => setPasswords({ ...passwords, [team.id]: e.target.value })} />
                  <Button size="sm" disabled={!passwords[team.id]} onClick={() => void savePassword(team)}>{t('teamVaults.unlock')}</Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      {form && <TeamForm mode={form} onClose={() => setForm(null)} onDone={() => { setForm(null); void reload(); }} />}
      {sharing && <ShareDialog team={sharing} teams={teams} onClose={() => setSharing(null)} />}
      <ConfirmDialog
        isOpen={leaving !== null}
        title={t('teamVaults.leaveTitle', { name: leaving?.name ?? '' })}
        message={t('teamVaults.leaveMessage')}
        confirmLabel={t('teamVaults.leaveKeep')}
        cancelLabel={t('common.cancel')}
        onConfirm={() => void leave(false)}
        onCancel={() => setLeaving(null)}
      />
    </div>
  );
};
