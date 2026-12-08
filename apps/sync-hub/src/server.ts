/**
 * Starts the OwnShell team server and answers discovery broadcasts in the LAN.
 *
 * Environment: HUB_DATA (default /data), HUB_PORT (7464, TCP and UDP), HUB_BIND (0.0.0.0),
 * HUB_NAME (host name), HUB_ADDRESS (address to announce when the server runs behind NAT, e.g.
 * Docker without host networking), HUB_ADDRESSES (comma-separated addresses to give devices for
 * the invite, default: HUB_ADDRESS and the machine's own addresses, e.g. LAN and WireGuard),
 * HUB_DISCOVERY=off to stay silent in the LAN.
 */
import dgram from 'node:dgram';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_PORT, DISCOVER_MESSAGE } from '@ownshell/sync-protocol';
import { createHub, loadCertificate } from './hub';

const DATA = path.resolve(process.env.HUB_DATA ?? '/data');
const PORT = Number(process.env.HUB_PORT ?? DEFAULT_PORT);
const BIND = process.env.HUB_BIND ?? '0.0.0.0';
const NAME = (process.env.HUB_NAME ?? os.hostname()).slice(0, 100);
const DISCOVERY = process.env.HUB_DISCOVERY !== 'off';
const ADDRESS = process.env.HUB_ADDRESS?.trim() || null;

/** Addresses devices may use to reach this server; container bridges are left out. */
function ownAddresses(): string[] {
  const configured = process.env.HUB_ADDRESSES?.split(',').map((a) => a.trim()).filter(Boolean);
  if (configured?.length) return configured.slice(0, 8);
  const found = Object.entries(os.networkInterfaces())
    .filter(([name]) => !/^(docker|br-|veth|cni|flannel|virbr)/.test(name))
    .flatMap(([, list]) => (list ?? []).filter((e) => e.family === 'IPv4' && !e.internal).map((e) => e.address));
  return [...new Set([...(ADDRESS ? [ADDRESS] : []), ...found])].slice(0, 8);
}

function main() {
  fs.mkdirSync(DATA, { recursive: true, mode: 0o700 });
  const tls = loadCertificate(DATA);
  const hub = createHub({ dataDir: DATA, name: NAME, port: PORT, address: ADDRESS, addresses: ownAddresses(), tls });
  hub.server.listen(PORT, BIND, () => {
    console.log(`OwnShell team server "${NAME}" listening on https://${BIND}:${PORT}`);
    console.log(`Certificate fingerprint: ${tls.fp}`);
    console.log(`Addresses for devices: ${hub.info().addresses?.join(', ') || '-'}`);
    const code = hub.setupCode();
    if (code) console.log(`Not set up yet. In OwnShell open Vault → Team server, pick this server and enter the setup code: ${code}`);
  });

  if (DISCOVERY) {
    const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    socket.on('message', (message, remote) => {
      if (message.toString('utf8') === DISCOVER_MESSAGE) socket.send(hub.discoveryReply(), remote.port, remote.address);
    });
    socket.on('error', (error) => console.error('discovery disabled:', error.message));
    socket.bind(PORT, BIND === '127.0.0.1' ? BIND : undefined);
  }

  const stop = () => {
    hub.server.close();
    hub.store.db.close();
    process.exit(0);
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

main();
