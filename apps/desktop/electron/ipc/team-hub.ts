/** Team server IPC: find servers, set one up, join, members and permissions. Sync and leave
 * are shared with device sync (team-vaults:sync / team-vaults:leave). */
import type { Kysely } from 'kysely';
import { z } from 'zod';
import type { Database } from '@ownshell/core';
import { discoverHubs } from '../team-hub/client';
import { activateRecoveryCode, claimHub, draftRecoveryCode, hubAdmin, hubMembers, joinHub, listHubTeams, probeHub, restoreHub } from '../team-hub/team';
import { safeHandle } from './safe-ipc';
import { noPayloadSchema } from './schemas/common';
import { master, notifyChanged } from './team-vaults';

const idSchema = z.string().min(1).max(200);
const urlSchema = z.string().url().max(300).refine((value) => value.startsWith('https://'));
const fpSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const deviceName = z.string().trim().max(100).optional();
const memberPermission = z.enum(['read', 'write', 'delete', 'admin']);

export function setupTeamHubHandlers(db: Kysely<Database>): void {
  safeHandle('team-hub:list', noPayloadSchema, () => listHubTeams(db, master));

  safeHandle('team-hub:discover', noPayloadSchema, () => discoverHubs());

  safeHandle('team-hub:probe', z.string().trim().min(1).max(500), (_event, address) => probeHub(address));

  safeHandle(
    'team-hub:claim',
    z.object({ url: urlSchema, fp: fpSchema, setupCode: z.string().trim().min(1).max(40), teamName: z.string().trim().min(1).max(100), deviceName }),
    async (_event, input) => {
      const result = await claimHub(db, master, input);
      notifyChanged();
      return result;
    }
  );

  safeHandle('team-hub:join', z.object({ url: urlSchema, fp: fpSchema, deviceName }), async (_event, input) => {
    const result = await joinHub(db, master, input);
    notifyChanged();
    return result;
  });

  safeHandle('team-hub:restore', z.object({ url: urlSchema, fp: fpSchema, code: z.string().trim().min(1).max(80), deviceName }), async (_event, input) => {
    const result = await restoreHub(db, master, input);
    notifyChanged();
    return result;
  });

  safeHandle('team-hub:recovery-code', idSchema, (_event, id) => draftRecoveryCode(db, master, id));

  safeHandle('team-hub:recovery-activate', z.object({ id: idSchema, code: z.string().trim().min(1).max(80) }), (_event, { id, code }) =>
    activateRecoveryCode(db, master, id, code)
  );

  safeHandle('team-hub:members', idSchema, (_event, id) => hubMembers(db, master, id));

  safeHandle(
    'team-hub:admin',
    z.object({
      id: idSchema,
      action: z.discriminatedUnion('type', [
        z.object({ type: z.literal('approve'), device: z.string().uuid(), permission: memberPermission, code: z.string().max(20) }),
        z.object({ type: z.literal('reject'), device: z.string().uuid() }),
        z.object({ type: z.literal('permission'), device: z.string().uuid(), permission: memberPermission }),
        z.object({ type: z.literal('remove'), device: z.string().uuid() }),
      ]),
    }),
    async (_event, { id, action }) => {
      const result = await hubAdmin(db, master, id, action);
      notifyChanged();
      return result;
    }
  );
}
