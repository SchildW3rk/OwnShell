import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseSshConfig } from '../electron/ssh-config/parse';

const opts = { home: '/Users/me', defaultUser: 'me' };

test('hosts inherit options with first-value-wins and skip wildcard aliases', () => {
  const { entries } = parseSshConfig(
    `
# comment
User global
Host web-1 web-2
  HostName %h.example.com
  Port 2222
Host db
  HostName=10.0.0.5
  User "postgres admin"
  IdentityFile ~/.ssh/db_key
  ProxyJump bastion
Host bastion
  HostName bastion.example.com
  IdentityFile id_bastion
Host *.internal !secret.internal
  User internal
Host *
  User ignored
  Port 2200
  IdentityFile ~/.ssh/fallback
`,
    opts
  );
  assert.deepEqual(
    entries.map((e) => [e.alias, e.hostname, e.user, e.port, e.identityFile, e.proxyJump]),
    [
      ['web-1', 'web-1.example.com', 'global', 2222, '/Users/me/.ssh/fallback', null],
      ['web-2', 'web-2.example.com', 'global', 2222, '/Users/me/.ssh/fallback', null],
      ['db', '10.0.0.5', 'global', 2200, '/Users/me/.ssh/db_key', 'bastion'],
      ['bastion', 'bastion.example.com', 'global', 2200, '/Users/me/.ssh/id_bastion', null],
    ]
  );
});

test('defaults apply when the config sets nothing, and negated patterns exclude', () => {
  const { entries } = parseSshConfig(
    `Host a.internal secret.internal
Host *.internal !secret.internal
  User internal
  IdentityFile none
  ProxyJump j1,j2
  Port 99999`,
    opts
  );
  const [a, secret] = entries;
  assert.equal(a.user, 'internal');
  assert.equal(a.identityFile, null);
  assert.equal(a.proxyJump, 'j1');
  assert.equal(a.multiHopJump, true);
  assert.equal(a.port, 22);
  assert.equal(secret.user, 'me');
  assert.equal(secret.proxyJump, null);
});

test('Include and Match are skipped and counted, Match options do not leak', () => {
  const parsed = parseSshConfig(
    `Include ~/.ssh/conf.d/*
Host one
  HostName one.example
Match host one
  User leaked
Host two`,
    opts
  );
  assert.equal(parsed.skippedIncludes, 1);
  assert.equal(parsed.skippedMatchBlocks, 1);
  assert.deepEqual(
    parsed.entries.map((e) => [e.alias, e.user]),
    [
      ['one', 'me'],
      ['two', 'me'],
    ]
  );
});

test('IdentityFile tokens use the resolved hostname for %h and the alias for %n', () => {
  const [entry] = parseSshConfig(
    `Host prod
  HostName prod.example.com
  User deploy
  IdentityFile ~/.ssh/%h_%r_%n_%%h`,
    opts
  ).entries;
  assert.equal(entry.identityFile, '/Users/me/.ssh/prod.example.com_deploy_prod_%h');
});
