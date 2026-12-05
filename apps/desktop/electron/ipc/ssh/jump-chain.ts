import type { HostsTable } from '@ownshell/core';
import type { JumpHostConfig } from '../../ssh/ssh2-adapter';
import { cryptoManager } from '../../security/crypto';
import type { GetKeyById } from './types';
import { loadHostKeyCheck } from '../../ssh/host-key-store';

/**
 * Jump hosts of `route` (from loadHostRoute: target first, then its jump hosts), ordered from
 * first hop to the hop next to the target. Each hop's host key check uses the same snapshot.
 */
export async function buildJumpChain(
  route: HostsTable[],
  getKeyById: GetKeyById
): Promise<JumpHostConfig[]> {
  const chain: JumpHostConfig[] = [];

  for (let i = route.length - 1; i >= 1; i--) {
    const host = route[i];
    let password: string | undefined;
    let privateKey: string | undefined;
    let passphrase: string | undefined;

    if (host.auth_type === 'password' && host.password_encrypted) {
      password = cryptoManager.decryptData(host.password_encrypted);
    } else if (host.auth_type === 'key' && host.key_id) {
      const key = await getKeyById(host.key_id);
      if (key) {
        privateKey = cryptoManager.decryptData(key.private_key_encrypted).trim() + '\n';
        if (key.passphrase_encrypted) {
          passphrase = cryptoManager.decryptData(key.passphrase_encrypted);
        }
      }
    }

    chain.push({
      label: host.label,
      host: host.hostname,
      port: host.port,
      username: host.username,
      password,
      privateKey,
      passphrase,
      hostKey: loadHostKeyCheck(route.slice(i)),
    });
  }

  return chain;
}
