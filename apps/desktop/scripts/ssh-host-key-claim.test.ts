import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import * as electron from 'electron';
import { Kysely, SqliteDialect } from 'kysely';
import { HostQueries, type Database } from '@ownshell/core';
import { runIncrementalMigrations } from '../electron/db/incremental-migrations';
import { createHostVerifier } from '../electron/ssh/host-key';
import { initHostKeyStore, loadHostKeyCheck, loadHostRoute } from '../electron/ssh/host-key-store';
import { buildJumpChain } from '../electron/ipc/ssh/jump-chain';

function createDb(): Kysely<Database> {
  const sqlite = new DatabaseSync(':memory:');
  const initSource = readFileSync(path.join(__dirname, '../electron/db/init.ts'), 'utf8');
  const inline = /function getInlineMigration\(\): string \{\s*return `([\s\S]*?)`;/.exec(
    initSource
  );
  assert.ok(inline);
  sqlite.exec(inline[1].replace(/\$\{Date\.now\(\)\}/g, String(Date.now())));
  runIncrementalMigrations(sqlite as never);
  return new Kysely<Database>({
    dialect: new SqliteDialect({
      database: {
        close: () => sqlite.close(),
        prepare(sql: string) {
          const statement = sqlite.prepare(sql);
          return {
            reader: statement.columns().length > 0,
            all: (params: ReadonlyArray<unknown>) => statement.all(...(params as never[])),
            run: (params: ReadonlyArray<unknown>) => statement.run(...(params as never[])),
            iterate: (params: ReadonlyArray<unknown>) => statement.iterate(...(params as never[])),
          };
        },
      },
    }),
  });
}

async function setup() {
  const queries = new HostQueries(createDb());
  const host = (id: string, hostname: string, jump: string | null) =>
    queries.create({
      id,
      label: id,
      hostname,
      port: 22,
      username: 'deploy',
      auth_type: 'password',
      password_encrypted: null,
      key_id: null,
      jump_host_id: jump,
      created_at: 0,
      updated_at: 0,
    });
  await host('j1', 'bastion.example', null);
  await host('h1', 'prod.example', 'j1');
  return queries;
}
const fingerprint = (queries: HostQueries, id = 'h1') =>
  queries.getById(id).then((host) => host?.host_key_fingerprint ?? null);

test('claim stores the key only for the route that was shown', async () => {
  const queries = await setup();
  const shown = await queries.getRoute('h1');
  assert.deepEqual(
    shown.map((hop) => hop.id),
    ['h1', 'j1']
  );
  assert.equal(await queries.claimHostKey('h1', 'SHA256:a', shown, () => true), null); // cancelled
  assert.equal(await fingerprint(queries), null);
  assert.equal(await queries.claimHostKey('h1', 'SHA256:a', shown), 'SHA256:a');
  // An earlier key wins over a later claim.
  assert.equal(await queries.claimHostKey('h1', 'SHA256:b', shown), 'SHA256:a');
  assert.equal(await fingerprint(queries), 'SHA256:a');
});

test('edit of the host or a jump host after the prompt: nothing is stored', async () => {
  for (const [id, update] of [
    ['h1', { hostname: 'other.example', host_key_fingerprint: null }],
    ['h1', { username: 'root' }],
    ['h1', { jump_host_id: null }],
    ['j1', { hostname: 'evil-bastion.example', host_key_fingerprint: null }],
  ] as const) {
    const queries = await setup();
    const shown = await queries.getRoute('h1');
    await queries.update(id, update);
    assert.equal(
      await queries.claimHostKey('h1', 'SHA256:a', shown),
      null,
      `${id} ${Object.keys(update)}`
    );
    assert.equal(await fingerprint(queries), null);
  }
});

test('jump host pin: an edit of the jump host itself stops its own claim', async () => {
  const queries = await setup();
  const shown = await queries.getRoute('j1');
  await queries.update('j1', { port: 2222, host_key_fingerprint: null });
  assert.equal(await queries.claimHostKey('j1', 'SHA256:a', shown), null);
  assert.equal(await fingerprint(queries, 'j1'), null);
});

test('an edit sent during the check-and-write waits for it, then clears the pin', async () => {
  const queries = await setup();
  const shown = await queries.getRoute('h1');
  let edit: Promise<void> | undefined;
  const stored = await queries.claimHostKey('h1', 'SHA256:a', shown, () => {
    edit = queries.update('h1', { hostname: 'other.example', host_key_fingerprint: null });
    return false;
  });
  assert.equal(stored, 'SHA256:a'); // matched what was shown when it was written
  await edit;
  const host = await queries.getById('h1');
  assert.equal(host?.hostname, 'other.example');
  assert.equal(host?.host_key_fingerprint, null); // no old key left on the edited host
});

test('host edited after the user trusted the key, before the write: key not stored', async () => {
  const queries = await setup();
  const prompts: { requestId: string }[] = [];
  (electron.BrowserWindow as unknown as { getAllWindows: () => unknown[] }).getAllWindows = () => [
    {
      isDestroyed: () => false,
      isVisible: () => true,
      webContents: {
        isDestroyed: () => false,
        send: (channel: string, payload: { requestId: string }) => {
          if (channel === 'ssh:host-key:prompt') prompts.push(payload);
        },
      },
    },
  ];
  const claim = queries.claimHostKey.bind(queries);
  // Edit lands after every check in the store, right before the write.
  queries.claimHostKey = async (...args) => {
    await queries.update('h1', { hostname: 'other.example', host_key_fingerprint: null });
    return claim(...args);
  };
  initHostKeyStore(queries);
  const check = loadHostKeyCheck(await loadHostRoute('h1'));
  const verified = new Promise<boolean>((resolve) =>
    createHostVerifier(check, 'prod.example:22')(Buffer.from('real'), resolve)
  );
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(prompts.length, 1);
  const handlers = (electron as unknown as { __testIpcMainHandlers: Map<string, Function> })
    .__testIpcMainHandlers;
  const frame = { url: 'ownshell://app/index.html' };
  await handlers.get('ssh:host-key:answer')!(
    { senderFrame: frame, sender: { mainFrame: frame } },
    { requestId: prompts[0].requestId, trust: true }
  );
  assert.equal(await verified, false);
  assert.equal(await fingerprint(queries), null);
});

function showPrompts() {
  const prompts: { requestId: string; address: string }[] = [];
  (electron.BrowserWindow as unknown as { getAllWindows: () => unknown[] }).getAllWindows = () => [
    {
      isDestroyed: () => false,
      isVisible: () => true,
      webContents: {
        isDestroyed: () => false,
        send: (channel: string, payload: { requestId: string; address: string }) => {
          if (channel === 'ssh:host-key:prompt') prompts.push(payload);
        },
      },
    },
  ];
  const handlers = (electron as unknown as { __testIpcMainHandlers: Map<string, Function> })
    .__testIpcMainHandlers;
  const frame = { url: 'ownshell://app/index.html' };
  const trust = (requestId: string) =>
    handlers.get('ssh:host-key:answer')!(
      { senderFrame: frame, sender: { mainFrame: frame } },
      { requestId, trust: true }
    );
  return { prompts, trust };
}
const noKeys = async () => null;

test('jump chain and host key checks come from one route snapshot', async () => {
  const queries = await setup();
  initHostKeyStore(queries);
  const route = await loadHostRoute('h1');
  // Edit after the snapshot, before the chain is built and before any handshake.
  await queries.update('j1', { hostname: 'evil-bastion.example' });
  const chain = await buildJumpChain(route, noKeys);
  assert.deepEqual(
    chain.map((hop) => [hop.host, hop.hostKey.hostId]),
    [['bastion.example', 'j1']]
  );
  // The bastion hop's check belongs to the snapshot, which no longer matches: no prompt, no pin.
  const { prompts } = showPrompts();
  const verified = new Promise<boolean>((resolve) =>
    createHostVerifier(chain[0].hostKey, 'bastion.example:22')(Buffer.from('real'), resolve)
  );
  assert.equal(await verified, false);
  assert.equal(prompts.length, 0);
  assert.equal(await fingerprint(queries, 'j1'), null);
});

test('jump host edited after its key was trusted, before the write: key not stored', async () => {
  const queries = await setup();
  const claim = queries.claimHostKey.bind(queries);
  queries.claimHostKey = async (...args) => {
    await queries.update('j1', { username: 'root' });
    return claim(...args);
  };
  initHostKeyStore(queries);
  const [hop] = await buildJumpChain(await loadHostRoute('h1'), noKeys);
  const { prompts, trust } = showPrompts();
  const verified = new Promise<boolean>((resolve) =>
    createHostVerifier(hop.hostKey, 'bastion.example:22')(Buffer.from('real'), resolve)
  );
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(prompts.length, 1);
  await trust(prompts[0].requestId);
  assert.equal(await verified, false);
  assert.equal(await fingerprint(queries, 'j1'), null);
});

test('unchanged route: the jump host key is stored after the user trusts it', async () => {
  const queries = await setup();
  initHostKeyStore(queries);
  const [hop] = await buildJumpChain(await loadHostRoute('h1'), noKeys);
  const { prompts, trust } = showPrompts();
  const verified = new Promise<boolean>((resolve) =>
    createHostVerifier(hop.hostKey, 'bastion.example:22')(Buffer.from('real'), resolve)
  );
  await new Promise((resolve) => setTimeout(resolve, 10));
  await trust(prompts[0].requestId);
  assert.equal(await verified, true);
  assert.ok(await fingerprint(queries, 'j1'));
});

test('route snapshot refuses a looping jump host or an unknown host', async () => {
  const queries = await setup();
  initHostKeyStore(queries);
  await queries.update('j1', { jump_host_id: 'h1' });
  await assert.rejects(loadHostRoute('h1'), /Circular jump host reference detected: h1 -> j1 -> h1/);
  await assert.rejects(loadHostRoute('nope'), /SSH host not found/);
});

test('host update clears the pin in the same statement only when the address changes', async () => {
  const queries = await setup();
  const pin = () => queries.update('h1', { host_key_fingerprint: 'SHA256:a' });
  await pin();
  await queries.update('h1', { hostname: 'prod.example', port: 22, username: 'root' });
  assert.equal(await fingerprint(queries), 'SHA256:a'); // same address: kept
  await queries.update('h1', { port: 2222 });
  assert.equal(await fingerprint(queries), null);
  await pin();
  await queries.update('h1', { hostname: 'other.example' });
  assert.equal(await fingerprint(queries), null);
  const host = await queries.getById('h1');
  assert.deepEqual([host?.hostname, host?.port], ['other.example', 2222]);
});
