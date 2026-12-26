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
        <SidebarItem
          key={page.id}
          label={t(page.label)}
          icon={<page.icon className="size-4" />}
          isActive={active?.id === page.id}
          onClick={() => onOpenVault(page)}
        />
      ))}
    </SidebarSection>
  );
}
