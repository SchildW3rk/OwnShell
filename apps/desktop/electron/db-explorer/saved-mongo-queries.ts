import { z } from 'zod';
import { queryDraftSchema } from '../../src/components/db-explorer/mongodb-browser/mongo-query';

export const MONGO_QUERY_PREFIX = 'mongoQueries.v1.';
export const MAX_DRAFT_BYTES = 1024 * 1024;
export const mongoQueryEntrySchema = z.object({
  id: z.uuid(),
  name: z.string().trim().min(1).max(100),
  stepCount: z.int().nonnegative().optional(),
  updatedAt: z.int().positive().max(8_640_000_000_000_000),
});

// Bound recursion before Zod walks sub-pipelines, including those from an imported vault.
function validTree(value: unknown): boolean {
  const ids = new Set<string>();
  function check(item: unknown, depth: number): boolean {
    if (!item || typeof item !== 'object') return true;
    if (depth > 100) return false;
    if ('id' in item && typeof item.id === 'string') {
      if (ids.has(item.id)) return false;
      ids.add(item.id);
    }
    return Object.values(item).every((child) => check(child, depth + 1));
  }
  return check(value, 0) && Buffer.byteLength(JSON.stringify(value) ?? '') <= MAX_DRAFT_BYTES;
}

export const savedMongoDraftSchema = z.preprocess(
  (value) => (validTree(value) ? value : undefined),
  queryDraftSchema
);
