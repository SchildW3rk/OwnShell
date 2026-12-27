/**
 * Backup/Restore Types
 *
 * Types for the encrypted vault backup system
 */

import { z } from 'zod';
import { mongoQueryEntrySchema, savedMongoDraftSchema } from '../db-explorer/saved-mongo-queries';

/**
 * Vault file format version
 * Increment when making breaking changes to the format
 * 1: scrypt N=2^14 (2.2.0 and older), 2: scrypt N=2^17
 */
export const VAULT_VERSION = 2;

/**
 * Magic bytes to identify vault files
 * "OWNVAULT" in ASCII
 */
export const VAULT_MAGIC = Buffer.from('OWNVAULT', 'ascii');

/**
 * File extension for vault files
 */
export const VAULT_EXTENSION = '.ownshell-vault';

// Row schemas mirror the SQLite tables (packages/core/src/db/schema) with secrets in
// PLAINTEXT. Unknown keys are stripped; fields added after the first vault version are
// optional so older backups stay restorable.
const id = z.string();
const nullableId = id.nullable();
const optionalNullableId = nullableId.optional();
const nullableString = z.string().nullable();
const optionalNullableString = nullableString.optional();
const timestamp = z.number();
const flag = z.number();

const vaultHostSchema = z.object({
  id,
  label: z.string(),
  hostname: z.string(),
  port: z.number(),
  username: z.string(),
  auth_type: z.enum(['password', 'key']),
  password: nullableString,
  key_id: nullableId,
  jump_host_id: optionalNullableId,
  jump_host_missing: z.literal(1).nullish(),
  connection_type: z.enum(['ssh', 'sftp_only']).optional(),
  favorite: flag.optional(),
  folder_id: optionalNullableId,
  sort_order: z.number().optional(),
  host_key_fingerprint: optionalNullableString,
  persistent_session: flag.optional(),
  created_at: timestamp,
  updated_at: timestamp,
});

const vaultKeySchema = z.object({
  id,
  label: z.string(),
  type: z.enum(['rsa', 'ed25519']),
  public_key: z.string(),
  private_key: z.string(),
  passphrase: nullableString,
  created_at: timestamp,
  updated_at: timestamp,
});

const vaultTunnelSchema = z.object({
  id,
  host_id: id,
  local_port: z.number(),
  remote_host: z.string(),
  remote_port: z.number(),
  name: z.string(),
  auto_start: flag,
  created_at: timestamp,
  updated_at: timestamp,
});

const vaultSnippetSchema = z.object({
  id,
  label: z.string(),
  command: z.string(),
  category: nullableString,
  created_at: timestamp,
  updated_at: timestamp,
});

const vaultS3ConnectionSchema = z.object({
  id,
  label: z.string(),
  endpoint: z.string(),
  region: z.string(),
  access_key_id: z.string(),
  secret_access_key: z.string(),
  bucket_name: nullableString,
  favorite: flag.optional(),
  folder_id: optionalNullableId,
  sort_order: z.number().optional(),
  created_at: timestamp,
  updated_at: timestamp,
});

const vaultSidebarFolderSchema = z.object({
  id,
  resource_type: z.enum(['hosts', 's3', 'databases']),
  name: z.string(),
  sort_order: z.number(),
  created_at: timestamp,
  updated_at: timestamp,
});

const vaultCredentialSchema = z.object({
  id,
  title: z.string(),
  username: nullableString,
  password: z.string(),
  url: nullableString,
  notes: nullableString,
  tags: nullableString,
  favorite: flag,
  created_at: timestamp,
  updated_at: timestamp,
  last_used_at: z.number().nullable(),
});

const vaultEnvironmentSchema = z.object({
  id,
  name: z.string(),
  project: z.string(),
  description: nullableString,
  /** Decrypted variables; other per-variable fields are kept as-is */
  variables: z.array(z.object({ key: z.string(), value: z.string() }).passthrough()),
  host_id: nullableId,
  default_remote_path: nullableString,
  favorite: flag,
  created_at: timestamp,
  updated_at: timestamp,
  last_deployed_at: z.number().nullable(),
});

