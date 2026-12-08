import { HostQueries, HostUpdate, NewHost, SettingsQueries, type Database } from '@ownshell/core';
import { BrowserWindow } from 'electron';
import type { Kysely } from 'kysely';
import { confirmHostKeyReset } from '../../ssh/host-key-prompt';
import { assertJumpRouteAvailable, hostKeyResetSetting } from '../../ssh/host-key-store';
import { v4 as uuidv4 } from 'uuid';
import { logger } from '../../logger';
import { endDeletedHostSessions, prepareHostDeletion, refuseIfJumpHost } from '../../db/host-deletion';
import { cryptoManager } from '../../security/crypto';
import { withTeamLock } from '../../team-vault/sync';
import { assertTeamItemChange } from '../../team-hub/access';
import { master } from '../team-vaults';
import { hosts as de } from '../../../src/i18n/locales/de/common.json';
import { hosts as en } from '../../../src/i18n/locales/en/common.json';
import { nativeDialogLanguage } from '../dialog-language';
import { safeHandle, safeHandleArgs } from '../safe-ipc';
import {
  hostSchema,
  hostUpdateArgsSchema,
  idSchema,
  jumpChainSchema,
  noPayloadSchema,
} from './schemas';

function publicHost<T extends Pick<NewHost, 'password_encrypted'>>(host: T) {
  return { ...host, password_encrypted: null, hasPassword: !!host.password_encrypted };
}

export function registerHostHandlers(hostQueries: HostQueries, db: Kysely<Database>): void {
  safeHandle('db:hosts:get-all', noPayloadSchema, async () => {
    try {
      logger.debug('IPC: db:hosts:get-all');
      const hosts = await hostQueries.getAll();

      return hosts.map(publicHost);
    } catch (error) {
      logger.error('Failed to get all hosts', error);
      throw error;
    }
  });

  safeHandle('db:hosts:get-by-id', idSchema, async (_event, id) => {
    try {
      logger.debug('IPC: db:hosts:get-by-id', { id });
      const host = await hostQueries.getById(id);

      return host ? publicHost(host) : null;
    } catch (error) {
      logger.error('Failed to get host by id', error, { id });
      throw error;
    }
  });

  safeHandle('db:hosts:create', hostSchema, async (_event, hostData) => {
    try {
      logger.info('IPC: db:hosts:create', { label: hostData.label, hostname: hostData.hostname });

      if (!cryptoManager.isUnlocked()) {
        throw new Error('App is locked - cannot create host');
      }

      let passwordEncrypted: string | null = null;
      if (hostData.password_encrypted) {
        passwordEncrypted = hostData.password_encrypted;
        logger.debug('Using pre-encrypted password from frontend');
      } else if (hostData.password) {
        passwordEncrypted = cryptoManager.encryptData(hostData.password);
        logger.debug('Encrypted plaintext password');
      }

      const newHost: NewHost = {
        id: uuidv4(),
        label: hostData.label,
        hostname: hostData.hostname,
        port: hostData.port || 22,
        username: hostData.username,
        auth_type: hostData.auth_type,
        password_encrypted: passwordEncrypted,
        key_id: hostData.key_id || null,
        jump_host_id: hostData.jump_host_id || null,
        connection_type: hostData.connection_type || 'ssh',
        persistent_session: hostData.persistent_session ?? 0,
        created_at: Date.now(),
        updated_at: Date.now(),
      };

      logger.info('Creating host', {
        label: hostData.label,
        connection_type_received: hostData.connection_type,
        connection_type_saved: newHost.connection_type,
        hasPasswordEncrypted: !!passwordEncrypted,
      });

      await db.transaction().execute(async (trx) => {
        const hosts = new HostQueries(trx);
        await assertValidJumpChain(hosts, trx, newHost.id, newHost.jump_host_id);
        await hosts.create(newHost);
      });

      logger.info('Host created successfully', { id: newHost.id, label: newHost.label });
      return publicHost(newHost);
    } catch (error) {
      logger.error('Failed to create host', error);
      throw error;
    }
  });

  safeHandleArgs('db:hosts:update', hostUpdateArgsSchema, async (_event, [id, updateData]) => {
    try {
      logger.info('IPC: db:hosts:update', { id });

      if (!cryptoManager.isUnlocked()) {
        throw new Error('App is locked - cannot update host');
      }
      await assertTeamItemChange(db, master, 'host', id, 'edit', updateData);

      const { password, ...hostUpdateData } = updateData;
      const update: HostUpdate = {
        ...hostUpdateData,
        updated_at: Date.now(),
      };
      await db.transaction().execute(async (trx) => {
        const hosts = new HostQueries(trx);
        await assertValidJumpChain(hosts, trx, id, update.jump_host_id);
        if (update.jump_host_id !== undefined) update.jump_host_missing = null;

        const existing = await hosts.getById(id);
        const usesKey = (update.auth_type ?? existing?.auth_type) === 'key';
        if (usesKey) {
          update.password_encrypted = null;
        } else if (updateData.password_encrypted) {
          update.password_encrypted = updateData.password_encrypted;
          logger.debug('Using pre-encrypted password from frontend for update');
        } else if (password) {
          update.password_encrypted = cryptoManager.encryptData(password);
          logger.debug('Encrypted plaintext password for update');
        }

        if (existing?.password_encrypted && !usesKey && !update.password_encrypted &&
            ((update.hostname ?? existing.hostname) !== existing.hostname ||
             (update.port ?? existing.port) !== existing.port ||
             (update.username ?? existing.username) !== existing.username ||
             (update.jump_host_id !== undefined && update.jump_host_id !== existing.jump_host_id))) {
          throw new Error('Provide a new SSH password when changing the connection target');
        }

        // A different server address clears the stored host key in this same update statement.
        await hosts.update(id, update);
      });

      logger.info('Host updated successfully', { id });
      return { success: true };
    } catch (error) {
      logger.error('Failed to update host', error, { id });
      throw error;
    }
  });

  safeHandle('db:hosts:delete', idSchema, async (_event, id) => {
    try {
      logger.info('IPC: db:hosts:delete', { id });
      await assertTeamItemChange(db, master, 'host', id, 'delete');
      await withTeamLock(async () => {
        const profiles = await db.transaction().execute(async (trx) => {
          await refuseIfJumpHost(trx, [id]);
          const affected = await prepareHostDeletion(trx, [id]);
          await new HostQueries(trx).delete(id);
          return affected;
        });
        await endDeletedHostSessions(profiles);
      });
      logger.info('Host deleted successfully', { id });
      return { success: true };
    } catch (error) {
      logger.error('Failed to delete host', error, { id });
      throw error;
    }
  });

  safeHandle('db:hosts:reset-host-key', idSchema, async (event, id) => {
    if (!cryptoManager.isUnlocked()) return { success: false };
    const host = await hostQueries.getById(id);
    if (!host?.host_key_fingerprint) return { success: false };
    const settings = new SettingsQueries(db);
    const key = hostKeyResetSetting(id);
    const marker = await settings.get(key);
    const confirmed = await confirmHostKeyReset({
      label: host.label,
      address: `${host.hostname}:${host.port}`,
      fingerprint: host.host_key_fingerprint,
    }, settings, BrowserWindow.fromWebContents(event.sender));
    if (!confirmed || !cryptoManager.isUnlocked()) return { success: false };

    return db.transaction().execute(async (trx) => {
      const currentSettings = new SettingsQueries(trx);
      if (await currentSettings.get(key) !== marker || !cryptoManager.isUnlocked()) return { success: false };
      const updated_at = Date.now();
      const result = await trx.updateTable('hosts').set({ host_key_fingerprint: null, updated_at })
        .where('id', '=', id)
        .where('hostname', '=', host.hostname)
        .where('port', '=', host.port)
        .where('host_key_fingerprint', '=', host.host_key_fingerprint!)
        .executeTakeFirst();
      if (result.numUpdatedRows !== 1n) return { success: false };
      await currentSettings.set({ key, value: uuidv4(), updated_at });
      return { success: true };
    });
  });

  safeHandle('db:hosts:validate-jump-chain', jumpChainSchema, async (_event, params) => {
    try {
      logger.debug('IPC: db:hosts:validate-jump-chain', params);
      return await validateJumpChain(hostQueries, db, params.hostId, params.jumpHostId);
    } catch (error) {
      logger.error('Failed to validate jump chain', error);
      return {
        valid: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      };
    }
  });
}

