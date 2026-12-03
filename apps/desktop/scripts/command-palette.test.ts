import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  isCommandPaletteShortcut,
  rankPaletteItems,
  type PaletteItem,
} from '../src/lib/command-palette';

const item = (id: string, title: string, detail?: string, kind: PaletteItem['kind'] = 'ssh') =>
  ({ id, kind, title, detail }) satisfies PaletteItem;

const ids = (items: PaletteItem[]) => items.map((entry) => entry.id);

test('empty query keeps the input order', () => {
  const items = [item('a', 'Zeta'), item('b', 'Alpha')];
  assert.deepEqual(ids(rankPaletteItems(items, '   ')), ['a', 'b']);
});

test('exact, prefix and word-start matches rank above substrings', () => {
  const items = [
    item('substring', 'myprodbox'),
    item('word', 'web-prod-1'),
    item('prefix', 'production'),
    item('exact', 'prod'),
  ];
  assert.deepEqual(ids(rankPaletteItems(items, 'prod')), ['exact', 'prefix', 'word', 'substring']);
});

test('every word must match title or detail, case-insensitive', () => {
  const items = [
    item('a', 'Web 1', 'root@prod.example.com'),
    item('b', 'Web 2', 'root@staging.example.com'),
    item('c', 'Database', 'postgres', 'database'),
  ];
  assert.deepEqual(ids(rankPaletteItems(items, 'WEB prod')), ['a']);
  assert.deepEqual(ids(rankPaletteItems(items, 'web nothing')), []);
});

test('title matches beat detail-only matches; subsequence still finds items', () => {
  const items = [item('detail', 'Server', 'api.example.com'), item('title', 'api gateway')];
  assert.deepEqual(ids(rankPaletteItems(items, 'api')), ['title', 'detail']);
  assert.deepEqual(ids(rankPaletteItems([item('x', 'staging-web')], 'stgw')), ['x']);
});

test('results are capped', () => {
  const items = Array.from({ length: 80 }, (_, i) => item(String(i), `host ${i}`));
  assert.equal(rankPaletteItems(items, 'host').length, 50);
});

test('only plain Cmd+K opens the palette; Ctrl+K stays with the shell', () => {
  const key = (init: Partial<KeyboardEvent>) =>
    ({ metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, key: 'k', ...init }) as KeyboardEvent;
  assert.equal(isCommandPaletteShortcut(key({ metaKey: true })), true);
  assert.equal(isCommandPaletteShortcut(key({ metaKey: true, key: 'K' })), true);
  assert.equal(isCommandPaletteShortcut(key({ ctrlKey: true })), false);
  assert.equal(isCommandPaletteShortcut(key({ metaKey: true, shiftKey: true })), false);
  assert.equal(isCommandPaletteShortcut(key({ metaKey: true, key: 'j' })), false);
});

test('keywords (localized kind) narrow results but rank below title matches', () => {
  const items = [
    { ...item('ssh', 'acme-prod-1'), keywords: 'SSH' },
    { ...item('sftp', 'acme-prod-1', undefined, 'sftp'), keywords: 'SFTP' },
  ];
  assert.deepEqual(ids(rankPaletteItems(items, 'acme sftp')), ['sftp']);
});
