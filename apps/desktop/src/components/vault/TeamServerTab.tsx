import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import toast from 'react-hot-toast';
import { Copy, KeyRound, RefreshCw, Search, Server, Share2, TriangleAlert, UserPlus, Users } from 'lucide-react';
import { Button, ConfirmDialog, FormField, FormInput, Modal, Select } from '@ownshell/ui';

import type { DiscoveredHub, HubMembers, HubTeam, TeamPermission } from '../../../electron/preload/team-hub';
import { QrCode } from '../../features/servers/MobileExportDialog';
import { ShareDialog, teamErrorKey, useResultToast } from './TeamVaultsTab';

const NS = 'teamServer' as const;
type MemberPermission = TeamPermission;
const PERMISSIONS: MemberPermission[] = ['read', 'write', 'delete', 'admin'];
type Target = { url: string; fp: string; name: string; claimed: boolean; teamName: string | null };

/** Set up a new server (owner) or ask to join a team that already runs on it. */
const ConnectDialog: React.FC<{ target: Target; onClose: () => void; onDone: () => void }> = ({ target, onClose, onDone }) => {
  const { t } = useTranslation();
  const [teamName, setTeamName] = useState('');
  const [setupCode, setSetupCode] = useState('');
  const [recoveryCode, setRecoveryCode] = useState('');
  const [restoring, setRestoring] = useState(false);
  const [busy, setBusy] = useState(false);
  const setup = !target.claimed;
  const missing = setup ? !teamName.trim() || !setupCode.trim() : restoring && !recoveryCode.trim();

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy || missing) return;
    setBusy(true);
    try {
      if (setup) {
        await window.electronAPI.teamHub.claim({ url: target.url, fp: target.fp, setupCode, teamName: teamName.trim() });
        toast.success(t(`${NS}.created`));
      } else if (restoring) {
        await window.electronAPI.teamHub.restore({ url: target.url, fp: target.fp, code: recoveryCode });
        toast.success(t(`${NS}.restored`));
      } else {
        await window.electronAPI.teamHub.join({ url: target.url, fp: target.fp });
      }
      onDone();
    } catch (error) {
      toast.error(t(teamErrorKey(error, NS)));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal isOpen onClose={onClose} title={t(setup ? `${NS}.setupTitle` : restoring ? `${NS}.restoreTitle` : `${NS}.joinTitle`, { name: target.teamName ?? target.name })} size="md">
      <form className="space-y-4" onSubmit={(event) => void submit(event)}>
        <p className="text-sm text-muted-foreground">{t(setup ? `${NS}.setupHint` : restoring ? `${NS}.restoreHint` : `${NS}.joinHint`)}</p>
        <p className="truncate font-mono text-xs text-muted-foreground" title={target.url}>{target.url}</p>
        {setup && (
          <>
            <FormField label={t(`${NS}.teamName`)}>
              <FormInput aria-label={t(`${NS}.teamName`)} value={teamName} maxLength={100} placeholder={t(`${NS}.teamNamePlaceholder`)} onChange={(e) => setTeamName(e.target.value)} autoFocus />
            </FormField>
            <FormField label={t(`${NS}.setupCode`)} hint={t(`${NS}.setupCodeHint`)}>
              <FormInput aria-label={t(`${NS}.setupCode`)} value={setupCode} maxLength={40} placeholder="XXXX-XXXX-XXXX-XXXX" className="font-mono" onChange={(e) => setSetupCode(e.target.value)} autoComplete="off" />
            </FormField>
          </>
        )}
        {restoring && (
          <FormField label={t(`${NS}.recoveryCode`)}>
            <FormInput aria-label={t(`${NS}.recoveryCode`)} value={recoveryCode} maxLength={80} placeholder="XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX" className="font-mono" onChange={(e) => setRecoveryCode(e.target.value)} autoComplete="off" autoFocus />
          </FormField>
        )}
        <div className="flex flex-wrap items-center justify-end gap-2">
          {!setup && (
            <Button type="button" variant="ghost" size="sm" className="mr-auto" onClick={() => setRestoring(!restoring)}>
              {t(restoring ? `${NS}.joinInstead` : `${NS}.restoreInstead`)}
            </Button>
          )}
          <Button type="button" variant="secondary" onClick={onClose}>{t('common.cancel')}</Button>
          <Button type="submit" disabled={busy || missing}>{t(setup ? `${NS}.setup` : restoring ? `${NS}.restore` : `${NS}.join`)}</Button>
        </div>
      </form>
    </Modal>
  );
};

