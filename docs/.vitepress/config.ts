import { defineConfig } from 'vitepress';

const GITHUB_URL = 'https://github.com/SchildW3rk/OwnShell';

function navigation(prefix: string, t: typeof en) {
  const install = { text: t.gettingStarted, link: `${prefix}/getting-started` };
  const privacy = { text: t.privacy, link: `${prefix}/privacy` };
  const sidebar = [
    {
      text: t.start,
      items: [install, privacy],
    },
    {
      text: t.features,
      items: [
        { text: t.ssh, link: `${prefix}/features/ssh` },
        { text: t.files, link: `${prefix}/features/files` },
        { text: 'Docker', link: `${prefix}/features/docker` },
        { text: t.databases, link: `${prefix}/features/databases` },
        { text: t.vault, link: `${prefix}/features/vault` },
        { text: t.apiClient, link: `${prefix}/features/api-client` },
        { text: t.projects, link: `${prefix}/features/projects` },
        { text: t.notes, link: `${prefix}/features/notes` },
        { text: t.teamServer, link: `${prefix}/features/team-server` },
        { text: t.deviceSync, link: `${prefix}/features/device-sync` },
        { text: t.quickAccess, link: `${prefix}/features/quick-access` },
        { text: t.appearance, link: `${prefix}/features/appearance` },
      ],
    },
    {
      text: t.more,
      items: [
        { text: t.backup, link: `${prefix}/advanced/backup-restore` },
        { text: t.security, link: `${prefix}/advanced/security` },
        { text: t.shortcuts, link: `${prefix}/advanced/keyboard-shortcuts` },
        { text: 'FAQ', link: `${prefix}/faq` },
      ],
    },
  ];
  const [, features, reference] = sidebar;
  return {
    sidebar,
    nav: [
      { text: t.install, link: install.link },
      features,
      {
        ...reference,
        items: [
          ...reference.items,
          privacy,
          { text: t.download, link: 'https://ownshell.app/#download' },
        ],
      },
      { text: 'ownshell.app', link: 'https://ownshell.app/' },
    ],
  };
}

const en = {
  install: 'Install',
  download: 'Download OwnShell',
  start: 'Getting Started',
  gettingStarted: 'Install & first launch',
  privacy: 'Privacy & network',
  features: 'Features',
  ssh: 'Terminals & SSH',
  files: 'Files: SFTP & S3',
  databases: 'Databases',
  vault: 'Vault & environments',
  apiClient: 'API client',
  projects: 'Projects & Git',
  notes: 'Operational notes',
  teamServer: 'Team server',
  deviceSync: 'Device sync',
  quickAccess: 'Command palette & quick access',
  appearance: 'Appearance',
  more: 'Reference',
  backup: 'Backup & restore',
  security: 'Security',
  shortcuts: 'Keyboard shortcuts',
};

const de = {
  install: 'Installation',
  download: 'OwnShell herunterladen',
  start: 'Erste Schritte',
  gettingStarted: 'Installation & erster Start',
  privacy: 'Datenschutz & Netzwerk',
  features: 'Funktionen',
  ssh: 'Terminals & SSH',
  files: 'Dateien: SFTP & S3',
  databases: 'Datenbanken',
  vault: 'Vault & Umgebungen',
  apiClient: 'API-Client',
  projects: 'Projekte & Git',
  notes: 'Betriebsnotizen',
  teamServer: 'Team-Server',
  deviceSync: 'Geräte-Sync',
  quickAccess: 'Befehlspalette & Schnellzugriff',
  appearance: 'Darstellung',
  more: 'Referenz',
  backup: 'Backup & Wiederherstellung',
  security: 'Sicherheit',
  shortcuts: 'Tastenkürzel',
};

export default defineConfig({
  base: '/docs/',
  title: 'OwnShell Docs',
  description: 'Your servers, databases and APIs. One local workspace.',
  cleanUrls: true,
  lastUpdated: true,
  // Keeps the page hash map out of inline <script> tags so the CSP only needs hashes for VitePress' tiny inline scripts.
  metaChunk: true,
  head: [
    ['link', { rel: 'icon', type: 'image/png', href: '/docs/favicon.png' }],
    ['script', { src: '/docs/appearance.js' }],
  ],

  themeConfig: {
    logo: '/logo.svg',
    search: {
      provider: 'local',
      options: {
        locales: {
          de: {
            translations: {
              button: { buttonText: 'Suchen', buttonAriaLabel: 'Doku durchsuchen' },
              modal: {
                displayDetails: 'Details anzeigen',
                resetButtonTitle: 'Suche löschen',
                backButtonTitle: 'Zurück',
                noResultsText: 'Keine Ergebnisse für',
                footer: {
                  selectText: 'Auswählen',
                  selectKeyAriaLabel: 'Eingabetaste',
                  navigateText: 'Navigieren',
                  navigateUpKeyAriaLabel: 'Pfeil nach oben',
                  navigateDownKeyAriaLabel: 'Pfeil nach unten',
                  closeText: 'Schließen',
                  closeKeyAriaLabel: 'Escape',
                },
              },
            },
          },
        },
      },
    },
    socialLinks: [{ icon: 'github', link: GITHUB_URL }],
    footer: {
      message: `Free software under the <a href="${GITHUB_URL}/blob/main/LICENSE">GNU GPL v3.0</a>.`,
      copyright: '© 2026 OwnShell',
    },
  },

  locales: {
    root: {
      label: 'English',
      lang: 'en',
      themeConfig: {
        siteTitle: 'OwnShell <span>Docs</span>',
        ...navigation('', en),
        editLink: {
          pattern: `${GITHUB_URL}/edit/main/docs/:path`,
          text: 'Edit this page on GitHub',
        },
      },
    },
    de: {
      label: 'Deutsch',
      lang: 'de',
      link: '/de/',
      description: 'Deine Server, Datenbanken und APIs. Ein lokaler Workspace.',
      themeConfig: {
        siteTitle: 'OwnShell <span>Doku</span>',
        ...navigation('/de', de),
        editLink: {
          pattern: `${GITHUB_URL}/edit/main/docs/:path`,
          text: 'Diese Seite auf GitHub bearbeiten',
        },
        footer: {
          message: `Freie Software unter der <a href="${GITHUB_URL}/blob/main/LICENSE">GNU GPL v3.0</a>.`,
          copyright: '© 2026 OwnShell',
        },
        outline: { label: 'Auf dieser Seite' },
        docFooter: { prev: 'Vorherige Seite', next: 'Nächste Seite' },
        lastUpdated: { text: 'Zuletzt aktualisiert' },
        returnToTopLabel: 'Nach oben',
        sidebarMenuLabel: 'Menü',
        darkModeSwitchLabel: 'Darstellung',
        lightModeSwitchTitle: 'Zur hellen Ansicht wechseln',
        darkModeSwitchTitle: 'Zur dunklen Ansicht wechseln',
        skipToContentLabel: 'Zum Inhalt',
        langMenuLabel: 'Sprache ändern',
      },
    },
  },
});
