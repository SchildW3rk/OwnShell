import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clipOutput, withTimeout } from '../electron/ipc/ssh/broadcast';

test('long output keeps its end and is marked as shortened', () => {
  assert.deepEqual(clipOutput('short', 10), { text: 'short', truncated: false });
  assert.deepEqual(clipOutput('0123456789abc', 4), { text: '9abc', truncated: true });
});

test('a host that does not answer in time fails instead of hanging the whole run', async () => {
  assert.equal(await withTimeout(Promise.resolve('ok'), 50), 'ok');
  await assert.rejects(withTimeout(new Promise(() => {}), 20), /Timed out/);
});
