import type { Duplex } from 'node:stream';
import { createBackgroundSSHSession, getOrCreateBackgroundSession, getSSHClient } from '../ipc/ssh';
import { hostRouteKey, isRouteCurrent, type PinnedHostRouteHop } from '../ssh/host-key-store';
import { sshSessionManager } from '../ssh/session-manager';
import { ApiRequestError } from './prepare-request';

export async function assertApiSshRouteCurrent(hostId: string, routeKey: string | undefined): Promise<void> {
  if (!(await isRouteCurrent(hostId, routeKey))) {
    throw new ApiRequestError('SSH_ROUTE_CHANGED', 'The SSH route changed. Reconnect and try again.');
  }
}

/** A first connection can add pins. Use only pins established over the route first read. */
export async function establishApiSshPins<T extends PinnedHostRouteHop>(
  hostId: string, route: T[], readRoute: () => Promise<T[]>
): Promise<T[]> {
  if (route.every((hop) => hop.host_key_fingerprint)) return route;
  await assertApiSshRouteCurrent(hostId, hostRouteKey(route));
  let sessionId: string;
  try {
    sessionId = await getOrCreateBackgroundSession(hostId);
  } catch {
    throw new ApiRequestError('NETWORK_HOST_UNAVAILABLE', 'The SSH connection could not be established');
  }
  const pinned = await readRoute();
  const existingPins = new Map(route.map((hop) => [hop.id, hop.host_key_fingerprint]));
  const sameRoute = hostRouteKey(pinned.map((hop) => ({
    ...hop, host_key_fingerprint: existingPins.get(hop.id),
  }))) === hostRouteKey(route);
  const changedPin = pinned.some((hop) => {
    const expected = existingPins.get(hop.id);
    return !hop.host_key_fingerprint || (expected && expected !== hop.host_key_fingerprint);
  });
  const session = sshSessionManager.getSession(sessionId);
  if (!sameRoute || changedPin || session?.route !== hostRouteKey(pinned)) {
    throw new ApiRequestError('SSH_ROUTE_CHANGED', 'The SSH route changed. Reconnect and try again.');
  }
  return pinned;
}

/** Opens a direct-tcpip channel from the SSH host to host:port. */
export async function openHostStream(hostId: string, host: string, port: number, routeKey: string | undefined): Promise<Duplex> {
  await assertApiSshRouteCurrent(hostId, routeKey);
  const matchesRoute = (session: ReturnType<typeof sshSessionManager.getSession>) =>
    !!routeKey && session?.hostId === hostId && session.route === routeKey && session.client?.isConnected();
  const existing = sshSessionManager.getAllSessions().find(matchesRoute);
  let sessionId = existing?.id ?? await getOrCreateBackgroundSession(hostId);
  // The shared background cache is keyed by host ID and can still hold the old route.
  if (!matchesRoute(sshSessionManager.getSession(sessionId))) {
    await assertApiSshRouteCurrent(hostId, routeKey);
    sessionId = await createBackgroundSSHSession(hostId);
  }
  await assertApiSshRouteCurrent(hostId, routeKey);
  if (!matchesRoute(sshSessionManager.getSession(sessionId))) {
    throw new ApiRequestError('SSH_ROUTE_CHANGED', 'The SSH route changed. Reconnect and try again.');
  }
  const client = getSSHClient(sessionId);
  if (!client) throw new Error('SSH session is not available');
  return new Promise((resolve, reject) => {
    client.forwardOut('127.0.0.1', 0, host, port, (error, stream) =>
      error ? reject(error) : resolve(stream)
    );
  });
}
