/**
 * Crypto Security Module
 *
 * Manages master password and encryption/decryption of sensitive data
 *
 * ⚠️ CRITICAL SECURITY:
 * - Master key is ONLY stored in memory (never persisted)
 * - Wiped from memory when app is locked
 * - Salt and password hash stored in database
 */

import {
  deriveLegacyMasterKey,
  generateMasterKey,
  wrapMasterKey,
  unwrapMasterKey,
  usesCurrentKdf,
  hashPassword,
  verifyPassword,
  encrypt,
  decrypt,
  wipeBuffer,
  generateRecoveryKey,
  hashRecoveryKey,
  verifyRecoveryKey,
  SETTINGS_KEYS,
  SettingsQueries,
  Database,
} from '@ownshell/core';
import { Kysely, type Transaction } from 'kysely';
import { endDeletedHostSessions, prepareHostDeletion } from '../db/host-deletion';
import { logger } from '../logger';
import { markTeamItemsRestored, withTeamLock } from '../team-vault/sync';

/**
 * Crypto Manager Class
 * Singleton that manages the master key in memory
 */
class CryptoManager {
  private masterKey: Buffer | null = null;
  private settingsQueries: SettingsQueries | null = null;
  private db: Kysely<Database> | null = null;
  /**
   * Setup, unlock and recovery reset run one at a time: an unlock that upgrades a legacy KDF
   * must not write stale key material over a reset that committed in between.
   */
  private queue: Promise<unknown> = Promise.resolve();
  /** Bumped by lock(): an unlock or reset that was running then must not leave a key in memory. */
  private lockGeneration = 0;