async function assertValidJumpChain(
  hosts: HostQueries, db: Kysely<Database>, hostId: string, jumpHostId: string | null | undefined
): Promise<void> {
  if (jumpHostId == null) return;
  const result = await validateJumpChain(hosts, db, hostId, jumpHostId);
  if (!result.valid) throw new Error(result.error);
}

async function validateJumpChain(
  hostQueries: HostQueries,
  db: Kysely<Database>,
  hostId: string | null,
  jumpHostId: string
): Promise<{ valid: true; chain?: string[] } | { valid: false; error: string; chain?: string[] }> {
  if (!jumpHostId) {
    return { valid: true };
  }
  const labels = async () => await nativeDialogLanguage(new SettingsQueries(db)) === 'de' ? de : en;

  if (hostId && hostId === jumpHostId) {
    return {
      valid: false,
      error: (await labels()).jumpHostSelfReference,
    };
  }

  const visited = new Set<string>();
  if (hostId) {
    visited.add(hostId);
  }

  const chain: string[] = [];
  let currentId: string | null = jumpHostId;

  while (currentId) {
    if (visited.has(currentId)) {
      return {
        valid: false,
        error: (await labels()).jumpHostCycle.replace('{{chain}}', () => [...chain, currentId].join(' -> ')),
        chain,
      };
    }

    visited.add(currentId);
    chain.push(currentId);

    const host = await hostQueries.getById(currentId);
    if (!host) {
      const missingId = currentId;
      return {
        valid: false,
        error: (await labels()).jumpHostNotFound.replace('{{id}}', () => missingId),
      };
    }

    await assertJumpRouteAvailable([host], db);
    currentId = host.jump_host_id || null;
  }

  return {
    valid: true,
    chain,
  };
}
