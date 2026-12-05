import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import * as electron from 'electron';
import type { HostQueries } from '@ownshell/core';
import {
  createHostVerifier,
  handshakeDeadline,
  hostKeyFingerprint,
  hostKeyRefusal,
  watchHandshake,
} from '../electron/ssh/host-key';
import { initHostKeyStore, loadHostKeyCheck, loadHostRoute } from '../electron/ssh/host-key-store';
import { SSH_ALGORITHMS, legacyAlgorithmMessage } from '../electron/ssh/ssh2-compat';
import { hostKeyArgs } from '../electron/ipc/native-ssh';

type Prompt = { options: Electron.MessageBoxOptions; answer: (trust: boolean) => void };

const prompts: Prompt[] = [];
const closed: Prompt[] = [];
let windowVisible = true;
const window = {
  isDestroyed: () => false,
  isVisible: () => windowVisible,
  webContents: { isDestroyed: () => false },
} as Electron.BrowserWindow;
electron.BrowserWindow.getAllWindows = () => [window];
electron.dialog.showMessageBox = (async (parent: Electron.BrowserWindow, options: Electron.MessageBoxOptions) => {
  assert.equal(parent, window);
  return new Promise((resolve) => {
    const prompt = { options, answer: (trust: boolean) => resolve({ response: Number(trust), checkboxChecked: false }) };
    prompts.push(prompt);
    options.signal?.addEventListener('abort', () => {
      closed.push(prompt);
      prompt.answer(false);
    }, { once: true });
  });
}) as typeof electron.dialog.showMessageBox;

const keyBlob = (value: string) => Buffer.concat([Buffer.from([0, 0, 0, 11]), Buffer.from('ssh-ed25519' + value)]);

type Host = {
  id: string;
  label: string;
  hostname: string;
  port: number;
  username: string;
  jump_host_id: string | null;
  host_key_fingerprint: string | null;
};
const hosts = new Map<string, Host>();
const h1 = () => hosts.get('h1')!;
function reset() {
  prompts.length = 0;
  closed.length = 0;
  hosts.clear();
  hosts.set('h1', {
    id: 'h1',
    label: 'prod',
    hostname: 'prod.example',
    port: 22,
    username: 'deploy',
    jump_host_id: null,
    host_key_fingerprint: null,
  });
  hosts.set('j1', {
    id: 'j1',
    label: 'bastion',
    hostname: 'bastion.example',
    port: 22,
    username: 'jump',
    jump_host_id: null,
    host_key_fingerprint: 'SHA256:pinned',
  });
}
// Map-backed stand-in; the real transaction is covered by ssh-host-key-claim.test.ts.
const route = (id: string) => {
  const hops = [];
  for (let next: string | null = id; next && hosts.has(next) && !hops.some((h) => h.id === next); ) {
    const { id: hopId, hostname, port, username, jump_host_id } = hosts.get(next)!;
    hops.push({ id: hopId, hostname, port, username, jump_host_id });
    next = jump_host_id;
  }
  return hops;
};
initHostKeyStore({
  getById: async (id: string) => (hosts.has(id) ? { ...hosts.get(id)! } : undefined),
  getRoute: async (id: string) => route(id),
  getRouteSnapshot: async (id: string) => route(id).map((hop) => ({ ...hosts.get(hop.id)! })),
  claimHostKey: async (id: string, fingerprint: string, shown: unknown, isCancelled: () => boolean) => {
    const host = hosts.get(id)!;
    if (host.host_key_fingerprint) return host.host_key_fingerprint;
    if (JSON.stringify(route(id)) !== JSON.stringify(shown) || isCancelled()) return null;
    return (host.host_key_fingerprint = fingerprint);
  },
} as unknown as HostQueries);

const handlers = (electron as unknown as { __testIpcMainHandlers: Map<string, Function> })
  .__testIpcMainHandlers;
const tick = () => new Promise((resolve) => setImmediate(resolve));
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function connect(key: string, address = 'prod.example:22') {
  const check = loadHostKeyCheck(await loadHostRoute('h1'));
  const verified = new Promise<boolean>((resolve) =>
    createHostVerifier(check, address)(keyBlob(key), resolve)
  );
  return { check, verified };
}

