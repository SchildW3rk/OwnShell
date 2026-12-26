import type { SettingsPage } from '../main-screen/overlayPages';

export type SettingsTab = SettingsPage['id'];
export type BackupMode = 'none' | 'export' | 'import';
export type UpdateStatus = 'idle' | 'checking' | 'available' | 'downloading' | 'ready' | 'error';
