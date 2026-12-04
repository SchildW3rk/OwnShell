import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  hostAlias,
  isExportable,
  sshUrl,
  toSshConfig,
  type ExportHost,
} from '../src/features/servers/mobileExport';

const host = (id: string, label: string, extra: Partial<ExportHost> = {}): ExportHost => ({
  id,
  label,
  hostname: `${id}.example.com`,
  port: 22,
  username: 'deploy',
  jump_host_id: null,
  ...extra,
});

test('ssh URLs work for default ports, custom ports, IPv6 and odd usernames', () => {
  assert.equal(sshUrl(host('web', 'Web')), 'ssh://deploy@web.example.com');
  assert.equal(sshUrl(host('web', 'Web', { port: 2222 })), 'ssh://deploy@web.example.com:2222');
  assert.equal(sshUrl(host('v6', 'v6', { hostname: '2001:db8::1' })), 'ssh://deploy@[2001:db8::1]');
  assert.equal(sshUrl(host('x', 'x', { username: 'a@b' })), 'ssh://a%40b@x.example.com');
});

test('SSH config includes needed jump hosts first, with unique safe aliases', () => {
  const bastion = host('bastion', 'Bastion');
  const web = host('web', 'Prod Web *1', { jump_host_id: 'bastion', port: 2200 });
  const web2 = host('web2', 'Prod Web *1');
  const config = toSshConfig([web, web2], [bastion, web, web2]);
  assert.equal(
    config,
    `# Exported from OwnShell. Contains no passwords or keys.

Host Bastion
  HostName bastion.example.com
  User deploy
  Port 22

Host Prod-Web-1
  HostName web.example.com
  User deploy
  Port 2200
  ProxyJump Bastion

Host Prod-Web-1-2
  HostName web2.example.com
  User deploy
  Port 22
`
  );
  assert.equal(hostAlias('  '), 'host');
});

test('a jump host loop does not hang the export', () => {
  const a = host('a', 'a', { jump_host_id: 'b' });
  const b = host('b', 'b', { jump_host_id: 'a' });
  assert.match(toSshConfig([a], [a, b]), /Host b[\s\S]*Host a/);
});

test('hosts that could inject config directives or redirect the URL are not exported', () => {
  const evil = [
    host('a', 'a', { hostname: 'example.org\n  ProxyCommand touch /tmp/pwned' }),
    host('b', 'b', { hostname: 'trusted.example@other.example' }),
    host('c', 'c', { hostname: 'host/path?x#y' }),
    host('d', 'd', { username: 'deploy\r\n  ProxyCommand x' }),
    host('e', 'e', { username: 'two words' }),
    host('f', 'f', { hostname: '"quoted"' }),
  ];
  for (const h of evil) {
    assert.equal(isExportable(h), false, h.id);
    assert.equal(sshUrl(h), null, h.id);
  }
  const config = toSshConfig(evil, evil);
  assert.doesNotMatch(config, /ProxyCommand|other\.example|Host /);
  assert.equal(hostAlias('web\n  ProxyCommand x %h'), 'web-ProxyCommand-x-h');
  assert.equal(isExportable(host('ip', 'ip', { hostname: '[2001:db8::1]' })), true);
  assert.equal(isExportable(host('ip4', 'ip4', { hostname: '10.0.0.12' })), true);
});

test('a valid host behind an invalid jump host is exported without the jump', () => {
  const badJump = host('j', 'jump', { hostname: 'bad host' });
  const web = host('w', 'web', { jump_host_id: 'j' });
  const config = toSshConfig([web], [badJump, web]);
  assert.match(config, /Host web/);
  assert.doesNotMatch(config, /ProxyJump|bad host/);
});
