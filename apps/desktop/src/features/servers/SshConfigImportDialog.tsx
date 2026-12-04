import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import toast from 'react-hot-toast';
import { create } from 'zustand';
import { Loader2 } from 'lucide-react';
import { Button, Modal, Select } from '@ownshell/ui';
import type { KeysTable } from '@ownshell/core';

import type {
  SshConfigPreview,
  SshKeyChoice,
  SshKeyFileInfo,
} from '../../../electron/preload/ssh-config';
import { useHostStore } from '../../stores/useHostStore';

// Matches DEFAULT_KEY_GROUP in electron/ipc/ssh-config.ts.
const DEFAULT_KEY_GROUP = 'default';

export const useSshImportStore = create<{ isOpen: boolean; open: () => void; close: () => void }>(
  (set) => ({
    isOpen: false,
    open: () => set({ isOpen: true }),
    close: () => set({ isOpen: false }),
  })
);

type Preview = Extract<SshConfigPreview, { found: true }>;

const basename = (path: string) => path.split('/').pop() ?? path;
/** Shows paths under the home folder as ~/..., derived from where the config was found. */
const tildify = (path: string, configPath: string) => {
  const home = configPath.replace(/\/\.ssh\/config$/, '');
  return path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
};

export const SshConfigImportDialogHost: React.FC = () => {
  const isOpen = useSshImportStore((state) => state.isOpen);
  const close = useSshImportStore((state) => state.close);
  // Leaving the main screen (lock) closes the dialog.
  useEffect(() => () => useSshImportStore.getState().close(), []);
  return isOpen ? <SshConfigImportDialog onClose={close} /> : null;
};

