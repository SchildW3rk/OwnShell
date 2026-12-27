import dns from 'node:dns/promises';
import { isIP, type LookupFunction } from 'node:net';
import { MongoClient, type MongoClientOptions } from 'mongodb';
import { ConnectionString } from 'mongodb-connection-string-url';
import { confirmPrivateDestination } from '../../ipc/s3/private-destination';
import { findSessionByHostId, getSSHClient } from '../../ipc/ssh';
import { destinationKind, resolveDestination } from '../../s3/endpoint';
import { cryptoManager } from '../../security/crypto';
import { logger } from '../../logger';
import { sshSessionManager } from '../../ssh/session-manager';
import { createNetworkAdapter, type NetworkAdapterConfig } from './adapter-factory';
import { describeConnectionError } from './errors';
import { buildTlsOptions } from './tls-options';
import { applyUriCredentials, MongoUriOptionError } from './uri-credentials';
import { setupDatabaseTunnel, stopDatabaseTunnel } from './tunnel';
import {
  assertSafeMongoOptions, isBlockedMongoHost, mongoAuthority, mongoTarget, parseMongoSeed,
} from '../adapters/mongodb-adapter';
import type { MongoDestinationGuard } from '../adapters/mongodb-adapter-types';
import type { AnyAdapter, TestConnectionConfig } from './types';

export { mongoAuthority };

type MongoConfirmation = (...args: Parameters<typeof confirmPrivateDestination>) => Promise<boolean>;
export type MongoTestCode = 'MONGO_TEST_SSH_SESSION_REQUIRED' | 'MONGO_TEST_SSH_IP_REQUIRED';

/**
 * Test a database connection without saving it.
 */
export async function testDatabaseConnection(
  config: TestConnectionConfig,
  confirm: MongoConfirmation = confirmPrivateDestination
): Promise<{ success: boolean; error?: string; code?: string }> {
  if (config.type === 'mongodb') {
    try {
      return await testMongoConnection(config, confirm);
    } catch (error) {
      if (error instanceof MongoUriOptionError && error.code) {
        return { success: false, code: error.code };
      }
      logger.warn('MongoDB connection test failed');
      return { success: false };
    }
  }

  let adapter: AnyAdapter | null = null;
  let tunnelResult:
    | { tunnelId: string; sshSessionId: string; autoCreatedSshSession: boolean; localPort: number }
    | null = null;

  try {
    logger.info('Testing database connection', {
      type: config.type,
      host: config.host,
      port: config.port,
      connectionMode: config.connectionMode || 'local',
      executionMode: config.executionMode || 'direct',
    });

    const connectionId = `test-${Date.now()}`;
    const adapterConfig: NetworkAdapterConfig = {
      ...config,
      id: connectionId,
      name: config.name || 'Test connection',
      connectionMode: shouldUseSshTunnel(config) ? 'ssh' : 'local',
      sshTunnelEnabled: shouldUseSshTunnel(config),
      executionMode: config.executionMode || 'direct',
      readPreference: config.readPreference as NetworkAdapterConfig['readPreference'],
    };
    let host = config.host;
    let port = config.port;

    if (shouldUseSshTunnel(config)) {
      tunnelResult = await setupDatabaseTunnel(adapterConfig, undefined, connectionId);
      host = '127.0.0.1';
      port = tunnelResult.localPort;
    }

    adapter = createNetworkAdapter(adapterConfig, host, port);
    await adapter.connect();

    logger.info('Database connection test successful');
    return { success: true };
  } catch (error) {
    const { message, code } = describeConnectionError(error);
    logger.error('Database connection test failed', { error: message });
    return { success: false, error: message, code };
  } finally {
    if (adapter) {
      try {
        await adapter.disconnect();
      } catch {
        // Ignore disconnect errors during cleanup.
      }
    }

    if (tunnelResult) {
      try {
        await stopDatabaseTunnel(tunnelResult.tunnelId);
      } catch {
        // Ignore tunnel cleanup errors during test cleanup.
      }

      if (tunnelResult.autoCreatedSshSession) {
        sshSessionManager.disconnect(tunnelResult.sshSessionId, 'db-test-complete');
      }
    }
  }
}

function shouldUseSshTunnel(config: TestConnectionConfig): boolean {
  return config.connectionMode === 'ssh' || config.sshTunnelEnabled === true;
}

function mongoProbeUri(config: TestConnectionConfig): ConnectionString {
  if (!shouldUseSshTunnel(config) && config.connectionUri) {
    return new ConnectionString(applyUriCredentials(config.connectionUri, config.username, config.password));
  }

  // Reject URI delimiters in a standalone host field before building a URI.
  const host = config.host.replace(/^\[|\]$/g, '');
  if (!isIP(host) && !/^[a-z0-9._-]+$/i.test(host)) throw new Error('Invalid MongoDB target');
  const uri = new ConnectionString(`mongodb://${mongoAuthority(host, config.port)}/${encodeURIComponent(config.database ?? '')}`);
  if (config.username) uri.username = encodeURIComponent(config.username);
  if (config.username && config.password) uri.password = encodeURIComponent(config.password);
  if (config.username) uri.searchParams.set('authSource', config.authDatabase || 'admin');
  if (config.replicaSet) uri.searchParams.set('replicaSet', config.replicaSet);
  if (config.directConnection !== undefined) uri.searchParams.set('directConnection', String(config.directConnection));
  if (config.readPreference) uri.searchParams.set('readPreference', config.readPreference);
  return uri;
}