const MembersDialog: React.FC<{ team: HubTeam; onClose: () => void }> = ({ team, onClose }) => {
  const { t } = useTranslation();
  const [data, setData] = useState<HubMembers | null>(null);
  const [choice, setChoice] = useState<Record<string, MemberPermission>>({});
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState<{ device: string; name: string } | null>(null);
  const [recovery, setRecovery] = useState<string | null>(null);

  const createRecovery = async () => {
    try {
      setRecovery((await window.electronAPI.teamHub.recoveryCode(team.id)).code);
    } catch (error) {
      toast.error(t(teamErrorKey(error, NS)));
    }
  };

  const activateRecovery = async () => {
    if (!recovery) return;
    setBusy(true);
    try {
      if (!await window.electronAPI.teamHub.activateRecoveryCode(team.id, recovery)) return;
      setRecovery(null);
      toast.success(t(`${NS}.recoveryActivated`));
      await reload();
    } catch (error) {
      toast.error(t(teamErrorKey(error, NS)));
    } finally {
      setBusy(false);
    }
  };

  const reload = useCallback(
    () => window.electronAPI.teamHub.members(team.id).then(setData).catch((error) => toast.error(t(teamErrorKey(error, NS)))),
    [team.id, t]
  );
  useEffect(() => {
    void reload();
    const timer = setInterval(() => void reload(), 5000); // new requests show up while this is open
    return () => clearInterval(timer);
  }, [reload]);

  const act = async (action: Parameters<typeof window.electronAPI.teamHub.admin>[1]) => {
    setBusy(true);
    try {
      if (!await window.electronAPI.teamHub.admin(team.id, action)) return;
      toast.success(t(`${NS}.saved`));
      await reload();
    } catch (error) {
      toast.error(t(teamErrorKey(error, NS)));
    } finally {
      setBusy(false);
    }
  };

  const permissionOptions = PERMISSIONS.map((value) => ({ value, label: t(`${NS}.permissions.${value}`) }));

  return (
    <Modal isOpen onClose={onClose} title={t(`${NS}.membersTitle`, { name: team.name })} size="xl">
      {!data ? null : (
        <div className="space-y-5">
          {data.isAdmin && data.requests.length > 0 && (
            <section className="space-y-2">
              <h3 className="text-sm font-medium text-foreground">{t(`${NS}.requests`)}</h3>
              <p className="text-xs text-muted-foreground">{t(`${NS}.requestsHint`)}</p>
              <ul className="divide-y divide-border rounded border border-border">
                {data.requests.map((request) => (
                  <li key={request.device} className="flex flex-wrap items-center gap-3 px-3 py-2">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm text-foreground">{request.name}</p>
                      <p className="font-mono text-base tracking-wider text-foreground" aria-label={t(`${NS}.code`)}>{request.code}</p>
                    </div>
                    <Select
                      className="w-40"
                      aria-label={t(`${NS}.permission`)}
                      value={choice[request.device] ?? 'read'}
                      onChange={(e) => setChoice({ ...choice, [request.device]: e.target.value as MemberPermission })}
                      options={permissionOptions}
                    />
                    <Button size="sm" disabled={busy} onClick={() => void act({ type: 'approve', device: request.device, permission: choice[request.device] ?? 'read', code: request.code })}>
                      {t(`${NS}.approve`)}
                    </Button>
                    <Button size="sm" variant="ghost" disabled={busy} onClick={() => void act({ type: 'reject', device: request.device })}>
                      {t(`${NS}.reject`)}
                    </Button>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section className="space-y-2">
            <h3 className="text-sm font-medium text-foreground">{t(`${NS}.members`)}</h3>
            <ul className="divide-y divide-border rounded border border-border">
              {data.members.map((member) => (
                <li key={member.device} className="flex flex-wrap items-center gap-3 px-3 py-2">
                  <p className="min-w-0 flex-1 truncate text-sm text-foreground">
                    {member.name}
                    {member.self && <span className="ml-2 text-xs text-muted-foreground">{t(`${NS}.thisMac`)}</span>}
                  </p>
                  {data.isAdmin && !member.self ? (
                    <>
                      <Select
                        className="w-40"
                        aria-label={t(`${NS}.permissionOf`, { name: member.name })}
                        value={member.permission}
                        disabled={busy}
                        onChange={(e) => void act({ type: 'permission', device: member.device, permission: e.target.value as MemberPermission })}
                        options={permissionOptions}
                      />
                      <Button size="sm" variant="ghost" disabled={busy} onClick={() => setRemoving(member)}>{t(`${NS}.remove`)}</Button>
                    </>
                  ) : (
                    <span className="text-xs text-muted-foreground">{t(`${NS}.permissions.${member.permission}`)}</span>
                  )}
                </li>
              ))}
            </ul>
            {data.isAdmin && <p className="text-xs text-muted-foreground">{t(`${NS}.permissionsHint`)}</p>}
          </section>

          {data.isAdmin && (
            <section className="space-y-2 rounded border border-border p-3">
              <h3 className="flex items-center gap-2 text-sm font-medium text-foreground">
                <KeyRound className="h-4 w-4 text-muted-foreground" />
                {t(`${NS}.recoveryTitle`)}
              </h3>
              {recovery ? (
                <>
                  <p className="text-xs text-warning">{t(`${NS}.recoveryShown`)}</p>
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="select-all break-all font-mono text-base tracking-wider text-foreground" aria-label={t(`${NS}.recoveryCode`)}>{recovery}</p>
                    <Button
                      variant="secondary"
                      size="sm"
                      className="shrink-0 gap-1.5"
                      onClick={() => void navigator.clipboard.writeText(recovery).then(() => toast.success(t(`${NS}.copied`)))}
                    >
                      <Copy className="h-4 w-4" />
                      {t(`${NS}.copy`)}
                    </Button>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" disabled={busy} onClick={() => void activateRecovery()}>{t(`${NS}.recoveryActivate`)}</Button>
                    <Button size="sm" variant="ghost" disabled={busy} onClick={() => setRecovery(null)}>{t('common.cancel')}</Button>
                  </div>
                </>
              ) : (
                <p className={`text-xs ${data.hasRecovery ? 'text-muted-foreground' : 'text-warning'}`}>
                  {t(data.hasRecovery ? `${NS}.recoveryReady` : `${NS}.recoveryMissing`)}
                </p>
              )}
              {!recovery && (
                <Button size="sm" variant={data.hasRecovery ? 'secondary' : 'primary'} disabled={busy} onClick={() => void createRecovery()}>
                  {t(data.hasRecovery ? `${NS}.recoveryReplace` : `${NS}.recoveryCreate`)}
                </Button>
              )}
            </section>
          )}

          {data.isAdmin && (
            <section className="flex flex-wrap items-start gap-4 rounded border border-border p-3">
              <QrCode text={data.invite} label={t(`${NS}.inviteQr`)} />
              <div className="min-w-0 flex-1 space-y-2">
                <h3 className="text-sm font-medium text-foreground">{t(`${NS}.invite`)}</h3>
                <p className="text-xs text-muted-foreground">{t(`${NS}.inviteHint`)}</p>
                <div className="flex gap-2">
                  <div className="min-w-0 flex-1">
                    <FormInput readOnly aria-label={t(`${NS}.inviteLink`)} value={data.invite} className="font-mono text-xs" />
                  </div>
                  <Button
                    variant="secondary"
                    size="sm"
                    className="shrink-0 gap-1.5"
                    onClick={() => void navigator.clipboard.writeText(data.invite).then(() => toast.success(t(`${NS}.copied`)))}
                  >
                    <Copy className="h-4 w-4" />
                    {t(`${NS}.copy`)}
                  </Button>
                </div>
              </div>
            </section>
          )}
          <div className="flex justify-end">
            <Button onClick={onClose}>{t('teamVaults.done')}</Button>
          </div>
        </div>
      )}
      <ConfirmDialog
        isOpen={removing !== null}
        title={t(`${NS}.removeTitle`, { name: removing?.name ?? '' })}
        message={t(`${NS}.removeMessage`)}
        confirmLabel={t(`${NS}.remove`)}
        cancelLabel={t('common.cancel')}
        variant="danger"
        onConfirm={() => {
          if (removing) void act({ type: 'remove', device: removing.device });
          setRemoving(null);
        }}
        onCancel={() => setRemoving(null)}
      />
    </Modal>
  );
};

export const TeamServerTab: React.FC = () => {
  const { t, i18n } = useTranslation();
  const showResult = useResultToast(NS);
  const [teams, setTeams] = useState<HubTeam[] | null>(null);
  const [folders, setFolders] = useState<Array<{ id: string; name: string }>>([]);
  const [found, setFound] = useState<DiscoveredHub[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [address, setAddress] = useState('');
  const [target, setTarget] = useState<Target | null>(null);
  const [sharing, setSharing] = useState<HubTeam | null>(null);
  const [managing, setManaging] = useState<HubTeam | null>(null);
  const [leaving, setLeaving] = useState<HubTeam | null>(null);
  const [syncing, setSyncing] = useState<string | null>(null);

  const reload = useCallback(async () => {
    const [hubTeams, folderTeams] = await Promise.all([
      window.electronAPI.teamHub.list().catch(() => []),
      window.electronAPI.teamVaults.list().catch(() => []),
    ]);
    setTeams(hubTeams);
    setFolders(folderTeams);
  }, []);

  const search = useCallback(async () => {
    setSearching(true);
    try {
      setFound(await window.electronAPI.teamHub.discover());
    } finally {
      setSearching(false);
    }
  }, []);

  useEffect(() => {
    void reload();
    void search();
    return window.electronAPI.teamVaults.onChanged(() => void reload());
  }, [reload, search]);

  // While a request waits for approval, check every few seconds.
  const pending = teams?.filter((team) => team.status === 'pending') ?? [];
  useEffect(() => {
    if (pending.length === 0) return;
    const timer = setInterval(() => {
      for (const team of pending) void window.electronAPI.teamVaults.sync(team.id).then(() => reload()).catch(() => undefined);
    }, 5000);
    return () => clearInterval(timer);
  }, [pending.map((team) => team.id).join(), reload]); // eslint-disable-line react-hooks/exhaustive-deps

  const connectByAddress = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!address.trim()) return;
    try {
      const probe = await window.electronAPI.teamHub.probe(address);
      setTarget({ url: probe.url, fp: probe.fp, name: probe.info.name, claimed: probe.info.claimed, teamName: probe.info.teamName });
    } catch (error) {
      toast.error(t(teamErrorKey(error, NS)));
    }
  };

  const sync = async (team: HubTeam) => {
    setSyncing(team.id);
    try {
      showResult(await window.electronAPI.teamVaults.sync(team.id));
    } catch (error) {
      toast.error(t(teamErrorKey(error, NS)));
    } finally {
      setSyncing(null);
      void reload();
    }
  };

  const leave = async (removeCopies: boolean) => {
    if (!leaving) return;
    try {
      await window.electronAPI.teamVaults.leave(leaving.id, removeCopies);
      await reload();
    } catch (error) {
      toast.error(t(teamErrorKey(error, NS)));
    } finally {
      setLeaving(null);
    }
  };

  if (teams === null) return null;
  const joinedUrls = new Set(teams.map((team) => team.url));
  const newServers = (found ?? []).filter((hub) => !joinedUrls.has(hub.url));
  const can = (team: HubTeam, need: MemberPermission) => {
    const rank = { read: 0, write: 1, delete: 2, admin: 3 };
    return team.status === 'member' && !!team.permission && rank[team.permission] >= rank[need];
  };

  return (
    <div className="h-full space-y-6 overflow-y-auto p-4">
      <p className="max-w-3xl text-sm text-muted-foreground">{t(`${NS}.description`)}</p>

      {teams.length > 0 && (
        <ul className="space-y-3">
          {teams.map((team) => (
            <li key={team.id} className="rounded border border-border bg-secondary p-4">
              <div className="flex flex-wrap items-center gap-3">
                <Users className="h-4 w-4 text-muted-foreground" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-foreground">
                    {team.name}
                    {team.permission && <span className="ml-2 text-xs font-normal text-muted-foreground">{t(`${NS}.permissions.${team.permission}`)}</span>}
                  </p>
                  <p className="truncate font-mono text-xs text-muted-foreground" title={team.url}>{team.url}</p>
                  {team.status === 'member' && (
                    <p className="text-xs text-muted-foreground">
                      {team.last_synced_at
                        ? t('teamVaults.lastSync', { time: new Date(team.last_synced_at).toLocaleString(i18n.language) })
                        : t('teamVaults.neverSynced')}
                    </p>
                  )}
                  {team.last_error && team.status === 'member' && <p className="text-xs text-destructive" role="alert">{t(teamErrorKey(team.last_error, NS))}</p>}
                </div>
                {team.status === 'member' && (
                  <>
                    <Button variant="secondary" size="sm" className="gap-1.5" disabled={!can(team, 'write')} onClick={() => setSharing(team)}>
                      <Share2 className="h-4 w-4" />
                      {t(`${NS}.chooseItems`)}
                    </Button>
                    <Button variant="secondary" size="sm" className="gap-1.5" onClick={() => setManaging(team)}>
                      <UserPlus className="h-4 w-4" />
                      {t(`${NS}.manageMembers`)}
                    </Button>
                    <Button variant="secondary" size="sm" className="gap-1.5" disabled={syncing === team.id} onClick={() => void sync(team)}>
                      <RefreshCw className={`h-4 w-4 ${syncing === team.id ? 'animate-spin' : ''}`} />
                      {t('teamVaults.syncNow')}
                    </Button>
                  </>
                )}
                <Button variant="ghost" size="sm" onClick={() => setLeaving(team)}>{t(`${NS}.leave`)}</Button>
              </div>
              {team.status === 'pending' && (
                <div className="mt-3 space-y-1">
                  <p className="text-sm text-foreground">{t(`${NS}.pending`)}</p>
                  <p className="font-mono text-2xl tracking-widest text-foreground" aria-label={t(`${NS}.code`)}>{team.joinCode}</p>
                </div>
              )}
              {team.status === 'member' && team.isAdmin && !team.hasRecovery && (
                <div className="mt-3 flex flex-wrap items-center gap-2 text-sm text-warning">
                  <TriangleAlert className="h-4 w-4 shrink-0" />
                  <span className="min-w-0 flex-1">{t(`${NS}.recoveryMissing`)}</span>
                  <Button size="sm" variant="secondary" onClick={() => setManaging(team)}>{t(`${NS}.recoveryCreate`)}</Button>
                </div>
              )}
              {team.status === 'removed' && <p className="mt-3 text-sm text-warning">{t(`${NS}.removed`)}</p>}
              {team.status === 'needs-join' && <p className="mt-3 text-sm text-warning">{t(`${NS}.needsJoin`)}</p>}
            </li>
          ))}
        </ul>
      )}

      <section className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-medium text-foreground">{t(`${NS}.found`)}</h3>
          <Button variant="ghost" size="sm" className="gap-1.5" disabled={searching} onClick={() => void search()}>
            <Search className={`h-4 w-4 ${searching ? 'animate-pulse' : ''}`} />
            {t(`${NS}.searchAgain`)}
          </Button>
        </div>
        {newServers.length === 0 ? (
          <p className="text-xs text-muted-foreground">{t(searching ? `${NS}.searching` : teams?.length ? `${NS}.noOthers` : `${NS}.noneFound`)}</p>
        ) : (
          <ul className="divide-y divide-border rounded border border-border">
            {newServers.map((hub) => (
              <li key={hub.fp} className="flex flex-wrap items-center gap-3 px-3 py-2">
                <Server className="h-4 w-4 text-muted-foreground" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm text-foreground">{hub.teamName ?? hub.name}</p>
                  <p className="truncate font-mono text-xs text-muted-foreground">
                    {hub.url}
                    {!hub.claimed && <span className="ml-2 font-sans">{t(`${NS}.notSetUp`)}</span>}
                  </p>
                </div>
                <Button size="sm" onClick={() => setTarget(hub)}>{t(hub.claimed ? `${NS}.join` : `${NS}.setup`)}</Button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <form className="max-w-2xl space-y-2 border-t border-border pt-4" onSubmit={(event) => void connectByAddress(event)}>
        <h3 className="text-sm font-medium text-foreground">{t(`${NS}.byAddress`)}</h3>
        <p className="text-xs text-muted-foreground">{t(`${NS}.byAddressHint`)}</p>
        <div className="flex max-w-xl gap-2">
          <div className="min-w-0 flex-1">
            <FormInput aria-label={t(`${NS}.address`)} value={address} placeholder="10.0.0.5 · ownshell-team://…" className="font-mono text-xs" onChange={(e) => setAddress(e.target.value)} />
          </div>
          <Button type="submit" variant="secondary" disabled={!address.trim()}>{t(`${NS}.connect`)}</Button>
        </div>
      </form>

      {target && <ConnectDialog target={target} onClose={() => setTarget(null)} onDone={() => { setTarget(null); void reload(); void search(); }} />}
      {sharing && (
        <ShareDialog team={sharing} teams={[...teams, ...folders]} ns={NS} canAdd={can(sharing, 'write')} canRemove={can(sharing, 'delete')} onClose={() => { setSharing(null); void reload(); }} />
      )}
      {managing && <MembersDialog team={managing} onClose={() => { setManaging(null); void reload(); }} />}
      <ConfirmDialog
        isOpen={leaving !== null}
        title={t(`${NS}.leaveTitle`, { name: leaving?.name ?? '' })}
        message={t(leaving?.isAdmin ? `${NS}.leaveOwnerMessage` : `${NS}.leaveMessage`)}
        variant={leaving?.isAdmin ? 'danger' : 'default'}
        confirmLabel={t(`${NS}.leave`)}
        cancelLabel={t('common.cancel')}
        onConfirm={() => void leave(false)}
        onCancel={() => setLeaving(null)}
      />
    </div>
  );
};
