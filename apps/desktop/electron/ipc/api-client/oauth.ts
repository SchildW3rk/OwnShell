/**
 * OAuth 2.0 token cache (encrypted in api_oauth_tokens) and the renderer-facing
 * handlers. The renderer only ever learns whether a token exists and when it expires.
 */

import type { Database } from '@ownshell/core';
import { shell } from 'electron';
import { sql, type Kysely } from 'kysely';
import { z } from 'zod';
import {
  hasPlainAuthSecret,
  obtainAccessToken,
  invalidateOAuthAcquisitions,
  storedAuthConfig,
  type ResolvedOAuth,
  type ObtainOptions,
  type TokenStore,
} from '../../http/oauth';
import { ApiRequestError, prepareRequest, resolveAuth } from '../../http/prepare-request';
import type { HttpRequestConfig } from '../../http/types';
import { logger } from '../../logger';
import { cryptoManager } from '../../security/crypto';
import { safeHandle } from '../safe-ipc';
import {
  approveSavedAuthDestination,
  confirmAuthDestination,
  confirmSecretVariables,
  loadCollectionChain,
  loadVariableScopes,
  ownerKey,
  revealAuthSecret,
  savedRequestOrigin,
  type AuthOwner,
} from './request-context';
import { executeRequestSchema, idSchema } from './schemas';

/** Encrypts an auth secret on save (refused while the app is locked). */
export function encryptSecret(value: string): string {
  if (!cryptoManager.isUnlocked()) throw new Error('App is locked - cannot encrypt the auth secret');
  return cryptoManager.encryptData(value);
}

const legacySecretsEncrypted = new WeakSet<Kysely<Database>>();

/**
 * One-time, idempotent: bearer tokens, basic passwords and API keys saved before they were
 * encrypted get encrypted in place. Schema migrations run before unlock, so this runs on the
 * first API client read after unlock instead. Until then nothing leaks: publicAuthConfig hides
 * legacy plain values and sends/backups read them as they are.
 */
export async function encryptLegacyAuthSecrets(db: Kysely<Database>): Promise<void> {
  if (legacySecretsEncrypted.has(db) || !cryptoManager.isUnlocked()) return;
  await db.transaction().execute(async (trx) => {
    const encrypt = (json: string, authType: string) => storedAuthConfig(authType, json, json, encryptSecret);
    for (const row of await trx.selectFrom('api_requests').select(['id', 'auth_type', 'auth_config']).execute()) {
      if (!hasPlainAuthSecret(row.auth_config)) continue;
      await trx
        .updateTable('api_requests')
        .set({ auth_config: encrypt(row.auth_config, row.auth_type) })
        .where('id', '=', row.id)
        .execute();
    }
    for (const row of await trx.selectFrom('api_collections').select(['id', 'auth_type', 'auth_config']).execute()) {
      if (!hasPlainAuthSecret(row.auth_config)) continue;
      await trx
        .updateTable('api_collections')
        .set({ auth_config: encrypt(row.auth_config, row.auth_type) })
        .where('id', '=', row.id)
        .execute();
    }
  });
  legacySecretsEncrypted.add(db);
}

export const authOwnerSchema = z.object({ type: z.enum(['request', 'collection']), id: idSchema });

/** An owner's token rows: 'request:<id>' / 'collection:<id>', plus a folder's per-origin 'collection:<id>\n<origin>'. */
const ownerRows = (key: string) => sql<boolean>`(owner_key = ${key} OR substr(owner_key, 1, ${key.length + 1}) = ${`${key}\n`})`;

/** Deletes every token of an owner and stops its token requests in progress. */
export async function clearOAuthTokens(db: Kysely<Database>, key: string): Promise<void> {
  invalidateOAuthAcquisitions(key);
  await db.deleteFrom('api_oauth_tokens').where(ownerRows(key)).execute();
}

export function createTokenStore(db: Kysely<Database>): TokenStore & {
  clear(ownerKey: string): Promise<void>;
} {
  return {
    async get(key) {
      if (!cryptoManager.isUnlocked()) return undefined;
      const row = await db.selectFrom('api_oauth_tokens').selectAll().where('owner_key', '=', key).executeTakeFirst();
      if (!row) return undefined;
      try {
        return {
          fingerprint: row.fingerprint,
          accessToken: cryptoManager.decryptData(row.access_token_encrypted),
          refreshToken: row.refresh_token_encrypted ? cryptoManager.decryptData(row.refresh_token_encrypted) : null,
          expiresAt: row.expires_at,
        };
      } catch {
        return undefined;
      }
    },
    async save(key, token, signal) {
      await db.transaction().execute(async (trx) => {
        if (signal?.aborted || !cryptoManager.isUnlocked()) return;
        const values = {
          fingerprint: token.fingerprint,
          access_token_encrypted: cryptoManager.encryptData(token.accessToken),
          refresh_token_encrypted: token.refreshToken ? cryptoManager.encryptData(token.refreshToken) : null,
          expires_at: token.expiresAt,
          updated_at: Date.now(),
        };
        await trx
          .insertInto('api_oauth_tokens')
          .values({ owner_key: key, ...values })
          .onConflict((oc) => oc.column('owner_key').doUpdateSet(values))
          .execute();
      });
    },
    clear: (key) => clearOAuthTokens(db, key),
  };
}

