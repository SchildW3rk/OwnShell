/**
 * Talking to a team server: HTTPS pinned to the server's self-signed certificate, signed
 * requests, and LAN discovery by UDP broadcast.
 */
import { X509Certificate } from 'node:crypto';
import dgram from 'node:dgram';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import tls from 'node:tls';
import {
  AUTH_HEADERS,
  DEFAULT_PORT,
  DISCOVER_MESSAGE,
  discoverReplySchema,
  requestText,
  sha256,
  signText,
  type KeyPair,
} from '@ownshell/sync-protocol';

export interface HubEndpoint {
  url: string; // https://host:port
  cert: string; // PEM of the pinned certificate
  fp: string; // sha256 of the certificate, base64url
}

export interface DeviceAuth {
  device: string;
  sign: KeyPair;
}

const MAX_RESPONSE = 80 * 1024 * 1024;
const KNOWN_ERRORS = new Set([
  'conflict', 'forbidden', 'not-member', 'claimed', 'not-claimed', 'wrong-setup-code', 'too-many-attempts',
  'too-many-requests', 'device-taken', 'unknown-device', 'clock', 'too-many-items', 'too-large', 'bad-policy',
]);

function target(url: string): { host: string; port: number } {
  const parsed = new URL(url);
  return { host: parsed.hostname.replace(/^\[|\]$/g, ''), port: Number(parsed.port || DEFAULT_PORT) };
}

/**
 * Reads the server certificate without sending anything else, so a wrong server learns
 * nothing. The caller compares the fingerprint with the expected one.
 */
export function fetchCertificate(url: string): Promise<{ cert: string; fp: string }> {
  const { host, port } = target(url);
  return new Promise((resolve, reject) => {
    const socket = tls.connect({ host, port, rejectUnauthorized: false, servername: net.isIP(host) ? undefined : host, timeout: 5000 }, () => {
      const raw = socket.getPeerCertificate()?.raw;
      socket.destroy();
      if (!raw) return reject(new Error('team:unreachable'));
      resolve({ cert: new X509Certificate(raw).toString(), fp: sha256(raw) });
    });
    socket.on('error', () => reject(new Error('team:unreachable')));
    socket.on('timeout', () => {
      socket.destroy();
      reject(new Error('team:unreachable'));
    });
  });
}

/** Status 409 'conflict' and 403 'forbidden' are returned to the caller; other errors throw team:<code>. */
export function hubRequest<T>(
  endpoint: HubEndpoint,
  method: 'GET' | 'POST' | 'PUT',
  path: string,
  options: { body?: unknown; auth?: DeviceAuth; headers?: (body: string) => Record<string, string> } = {}
): Promise<T> {
  const body = options.body === undefined ? '' : JSON.stringify(options.body);
  const headers: Record<string, string> = { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)) };
  if (options.auth) {
    const time = String(Date.now());
    headers[AUTH_HEADERS.device] = options.auth.device;
    headers[AUTH_HEADERS.time] = time;
    headers[AUTH_HEADERS.sig] = signText(options.auth.sign, requestText(method, path, time, body));
  }
  Object.assign(headers, options.headers?.(body));
  const { host, port } = target(endpoint.url);
  let wrongServer = false;

  return new Promise<T>((resolve, reject) => {
    const req = https.request(
      {
        host,
        port,
        method,
        path,
        headers,
        agent: false,
        timeout: 20_000,
        minVersion: 'TLSv1.3',
        // The pinned certificate is the only trust anchor, and it must be exactly that one.
        ca: endpoint.cert,
        checkServerIdentity: (_host, cert) => {
          if (sha256(cert.raw) === endpoint.fp) return undefined;
          wrongServer = true;
          return new Error('team:wrong-server');
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_RESPONSE) req.destroy(new Error('team:failed'));
          else chunks.push(chunk);
        });
        res.on('end', () => {
          let json: unknown;
          try {
            json = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          } catch {
            return reject(new Error('team:failed'));
          }
          const status = res.statusCode ?? 500;
          if (status < 400) return resolve(json as T);
          const code = String((json as { error?: unknown })?.error ?? '');
          reject(new Error(`team:${KNOWN_ERRORS.has(code) ? code : 'failed'}`));
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('team:unreachable')));
    req.on('error', (error) => reject(new Error(wrongServer ? 'team:wrong-server' : /^team:/.test(error.message) ? error.message : 'team:unreachable')));
    req.end(body);
  });
}

export interface DiscoveredHub {
  url: string;
  name: string;
  fp: string;
  claimed: boolean;
  teamName: string | null;
}

function broadcastAddresses(): string[] {
  const out = new Set<string>(['255.255.255.255']);
  for (const list of Object.values(os.networkInterfaces())) {
    for (const entry of list ?? []) {
      if (entry.family !== 'IPv4' || entry.internal || entry.netmask === '255.255.255.255') continue; // e.g. VPN tunnels
      const ip = entry.address.split('.').map(Number);
      const mask = entry.netmask.split('.').map(Number);
      out.add(ip.map((part, i) => (part | (~mask[i] & 255)) >>> 0).join('.'));
    }
  }
  return [...out];
}

/** Asks the LAN for team servers; servers answer with name, port and certificate fingerprint. */
export function discoverHubs(timeoutMs = 1500): Promise<DiscoveredHub[]> {
  return new Promise((resolve) => {
    const found = new Map<string, DiscoveredHub>();
    const socket = dgram.createSocket('udp4');
    const finish = () => {
      socket.close();
      resolve([...found.values()].sort((a, b) => a.name.localeCompare(b.name)));
    };
    socket.on('message', (message, remote) => {
      try {
        const reply = discoverReplySchema.parse(JSON.parse(message.toString('utf8')));
        const known = found.get(reply.fp);
        // One server answers on several addresses; prefer one the others can reach too.
        if (known && !known.url.includes('//127.')) return;
        found.set(reply.fp, { url: `https://${reply.address ?? remote.address}:${reply.port}`, name: reply.name, fp: reply.fp, claimed: reply.claimed, teamName: reply.teamName });
      } catch {
        // not a team server
      }
    });
    socket.on('error', () => finish());
    socket.bind(0, () => {
      socket.setBroadcast(true);
      for (const address of [...broadcastAddresses(), '127.0.0.1']) {
        try {
          socket.send(DISCOVER_MESSAGE, DEFAULT_PORT, address, () => undefined);
        } catch {
          // one unusable interface must not stop the search on the others
        }
      }
      setTimeout(finish, timeoutMs);
    });
  });
}
