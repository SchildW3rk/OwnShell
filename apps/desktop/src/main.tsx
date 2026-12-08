/**
 * React Entry Point
 */

import React from 'react';
import ReactDOM from 'react-dom/client';
import { QueryClientProvider } from '@tanstack/react-query';
import { queryClient } from './lib/queryClient';
import { App } from './App';
import { AppErrorBoundary } from './components/AppErrorBoundary';
import i18n from './i18n/config';
import { initializeTheme, useThemeStore } from './stores/useThemeStore';
import './index.css';

initializeTheme();
window.electronAPI?.appearance?.onReset(useThemeStore.getState().resetAppearance);

function syncMenuLanguage() {
  const language = i18n.resolvedLanguage === 'de' ? 'de' : 'en';
  void window.electronAPI?.appearance?.setMenuLanguage(language).catch(console.warn);
}

i18n.on('languageChanged', syncMenuLanguage);
if (i18n.isInitialized) syncMenuLanguage();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <AppErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <App />
      </QueryClientProvider>
    </AppErrorBoundary>
  </React.StrictMode>
);
