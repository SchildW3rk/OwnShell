import type {
  ApiRequestKind,
  ApiRequestUpdate,
  Database,
  HttpMethod,
  RawRequestContentType,
  RequestAuthType,
  RequestBodyType,
} from '@ownshell/core';
import type { IpcMainInvokeEvent } from 'electron';
import type { Kysely } from 'kysely';
import { v4 as uuidv4 } from 'uuid';
import { assertRetainedOAuthEndpoints, assertSecureOAuthUrls, AUTH_SECRET_FIELDS, invalidateOAuthAcquisitions, retainsStoredSecret, publicAuthConfig, storedAuthConfig } from '../../http/oauth';
import { ApiRequestError, resolveAuth } from '../../http/prepare-request';
import { confirmAuthDestination, confirmVariableAuth, hasStoredAuth, loadCollectionChain, savedRequestOrigin } from './request-context';
import { logger } from '../../logger';
import { encryptLegacyAuthSecrets, encryptSecret } from './oauth';
import { safeHandle, safeHandleArgs } from '../safe-ipc';
import {
  collectionIdSchema,
  idSchema,
  noPayloadSchema,
  reorderSchema,
  requestSchema,
  requestUpdateArgsSchema,
} from './schemas';

/** The renderer never gets a stored auth secret, only whether one is set. */
function publicRequest<T extends { auth_type: RequestAuthType; auth_config: string } | undefined>(row: T): T {
  return row && { ...row, auth_config: publicAuthConfig(row.auth_type, row.auth_config) };
}

export function registerApiRequestHandlers(db: Kysely<Database>): void {
  safeHandle('api:requests:get-all', noPayloadSchema, async () => {
    try {
      await encryptLegacyAuthSecrets(db).catch((error) =>
        logger.warn('Failed to encrypt legacy API auth secrets', error)
      );
      const rows = await db
        .selectFrom('api_requests')
        .selectAll()
        .orderBy('sort_order', 'asc')
        .orderBy('created_at', 'asc')
        .execute();
      return rows.map(publicRequest);
    } catch (error) {
      logger.error('Failed to get API requests', error);
      throw error;
    }
  });

  safeHandle('api:requests:get-by-id', idSchema, async (_event, id) =>
    handleGetRequestById(db, _event, id)
  );
  safeHandle('api:requests:get-by-collection', collectionIdSchema, async (_event, collectionId) =>
    handleGetRequestsByCollection(db, _event, collectionId)
  );
  safeHandle('api:requests:create', requestSchema, async (_event, data) =>
    db.transaction().execute((trx) => handleCreateRequest(trx, _event, data))
  );
  safeHandleArgs('api:requests:update', requestUpdateArgsSchema, (_event, [id, data]) =>
    db.transaction().execute((trx) => handleUpdateRequest(trx, _event, id, data))
  );
  safeHandle('api:requests:delete', idSchema, async (_event, id) =>
    handleDeleteRequest(db, _event, id)
  );
  safeHandle('api:requests:duplicate', idSchema, async (_event, id) =>
    handleDuplicateRequest(db, _event, id)
  );
  safeHandle('api:items:reorder', reorderSchema, (_event, changes) => saveSortOrders(db, changes));
}

/** All new positions in one transaction: a failure leaves the previous order intact. */
export async function saveSortOrders(
  db: Kysely<Database>,
  changes: {
    collections: Array<{ id: string; sort_order: number }>;
    requests: Array<{ id: string; sort_order: number }>;
  }
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    // One reorder moves siblings: every id must exist and share the same parent folder.
    const parents = new Set<string | null>();
    for (const { id } of changes.collections) {
      const row = await trx.selectFrom('api_collections').select('parent_id').where('id', '=', id).executeTakeFirst();
      if (!row) throw new Error('Unknown folder in reorder');
      parents.add(row.parent_id);
    }
    for (const { id } of changes.requests) {
      const row = await trx.selectFrom('api_requests').select('collection_id').where('id', '=', id).executeTakeFirst();
      if (!row) throw new Error('Unknown request in reorder');
      parents.add(row.collection_id);
    }
    if (parents.size > 1) throw new Error('Reorder items must share one parent folder');
    for (const { id, sort_order } of changes.collections) {
      await trx.updateTable('api_collections').set({ sort_order }).where('id', '=', id).execute();
    }
    for (const { id, sort_order } of changes.requests) {
      await trx.updateTable('api_requests').set({ sort_order }).where('id', '=', id).execute();
    }
  });
}

async function handleGetRequestById(
  db: Kysely<Database>,
  _event: IpcMainInvokeEvent,
  id: string
) {
  try {
    return publicRequest(await db.selectFrom('api_requests').selectAll().where('id', '=', id).executeTakeFirst());
  } catch (error) {
    logger.error('Failed to get API request', { id, error });
    throw error;
  }
}

