'use strict';
// Bundles bot.ts and check.ts into dist/ for the review demo (see README.md). Run from the repo root
// after `npm ci`: node apps/ios/AppStore/review-demo/build.cjs
const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');

const init = fs.readFileSync(path.join(__dirname, '../../../desktop/electron/db/init.ts'), 'utf8');
const inline = /function getInlineMigration\(\): string \{\s*return `([\s\S]*?)`;/.exec(init);
if (!inline) throw new Error('first migration not found in electron/db/init.ts');

// The team code imports Electron only for logging paths and dialogs it does not use here.
const electronStub = `
  exports.app = { name: 'ownshell-review-bot', isPackaged: true, getPath: () => '/tmp', getVersion: () => 'review-demo', getLocale: () => 'en-US', getPreferredSystemLanguages: () => [] };
  exports.safeStorage = { isEncryptionAvailable: () => false };
  exports.ipcMain = { handle() {}, on() {} };
  exports.BrowserWindow = class BrowserWindow {};
  exports.dialog = {};
  exports.shell = {};
  exports.webUtils = {};
`;

esbuild
  .build({
    entryPoints: [path.join(__dirname, 'bot.ts'), path.join(__dirname, 'check.ts')],
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'cjs',
    outdir: path.join(__dirname, 'dist'),
    outExtension: { '.js': '.cjs' },
    plugins: [{
      name: 'electron-stub',
      setup(build) {
        build.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'electron-stub' }));
        build.onLoad({ filter: /.*/, namespace: 'electron-stub' }, () => ({ loader: 'js', contents: electronStub }));
        build.onResolve({ filter: /^init-sql$/ }, () => ({ path: 'init-sql', namespace: 'init-sql' }));
        build.onLoad({ filter: /.*/, namespace: 'init-sql' }, () => ({ loader: 'js', contents: `module.exports = ${JSON.stringify(inline[1])};` }));
        // electron-log needs a real Electron app; the bot logs to the console (docker compose logs).
        build.onResolve({ filter: /^electron-log$/ }, () => ({ path: 'electron-log', namespace: 'log-stub' }));
        build.onLoad({ filter: /.*/, namespace: 'log-stub' }, () => ({
          loader: 'js',
          contents: `const t = { file: {}, console: {} }; module.exports = { transports: t, info: console.log, warn: console.warn, error: console.error, debug() {}, verbose() {} };`,
        }));
        // Native modules of SSH and database sessions the bot never opens.
        build.onResolve({ filter: /^(ssh2|node-pty|better-sqlite3)$/ }, (args) => ({ path: args.path, namespace: 'native-stub' }));
        build.onLoad({ filter: /.*/, namespace: 'native-stub' }, () => ({ loader: 'js', contents: 'module.exports = {};' }));
      },
    }],
    logLevel: 'warning',
  })
  .then(() => console.log('built dist/bot.cjs and dist/check.cjs'));
