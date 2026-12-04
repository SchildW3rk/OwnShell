import { S3ConnectionQueries, SettingsQueries, type Database, type S3ConnectionConfig, type S3ConnectionsTable } from '@ownshell/core';
import { BrowserWindow, type WebContents } from 'electron';
import type { Kysely } from 'kysely';
import { S3Adapter, s3ClientCache } from '../../s3/s3-adapter';
import { cryptoManager } from '../../security/crypto';
import { logger } from '../../logger';
import { assertS3Endpoint, destinationKind, endpointHostname, privateAddressSet, resolveDestination } from '../../s3/endpoint';
import { confirmPrivateDestination, s3ApprovalKey } from './private-destination';

export interface S3ApprovalSettings extends Pick<SettingsQueries, 'get'> {
  approve(connection: S3ConnectionsTable, destination: string): Promise<boolean>;
}
export function createS3ApprovalSettings(db: Kysely<Database>): S3ApprovalSettings {
  const settings = new SettingsQueries(db);
  return {
    get: (key) => settings.get(key),
    approve: (connection, destination) => db.transaction().execute(async (trx) => {
      const current = await new S3ConnectionQueries(trx).getById(connection.id);
      if (!cryptoManager.isUnlocked() || current?.endpoint !== connection.endpoint ||
          current.updated_at !== connection.updated_at) return false;
      await new SettingsQueries(trx).set({ key: s3ApprovalKey(connection.id), value: destination, updated_at: Date.now() });
      return true;
    }),
  };
}

const pendingApprovals = new Map<string, Promise<boolean>>();

export async function getDecryptedConfig(
  s3Queries: S3ConnectionQueries,
  connectionId: string,
  settings: S3ApprovalSettings,
  sender?: WebContents
): Promise<{ config: S3ConnectionConfig; approvedAddresses: string[] } | null> {
  const connection = await s3Queries.getById(connectionId);

  if (!connection) {
    logger.warn('S3 connection not found', { connectionId });
    return null;
  }

  if (!cryptoManager.isUnlocked()) throw new Error('App is locked - cannot access S3 credentials');
  const url = assertS3Endpoint(connection.endpoint, true);
  const addresses = await resolveDestination(endpointHostname(url));
  const approvedAddresses = privateAddressSet(addresses);
  if (url.protocol === 'http:' && addresses.some(({ address }) => destinationKind(address) !== 'private')) {
    throw new Error('Invalid S3 endpoint');
  }

  if (approvedAddresses.length) {
    const destination = JSON.stringify([url.href, approvedAddresses]);
    const key = s3ApprovalKey(connectionId);
    if (await settings.get(key) !== destination) {
      const approvalId = JSON.stringify([key, destination, connection.updated_at]);
      let approval = pendingApprovals.get(approvalId);
      if (!approval) {
        const parent = sender ? BrowserWindow.fromWebContents?.(sender) : undefined;
        approval = confirmPrivateDestination('s3', [url.href, ...approvedAddresses].join('\n'), settings, parent)
          .finally(() => pendingApprovals.delete(approvalId));
        pendingApprovals.set(approvalId, approval);
      }
      if (!await approval || !await settings.approve(connection, destination)) return null;
    }
  }

  if (!cryptoManager.isUnlocked()) {
    throw new Error('App is locked - cannot access S3 credentials');
  }

  const accessKeyId = cryptoManager.decryptData(connection.access_key_id_encrypted);
  const secretAccessKey = cryptoManager.decryptData(connection.secret_access_key_encrypted);

  if (!accessKeyId || !secretAccessKey) {
    throw new Error('Failed to decrypt S3 credentials');
  }

  return {
    approvedAddresses,
    config: {
      endpoint: connection.endpoint,
      region: connection.region,
      accessKeyId,
      secretAccessKey,
      bucketName: connection.bucket_name || undefined,
    },
  };
}

export async function getS3Adapter(
  s3Queries: S3ConnectionQueries,
  connectionId: string,
  settings: S3ApprovalSettings,
  sender?: WebContents
): Promise<S3Adapter> {
  const saved = await getDecryptedConfig(s3Queries, connectionId, settings, sender);

  if (!saved) {
    throw new Error('S3 connection not found');
  }

  if (!cryptoManager.isUnlocked()) {
    throw new Error('App is locked - cannot access S3 credentials');
  }

  return s3ClientCache.getOrCreate(connectionId, saved.config, saved.approvedAddresses);
}

export function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
