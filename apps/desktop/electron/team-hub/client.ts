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
  PROTOCOL,
  PROTOCOL_HEADER,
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
  alternatives?: string[]; // other addresses of the same server, e.g. its VPN address
}

export interface DeviceAuth {
  device: string;
  sign: KeyPair;
}

interface RequestOptions {
  body?: unknown;
  auth?: DeviceAuth;
  headers?: (body: string) => Record<string, string>;
  signal?: AbortSignal;
}

const MAX_RESPONSE = 80 * 1024 * 1024;
const KNOWN_ERRORS = new Set([
  'conflict', 'forbidden', 'not-member', 'claimed', 'not-claimed', 'wrong-setup-code', 'too-many-attempts',
  'too-many-requests', 'device-taken', 'unknown-device', 'clock', 'too-many-items', 'too-large', 'bad-policy', 'incompatible-version',
]);

export async function withHubDeadline<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(new Error('team:sync-timeout')), 60_000);
  try {
    return await run(controller.signal);
  } finally {
    clearTimeout(timeout);
  }
}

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

function reachable(url: string, signal?: AbortSignal): Promise<void> {
  const { host, port } = target(url);
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port, timeout: 3000, signal }, () => {
      socket.destroy();
      resolve();
    });
    socket.on('error', reject);
    socket.on('timeout', () => {
      socket.destroy();
      reject(new Error('timeout'));
    });
  });
}

// Address that answered last per server (by certificate), e.g. the VPN address while away.
const lastWorking = new Map<string, string>();

async function pickUrl(endpoint: HubEndpoint, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted();
  const urls = [endpoint.url, ...(endpoint.alternatives ?? [])];
  if (urls.length === 1) return endpoint.url;
  const known = lastWorking.get(endpoint.fp);
  if (known && urls.includes(known)) return known;
  const url = await Promise.any(urls.map((u) => reachable(u, signal).then(() => u))).catch(() => endpoint.url);
  signal?.throwIfAborted();
  lastWorking.set(endpoint.fp, url);
  return url;
}

/**
 * Status 409 'conflict' and 403 'forbidden' are returned to the caller; other errors throw team:<code>.
 * Any address of the server is fine: the certificate is pinned, not the address.
 */
export async function hubRequest<T>(
  endpoint: HubEndpoint,
  method: 'GET' | 'POST' | 'PUT',
  path: string,
  options: RequestOptions = {}
): Promise<T> {
  const url = await pickUrl(endpoint, options.signal);
  try {
    return await requestAt<T>({ ...endpoint, url }, method, path, options);
  } catch (error) {
    if ((error as Error).message !== 'team:unreachable' || !endpoint.alternatives?.length) throw error;
    lastWorking.delete(endpoint.fp); // the network changed: look again
    const next = await pickUrl(endpoint, options.signal);
    if (next === url) throw error;
    return requestAt<T>({ ...endpoint, url: next }, method, path, options);
  }
}

function requestAt<T>(
  endpoint: HubEndpoint,
  method: 'GET' | 'POST' | 'PUT',
  path: string,
  options: RequestOptions
): Promise<T> {
  options.signal?.throwIfAborted();
  const body = options.body === undefined ? '' : JSON.stringify(options.body);
  const headers: Record<string, string> = {
    'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)), [PROTOCOL_HEADER]: String(PROTOCOL),
  };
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
    const fail = (error: Error) => {
      if (options.signal?.aborted) return reject(options.signal.reason);
      reject(new Error(wrongServer ? 'team:wrong-server' : /^team:/.test(error.message) ? error.message : 'team:unreachable'));
    };
    const req = https.request(
      {
        host,
        port,
        method,
        path,
        headers,
        agent: false,
        timeout: 20_000,
        signal: options.signal,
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
        res.on('error', fail);
        if (res.headers[PROTOCOL_HEADER] !== String(PROTOCOL)) {
          req.destroy(new Error('team:incompatible-version'));
          return;
        }
        res.on('close', () => {
          if (!res.complete) fail(new Error('team:unreachable'));
        });
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_RESPONSE) req.destroy(new Error('team:failed'));
          else chunks.push(chunk);
        });
        res.on('end', () => {
          if (options.signal?.aborted) return reject(options.signal.reason);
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
    req.on('error', fail);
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