async function resolveMongoSeeds(uri: ConnectionString): Promise<string[]> {
  if (!uri.isSRV) return uri.hosts;
  const host = uri.hosts[0].toLowerCase().replace(/\.$/, '');
  const service = uri.searchParams.get('srvServiceName') ?? 'mongodb';
  if (!/^[a-z0-9-]+$/i.test(service)) throw new Error('Invalid MongoDB SRV service');
  const [records, txtRecords] = await Promise.all([
    dns.resolveSrv(`_${service}._tcp.${host}`),
    dns.resolveTxt(host).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENODATA' || error.code === 'ENOTFOUND') return [];
      throw error;
    }),
  ]);

  const labels = host.split('.');
  const domain = labels.length < 3 ? host : labels.slice(1).join('.');
  const seeds = records.map(({ name, port }) => {
    const target = name.toLowerCase().replace(/\.$/, '');
    if (!/^[a-z0-9.-]+$/.test(target) || !target.endsWith(`.${domain}`) || target === host && labels.length < 3) {
      throw new Error('Invalid MongoDB SRV target');
    }
    return mongoAuthority(target, port);
  });

  if (txtRecords.length > 1) throw new Error('Invalid MongoDB TXT configuration');
  for (const [option, value] of new URLSearchParams(txtRecords[0]?.join(''))) {
    if (!['authSource', 'replicaSet', 'loadBalanced'].includes(option) || !value) {
      throw new Error('Invalid MongoDB TXT option');
    }
    if (!uri.searchParams.has(option)) uri.searchParams.set(option, value);
  }
  if (!uri.searchParams.has('tls') && !uri.searchParams.has('ssl')) uri.searchParams.set('tls', 'true');
  uri.searchParams.delete('srvServiceName');
  uri.searchParams.delete('srvMaxHosts');
  return seeds;
}

async function resolveMongoDestination(host: string) {
  if (isBlockedMongoHost(host)) throw new Error('Invalid MongoDB destination');
  const addresses = await resolveDestination(host);
  if (addresses.some(({ address }) => isBlockedMongoHost(address))) throw new Error('Invalid MongoDB destination');
  return addresses;
}

/**
 * Checks a direct (not SSH) MongoDB connect: no seed (after SRV resolution) may be or resolve to a
 * metadata address, and private seeds need one confirmation. The guard keeps both rules for hosts
 * the driver finds later (replica set members, SRV targets). Null when the user declined.
 */
export async function guardMongoDestinations(
  config: TestConnectionConfig,
  confirm: (destination: string) => Promise<boolean>
): Promise<MongoDestinationGuard | null> {
  const uri = mongoProbeUri({ ...config, password: undefined });
  assertSafeMongoOptions(uri);
  const target = mongoTarget(uri);
  const seeds = await resolveMongoSeeds(uri);
  if (!seeds.length || seeds.length > 20) throw new Error('Invalid MongoDB seed list');
  const privateSeeds: string[] = [];
  for (const seed of seeds) {
    const { host, port } = parseMongoSeed(seed);
    const addresses = await resolveMongoDestination(host);
    if (addresses.some(({ address }) => destinationKind(address) === 'private')) {
      privateSeeds.push(mongoAuthority(host, port));
    }
  }
  // Private members are allowed only when the user allowed a private seed.
  const allowPrivate = privateSeeds.length > 0;
  if (allowPrivate && !await confirm(privateSeeds.join('\n'))) return null;
  const allowsAddress = (address: string) => {
    const kind = destinationKind(address);
    return kind === 'public' || (kind === 'private' && allowPrivate);
  };
  // Resolved again at every socket, so a DNS answer cannot change after the check.
  const lookup: LookupFunction = (hostname, options, callback) => {
    resolveMongoDestination(hostname).then((addresses) => {
      const matching = addresses.filter(({ family }) => !options.family || family === options.family);
      if (!matching.length || !matching.every(({ address }) => allowsAddress(address))) {
        callback(new Error('Invalid MongoDB destination'), '', 0);
      } else if (options.all) callback(null, matching);
      else callback(null, matching[0].address, matching[0].family);
    }, (error: Error) => callback(error, '', 0));
  };
  return { lookup, allowsAddress, target };
}

