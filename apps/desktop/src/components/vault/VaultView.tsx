import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Select } from '@ownshell/ui';
import { vaultPages, type VaultPage } from '../../screens/main-screen/overlayPages';
import { CredentialsTab } from './CredentialsTab';
import { EnvironmentsTab } from './EnvironmentsTab';
import { SSHKeysTab } from './SSHKeysTab';
import { OrphanNotesTab } from './OrphanNotesTab';
import { TeamVaultsTab } from './TeamVaultsTab';
import { TeamServerTab } from './TeamServerTab';

const views = {
  credentials: CredentialsTab,
  environments: EnvironmentsTab,
  'ssh-keys': SSHKeysTab,
  'team-server': TeamServerTab,
  'team-vaults': TeamVaultsTab,
  'orphan-notes': OrphanNotesTab,
};

export function VaultView({ page }: { page?: VaultPage }) {
  const { t } = useTranslation();
  // Standalone workspace panes can be open alongside another sidebar section.
  const [localPage, setLocalPage] = useState<VaultPage>(vaultPages[0]);
  const View = views[(page ?? localPage).id];
  return (
    <div className="flex h-full flex-col bg-background">
      {!page && (
        <div className="p-2 border-b border-border">
          <Select
            aria-label={t('sidebar.security')}
            value={localPage.id}
            options={vaultPages.map(({ id, label }) => ({ value: id, label: t(label) }))}
            onChange={(event) => {
              const next = vaultPages.find(({ id }) => id === event.target.value);
              if (next) setLocalPage(next);
            }}
          />
        </div>
      )}
      <div className="flex-1 min-h-0 overflow-hidden">
        <View />
      </div>
    </div>
  );
}
