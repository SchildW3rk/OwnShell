import { createHash, randomUUID } from 'node:crypto';
import type { Kysely } from 'kysely';
import { z } from 'zod';
import { type Database, SettingsQueries } from '@ownshell/core';
import type { QueryDraft } from '../../../src/components/db-explorer/mongodb-browser/mongo-query';
import {
  MAX_DRAFT_BYTES,
  MONGO_QUERY_PREFIX,
  mongoQueryEntrySchema,
  savedMongoDraftSchema,
} from '../../db-explorer/saved-mongo-queries';
import { dbConnectionManager } from '../../db-explorer/connection-manager';
import { cryptoManager } from '../../security/crypto';
import { safeHandle } from '../safe-ipc';
import { mongoCollectionSchema } from '../schemas/database-explorer';

const saveSchema = mongoCollectionSchema.extend({
  name: mongoQueryEntrySchema.shape.name,
  previous: mongoQueryEntrySchema.optional(),
  draft: z.string(),
});
const openSchema = mongoCollectionSchema.extend({ id: z.uuid() });
export type SavedQuery = z.infer<typeof mongoQueryEntrySchema>;
export type QueryResult<T> = { success: true; data: T } | { success: false; error: string };

function scope({ connectionId, collection }: z.infer<typeof mongoCollectionSchema>) {
  const info = dbConnectionManager.getConnectionInfo(connectionId);
  if (!cryptoManager.isUnlocked() || info?.status !== 'connected' || info.type !== 'mongodb') {
    throw new Error('MongoDB profile unavailable');
  }
  // Session IDs change on reconnect. Keep profile and collection names out of setting keys.
  const key = JSON.stringify([info.config.id, info.config.database, collection]);
  return MONGO_QUERY_PREFIX + createHash('sha256').update(key).digest('hex');
}

// Keep the index separate so opening the list doesn't load every pipeline.
async function list(settings: SettingsQueries, key: string) {
  const value = await settings.get(key);
  if (value === undefined) return [];
  return z.array(mongoQueryEntrySchema).parse(JSON.parse(cryptoManager.decryptData(value)));
}

export function setupMongoQueryHandlers(db: Kysely<Database>) {
  const settings = new SettingsQueries(db);
  safeHandle(
    'mongodb:list-queries',
    mongoCollectionSchema,
    async (_, params): Promise<QueryResult<SavedQuery[]>> => {
      try {
        return { success: true, data: await list(settings, scope(params)) };
      } catch {
        return { success: false, error: 'loadFailed' };
      }
    }
  );

  safeHandle(
    'mongodb:open-query',
    openSchema,
    async (_, params): Promise<QueryResult<{ entry: SavedQuery; draft: QueryDraft }>> => {
      try {
        const key = scope(params);
        const entry = (await list(settings, key)).find((item) => item.id === params.id);
        const value = await settings.get(key + '.' + params.id);
        if (!entry || !value) return { success: false, error: 'loadFailed' };
        return {
          success: true,
          data: {
            entry,
            draft: savedMongoDraftSchema.parse(JSON.parse(cryptoManager.decryptData(value))),
          },
        };
      } catch {
        return { success: false, error: 'loadFailed' };
      }
    }
  );

  safeHandle(
    'mongodb:save-query',
    saveSchema,
    async (_, params): Promise<QueryResult<SavedQuery>> => {
      try {
        if (Buffer.byteLength(params.draft) > MAX_DRAFT_BYTES)
          return { success: false, error: 'tooLarge' };
        const draft = savedMongoDraftSchema.parse(JSON.parse(params.draft));
        const { name, previous } = params;
        return await db.transaction().execute(async (trx): Promise<QueryResult<SavedQuery>> => {
          const key = scope(params);
          const store = new SettingsQueries(trx);
          const entries = await list(store, key);
          const existing = entries.find((item) => item.name.toLowerCase() === name.toLowerCase());
          if (
            previous &&
            (existing?.id !== previous.id || existing.updatedAt !== previous.updatedAt)
          ) {
            return { success: false, error: 'conflict' };
          }
          if (existing && !previous) return { success: false, error: 'duplicate' };
          const updatedAt = Math.max(Date.now(), (existing?.updatedAt ?? 0) + 1);
          const entry = { id: existing?.id ?? randomUUID(), name, updatedAt, stepCount: draft.stages.length };
          const index = [entry, ...entries.filter((item) => item !== existing)];
          await store.set({
            key: key + '.' + entry.id,
            value: cryptoManager.encryptData(JSON.stringify(draft)),
            updated_at: updatedAt,
          });
          await store.set({
            key,
            value: cryptoManager.encryptData(JSON.stringify(index)),
            updated_at: updatedAt,
          });
          return { success: true, data: entry };
        });
      } catch {
        return { success: false, error: 'saveFailed' };
      }
    }
  );
}