  private exclusive<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => undefined);
    return run;
  }

  /**
   * Initialize the crypto manager with database queries
   */
  init(db: Kysely<Database>) {
    this.db = db;
    this.settingsQueries = new SettingsQueries(db);
    logger.info('Crypto manager initialized');
  }

  /**
   * Checks if master password has been set up
   */
  async isSetup(): Promise<boolean> {
    if (!this.settingsQueries) throw new Error('Crypto manager not initialized');

    const hash = await this.settingsQueries.get(SETTINGS_KEYS.MASTER_PASSWORD_HASH);
    return !!hash;
  }

  /**
   * Initial setup: Create master password and generate recovery key
   *
   * @param password - The master password
   * @returns The generated recovery key (show to user ONCE!)
   */
  initialize(password: string): Promise<{ recoveryKey: string }> {
    return this.exclusive(() => this.initializeExclusive(password));
  }

  private async initializeExclusive(password: string): Promise<{ recoveryKey: string }> {
    if (!this.settingsQueries) throw new Error('Crypto manager not initialized');

    logger.info('Initializing master password');

    // Check if already setup
    const alreadySetup = await this.isSetup();
    if (alreadySetup) {
      throw new Error('Master password already initialized');
    }

    // Random master key, stored wrapped under the password; hash the password for verification
    const masterKey = generateMasterKey();
    const wrappedKey = await wrapMasterKey(masterKey, password);
    const passwordHash = await hashPassword(password);

    // Generate recovery key and hash it for storage
    const recoveryKey = generateRecoveryKey();
    const recoveryKeyHash = hashRecoveryKey(recoveryKey);

    // Store in database
    await this.settingsQueries.set({
      key: SETTINGS_KEYS.MASTER_KEY_WRAPPED,
      value: wrappedKey,
      updated_at: Date.now(),
    });

    await this.settingsQueries.set({
      key: SETTINGS_KEYS.MASTER_PASSWORD_HASH,
      value: passwordHash,
      updated_at: Date.now(),
    });

    await this.settingsQueries.set({
      key: SETTINGS_KEYS.RECOVERY_KEY_HASH,
      value: recoveryKeyHash,
      updated_at: Date.now(),
    });

    this.masterKey = masterKey;

    logger.info('Master password initialized with recovery key');

    return { recoveryKey };
  }

  /**
   * Reset master password using recovery key
   *
   * IMPORTANT: This deletes all encrypted data (passwords, private keys)
   * because we cannot decrypt them without the old master key.
   * Host/connection metadata is preserved.
   *
   * @param recoveryKey - The user's recovery key
   * @param newPassword - The new master password
   * @returns Success status and new recovery key
   */
  resetWithRecoveryKey(
    recoveryKey: string,
    newPassword: string
  ): Promise<{ success: boolean; error?: string; newRecoveryKey?: string }> {
    return this.exclusive(() => this.resetExclusive(recoveryKey, newPassword));
  }

  private async resetExclusive(
    recoveryKey: string,
    newPassword: string
  ): Promise<{ success: boolean; error?: string; newRecoveryKey?: string }> {
    if (!this.settingsQueries) throw new Error('Crypto manager not initialized');
    const generation = this.lockGeneration;

    logger.info('Attempting password reset with recovery key');

    try {
      // Get stored recovery key hash
      const storedHash = await this.settingsQueries.get(SETTINGS_KEYS.RECOVERY_KEY_HASH);
      if (!storedHash) {
        logger.warn('No recovery key hash found - recovery not available');
        return { success: false, error: 'Recovery key not set up for this account' };
      }

      // Verify recovery key
      if (!verifyRecoveryKey(recoveryKey, storedHash)) {
        logger.warn('Recovery key verification failed');
        return { success: false, error: 'Invalid recovery key' };
      }

      logger.info('Recovery key verified - resetting password');

      // New random master key, wrapped under the new password
      const newMasterKey = generateMasterKey();
      const newWrappedKey = await wrapMasterKey(newMasterKey, newPassword);
      const newPasswordHash = await hashPassword(newPassword);

      // Generate new recovery key
      const newRecoveryKey = generateRecoveryKey();
      const newRecoveryKeyHash = hashRecoveryKey(newRecoveryKey);

      const db = this.db;
      if (!db) throw new Error('Crypto manager not initialized');

      // One transaction: a crash must never leave new credentials next to secrets
      // that are still encrypted with the old (unrecoverable) key.
      // Team lock: no team vault sync may publish files while secrets are being reset.
      await withTeamLock(async () => {
        const profiles = await db.transaction().execute(async (trx) => {
          const settings = new SettingsQueries(trx);
          const now = Date.now();
          await settings.set({ key: SETTINGS_KEYS.MASTER_KEY_WRAPPED, value: newWrappedKey, updated_at: now });
          await settings.delete(SETTINGS_KEYS.MASTER_KEY_SALT);
          await settings.set({
            key: SETTINGS_KEYS.MASTER_PASSWORD_HASH,
            value: newPasswordHash,
            updated_at: now,
          });
          await settings.set({
            key: SETTINGS_KEYS.RECOVERY_KEY_HASH,
            value: newRecoveryKeyHash,
            updated_at: now,
          });
          // Keep the metadata and clear the secrets encrypted with the old key.
          return clearEncryptedData(trx, encrypt('', newMasterKey));
        });
        await endDeletedHostSessions(profiles);
      });

      // Store new master key in memory only after the reset is committed, and only if the app
      // was not locked meanwhile (the reset stays committed; the new password unlocks it).
      if (generation === this.lockGeneration) {
        // Not lock(): swapping the key is no user lock and must not fail unlocks queued behind it.
        if (this.masterKey) wipeBuffer(this.masterKey);
        this.masterKey = newMasterKey;
      } else {
        wipeBuffer(newMasterKey);
      }

      logger.info('Password reset successful - encrypted data cleared');

      return { success: true, newRecoveryKey };
    } catch (error) {
      logger.error('Password reset failed', error);
      return { success: false, error: 'Password reset failed' };
    }
  }

  /**
   * Unlock the app with master password
   */
  unlock(password: string): Promise<boolean> {
    // Captured now, not when the queued job starts: a lock between the two must win.
    const generation = this.lockGeneration;
    return this.exclusive(() => this.unlockExclusive(password, generation));
  }

  /** Changes on every lock; callers compare it to see whether a lock happened in between. */
  getLockGeneration(): number {
    return this.lockGeneration;
  }

  private async unlockExclusive(password: string, generation: number): Promise<boolean> {
    if (!this.settingsQueries) throw new Error('Crypto manager not initialized');

    logger.info('Attempting to unlock app');

    // Get stored password hash
    const storedHash = await this.settingsQueries.get(SETTINGS_KEYS.MASTER_PASSWORD_HASH);
    if (!storedHash) {
      throw new Error('Master password not initialized');
    }

    // Verify password
    const isValid = await verifyPassword(password, storedHash);
    if (!isValid) {
      logger.warn('Unlock failed: Invalid password');
      return false;
    }

    const wrappedKey = await this.settingsQueries.get(SETTINGS_KEYS.MASTER_KEY_WRAPPED);
    let masterKey: Buffer;
    if (wrappedKey) {
      masterKey = await unwrapMasterKey(wrappedKey, password);
    } else {
      // Vault from 2.2.0 or older: the key is derived from the password directly.
      const salt = await this.settingsQueries.get(SETTINGS_KEYS.MASTER_KEY_SALT);
      if (!salt) {
        throw new Error('Salt not found in database');
      }
      masterKey = await deriveLegacyMasterKey(password, Buffer.from(salt, 'hex'));
    }

    if (!wrappedKey || !usesCurrentKdf(wrappedKey) || !usesCurrentKdf(storedHash)) {
      await this.upgradeKdf(password, masterKey);
    }

    if (generation !== this.lockGeneration) {
      wipeBuffer(masterKey);
      throw new Error('App was locked while unlocking');
    }
    this.masterKey = masterKey;

    logger.info('App unlocked successfully');
    return true;
  }

  /**
   * Re-wraps the master key and re-hashes the password with the current KDF parameters.
   * The master key itself does not change, so no stored secret has to be re-encrypted.
   * Failure leaves the old (still working) settings in place.
   */
  private async upgradeKdf(password: string, masterKey: Buffer): Promise<void> {
    try {
      const wrappedKey = await wrapMasterKey(masterKey, password);
      const passwordHash = await hashPassword(password);
      // Never store a form that does not open again.
      const reopened = await unwrapMasterKey(wrappedKey, password);
      if (!reopened.equals(masterKey) || !(await verifyPassword(password, passwordHash))) {
        throw new Error('Upgraded master password settings do not verify');
      }
      wipeBuffer(reopened);

      const db = this.db;
      if (!db) throw new Error('Crypto manager not initialized');
      await db.transaction().execute(async (trx) => {
        const settings = new SettingsQueries(trx);
        const now = Date.now();
        await settings.set({ key: SETTINGS_KEYS.MASTER_KEY_WRAPPED, value: wrappedKey, updated_at: now });
        await settings.set({ key: SETTINGS_KEYS.MASTER_PASSWORD_HASH, value: passwordHash, updated_at: now });
        // The legacy salt would let a copied vault be attacked through the cheap 100,000-round PBKDF2.
        await settings.delete(SETTINGS_KEYS.MASTER_KEY_SALT);
      });
      logger.info('Master password key derivation upgraded');
    } catch (error) {
      logger.error('Could not upgrade master password key derivation', error);
    }
  }

  /**
   * Lock the app (wipe master key from memory)
   */
  lock(): void {
    this.lockGeneration++;
    if (this.masterKey) {
      wipeBuffer(this.masterKey);
      this.masterKey = null;
    }
    logger.info('App locked - master key wiped from memory');
  }

  /**
   * Check if app is currently unlocked
   */
  isUnlocked(): boolean {
    return this.masterKey !== null;
  }

  /**
   * Encrypt data with master key
   */
  encryptData(plaintext: string): string {
    if (!this.masterKey) {
      throw new Error('App is locked - cannot encrypt data');
    }
    return encrypt(plaintext, this.masterKey);
  }

  /**
   * Decrypt data with master key
   */
  decryptData(encrypted: string): string {
    if (!this.masterKey) {
      throw new Error('App is locked - cannot decrypt data');
    }
    return decrypt(encrypted, this.masterKey);
  }
}

