import { lookup, type LookupAddress } from 'node:dns';
import { lookup as resolveAddresses } from 'node:dns/promises';
import { BlockList, isIP, type LookupFunction } from 'node:net';

const metadata = new BlockList();
for (const address of ['169.254.169.254', '169.254.170.2', '169.254.170.23', '100.100.100.200']) {
  metadata.addAddress(address);
}
metadata.addAddress('fd00:ec2::254', 'ipv6');

const privateAddresses = new BlockList();
for (const [address, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16], ['224.0.0.0', 3],
] as const) {
  privateAddresses.addSubnet(address, bits);
}
privateAddresses.addAddress('::', 'ipv6');
privateAddresses.addAddress('::1', 'ipv6');
privateAddresses.addSubnet('fc00::', 7, 'ipv6');
privateAddresses.addSubnet('fe80::', 10, 'ipv6');
privateAddresses.addSubnet('ff00::', 8, 'ipv6');

export function destinationKind(address: string): 'public' | 'private' | 'blocked' {
  const family = isIP(address);
  if (!family) return 'blocked';
  const type = family === 6 ? 'ipv6' : 'ipv4';
  if (metadata.check(address, type)) return 'blocked';
  return privateAddresses.check(address, type) ? 'private' : 'public';
}

export function endpointHostname(url: URL): string {
  return url.hostname.replace(/^\[|\]$/g, '');
}

export async function resolveDestination(hostname: string): Promise<LookupAddress[]> {
  const family = isIP(hostname);
  const addresses = family ? [{ address: hostname, family }] : await resolveAddresses(hostname, { all: true });
  if (!addresses.length || addresses.some(({ address }) => destinationKind(address) === 'blocked')) {
    throw new Error('Invalid network destination');
  }
  return addresses;
}

function s3AddressAllowed(address: string, privateApproved: boolean, localOnly: boolean): boolean {
  const kind = destinationKind(address);
  return kind === 'private' ? privateApproved : kind === 'public' && !localOnly;
}

export function assertS3Endpoint(endpoint: string, saved: boolean, privateApproved = saved): URL {
  const url = new URL(endpoint);
  const host = endpointHostname(url);
  const localOnly = url.protocol === 'http:';
  if ((url.protocol !== 'https:' && !(saved && localOnly)) ||
      url.username || url.password || (isIP(host) && !s3AddressAllowed(host, privateApproved, localOnly))) {
    throw new Error('Invalid S3 endpoint');
  }
  return url;
}

/** Filter the actual socket lookup, so a DNS change cannot bypass endpoint validation. */
export function s3Lookup(privateApproved: boolean, localOnly = false, approvedHostname?: string): LookupFunction {
  return (hostname, options, callback) => {
    const allowPrivate = privateApproved && hostname === approvedHostname;
    lookup(hostname, { ...options, all: true }, (error, addresses) => {
      if (error || !addresses.length || addresses.some(({ address }) => !s3AddressAllowed(address, allowPrivate, localOnly))) {
        callback(new Error('Invalid S3 endpoint'), '', 0);
      } else if (options.all) {
        callback(null, addresses);
      } else {
        const { address, family } = addresses[0];
        callback(null, address, family);
      }
    });
  };
}