const SshConfigImportDialog: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const { t } = useTranslation();
  const hosts = useHostStore((state) => state.hosts);
  const loadHosts = useHostStore((state) => state.loadHosts);
  const [preview, setPreview] = useState<SshConfigPreview | null>(null);
  const [vaultKeys, setVaultKeys] = useState<KeysTable[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [passphrases, setPassphrases] = useState<Record<string, string>>({});
  const [importing, setImporting] = useState(false);

  const isExisting = (entry: Preview['entries'][number]) =>
    hosts.some(
      (host) =>
        host.hostname === entry.hostname && host.port === entry.port && host.username === entry.user
    );

  useEffect(() => {
    let active = true;
    Promise.all([window.electronAPI.sshConfig.preview(), window.electronAPI.keys.getAll()]).then(
      ([result, keys]) => {
        if (!active) return;
        setPreview(result);
        setVaultKeys(Array.isArray(keys) ? keys : []);
        if (result.found) {
          setSelected(new Set(result.entries.filter((e) => !isExisting(e)).map((e) => e.alias)));
        }
      },
      () => {
        if (!active) return;
        toast.error(t('sshImport.loadFailed'));
        onClose();
      }
    );
    return () => {
      active = false;
    };
    // Only on open; existing hosts are read once for the default selection.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const groups = useMemo(() => {
    if (!preview?.found) return [];
    const ids = [
      ...new Set(
        preview.entries
          .filter((entry) => selected.has(entry.alias))
          .map((entry) => entry.identityFile ?? DEFAULT_KEY_GROUP)
      ),
    ];
    return ids.map((id) => {
      const files: SshKeyFileInfo[] =
        id === DEFAULT_KEY_GROUP
          ? preview.defaultKeys
          : preview.keyFiles.filter((file) => file.path === id);
      const importable = files.filter(
        (file) => file.status === 'ok' || file.status === 'encrypted'
      );
      const options = [
        ...importable.map((file) => ({
          value: `file:${file.path}`,
          label: t('sshImport.importFile', { name: basename(file.path) }),
        })),
        ...vaultKeys.map((key) => ({
          value: `vault:${key.id}`,
          label: t('sshImport.useVaultKey', { name: key.label }),
        })),
        { value: 'none', label: t('sshImport.noKey') },
      ];
      const fallback = importable.find((file) => file.status === 'ok') ?? importable[0];
      return { id, files, options, defaultValue: fallback ? `file:${fallback.path}` : 'none' };
    });
  }, [preview, selected, vaultKeys, t]);

  const choiceFor = (group: (typeof groups)[number]) => choices[group.id] ?? group.defaultValue;
  const encryptedChoice = (group: (typeof groups)[number]) => {
    const value = choiceFor(group);
    return (
      value.startsWith('file:') &&
      group.files.find((file) => `file:${file.path}` === value)?.status === 'encrypted'
    );
  };

  const handleImport = async () => {
    if (!preview?.found || selected.size === 0) return;
    const keyChoices: Record<string, SshKeyChoice> = {};
    for (const group of groups) {
      const value = choiceFor(group);
      keyChoices[group.id] = value.startsWith('file:')
        ? { mode: 'file', path: value.slice(5), passphrase: passphrases[group.id] || undefined }
        : value.startsWith('vault:')
          ? { mode: 'vault', keyId: value.slice(6) }
          : { mode: 'none' };
    }
    setImporting(true);
    try {
      const result = await window.electronAPI.sshConfig.import([...selected], keyChoices);
      await loadHosts();
      toast.success(t('sshImport.done', { hosts: result.hosts, keys: result.keys }));
      if (result.keyErrors.length > 0) {
        toast.error(t('sshImport.keyErrors', { files: result.keyErrors.map(basename).join(', ') }));
      }
      if (result.withoutKey > 0) toast(t('sshImport.withoutKey', { count: result.withoutKey }));
      if (result.unresolvedJumps > 0)
        toast(t('sshImport.unresolvedJumps', { count: result.unresolvedJumps }));
      onClose();
    } catch {
      toast.error(t('sshImport.failed'));
    } finally {
      setImporting(false);
    }
  };

  const toggle = (alias: string) =>
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(alias)) next.delete(alias);
      else next.add(alias);
      return next;
    });

  return (
    <Modal
      isOpen
      onClose={onClose}
      title={t('sshImport.title')}
      size="lg"
      footer={
        <>
          <Button type="button" variant="secondary" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button
            type="button"
            onClick={() => void handleImport()}
            disabled={!preview?.found || selected.size === 0 || importing}
          >
            {t('sshImport.import', { count: selected.size })}
          </Button>
        </>
      }
    >
      {!preview ? (
        <div className="flex justify-center py-8">
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
        </div>
      ) : !preview.found ? (
        <p className="text-sm text-muted-foreground">
          {t('sshImport.notFound', { path: preview.path })}
        </p>
      ) : preview.entries.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {t('sshImport.empty', { path: preview.path })}
        </p>
      ) : (
        <div className="space-y-4">
          <p className="text-sm text-muted-foreground">
            {t('sshImport.description', { path: tildify(preview.path, preview.path) })}
          </p>
          {(preview.skippedIncludes > 0 || preview.skippedMatchBlocks > 0) && (
            <p className="text-xs text-warning">{t('sshImport.skippedBlocks')}</p>
          )}
          <ul className="max-h-64 divide-y divide-border overflow-y-auto rounded border border-border">
            {preview.entries.map((entry) => {
              const existing = isExisting(entry);
              return (
                <li key={entry.alias}>
                  <label className="flex cursor-pointer items-center gap-3 px-3 py-2 text-sm hover:bg-muted/40">
                    <input
                      type="checkbox"
                      checked={selected.has(entry.alias)}
                      onChange={() => toggle(entry.alias)}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="font-medium text-foreground">{entry.alias}</span>
                      <span className="ml-2 font-mono text-xs text-muted-foreground">
                        {entry.user}@{entry.hostname}:{entry.port}
                      </span>
                      {entry.proxyJump && (
                        <span className="ml-2 text-xs text-muted-foreground">
                          {t('sshImport.via', { host: entry.proxyJump })}
                          {entry.multiHopJump && ` ${t('sshImport.firstHopOnly')}`}
                        </span>
                      )}
                    </span>
                    {existing && (
                      <span className="text-xs text-muted-foreground">
                        {t('sshImport.alreadyAdded')}
                      </span>
                    )}
                  </label>
                </li>
              );
            })}
          </ul>

          {groups.length > 0 && (
            <div className="space-y-2">
              <h3 className="text-sm font-medium text-foreground">{t('sshImport.keysTitle')}</h3>
              <p className="text-xs text-muted-foreground">{t('sshImport.keysHint')}</p>
              {groups.map((group) => (
                <div key={group.id} className="flex flex-wrap items-center gap-2">
                  <span
                    className="min-w-0 flex-1 truncate font-mono text-xs text-foreground"
                    title={group.id}
                  >
                    {group.id === DEFAULT_KEY_GROUP
                      ? t('sshImport.defaultKeys')
                      : tildify(group.id, preview.path)}
                    {group.files.length === 0 || group.files.every((f) => f.status === 'missing')
                      ? ` (${t('sshImport.fileMissing')})`
                      : ''}
                  </span>
                  <Select
                    className="w-64"
                    aria-label={t('sshImport.keyFor', {
                      name:
                        group.id === DEFAULT_KEY_GROUP
                          ? t('sshImport.defaultKeys')
                          : basename(group.id),
                    })}
                    value={choiceFor(group)}
                    onChange={(event) => setChoices({ ...choices, [group.id]: event.target.value })}
                    options={group.options}
                  />
                  {encryptedChoice(group) && (
                    <input
                      type="password"
                      autoComplete="off"
                      value={passphrases[group.id] ?? ''}
                      onChange={(event) =>
                        setPassphrases({ ...passphrases, [group.id]: event.target.value })
                      }
                      placeholder={t('sshImport.passphrase')}
                      aria-label={t('sshImport.passphrase')}
                      className="h-8 w-48 rounded border border-border bg-background px-2 text-sm"
                    />
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </Modal>
  );
};
