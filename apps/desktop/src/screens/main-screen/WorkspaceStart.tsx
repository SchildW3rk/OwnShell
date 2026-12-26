import { Cloud, Database, Server, Terminal } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { CommandSearch } from '../../components/CommandSearch';

export interface WorkspaceStartProps {
  onOpenPalette?: () => void;
  onOpenLocalTerminal: () => void;
  onAddHost: () => void;
  onAddDatabase: () => void;
  onAddStorage: () => void;
}

export function WorkspaceStart({
  onOpenPalette,
  onOpenLocalTerminal,
  onAddHost,
  onAddDatabase,
  onAddStorage,
}: WorkspaceStartProps) {
  const { t } = useTranslation();
  const actions = [
    {
      icon: Terminal,
      label: t('welcome.terminal'),
      compact: t('welcome.terminalShort'),
      onClick: onOpenLocalTerminal,
    },
    {
      icon: Server,
      label: t('welcome.addHost'),
      compact: t('welcome.hostShort'),
      onClick: onAddHost,
    },
    {
      icon: Database,
      label: t('welcome.addDatabase'),
      compact: t('welcome.databaseShort'),
      title: t('commandPalette.actions.newDatabase'),
      onClick: onAddDatabase,
    },
    { icon: Cloud, label: t('welcome.addStorage'), compact: 'S3', onClick: onAddStorage },
  ];

  return (
    <main className="workspace-start">
      <svg
        aria-hidden
        className="workspace-grid"
        viewBox="0 0 1000 220"
        preserveAspectRatio="none"
        fill="none"
        stroke="currentColor"
      >
        {/* The floor recedes to a vanishing point above the horizon. */}
        <g className="workspace-grid-lines">
          {Array.from({ length: 41 }, (_, index) => {
            const offset = (index - 20) * 25;
            return <line key={offset} x1={500 + offset} x2={500 + offset * 4} y1="0" y2="220" />;
          })}
          <path d="M0 0H1000 M0 6H1000 M0 14H1000 M0 24H1000 M0 37H1000 M0 53H1000 M0 73H1000 M0 98H1000 M0 130H1000 M0 170H1000 M0 220H1000" />
        </g>
        <path
          className="workspace-trace"
          pathLength="1"
          d="M0 130H292L351 73H550L543 53H801L908 98H1000"
        />
      </svg>

      <div className="workspace-launcher">
        <h1 className="workspace-wordmark">
          <svg viewBox="0 0 32 48" aria-hidden>
            <path d="M3 4 25 24 3 44" fill="none" stroke="currentColor" strokeWidth="7" />
          </svg>
          {t('app.name')}
        </h1>
        <CommandSearch onOpen={onOpenPalette} />
        <div className="workspace-actions">
          {actions.map(({ icon: Icon, label, compact, title = label, onClick }) => (
            <button type="button" onClick={onClick} key={label} title={title} aria-label={title}>
              <Icon aria-hidden className="size-5 shrink-0" strokeWidth={1.7} />
              <span>{label}</span>
              <span className="compact-label">{compact}</span>
            </button>
          ))}
        </div>
      </div>
    </main>
  );
}