/**
 * The prepareRequest hook for a send. `requestOwner` owns the request-level auth;
 * inherited auth is cached under its folder. `signal` is the send's Cancel.
 */
export function oauthTokenProvider(
  store: TokenStore,
  requestOwner: AuthOwner | null,
  options: Pick<ObtainOptions, 'force' | 'openUrl' | 'signal' | 'confirmEndpoints'> = {}
) {
  return async (config: ResolvedOAuth, sourceId: string | undefined, url?: string): Promise<string | undefined> => {
    const owner = sourceId ? { type: 'collection' as const, id: sourceId } : requestOwner;
    const resourceOrigin = url && savedRequestOrigin(url);
    const key = owner && (resourceOrigin || url === undefined) ? ownerKey(owner) : undefined;
    // A folder keeps one token per approved resource origin, so a run over two origins needs both.
    const row = owner?.type === 'collection' && resourceOrigin ? `${key}\n${resourceOrigin}` : key;
    const rowStore: TokenStore = {
      // A token cached once per folder (older versions) still serves the origin its fingerprint was issued for.
      get: async () => (await store.get(row!)) ?? (row === key ? undefined : store.get(key!)),
      save: (_key, token, signal) => store.save(row!, token, signal),
    };
    return obtainAccessToken(config, { store: rowStore, ownerKey: key, resourceOrigin, ...options });
  };
}

async function openInBrowser(url: string): Promise<void> {
  const protocol = new URL(url).protocol;
  if (protocol !== 'http:' && protocol !== 'https:') throw new Error('Only HTTP(S) URLs are allowed');
  await shell.openExternal(url);
}

/** Use the saved inheriting requests' variable scopes, without acquiring auth or sending a request. */
async function resolveFolderOAuthOrigin(db: Kysely<Database>, folderId: string): Promise<string> {
  const requests = await db.selectFrom('api_requests')
    .select(['url', 'collection_id', 'environment_id', 'variables', 'kind'])
    .where('auth_type', '=', 'inherit').execute();
  const origins = new Set<string>();
  for (const request of requests) {
    const parents = await loadCollectionChain(db, request.collection_id);
    if (resolveAuth('inherit', '{}', parents).sourceId !== folderId) continue;
    // A literal authority is already known, even if a path variable is available only at send time.
    const literalOrigin = savedRequestOrigin(request.url);
    const literalUrl = literalOrigin && URL.parse(request.url);
    const protocol = request.kind === 'websocket' ? /^wss?:$/ : /^https?:$/;
    if (literalUrl && literalUrl.origin === literalOrigin && protocol.test(literalUrl.protocol) &&
        !literalUrl.username && !literalUrl.password) {
      origins.add(literalOrigin);
      continue;
    }
    const { scopes, locked } = await loadVariableScopes(db, {
      variables: request.variables ?? undefined,
      environmentId: request.environment_id,
    }, parents);
    try {
      const { url } = await prepareRequest({
        method: 'GET', url: request.url, params: '[]', headers: '[]', body: '', bodyType: 'none',
        authType: 'none', authConfig: '{}',
      }, {
        scopes, variablesLocked: locked, webSocket: request.kind === 'websocket',
        // URL resolution checks for secrets in the authority. Only the origin leaves this helper.
        confirmSecretVariables: async () => {},
        loadFile: async () => { throw new Error('Origin resolution cannot read files'); },
      });
      if (!url.username && !url.password) origins.add(url.origin);
    } catch (error) {
      if (!(error instanceof ApiRequestError)) throw error;
    }
  }
  if (origins.size !== 1) {
    throw new ApiRequestError('FOLDER_OAUTH_ORIGIN_CHOICE_REQUIRED', 'Enter a resource origin for folder OAuth');
  }
  return [...origins][0];
}