const vaultDBConnectionSchema = z.object({
  id,
  name: z.string(),
  type: z.enum(['postgres', 'mysql', 'redis', 'sqlite', 'mongodb']),
  host: nullableString,
  port: z.number().nullable(),
  database: nullableString,
  username: nullableString,
  password: nullableString,
  connection_mode: z.enum(['local', 'ssh']),
  ssh_host_id: nullableId,
  ssh_tunnel_enabled: flag,
  ssl_enabled: flag,
  // CA certificate (public, PEM) travels decrypted inside the encrypted backup and is
  // re-encrypted on restore; the fingerprint is recomputed.
  ssl_ca: nullableString.default(null),
  ssl_mode: z.enum(['disabled', 'require', 'require-no-verify']).nullable().default(null),
  read_only: flag.default(0),
  color: nullableString,
  file_path: nullableString.default(null),
  is_remote: z.number().nullable().default(null),
  remote_path: nullableString.default(null),
  remote_host_id: nullableId.default(null),
  local_cache_path: nullableString.default(null),
  last_sync_at: z.number().nullable().default(null),
  auth_database: nullableString.default(null),
  replica_set: nullableString.default(null),
  connection_uri: nullableString.default(null),
  direct_connection: z.number().nullable().default(null),
  read_preference: nullableString.default(null),
  execution_mode: z.enum(['direct', 'docker']).nullable().default(null),
  docker_container: nullableString.default(null),
  favorite: flag.default(0),
  folder_id: nullableId.default(null),
  sort_order: z.number().default(0),
  created_at: timestamp,
  updated_at: timestamp,
});

const vaultProjectSchema = z.object({
  id,
  name: z.string(),
  host_id: nullableId,
  repository_path: z.string(),
  compose_project: nullableString,
  created_at: timestamp,
  updated_at: timestamp,
});

// Only the profile/database/collection digest travels in the vault, never a setting key.
const vaultMongoQueryGroup = z.object({
  scope: z.string().regex(/^[0-9a-f]{64}$/),
  queries: z
    .array(mongoQueryEntrySchema.extend({ draft: savedMongoDraftSchema }))
    .min(1)
    .refine(
      (queries) =>
        new Set(queries.map((q) => q.id)).size === queries.length &&
        new Set(queries.map((q) => q.name.toLowerCase())).size === queries.length
    ),
});
const vaultMongoQueriesSchema = z
  .array(vaultMongoQueryGroup)
  .refine((groups) => new Set(groups.map((group) => group.scope)).size === groups.length);

// Operational notes with the Markdown decrypted (re-encrypted on restore). Added in migration 022.
// Both owner ids null = orphan (its host/project was deleted).
const vaultOperationalNoteSchema = z.object({
  id,
  owner_kind: z.enum(['host', 'project']),
  host_id: nullableId,
  project_id: nullableId,
  owner_name: z.string(),
  markdown: z.string(),
  created_at: timestamp,
  updated_at: timestamp,
});

// API variables with secret values decrypted (re-encrypted on restore). Added in migration 017.
const vaultApiVariableSchema = z.object({
  id: z.string().optional(),
  key: z.string(),
  value: z.string(),
  enabled: z.boolean(),
  secret: z.boolean(),
});

const vaultApiCollectionSchema = z.object({
  id,
  parent_id: nullableId,
  name: z.string(),
  description: nullableString,
  sort_order: z.number(),
  // Added in migration 015; older backups default to inheriting auth.
  auth_type: z.enum(['none', 'bearer', 'basic', 'api-key', 'oauth2', 'inherit']).default('inherit'),
  auth_config: z.string().default('{}'),
  variables: z.array(vaultApiVariableSchema).default([]),
  created_at: timestamp,
  updated_at: timestamp,
});

const vaultApiRequestSchema = z.object({
  id,
  collection_id: nullableId,
  name: z.string(),
  method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']),
  url: z.string(),
  params: z.string(),
  headers: z.string(),
  body: z.string(),
  body_type: z.enum(['none', 'json', 'form-data', 'form-urlencoded', 'raw', 'binary', 'graphql']),
  auth_type: z.enum(['none', 'bearer', 'basic', 'api-key', 'oauth2', 'inherit']),
  auth_config: z.string(),
  raw_content_type: z.enum(['text', 'json', 'xml', 'html']).default('text'),
  network_host_id: nullableId,
  environment_id: nullableId,
  sort_order: z.number(),
  // Added in migration 016; null = default (30 s, follow redirects, verify TLS).
  timeout_seconds: z.number().int().min(1).max(600).nullable().default(null),
  follow_redirects: z.number().int().min(0).max(1).nullable().default(null),
  verify_tls: z.number().int().min(0).max(1).nullable().default(null),
  // Request-level variables (no secrets), added in migration 017.
  variables: z.string().default('[]'),
  // Added in migration 018; null = cookie jar on.
  cookie_jar: z.number().int().min(0).max(1).nullable().default(null),
  // Added in migration 019.
  kind: z.enum(['http', 'websocket']).default('http'),
  assertions: z.string().default('[]'),
  captures: z.string().default('[]'),
  created_at: timestamp,
  updated_at: timestamp,
  last_executed_at: z.number().nullable(),
});

