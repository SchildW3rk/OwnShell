import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  hostAlias,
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
