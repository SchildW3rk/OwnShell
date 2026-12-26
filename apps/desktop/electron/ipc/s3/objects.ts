import type { S3ConnectionQueries } from '@ownshell/core';
import { S3Adapter, s3ClientCache } from '../../s3/s3-adapter';
import { logger } from '../../logger';
import { cryptoManager } from '../../security/crypto';
import { safeHandle } from '../safe-ipc';
import { getDecryptedConfig, getErrorMessage, getS3Adapter, type S3ApprovalSettings } from './helpers';
import {
  idSchema,
  s3DeleteObjectsSchema,
  s3ListObjectsSchema,
  s3PresignedUrlSchema,
  s3TestConnectionSchema,
} from './schemas';

export function registerS3ObjectHandlers(s3Queries: S3ConnectionQueries, settings: S3ApprovalSettings): void {
  safeHandle('s3:test-connection', s3TestConnectionSchema, async (event, input) => {
    if (!cryptoManager.isUnlocked()) return { success: false };
    try {
      const saved = 'connectionId' in input
        ? await getDecryptedConfig(s3Queries, input.connectionId, settings, event.sender)
        : { config: input, approvedAddresses: [] };
      if (!saved || !cryptoManager.isUnlocked()) return { success: false };
      const adapter = new S3Adapter(saved.config, 'connectionId' in input, saved.approvedAddresses);
      return await s3ClientCache.test(adapter);
    } catch (error) {
      logger.error('S3 test connection failed', { error: getErrorMessage(error) });
      return { success: false };
    }
  });

  safeHandle('s3:list-buckets', idSchema, async (event, connectionId) => {
    try {
      logger.debug('IPC: s3:list-buckets', { connectionId });

      const adapter = await getS3Adapter(s3Queries, connectionId, settings, event.sender);
      const buckets = await adapter.listBuckets();

      return { success: true, buckets };
    } catch (error) {
      const errorMsg = getErrorMessage(error);
      logger.error('S3 list buckets failed', { connectionId, error: errorMsg });
      return { success: false, error: errorMsg };
    }
  });

  safeHandle('s3:list-objects', s3ListObjectsSchema, async (event, params) => {
    try {
      logger.debug('IPC: s3:list-objects', {
        connectionId: params.connectionId,
        bucket: params.bucket,
        prefix: params.prefix,
      });

      const adapter = await getS3Adapter(s3Queries, params.connectionId, settings, event.sender);
      const result = await adapter.listObjects(
        params.bucket,
        params.prefix,
        params.continuationToken
      );

      return { success: true, ...result };
    } catch (error) {
      const errorMsg = getErrorMessage(error);
      logger.error('S3 list objects failed', {
        connectionId: params.connectionId,
        bucket: params.bucket,
        error: errorMsg,
      });
      return { success: false, error: errorMsg };
    }
  });

  safeHandle('s3:delete-objects', s3DeleteObjectsSchema, async (event, params) => {
    try {
      logger.info('IPC: s3:delete-objects', {
        connectionId: params.connectionId,
        bucket: params.bucket,
        count: params.keys.length,
      });

      const adapter = await getS3Adapter(s3Queries, params.connectionId, settings, event.sender);
      const result = await adapter.deleteObjects(params.bucket, params.keys);

      return { success: true, ...result };
    } catch (error) {
      const errorMsg = getErrorMessage(error);
      logger.error('S3 delete objects failed', {
        connectionId: params.connectionId,
        bucket: params.bucket,
        error: errorMsg,
      });
      return { success: false, error: errorMsg };
    }
  });

  safeHandle('s3:get-presigned-url', s3PresignedUrlSchema, async (event, params) => {
    try {
      logger.debug('IPC: s3:get-presigned-url', {
        connectionId: params.connectionId,
        bucket: params.bucket,
        key: params.key,
      });

      const adapter = await getS3Adapter(s3Queries, params.connectionId, settings, event.sender);
      const result = await adapter.getPresignedUrl(
        params.bucket,
        params.key,
        params.expiresIn || 3600,
        params.download
      );

      return { success: true, ...result };
    } catch (error) {
      const errorMsg = getErrorMessage(error);
      logger.error('S3 get presigned URL failed', {
        connectionId: params.connectionId,
        bucket: params.bucket,
        key: params.key,
        error: errorMsg,
      });
      return { success: false, error: errorMsg };
    }
  });
}