/**
 * Decrypted vault data structure
 * Contains all user data with secrets in PLAINTEXT
 * (secrets are re-encrypted with backup password in the file)
 */
export const vaultDataSchema = z.object({
  /** Vault format version */
  version: z.number(),
  /** Export timestamp (Unix ms) */
  exportedAt: z.number(),
  /** App version that created this backup */
  appVersion: z.string(),
  hosts: z.array(vaultHostSchema),
  keys: z.array(vaultKeySchema),
  tunnels: z.array(vaultTunnelSchema),
  snippets: z.array(vaultSnippetSchema),
  s3Connections: z.array(vaultS3ConnectionSchema),
  sidebarFolders: z.array(vaultSidebarFolderSchema).default([]),
  // Added after the first vault version. Missing in older backups: restore then leaves
  // the matching tables untouched instead of wiping them.
  vaultCredentials: z.array(vaultCredentialSchema).optional(),
  vaultEnvironments: z.array(vaultEnvironmentSchema).optional(),
  dbConnections: z.array(vaultDBConnectionSchema).optional(),
  mongoQueries: vaultMongoQueriesSchema.optional(),
  projects: z.array(vaultProjectSchema).optional(),
  apiCollections: z.array(vaultApiCollectionSchema).optional(),
  apiRequests: z.array(vaultApiRequestSchema).optional(),
  // Missing in older backups: the current global API variables are kept. The request
  // history is never part of a backup.
  apiGlobalVariables: z.array(vaultApiVariableSchema).optional(),
  operationalNotes: z.array(vaultOperationalNoteSchema).optional(),
});

export type VaultData = z.infer<typeof vaultDataSchema>;
export type VaultHost = VaultData['hosts'][number];
export type VaultKey = VaultData['keys'][number];
export type VaultS3Connection = VaultData['s3Connections'][number];
export type VaultEnvironment = NonNullable<VaultData['vaultEnvironments']>[number];

/**
 * Export result
 */
export interface ExportResult {
  success: boolean;
  filePath?: string;
  error?: string;
  /** Translatable error (BackupError) */
  i18nKey?: string;
  i18nParams?: Record<string, string | number>;
}

/**
 * Import result
 */
export interface ImportResult {
  success: boolean;
  counts?: VaultCounts;
  error?: string;
  /** Translatable error (BackupError) */
  i18nKey?: string;
  i18nParams?: Record<string, string | number>;
}

/**
 * Item counts per backup section (sections missing from older backups count as 0)
 */
export interface VaultCounts {
  hosts: number;
  keys: number;
  tunnels: number;
  snippets: number;
  s3Connections: number;
  vaultCredentials: number;
  vaultEnvironments: number;
  dbConnections: number;
  mongoQueries: number;
  projects: number;
  apiCollections: number;
  apiRequests: number;
  operationalNotes: number;
}

export function countVaultItems(data: VaultData): VaultCounts {
  return {
    hosts: data.hosts.length,
    keys: data.keys.length,
    tunnels: data.tunnels.length,
    snippets: data.snippets.length,
    s3Connections: data.s3Connections.length,
    vaultCredentials: data.vaultCredentials?.length ?? 0,
    vaultEnvironments: data.vaultEnvironments?.length ?? 0,
    dbConnections: data.dbConnections?.length ?? 0,
    mongoQueries: data.mongoQueries?.reduce((total, group) => total + group.queries.length, 0) ?? 0,
    projects: data.projects?.length ?? 0,
    apiCollections: data.apiCollections?.length ?? 0,
    apiRequests: data.apiRequests?.length ?? 0,
    operationalNotes: data.operationalNotes?.length ?? 0,
  };
}
