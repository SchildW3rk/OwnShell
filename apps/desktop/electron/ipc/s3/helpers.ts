import { S3ConnectionQueries, SettingsQueries, type Database, type S3ConnectionConfig, type S3ConnectionsTable } from '@ownshell/core';
import type { Kysely } from 'kysely';
import { S3Adapter, s3ClientCache } from '../../s3/s3-adapter';
import { cryptoManager } from '../../security/crypto';
import { logger } from '../../logger';
import { assertS3Endpoint, destinationKind, endpointHostname, resolveDestination } from '../../s3/endpoint';
import { confirmPrivateDestination, s3ApprovalKey } from './private-destination';

export interface S3ApprovalSettings extends Pick<SettingsQueries, 'get'> {
  approve(connection: S3ConnectionsTable, endpoint: string): Promise<boolean>;
}
export function createS3ApprovalSettings(db: Kysely<Database>): S3ApprovalSettings {
  const settings = new SettingsQueries(db);
  return {
    get: (key) => settings.get(key),
    approve: (connection, endpoint) => db.transaction().execute(async (trx) => {
      const current = await new S3ConnectionQueries(trx).getById(connection.id);
      if (!cryptoManager.isUnlocked() || current?.endpoint !== connection.endpoint ||
          current.updated_at !== connection.updated_at) return false;
      await new SettingsQueries(trx).set({ key: s3ApprovalKey(connection.id), value: endpoint, updated_at: Date.now() });
      return true;
    }),
  };
}

const pendingApprovals = new Map<string, Promise<boolean>>();

export async function getDecryptedConfig(
  s3Queries: S3ConnectionQueries,
  connectionId: string,
  settings: S3ApprovalSettings
): Promise<{ config: S3ConnectionConfig; privateApproved: boolean } | null> {
  const connection = await s3Queries.getById(connectionId);

  if (!connection) {
    logger.warn('S3 connection not found', { connectionId });
    return null;
  }

  if (!cryptoManager.isUnlocked()) throw new Error('App is locked - cannot access S3 credentials');
  const url = assertS3Endpoint(connection.endpoint, true);
  const addresses = await resolveDestination(endpointHostname(url));
  const privateTarget = addresses.some(({ address }) => destinationKind(address) === 'private');
  if (url.protocol === 'http:' && addresses.some(({ address }) => destinationKind(address) !== 'private')) {
    throw new Error('Invalid S3 endpoint');
  }

  if (privateTarget) {
    const key = s3ApprovalKey(connectionId);
    if (await settings.get(key) !== url.href) {
      const approvalId = JSON.stringify([key, url.href, connection.updated_at]);
      let approval = pendingApprovals.get(approvalId);
      if (!approval) {
        approval = confirmPrivateDestination('s3', url.href, settings).finally(() => pendingApprovals.delete(approvalId));
        pendingApprovals.set(approvalId, approval);
      }
      if (!await approval || !await settings.approve(connection, url.href)) return null;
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
    privateApproved: privateTarget,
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
  settings: S3ApprovalSettings
): Promise<S3Adapter> {
  const saved = await getDecryptedConfig(s3Queries, connectionId, settings);

  if (!saved) {
    throw new Error('S3 connection not found');
  }

  if (!cryptoManager.isUnlocked()) {
    throw new Error('App is locked - cannot access S3 credentials');
  }

  return s3ClientCache.getOrCreate(connectionId, saved.config, saved.privateApproved);
}

export function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