test('unknown host key: nothing is accepted until the user trusts the shown fingerprint', async () => {
  reset();
  const { verified } = await connect('real');
  await tick();
  assert.equal(prompts.length, 1);
  assert.ok(prompts[0].options.detail?.includes(hostKeyFingerprint(keyBlob('real'))));
  assert.match(prompts[0].options.detail ?? '', /prod\.example:22[\s\S]*ssh-ed25519/);
  assert.equal(prompts[0].options.defaultId, 0);
  assert.equal(handlers.has('ssh:host-key:answer'), false);
  assert.equal(h1().host_key_fingerprint, null);
  prompts[0].answer(true);
  assert.equal(await verified, true);
  assert.equal(h1().host_key_fingerprint, hostKeyFingerprint(keyBlob('real')));
});

test('cancel refuses the key and stores nothing', async () => {
  reset();
  const { check, verified } = await connect('evil');
  await tick();
  prompts[0].answer(false);
  assert.equal(await verified, false);
  assert.equal(h1().host_key_fingerprint, null);
  assert.equal(hostKeyRefusal(check, 'prod')?.code, 'HOST_KEY_UNCONFIRMED');
});

test('no visible window (background connection): unknown key fails closed without asking', async () => {
  reset();
  windowVisible = false;
  try {
    const { verified } = await connect('real');
    assert.equal(await verified, false);
    assert.equal(prompts.length, 0);
    assert.equal(h1().host_key_fingerprint, null);
  } finally {
    windowVisible = true;
  }
});

test('native approval times out after two minutes and a late answer cannot pin a key', async (t) => {
  reset();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { verified } = await connect('real');
  await tick();
  assert.equal(prompts.length, 1);
  t.mock.timers.tick(120_000);
  assert.equal(await verified, false);
  assert.equal(prompts[0].options.signal?.aborted, true);
  prompts[0].answer(true);
  assert.equal(h1().host_key_fingerprint, null);
});

test('concurrent connections with the same key share one prompt', async () => {
  reset();
  const [a, b] = await Promise.all([connect('real'), connect('real')]);
  await tick();
  assert.equal(prompts.length, 1);
  prompts[0].answer(true);
  assert.deepEqual(await Promise.all([a.verified, b.verified]), [true, true]);
});

