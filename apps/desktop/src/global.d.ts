/**
 * Global TypeScript declarations
 */

import type { ElectronAPI, MongoPrompt } from '../electron/preload';

declare global {
  interface Window {
    electronAPI: ElectronAPI;
    mongoPrompt?: MongoPrompt;
  }
}

export {};