export async function prepareMongoProbes(config: TestConnectionConfig) {
  const uri = mongoProbeUri(config);
  assertSafeMongoOptions(uri);
  if ([...uri.searchParams.keys()].some((name) => /^(tls.*file|authmechanismproperties)/i.test(name))) {
    throw new Error('Unsupported MongoDB probe option');
  }

  const seeds = await resolveMongoSeeds(uri);
  if (!seeds.length || seeds.length > 20) throw new Error('Invalid MongoDB seed list');
  if (uri.searchParams.get('loadBalanced') === 'true' && seeds.length !== 1) {
    throw new Error('Invalid MongoDB load-balanced seed list');
  }
  return Promise.all(seeds.map(async (seed) => {
    const { host, port } = parseMongoSeed(seed);
    const addresses = await resolveMongoDestination(host);
    const lookup: LookupFunction = (hostname, options, callback) => {
      const matching = hostname === host ? addresses.filter(({ family }) => !options.family || family === options.family) : [];
      if (!matching.length) callback(new Error('Invalid MongoDB lookup'), '', 0);
      else if (options.all) callback(null, matching);
      else callback(null, matching[0].address, matching[0].family);
    };
    const direct = new ConnectionString(uri.toString().replace(/^mongodb\+srv:/i, 'mongodb:'));
    direct.hosts = [mongoAuthority(host, port)];
    // The driver's lookup hook cannot intercept discovered IP literals. Restrict
    // this probe to its validated seed. A load balancer already uses one server.
    direct.searchParams.set('directConnection', direct.searchParams.get('loadBalanced') === 'true' ? 'false' : 'true');
    return { uri: direct, host, port, lookup, privateTarget: addresses.some(({ address }) => destinationKind(address) === 'private') };
  }));
}

async function probeMongo(uri: ConnectionString, config: TestConnectionConfig, options: MongoClientOptions = {}) {
  const tls = buildTlsOptions(config.sslMode, { ca: config.sslCa });
  const client = new MongoClient(uri.toString(), {
    serverSelectionTimeoutMS: 10000,
    connectTimeoutMS: 10000,
    ...(tls && { tls: true, tlsAllowInvalidCertificates: tls.rejectUnauthorized === false, ca: tls.ca }),
    ...options,
  });
  try {
    await client.connect();
  } finally {
    await client.close();
  }
}

async function testMongoConnection(
  config: TestConnectionConfig,
  confirm: MongoConfirmation
): Promise<{ success: boolean; code?: MongoTestCode }> {
  if (!cryptoManager.isUnlocked()) return { success: false };
  if (!shouldUseSshTunnel(config)) {
    const probes = await prepareMongoProbes(config);
    const privateTargets = probes.filter(({ privateTarget }) => privateTarget);
    if (privateTargets.length && !await confirm('mongodb',
      privateTargets.map(({ host, port }) => mongoAuthority(host, port)).join('\n'))) return { success: false };
    if (!cryptoManager.isUnlocked()) return { success: false };
    const results = await Promise.allSettled(probes.map(({ uri, lookup }) => probeMongo(uri, config, { lookup })));
    return { success: results.some(({ status }) => status === 'fulfilled') };
  }

  // Reuse an established route. Opening a new SSH chain would let another machine
  // resolve unvalidated jump destinations outside the scope of the Mongo probe.
  const sessionId = config.sshHostId && findSessionByHostId(config.sshHostId);
  const session = sessionId && sshSessionManager.getSession(sessionId);
  if (!sessionId || !session || session.isWorkerSession || !getSSHClient(sessionId)) {
    return { success: false, code: 'MONGO_TEST_SSH_SESSION_REQUIRED' };
  }
  const host = config.host.replace(/^\[|\]$/g, '');
  const target = host.toLowerCase() === 'localhost' ? '127.0.0.1' : host;
  const docker = config.executionMode === 'docker';
  if (!docker && !isIP(target)) return { success: false, code: 'MONGO_TEST_SSH_IP_REQUIRED' };
  if (!docker && isBlockedMongoHost(target)) return { success: false };
  const destination = docker ? config.dockerContainer : mongoAuthority(target, config.port);
  if (!destination || !await confirm('mongodb', `${destination} via ${session.hostname}`) ||
      !cryptoManager.isUnlocked()) return { success: false };
  const connectionId = `test-${Date.now()}`;
  const tunnel = await setupDatabaseTunnel({
    ...config, host: docker ? config.host : target, id: connectionId,
    name: config.name || 'Test connection', connectionMode: 'ssh', sshTunnelEnabled: true,
    readPreference: config.readPreference as NetworkAdapterConfig['readPreference'],
  }, sessionId, connectionId, {
    reuseOnly: true,
    validateRemoteHost: (remoteHost) => {
      if (!cryptoManager.isUnlocked() || isBlockedMongoHost(remoteHost)) {
        throw new Error('Invalid MongoDB tunnel target');
      }
    },
  });
  try {
    if (!cryptoManager.isUnlocked()) return { success: false };
    const uri = mongoProbeUri({ ...config, host: '127.0.0.1', port: tunnel.localPort });
    uri.searchParams.set('directConnection', 'true');
    const tls = buildTlsOptions(config.sslMode, { ca: config.sslCa, verifyHost: host });
    await probeMongo(uri, config, tls?.checkServerIdentity
      ? { checkServerIdentity: tls.checkServerIdentity, servername: tls.servername } : {});
    return { success: true };
  } finally {
    await stopDatabaseTunnel(tunnel.tunnelId);
  }
}
