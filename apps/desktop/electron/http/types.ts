import type { HttpMethod, RequestAuthType, RequestBodyType } from '@ownshell/core';

export type RawContentType = 'text' | 'json' | 'xml' | 'html';

export interface HttpRequestConfig {
  method: HttpMethod;
  url: string;
  params: string;
  headers: string;
  body: string;
  bodyType: RequestBodyType;
  rawContentType?: RawContentType;
  authType: RequestAuthType;
  authConfig: string;
  /** Collection the request lives in; used to resolve `inherit` auth and folder variables. */
  collectionId?: string | null;
  /** Saved request this send belongs to (history). */
  requestId?: string | null;
  /** Request-level variables, JSON [{ key, value, enabled }]. */
  variables?: string;
  networkHostId: string | null;
  environmentId: string | null;
  /** 1..600, default 30. */
  timeoutSeconds?: number;
  /** Default true. */
  followRedirects?: boolean;
  /** Default true. */
  verifyTls?: boolean;
  /** Send and store cookies of the workspace cookie jar; default true. */
  useCookieJar?: boolean;
  /** Renderer-chosen id so the send can be cancelled. */
  executionId?: string;
}

export type StreamEnd = 'complete' | 'cancelled' | 'timeout';

/** Why a 3xx was shown instead of followed. */
export type RedirectNotice = 'REDIRECT_OTHER_HOST' | 'REDIRECT_LIMIT' | 'REDIRECT_SECRET_VARIABLES';

export interface HttpResponse {
  status: number;
  statusText: string;
  headers: Record<string, string>;
  /** Decoded text body; empty when the body is binary. */
  body: string;
  /** Raw bytes for binary bodies (images, PDFs, octet-stream, ...). */
  bodyBytes?: Uint8Array;
  time: number;
  size: number;
  /** Set for failures the UI can explain (see ApiRequestErrorCode). */
  errorCode?: string;
  errorDetail?: string;
  /** MISSING_VARIABLES: the scopes that were searched, in lookup order. */
  errorScopes?: string[];
  redirectNotice?: RedirectNotice;
  /** Set when the body was a text/event-stream handed over live (body stays empty): how the stream ended. */
  streamEnd?: StreamEnd;
  timings?: {
    prepareMs: number;
    headersMs: number;
    bodyReadMs: number;
    totalMs: number;
  };
}

export interface KeyValueItem {
  key: string;
  value: string;
  enabled: boolean;
}

export interface AuthConfig {
  token?: string;
  username?: string;
  password?: string;
  key?: string;
  value?: string;
  addTo?: 'header' | 'query';
  // OAuth 2.0 (the client secret is stored encrypted as clientSecretEncrypted)
  grantType?: 'client_credentials' | 'authorization_code';
  tokenUrl?: string;
  authUrl?: string;
  clientId?: string;
  clientSecret?: string;
  scopes?: string;
  audience?: string;
  clientAuth?: 'basic' | 'body';
  /** Authorization scheme before the token; default "Bearer". */
  headerPrefix?: string;
}
