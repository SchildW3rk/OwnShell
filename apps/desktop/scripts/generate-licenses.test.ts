import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { collectLicenses } from './generate-licenses.cjs';

test('lists installed direct runtime libraries and Electron', () => {
  const root = path.resolve(__dirname, '../../..');
  const direct = new Set(['electron']);
  for (const dir of [
    'apps/desktop',
    'packages/core',
    'packages/ui',
    'packages/theme',
    'packages/sync-protocol',
  ]) {
    const manifest = JSON.parse(readFileSync(path.join(root, dir, 'package.json'), 'utf8'));
    for (const name of Object.keys(manifest.dependencies ?? {})) {
      if (!name.startsWith('@ownshell/')) direct.add(name);
    }
  }

  const { application, libraries } = collectLicenses(root);
  assert.equal(application.name, 'OwnShell');
  assert.equal(application.license, 'GPL-3.0-only');
  assert.deepEqual(new Set(libraries.map(({ name }) => name)), direct);
  for (const entry of libraries) {
    assert.ok(entry.name && entry.version && entry.license);
    assert.match(entry.url, /^https?:\/\//);
    assert.ok(!entry.name.startsWith('@ownshell/'));
  }

  assert.equal(
    libraries.find(({ name }) => name === 'electron')?.version,
    require('electron/package.json').version
  );
  assert.equal(libraries.find(({ name }) => name === 'ssh2')?.license, 'MIT');
  assert.ok(!libraries.some(({ name }) => name === '@electron/get' || name === 'vite'));
});
