import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  addSavedView,
  matchesQuery,
  MAX_SAVED_VIEWS,
  parseSavedViews,
} from '../src/components/sidebar/savedViews';

test('filter matches every term case-insensitively in any order', () => {
  assert.equal(matchesQuery('web-1 Production 10.0.0.5 deploy', 'prod web'), true);
  assert.equal(matchesQuery('web-1 Production', 'prod db'), false);
  assert.equal(matchesQuery('anything', '   '), true);
});

test('saved views parse tolerantly and drop malformed entries', () => {
  assert.deepEqual(parseSavedViews(undefined), []);
  assert.deepEqual(parseSavedViews('not json'), []);
  assert.deepEqual(parseSavedViews('{"id":"x"}'), []);
  assert.deepEqual(
    parseSavedViews(
      JSON.stringify([
        { id: 'a', name: 'Prod', query: 'prod', extra: true },
        { id: 'b', name: '', query: 'x' },
        { id: 'c', name: 'No query', query: ' ' },
        null,
        { id: 1, name: 'Bad', query: 'bad' },
      ])
    ),
    [{ id: 'a', name: 'Prod', query: 'prod' }]
  );
});

test('adding a view trims it and caps the list', () => {
  const many = Array.from({ length: MAX_SAVED_VIEWS }, (_, i) => ({
    id: String(i),
    name: `v${i}`,
    query: 'q',
  }));
  const next = addSavedView(many, '  Prod  ', ' prod web ', 'new');
  assert.equal(next.length, MAX_SAVED_VIEWS);
  assert.deepEqual(next.at(-1), { id: 'new', name: 'Prod', query: 'prod web' });
});
