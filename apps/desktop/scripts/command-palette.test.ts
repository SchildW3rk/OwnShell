import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  isCommandPaletteShortcut,
  parseQuickAddHost,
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

test('quick-add parses user@host[:port] with optional keyword and label', () => {
  assert.deepEqual(parseQuickAddHost('deploy@10.0.0.12:2222 web 1'), {
    connectionType: 'ssh', username: 'deploy', hostname: '10.0.0.12', port: '2222', label: 'web 1',
  });
  assert.deepEqual(parseQuickAddHost('sftp backup@nas.local'), {
    connectionType: 'sftp_only', username: 'backup', hostname: 'nas.local', port: '22', label: 'nas.local',
  });
  assert.deepEqual(parseQuickAddHost('ssh example.com'), {
    connectionType: 'ssh', username: '', hostname: 'example.com', port: '22', label: 'example.com',
  });
  assert.deepEqual(parseQuickAddHost('ssh://root@[2001:db8::1]:22'), {
    connectionType: 'ssh', username: 'root', hostname: '2001:db8::1', port: '22', label: '2001:db8::1',
  });
  assert.equal(parseQuickAddHost('sftp://nas.local')?.connectionType, 'sftp_only');
  // Absolute DNS name with the root dot.
  assert.equal(parseQuickAddHost('ssh deploy@example.com.')?.hostname, 'example.com.');
});

test('quick-add ignores ordinary searches and invalid targets', () => {
  for (const query of ['prod', 'acme sftp', 'web-1', 'ssh', '', 'a@b:70000', 'user@-bad', 'ssh prod', 'ssh web 1']) {
    assert.equal(parseQuickAddHost(query), null, query);
  }
});