async function handleGetRequestsByCollection(
  db: Kysely<Database>,
  _event: IpcMainInvokeEvent,
  collectionId: string | null
) {
  try {
    let query = db.selectFrom('api_requests').selectAll();

    if (collectionId === null) {
      query = query.where('collection_id', 'is', null);
    } else {
      query = query.where('collection_id', '=', collectionId);
    }

    return (await query.orderBy('sort_order', 'asc').orderBy('created_at', 'asc').execute()).map(publicRequest);
  } catch (error) {
    logger.error('Failed to get API requests by collection', { collectionId, error });
    throw error;
  }
}

async function confirmInheritedAuth(
  db: Kysely<Database>,
  authType: RequestAuthType,
  collectionId: string | null,
  url: string
): Promise<void> {
  const origin = savedRequestOrigin(url);
  if (!origin || !collectionId || authType !== 'inherit') return;
  const chain = await loadCollectionChain(db, collectionId);
  const { sourceId } = resolveAuth(authType, '{}', chain);
  const source = chain.find((entry) => entry.id === sourceId);
  if (source && hasStoredAuth(source.auth_type, source.auth_config)) {
    await confirmAuthDestination(db, origin);
  }
}

async function handleCreateRequest(
  db: Kysely<Database>,
  _event: IpcMainInvokeEvent,
  data: RequestInput
) {
  try {
    const now = Date.now();
    const maxSortResult = await db
      .selectFrom('api_requests')
      .select(({ fn }) => fn.max('sort_order').as('max_sort'))
      .where('collection_id', data.collection_id ? '=' : 'is', data.collection_id ?? null)
      .executeTakeFirst();

    const sortOrder = data.sort_order ?? (maxSortResult?.max_sort ?? -1) + 1;

    assertSecureOAuthUrls(data.auth_type ?? 'none', data.auth_config ?? '{}');
    const request = {
      id: uuidv4(),
      collection_id: data.collection_id ?? null,
      name: data.name,
      method: data.method ?? 'GET',
      url: data.url ?? '',
      params: data.params ?? '[]',
      headers: data.headers ?? '[]',
      body: data.body ?? '',
      body_type: data.body_type ?? 'none',
      raw_content_type: data.raw_content_type ?? 'text',
      auth_type: data.auth_type ?? 'none',
      auth_config: storedAuthConfig(data.auth_type ?? 'none', data.auth_config ?? '{}', undefined, encryptSecret),
      network_host_id: data.network_host_id ?? null,
      environment_id: data.environment_id ?? null,
      sort_order: sortOrder,
      timeout_seconds: data.timeout_seconds ?? null,
      follow_redirects: data.follow_redirects ?? null,
      verify_tls: data.verify_tls ?? null,
      variables: data.variables ?? '[]',
      cookie_jar: data.cookie_jar ?? null,
      kind: data.kind ?? 'http',
      assertions: data.assertions ?? '[]',
      captures: data.captures ?? '[]',
      created_at: now,
      updated_at: now,
      last_executed_at: null,
    };

    await confirmInheritedAuth(db, request.auth_type, request.collection_id, request.url);
    await confirmVariableAuth(db, request.auth_type, data.auth_config ?? request.auth_config, savedRequestOrigin(request.url));
    await db.insertInto('api_requests').values(request).execute();

    logger.info('API request created', {
      id: request.id,
      name: request.name,
      method: request.method,
    });
    return publicRequest(request);
  } catch (error) {
    logger.error('Failed to create API request', error);
    throw error;
  }
}

