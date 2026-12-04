import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as electron from 'electron';
import type { HostQueries } from '@ownshell/core';
import { createHostVerifier, hostKeyFingerprint, hostKeyRefusal } from '../electron/ssh/host-key';
import { initHostKeyStore, loadHostKeyCheck } from '../electron/ssh/host-key-store';
import { SSH_ALGORITHMS, legacyAlgorithmMessage } from '../electron/ssh/ssh2-compat';
import { hostKeyArgs } from '../electron/ipc/native-ssh';

type Prompt = { requestId: string; hostId: string; address: string; fingerprint: string };

const prompts: Prompt[] = [];
let windowVisible = true;
(electron.BrowserWindow as unknown as { getAllWindows: () => unknown[] }).getAllWindows = () => [
  {
    isDestroyed: () => false,
    isVisible: () => windowVisible,
    webContents: {
      isDestroyed: () => false,
      send: (_channel: string, prompt: Prompt) => prompts.push(prompt),
    },
  },
];

let storedFingerprint: string | null = null;
initHostKeyStore({
  getById: async () => ({
    id: 'h1',
    label: 'prod',
    hostname: 'prod.example',
    port: 22,
    host_key_fingerprint: storedFingerprint,
  }),
  claimHostKey: async (_id: string, fingerprint: string) => (storedFingerprint ??= fingerprint),
} as unknown as HostQueries);

const handlers = (electron as unknown as { __testIpcMainHandlers: Map<string, Function> })
  .__testIpcMainHandlers;
const frame = { url: 'ownshell://app/index.html' };
const answer = (requestId: string, trust: boolean) =>
  handlers.get('ssh:host-key:answer')!({ senderFrame: frame, sender: { mainFrame: frame } }, { requestId, trust });

const tick = () => new Promise((resolve) => setImmediate(resolve));

async function connect(key: string) {
  const check = await loadHostKeyCheck('h1');
  const verified = new Promise<boolean>((resolve) => createHostVerifier(check)(Buffer.from(key), resolve));
  return { check, verified };
}

test('unknown host key: nothing is accepted until the user trusts the shown fingerprint', async () => {
  storedFingerprint = null;
  prompts.length = 0;
  const { verified } = await connect('real');
  await tick();
  assert.equal(prompts.length, 1);
  assert.equal(prompts[0].fingerprint, hostKeyFingerprint(Buffer.from('real')));
  assert.equal(prompts[0].address, 'prod.example:22');
  assert.equal(storedFingerprint, null);
  await answer(prompts[0].requestId, true);
  assert.equal(await verified, true);
  assert.equal(storedFingerprint, hostKeyFingerprint(Buffer.from('real')));
});

test('cancel refuses the key and stores nothing', async () => {
  storedFingerprint = null;
  prompts.length = 0;
  const { check, verified } = await connect('evil');
  await tick();
  await answer(prompts[0].requestId, false);
  assert.equal(await verified, false);
  assert.equal(storedFingerprint, null);
  assert.equal(hostKeyRefusal(check, 'prod')?.code, 'HOST_KEY_UNCONFIRMED');
});

test('no visible window (background connection): unknown key fails closed without asking', async () => {
  storedFingerprint = null;
  prompts.length = 0;
  windowVisible = false;
  try {
    const { verified } = await connect('real');
    assert.equal(await verified, false);
    assert.equal(prompts.length, 0);
    assert.equal(storedFingerprint, null);
  } finally {
    windowVisible = true;
  }
});

test('concurrent connections with the same key share one prompt', async () => {
  storedFingerprint = null;
  prompts.length = 0;
  const [a, b] = await Promise.all([connect('real'), connect('real')]);
  await tick();
  assert.equal(prompts.length, 1);
  await answer(prompts[0].requestId, true);
  assert.deepEqual(await Promise.all([a.verified, b.verified]), [true, true]);
});

test('a key stored by another connection meanwhile wins over a different pending key', async () => {
  storedFingerprint = null;
  prompts.length = 0;
  const check = await loadHostKeyCheck('h1'); // loaded before anything was stored
  storedFingerprint = hostKeyFingerprint(Buffer.from('real'));
  const verified = await new Promise<boolean>((resolve) =>
    createHostVerifier(check)(Buffer.from('evil'), resolve)
  );
  assert.equal(verified, false);
  assert.equal(prompts.length, 0);
  assert.equal(hostKeyRefusal(check, 'prod')?.code, 'HOST_KEY_CHANGED');
});

test('legacy algorithms are not offered; rsa-sha2 stays available', () => {
  const hostKeys = SSH_ALGORITHMS.serverHostKey as string[];
  assert.ok(!hostKeys.includes('ssh-rsa') && !hostKeys.includes('ssh-dss'));
  assert.ok(hostKeys.includes('rsa-sha2-512') && hostKeys.includes('rsa-sha2-256'));
  // kex, cipher and hmac stay at ssh2's defaults (no SHA-1 kex, no CBC).
  assert.deepEqual(Object.keys(SSH_ALGORITHMS), ['serverHostKey']);
  const message = legacyAlgorithmMessage(
    new Error('Handshake failed: no matching key exchange algorithm'),
    'old-box'
  );
  assert.ok(message?.includes('old-box') && message.includes('outdated'));
  assert.equal(legacyAlgorithmMessage(new Error('Authentication failed'), 'x'), null);
});

test('native ssh: a stored key is enforced, otherwise OpenSSH asks', () => {
  const fingerprint = hostKeyFingerprint(Buffer.from('real'));
  const pinned = hostKeyArgs(fingerprint).join(' ');
  assert.ok(pinned.includes('StrictHostKeyChecking=yes'));
  assert.ok(pinned.includes('UserKnownHostsFile=/dev/null'));
  assert.ok(pinned.includes('GlobalKnownHostsFile=/dev/null'));
  assert.ok(pinned.includes(`ownshell ${fingerprint} %f %H %t %K`));
  assert.deepEqual(hostKeyArgs(null), ['-o', 'StrictHostKeyChecking=ask']);
  // A tampered value must never reach the KnownHostsCommand line.
  assert.throws(() => hostKeyArgs("SHA256:x' ; touch /tmp/pwned #"));
});
