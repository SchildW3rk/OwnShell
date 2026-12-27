import { useTranslation } from 'react-i18next';
import { SidebarItem, SidebarSection } from '../../components/sidebar';
import { vaultPages, type VaultPage } from '../../screens/main-screen/overlayPages';

export interface SecuritySidebarSectionProps {
  active?: VaultPage;
  onOpenVault: (page: VaultPage) => void;
}

export function SecuritySidebarSection({ active, onOpenVault }: SecuritySidebarSectionProps) {
  const { t } = useTranslation();
  return (
    <SidebarSection title={t('sidebar.security')}>
      {vaultPages.map((page) => (
        <div
          key={page.id}
          className={
            page.id === 'team-server' || page.id === 'orphan-notes'
              ? 'mt-3 border-t border-border pt-3'
              : undefined
          }
        >
          <SidebarItem
            label={t(page.label)}
            icon={<page.icon className="size-4" />}
            isActive={active?.id === page.id}
            onClick={() => onOpenVault(page)}
          />
        </div>
      ))}
    </SidebarSection>
  );
}
