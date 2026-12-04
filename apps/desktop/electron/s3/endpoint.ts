import { lookup } from 'node:dns';
import { BlockList, isIP, type LookupFunction } from 'node:net';

const metadata = new BlockList();
metadata.addAddress('169.254.169.254');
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

function s3AddressAllowed(address: string, saved: boolean, localOnly: boolean): boolean {
  const family = isIP(address) === 6 ? 'ipv6' : 'ipv4';
  const local = privateAddresses.check(address, family);
  return !metadata.check(address, family) && (localOnly ? local : saved || !local);
}

export function assertS3Endpoint(endpoint: string, saved: boolean): URL {
  const url = new URL(endpoint);
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const localOnly = url.protocol === 'http:';
  if ((url.protocol !== 'https:' && !(saved && localOnly)) ||
      url.username || url.password || (isIP(host) && !s3AddressAllowed(host, saved, localOnly))) {
    throw new Error('Invalid S3 endpoint');
  }
  return url;
}

/** Filter the actual socket lookup, so a DNS change cannot bypass endpoint validation. */
export function s3Lookup(saved: boolean, localOnly = false): LookupFunction {
  return (hostname, options, callback) => {
    lookup(hostname, { ...options, all: true }, (error, addresses) => {
      if (error || !addresses.length || addresses.some(({ address }) => !s3AddressAllowed(address, saved, localOnly))) {
        callback(new Error('Invalid S3 endpoint'), '', 0);
      } else if (options.all) {
        callback(null, addresses);
      } else {
        callback(null, addresses[0].address, addresses[0].family);
      }
    });
  };
}