/**
 * Clear every value encrypted with the master key (called during recovery: the old
 * key is gone). Columns that must stay decryptable get `emptySecret`, the empty
 * string encrypted with the new key.
 */
/** Drops every `<field>Encrypted` key from an API auth config (unparsable configs stay as they are). */
export function clearAuthSecrets(json: string): string {
  try {
    const config = JSON.parse(json) as Record<string, unknown>;
    if (!config || typeof config !== 'object' || Array.isArray(config)) return json;
    const keys = Object.keys(config).filter((key) => key.endsWith('Encrypted'));
    if (!keys.length) return json;
    for (const key of keys) delete config[key];
    return JSON.stringify(config);
  } catch {
    return json;
  }
}

export async function clearEncryptedData(
  db: Transaction<Database>,
  emptySecret: string
): Promise<string[]> {
  const now = Date.now();

  // Shared team items are dropped, not wiped: wiped secrets would otherwise sync to the
  // whole team. They come back from the team folder once the team password is entered again.
  const teamHosts = await db.selectFrom('hosts').select('id').where('team_vault_id', 'is not', null).execute();
  const profiles = await prepareHostDeletion(db, teamHosts.map(({ id }) => id));
  for (const table of ['hosts', 'snippets', 'vault_credentials', 'keys'] as const) {
    await db.deleteFrom(table).where('team_vault_id', 'is not', null).execute();
  }
  await markTeamItemsRestored(db);
  await db.updateTable('team_vaults').set({ password_encrypted: '', updated_at: now }).execute();
  // Team server device keys were encrypted with the old master key: this Mac joins again.
  await db.updateTable('team_vaults').set({ hub_config_encrypted: '' }).where('hub_url', 'is not', null).execute();

  await db
    .updateTable('hosts')
    .set({ password_encrypted: null, updated_at: now })
    .where('password_encrypted', 'is not', null)
    .execute();

  // Keys become unusable - the user has to re-import them
  await db
    .updateTable('keys')
    .set({ private_key_encrypted: '', passphrase_encrypted: null, updated_at: now })
    .execute();

  await db
    .updateTable('s3_connections')
    .set({ access_key_id_encrypted: '', secret_access_key_encrypted: '', updated_at: now })
    .execute();

  await db
    .updateTable('db_connections')
    .set({ password_encrypted: null, updated_at: now })
    .where('password_encrypted', 'is not', null)
    .execute();

  await db
    .updateTable('vault_credentials')
    .set({ password_encrypted: emptySecret, updated_at: now })
    .execute();

  // Environment variable values live encrypted inside the JSON `variables` column
  const environments = await db
    .selectFrom('vault_environments')
    .select(['id', 'variables'])
    .execute();
  for (const env of environments) {
    let variables: unknown;
    try {
      variables = JSON.parse(env.variables);
    } catch {
      variables = [];
    }
    const cleared = Array.isArray(variables)
      ? variables.map((variable) => ({ ...variable, value_encrypted: emptySecret }))
      : [];
    await db
      .updateTable('vault_environments')
      .set({ variables: JSON.stringify(cleared), updated_at: now })
      .where('id', '=', env.id)
      .execute();
  }

  // API auth secrets (OAuth client secret, bearer token, basic password, API key) cannot be
  // decrypted any more: drop them, the rest of the auth config stays.
  for (const table of ['api_requests', 'api_collections'] as const) {
    const rows = await db.selectFrom(table).select(['id', 'auth_config']).execute();
    for (const row of rows) {
      const cleared = clearAuthSecrets(row.auth_config);
      if (cleared === row.auth_config) continue;
      await db.updateTable(table).set({ auth_config: cleared, updated_at: now }).where('id', '=', row.id).execute();
    }
  }

  // API client caches: tokens can be requested again, cookies are set again by the servers.
  await db.deleteFrom('api_oauth_tokens').execute();
  await db.deleteFrom('api_cookies').execute();

  // Operational notes are encrypted as a whole; without the old key they are unreadable.
  await db.deleteFrom('operational_notes').execute();

  // Saved MongoDB drafts and their name indexes also require the old master key.
  await db.deleteFrom('app_settings').where('key', 'like', 'mongoQueries.v1.%').execute();

  logger.info('Cleared all encrypted data from database');
  return profiles;
}

// Export singleton instance
export const cryptoManager = new CryptoManager();
