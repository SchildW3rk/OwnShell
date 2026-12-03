import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildTrayTemplate, favoritesSchema, QUICK_ACCESS_SHORTCUT } from '../electron/quick-access';

const noop = () => {};
const actions = { open: noop, palette: noop, openFavorite: noop, quit: noop };

test('tray menu lists favorites with their kind and opens the clicked one', () => {
  const opened: string[] = [];
  const template = buildTrayTemplate(
    'en',
    [
      { kind: 'ssh', id: 'h1', label: 'web-1' },
      { kind: 'database', id: 'd1', label: 'orders' },
    ],
    true,
    { ...actions, openFavorite: (favorite) => opened.push(favorite.id) }
  );
  const labels = template.map((item) => item.label ?? item.type);
  assert.deepEqual(labels, [
    'Open OwnShell',
    'Command Palette',
    'separator',
    'Favorites',
    'web-1  ·  SSH',
    'orders  ·  DB',
    'separator',
    'Quit OwnShell',
  ]);
  assert.equal(template[1].accelerator, QUICK_ACCESS_SHORTCUT);
  template[5].click?.({} as never, undefined, {} as never);
  assert.deepEqual(opened, ['d1']);
});

test('locked or empty state shows a hint, German labels, no accelerator when the shortcut is taken', () => {
  const template = buildTrayTemplate('de', [], false, actions);
  assert.equal(template[0].label, 'OwnShell öffnen');
  assert.equal(template[1].accelerator, undefined);
  assert.equal(template[3].label, 'OwnShell entsperren, um Favoriten zu sehen');
  assert.equal(template[3].enabled, false);
});

test('favorites from the renderer are validated', () => {
  assert.equal(favoritesSchema.safeParse([{ kind: 'ssh', id: 'a', label: 'x' }]).success, true);
  assert.equal(favoritesSchema.safeParse([{ kind: 'shell', id: 'a', label: 'x' }]).success, false);
  assert.equal(favoritesSchema.safeParse([{ kind: 'ssh', id: '', label: 'x' }]).success, false);
  assert.equal(favoritesSchema.safeParse(Array.from({ length: 101 }, () => ({ kind: 'ssh', id: 'a', label: 'x' }))).success, false);
});
