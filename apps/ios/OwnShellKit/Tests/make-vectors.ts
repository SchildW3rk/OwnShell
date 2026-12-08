/**
 * Writes OwnShellKitTests/vectors.json with the desktop's protocol code, so the Swift tests
 * check the exact bytes the Mac and the server produce. Run from the repository root:
 *   npx esbuild apps/ios/OwnShellKit/Tests/make-vectors.ts --bundle --platform=node --log-level=warning --outfile=/tmp/make-vectors.cjs \
 *     && node /tmp/make-vectors.cjs > apps/ios/OwnShellKit/Tests/OwnShellKitTests/vectors.json
 * Test keys only; nothing here is secret.
 */
import { randomUUID } from 'node:crypto';
import {
  joinCode,
  newBoxKey,
  newSigningKey,
  newTeamKey,
  PROTOCOL,
  requestText,
  sealItem,
  signPolicy,
  wrapKey,
  type Policy,
} from '../../../../packages/sync-protocol/src/index';

const root = newSigningKey();
const admin = { device: randomUUID(), sign: newSigningKey(), box: newBoxKey() };
const phone = { device: randomUUID(), sign: newSigningKey(), box: newBoxKey() };
const reader = { device: randomUUID(), sign: newSigningKey(), box: newBoxKey() };
const org = randomUUID();
const epoch = 3;
const teamKey = newTeamKey();
const member = (d: typeof admin, name: string, permission: 'read' | 'admin') => ({
  device: d.device, name, sign: d.sign.pub, box: d.box.pub, permission, key: wrapKey(teamKey, d.box.pub, org, epoch, d.device),
});
const policy: Policy = {
  protocol: PROTOCOL, org, name: 'Ops "Team" – Zürich ✓', version: 7, epoch, root: root.pub,
  members: [member(admin, 'René\'s MacBook\n', 'admin'), member(phone, 'iPhone', 'read'), member(reader, 'Reader', 'read')],
};
const signed = signPolicy(root, policy);

const hostId = randomUUID();
const hostContent = {
  kind: 'host', id: hostId, updatedAt: 1764850000000,
  fields: { label: 'web-1 😀', hostname: 'web-1.example', port: 22, username: 'deploy', auth_type: 'password', password: 'pa"ss\\w0rd', key_id: null, jump_host_id: null, connection_type: 'ssh', persistent_session: 0 },
};
const host = sealItem(teamKey, { id: admin.device, sign: admin.sign }, { org, kind: 'host', id: hostId, parent: null, epoch }, hostContent);
const credId = randomUUID();
const credentialContent = {
  kind: 'credential', id: credId, updatedAt: 1764850000001,
  fields: { title: 'Grafana', username: 'ops', password: 'secret', url: 'https://grafana.example', notes: 'line 1\nline 2', tags: '' },
};
const credentialBase = { org, kind: 'credential' as const, id: credId, parent: `5:${randomUUID()}`, epoch };
const author = { id: admin.device, sign: admin.sign };
const credential = sealItem(teamKey, author, credentialBase, credentialContent);
const credentialUpdate = { ...credentialBase, parent: credential.envelope.rev };
const updatedCredential = sealItem(teamKey, author, credentialUpdate, {
  ...credentialContent, fields: { ...credentialContent.fields, notes: 'Updated notes' },
});
const otherCredentialRevision = sealItem(teamKey, author, credentialUpdate, credentialContent);
const nextCredential = sealItem(teamKey, author, { ...credentialBase, parent: updatedCredential.envelope.rev }, {
  ...credentialContent, fields: { ...credentialContent.fields, notes: 'Two updates later' },
});
const forkedCredential = sealItem(teamKey, author, { ...credentialBase, parent: otherCredentialRevision.envelope.rev }, {
  ...credentialContent, fields: { ...credentialContent.fields, notes: 'Other branch' },
});
const deletedHost = sealItem(teamKey, author, { org, kind: 'host', id: hostId, parent: host.envelope.rev, epoch }, null);
const otherHostRevision = sealItem(teamKey, author, { org, kind: 'host', id: hostId, parent: host.envelope.rev, epoch }, {
  ...hostContent, updatedAt: 1764850000002, fields: { ...hostContent.fields, label: 'other branch' },
});
const forkedHostDeletion = sealItem(teamKey, author, { org, kind: 'host', id: hostId, parent: otherHostRevision.envelope.rev, epoch }, null);
const deletion = sealItem(teamKey, { id: admin.device, sign: admin.sign }, { org, kind: 'snippet', id: randomUUID(), parent: `9:${randomUUID()}`, epoch }, null);
// Must be rejected: written by a read-only member, and one with a changed signature.
const byReader = sealItem(teamKey, { id: reader.device, sign: reader.sign }, { org, kind: 'snippet', id: randomUUID(), parent: null, epoch }, {
  kind: 'snippet', id: 'x', updatedAt: 1, fields: { label: 'x', command: 'x', category: '' },
});
const tampered = { ...host, sig: host.sig.slice(0, -4) + (host.sig.endsWith('AAAA') ? 'BBBB' : 'AAAA') };

process.stdout.write(JSON.stringify({
  root: root.pub,
  phone: { device: phone.device, sign: phone.sign.priv, box: phone.box.priv, signPub: phone.sign.pub, boxPub: phone.box.pub },
  sync: { policy: signed, items: [host, credential, deletion, byReader, tampered], requests: [], addresses: ['10.13.13.1'] },
  revisions: { updatedCredential, otherCredentialRevision, nextCredential, forkedCredential, deletedHost, otherHostRevision, forkedHostDeletion },
  expected: {
    host: { id: hostId, password: 'pa"ss\\w0rd', label: 'web-1 😀' },
    credential: { id: credId, notes: 'line 1\nline 2' },
    invalid: 2,
    joinCode: joinCode({ sign: phone.sign.pub, box: phone.box.pub }, 'F'.repeat(43), root.pub, org),
    fingerprint: 'F'.repeat(43),
    requestText: requestText('GET', '/v1/sync', '1764850000000', ''),
  },
}, null, 2) + '\n');
