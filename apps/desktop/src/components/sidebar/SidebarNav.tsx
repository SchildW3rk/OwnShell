/**
 * SidebarNav (v1.18.0)
 *
 * Vertical icon navigation bar (like VS Code)
 * Shows section icons with tooltips, highlights active section
 */

import React from 'react';
import { cn } from '@ownshell/ui';

export type SidebarSectionId =
  | 'projects'
  | 'servers'
  | 'databases'
  | 'filetransfer'
  | 'storage'
  | 'security'
  | 'api';

export interface SidebarNavItem {
  id: SidebarSectionId;
  icon: React.ReactNode;
  label: string;
  count?: number;
  disabled?: boolean;
}

interface SidebarNavProps {
  items: SidebarNavItem[];
  activeSection: SidebarSectionId | null;
  onSectionChange: (section: SidebarSectionId) => void;
}

export const SidebarNav: React.FC<SidebarNavProps> = ({
  items,
  activeSection,
  onSectionChange,
}) => {
  return (
    <div className="flex w-14 flex-shrink-0 flex-col gap-1 border-r p-1.5 border-shell-rail-border bg-shell-rail">
      {/* Navigation Items */}
      {items.map((item) => {
        const isActive = activeSection === item.id;
        const isDisabled = item.disabled === true;

        return (
          <div key={item.id} className="relative group">
            <button
              type="button"
              disabled={isDisabled}
              onClick={() => {
                if (!isDisabled) onSectionChange(item.id);
              }}
              className={cn(
                'relative flex h-11 w-full items-center justify-center rounded-md transition-colors focus-visible:outline-2 focus-visible:outline-ring',
                isActive
                  ? 'bg-shell-rail-active/10 text-shell-rail-foreground dark:text-shell-rail-active'
                  : 'text-shell-rail-muted hover:bg-shell-rail-hover hover:text-shell-rail-foreground',
                isDisabled && 'cursor-default opacity-35 hover:bg-transparent hover:text-shell-rail-muted'
              )}
              aria-label={item.label}
              aria-pressed={isActive}
            >
              {/* Active indicator (left border) */}
              {isActive && (
                <div className="absolute -left-1.5 top-1/2 h-5 w-[3px] -translate-y-1/2 rounded-r bg-shell-rail-active shadow-[0_0_8px_hsl(var(--shell-rail-active)/0.42)]" />
              )}

              {/* Icon */}
              <span className="flex h-5 w-5 items-center justify-center">{item.icon}</span>

              {/* Count badge */}
              {item.count !== undefined && item.count > 0 && (
                <span className="absolute -right-0.5 top-0 flex h-4 min-w-4 items-center justify-center rounded border border-shell-rail-border bg-shell-panel px-0.5 font-mono text-[0.625rem] text-shell-rail-foreground">
                  {item.count > 99 ? '99+' : item.count}
                </span>
              )}
            </button>

            {/* Tooltip */}
            <div className="absolute left-full top-1/2 -translate-y-1/2 ml-3 px-2 py-1 bg-shell-panel border border-shell-panel-border rounded text-xs text-shell-panel-foreground whitespace-nowrap opacity-0 group-hover:opacity-100 group-has-focus-visible:opacity-100 transition-opacity pointer-events-none z-50 shadow-lg">
              {item.label}
              {item.count !== undefined && (
                <span className="ml-1 text-shell-panel-muted">({item.count})</span>
              )}
            </div>
          </div>
        );
      })}

      <div className="flex-1" />
    </div>
  );
};