function explicitFolderOrigin(text: string): string {
  const url = URL.parse(text);
  if (!url || !/^(?:https?|wss?):\/\/[^/\\?#@\s]+\/?$/i.test(text) ||
      url.username || url.password || url.pathname !== '/') {
    throw new ApiRequestError('INVALID_FOLDER_OAUTH_ORIGIN', 'Enter a valid resource origin');
  }
  return url.origin;
}

/** "Get new token": prepares like a send (variables, inheritance) with a forced token request. */
async function fetchNewToken(
  db: Kysely<Database>, store: TokenStore, config: HttpRequestConfig, owner: AuthOwner, resourceOrigin?: string
) {
  const chain = await loadCollectionChain(db, owner.type === 'collection' ? owner.id : config.collectionId);
  const revealed = await revealAuthSecret(db, config, chain, owner, 'token');
  const { scopes, locked } = await loadVariableScopes(db, config, chain);
  const folderOrigin = owner.type === 'collection'
    ? resourceOrigin ? explicitFolderOrigin(resourceOrigin) : await resolveFolderOAuthOrigin(db, owner.id)
    : undefined;
  let obtained = false;
  const provider = oauthTokenProvider(store, owner, {
    force: true,
    openUrl: openInBrowser,
    confirmEndpoints: (urls) => confirmOAuthEndpoints(db, urls),
  });
  await prepareRequest(
    { ...config, url: folderOrigin ?? config.url, authConfig: revealed.authConfig },
    {
      webSocket: folderOrigin?.startsWith('ws'),
      scopes,
      variablesLocked: locked,
      confirmSecretVariables: async (urls, used, direct) => {
        await confirmSecretVariables(db, config, urls, used, direct);
        if (!cryptoManager.isUnlocked()) throw new ApiRequestError('VAULT_LOCKED', 'Unlock OwnShell to use secret variables');
      },
      authChain: revealed.chain,
      validateAuthDestination: revealed.savedRequest && ((url, headers) =>
        approveSavedAuthDestination(db, revealed.savedRequest!, config, url, headers)),
      oauthToken: async (resolved, sourceId, url) => {
        if (!cryptoManager.isUnlocked()) throw new ApiRequestError('VAULT_LOCKED', 'Unlock OwnShell to obtain an OAuth token');
        if (folderOrigin) {
          if (sourceId) throw new ApiRequestError('OAUTH_FAILED', 'Select OAuth 2.0 on this folder', 'not_oauth');
          await confirmAuthDestination(db, folderOrigin);
          if (!cryptoManager.isUnlocked()) throw new ApiRequestError('VAULT_LOCKED', 'Unlock OwnShell to obtain an OAuth token');
        }
        const token = await provider(resolved, sourceId, folderOrigin ?? url);
        obtained = true;
        return token;
      },
      // Only the auth matters here; nothing is read or sent.
      loadFile: async () => ({ data: Buffer.alloc(0), name: '', contentType: 'application/octet-stream' }),
    }
  ).catch((error) => {
    // A missing variable in the URL or body does not matter once the token is there.
    if (!obtained) throw error;
  });
  if (!obtained) throw new ApiRequestError('OAUTH_FAILED', 'This request does not use OAuth 2.0', 'not_oauth');
}

export async function confirmOAuthEndpoints(db: Kysely<Database>, urls: URL[]): Promise<void> {
  await confirmAuthDestination(db, undefined, false, undefined, urls);
  if (!cryptoManager.isUnlocked()) throw new ApiRequestError('VAULT_LOCKED', 'Unlock OwnShell to obtain an OAuth token');
}

export function registerApiOAuthHandlers(db: Kysely<Database>): void {
  const store = createTokenStore(db);

  safeHandle('api:oauth:status', authOwnerSchema, async (_event, owner) => {
    const row = await db
      .selectFrom('api_oauth_tokens')
      .select(['expires_at', 'refresh_token_encrypted'])
      .where(ownerRows(ownerKey(owner)))
      .orderBy('updated_at', 'desc')
      .executeTakeFirst();
    return { hasToken: !!row, expiresAt: row?.expires_at ?? null, canRefresh: !!row?.refresh_token_encrypted };
  });

  safeHandle('api:oauth:clear-token', authOwnerSchema, async (_event, owner) => {
    await store.clear(ownerKey(owner));
    logger.info('OAuth token cleared', { owner: owner.type });
  });

  safeHandle(
    'api:oauth:get-token',
    z.object({ config: executeRequestSchema, owner: authOwnerSchema, resourceOrigin: z.string().trim().max(2048).optional() }),
    async (_event, { config, owner, resourceOrigin }) => {
      try {
        await fetchNewToken(db, store, config, owner, resourceOrigin);
        logger.info('OAuth token obtained', { owner: owner.type });
        return { ok: true as const };
      } catch (error) {
        if (!(error instanceof ApiRequestError)) throw error;
        logger.warn('OAuth token request failed', { code: error.code, detail: error.detail });
        return { ok: false as const, errorCode: error.code, errorDetail: error.detail, errorScopes: error.scopes };
      }
    }
  );
}
