/**
 * Sidebar (v1.18.0)
 *
 * VS Code-style sidebar with icon navigation + content panel
 * - Left: Vertical icon nav bar
 * - Right: Active section content (full height)
 */

import React from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronLeft } from 'lucide-react';
import { cn } from '@ownshell/ui';
import { useSidebar } from './SidebarContext';
import { SidebarNav, SidebarNavItem, SidebarSectionId } from './SidebarNav';

interface SidebarProps {
  /** Navigation items */
  navItems: SidebarNavItem[];
  /** Active section */
  activeSection: SidebarSectionId | null;
  /** Section change handler */
  onSectionChange: (section: SidebarSectionId) => void;
  /** Content for each section (render only active) */
  children: React.ReactNode;
}

export const Sidebar: React.FC<SidebarProps> = ({
  navItems,
  activeSection,
  onSectionChange,
  children,
}) => {
  const { t } = useTranslation();
  const { mode, setMode } = useSidebar();
  const isPanelOpen = mode === 'expanded';
  const handleSectionChange = React.useCallback(
    (section: SidebarSectionId) => {
      onSectionChange(section);
      if (mode === 'collapsed') {
        setMode('expanded');
      }
    },
    [mode, onSectionChange, setMode]
  );

  return (
    <aside className="flex min-w-12 flex-shrink-0 bg-shell-rail">
      {/* Icon Navigation */}
      <SidebarNav
        items={navItems}
        activeSection={activeSection}
        onSectionChange={handleSectionChange}
      />

      {/* Content Panel */}
      <div
        className={cn(
          'min-w-0 flex flex-col overflow-hidden bg-shell-panel transition-[width,opacity] duration-200 ease-out',
          isPanelOpen ? 'w-72 opacity-100' : 'w-0 opacity-0'
        )}
        aria-hidden={!isPanelOpen}
        inert={!isPanelOpen}
      >
        <div
          className={cn(
            'flex-1 min-h-0 w-72 overflow-hidden transition-opacity duration-150',
            !isPanelOpen && 'pointer-events-none'
          )}
        >
          {children}
        </div>
      </div>

      <button
        type="button"
        onClick={() => setMode(isPanelOpen ? 'collapsed' : 'expanded')}
        className="group relative z-10 flex w-px shrink-0 items-center justify-end bg-shell-panel-border text-shell-rail-muted hover:text-shell-rail-foreground focus-visible:outline-1 focus-visible:outline-ring"
        title={isPanelOpen ? t('sidebar.collapse') : t('sidebar.expand')}
        aria-label={isPanelOpen ? t('sidebar.collapse') : t('sidebar.expand')}
      >
        <ChevronLeft
          className={cn(
            'absolute right-0 h-9 w-3 rounded-l-sm border border-shell-panel-border bg-shell-panel transition-colors group-hover:border-shell-rail-active',
            !isPanelOpen && 'rotate-180'
          )}
        />
      </button>
    </aside>
  );
};
