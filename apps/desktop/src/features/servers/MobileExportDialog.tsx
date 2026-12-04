import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import toast from 'react-hot-toast';
import { create } from 'zustand';
import qrcode from 'qrcode-generator';
import { Copy, Download } from 'lucide-react';
import { Button, Modal } from '@ownshell/ui';

import { matchesQuery } from '../../components/sidebar/savedViews';
import { useHostStore } from '../../stores/useHostStore';
import { isExportable, sshUrl, toSshConfig } from './mobileExport';

export const useMobileExportStore = create<{
  hostIds: string[] | null;
  open: (hostIds?: string[]) => void;
  close: () => void;
}>((set) => ({
  hostIds: null,
  open: (hostIds = []) => set({ hostIds }),
  close: () => set({ hostIds: null }),
}));

export const MobileExportDialogHost: React.FC = () => {
  const hostIds = useMobileExportStore((state) => state.hostIds);
  const close = useMobileExportStore((state) => state.close);
  useEffect(() => () => useMobileExportStore.getState().close(), []);
  return hostIds ? <MobileExportDialog initial={hostIds} onClose={close} /> : null;
};

/** Renders the QR code as SVG rects (dark on white so phones can scan it in dark mode too). */
export const QrCode: React.FC<{ text: string; label: string }> = ({ text, label }) => {
  const cells = useMemo(() => {
    const qr = qrcode(0, 'M');
    qr.addData(text);
    qr.make();
    const count = qr.getModuleCount();
    const dark: Array<[number, number]> = [];
    for (let row = 0; row < count; row += 1) {
      for (let col = 0; col < count; col += 1) if (qr.isDark(row, col)) dark.push([col, row]);
    }
    return { count, dark };
  }, [text]);
  const size = cells.count + 8;
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`-4 -4 ${size} ${size}`}
      className="h-48 w-48 rounded bg-white"
      shapeRendering="crispEdges"
    >
      <rect x={-4} y={-4} width={size} height={size} fill="#fff" />
      {cells.dark.map(([x, y]) => (
        <rect key={`${x}-${y}`} x={x} y={y} width={1} height={1} fill="#000" />
      ))}
    </svg>
  );
};

const MobileExportDialog: React.FC<{ initial: string[]; onClose: () => void }> = ({
  initial,
  onClose,
}) => {
  const { t } = useTranslation();
  const allHosts = useHostStore((state) => state.hosts);
  const hosts = useMemo(
    () =>
      allHosts
        .filter((host) => (host.connection_type ?? 'ssh') === 'ssh')
        .sort((a, b) => a.label.localeCompare(b.label)),
    [allHosts]
  );
  const [selected, setSelected] = useState<Set<string>>(() => new Set(initial));
  const [query, setQuery] = useState('');

  const shown = hosts.filter((host) =>
    matchesQuery(`${host.label} ${host.hostname} ${host.username}`, query.trim())
  );
  const chosen = hosts.filter((host) => selected.has(host.id));
  const config = chosen.some(isExportable) ? toSshConfig(chosen, hosts) : '';
  const skipped = chosen.filter((host) => !isExportable(host));
  const exportable = chosen.length - skipped.length;
  const single = chosen.length === 1 && skipped.length === 0 ? chosen[0] : null;
  const singleUrl = single ? sshUrl(single) : null;

  const toggle = (id: string) =>
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(config);
      toast.success(t('mobileExport.copied'));
    } catch {
      toast.error(t('mobileExport.copyFailed'));
    }
  };

  const download = () => {
    const url = URL.createObjectURL(new Blob([config], { type: 'text/plain' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'ownshell-ssh-config';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  return (
    <Modal isOpen onClose={onClose} title={t('mobileExport.title')} size="xl">
      <div className="space-y-4">
        <p className="text-sm text-muted-foreground">{t('mobileExport.description')}</p>
        <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)]">
          <div className="space-y-2">
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t('sidebar.views.filterPlaceholder')}
              aria-label={t('sidebar.views.filterPlaceholder')}
              className="h-8 w-full rounded border border-border bg-background px-2 text-sm"
            />
            <ul className="max-h-72 divide-y divide-border overflow-y-auto rounded border border-border">
              {shown.length === 0 ? (
                <li className="px-3 py-4 text-center text-xs text-muted-foreground">
                  {t('sidebar.views.noMatches')}
                </li>
              ) : (
                shown.map((host) => (
                  <li key={host.id}>
                    <label className="flex cursor-pointer items-center gap-2 px-3 py-1.5 text-sm hover:bg-muted/40">
                      <input
                        type="checkbox"
                        checked={selected.has(host.id)}
                        onChange={() => toggle(host.id)}
                      />
                      <span className="truncate text-foreground">{host.label}</span>
                      <span className="ml-auto truncate font-mono text-xs text-muted-foreground">
                        {host.username}@{host.hostname}
                      </span>
                    </label>
                  </li>
                ))
              )}
            </ul>
          </div>

          <div className="space-y-3">
            {chosen.length === 0 ? (
              <p className="py-8 text-center text-sm text-muted-foreground">
                {t('mobileExport.pickHosts')}
              </p>
            ) : (
              <>
                {skipped.length > 0 && (
                  <p className="text-xs text-warning" role="alert">
                    {t('mobileExport.skipped', {
                      count: skipped.length,
                      names: skipped.map((host) => host.label).join(', '),
                    })}
                  </p>
                )}
                {single && singleUrl ? (
                  <div className="flex flex-wrap items-center gap-4">
                    <QrCode
                      text={singleUrl}
                      label={t('mobileExport.qrLabel', { name: single.label })}
                    />
                    <div className="min-w-0 flex-1 space-y-1 text-sm">
                      <p className="font-medium text-foreground">{t('mobileExport.scanTitle')}</p>
                      <p className="text-muted-foreground">{t('mobileExport.scanHint')}</p>
                      <code className="block break-all text-xs text-foreground">{singleUrl}</code>
                    </div>
                  </div>
                ) : chosen.length > 1 ? (
                  <p className="text-sm text-muted-foreground">{t('mobileExport.qrSingleOnly')}</p>
                ) : null}
                {exportable > 0 && (
                  <div className="space-y-2">
                    <p className="text-sm font-medium text-foreground">
                      {t('mobileExport.configTitle')}
                    </p>
                    <pre className="max-h-44 overflow-auto rounded border border-border bg-background p-2 font-mono text-xs text-foreground">
                      {config}
                    </pre>
                    <div className="flex justify-end gap-2">
                      <Button
                        size="sm"
                        variant="secondary"
                        className="gap-1.5"
                        onClick={() => void copy()}
                      >
                        <Copy className="h-4 w-4" />
                        {t('mobileExport.copy')}
                      </Button>
                      <Button size="sm" className="gap-1.5" onClick={download}>
                        <Download className="h-4 w-4" />
                        {t('mobileExport.save')}
                      </Button>
                    </div>
                  </div>
                )}
              </>
            )}
            <p className="text-xs text-muted-foreground">{t('mobileExport.noSecrets')}</p>
          </div>
        </div>
      </div>
    </Modal>
  );
};
