/**
 * What a send needs besides the request itself: the folder chain (auth inheritance,
 * variables), every variable scope in lookup order, and the history entry afterwards.
 */

import { HostQueries, SettingsQueries, type ApiCollectionsTable, type ApiRequestsTable, type Database, type HostRouteHop } from '@ownshell/core';
import { createHash } from 'node:crypto';
import { BrowserWindow, dialog, type MessageBoxOptions } from 'electron';
import { api as de } from '../../../src/i18n/locales/de/common.json';
import { api as en } from '../../../src/i18n/locales/en/common.json';
import type { Kysely } from 'kysely';
import { recordHistory } from '../../http/api-history';
import { GLOBAL_VARIABLES_SETTING, resolveVariableMap } from '../../http/api-variables';
import { toCurlCommand } from '../../http/curl-export';
import { assertApiSshRouteCurrent } from '../../http/host-stream';
import { AUTH_SECRET_FIELDS, authSecretUsesVariables, publicAuthConfig, retainsStoredSecret, revealAuthSecrets } from '../../http/oauth';
import {
  ApiRequestError,
  prepareRequestWithPlaceholders,
  resolveAuth,
  type SecretVariableUse,
  type VariableScope,
} from '../../http/prepare-request';
import type { HttpRequestConfig, HttpResponse } from '../../http/types';
import { logger } from '../../logger';
import { cryptoManager } from '../../security/crypto';
import { hostRouteKey } from '../../ssh/host-key-store';
import { nativeDialogLanguage } from '../dialog-language';

async function getDecryptedVariables(
  db: Kysely<Database>,
  environmentId: string,
  publicOnly: boolean
): Promise<{ variables: Record<string, string>; secretKeys: Set<string>; locked: boolean; label?: string }> {
  const secretKeys = new Set<string>();
  const locked = publicOnly || !cryptoManager.isUnlocked();

  const environment = await db
    .selectFrom('vault_environments')
    .select(['variables', 'name'])
    .where('id', '=', environmentId)
    .executeTakeFirst();
  if (!environment) {
    logger.warn('Environment not found for API request', { environmentId });
    return { variables: {}, secretKeys, locked: false };
  }

  const encryptedVars = JSON.parse(environment.variables) as Array<{
    key: string;
    value_encrypted: string;
  }>;
  const variables: Record<string, string> = Object.create(null);
  for (const variable of encryptedVars) {
    secretKeys.add(variable.key);
    if (locked) continue;
    try {
      const value = cryptoManager.decryptData(variable.value_encrypted);
      variables[variable.key] = value;
      // Vault environments lack a secret flag. Only the conventional credential-free base URL keys are public when sending.
      if (isPlainVaultBaseUrl(variable.key, value)) secretKeys.delete(variable.key);
    } catch {
      // Left unresolved on purpose: prepareRequest reports it as a missing variable.
      logger.error('Failed to decrypt environment variable', { key: variable.key });
    }
  }
  return { variables, secretKeys, locked, label: environment.name };
}

