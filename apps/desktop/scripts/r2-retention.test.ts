import assert from 'node:assert/strict';
import { test } from 'node:test';
import { obsoleteMacFiles } from './r2-retention.cjs';

function release(version: string, day: number) {
  const prefix = `v${version}/OwnShell-${version}-arm64`;
  return ['.dmg', '.dmg.blockmap', '-mac.zip', '-mac.zip.blockmap'].map((suffix) => ({
    Path: prefix + suffix,
    Size: 100,
    ModTime: new Date(Date.UTC(2026, 11, day)).toISOString(),
  }));
}

test('keeps three complete uploads including betas, independent of listing and version order', () => {
  const oldest = release('2.5.9', 1);
  const recent = [...release('2.6.0-beta.1', 4), ...release('2.5.10', 2), ...release('2.5.11', 3)];
  const unrelated = [
    'latest.yml',
    'latest-mac.yml',
    'releases.json',
    'v2.5.9/OwnShell-Setup-2.5.9-x64.exe',
    'v2.5.9/OwnShell-Setup-2.5.9-x64.exe.blockmap',
    'v2.5.9/OwnShell-2.5.10-arm64.dmg',
    'v2.5.9/backup/OwnShell-2.5.9-arm64.dmg',
  ].map((Path) => ({ Path }));
  const interrupted = release('2.6.0-beta.2', 5).slice(0, 3);
  const objects = [...recent, ...unrelated, ...interrupted];
  assert.deepEqual(obsoleteMacFiles(objects, '2.6.0-beta.1'), []);
  assert.deepEqual(
    obsoleteMacFiles([...oldest, ...objects], '2.6.0-beta.1'),
    oldest.map((file) => file.Path)
  );
});

test('refuses deletion on a missing upload, rollback, duplicate or ambiguous timestamp', () => {
  const old = release('2.0.0', 1);
  const objects = [...old, ...release('2.1.0', 2), ...release('2.2.0', 3), ...release('2.3.0', 4)];
  assert.throws(() => obsoleteMacFiles(objects.slice(0, -1), '2.3.0'), /incomplete/);
  assert.throws(() => obsoleteMacFiles(objects, '2.0.0'), /retention window/);
  assert.throws(() => obsoleteMacFiles([...objects, ...old], '2.3.0'), /duplicate/);
  assert.throws(() => obsoleteMacFiles([...objects, ...release('2.0.1', 2)], '2.3.0'), /Ambiguous/);
});
