import {
  Database,
  Info,
  Key,
  KeyRound,
  NotebookPen,
  Palette,
  RefreshCw,
  Settings2,
  SlidersHorizontal,
  Users,
} from 'lucide-react';

export const settingsPages = [
  { kind: 'settings', id: 'general', label: 'settings.general', icon: SlidersHorizontal },
  { kind: 'settings', id: 'appearance', label: 'settings.appearance', icon: Palette },
  { kind: 'settings', id: 'data', label: 'settings.dataStorage', icon: Database },
  { kind: 'settings', id: 'updates', label: 'settings.updates', icon: RefreshCw },
  { kind: 'settings', id: 'about', label: 'settings.helpInfo', icon: Info },
] as const;

export const vaultPages = [
  { kind: 'vault', id: 'credentials', label: 'vault.credentials', icon: Key },
  { kind: 'vault', id: 'environments', label: 'vault.environments', icon: Settings2 },
  { kind: 'vault', id: 'ssh-keys', label: 'settings.sshKeys', icon: KeyRound },
  { kind: 'vault', id: 'team-server', label: 'teamServer.tab', icon: Users },
  { kind: 'vault', id: 'team-vaults', label: 'teamVaults.tab', icon: RefreshCw },
  { kind: 'vault', id: 'orphan-notes', label: 'notes.orphans.tab', icon: NotebookPen },
] as const;

export type SettingsPage = (typeof settingsPages)[number];
export type VaultPage = (typeof vaultPages)[number];
export type OverlayPage = SettingsPage | VaultPage;