async function handleUpdateRequest(
  db: Kysely<Database>,
  _event: IpcMainInvokeEvent,
  id: string,
  data: RequestUpdateInput
) {
  try {
    const update: ApiRequestUpdate = {
      ...data,
      updated_at: Date.now(),
    };
    const existing = await db.selectFrom('api_requests').selectAll().where('id', '=', id).executeTakeFirst();
    const authType = data.auth_type ?? existing?.auth_type ?? 'none';
    if (data.auth_config !== undefined || data.auth_type !== undefined) {
      assertSecureOAuthUrls(authType, data.auth_config ?? existing?.auth_config ?? '{}');
      if (data.auth_config !== undefined) {
        if (existing) assertRetainedOAuthEndpoints(existing.auth_config, data.auth_config);
        update.auth_config = storedAuthConfig(authType, data.auth_config, existing?.auth_config, encryptSecret);
      }
    }
    const destinationChanged = existing &&
        ((data.url !== undefined && data.url !== existing.url &&
          (!savedRequestOrigin(existing.url) || savedRequestOrigin(data.url) !== savedRequestOrigin(existing.url))) ||
         (data.network_host_id !== undefined && data.network_host_id !== existing.network_host_id) ||
         (data.verify_tls === 0 && existing.verify_tls !== 0));
    if (existing && destinationChanged &&
        Object.values(AUTH_SECRET_FIELDS).some((field) => retainsStoredSecret(field, existing.auth_config, data.auth_config))) {
      throw new ApiRequestError('AUTH_DESTINATION_CHANGED', 'Re-enter the stored auth secret when changing its destination');
    }

    if (existing) {
      const next = { ...existing, ...update };
      const authOwnerChanged = next.collection_id !== existing.collection_id || next.auth_type !== existing.auth_type;
      if (destinationChanged || authOwnerChanged) {
        await confirmInheritedAuth(db, authType, next.collection_id, next.url);
        const previousChain = existing.auth_type === 'inherit'
          ? await loadCollectionChain(db, existing.collection_id) : [];
        const { type, sourceId } = resolveAuth(existing.auth_type, existing.auth_config, previousChain);
        if (type === 'oauth2') {
          const key = sourceId ? `collection:${sourceId}` : `request:${id}`;
          invalidateOAuthAcquisitions(key);
          await db.deleteFrom('api_oauth_tokens').where('owner_key', '=', key).execute();
        }
      }
      if (destinationChanged || authOwnerChanged ||
          (update.auth_config !== undefined && next.auth_config !== existing.auth_config)) {
        await confirmVariableAuth(db, authType, data.auth_config ?? next.auth_config, savedRequestOrigin(next.url));
      }
    }

    await db.updateTable('api_requests').set(update).where('id', '=', id).execute();

    const updated = await db
      .selectFrom('api_requests')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();

    logger.info('API request updated', { id, name: data.name, method: data.method });
    return publicRequest(updated);
  } catch (error) {
    logger.error('Failed to update API request', { id, error });
    throw error;
  }
}

async function handleDeleteRequest(db: Kysely<Database>, _event: IpcMainInvokeEvent, id: string) {
  try {
    await db.deleteFrom('api_requests').where('id', '=', id).execute();
    await db.deleteFrom('api_oauth_tokens').where('owner_key', '=', `request:${id}`).execute();
    logger.info('API request deleted', { id });
  } catch (error) {
    logger.error('Failed to delete API request', { id, error });
    throw error;
  }
}

async function handleDuplicateRequest(
  db: Kysely<Database>,
  _event: IpcMainInvokeEvent,
  id: string
) {
  try {
    const original = await db
      .selectFrom('api_requests')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();

    if (!original) {
      throw new Error('Request not found');
    }

    const now = Date.now();
    const maxSortResult = await db
      .selectFrom('api_requests')
      .select(({ fn }) => fn.max('sort_order').as('max_sort'))
      .where('collection_id', original.collection_id ? '=' : 'is', original.collection_id)
      .executeTakeFirst();

    const sortOrder = (maxSortResult?.max_sort ?? -1) + 1;

    const duplicate = {
      id: uuidv4(),
      collection_id: original.collection_id,
      name: `${original.name} (Copy)`,
      method: original.method,
      url: original.url,
      params: original.params,
      headers: original.headers,
      body: original.body,
      body_type: original.body_type,
      raw_content_type: original.raw_content_type,
      auth_type: original.auth_type,
      auth_config: original.auth_config,
      network_host_id: original.network_host_id,
      environment_id: original.environment_id,
      sort_order: sortOrder,
      timeout_seconds: original.timeout_seconds,
      follow_redirects: original.follow_redirects,
      verify_tls: original.verify_tls,
      variables: original.variables,
      cookie_jar: original.cookie_jar,
      kind: original.kind,
      assertions: original.assertions,
      captures: original.captures,
      created_at: now,
      updated_at: now,
      last_executed_at: null,
    };

    await db.insertInto('api_requests').values(duplicate).execute();

    logger.info('API request duplicated', {
      originalId: id,
      newId: duplicate.id,
      name: duplicate.name,
    });
    return publicRequest(duplicate);
  } catch (error) {
    logger.error('Failed to duplicate API request', { id, error });
    throw error;
  }
}

interface RequestInput {
  name: string;
  collection_id?: string | null;
  method?: HttpMethod;
  url?: string;
  params?: string;
  headers?: string;
  body?: string;
  body_type?: RequestBodyType;
  raw_content_type?: RawRequestContentType;
  auth_type?: RequestAuthType;
  auth_config?: string;
  network_host_id?: string | null;
  environment_id?: string | null;
  sort_order?: number;
  timeout_seconds?: number | null;
  follow_redirects?: 0 | 1 | null;
  verify_tls?: 0 | 1 | null;
  variables?: string;
  cookie_jar?: 0 | 1 | null;
  kind?: ApiRequestKind;
  assertions?: string;
  captures?: string;
}

interface RequestUpdateInput extends Partial<RequestInput> {
  last_executed_at?: number | null;
}