test('a key stored by another connection meanwhile wins over a different pending key', async () => {
  reset();
  const check = loadHostKeyCheck(await loadHostRoute('h1')); // loaded before anything was stored
  h1().host_key_fingerprint = hostKeyFingerprint(keyBlob('real'));
  const verified = await new Promise<boolean>((resolve) =>
    createHostVerifier(check, 'prod.example:22')(keyBlob('evil'), resolve)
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
  const fingerprint = hostKeyFingerprint(keyBlob('real'));
  const pinned = hostKeyArgs(fingerprint).join(' ');
  assert.ok(pinned.includes('StrictHostKeyChecking=yes'));
  assert.ok(pinned.includes('UserKnownHostsFile=/dev/null'));
  assert.ok(pinned.includes('GlobalKnownHostsFile=/dev/null'));
  assert.ok(pinned.includes(`ownshell ${fingerprint} %f %H %t %K`));
  // ~/.ssh/config must not skip or loosen the pin (SSHFP, localhost, IP check, shared connections).
  for (const option of [
    'VerifyHostKeyDNS=no',
    'NoHostAuthenticationForLocalhost=no',
    'CheckHostIP=no',
    'ControlMaster=no',
    'ControlPath=none',
  ]) {
    assert.ok(hostKeyArgs(fingerprint).includes(option), option);
  }
  // Without a pin OpenSSH must still ask: SSHFP and the localhost exemption may not skip it.
  // Connection sharing stays: a shared socket is the user's own ssh and known_hosts.
  assert.deepEqual(hostKeyArgs(null), [
    '-o',
    'StrictHostKeyChecking=ask',
    '-o',
    'VerifyHostKeyDNS=no',
    '-o',
    'NoHostAuthenticationForLocalhost=no',
  ]);
  // A tampered value must never reach the KnownHostsCommand line.
  assert.throws(() => hostKeyArgs("SHA256:x' ; touch /tmp/pwned #"));
});

test('handshake ends while the prompt is open: prompt closes, a late trust stores nothing', async () => {
  reset();
  const client = new EventEmitter();
  const { check, verified } = await connect('real');
  watchHandshake(client, check, 60_000, () => {});
  await tick();
  assert.equal(prompts.length, 1);
  client.emit('close'); // e.g. the server's LoginGraceTime ran out or the tab was closed
  assert.equal(await verified, false);
  assert.deepEqual(closed, [prompts[0]]);
  prompts[0].answer(true); // click that arrives after the close
  assert.equal(h1().host_key_fingerprint, null);
});

test('a shared prompt stays open for the handshakes still waiting', async () => {
  reset();
  const a = await connect('real');
  const b = await connect('real');
  const clientA = new EventEmitter();
  watchHandshake(clientA, a.check, 60_000, () => {});
  await tick();
  assert.equal(prompts.length, 1);
  clientA.emit('error', new Error('reset'));
  assert.equal(await a.verified, false);
  assert.equal(closed.length, 0);
  prompts[0].answer(true);
  assert.equal(await b.verified, true);
  assert.equal(h1().host_key_fingerprint, hostKeyFingerprint(keyBlob('real')));
});

test('host address edited while the prompt is open: the key is not stored', async () => {
  reset();
  const { verified } = await connect('real');
  await tick();
  h1().hostname = 'other.example';
  prompts[0].answer(true);
  assert.equal(await verified, false);
  assert.equal(h1().host_key_fingerprint, null);
});

test('jump route edited while the prompt is open: the key is not stored', async () => {
  reset();
  h1().jump_host_id = 'j1';
  const { verified } = await connect('real');
  await tick();
  hosts.get('j1')!.hostname = 'evil-bastion.example';
  prompts[0].answer(true);
  assert.equal(await verified, false);
  assert.equal(h1().host_key_fingerprint, null);
});

test('jump host edited between the route snapshot and the prompt: refused without asking', async () => {
  reset();
  h1().jump_host_id = 'j1';
  const route = await loadHostRoute('h1'); // the connection is built from this
  hosts.get('j1')!.hostname = 'evil-bastion.example';
  const check = loadHostKeyCheck(route);
  const verified = new Promise<boolean>((resolve) =>
    createHostVerifier(check, 'prod.example:22')(keyBlob('real'), resolve)
  );
  assert.equal(await verified, false);
  assert.equal(prompts.length, 0);
  assert.equal(h1().host_key_fingerprint, null);
});

test('handshake to an address the host no longer has: refused without asking', async () => {
  reset();
  const { verified } = await connect('real', 'old.example:22');
  assert.equal(await verified, false);
  assert.equal(prompts.length, 0);
  assert.equal(h1().host_key_fingerprint, null);
});

test('the connection deadline waits for the prompt, then restarts', async () => {
  reset();
  const { check, verified } = await connect('real');
  let timedOut = false;
  const stop = handshakeDeadline(check, 30, () => (timedOut = true));
  await sleep(80); // well past the deadline, the user is still reading the fingerprint
  assert.equal(timedOut, false);
  assert.equal(prompts.length, 1);
  prompts[0].answer(true);
  assert.equal(await verified, true);
  await sleep(10);
  assert.equal(timedOut, false); // full time again after the answer
  await sleep(60);
  assert.equal(timedOut, true);
  stop();
});

test('deadline without a prompt still expires and closes nothing it should not', async () => {
  reset();
  const client = new EventEmitter();
  const check = loadHostKeyCheck(await loadHostRoute('h1'));
  let timedOut = false;
  watchHandshake(client, check, 20, () => (timedOut = true));
  await sleep(50);
  assert.equal(timedOut, true);
  const ready = new EventEmitter();
  let late = false;
  watchHandshake(ready, check, 20, () => (late = true));
  ready.emit('ready');
  await sleep(50);
  assert.equal(late, false);
});
