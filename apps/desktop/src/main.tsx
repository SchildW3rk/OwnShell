/**
 * React Entry Point
 */

import React from 'react';
import ReactDOM from 'react-dom/client';
import { QueryClientProvider } from '@tanstack/react-query';
import { queryClient } from './lib/queryClient';
import { MongoDestinationDialog } from './components/db-explorer/MongoDestinationDialog';
import { AppErrorBoundary } from './components/AppErrorBoundary';
import i18n from './i18n/config';
import { initializeTheme, useThemeStore } from './stores/useThemeStore';
import './index.css';

initializeTheme();
window.electronAPI?.appearance?.onReset(useThemeStore.getState().resetAppearance);

function syncMenuLanguage() {
  const language = i18n.resolvedLanguage === 'de' ? 'de' : 'en';
  document.documentElement.lang = language;
  void window.electronAPI?.appearance?.setMenuLanguage(language).catch(console.warn);
}

i18n.on('languageChanged', syncMenuLanguage);
if (i18n.isInitialized) syncMenuLanguage();

const container = document.getElementById('root');
if (!container) throw new Error('Missing root element');
const root = ReactDOM.createRoot(container);
const prompt = window.mongoPrompt;
if (prompt) {
  void prompt
    .request()
    .then(({ destination, language }) => {
      document.documentElement.lang = language;
      root.render(
        <MongoDestinationDialog destination={destination} language={language} prompt={prompt} />
      );
    })
    .catch(() => window.close());
} else {
  // The main app subscribes to vault events on import. The isolated prompt has no vault API.
  const App = React.lazy(() => import('./App').then(({ App }) => ({ default: App })));
  root.render(
    <React.StrictMode>
      <AppErrorBoundary>
        <QueryClientProvider client={queryClient}>
          <React.Suspense fallback={null}>
            <App />
          </React.Suspense>
        </QueryClientProvider>
      </AppErrorBoundary>
    </React.StrictMode>
  );
}
