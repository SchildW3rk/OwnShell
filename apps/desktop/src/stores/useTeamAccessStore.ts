/**
 * Team Access Store (Zustand)
 *
 * What this Mac may change on items shared through a team server, as the main process
 * decides it (electron/team-hub/access.ts). The UI only disables and explains buttons.
 */

import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { create } from 'zustand';
import { i18n } from '../i18n';

type AccessMap = Awaited<ReturnType<typeof window.electronAPI.teamHub.access>>;

interface TeamAccessState {
  access: AccessMap;
  load: () => Promise<void>;
}

export const useTeamAccessStore = create<TeamAccessState>((set) => ({
  access: {},
  load: async () => set({ access: await window.electronAPI.teamHub.access().catch(() => ({})) }),
}));

/** Localized text when the main process refused a change to a team item, else undefined. */
export function readOnlyErrorText(error: unknown): string | undefined {
  return String(error).includes('team:read-only') ? i18n.t('teamServer.errors.read-only') : undefined;
}

export interface ItemAccess {
  canEdit: boolean;
  canDelete: boolean;
  /** Why edit / delete is disabled, undefined when allowed. */
  editReason?: string;
  deleteReason?: string;
}

/** `access(item.team_vault_id)`: personal and device sync items are not in the map, so unrestricted. */
export function useTeamAccess(): (teamVaultId: string | null | undefined) => ItemAccess {
  const { t } = useTranslation();
  const map = useTeamAccessStore((state) => state.access);
  return useCallback(
    (teamVaultId) => {
      const team = teamVaultId ? map[teamVaultId] : undefined;
      if (!team) return { canEdit: true, canDelete: true };
      const readOnly = t('teamServer.readOnly', { name: team.teamName });
      return {
        canEdit: team.canEdit,
        canDelete: team.canDelete,
        editReason: team.canEdit ? undefined : readOnly,
        deleteReason: team.canDelete ? undefined : team.canEdit ? t('teamServer.noDelete', { name: team.teamName }) : readOnly,
      };
    },
    [t, map]
  );
}
