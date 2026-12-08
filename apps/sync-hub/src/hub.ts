/**
 * OwnShell team server ("hub"). Stores the signed member list and encrypted, signed items for
 * one team and checks permissions and order. It never sees a team key or any plaintext.
 * See packages/sync-protocol for the trust model.
 */
import { execFileSync } from 'node:child_process';
import { X509Certificate, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import { createServer, type ServerOptions } from 'node:https';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import {
  AUTH_HEADERS,
  AUTH_WINDOW_MS,
  MAX_ITEMS,
  MAX_HISTORY_ITEMS,
  MAX_PENDING,
  MAX_PENDING_PER_ADDRESS,
  MAX_TEAM_BYTES,
  PENDING_TTL_MS,
  PROTOCOL,
  PROTOCOL_HEADER,
  allows,
  checkItem,
  claimBodySchema,
  claimProof,
  joinRequestSchema,
  newSetupCode,
  policyBodySchema,
  requestText,
  sha256,
  verifyPolicy,
  verifyText,
  wireItemSchema,
  type HubInfo,
  type JoinRequest,
  type Member,
  type Policy,
  type SignedPolicy,
  type WireItem,
} from '@ownshell/sync-protocol';

const MAX_BODY = 1024 * 1024;
const MAX_POLICY_BODY = 64 * 1024 * 1024; // a key rotation re-uploads every item

class HttpError extends Error {
  constructor(readonly status: number, code: string) {
    super(code);
  }
}

// ---------------------------------------------------------------------------------------
// Certificate: self-signed, created on first start; clients pin its SHA-256 fingerprint.

export function loadCertificate(dataDir: string): { key: string; cert: string; fp: string } {
  const keyFile = path.join(dataDir, 'tls-key.pem');
  const certFile = path.join(dataDir, 'tls-cert.pem');
  if (!fs.existsSync(certFile) || !fs.existsSync(keyFile)) {
    execFileSync('openssl', [
      'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '3650',
      '-subj', '/CN=ownshell-hub', '-keyout', keyFile, '-out', certFile,
    ], { stdio: 'ignore' });
    fs.chmodSync(keyFile, 0o600);
  }
  const cert = fs.readFileSync(certFile, 'utf8');
  return { key: fs.readFileSync(keyFile, 'utf8'), cert, fp: sha256(new X509Certificate(cert).raw) };
}

// ---------------------------------------------------------------------------------------
// Storage

export function openStore(file: string) {
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS items (kind TEXT NOT NULL, id TEXT NOT NULL, rev TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY (kind, id));
    CREATE TABLE IF NOT EXISTS item_history (kind TEXT NOT NULL, id TEXT NOT NULL, rev TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY (kind, id, rev));
    CREATE TABLE IF NOT EXISTS requests (device TEXT PRIMARY KEY, body TEXT NOT NULL, created_at INTEGER NOT NULL, address TEXT NOT NULL DEFAULT '');
    -- Removed devices may still fetch the signed member list, so they can see they were removed.
    CREATE TABLE IF NOT EXISTS former (device TEXT PRIMARY KEY, sign TEXT NOT NULL);
  `);
  db.exec('INSERT OR IGNORE INTO item_history (kind, id, rev, body) SELECT kind, id, rev, body FROM items');
  const columns = db.prepare('PRAGMA table_info(requests)').all() as Array<{ name: string }>;
  if (!columns.some((c) => c.name === 'address')) db.exec("ALTER TABLE requests ADD COLUMN address TEXT NOT NULL DEFAULT ''");
  const get = (key: string) => (db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value: string } | undefined)?.value;
  const set = (key: string, value: string) => db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
  const transaction = <T>(fn: () => T): T => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  };
  return { db, get, set, transaction };
}

// ---------------------------------------------------------------------------------------

export function createHub(options: { dataDir: string; name: string; port: number; address?: string | null; addresses?: string[]; tls: { key: string; cert: string; fp: string } }) {
  const store = openStore(path.join(options.dataDir, 'hub.db'));
  const { db } = store;
  const fp = options.tls.fp;
  let failedClaims = 0;

  const signedPolicy = (): SignedPolicy | null => {
    const raw = store.get('policy');
    return raw ? (JSON.parse(raw) as SignedPolicy) : null;
  };
  const policy = (): Policy | null => signedPolicy()?.policy ?? null;
  if (!policy() && !store.get('setup_code')) store.set('setup_code', newSetupCode());

  const currentItems = () =>
    (db.prepare('SELECT kind, id, rev, body FROM items ORDER BY kind, id').all() as Array<{ kind: string; id: string; rev: string; body: string }>);

  const info = (): HubInfo => {
    const p = policy();
    return { ownshellHub: PROTOCOL, name: options.name, claimed: !!p, org: p?.org ?? null, root: p?.root ?? null, teamName: p?.name ?? null, addresses: options.addresses };
  };

  /** Verifies the request signature; returns the member, pending or removed device that sent it. */
  function authenticate(req: IncomingMessage, body: string): { device: string; member?: Member; request?: JoinRequest; former?: boolean } {
    const device = String(req.headers[AUTH_HEADERS.device] ?? '');
    const time = String(req.headers[AUTH_HEADERS.time] ?? '');
    const sig = String(req.headers[AUTH_HEADERS.sig] ?? '');
    if (!/^\d{13}$/.test(time) || Math.abs(Date.now() - Number(time)) > AUTH_WINDOW_MS) throw new HttpError(401, 'clock');
    const member = policy()?.members.find((m) => m.device === device);
    const pendingRow = member ? undefined : (db.prepare('SELECT body FROM requests WHERE device = ?').get(device) as { body: string } | undefined);
    const request = pendingRow ? (JSON.parse(pendingRow.body) as JoinRequest) : undefined;
    const formerKey = member || request ? undefined : (db.prepare('SELECT sign FROM former WHERE device = ?').get(device) as { sign: string } | undefined)?.sign;
    const signKey = member?.sign ?? request?.sign ?? formerKey;
    if (!signKey || !verifyText(signKey, requestText(req.method ?? '', req.url ?? '', time, body), sig)) throw new HttpError(401, 'unknown-device');
    return { device, member, request, former: !!formerKey };
  }

  function requireMember(req: IncomingMessage, body: string, need: 'read' | 'admin' = 'read'): Member {
    const { member } = authenticate(req, body);
    if (!member) throw new HttpError(403, 'not-member');
    if (!allows(member.permission, need)) throw new HttpError(403, 'forbidden');
    return member;
  }

  function claim(req: IncomingMessage, body: string) {
    if (policy()) throw new HttpError(409, 'claimed');
    const code = store.get('setup_code')!;
    const proof = Buffer.from(String(req.headers['x-ownshell-proof'] ?? ''));
    const expected = Buffer.from(claimProof(code, fp, body));
    if (failedClaims >= 50) throw new HttpError(429, 'too-many-attempts');
    if (proof.length !== expected.length || !timingSafeEqual(proof, expected)) {
      failedClaims += 1;
      throw new HttpError(403, 'wrong-setup-code');
    }
    const parsed = claimBodySchema.safeParse(JSON.parse(body));
    if (!parsed.success) throw new HttpError(400, 'bad-request');
    const p = verifyPolicy(parsed.data.policy, parsed.data.policy.policy.root);
    if (p.version !== 1 || p.epoch !== 1 || p.members.length !== 1 || p.members[0].permission !== 'admin') throw new HttpError(400, 'bad-policy');
    store.transaction(() => {
      store.set('policy', JSON.stringify(parsed.data.policy));
      db.prepare("DELETE FROM meta WHERE key = 'setup_code'").run();
    });
    return {};
  }

  function join(body: string, address: string) {
    const p = policy();
    if (!p) throw new HttpError(409, 'not-claimed');
    const parsed = joinRequestSchema.safeParse(JSON.parse(body));
    if (!parsed.success) throw new HttpError(400, 'bad-request');
    const request = parsed.data;
    if (p.members.some((m) => m.device === request.device)) return { status: 'member' };
    const existing = db.prepare('SELECT body FROM requests WHERE device = ?').get(request.device) as { body: string } | undefined;
    if (existing) {
      const known = JSON.parse(existing.body) as JoinRequest;
      if (known.sign !== request.sign || known.box !== request.box) throw new HttpError(409, 'device-taken');
      return { status: 'pending' };
    }
    // Anyone who reaches the server can ask: requests expire and one address gets few slots.
    db.prepare('DELETE FROM requests WHERE created_at < ?').run(Date.now() - PENDING_TTL_MS);
    const count = (db.prepare('SELECT COUNT(*) AS n FROM requests').get() as { n: number }).n;
    const fromAddress = (db.prepare('SELECT COUNT(*) AS n FROM requests WHERE address = ?').get(address) as { n: number }).n;
    if (count >= MAX_PENDING || fromAddress >= MAX_PENDING_PER_ADDRESS) throw new HttpError(429, 'too-many-requests');
    db.prepare('INSERT INTO requests (device, body, created_at, address) VALUES (?, ?, ?, ?)').run(request.device, JSON.stringify(request), Date.now(), address);
    return { status: 'pending' };
  }

  function sync(member: Member, includeHistory = false) {
    const requests = member.permission === 'admin'
      ? (db.prepare('SELECT body FROM requests WHERE created_at >= ? ORDER BY created_at').all(Date.now() - PENDING_TTL_MS) as Array<{ body: string }>).map((r) => JSON.parse(r.body) as JoinRequest)
      : [];
    const items = currentItems().map((row) => JSON.parse(row.body) as WireItem);
    const history = includeHistory
      ? (db.prepare('SELECT body FROM item_history ORDER BY kind, id, CAST(rev AS INTEGER), rev').all() as Array<{ body: string }>).map((row) => JSON.parse(row.body) as WireItem)
      : undefined;
    return { policy: signedPolicy()!, items, history, requests, addresses: options.addresses };
  }

  function putItem(member: Member, body: string) {
    const parsed = wireItemSchema.safeParse(JSON.parse(body));
    if (!parsed.success) throw new HttpError(400, 'bad-request');
    const item = parsed.data;
    const { envelope } = item;
    if (envelope.device !== member.device) throw new HttpError(403, 'forbidden');
    try {
      checkItem(item, policy()!);
    } catch {
      // Valid signature but not allowed (e.g. read-only member, delete without delete right).
      throw new HttpError(403, 'forbidden');
    }
    return store.transaction(() => {
      const current = db.prepare('SELECT rev FROM items WHERE kind = ? AND id = ?').get(envelope.kind, envelope.id) as { rev: string } | undefined;
      if ((current?.rev ?? null) !== envelope.parent) throw new HttpError(409, 'conflict');
      if (!current && envelope.deleted) throw new HttpError(409, 'conflict');
      if (!current && (db.prepare('SELECT COUNT(*) AS n FROM items').get() as { n: number }).n >= MAX_ITEMS) throw new HttpError(413, 'too-many-items');
      const stored = (db.prepare('SELECT COALESCE(SUM(LENGTH(body)), 0) AS n FROM items WHERE NOT (kind = ? AND id = ?)').get(envelope.kind, envelope.id) as { n: number }).n;
      if (stored + body.length > MAX_TEAM_BYTES) throw new HttpError(413, 'too-large');
      // shortcut: retain the complete signed chain up to the team size limit; add checkpoints before supporting larger histories.
      const historyBytes = (db.prepare('SELECT COALESCE(SUM(LENGTH(body)), 0) AS n FROM item_history').get() as { n: number }).n;
      const historyItems = (db.prepare('SELECT COUNT(*) AS n FROM item_history').get() as { n: number }).n;
      if (historyItems >= MAX_HISTORY_ITEMS) throw new HttpError(413, 'history-too-large');
      if (historyBytes + body.length > MAX_TEAM_BYTES) throw new HttpError(413, 'history-too-large');
      db.prepare('INSERT INTO item_history (kind, id, rev, body) VALUES (?, ?, ?, ?)').run(envelope.kind, envelope.id, envelope.rev, JSON.stringify(item));
      db.prepare('INSERT INTO items (kind, id, rev, body) VALUES (?, ?, ?, ?) ON CONFLICT(kind, id) DO UPDATE SET rev = excluded.rev, body = excluded.body')
        .run(envelope.kind, envelope.id, envelope.rev, JSON.stringify(item));
      return { rev: envelope.rev };
    });
  }

  function updatePolicy(member: Member, body: string) {
    const parsed = policyBodySchema.safeParse(JSON.parse(body));
    if (!parsed.success) throw new HttpError(400, 'bad-request');
    const current = policy()!;
    let next: Policy;
    try {
      next = verifyPolicy(parsed.data.policy, current.root);
    } catch {
      throw new HttpError(400, 'bad-policy');
    }
    if (next.org !== current.org || next.version !== current.version + 1) throw new HttpError(409, 'conflict');
    if (next.members.find((m) => m.device === member.device)?.permission !== 'admin') throw new HttpError(400, 'bad-policy');
    // Removing a member or lowering a permission requires a new epoch (new key, items re-signed).
    const lowered = current.members.some((old) => {
      const now = next.members.find((m) => m.device === old.device);
      return !now || !allows(now.permission, old.permission) || now.sign !== old.sign || now.box !== old.box;
    });
    const rotate = next.epoch === current.epoch + 1;
    if ((!rotate && next.epoch !== current.epoch) || (lowered && !rotate)) throw new HttpError(400, 'bad-policy');
    const items = parsed.data.items ?? [];
    if (!rotate && items.length > 0) throw new HttpError(400, 'bad-request');

    return store.transaction(() => {
      for (const request of parsed.data.reject ?? []) {
        const row = db.prepare('SELECT body FROM requests WHERE device = ? AND created_at >= ?')
          .get(request.device, Date.now() - PENDING_TTL_MS) as { body: string } | undefined;
        if (!row || !isDeepStrictEqual(joinRequestSchema.parse(JSON.parse(row.body)), request)) throw new HttpError(409, 'conflict');
      }
      if (rotate) {
        const existing = new Map(currentItems().map((row) => [`${row.kind}:${row.id}`, row.rev]));
        const seen = new Set<string>();
        for (const item of items) {
          const key = `${item.envelope.kind}:${item.envelope.id}`;
          if (seen.has(key) || existing.get(key) !== item.envelope.parent || item.envelope.device !== member.device) throw new HttpError(409, 'conflict');
          seen.add(key);
          try {
            checkItem(item, next);
          } catch {
            throw new HttpError(400, 'bad-item');
          }
        }
        if (seen.size !== existing.size) throw new HttpError(409, 'conflict');
        const historyBytes = (db.prepare('SELECT COALESCE(SUM(LENGTH(body)), 0) AS n FROM item_history').get() as { n: number }).n;
        const historyItems = (db.prepare('SELECT COUNT(*) AS n FROM item_history').get() as { n: number }).n;
        const bodies = items.map((item) => JSON.stringify(item));
        if (historyItems + items.length > MAX_HISTORY_ITEMS) throw new HttpError(413, 'history-too-large');
        if (historyBytes + bodies.reduce((sum, body) => sum + body.length, 0) > MAX_TEAM_BYTES) throw new HttpError(413, 'history-too-large');
        for (const [index, item] of items.entries()) {
          db.prepare('INSERT INTO item_history (kind, id, rev, body) VALUES (?, ?, ?, ?)').run(item.envelope.kind, item.envelope.id, item.envelope.rev, bodies[index]);
          db.prepare('UPDATE items SET rev = ?, body = ? WHERE kind = ? AND id = ?').run(item.envelope.rev, bodies[index], item.envelope.kind, item.envelope.id);
        }
      }
      store.set('policy', JSON.stringify(parsed.data.policy));
      for (const old of current.members) {
        if (!next.members.some((m) => m.device === old.device)) db.prepare('INSERT OR REPLACE INTO former (device, sign) VALUES (?, ?)').run(old.device, old.sign);
      }
      for (const m of next.members) db.prepare('DELETE FROM requests WHERE device = ?').run(m.device);
      for (const request of parsed.data.reject ?? []) db.prepare('DELETE FROM requests WHERE device = ?').run(request.device);
      return {};
    });
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const send = (status: number, value: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', [PROTOCOL_HEADER]: String(PROTOCOL) });
      res.end(JSON.stringify(value));
    };
    try {
      const current = policy();
      if (req.headers[PROTOCOL_HEADER] !== String(PROTOCOL) || (current && current.protocol !== PROTOCOL)) {
        req.resume();
        return send(409, { error: 'incompatible-version' });
      }
      const route = `${req.method} ${(req.url ?? '').split('?')[0]}`;
      const body = await readBody(req, route === 'POST /v1/policy' ? MAX_POLICY_BODY : MAX_BODY);
      switch (route) {
        case 'GET /v1/info':
          return send(200, info());
        case 'POST /v1/claim':
          return send(200, claim(req, body));
        case 'POST /v1/join':
          return send(200, join(body, req.socket.remoteAddress ?? ''));
        case 'GET /v1/policy': {
          const { member, former } = authenticate(req, body);
          if (!member && !former) throw new HttpError(403, 'not-member');
          return send(200, { policy: signedPolicy() });
        }
        case 'GET /v1/status': {
          const { member, request } = authenticate(req, body);
          return send(200, { status: member ? 'member' : request ? 'pending' : 'unknown' });
        }
        case 'GET /v1/sync':
          return send(200, sync(requireMember(req, body)));
        case 'GET /v1/sync-history':
          return send(200, sync(requireMember(req, body), true));
        case 'PUT /v1/items':
          return send(200, putItem(requireMember(req, body), body));
        case 'POST /v1/policy':
          return send(200, updatePolicy(requireMember(req, body, 'admin'), body));
        default:
          return send(404, { error: 'not-found' });
      }
    } catch (error) {
      if (error instanceof HttpError) return send(error.status, { error: error.message });
      if (error instanceof SyntaxError) return send(400, { error: 'bad-request' });
      console.error('request failed', error);
      return send(500, { error: 'failed' });
    }
  }

  const server = createServer({ key: options.tls.key, cert: options.tls.cert, minVersion: 'TLSv1.3' } satisfies ServerOptions, (req, res) => void handle(req, res));
  server.requestTimeout = 60_000;
  server.headersTimeout = 10_000;

  const discoveryReply = () => {
    const p = policy();
    return Buffer.from(JSON.stringify({ ownshellHub: PROTOCOL, name: options.name, port: options.port, fp, claimed: !!p, teamName: p?.name ?? null, address: options.address ?? null }));
  };

  return { server, store, info, discoveryReply, setupCode: () => (policy() ? null : store.get('setup_code') ?? null) };
}

function readBody(req: IncomingMessage, limit: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        reject(new HttpError(413, 'too-large'));
        req.destroy();
      } else chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