function isPlainVaultBaseUrl(key: string, value: string): boolean {
  if (!/^(?:API_)?BASE_URL$/i.test(key) || !/^https?:\/\/[^/]/i.test(value) || /[?#@\\\s]/.test(value)) return false;
  return !!URL.parse(value);
}

export interface ChainEntry {
  id: string;
  parent_id: string | null;
  auth_type: ApiCollectionsTable['auth_type'];
  auth_config: string;
  variables: string;
}

/** The folder chain up to the top-level folder, nearest first (auth inheritance and variables). */
export async function loadCollectionChain(
  db: Kysely<Database>,
  collectionId: string | null | undefined
): Promise<ChainEntry[]> {
  const chain: ChainEntry[] = [];
  const seen = new Set<string>();
  let id = collectionId ?? null;
  while (id && !seen.has(id)) {
    seen.add(id);
    const row = await db
      .selectFrom('api_collections')
      .select(['id', 'parent_id', 'auth_type', 'auth_config', 'variables'])
      .where('id', '=', id)
      .executeTakeFirst();
    if (!row) break;
    chain.push(row);
    id = row.parent_id;
  }
  return chain;
}

function requestVariables(json: string | undefined): Record<string, string> {
  const variables: Record<string, string> = Object.create(null);
  try {
    const items = JSON.parse(json || '[]') as Array<{ key?: unknown; value?: unknown; enabled?: unknown }>;
    for (const item of Array.isArray(items) ? items : []) {
      if (item?.enabled === false || typeof item?.key !== 'string' || !item.key.trim()) continue;
      variables[item.key.trim()] = typeof item.value === 'string' ? item.value : '';
    }
  } catch {
    // Invalid JSON: no request variables.
  }
  return variables;
}

/** Owner of a request-level auth config: the request, or a folder edited in its auth dialog. */
export interface AuthOwner {
  type: 'request' | 'collection';
  id: string;
}

export const ownerKey = (owner: AuthOwner) => `${owner.type}:${owner.id}`;

export function usesAuthVariables(type: ChainEntry['auth_type'], config: string): boolean {
  const field = AUTH_SECRET_FIELDS[type as keyof typeof AUTH_SECRET_FIELDS];
  return !!field && authSecretUsesVariables(resolveAuth(type, config).config[field]);
}

export function hasStoredAuth(type: ChainEntry['auth_type'], config: string): boolean {
  const field = AUTH_SECRET_FIELDS[type as keyof typeof AUTH_SECRET_FIELDS];
  return type === 'oauth2' || usesAuthVariables(type, config) || (!!field && retainsStoredSecret(field, config));
}

export async function confirmAuthDestination(
  db: Kysely<Database>,
  origin?: string,
  importing = false,
  route?: { sshRoute?: string; verifyTls: boolean }
): Promise<void> {
  const language = await nativeDialogLanguage(new SettingsQueries(db));
  const labels = (language === 'de' ? de : en).confirmAuthDestination;
  const { response } = await dialog.showMessageBox({
    type: 'warning',
    message: importing ? labels.messageForImport : origin ? labels.message : labels.messageForFolder,
    detail: route ? [
      origin,
      route.sshRoute ? `SSH: ${JSON.stringify(route.sshRoute)}` : labels.direct,
      route.verifyTls ? labels.verifyTls : labels.skipTlsVerification,
    ].join('\n') : origin,
    buttons: [labels.cancel, labels.allow],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  });
  if (response !== 1) {
    throw new ApiRequestError('AUTH_DESTINATION_CHANGED', labels.cancelled);
  }
}

export async function loadRequestSshRoute(db: Kysely<Database>, hostId: string): Promise<HostRouteHop[]> {
  return db.transaction().execute((trx) => new HostQueries(db).getRoute(hostId, trx));
}

function displaySshRoute(route: HostRouteHop[]): string {
  return route.slice().reverse().map(({ username, hostname, port }) => `${username}@${hostname}:${port}`).join(' → ');
}

/** This approval applies only to the assembled send, never to a renderer-saved route. */
export async function confirmSecretVariables(
  db: Kysely<Database>,
  config: HttpRequestConfig,
  urls: URL[],
  used: SecretVariableUse[],
  direct = false,
  sshRoute?: HostRouteHop[]
): Promise<void> {
  const settings = new SettingsQueries(db);
  const language = await nativeDialogLanguage(settings);
  const labels = (language === 'de' ? de : en).confirmSecretVariables;
  const hostId = direct ? null : config.networkHostId;
  const route = hostId ? sshRoute ?? await loadRequestSshRoute(db, hostId) : undefined;
  const options: MessageBoxOptions = {
    type: 'warning',
    message: labels.message,
    detail: [
      ...new Set(urls.map((url) => url.origin)),
      hostId ? `SSH: ${JSON.stringify((route && displaySshRoute(route)) || hostId)}` : labels.direct,
      ...(!direct && config.verifyTls === false ? [labels.insecure] : []),
      ...new Set(used.map(({ name, scope, scopeId, scopeLabel }) => [
        labels.scopes[scope],
        JSON.stringify(name),
        scopeLabel && JSON.stringify(scopeLabel),
        scopeId && JSON.stringify(scopeId),
      ].filter(Boolean).join(' · '))),
    ].join('\n'),
    buttons: [labels.cancel, labels.allow],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  };
  const window = BrowserWindow.getFocusedWindow?.() ?? BrowserWindow.getAllWindows?.()[0];
  const { response } = window ? await dialog.showMessageBox(window, options) : await dialog.showMessageBox(options);
  if (response !== 1) throw new ApiRequestError('AUTH_DESTINATION_CHANGED', labels.cancelled);
}

/** A reference can resolve from the vault now or after a variable scope changes. */
export async function confirmVariableAuth(
  db: Kysely<Database>, type: ChainEntry['auth_type'], config: string, origin?: string
): Promise<void> {
  if (!usesAuthVariables(type, config)) return;
  let destination = origin;
  if (type === 'oauth2') {
    const { tokenUrl, authUrl } = resolveAuth(type, config).config;
    assertLiteralOAuthEndpoints(tokenUrl, authUrl);
    destination = [origin, tokenUrl, authUrl].filter(Boolean).join('\n');
  }
  await confirmAuthDestination(db, destination);
}

function assertLiteralOAuthEndpoints(tokenUrl: unknown, authUrl: unknown): void {
  if (typeof tokenUrl !== 'string' || !tokenUrl || tokenUrl.includes('{{') ||
      (authUrl !== undefined && (typeof authUrl !== 'string' || authUrl.includes('{{')))) {
    throw new ApiRequestError('OAUTH_FAILED', 'Saved OAuth endpoints must be literal URLs', 'tokenUrl');
  }
}

type SavedRequest = Pick<ApiRequestsTable, 'id' | 'url' | 'collection_id' | 'network_host_id' | 'verify_tls'> & {
  authSource: string;
};

export async function approveSavedAuthDestination(
  db: Kysely<Database>,
  request: SavedRequest,
  config: HttpRequestConfig,
  url: URL,
  headers: Record<string, string>,
  signal?: AbortSignal,
  sshRoute?: HostRouteHop[]
): Promise<void> {
  const assertActive = () => {
    if (!cryptoManager.isUnlocked()) throw new ApiRequestError('VAULT_LOCKED', 'Unlock OwnShell to use saved auth');
    if (signal?.aborted) throw new ApiRequestError('CANCELLED', 'Request cancelled');
  };
  assertActive();
  const savedOrigin = savedRequestOrigin(request.url);
  const usesSavedTemplate = request.url.includes('{{') && request.url.trim() === config.url.trim();
  const verifyTls = config.verifyTls !== false;
  if ((savedOrigin ? url.origin !== savedOrigin : !usesSavedTemplate) ||
      (config.networkHostId ?? null) !== request.network_host_id ||
      (!verifyTls && request.verify_tls !== 0) || url.username || url.password ||
      Object.keys(headers).some((name) => name.toLowerCase() === 'host')) {
    throw new ApiRequestError('AUTH_DESTINATION_CHANGED', 'Stored auth requires its saved origin and route');
  }
  const hostId = request.network_host_id;
  if (savedOrigin && !hostId) return;

  const route = hostId ? sshRoute ?? await loadRequestSshRoute(db, hostId) : undefined;
  const routeKey = route?.length ? hostRouteKey(route) : undefined;
  if (hostId) await assertApiSshRouteCurrent(hostId, routeKey);

  // This setting is main-process-only and is excluded from external formats and backups.
  const key = `api.savedAuthDestination.${request.id}`;
  const binding = JSON.stringify([url.origin, request.authSource, hostId, verifyTls, ...(routeKey ? [routeKey] : [])]);
  const settings = new SettingsQueries(db);
  if (await settings.get(key) === binding) {
    assertActive();
    return;
  }
  assertActive();
  await confirmAuthDestination(db, url.origin, false, {
    sshRoute: route && displaySshRoute(route),
    verifyTls,
  });
  if (hostId) await assertApiSshRouteCurrent(hostId, routeKey);
  assertActive();
  await settings.set({ key, value: binding, updated_at: Date.now() });
  assertActive();
}

/** Authority must be literal. Path/query variables may change without selecting another origin. */
export function savedRequestOrigin(template: string): string | undefined {
  const authority = /^(?:https?|wss?):\/\/([^/\\?#]+)/i.exec(template.trim())?.[0];
  if (!authority || authority.includes('{{')) return undefined;
  try {
    return new URL(authority).origin;
  } catch {
    return undefined;
  }
}

export async function revealAuthSecret(
  db: Kysely<Database>,
  config: HttpRequestConfig,
  chain: ChainEntry[],
  owner: AuthOwner | null,
  mode: 'send' | 'token' | 'export' = 'send'
): Promise<{ authConfig: string; chain: ChainEntry[]; savedRequest?: SavedRequest }> {
  const auth = resolveAuth(config.authType, config.authConfig, chain);
  const field = AUTH_SECRET_FIELDS[auth.type as keyof typeof AUTH_SECRET_FIELDS];
  if (!field) return { authConfig: config.authConfig, chain };
  const request = owner?.type === 'request'
    ? await db.selectFrom('api_requests')
        .select(['id', 'url', 'collection_id', 'network_host_id', 'verify_tls', 'auth_type', 'auth_config'])
        .where('id', '=', owner.id).executeTakeFirst()
    : undefined;
  const source = auth.sourceId ? chain.find((entry) => entry.id === auth.sourceId) : undefined;
  const stored = source ?? request ?? (owner?.type === 'collection'
    ? await db.selectFrom('api_collections').select(['auth_type', 'auth_config'])
        .where('id', '=', owner.id).executeTakeFirst()
    : undefined);
  const input = source ? publicAuthConfig(source.auth_type, source.auth_config) : config.authConfig;
  const literalAuth = !!stored && retainsStoredSecret(field, stored.auth_config, input);
  const inputValue = resolveAuth(auth.type, input).config[field];
  const storedValue = stored && resolveAuth(auth.type, stored.auth_config).config[field];
  const variableAuth = authSecretUsesVariables(inputValue ?? storedValue);
  if (mode !== 'export' && variableAuth &&
      (!stored || stored.auth_type !== auth.type || (inputValue ?? storedValue) !== storedValue)) {
    throw new ApiRequestError('AUTH_DESTINATION_CHANGED', 'Save the auth variable before using it');
  }
  const protectedAuth = literalAuth || variableAuth;
  if (protectedAuth && mode !== 'export' && !cryptoManager.isUnlocked()) {
    throw new ApiRequestError('VAULT_LOCKED', 'Unlock OwnShell to use the stored auth secret', field);
  }
  const decrypt = (value: string) => mode === 'export' ? 'stored-secret' : cryptoManager.decryptData(value);
  let revealed = revealAuthSecrets(input, stored?.auth_config, decrypt, [field]);
  if (mode === 'export' && literalAuth) {
    revealed = JSON.stringify({ ...JSON.parse(revealed), [field]: 'stored-secret' });
  }
  if (mode !== 'export' && auth.type === 'oauth2' && protectedAuth) {
    const { tokenUrl, authUrl } = resolveAuth('oauth2', stored!.auth_config).config;
    assertLiteralOAuthEndpoints(tokenUrl, authUrl);
    revealed = JSON.stringify({ ...JSON.parse(revealed), tokenUrl, authUrl });
  }

  let savedRequest: SavedRequest | undefined;
  if ((mode === 'send' || (mode === 'token' && owner?.type === 'request')) &&
      (protectedAuth || (auth.type === 'oauth2' && stored))) {
    if (!request || (source && (request.collection_id !== config.collectionId || request.auth_type !== 'inherit'))) {
      throw new ApiRequestError('AUTH_DESTINATION_CHANGED', 'Stored auth requires its saved request');
    }
    const authSource = createHash('sha256')
      .update(JSON.stringify([source ? 'collection' : 'request', source?.id ?? request.id, auth.type, stored?.auth_config]))
      .digest('hex');
    savedRequest = { ...request, authSource };
  }
  return source
    ? {
        authConfig: config.authConfig,
        chain: chain.map((entry) => entry === source ? { ...entry, auth_config: revealed } : entry),
        savedRequest,
      }
    : { authConfig: revealed, chain, savedRequest };
}

/** Every variable scope in lookup order (see VariableScopeName for the precedence). */
export async function loadVariableScopes(
  db: Kysely<Database>,
  config: Pick<HttpRequestConfig, 'variables' | 'environmentId'>,
  chain: ChainEntry[],
  publicOnly = false
): Promise<{ scopes: VariableScope[]; locked: boolean }> {
  const decrypt = !publicOnly && cryptoManager.isUnlocked() ? (value: string) => cryptoManager.decryptData(value) : null;
  let locked = false;
  const fromJson = (json: string | null | undefined) => {
    const result = resolveVariableMap(json, decrypt);
    locked ||= result.locked;
    return { variables: result.variables, secretKeys: result.secretKeys };
  };
  const scopes: VariableScope[] = [{ scope: 'request', variables: requestVariables(config.variables) }];
  chain.forEach((entry, index) =>
    scopes.push({ scope: index === chain.length - 1 ? 'collection' : 'folder', id: entry.id, ...fromJson(entry.variables) })
  );
  if (config.environmentId) {
    const environment = await getDecryptedVariables(db, config.environmentId, publicOnly);
    locked ||= environment.locked;
    scopes.push({ scope: 'environment', id: config.environmentId, ...environment });
  }
  const globals = await new SettingsQueries(db).get(GLOBAL_VARIABLES_SETTING);
  scopes.push({ scope: 'global', ...fromJson(globals) });
  return { scopes, locked };
}

/** Records the send with the {{placeholder}} URL template (never resolved values). */
export async function saveHistory(db: Kysely<Database>, config: HttpRequestConfig, response: HttpResponse) {
  let templateUrl = config.url;
  try {
    const revealed = await revealForExport(db, config);
    templateUrl = (await prepareRequestWithPlaceholders(revealed.config, { authChain: revealed.chain })).url;
  } catch {
    // Keep the URL as typed; redactUrl still drops user info and hides credential-like query values.
  }
  await recordHistory(db, {
    requestId: config.requestId ?? null,
    method: config.method,
    templateUrl,
    status: response.status,
    durationMs: response.time,
    responseSize: response.size,
  });
}

async function revealForExport(db: Kysely<Database>, config: HttpRequestConfig) {
  const owner = config.requestId ? ({ type: 'request', id: config.requestId } as const) : null;
  const chain = await loadCollectionChain(db, config.collectionId);
  const revealed = await revealAuthSecret(db, config, chain, owner, 'export');
  return { config: { ...config, authConfig: revealed.authConfig }, chain: revealed.chain };
}

/** Resolve only public variables. Stored values and auth credentials stay placeholders. */
export async function exportCurl(
  db: Kysely<Database>,
  config: HttpRequestConfig,
  resolveVariables: boolean
): Promise<string> {
  const { config: revealed, chain } = await revealForExport(db, config);
  const scopes = resolveVariables ? (await loadVariableScopes(db, config, chain, true)).scopes : undefined;
  const prepared = await prepareRequestWithPlaceholders(revealed, { authChain: chain, scopes });
  return toCurlCommand(prepared, {
    timeoutSeconds: config.timeoutSeconds,
    followRedirects: config.followRedirects,
    verifyTls: config.verifyTls,
  });
}
